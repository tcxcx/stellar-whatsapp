import {
  createPublicClient,
  createWalletClient,
  defineChain,
  encodeFunctionData,
  erc20Abi,
  formatUnits,
  http,
  parseEventLogs,
} from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { EVM_PINNED_CONTRACTS } from './constants';
import { assertEvmChain, callEvmJsonRpc } from './rpc';

export type ArcNetwork = 'arc-testnet' | 'arc-mainnet';

const EVM_ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;
const HEX_BYTES_RE = /^0x(?:[0-9a-fA-F]{2})+$/;
const HEX_QUANTITY_RE = /^0x[0-9a-fA-F]+$/;
const DECIMAL_UINT_RE = /^\d+$/;
const PRIVATE_KEY_RE = /^0x[0-9a-fA-F]{64}$/;
const ZERO_PRIVATE_KEY = `0x${'00'.repeat(32)}`;
const BALANCE_OF_SELECTOR = '0x70a08231';

export const GOLDSKY_EDGE_BALANCES_URL = 'https://edge.goldsky.com/data/feeds/wallets/balances';

export const MESSAGE_TRANSMITTER_V2_ABI = [
  {
    type: 'function',
    name: 'receiveMessage',
    stateMutability: 'nonpayable',
    inputs: [
      { name: 'message', type: 'bytes' },
      { name: 'attestation', type: 'bytes' },
    ],
    outputs: [{ name: 'success', type: 'bool' }],
  },
] as const;

export type ArcFetch = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

export interface ReadArcErc20BalanceInput {
  readonly rpcUrl: string;
  readonly tokenAddress: `0x${string}`;
  readonly ownerAddress: `0x${string}`;
  readonly fetchImpl?: ArcFetch;
}

export interface ArcBalanceAssetDescriptor {
  readonly symbol: string;
  readonly address: `0x${string}`;
  readonly decimals: number;
}

export interface ReadArcMulticurrencyBalancesInput {
  readonly network: ArcNetwork;
  readonly ownerAddress: `0x${string}`;
  readonly assets: ReadonlyArray<ArcBalanceAssetDescriptor>;
  readonly rpcUrl?: string;
  readonly requireBalanceResult?: boolean;
  readonly goldskyEdgeApiKey?: string;
  readonly goldskyEdgeBaseUrl?: string;
  readonly fetchImpl?: ArcFetch;
}

export interface ReadArcBalancesViaGoldskyEdgeInput {
  readonly ownerAddress: `0x${string}`;
  readonly assets: ReadonlyArray<ArcBalanceAssetDescriptor>;
  readonly apiKey: string;
  readonly baseUrl?: string;
  readonly fetchImpl?: ArcFetch;
}

export interface ArcLiveAssetBalance {
  readonly symbol: string;
  readonly address: `0x${string}`;
  readonly decimals: number;
  readonly rawAmount: string;
  readonly formattedAmount: string;
  readonly synthetic: false;
}

export interface EncodeReceiveMessageCalldataInput {
  readonly message: `0x${string}`;
  readonly attestation: `0x${string}`;
}

export interface SubmitArcReceiveMessageInput {
  readonly network: ArcNetwork;
  readonly message: `0x${string}`;
  readonly attestation: `0x${string}`;
  readonly sponsorPrivateKey: `0x${string}`;
  readonly rpcUrl?: string;
  readonly messageTransmitterAddress?: `0x${string}`;
  readonly fetchImpl?: ArcFetch;
}

export interface SubmitArcReceiveMessageResult {
  readonly txHash: `0x${string}`;
  readonly status: 'submitted';
  readonly explorerUrl: string;
}

export interface ArcSwapTransfer {
  readonly network: ArcNetwork;
  readonly txHash: string;
  readonly blockOrLedger: number;
  readonly blockHash: string;
  readonly logIndex: number;
  readonly senderAddress: string;
  readonly recipientAddress: string;
  readonly amountMinor: string;
}

