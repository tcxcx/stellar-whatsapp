export const MEMORY_AUTH_DOMAIN: string;
export const SIGNATURE_HEADER_NAME: string;
export const DEFAULT_MAX_AUTH_SKEW_SECS: number;

export interface WasmDispatchResponse<T = unknown> {
  status: number;
  ok: boolean;
  data: T;
  error?: string;
}

export interface MemoryWorkerEnv {
  MEMORY_API_KEY?: string;
  MEMORY_HMAC_SECRET?: string;
  MEMORY_ENCRYPTION_KEY?: string;
  MEMORY_AUTH_MAX_SKEW_SECS?: string;
  MEMORY_BRAIN?: DurableObjectNamespaceLike;
  MEMORY_VAULT?: DurableObjectNamespaceLike;
  MEMORY_WASM?: WebAssembly.Module;
}

export interface DurableObjectNamespaceLike {
  idFromName(name: string): unknown;
  get(id: unknown): { fetch(input: string | Request, init?: RequestInit): Promise<Response> };
}

export function signMemoryRequest(
  secret: string,
  timestampSecs: number,
  method: string,
  path: string,
  bodyText?: string
): Promise<string>;

export function verifyMemoryRequestAuth(params: {
  authorizationHeader: string;
  signatureHeader: string;
  expectedApiKey: string;
  hmacSecret: string;
  method: string;
  path: string;
  bodyText: string;
  nowSecs: number;
  maxSkewSecs?: number;
}): Promise<{ ok: true; timestampSecs: number } | { ok: false; error: string }>;

export function loadWasmModule(override?: WebAssembly.Module): Promise<WebAssembly.Module>;

export class WasmMemoryBridge {
  static create(wasmModuleOverride?: WebAssembly.Module): Promise<WasmMemoryBridge>;
  abiVersion(): number;
  dispatch<T = Record<string, unknown>>(envelope: Record<string, unknown>): WasmDispatchResponse<T>;
}

export class MemoryBrainDO {
  constructor(ctx: unknown, env: MemoryWorkerEnv);
  fetch(request: Request): Promise<Response>;
}

export class MemoryVaultDO {
  constructor(ctx: unknown, env: MemoryWorkerEnv);
  fetch(request: Request): Promise<Response>;
}

export function createLocalMemoryRuntime(options?: {
  wasmModule?: WebAssembly.Module;
  nowSecs?: () => number;
}): {
  fetch(request: Request, env?: MemoryWorkerEnv): Promise<Response>;
  getBridge(partitionKey: string): Promise<WasmMemoryBridge>;
  bridges: Map<string, WasmMemoryBridge>;
};

declare const worker: {
  fetch(request: Request, env?: MemoryWorkerEnv): Promise<Response>;
};

export default worker;
