import type { HarnessScope } from '@stellar-whatsapp/harness';

export const RUST_MEMORY_AUTH_DOMAIN = 'memory:brain:v1';
export const RUST_MEMORY_SIGNATURE_HEADER = 'X-Memory-Signature';

const TEXT_ENCODER = new TextEncoder();

export interface RustMemoryFetcher {
  fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response>;
}

export type RustScopeKey =
  | { readonly kind: 'personal'; readonly user_id: string }
  | { readonly kind: 'workspace'; readonly workspace_id: string };

export const MEMORY_KINDS = ['fact', 'preference', 'decision', 'procedure', 'correction'] as const;
export type RustMemoryKind = (typeof MEMORY_KINDS)[number];
export type RustVisibilityTier = 'standard' | 'admin_private';
export type RustViewerRole = 'member' | 'admin' | 'owner';

export interface RustViewerPrincipal {
  readonly user_id: string;
  readonly workspace_id?: string | null;
  readonly role?: RustViewerRole;
  readonly allow_admin_private?: boolean;
}

export interface RustMemoryRecord {
  readonly id: string;
  readonly scope: RustScopeKey;
  readonly visibility: RustVisibilityTier;
  readonly kind: RustMemoryKind;
  readonly content: string;
  readonly content_sha256: string;
  readonly confidence: number;
  readonly base_salience: number;
  readonly salience: number;
  readonly recall_count: number;
  readonly is_owner_correction: boolean;
  readonly superseded_by: string | null;
  readonly source_id: string | null;
  readonly created_at_secs: number;
  readonly updated_at_secs: number;
  readonly last_recalled_at_secs: number | null;
  readonly pruned: boolean;
}

export interface RustMemoryHit {
  readonly memory: RustMemoryRecord;
  readonly score: number;
  readonly cosine_similarity: number;
}

export type RustStoreMemoryOutcome =
  | { readonly status: 'created'; readonly memory: RustMemoryRecord }
  | { readonly status: 'deduplicated'; readonly existing_id: string; readonly similarity: number }
  | {
      readonly status: 'corrected';
      readonly memory: RustMemoryRecord;
      readonly superseded_id: string | null;
    }
  | { readonly status: 'skipped_echo'; readonly reason: string };

export interface RustStoreMemoryRequest {
  readonly scope: RustScopeKey;
  readonly visibility?: RustVisibilityTier;
  readonly kind?: RustMemoryKind;
  readonly content: string;
  readonly confidence?: number;
  readonly salience?: number;
  readonly is_owner_correction?: boolean;
  readonly supersedes_id?: string | null;
  readonly source_id?: string | null;
  readonly recent_assistant_turns?: readonly string[];
  readonly now_secs?: number;
}

export interface RustQueryMemoriesRequest {
  readonly viewer: RustViewerPrincipal;
  readonly scope: RustScopeKey;
  readonly query: string;
  readonly limit?: number;
  readonly reinforce?: boolean;
  readonly now_secs?: number;
}

export interface RustDeleteMemoryRequest {
  readonly viewer: RustViewerPrincipal;
  readonly scope: RustScopeKey;
  readonly memory_id: string;
}

export interface RustContextPacketItem {
  readonly id: string;
  readonly source_id: string;
  readonly provenance: string;
  readonly rrf_score: number;
  readonly bm25_score: number;
  readonly semantic_score: number;
  readonly usage_boost: number;
  readonly fenced: boolean;
  readonly rendered_text: string;
  readonly estimated_tokens: number;
  readonly byte_len: number;
}

export interface RustContextPacket {
  readonly scope_key: string;
  readonly query: string;
  readonly items: readonly RustContextPacketItem[];
  readonly rendered_context: string;
  readonly used_tokens: number;
  readonly used_bytes: number;
  readonly truncated_candidates: number;
  readonly packet_sha256: string;
}

export interface RustContextPacketRequest {
  readonly viewer: RustViewerPrincipal;
  readonly scope: RustScopeKey;
  readonly query: string;
  readonly budget?: {
    readonly max_tokens?: number;
    readonly max_bytes?: number;
    readonly max_items?: number;
  };
  readonly redaction?: {
    readonly mode?: 'strict' | 'mask_sensitive' | 'none';
    readonly mask_emails?: boolean;
    readonly mask_secrets?: boolean;
  };
}

