import {
  Account,
  Address,
  BASE_FEE,
  Contract,
  Keypair,
  nativeToScVal,
  rpc,
  scValToNative,
  StrKey,
  TransactionBuilder,
  xdr,
} from '@stellar/stellar-sdk';
import {
  getStellarNetworkContracts,
  STELLAR_PINNED_CONTRACTS,
  type StellarNetwork,
} from './constants';
import { callSorobanJsonRpc } from './stellar-rpc';
import { assembleSorobanSubmission, bytesToHex } from './submission';

/** Amounts carry 6 decimals, as Circle's messages do. Stellar's USDC has 7. */
export interface StellarCctpBurn {
  readonly amount: bigint;
  readonly destinationDomain: number;
  readonly mintRecipient: string;
  readonly destinationCaller: string;
  readonly maxFee: bigint;
  readonly finality: 1000 | 2000;
  readonly hookData: string;
}

export interface SignedStellarBurn {
  readonly txHash: string;
  readonly raw: string;
  /** Unix seconds. After a ledger closes past this, the network will never accept it. */
  readonly expiresAt: number;
  /** The most the network can charge for it, in stroops. */
  readonly cost: bigint;
}

/** A burn and its allowance cost about 21,500 stroops together on the test network. */
export const STELLAR_BURN_MAX_COST = 500_000n;

interface StellarCctpNetwork {
  readonly network: StellarNetwork;
  readonly rpcUrl?: string;
}

const VALID_FOR_SECONDS = 120;
const ALLOWANCE_LEDGERS = 720;

const nodeUrl = ({ network, rpcUrl }: StellarCctpNetwork) =>
  rpcUrl?.trim() || getStellarNetworkContracts(network).sorobanRpcUrl;
const connect = (at: StellarCctpNetwork) => new rpc.Server(nodeUrl(at), { timeout: 10_000 });
const fixed = (hex: string) =>
  xdr.ScVal.scvBytes(Uint8Array.from(hex.slice(2).match(/../g) ?? [], (b) => parseInt(b, 16)));
const i128 = (value: bigint) => nativeToScVal(value, { type: 'i128' });
const u32 = (value: number) => nativeToScVal(value, { type: 'u32' });

export function stellarAddress(secret: string): string {
  if (!StrKey.isValidEd25519SecretSeed(secret)) throw new Error('Invalid Stellar secret.');
  const address = Keypair.fromSecret(secret).publicKey();
  if (address === STELLAR_PINNED_CONTRACTS.sharedDeployerAddress)
    throw new Error('The shared deployer account cannot hold funds.');
  return address;
}

/** The 32 bytes Circle's messages use for a G or C address. */
export function stellarAddressBytes32(address: string): `0x${string}` {
  const bytes = address.startsWith('C')
    ? StrKey.decodeContract(address)
    : StrKey.decodeEd25519PublicKey(address);
  return `0x${bytesToHex(bytes)}`;
}

function invocation(at: StellarCctpNetwork, source: Account, contract: string, call: ReadCall) {
  return new TransactionBuilder(source, {
    fee: BASE_FEE,
    networkPassphrase: getStellarNetworkContracts(at.network).networkPassphrase,
  })
    .addOperation(new Contract(contract).call(call.method, ...call.args))
    .setTimeout(VALID_FOR_SECONDS)
    .build();
}

interface ReadCall {
  readonly method: string;
  readonly args: xdr.ScVal[];
}

async function read(at: StellarCctpNetwork, contract: string, call: ReadCall): Promise<unknown> {
  // Reading needs a well-formed source account, not one that exists or signs.
  const source = new Account(getStellarNetworkContracts(at.network).usdcClassicIssuer, '0');
  const result = await connect(at).simulateTransaction(invocation(at, source, contract, call));
  if (rpc.Api.isSimulationError(result) || !result.result) throw new Error('STELLAR_READ_FAILED');
  return scValToNative(result.result.retval);
}

async function balanceOf(at: StellarCctpNetwork, contract: string, owner: string) {
  const args = [new Address(owner).toScVal()];
  return BigInt((await read(at, contract, { method: 'balance', args })) as bigint);
}

/** USDC and XLM, both with the 7 decimals Stellar uses. */
export async function readStellarBalances(
  at: StellarCctpNetwork,
  owner: string
): Promise<{ readonly usdc: bigint; readonly coin: bigint }> {
  const { usdcSac, xlmSac } = getStellarNetworkContracts(at.network);
  const [usdc, coin] = await Promise.all([
    balanceOf(at, usdcSac, owner),
    balanceOf(at, xlmSac, owner),
  ]);
  return { usdc, coin };
}

