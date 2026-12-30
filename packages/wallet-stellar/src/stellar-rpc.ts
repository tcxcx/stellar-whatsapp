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
