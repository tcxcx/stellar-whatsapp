import {
  createPublicClient,
  encodeFunctionData,
  erc20Abi,
  http,
  keccak256,
  parseAbi,
  parseAbiItem,
  TransactionReceiptNotFoundError,
} from 'viem';
import { privateKeyToAccount } from 'viem/accounts';

type Hex = `0x${string}`;

/**
 * https://developers.circle.com/cctp/references/contract-interfaces.md
 * https://github.com/circlefin/evm-cctp-contracts/tree/master/src/v2
 */
const TOKEN_MESSENGER_V2 = parseAbi([
  'function depositForBurnWithHook(uint256 amount, uint32 destinationDomain, bytes32 mintRecipient, address burnToken, bytes32 destinationCaller, uint256 maxFee, uint32 minFinalityThreshold, bytes hookData)',
]);
const DEPOSIT_FOR_BURN = parseAbiItem(
  'event DepositForBurn(address indexed burnToken, uint256 amount, address indexed depositor, bytes32 mintRecipient, uint32 destinationDomain, bytes32 destinationTokenMessenger, bytes32 destinationCaller, uint256 maxFee, uint32 indexed minFinalityThreshold, bytes hookData)'
);
const MESSAGE_TRANSMITTER_V2 = parseAbi([
  'function usedNonces(bytes32 nonce) view returns (uint256)',
  'function receiveMessage(bytes message, bytes attestation) returns (bool)',
]);

export interface EvmCctpNetwork {
  readonly chainId: number;
  readonly rpcUrl: string;
  /** The widest block range the public node accepts in one log search. */
  readonly logRange: number;
  /** Arc charges its network cost in USDC, out of the same balance that is being sent. */
  readonly paysInUsdc: boolean;
  readonly usdc: Hex;
  readonly tokenMessenger: Hex;
  readonly messageTransmitter: Hex;
}

/** Amounts carry 6 decimals, as Circle's messages do on every network. */
export interface CctpBurn {
  readonly amount: bigint;
  readonly destinationDomain: number;
  readonly mintRecipient: Hex;
  readonly destinationCaller: Hex;
  readonly maxFee: bigint;
  readonly finality: 1000 | 2000;
  readonly hookData: Hex;
}

export interface EvmCall {
  readonly to: Hex;
  readonly data: Hex;
}

export interface SignedEvmTransaction {
  readonly txHash: Hex;
  readonly raw: Hex;
  readonly nonce: number;
  /** The most the network can charge for it, in its own coin's smallest unit. */
  readonly cost: bigint;
}

export function connectEvm(network: Pick<EvmCctpNetwork, 'rpcUrl'>) {
  return createPublicClient({
    transport: http(network.rpcUrl, {
      retryCount: 0,
      timeout: 10_000,
      fetchOptions: { redirect: 'manual' },
      fetchFn: (input, init) => globalThis.fetch(input, init),
    }),
  });
}

export function evmBurnCalls(
  network: EvmCctpNetwork,
  burn: CctpBurn
): { readonly approve: EvmCall; readonly burn: EvmCall } {
  return {
    approve: {
      to: network.usdc,
      data: encodeFunctionData({
        abi: erc20Abi,
        functionName: 'approve',
        args: [network.tokenMessenger, burn.amount],
      }),
    },
    burn: {
      to: network.tokenMessenger,
      data: encodeFunctionData({
        abi: TOKEN_MESSENGER_V2,
        functionName: 'depositForBurnWithHook',
        args: [
          burn.amount,
          burn.destinationDomain,
          burn.mintRecipient,
          network.usdc,
          burn.destinationCaller,
          burn.maxFee,
          burn.finality,
          burn.hookData,
        ],
      }),
    },
  };
}

export function evmAddress(privateKey: string): Hex {
  if (!/^0x(?!0{64}$)[0-9a-f]{64}$/i.test(privateKey)) throw new Error('Invalid EVM private key.');
  return privateKeyToAccount(privateKey as Hex).address;
}