export interface RustGraphNode {
  readonly id: string;
  readonly scope: RustScopeKey;
  readonly entity_type: string;
  readonly canonical_name: string;
  readonly visibility?: RustVisibilityTier;
  readonly source_id?: string | null;
}

export interface RustGraphEdge {
  readonly id: string;
  readonly scope: RustScopeKey;
  readonly from_id: string;
  readonly to_id: string;
  readonly relation: string;
  readonly weight?: number;
  readonly confidence?: number;
  readonly visibility?: RustVisibilityTier;
  readonly source_id?: string | null;
}

export interface RustGraphNeighborhood {
  readonly start_node: string;
  readonly max_hops: number;
  readonly nodes: readonly string[];
  readonly edges: ReadonlyArray<{
    readonly from_id: string;
    readonly to_id: string;
    readonly relation: string;
    readonly weight: number;
    readonly confidence: number;
    readonly hop: number;
  }>;
}

export interface RustGraphTraverseRequest {
  readonly viewer: RustViewerPrincipal;
  readonly scope: RustScopeKey;
  readonly upsert_nodes?: readonly RustGraphNode[];
  readonly upsert_edges?: readonly RustGraphEdge[];
  readonly operation: 'neighborhood' | 'warm_path';
  readonly start_node?: string;
  readonly from_node?: string;
  readonly to_node?: string;
  readonly mode?: 'strongest' | 'fewest';
  readonly max_hops?: number;
}

export interface RustGraphTraverseResponse {
  readonly csr_nodes: number;
  readonly csr_edges: number;
  readonly neighborhood?: RustGraphNeighborhood;
  readonly path?: unknown;
}

export interface RustDreamcycleReport {
  readonly scope_key: string;
  readonly merged_count: number;
  readonly superseded_contradictions: number;
  readonly decayed_count: number;
  readonly pruned_count: number;
  readonly active_remaining: number;
}

export interface RustMemoryClientConfig {
  readonly apiKey: string;
  readonly hmacSecret: string;
  readonly serviceBinding?: RustMemoryFetcher;
  readonly baseUrl?: string;
  readonly fetchImpl?: typeof fetch;
  readonly nowSecs?: () => number;
}

export interface RustMemoryClient {
  storeMemory(req: RustStoreMemoryRequest): Promise<RustStoreMemoryOutcome>;
  queryMemories(req: RustQueryMemoriesRequest): Promise<readonly RustMemoryHit[]>;
  deleteMemory(
    req: RustDeleteMemoryRequest
  ): Promise<{ readonly deleted: boolean; readonly memory_id: string }>;
  /** Removes everything remembered in one scope. */
  eraseMemories(scope: RustScopeKey): Promise<void>;
  buildContextPacket(req: RustContextPacketRequest): Promise<RustContextPacket>;
  traverseGraph(req: RustGraphTraverseRequest): Promise<RustGraphTraverseResponse>;
  runDreamcycle(req: {
    readonly scope: RustScopeKey;
    readonly now_secs?: number;
  }): Promise<RustDreamcycleReport>;
}

function bytesToHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 1) {
    out += bytes[i]!.toString(16).padStart(2, '0');
  }
  return out;
}

async function sha256Hex(raw: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', TEXT_ENCODER.encode(raw));
  return bytesToHex(new Uint8Array(digest));
}

