import wasmAsset from './wasm/memory_core.wasm';

const TEXT_ENCODER = new TextEncoder();
const TEXT_DECODER = new TextDecoder();

const MEMORY_AUTH_DOMAIN = 'memory:brain:v1';
const SIGNATURE_HEADER_NAME = 'X-Memory-Signature';
const DEFAULT_MAX_AUTH_SKEW_SECS = 300;

const SNAPSHOT_TABLE_SQL = `
CREATE TABLE IF NOT EXISTS _wasm_engine_state (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  snapshot_json TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
`;

const MUTATING_PATHS = new Set([
  '/v1/memories/store',
  '/v1/memories/delete',
  '/v1/memories/dreamcycle',
  '/v1/knowledge/ingest',
  '/v1/knowledge/withdraw',
  '/v1/graph/traverse',
  '/v1/vault/credentials/seal',
  '/v1/vault/credentials/revoke',
  '/v1/jobs/sequences/advance',
]);

const ERASE_PATH = '/v1/memories/erase';
const NO_SCOPE = 'brain:default';

let cachedWasmModulePromise = null;

function bytesToHex(bytes) {
  let out = '';
  for (let i = 0; i < bytes.length; i += 1) {
    out += bytes[i].toString(16).padStart(2, '0');
  }
  return out;
}

function constantTimeEqualStrings(a, b) {
  const bytesA = TEXT_ENCODER.encode(a);
  const bytesB = TEXT_ENCODER.encode(b);
  if (bytesA.length !== bytesB.length) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < bytesA.length; i += 1) {
    diff |= bytesA[i] ^ bytesB[i];
  }
  return diff === 0;
}

function randomEntropyHex(numBytes = 32) {
  const buf = new Uint8Array(numBytes);
  crypto.getRandomValues(buf);
  return bytesToHex(buf);
}

async function sha256Hex(raw) {
  const bytes = typeof raw === 'string' ? TEXT_ENCODER.encode(raw) : raw;
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return bytesToHex(new Uint8Array(digest));
}

