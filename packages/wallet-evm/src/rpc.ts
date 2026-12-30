import type { ArcFetch } from './arc-live';
import { EVM_PINNED_CONTRACTS, type EvmSupportedNetwork } from './constants';

const RPC_TIMEOUT_MS = 10_000;
export const HEX_QUANTITY_RE = /^0x(?:0|[1-9a-fA-F][0-9a-fA-F]{0,63})$/;
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

export function parseHexSafeNonNegativeInt(raw: unknown): number | null {
  if (typeof raw !== 'string' || !HEX_QUANTITY_RE.test(raw)) {
    return null;
  }
  const value = BigInt(raw);
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) {
    return null;
  }
  return Number(value);
}

export class TransferRejected extends Error {
  constructor() {
    super('EVM_SIMULATION_REJECTED');
  }
}

export async function callEvmJsonRpc(
  fetchImpl: ArcFetch,
  rpcUrl: string,
  method: string,
  params: readonly unknown[]
): Promise<unknown> {
  const response = await fetchImpl(rpcUrl, {
    method: 'POST',
    redirect: 'manual',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method,
      params,
    }),
    signal: AbortSignal.timeout(RPC_TIMEOUT_MS),
  });
  if (!response.ok) {
    throw new Error(`EVM RPC "${method}" returned HTTP ${response.status}.`);
  }
  const payload: unknown = await response.json();
  if (!isRecord(payload) || payload.jsonrpc !== '2.0' || payload.id !== 1) {
    throw new Error(`EVM RPC "${method}" returned an invalid JSON-RPC envelope.`);
  }
  if (payload['error'] !== undefined) {
    const errObj = isRecord(payload['error']) ? payload['error'] : undefined;
    const message = typeof errObj?.message === 'string' ? errObj.message : '';
    const code = Number.isSafeInteger(errObj?.code) ? errObj?.code : 'unknown';
    if (
      (method === 'eth_call' || method === 'eth_estimateGas') &&
      (errObj?.code === 3 ||
        errObj?.code === -32003 ||
        /execution reverted|insufficient funds|transfer amount exceeds balance/i.test(message))
    ) {
      throw new TransferRejected();
    }
    throw new Error(`EVM RPC "${method}" error (${code})`);
  }
  if (!('result' in payload)) {
    throw new Error(`EVM RPC "${method}" response is missing result.`);
  }
  return payload['result'];
}

export async function assertEvmChain(
  fetchImpl: ArcFetch,
  rpcUrl: string,
  network: EvmSupportedNetwork
) {
  const chainId = parseHexSafeNonNegativeInt(
    await callEvmJsonRpc(fetchImpl, rpcUrl, 'eth_chainId', [])
  );
  if (chainId !== EVM_PINNED_CONTRACTS.networks[network].chainId) {
    throw new Error('CHAIN_ID_MISMATCH: EVM RPC is not on the requested network.');
  }
}