async function sign(
  network: EvmCctpNetwork,
  privateKey: string,
  call: EvmCall,
  nonce?: number
): Promise<SignedEvmTransaction> {
  const account = privateKeyToAccount(privateKey as Hex);
  const client = connectEvm(network);
  if ((await client.getChainId()) !== network.chainId) throw new Error('EVM_CHAIN_MISMATCH');
  const [next, gas, fees] = await Promise.all([
    nonce ?? client.getTransactionCount({ address: account.address, blockTag: 'latest' }),
    client.estimateGas({ account: account.address, ...call }),
    client.estimateFeesPerGas(),
  ]);
  const limit = (gas * 12n) / 10n;
  // A replacement must outbid the transaction it replaces.
  const maxFeePerGas = fees.maxFeePerGas * 2n;
  const raw = await account.signTransaction({
    ...call,
    type: 'eip1559',
    chainId: network.chainId,
    nonce: next,
    gas: limit,
    maxFeePerGas,
    maxPriorityFeePerGas:
      nonce === undefined ? fees.maxPriorityFeePerGas : fees.maxPriorityFeePerGas * 2n + 1n,
  });
  return { txHash: keccak256(raw), raw, nonce: next, cost: limit * maxFeePerGas };
}

/** Sends once. It can throw although the network took it, so only the network can say what became of it. */
export async function sendEvmTransaction(network: EvmCctpNetwork, raw: Hex): Promise<void> {
  await connectEvm(network).sendRawTransaction({ serializedTransaction: raw });
}

/** A burn and its allowance use about 180,000 gas together. This leaves room for the price to move. */
export async function quoteEvmBurnCost(network: EvmCctpNetwork): Promise<bigint> {
  const { maxFeePerGas } = await connectEvm(network).estimateFeesPerGas();
  return 250_000n * maxFeePerGas * 3n;
}

/** USDC with 6 decimals, and the network's own coin in its smallest unit. */
export async function readEvmBalances(
  network: EvmCctpNetwork,
  owner: Hex
): Promise<{ readonly usdc: bigint; readonly coin: bigint }> {
  const client = connectEvm(network);
  const [usdc, coin] = await Promise.all([
    client.readContract({
      address: network.usdc,
      abi: erc20Abi,
      functionName: 'balanceOf',
      args: [owner],
    }),
    client.getBalance({ address: owner }),
  ]);
  return { usdc, coin };
}

/** Signs the burn without sending it. Raising the allowance moves no money, so ask again after it. */
export async function signEvmBurn(
  network: EvmCctpNetwork,
  privateKey: string,
  burn: CctpBurn,
  maxCost?: bigint
): Promise<SignedEvmTransaction | 'allowance_raised' | 'balance_too_low' | 'cost_too_high'> {
  const owner = evmAddress(privateKey);
  const [held, allowance] = await Promise.all([
    readEvmBalances(network, owner),
    connectEvm(network).readContract({
      address: network.usdc,
      abi: erc20Abi,
      functionName: 'allowance',
      args: [owner, network.tokenMessenger],
    }),
  ]);
  if (held.usdc < burn.amount) return 'balance_too_low';
  const calls = evmBurnCalls(network, burn);
  const raise = allowance < burn.amount;
  const signed = await sign(network, privateKey, raise ? calls.approve : calls.burn);
  if (maxCost !== undefined && signed.cost > maxCost) return 'cost_too_high';
  // Nodes turn away a transaction its sender cannot pay for, and then nothing could cancel it either.
  const spent = network.paysInUsdc ? burn.amount * 10n ** 12n : 0n;
  if (held.coin < signed.cost + spent) return 'balance_too_low';
  if (!raise) return signed;
  await sendEvmTransaction(network, signed.raw);
  return 'allowance_raised';
}

/**
 * Delivers an attested message, which any account may do. The network refuses a message it has seen,
 * so this throws instead of paying twice.
 * https://developers.circle.com/cctp/howtos/retry-failed-mint.md
 */