export async function signRustMemoryRequest(
  secret: string,
  timestampSecs: number,
  method: string,
  path: string,
  bodyText = ''
): Promise<string> {
  const bodyHash = await sha256Hex(bodyText);
  const canonical = `${RUST_MEMORY_AUTH_DOMAIN}\n${timestampSecs}\n${method.toUpperCase()}\n${path}\n${bodyHash}`;
  const key = await crypto.subtle.importKey(
    'raw',
    TEXT_ENCODER.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await crypto.subtle.sign('HMAC', key, TEXT_ENCODER.encode(canonical));
  return `t=${timestampSecs},v1=${bytesToHex(new Uint8Array(sig))}`;
}

export function sanitizeMemoryIdentifier(raw: string, fallback = 'anon'): string {
  const cleaned = raw
    .trim()
    .replace(/[^a-zA-Z0-9_\-.:]/g, '_')
    .slice(0, 128);
  return cleaned.length > 0 ? cleaned : fallback;
}

export function buildRustScopeKey(
  scope: HarnessScope,
  ids: { readonly workspaceId: string; readonly actorId: string }
): RustScopeKey {
  if (scope === 'personal') {
    return { kind: 'personal', user_id: sanitizeMemoryIdentifier(ids.actorId, 'usr_default') };
  }
  return {
    kind: 'workspace',
    workspace_id: sanitizeMemoryIdentifier(ids.workspaceId, 'ws_default'),
  };
}

export function buildRustViewerPrincipal(ids: {
  readonly actorId: string;
  readonly workspaceId?: string;
  readonly role?: RustViewerRole;
}): RustViewerPrincipal {
  return {
    user_id: sanitizeMemoryIdentifier(ids.actorId, 'usr_default'),
    workspace_id: ids.workspaceId ? sanitizeMemoryIdentifier(ids.workspaceId, 'ws_default') : null,
    role: ids.role ?? 'owner',
    allow_admin_private: false,
  };
}

interface RawMemoryEnvelope<T> {
  readonly status?: number;
  readonly ok?: boolean;
  readonly data?: T;
  readonly error?: string;
}

export function createRustMemoryClient(config: RustMemoryClientConfig): RustMemoryClient {
  const apiKey = config.apiKey.trim();
  const hmacSecret = config.hmacSecret.trim();
  const baseOrigin = (config.baseUrl ?? 'https://memory.internal').replace(/\/+$/, '');
  const nowSecsFn = config.nowSecs ?? (() => Math.floor(Date.now() / 1000));

  async function callMemory<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
    const bodyText = body === undefined ? '' : JSON.stringify(body);
    const ts = nowSecsFn();
    const signature = await signRustMemoryRequest(hmacSecret, ts, method, path, bodyText);
    const headers: Record<string, string> = {
      authorization: `Bearer ${apiKey}`,
      [RUST_MEMORY_SIGNATURE_HEADER]: signature,
      ...(method === 'POST' ? { 'content-type': 'application/json' } : {}),
    };

    const url = config.serviceBinding ? `https://memory.internal${path}` : `${baseOrigin}${path}`;
    const init: RequestInit = {
      method,
      headers,
      ...(method === 'POST' ? { body: bodyText } : {}),
    };

    const response = config.serviceBinding
      ? await config.serviceBinding.fetch(new Request(url, init))
      : await (config.fetchImpl ? config.fetchImpl(url, init) : globalThis.fetch(url, init));

    const text = await response.text();
    let parsed: RawMemoryEnvelope<T> | null = null;
    if (text) {
      try {
        parsed = JSON.parse(text) as RawMemoryEnvelope<T>;
      } catch {
        throw new Error(`Rust memory worker returned non-JSON (${response.status})`);
      }
    }

    if (!response.ok || parsed?.ok !== true) {
      const detail = parsed?.error ?? `HTTP ${response.status}`;
      throw new Error(`Rust memory request ${method} ${path} failed: ${detail}`);
    }

    return parsed.data as T;
  }

  return {
    storeMemory(req) {
      return callMemory<RustStoreMemoryOutcome>('POST', '/v1/memories/store', req);
    },

    async queryMemories(req) {
      const res = await callMemory<{ readonly hits?: readonly RustMemoryHit[] }>(
        'POST',
        '/v1/memories/query',
        req
      );
      if (!Array.isArray(res?.hits)) throw new Error('Invalid memory query response.');
      return res.hits;
    },

    deleteMemory(req) {
      return callMemory<{ readonly deleted: boolean; readonly memory_id: string }>(
        'POST',
        '/v1/memories/delete',
        req
      );
    },

    async eraseMemories(scope) {
      await callMemory('POST', '/v1/memories/erase', { scope });
    },

    buildContextPacket(req) {
      return callMemory<RustContextPacket>('POST', '/v1/retrieval/context-packet', req);
    },

    traverseGraph(req) {
      return callMemory<RustGraphTraverseResponse>('POST', '/v1/graph/traverse', req);
    },

    runDreamcycle(req) {
      return callMemory<RustDreamcycleReport>('POST', '/v1/memories/dreamcycle', req);
    },
  };
}