export async function signMemoryRequest(secret, timestampSecs, method, path, bodyText = '') {
  const bodyHash = await sha256Hex(bodyText);
  const canonical = `${MEMORY_AUTH_DOMAIN}\n${timestampSecs}\n${method.toUpperCase()}\n${path}\n${bodyHash}`;
  const key = await crypto.subtle.importKey(
    'raw',
    TEXT_ENCODER.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sigBuf = await crypto.subtle.sign('HMAC', key, TEXT_ENCODER.encode(canonical));
  return `t=${timestampSecs},v1=${bytesToHex(new Uint8Array(sigBuf))}`;
}

export async function verifyMemoryRequestAuth({
  authorizationHeader,
  signatureHeader,
  expectedApiKey,
  hmacSecret,
  method,
  path,
  bodyText,
  nowSecs,
  maxSkewSecs = DEFAULT_MAX_AUTH_SKEW_SECS,
}) {
  if (!expectedApiKey || !hmacSecret) {
    return { ok: false, error: 'memory auth secrets are not configured' };
  }
  if (!authorizationHeader || !authorizationHeader.startsWith('Bearer ')) {
    return { ok: false, error: 'missing Bearer authorization header' };
  }
  const providedToken = authorizationHeader.slice('Bearer '.length);
  if (!constantTimeEqualStrings(providedToken, expectedApiKey)) {
    return { ok: false, error: 'invalid Bearer token' };
  }
  if (!signatureHeader) {
    return { ok: false, error: 'missing X-Memory-Signature header' };
  }

  let ts = null;
  let v1 = null;
  for (const part of signatureHeader.split(',')) {
    const trimmed = part.trim();
    if (trimmed.startsWith('t=')) {
      const raw = trimmed.slice(2);
      if (!/^\d+$/.test(raw) || ts !== null) {
        return { ok: false, error: 'malformed signature timestamp' };
      }
      ts = Number(raw);
    } else if (trimmed.startsWith('v1=')) {
      const raw = trimmed.slice(3);
      if (!/^[0-9a-fA-F]{64}$/.test(raw) || v1 !== null) {
        return { ok: false, error: 'malformed signature digest' };
      }
      v1 = raw.toLowerCase();
    } else {
      return { ok: false, error: 'unexpected signature header field' };
    }
  }
  if (ts === null || v1 === null) {
    return { ok: false, error: 'incomplete signature header' };
  }
  if (Math.abs(nowSecs - ts) > maxSkewSecs) {
    return { ok: false, error: 'signature timestamp outside replay window' };
  }
  const expectedHeader = await signMemoryRequest(hmacSecret, ts, method, path, bodyText);
  const expectedV1 = expectedHeader.split(',v1=')[1] ?? '';
  if (!constantTimeEqualStrings(v1, expectedV1)) {
    return { ok: false, error: 'HMAC signature mismatch' };
  }
  return { ok: true, timestampSecs: ts };
}

export async function loadWasmModule(override) {
  if (override instanceof WebAssembly.Module) {
    return override;
  }
  if (wasmAsset instanceof WebAssembly.Module) {
    return wasmAsset;
  }
  if (!cachedWasmModulePromise) {
    cachedWasmModulePromise = (async () => {
      const target =
        typeof wasmAsset === 'string' && wasmAsset.startsWith('/')
          ? wasmAsset
          : new URL('./wasm/memory_core.wasm', import.meta.url);
      if (typeof Bun !== 'undefined') {
        const bytes = await Bun.file(target).arrayBuffer();
        return WebAssembly.compile(bytes);
      }
      const { readFile } = await import('node:fs/promises');
      const bytes = await readFile(target);
      return WebAssembly.compile(bytes);
    })();
  }
  return cachedWasmModulePromise;
}

export class WasmMemoryBridge {
  constructor(instance) {
    this.instance = instance;
    this.memory = instance.exports.memory;
    this.allocFn = instance.exports.alloc;
    this.deallocFn = instance.exports.dealloc;
    this.handleFn = instance.exports.memory_handle_json_request;
    this.abiVersionFn = instance.exports.memory_abi_version;
  }

  static async create(wasmModuleOverride) {
    const mod = await loadWasmModule(wasmModuleOverride);
    const instance = await WebAssembly.instantiate(mod, {});
    return new WasmMemoryBridge(instance);
  }

  abiVersion() {
    return typeof this.abiVersionFn === 'function' ? Number(this.abiVersionFn()) : 1;
  }

  dispatch(envelope) {
    const reqBytes = TEXT_ENCODER.encode(JSON.stringify(envelope));
    const reqPtr = this.allocFn(reqBytes.length);
    if (reqPtr === 0) {
      throw new Error('WASM alloc returned null pointer');
    }
    let respPtr = 0;
    let respLen = 0;
    try {
      new Uint8Array(this.memory.buffer, reqPtr, reqBytes.length).set(reqBytes);
      const packed = this.handleFn(reqPtr, reqBytes.length);
      respPtr = Number(packed >> 32n);
      respLen = Number(packed & 0xffffffffn);
      if (respPtr === 0) {
        throw new Error('WASM memory_handle_json_request returned null response pointer');
      }
      const respCopy = new Uint8Array(this.memory.buffer, respPtr, respLen).slice();
      return JSON.parse(TEXT_DECODER.decode(respCopy));
    } finally {
      this.deallocFn(reqPtr, reqBytes.length);
      if (respPtr !== 0) {
        this.deallocFn(respPtr, respLen);
      }
    }
  }
}

function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  });
}