export async function readVerifiedArcSwapReceipt(input: {
  network: ArcNetwork;
  walletAddress: string;
  txHash: string;
  fromToken: string;
  toToken: string;
  amountIn: bigint;
  amountOut: bigint;
  fetchImpl?: ArcFetch;
  rpcUrl?: string;
}): Promise<{ debit: ArcSwapTransfer; credit: ArcSwapTransfer } | null> {
  const network = EVM_PINNED_CONTRACTS.networks[input.network];
  if (
    !/^0x(?!0{64}$)[a-f0-9]{64}$/i.test(input.txHash) ||
    [input.fromToken, input.toToken, input.walletAddress].some(
      (address) => !/^0x(?!0{40}$)[a-f0-9]{40}$/i.test(address)
    ) ||
    input.fromToken.toLowerCase() === input.toToken.toLowerCase() ||
    input.amountIn <= 0n ||
    input.amountOut <= 0n
  )
    return null;
  const wallet = input.walletAddress.toLowerCase();
  const client = createPublicClient({
    transport: http(input.rpcUrl?.trim() || network.rpcUrl, {
      retryCount: 0,
      fetchFn: input.fetchImpl,
    }),
  });
  const [chainId, receipt] = await Promise.all([
    client.getChainId(),
    client.getTransactionReceipt({ hash: `0x${input.txHash.slice(2)}` }),
  ]);
  if (
    chainId !== network.chainId ||
    receipt.status !== 'success' ||
    receipt.transactionHash.toLowerCase() !== input.txHash.toLowerCase() ||
    !/^0x(?!0{64}$)[a-f0-9]{64}$/i.test(receipt.blockHash) ||
    receipt.blockNumber == null ||
    !Number.isSafeInteger(Number(receipt.blockNumber))
  )
    return null;
  const logs = parseEventLogs({ abi: erc20Abi, eventName: 'Transfer', logs: receipt.logs });
  const indexes = new Set<number>();
  let debit: ArcSwapTransfer | undefined;
  let credit: ArcSwapTransfer | undefined;
  for (const log of logs) {
    if (
      log.removed ||
      log.transactionHash?.toLowerCase() !== receipt.transactionHash.toLowerCase() ||
      log.blockHash?.toLowerCase() !== receipt.blockHash.toLowerCase() ||
      log.blockNumber !== receipt.blockNumber ||
      !Number.isSafeInteger(log.logIndex) ||
      log.logIndex < 0 ||
      indexes.has(log.logIndex)
    )
      return null;
    indexes.add(log.logIndex);
    const senderAddress = log.args.from.toLowerCase();
    const recipientAddress = log.args.to.toLowerCase();
    if (
      senderAddress === recipientAddress ||
      (senderAddress !== wallet && recipientAddress !== wallet)
    )
      continue;
    const transfer = {
      network: input.network,
      txHash: receipt.transactionHash.toLowerCase(),
      blockOrLedger: Number(receipt.blockNumber),
      blockHash: receipt.blockHash.toLowerCase(),
      logIndex: log.logIndex,
      senderAddress,
      recipientAddress,
      amountMinor: log.args.value.toString(),
    };
    if (log.address.toLowerCase() === input.fromToken.toLowerCase()) {
      if (
        debit ||
        senderAddress !== wallet ||
        /^0x0{40}$/.test(recipientAddress) ||
        log.args.value !== input.amountIn
      )
        return null;
      debit = transfer;
    } else if (log.address.toLowerCase() === input.toToken.toLowerCase()) {
      if (
        credit ||
        recipientAddress !== wallet ||
        /^0x0{40}$/.test(senderAddress) ||
        log.args.value !== input.amountOut
      )
        return null;
      credit = transfer;
    }
  }
  return debit && credit ? { debit, credit } : null;
}

export async function verifyArcSwapReceipt(
  input: Parameters<typeof readVerifiedArcSwapReceipt>[0]
): Promise<boolean> {
  return Boolean(await readVerifiedArcSwapReceipt(input));
}

interface GoldskyEdgeBalanceEntry {
  readonly token_address?: unknown;
  readonly balance_raw?: unknown;
  readonly token_decimals?: unknown;
}

interface GoldskyEdgeBalancesResponse {
  readonly data?: ReadonlyArray<GoldskyEdgeBalanceEntry>;
}

function assertValidEvmAddress(address: string, field: string): `0x${string}` {
  const trimmed = address.trim();
  if (!EVM_ADDRESS_RE.test(trimmed)) {
    throw new Error(`Invalid ${field}: expected 0x followed by 40 hex characters.`);
  }
  return `0x${trimmed.slice(2)}`;
}

function assertValidHexBytes(value: string, field: string): `0x${string}` {
  const trimmed = value.trim();
  if (!HEX_BYTES_RE.test(trimmed)) {
    throw new Error(`Invalid ${field}: expected non-empty even-length 0x hex bytes.`);
  }
  return `0x${trimmed.slice(2)}`;
}

function assertValidSponsorPrivateKey(privateKey: string): `0x${string}` {
  const trimmed = privateKey.trim();
  if (!PRIVATE_KEY_RE.test(trimmed) || trimmed.toLowerCase() === ZERO_PRIVATE_KEY) {
    throw new Error(
      'Invalid sponsorPrivateKey: expected non-zero 0x followed by 64 hex characters.'
    );
  }
  return `0x${trimmed.slice(2)}`;
}