export async function signEvmMint(
  network: EvmCctpNetwork,
  privateKey: string,
  message: Hex,
  attestation: Hex,
  maxCost: bigint
): Promise<SignedEvmTransaction | 'cost_too_high'> {
  const signed = await sign(network, privateKey, {
    to: network.messageTransmitter,
    data: encodeFunctionData({
      abi: MESSAGE_TRANSMITTER_V2,
      functionName: 'receiveMessage',
      args: [message, attestation],
    }),
  });
  return signed.cost > maxCost ? 'cost_too_high' : signed;
}

/** `replaced` means another transaction used this nonce, so this one can never be mined. */
export async function readEvmTransaction(
  network: EvmCctpNetwork,
  sent: { readonly txHash: Hex; readonly sender: Hex; readonly nonce?: number }
): Promise<'confirmed' | 'reverted' | 'replaced' | 'pending'> {
  const client = connectEvm(network);
  try {
    const { status } = await client.getTransactionReceipt({ hash: sent.txHash });
    return status === 'success' ? 'confirmed' : 'reverted';
  } catch (error) {
    if (!(error instanceof TransactionReceiptNotFoundError)) throw error;
  }
  if (sent.nonce === undefined) return 'pending';
  const used = await client.getTransactionCount({ address: sent.sender, blockTag: 'latest' });
  return used > sent.nonce ? 'replaced' : 'pending';
}

/** Spends the nonce on an empty payment to itself, so an unseen transaction can never land later. */
export async function cancelEvmTransaction(
  network: EvmCctpNetwork,
  privateKey: string,
  nonce: number
): Promise<void> {
  const call = { to: evmAddress(privateKey), data: '0x' } as const;
  await sendEvmTransaction(network, (await sign(network, privateKey, call, nonce)).raw);
}

export async function readEvmBlock(network: EvmCctpNetwork): Promise<number> {
  const client = connectEvm(network);
  if ((await client.getChainId()) !== network.chainId) throw new Error('EVM_CHAIN_MISMATCH');
  return Number(await client.getBlockNumber({ cacheTime: 0 }));
}

const SEARCHES_PER_CALL = 20;

/** Looks for a burn by its sender and hook data, and says where the next look should start. */
export async function findEvmBurn(
  network: EvmCctpNetwork,
  wanted: { readonly depositor: Hex; readonly hookData: Hex; readonly fromBlock: number }
): Promise<{ readonly txHash: Hex | null; readonly nextBlock: number }> {
  const client = connectEvm(network);
  const latest = Number(await client.getBlockNumber({ cacheTime: 0 }));
  let from = wanted.fromBlock;
  for (let search = 0; search < SEARCHES_PER_CALL && from <= latest; search += 1) {
    const to = Math.min(from + network.logRange - 1, latest);
    const logs = await client.getLogs({
      address: network.tokenMessenger,
      event: DEPOSIT_FOR_BURN,
      args: { burnToken: network.usdc, depositor: wanted.depositor },
      fromBlock: BigInt(from),
      toBlock: BigInt(to),
    });
    const found = logs.find(
      (log) => log.args.hookData?.toLowerCase() === wanted.hookData.toLowerCase()
    );
    if (found) return { txHash: found.transactionHash, nextBlock: from };
    from = to + 1;
  }
  // Public nodes answer from machines a few blocks apart, so the newest blocks are read again.
  const settled = latest - Math.floor(network.logRange / 2);
  return { txHash: null, nextBlock: Math.max(wanted.fromBlock, Math.min(from, settled)) };
}

/**
 * Circle lets each message be used once, so a used nonce means the money was minted. Read from the
 * last final block, because a newer one can still be dropped together with the mint inside it.
 */
export async function isEvmMessageUsed(network: EvmCctpNetwork, nonce: Hex): Promise<boolean> {
  const used = await connectEvm(network).readContract({
    address: network.messageTransmitter,
    abi: MESSAGE_TRANSMITTER_V2,
    functionName: 'usedNonces',
    args: [nonce],
    blockTag: 'finalized',
  });
  return used !== 0n;
}
