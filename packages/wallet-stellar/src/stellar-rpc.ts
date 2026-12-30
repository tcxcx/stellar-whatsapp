import {
  Account,
  BASE_FEE,
  Contract,
  scValToNative,
  StrKey,
  TransactionBuilder,
  xdr,
} from '@stellar/stellar-sdk';
import { getStellarNetworkContracts, type StellarNetwork } from './constants';

export type StellarFetch = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

export type Wait = (ms: number) => Promise<void>;
export const pause: Wait = (ms) => new Promise((done) => setTimeout(done, ms));

interface SorobanJsonRpcResponse<T> {
  readonly result?: T;
  readonly error?: { readonly code?: number; readonly message?: string };
}

// "preflight queue full; retry later"
const NODE_BUSY = -32004;

/** For reads only, because a busy node is asked again. */
export async function callSorobanJsonRpc<T>(
  fetchImpl: StellarFetch,
  rpcUrl: string,
  method: string,
  params?: Record<string, unknown>,
  tries = 3
): Promise<T> {
  const res = await fetchImpl(rpcUrl, {
    method: 'POST',
    redirect: 'manual',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method,
      ...(params ? { params } : {}),
    }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) {
    throw new Error(`Soroban RPC "${method}" returned HTTP ${res.status}.`);
  }
  const json = (await res.json()) as SorobanJsonRpcResponse<T>;
  if (json.error?.code === NODE_BUSY && tries > 1) {
    await pause(500);
    return callSorobanJsonRpc(fetchImpl, rpcUrl, method, params, tries - 1);
  }
  if (json.error) {
    throw new Error(
      `Soroban RPC "${method}" error: ${json.error.message ?? String(json.error.code ?? 'unknown')}`
    );
  }
  if (!json.result) {
    throw new Error(`Soroban RPC "${method}" returned an empty result.`);
  }
  return json.result;
}

const READ_ONLY_PUBLIC_KEY = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF';

export interface StellarNode {
  readonly network: StellarNetwork;
  readonly sorobanRpcUrl?: string;
  readonly fetchImpl?: StellarFetch;
}

function nodeUrl({ network, sorobanRpcUrl }: StellarNode): string {
  const url = sorobanRpcUrl?.trim() || getStellarNetworkContracts(network).sorobanRpcUrl;
  if (!URL.canParse(url) || new URL(url).protocol !== 'https:') throw new Error('invalid_rpc_url');
  return url;
}

/** What the contract answers, or null when it refuses the call. Throws when the node is no help. */
export async function readStellarContract(
  node: StellarNode,
  contract: string,
  method: string,
  ...args: xdr.ScVal[]
): Promise<{ readonly value: xdr.ScVal; readonly ledger: number } | null> {
  const transaction = new TransactionBuilder(new Account(READ_ONLY_PUBLIC_KEY, '0'), {
    fee: BASE_FEE,
    networkPassphrase: getStellarNetworkContracts(node.network).networkPassphrase,
  })
    .addOperation(new Contract(contract).call(method, ...args))
    .setTimeout(30)
    .build();
  const { latestLedger, results, error, restorePreamble } = await callSorobanJsonRpc<{
    latestLedger: number;
    error?: unknown;
    restorePreamble?: unknown;
    results?: { xdr: string }[];
  }>(node.fetchImpl ?? fetch, nodeUrl(node), 'simulateTransaction', {
    transaction: transaction.toXdr(),
  });
  if (error || restorePreamble) return null;
  if (
    !Number.isSafeInteger(latestLedger) ||
    latestLedger <= 0 ||
    results?.length !== 1 ||
    typeof results[0]?.xdr !== 'string'
  )
    throw new Error('malformed_contract_response');
  return { value: xdr.ScVal.fromXdr(results[0].xdr, 'base64'), ledger: latestLedger };
}

/** The one transfer of `token` to `to` that a confirmed transaction made, or null without proof. */
export async function readStellarTransfer(
  input: StellarNode & {
    readonly token: string;
    readonly from?: string;
    readonly to: string;
    readonly txHash: string;
    readonly ledger?: number;
  }
): Promise<{ readonly amountMinor: string; readonly ledger: number } | null> {
  if (!/^[a-f0-9]{64}$/i.test(input.txHash)) return null;
  try {
    const result = await callSorobanJsonRpc<{
      status: string;
      txHash: string;
      ledger: number;
      resultMetaXdr: string;
    }>(input.fetchImpl ?? fetch, nodeUrl(input), 'getTransaction', { hash: input.txHash });
    if (
      result.status !== 'SUCCESS' ||
      result.txHash.toLowerCase() !== input.txHash.toLowerCase() ||
      !Number.isSafeInteger(result.ledger) ||
      result.ledger <= 0 ||
      (input.ledger !== undefined && input.ledger !== result.ledger)
    )
      return null;
    const meta = xdr.TransactionMeta.fromXdr(result.resultMetaXdr, 'base64');
    const events =
      meta.type === 'v4'
        ? meta.v4.operations.flatMap((op) => op.events)
        : meta.type === 'v3'
          ? (meta.v3.sorobanMeta?.events ?? [])
          : [];
    let amount: bigint | undefined;
    for (const event of events) {
      if (
        event.type.name !== 'contract' ||
        !event.contractId ||
        StrKey.encodeContract(event.contractId.toBytes()) !== input.token
      )
        continue;
      const { topics, data } = event.body.v0;
      if (
        topics[0]?.type !== 'scvSymbol' ||
        scValToNative(topics[0]) !== 'transfer' ||
        topics[1]?.type !== 'scvAddress' ||
        (input.from !== undefined && scValToNative(topics[1]) !== input.from) ||
        topics[2]?.type !== 'scvAddress' ||
        scValToNative(topics[2]) !== input.to
      )
        continue;
      const decoded: unknown = scValToNative(data);
      const raw =
        typeof decoded === 'object' && decoded !== null && 'amount' in decoded
          ? decoded.amount
          : decoded;
      if (amount !== undefined || typeof raw !== 'bigint' || raw <= 0n) return null;
      amount = raw;
    }
    return amount ? { amountMinor: amount.toString(), ledger: result.ledger } : null;
  } catch {
    return null;
  }
}