export async function readArcErc20Balance(input: ReadArcErc20BalanceInput): Promise<bigint> {
  const rpcUrl = input.rpcUrl.trim();
  if (!rpcUrl) {
    throw new Error('rpcUrl is required to read an Arc ERC-20 balance.');
  }
  const tokenAddress = assertValidEvmAddress(input.tokenAddress, 'tokenAddress');
  const ownerAddress = assertValidEvmAddress(input.ownerAddress, 'ownerAddress');
  const fetchImpl: ArcFetch = input.fetchImpl ?? ((u, init) => globalThis.fetch(u, init));

  const calldata = `${BALANCE_OF_SELECTOR}${ownerAddress.slice(2).toLowerCase().padStart(64, '0')}`;
  const result = await callEvmJsonRpc(fetchImpl, rpcUrl, 'eth_call', [
    { to: tokenAddress, data: calldata },
    'latest',
  ]);
  if (typeof result !== 'string' || !/^0x[0-9a-fA-F]{64}$/.test(result)) {
    throw new Error('Arc RPC balanceOf requires an encoded uint256.');
  }
  return BigInt(result);
}

export async function readArcBalancesViaGoldskyEdge(
  input: ReadArcBalancesViaGoldskyEdgeInput
): Promise<ReadonlyArray<ArcLiveAssetBalance>> {
  const apiKey = input.apiKey.trim();
  if (!apiKey) {
    throw new Error('apiKey is required to read Arc balances via Goldsky Edge Data Feeds.');
  }
  const ownerAddress = assertValidEvmAddress(input.ownerAddress, 'ownerAddress');
  const validAssets: ArcBalanceAssetDescriptor[] = [];
  const seenAddresses = new Set<string>();
  for (const asset of input.assets) {
    if (!Number.isInteger(asset.decimals) || asset.decimals < 0 || asset.decimals > 18) {
      continue;
    }
    if (!EVM_ADDRESS_RE.test(asset.address.trim())) {
      continue;
    }
    const normalizedAddress = asset.address.trim().toLowerCase();
    if (!seenAddresses.has(normalizedAddress)) {
      seenAddresses.add(normalizedAddress);
      validAssets.push(asset);
    }
  }
  if (validAssets.length === 0) {
    return [];
  }

  const baseUrl = (input.baseUrl ?? GOLDSKY_EDGE_BALANCES_URL).trim().replace(/\/+$/, '');
  if (!baseUrl) {
    throw new Error('baseUrl is required to read Arc balances via Goldsky Edge Data Feeds.');
  }

  const fetchFn: ArcFetch = input.fetchImpl ?? ((u, init) => globalThis.fetch(u, init));

  const url = `${baseUrl}?address=${encodeURIComponent(ownerAddress)}&chains=arc&page_size=100`;
  const response = await fetchFn(url, {
    method: 'GET',
    headers: { 'X-API-Key': apiKey },
    signal: AbortSignal.timeout(10_000),
  });

  if (!response.ok) {
    throw new Error(`Goldsky Edge Data Feeds returned HTTP ${response.status}.`);
  }

  const json = (await response.json()) as GoldskyEdgeBalancesResponse;
  if (!Array.isArray(json?.data) || json.data.length >= 100) {
    throw new Error('Goldsky Edge Data Feeds returned an invalid data payload.');
  }

  const rawByAddress = new Map<string, bigint>();
  for (const entry of json.data) {
    if (!entry || typeof entry.token_address !== 'string')
      throw new Error('Missing token address in Edge balances.');
    const address = entry.token_address.trim().toLowerCase();
    const asset = validAssets.find((candidate) => candidate.address.toLowerCase() === address);
    if (!asset) continue;
    const raw = typeof entry.balance_raw === 'string' ? entry.balance_raw.trim() : '';
    if (
      rawByAddress.has(address) ||
      raw.length > 78 ||
      (!DECIMAL_UINT_RE.test(raw) && !HEX_QUANTITY_RE.test(raw)) ||
      (entry.token_decimals !== undefined && entry.token_decimals !== asset.decimals)
    )
      throw new Error('Invalid token amount in Edge balances.');
    rawByAddress.set(address, BigInt(raw));
  }

  return validAssets.map((asset) => {
    const raw = rawByAddress.get(asset.address.trim().toLowerCase()) ?? 0n;
    return {
      symbol: asset.symbol,
      address: asset.address,
      decimals: asset.decimals,
      rawAmount: raw.toString(),
      formattedAmount: formatUnits(raw, asset.decimals),
      synthetic: false,
    };
  });
}