function extractPartitionKey(path, parsedBody) {
  if (path.startsWith('/v1/vault/')) {
    const wsId = parsedBody?.workspace_id;
    return typeof wsId === 'string' && wsId.length > 0 ? `vault:${wsId}` : 'vault:default';
  }
  const scope = parsedBody?.scope;
  if (scope?.kind === 'workspace' && typeof scope.workspace_id === 'string') {
    return `ws:${scope.workspace_id}`;
  }
  if (scope?.kind === 'personal' && typeof scope.user_id === 'string') {
    return `usr:${scope.user_id}`;
  }
  return NO_SCOPE;
}

const erased = () => jsonResponse({ status: 200, ok: true, data: { erased: true } });

class BaseMemoryDurableObject {
  constructor(ctx, env, mode) {
    this.ctx = ctx;
    this.env = env;
    this.mode = mode;
    this.bridge = null;
  }

  async load() {
    const bridge = await WasmMemoryBridge.create(this.env?.MEMORY_WASM);
    const sql = this.ctx?.storage?.sql;
    if (sql && typeof sql.exec === 'function') {
      const schemaResp = bridge.dispatch({
        method: 'GET',
        path: '/v1/schema',
        body: null,
        now_secs: Math.floor(Date.now() / 1000),
      });
      const ddl = this.mode === 'vault' ? schemaResp.data?.vault_sql : schemaResp.data?.brain_sql;
      if (typeof ddl === 'string' && ddl.length > 0) {
        sql.exec(ddl);
      }
      sql.exec(SNAPSHOT_TABLE_SQL);
      const rows = sql.exec('SELECT snapshot_json FROM _wasm_engine_state WHERE id = 1').toArray();
      if (rows.length > 0 && typeof rows[0]?.snapshot_json === 'string') {
        bridge.dispatch({
          method: 'POST',
          path: '/_internal/restore',
          body: JSON.parse(rows[0].snapshot_json),
          now_secs: Math.floor(Date.now() / 1000),
        });
      }
    }
    this.bridge = bridge;
  }

  persistSnapshot(nowSecs) {
    const sql = this.ctx?.storage?.sql;
    if (!sql || typeof sql.exec !== 'function') {
      return;
    }
    const snap = this.bridge.dispatch({
      method: 'POST',
      path: '/_internal/snapshot',
      body: null,
      now_secs: nowSecs,
    });
    if (snap.ok) {
      sql.exec(
        'INSERT OR REPLACE INTO _wasm_engine_state (id, snapshot_json, updated_at) VALUES (1, ?, ?)',
        JSON.stringify(snap.data),
        nowSecs
      );
    }
  }

  async fetch(request) {
    const payload = await request.json();
    if (payload.path === ERASE_PATH) {
      this.bridge = null;
      await this.ctx.storage.deleteAll();
      return erased();
    }
    while (!this.bridge) await this.load();
    // Nothing may wait from here to the save. An erase could come in between, and the save would
    // write back what it removed.
    const response = this.bridge.dispatch(payload);
    const reinforcesMemory =
      payload.path === '/v1/memories/query' && payload.body?.reinforce !== false;
    if (response.ok && (reinforcesMemory || MUTATING_PATHS.has(payload.path))) {
      this.persistSnapshot(payload.now_secs ?? Math.floor(Date.now() / 1000));
    }
    return jsonResponse(response, response.status ?? 200);
  }
}

export class MemoryBrainDO extends BaseMemoryDurableObject {
  constructor(ctx, env) {
    super(ctx, env, 'brain');
  }
}

export class MemoryVaultDO extends BaseMemoryDurableObject {
  constructor(ctx, env) {
    super(ctx, env, 'vault');
  }
}

