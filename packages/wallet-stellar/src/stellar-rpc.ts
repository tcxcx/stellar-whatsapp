export type StellarFetch = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

interface SorobanJsonRpcResponse<T> {
  readonly result?: T;
  readonly error?: { readonly code?: number; readonly message?: string };
}

export async function callSorobanJsonRpc<T>(
  fetchImpl: StellarFetch,
  rpcUrl: string,
  method: string,
  params?: Record<string, unknown>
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