export interface RustTurnMemoryEntry {
  readonly id: string;
  readonly scope: HarnessScope;
  readonly workspaceId: string;
  readonly actorId: string;
  readonly content: string;
  readonly category: string;
  readonly tags: readonly string[];
  readonly createdAt: string;
}

const walletSlot = /^wp_slot(?:\s|$)/i;

export function createRustTurnMemoryBackend(
  client: RustMemoryClient,
  options: {
    readonly workspaceId: string;
    readonly actorId: string;
    readonly scope: HarnessScope;
    readonly nowSecs?: () => number;
  }
): {
  recall(input: {
    readonly query: string;
    readonly limit?: number;
  }): Promise<RustTurnMemoryEntry[]>;
  remember(input: {
    readonly content: string;
    readonly category?: string;
  }): Promise<Pick<RustTurnMemoryEntry, 'id'>>;
} {
  const rustScope = buildRustScopeKey(options.scope, {
    workspaceId: options.workspaceId,
    actorId: options.actorId,
  });
  const viewer = buildRustViewerPrincipal({
    actorId: options.actorId,
    workspaceId: options.workspaceId,
    role: 'member',
  });
  const nowSecsFn = options.nowSecs ?? (() => Math.floor(Date.now() / 1000));

  return {
    async recall({ query, limit = 5 }) {
      if (!query.trim()) throw new Error('Missing memory query.');
      const hits = await client.queryMemories({
        viewer,
        scope: rustScope,
        query: query.trim(),
        limit,
        reinforce: false,
        now_secs: nowSecsFn(),
      });
      return hits
        .filter(({ memory }) => {
          const scope = memory.scope;
          const sameScope =
            rustScope.kind === 'personal'
              ? scope.kind === 'personal' && scope.user_id === rustScope.user_id
              : scope.kind === 'workspace' && scope.workspace_id === rustScope.workspace_id;
          if (
            !sameScope ||
            memory.visibility !== 'standard' ||
            typeof memory.id !== 'string' ||
            !memory.id.trim() ||
            !memory.content.trim() ||
            !Number.isSafeInteger(memory.created_at_secs) ||
            !MEMORY_KINDS.includes(memory.kind)
          ) {
            throw new Error('Invalid memory query result.');
          }
          return !walletSlot.test(memory.content.trim());
        })
        .map((hit) => ({
          id: hit.memory.id,
          scope: options.scope,
          workspaceId: options.workspaceId,
          actorId: options.actorId,
          content: hit.memory.content,
          category: hit.memory.kind,
          tags: hit.memory.is_owner_correction ? ['owner_correction'] : [],
          createdAt: new Date(hit.memory.created_at_secs * 1000).toISOString(),
        }));
    },

    async remember({ content, category = 'fact' }) {
      if (walletSlot.test(content.trim())) throw new Error('Reserved memory content.');
      const kind = MEMORY_KINDS.find((candidate) => candidate === category);
      if (!kind || !content.trim()) throw new Error('Invalid memory content or category.');
      const nowSecs = nowSecsFn();
      const outcome = await client.storeMemory({
        scope: rustScope,
        visibility: 'standard',
        kind,
        content: content.trim(),
        confidence: 0.9,
        salience: 0.85,
        now_secs: nowSecs,
      });
      const id =
        outcome.status === 'created' || outcome.status === 'corrected'
          ? outcome.memory.id
          : outcome.status === 'deduplicated'
            ? outcome.existing_id
            : undefined;
      if (typeof id !== 'string' || !id.trim()) throw new Error('Memory write was not confirmed.');
      return { id };
    },
  };
}