export function createLocalMemoryRuntime(options = {}) {
  const bridges = new Map();
  const wasmModule = options.wasmModule;

  async function getBridge(partitionKey) {
    let bridge = bridges.get(partitionKey);
    if (!bridge) {
      bridge = await WasmMemoryBridge.create(wasmModule);
      bridges.set(partitionKey, bridge);
    }
    return bridge;
  }

  async function handleFetch(request, env = {}) {
    const url = new URL(request.url);
    const path = url.pathname;
    const method = request.method.toUpperCase();
    const nowSecs =
      typeof options.nowSecs === 'function' ? options.nowSecs() : Math.floor(Date.now() / 1000);

    if (path.startsWith('/_internal/')) {
      return jsonResponse({ status: 404, ok: false, data: null, error: 'not found' }, 404);
    }

    if (method === 'GET' && path === '/health') {
      const bridge = await getBridge('brain:health');
      const res = bridge.dispatch({
        method: 'GET',
        path: '/health',
        body: null,
        now_secs: nowSecs,
      });
      return jsonResponse(res, res.status ?? 200);
    }

    if (!path.startsWith('/v1/')) {
      return jsonResponse(
        { status: 404, ok: false, data: null, error: `unknown route: ${method} ${path}` },
        404
      );
    }

    const rawBody = method === 'GET' || method === 'HEAD' ? '' : await request.text();
    const expectedApiKey = env.MEMORY_API_KEY ?? '';
    const hmacSecret = env.MEMORY_HMAC_SECRET ?? '';
    const maxSkewSecs = Number(env.MEMORY_AUTH_MAX_SKEW_SECS ?? DEFAULT_MAX_AUTH_SKEW_SECS);
    const authHeader = request.headers.get('authorization') ?? '';
    const sigHeader = request.headers.get(SIGNATURE_HEADER_NAME) ?? '';

    const authCheck = await verifyMemoryRequestAuth({
      authorizationHeader: authHeader,
      signatureHeader: sigHeader,
      expectedApiKey,
      hmacSecret,
      method,
      path,
      bodyText: rawBody,
      nowSecs,
      maxSkewSecs,
    });
    if (!authCheck.ok) {
      return jsonResponse({ status: 401, ok: false, data: null, error: authCheck.error }, 401);
    }

    let parsedBody = null;
    if (rawBody.length > 0) {
      try {
        parsedBody = JSON.parse(rawBody);
      } catch {
        return jsonResponse(
          { status: 400, ok: false, data: null, error: 'invalid JSON body' },
          400
        );
      }
    }

    const envelope = {
      method,
      path,
      body: parsedBody,
      now_secs: nowSecs,
      entropy_hex: path.startsWith('/v1/vault/') ? randomEntropyHex(32) : undefined,
      encryption_key_hex: path.startsWith('/v1/vault/') ? env.MEMORY_ENCRYPTION_KEY : undefined,
      auth: {
        authorization_header: authHeader,
        signature_header: sigHeader,
        expected_api_key: expectedApiKey,
        hmac_secret: hmacSecret,
        raw_body: rawBody,
        max_skew_secs: maxSkewSecs,
      },
    };

    const partitionKey = extractPartitionKey(path, parsedBody);
    if (path === ERASE_PATH && partitionKey === NO_SCOPE) {
      return jsonResponse({ status: 400, ok: false, data: null, error: 'scope is required' }, 400);
    }
    const isVault = path.startsWith('/v1/vault/');
    const namespace = isVault ? env.MEMORY_VAULT : env.MEMORY_BRAIN;

    if (namespace && typeof namespace.idFromName === 'function') {
      const id = namespace.idFromName(partitionKey);
      const stub = namespace.get(id);
      return stub.fetch('https://memory.internal/dispatch', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(envelope),
      });
    }

    if (path === ERASE_PATH) {
      bridges.delete(partitionKey);
      return erased();
    }
    const bridge = await getBridge(partitionKey);
    const res = bridge.dispatch(envelope);
    return jsonResponse(res, res.status ?? 200);
  }

  return { fetch: handleFetch, getBridge, bridges };
}

const defaultRuntime = createLocalMemoryRuntime();

export default {
  async fetch(request, env) {
    return defaultRuntime.fetch(request, env);
  },
};