async function sign(at: StellarCctpNetwork, secret: string, contract: string, call: ReadCall) {
  const signer = Keypair.fromSecret(secret);
  const server = connect(at);
  const tx = invocation(at, await server.getAccount(signer.publicKey()), contract, call);
  const signed = assembleSorobanSubmission(tx, await server.simulateTransaction(tx));
  signed.sign(signer);
  return {
    txHash: bytesToHex(signed.hash()),
    raw: signed.toXDR(),
    expiresAt: Number(signed.timeBounds?.maxTime),
    cost: BigInt(signed.fee),
  };
}

/** Sends once. The answer is ignored, because only the network can say what became of it. */
export async function sendStellarTransaction(at: StellarCctpNetwork, raw: string): Promise<void> {
  const { networkPassphrase } = getStellarNetworkContracts(at.network);
  await connect(at)
    .sendTransaction(TransactionBuilder.fromXdr(raw, networkPassphrase))
    .catch(() => undefined);
}

/**
 * Signs the burn without sending it. Raising the allowance moves no money, so ask again after it.
 * https://developers.circle.com/cctp/references/stellar-contracts.md
 */
export async function signStellarBurn(
  at: StellarCctpNetwork,
  secret: string,
  burn: StellarCctpBurn,
  maxCost?: bigint
): Promise<SignedStellarBurn | 'allowance_raised' | 'balance_too_low' | 'cost_too_high'> {
  const owner = new Address(stellarAddress(secret)).toScVal();
  const { usdcSac, tokenMessengerMinter } = getStellarNetworkContracts(at.network);
  const minter = new Address(tokenMessengerMinter).toScVal();
  const amount = burn.amount * 10n;
  const [balance, allowance] = await Promise.all([
    balanceOf(at, usdcSac, stellarAddress(secret)),
    read(at, usdcSac, { method: 'allowance', args: [owner, minter] }),
  ]);
  if (balance < amount) return 'balance_too_low';
  const tooHigh = ({ cost }: SignedStellarBurn) => maxCost !== undefined && cost > maxCost;
  if (BigInt(allowance as bigint) < amount) {
    const { sequence } = await callSorobanJsonRpc<{ readonly sequence: number }>(
      globalThis.fetch,
      nodeUrl(at),
      'getLatestLedger'
    );
    const args = [owner, minter, i128(amount), u32(sequence + ALLOWANCE_LEDGERS)];
    const raised = await sign(at, secret, usdcSac, { method: 'approve', args });
    if (tooHigh(raised)) return 'cost_too_high';
    await sendStellarTransaction(at, raised.raw);
    return 'allowance_raised';
  }
  const signed = await sign(at, secret, tokenMessengerMinter, {
    method: 'deposit_for_burn_with_hook',
    args: [
      owner,
      i128(amount),
      u32(burn.destinationDomain),
      fixed(burn.mintRecipient),
      new Address(usdcSac).toScVal(),
      fixed(burn.destinationCaller),
      i128(burn.maxFee * 10n),
      u32(burn.finality),
      fixed(burn.hookData),
    ],
  });
  return tooHigh(signed) ? 'cost_too_high' : signed;
}

/** `expired` is proof. The node has closed a ledger past the deadline and still knows that time. */
export async function readStellarTransaction(
  at: StellarCctpNetwork,
  sent: { readonly txHash: string; readonly expiresAt?: number }
): Promise<'confirmed' | 'failed' | 'expired' | 'pending'> {
  const found = await callSorobanJsonRpc<{
    readonly status: string;
    readonly latestLedgerCloseTime: string | number;
    readonly oldestLedgerCloseTime: string | number;
  }>(globalThis.fetch, nodeUrl(at), 'getTransaction', { hash: sent.txHash });
  if (found.status === 'SUCCESS') return 'confirmed';
  if (found.status === 'FAILED') return 'failed';
  if (found.status !== 'NOT_FOUND') throw new Error('STELLAR_READ_FAILED');
  return sent.expiresAt !== undefined &&
    Number(found.latestLedgerCloseTime) > sent.expiresAt &&
    Number(found.oldestLedgerCloseTime) < sent.expiresAt - VALID_FOR_SECONDS
    ? 'expired'
    : 'pending';
}

/** Circle lets each message be used once, so a used nonce means the money was minted. */
export async function isStellarMessageUsed(
  at: StellarCctpNetwork,
  nonce: string
): Promise<boolean> {
  const { messageTransmitter } = getStellarNetworkContracts(at.network);
  const used = await read(at, messageTransmitter, {
    method: 'is_nonce_used',
    args: [fixed(nonce)],
  });
  if (typeof used !== 'boolean') throw new Error('STELLAR_READ_FAILED');
  return used;
}