export async function readArcMulticurrencyBalances(
  input: ReadArcMulticurrencyBalancesInput
): Promise<ReadonlyArray<ArcLiveAssetBalance>> {
  const net = EVM_PINNED_CONTRACTS.networks[input.network];
  const rpcUrl = (input.rpcUrl ?? net.rpcUrl).trim();
  const ownerAddress = assertValidEvmAddress(input.ownerAddress, 'ownerAddress');
  const validAssets = input.assets.filter(
    (asset) => Number.isInteger(asset.decimals) && asset.decimals >= 0 && asset.decimals <= 18
  );

  if (validAssets.length === 0) {
    return [];
  }

  const goldskyEdgeApiKey = input.goldskyEdgeApiKey?.trim();
  if (!input.requireBalanceResult && input.network === 'arc-mainnet' && goldskyEdgeApiKey) {
    const goldskyBalances = await readArcBalancesViaGoldskyEdge({
      ownerAddress,
      assets: validAssets,
      apiKey: goldskyEdgeApiKey,
      baseUrl: input.goldskyEdgeBaseUrl,
      fetchImpl: input.fetchImpl,
    }).catch(() => null);
    if (goldskyBalances !== null) {
      return goldskyBalances;
    }
  }

  await assertEvmChain(input.fetchImpl ?? globalThis.fetch.bind(globalThis), rpcUrl, input.network);
  let firstError: unknown = null;
  const results = await Promise.all(
    validAssets.map(async (asset): Promise<ArcLiveAssetBalance | null> => {
      try {
        const raw = await readArcErc20Balance({
          rpcUrl,
          tokenAddress: asset.address,
          ownerAddress,
          fetchImpl: input.fetchImpl,
        });
        return {
          symbol: asset.symbol,
          address: asset.address,
          decimals: asset.decimals,
          rawAmount: raw.toString(),
          formattedAmount: formatUnits(raw, asset.decimals),
          synthetic: false,
        };
      } catch (error) {
        if (firstError === null) {
          firstError = error;
        }
        return null;
      }
    })
  );

  const populated = results.filter((entry): entry is ArcLiveAssetBalance => entry !== null);
  if (populated.length === 0 && firstError !== null) {
    throw firstError;
  }
  return populated;
}

export function encodeReceiveMessageCalldata(
  input: EncodeReceiveMessageCalldataInput
): `0x${string}` {
  const message = assertValidHexBytes(input.message, 'message');
  const attestation = assertValidHexBytes(input.attestation, 'attestation');
  return encodeFunctionData({
    abi: MESSAGE_TRANSMITTER_V2_ABI,
    functionName: 'receiveMessage',
    args: [message, attestation],
  });
}

export async function submitArcReceiveMessage(
  input: SubmitArcReceiveMessageInput
): Promise<SubmitArcReceiveMessageResult> {
  const sponsorPrivateKey = assertValidSponsorPrivateKey(input.sponsorPrivateKey);
  const data = encodeReceiveMessageCalldata({
    message: input.message,
    attestation: input.attestation,
  });

  const net = EVM_PINNED_CONTRACTS.networks[input.network];
  const rpcUrl = (input.rpcUrl ?? net.rpcUrl).trim();
  if (!rpcUrl) {
    throw new Error(`Missing RPC URL for Arc network "${input.network}".`);
  }
  const defaultTransmitter = net.testnet
    ? EVM_PINNED_CONTRACTS.cctpV2.evmTestnet.messageTransmitterV2
    : EVM_PINNED_CONTRACTS.cctpV2.evmMainnet.messageTransmitterV2;
  const messageTransmitter = assertValidEvmAddress(
    input.messageTransmitterAddress ?? defaultTransmitter,
    'messageTransmitterAddress'
  );

  const chain = defineChain({
    id: net.chainId,
    name: input.network === 'arc-mainnet' ? 'Arc Mainnet' : 'Arc Testnet',
    nativeCurrency: {
      name: net.nativeGasToken,
      symbol: net.nativeGasToken,
      decimals: net.nativeGasDecimals,
    },
    rpcUrls: {
      default: { http: [rpcUrl] },
    },
  });

  const transport = http(rpcUrl, { retryCount: 0, fetchFn: input.fetchImpl });
  const account = privateKeyToAccount(sponsorPrivateKey);
  const walletClient = createWalletClient({ account, chain, transport });
  if ((await walletClient.getChainId()) !== net.chainId) {
    throw new Error('Arc RPC chain ID mismatch.');
  }

  const txHash = await walletClient.sendTransaction({
    account,
    chain,
    to: messageTransmitter,
    data,
  });

  if (!/^0x(?!0{64}$)[a-fA-F0-9]{64}$/.test(txHash)) {
    throw new Error('Arc RPC returned an invalid transaction hash.');
  }

  return {
    txHash,
    status: 'submitted',
    explorerUrl: `${net.explorerTxBaseUrl}${txHash}`,
  };
}
