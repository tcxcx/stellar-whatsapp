/** How this Worker reads a Stellar contract, signs one call to it and learns what became of it. */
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

export interface StellarNode {
  readonly network: StellarNetwork;
  readonly rpcUrl?: string;
}

export interface SignedStellarCall {
  readonly txHash: string;
  readonly raw: string;
  /** Unix seconds. After a ledger closes past this, the network will never accept it. */
  readonly expiresAt: number;
  /** The most the network can charge for it, in stroops. */
  readonly cost: bigint;
}

interface ContractCall {
  readonly method: string;
  readonly args: xdr.ScVal[];
}

const VALID_FOR_SECONDS = 120;

export const nodeUrl = ({ network, rpcUrl }: StellarNode) =>
  rpcUrl?.trim() || getStellarNetworkContracts(network).sorobanRpcUrl;
const connect = (at: StellarNode) => new rpc.Server(nodeUrl(at), { timeout: 10_000 });

export const scAddress = (address: string) => new Address(address).toScVal();
export const scBytes = (hex: string) =>
  xdr.ScVal.scvBytes(Uint8Array.from(hex.slice(2).match(/../g) ?? [], (b) => parseInt(b, 16)));
export const scI128 = (value: bigint) => nativeToScVal(value, { type: 'i128' });

export function stellarAddress(secret: string): string {
  if (!StrKey.isValidEd25519SecretSeed(secret)) throw new Error('Invalid Stellar secret.');
  const address = Keypair.fromSecret(secret).publicKey();
  if (address === STELLAR_PINNED_CONTRACTS.sharedDeployerAddress)
    throw new Error('The shared deployer account cannot hold funds.');
  return address;
}

function invocation(at: StellarNode, source: Account, contract: string, call: ContractCall) {
  return new TransactionBuilder(source, {
    fee: BASE_FEE,
    networkPassphrase: getStellarNetworkContracts(at.network).networkPassphrase,
  })
    .addOperation(new Contract(contract).call(call.method, ...call.args))
    .setTimeout(VALID_FOR_SECONDS)
    .build();
}

export async function readContract(
  at: StellarNode,
  contract: string,
  call: ContractCall
): Promise<unknown> {
  // Reading needs a well-formed source account, not one that exists or signs.
  const source = new Account(getStellarNetworkContracts(at.network).usdcClassicIssuer, '0');
  const result = await connect(at).simulateTransaction(invocation(at, source, contract, call));
  if (rpc.Api.isSimulationError(result) || !result.result) throw new Error('STELLAR_READ_FAILED');
  return scValToNative(result.result.retval);
}

export async function readTokenBalance(at: StellarNode, contract: string, owner: string) {
  const args = [scAddress(owner)];
  return BigInt((await readContract(at, contract, { method: 'balance', args })) as bigint);
}

/** USDC and XLM, both with the 7 decimals Stellar uses. */
export async function readStellarBalances(
  at: StellarNode,
  owner: string
): Promise<{ readonly usdc: bigint; readonly coin: bigint }> {
  const { usdcSac, xlmSac } = getStellarNetworkContracts(at.network);
  const [usdc, coin] = await Promise.all([
    readTokenBalance(at, usdcSac, owner),
    readTokenBalance(at, xlmSac, owner),
  ]);
  return { usdc, coin };
}

export async function signContractCall(
  at: StellarNode,
  secret: string,
  contract: string,
  call: ContractCall
): Promise<SignedStellarCall> {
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
export async function sendStellarTransaction(at: StellarNode, raw: string): Promise<void> {
  const { networkPassphrase } = getStellarNetworkContracts(at.network);
  const { status } = await connect(at).sendTransaction(
    TransactionBuilder.fromXdr(raw, networkPassphrase)
  );
  if (status === 'ERROR' || status === 'TRY_AGAIN_LATER') throw new Error(`STELLAR_SEND_${status}`);
}

/** `expired` is proof. The node has closed a ledger past the deadline and still knows that time. */
export async function readStellarTransaction(
  at: StellarNode,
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
