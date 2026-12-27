import { walletCard, type WalletCard } from './wallet-cards';
import { liveFxRates } from '../fx/prices';
import type { HarnessStore } from '@stellar-whatsapp/db';
import { resolveLiveCustomerBalances } from '../balances';
import {
  CANONICAL_TOOL_CATALOG,
  type CanonicalToolDescriptor,
  canonicalizeJsonValue,
  getCanonicalTool,
  type HarnessScope,
  isKnownToolset,
  KNOWN_TOOLSETS,
  type KnownToolset,
  repairToolCallArguments,
  searchCanonicalCatalog,
  type StrictFlatObjectSchema,
  validateDecodedToolArgs,
} from '@stellar-whatsapp/harness';
import {
  canReturnToolAction,
  capturePostHogDirectToolCall,
  createRustPersonalWalletStore,
  createRustTurnMemoryBackend,
  executeCanonicalTool,
  MAX_TOOL_ACTION_BYTES,
  modelToolResult,
  requireCanonicalToolCall,
  type ToolActionLink,
  isProviderNotConfiguredError,
  isToolExecutionError,
  type PersonalWalletMemoryStore,
  type RustMemoryClient,
  type StellarRavenKnowledgeProvider,
  type ToolExecutorCapabilities,
  type TurnMemoryBackend,
} from '@stellar-whatsapp/intelligence';
import { buildToolUiSpec } from '../tool-ui';
import type { StellarNetwork } from '@stellar-whatsapp/wallet-stellar';
import {
  allowsMcpPrompt,
  allowsMcpResource,
  stashGrantKey,
  subscribedUri,
  getMcpPrompt,
  MCP_PROMPTS,
  MCP_APP_RESOURCE_URI,
  MCP_RESOURCE_TEMPLATES,
  MCP_STATIC_RESOURCES,
  readMcpResource,
  sliceUtf8Chunk,
} from './resources-prompts';
import {
  type BatchToolCallOutcome,
  type BatchToolCallRequest,
  runInCodeModeSandbox,
  type WorkerLoaderBinding,
} from './sandbox';

export { CANONICAL_TOOL_CATALOG, KNOWN_TOOLSETS, type KnownToolset };

export const MCP_PROTOCOL_VERSION = '2025-11-25';
export const MAX_TOOL_RESPONSE_BYTES = 32 * 1024;
const MAX_PRIVATE_ACTIONS = Math.floor(
  (MAX_TOOL_RESPONSE_BYTES - 1024) / (MAX_TOOL_ACTION_BYTES + 1)
);
export const LOOP_STATE_TTL_MS = 15 * 60 * 1_000;
const LOOP_MAX_IDENTICAL_SUCCESSES = 3;
const LOOP_MAX_IDENTICAL_ERRORS = 3;
const STASH_TTL_MS = 60 * 60 * 1_000;

const TEXT_ENCODER = new TextEncoder();
const STRIPPED_BOILERPLATE_KEYS = new Set(['_internalMeta', '_debug']);

export interface McpServiceFetcher {
  fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response>;
}

export interface McpProviderConfig {
  readonly whatsappNumber?: string;
  readonly approvalPublicUrl?: string;
  readonly publicAppUrl?: string;
  readonly arcRpcUrl?: string;
  readonly goldskyEdgeApiKey?: string;
  readonly liveRpc?: boolean;
}

export interface McpHttpBackend {
  execute(input: {
    readonly tool: string;
    readonly args: Record<string, unknown>;
    readonly workspaceId: string;
    readonly actorId: string;
    readonly scope: HarnessScope;
    readonly readOnly: boolean;
  }): Promise<unknown>;
}

export interface McpToolAnnotations {
  readonly readOnlyHint: boolean;
  readonly destructiveHint: boolean;
  readonly idempotentHint: boolean;
  readonly openWorldHint: boolean;
}

export interface McpToolDefinition {
  readonly _meta?: {
    readonly ui: {
      readonly resourceUri: string;
      readonly visibility: readonly ('app' | 'model')[];
    };
  };
  readonly name: 'search' | 'describe' | 'execute_read' | 'execute';
  readonly description: string;
  readonly inputSchema: StrictFlatObjectSchema;
  readonly annotations: McpToolAnnotations;
}

export interface McpCallerScope {
  readonly locale?: string;
  readonly grantId?: string;
  readonly expiresAt?: number;
  readonly changeSubscription?: (uri: string, subscribe: boolean) => Promise<void>;
  readonly workspaceId: string;
  readonly actorId: string;
  readonly scope: HarnessScope;
  readonly readOnly: boolean;
  readonly toolsets?: readonly KnownToolset[];
  readonly sessionId?: string;
  readonly traceId?: string;
  readonly channel?: string;
  readonly stellarNetwork?: StellarNetwork;
  readonly sorobanRpcUrl?: string;
  readonly horizonUrl?: string;
  readonly ravenProvider?: StellarRavenKnowledgeProvider | null;
  readonly ravenToken?: string;
  readonly ravenEndpoint?: string;
}

export interface JsonRpcRequest {
  readonly jsonrpc?: string;
  readonly id?: string | number | null;
  readonly method: string;
  readonly params?: Record<string, unknown>;
}

export interface JsonRpcResponse {
  readonly jsonrpc: '2.0';
  readonly id: string | number | null;
  readonly result?: unknown;
  readonly error?: {
    readonly code: number;
    readonly message: string;
    readonly data?: unknown;
  };
}

export interface CreateCodeModeMcpServerOptions {
  readonly store: HarnessStore;
  readonly serverName?: string;
  readonly serverVersion?: string;
  readonly memoryBackend?: TurnMemoryBackend;
  readonly personalWalletStore?: PersonalWalletMemoryStore;
  readonly rustMemoryClient?: RustMemoryClient;
  readonly httpBackend?: McpHttpBackend;
  readonly fxService?: McpServiceFetcher;
  readonly providers?: McpProviderConfig;
  readonly capabilities?: ToolExecutorCapabilities;
  readonly workerLoader?: WorkerLoaderBinding;
  readonly onBackendCall?: (toolName: string) => void;
  readonly sandboxTimeoutMs?: number;
  readonly stellarNetwork?: StellarNetwork;
  readonly sorobanRpcUrl?: string;
  readonly horizonUrl?: string;
  readonly ravenProvider?: StellarRavenKnowledgeProvider | null;
  readonly ravenToken?: string;
  readonly ravenEndpoint?: string;
  readonly fetchImpl?: typeof fetch;
  readonly now?: () => Date;
  readonly posthog?: {
    readonly projectToken?: string;
    readonly host?: string;
    readonly environment?: string;
    readonly waitUntil?: (promise: Promise<unknown>) => void;
    readonly fetchImpl?: typeof fetch;
  };
}

const SEARCH_SCHEMA: StrictFlatObjectSchema = {
  type: 'object',
  properties: {
    query: { type: 'string', description: 'Keyword or intent to match catalog tools.' },
    toolsets: {
      type: 'array',
      items: { type: 'string' },
      description: 'Optional toolset filter.',
    },
    limit: { type: 'integer', minimum: 1, maximum: 50, description: 'Max results (default 10).' },
    includeTypes: {
      type: 'boolean',
      description: 'Include TypeScript signatures (default false).',
    },
  },
  required: ['query'],
  additionalProperties: false,
};

const DESCRIBE_SCHEMA: StrictFlatObjectSchema = {
  type: 'object',
  properties: {
    tool: { type: 'string', description: 'Exact catalog tool name (e.g. whatsapp.get_summary).' },
    includeSchema: {
      type: 'boolean',
      description: 'Include input JSON schema (default true).',
    },
  },
  required: ['tool'],
  additionalProperties: false,
};

const EXECUTE_READ_SCHEMA: StrictFlatObjectSchema = {
  type: 'object',
  properties: {
    code: {
      type: 'string',
      description: 'Async JS snippet using harness.call(tool, args) for batched reads.',
    },
    tool: { type: 'string', description: 'Single read-only catalog tool name.' },
    argsJson: {
      type: 'string',
      description: 'Optional JSON object string for direct tool arguments.',
    },
  },
  required: [],
  additionalProperties: false,
};

const EXECUTE_WRITE_SCHEMA: StrictFlatObjectSchema = {
  type: 'object',
  properties: {
    code: {
      type: 'string',
      description: 'Async JS snippet using harness.call(tool, args).',
    },
    tool: { type: 'string', description: 'Single catalog tool name.' },
    argsJson: {
      type: 'string',
      description: 'Optional JSON object string for direct tool arguments.',
    },
  },
  required: [],
  additionalProperties: false,
};

function getScopedCatalogTools(options: {
  readonly readOnly: boolean;
  readonly toolsets?: readonly KnownToolset[];
}): readonly CanonicalToolDescriptor[] {
  if (options.toolsets !== undefined && options.toolsets.length === 0) {
    return [];
  }
  const allowedSet =
    options.toolsets !== undefined ? new Set<KnownToolset>(options.toolsets) : null;
  return CANONICAL_TOOL_CATALOG.filter((tool) => {
    if (options.readOnly && !tool.readOnly) return false;
    if (allowedSet !== null && !allowedSet.has(tool.toolset)) return false;
    return true;
  });
}

function findScopedCatalogTool(
  name: string,
  options: { readonly readOnly: boolean; readonly toolsets?: readonly KnownToolset[] }
): CanonicalToolDescriptor | undefined {
  const tool = getCanonicalTool(name);
  if (!tool) return undefined;
  if (options.readOnly && !tool.readOnly) return undefined;
  if (options.toolsets !== undefined && !options.toolsets.includes(tool.toolset)) {
    return undefined;
  }
  return tool;
}

function scopedUiResource(
  tool: CanonicalToolDescriptor | undefined,
  caller: McpCallerScope
): string | undefined {
  if (!tool?.uiResourceUri) return;
  if (allowsMcpResource(tool.uiResourceUri, caller)) return tool.uiResourceUri;
  if (allowsMcpResource(MCP_APP_RESOURCE_URI, caller)) return MCP_APP_RESOURCE_URI;
}

export function stripBoilerplateDeep(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => stripBoilerplateDeep(item));
  }
  if (typeof value === 'object' && value !== null) {
    const out: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value)) {
      if (STRIPPED_BOILERPLATE_KEYS.has(key)) continue;
      out[key] = stripBoilerplateDeep(entry);
    }
    return out;
  }
  return value;
}

function jsonBytes(value: unknown): number {
  return TEXT_ENCODER.encode(JSON.stringify(value)).byteLength;
}

function cappedPreview(
  encoded: Uint8Array,
  maxBytes: number,
  fits: (text: string) => boolean,
  stashId?: string
): string {
  const envelope = {
    ...(stashId ? { stashed: true, stashId, resourceUri: 'pasillo://stash/' + stashId } : {}),
    truncated: true,
    originalBytes: encoded.byteLength,
    maxBytes,
  };
  let limit = Math.min(encoded.byteLength, maxBytes);
  while (limit >= 4) {
    const preview = sliceUtf8Chunk(encoded, 0, limit).chunk;
    const text = JSON.stringify({ ...envelope, preview });
    if (fits(text)) return text;
    limit = Math.floor(limit * 0.75);
  }
  const minimal = JSON.stringify({ ...envelope, preview: '' });
  if (!fits(minimal))
    throw new Error('RESULT_TOO_LARGE: Tool metadata exceeds the response limit.');
  return minimal;
}

export function serializeAndCapResponse(
  payload: unknown,
  maxBytes = MAX_TOOL_RESPONSE_BYTES,
  fits = (text: string) => TEXT_ENCODER.encode(text).byteLength <= maxBytes
) {
  const compact = JSON.stringify(stripBoilerplateDeep(payload));
  const truncated = !fits(compact);
  const text = truncated ? cappedPreview(TEXT_ENCODER.encode(compact), maxBytes, fits) : compact;
  return { text, truncated, byteLength: TEXT_ENCODER.encode(text).byteLength };
}

type LoopOutcome = { readonly toolName: string; readonly args: unknown } & (
  | { readonly ok: true; readonly result: unknown }
  | { readonly ok: false; readonly errorMessage: string }
);

async function computeLoopFingerprint(input: LoopOutcome): Promise<string> {
  const canonicalArgs = canonicalizeJsonValue(input.args ?? {});
  const raw = input.ok
    ? `ok:${input.toolName}:${canonicalArgs}:${canonicalizeJsonValue(input.result ?? null)}`
    : `err:${input.toolName}:${canonicalArgs}:${input.errorMessage ?? ''}`;
  const digest = await crypto.subtle.digest('SHA-256', TEXT_ENCODER.encode(raw));
  const hex = Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
  return `${input.ok ? 'ok' : 'err'}:${hex}`;
}

function extractStructuredErrorCode(err: unknown): string {
  if (isToolExecutionError(err)) {
    return err.code;
  }
  if (isProviderNotConfiguredError(err)) {
    return err.code;
  }
  const message = err instanceof Error ? err.message : String(err);
  const prefixMatch = /^([A-Z][A-Z0-9_]{2,40}):\s/.exec(message);
  if (prefixMatch?.[1]) {
    return prefixMatch[1];
  }
  return 'EXECUTION_ERROR';
}

export function buildInitializeInstructions(caller: McpCallerScope): string {
  const activeSets = caller.toolsets !== undefined ? caller.toolsets : KNOWN_TOOLSETS;
  const setList = activeSets.length > 0 ? activeSets.join(', ') : 'none';

  const example = activeSets.includes('whatsapp')
    ? ' For example, describe whatsapp.get_summary.'
    : '';
  return [
    `Pasillo Code Mode MCP server (${caller.readOnly ? 'read-only' : 'read-write'} session, active toolsets: ${setList}).`,
    `Use search to find permitted tools and describe to inspect schemas and signatures.${example}`,
    'Use execute_read for single and batched reads. Discover available resources and prompts via resources/list and prompts/list.',
    caller.readOnly
      ? 'Write and staging operations are disabled.'
      : 'Use execute to stage actions. Transfer and messaging approvals require human sign-off.',
    'Read large outputs in chunks from the supplied pasillo://stash URI within the same authorized session.',
  ].join(' ');
}

export function buildMcpToolList(caller: McpCallerScope): readonly McpToolDefinition[] {
  const visibleCatalog = getScopedCatalogTools({
    readOnly: caller.readOnly,
    toolsets: caller.toolsets,
  });
  const showApp = allowsMcpResource(MCP_APP_RESOURCE_URI, caller);
  const hasDestructiveInScope = visibleCatalog.some((tool) => tool.destructive);

  const tools: McpToolDefinition[] = [
    {
      name: 'search',
      description:
        'Find catalog tools by keyword or intent (EN/ES/PT BM25F) before execute_read. Read-only; default 10.',
      inputSchema: SEARCH_SCHEMA,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    {
      name: 'describe',
      description:
        'Inspect one catalog tool input schema, TypeScript return signature, and uiResourceUri. Read-only.',
      inputSchema: DESCRIBE_SCHEMA,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    {
      name: 'execute_read',
      ...(showApp
        ? {
            _meta: {
              ui: { resourceUri: MCP_APP_RESOURCE_URI, visibility: ['model', 'app'] as const },
            },
          }
        : {}),
      description:
        'Run read-only catalog calls or batched async JS via harness.call(). Blocks writes; safe for auto-approval.',
      inputSchema: EXECUTE_READ_SCHEMA,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
  ];

  if (!caller.readOnly) {
    tools.push({
      name: 'execute',
      ...(showApp
        ? { _meta: { ui: { resourceUri: MCP_APP_RESOURCE_URI, visibility: ['model'] as const } } }
        : {}),
      description:
        'Stage writes for human approval. Open a confirmation link only when returned by the approval service. Use execute_read for reads.',
      inputSchema: EXECUTE_WRITE_SCHEMA,
      annotations: {
        readOnlyHint: false,
        destructiveHint: hasDestructiveInScope,
        idempotentHint: false,
        openWorldHint: false,
      },
    });
  }

  return tools;
}

export function parseToolsetsParam(raw: string | null | undefined):
  | { readonly ok: true; readonly toolsets?: readonly KnownToolset[] }
  | {
      readonly ok: false;
      readonly unknownToolsets: readonly string[];
      readonly allowedToolsets: readonly KnownToolset[];
    } {
  if (raw === undefined || raw === null) {
    return { ok: true, toolsets: undefined };
  }

  const knownSet = new Set<string>(KNOWN_TOOLSETS);
  const requested = raw
    .split(',')
    .map((part) => part.trim().toLowerCase())
    .filter(Boolean);

  if (requested.length === 0) {
    return {
      ok: false,
      unknownToolsets: [''],
      allowedToolsets: KNOWN_TOOLSETS,
    };
  }

  const unknown = requested.filter((item) => !knownSet.has(item));
  if (unknown.length > 0) {
    return {
      ok: false,
      unknownToolsets: unknown,
      allowedToolsets: KNOWN_TOOLSETS,
    };
  }

  const unique = [...new Set(requested)] as KnownToolset[];
  return { ok: true, toolsets: unique };
}

export interface CodeModeMcpServer {
  handleJsonRpc(request: JsonRpcRequest, caller: McpCallerScope): Promise<JsonRpcResponse>;
  searchCatalog(
    args: {
      readonly query: string;
      readonly toolsets?: readonly string[];
      readonly limit?: number;
      readonly includeTypes?: boolean;
    },
    caller: McpCallerScope
  ): Record<string, unknown>;
  executeDirectCatalogTool(
    toolName: string,
    args: Record<string, unknown>,
    caller: McpCallerScope,
    forceReadOnly: boolean
  ): Promise<unknown>;
  executeCatalogBatch(
    calls: readonly BatchToolCallRequest[],
    caller: McpCallerScope,
    forceReadOnly: boolean
  ): Promise<readonly BatchToolCallOutcome[]>;
}

function searchCatalogForScope(
  args: {
    readonly query: string;
    readonly toolsets?: readonly string[];
    readonly limit?: number;
    readonly includeTypes?: boolean;
  },
  caller: McpCallerScope
): Record<string, unknown> {
  const limit = Math.min(50, Math.max(1, args.limit ?? 10));

  if (caller.toolsets !== undefined && caller.toolsets.length === 0) {
    return { tools: [], count: 0, readOnly: caller.readOnly };
  }

  let effectiveToolsets: readonly KnownToolset[] | undefined = caller.toolsets;
  if (args.toolsets !== undefined) {
    if (args.toolsets.length === 0) {
      return { tools: [], count: 0, readOnly: caller.readOnly };
    }
    const requestedKnown = args.toolsets
      .map((s) => s.trim().toLowerCase())
      .filter((s): s is KnownToolset => isKnownToolset(s));
    if (requestedKnown.length === 0) {
      return { tools: [], count: 0, readOnly: caller.readOnly };
    }
    if (caller.toolsets !== undefined) {
      const callerSet = new Set<KnownToolset>(caller.toolsets);
      const intersected = requestedKnown.filter((t) => callerSet.has(t));
      if (intersected.length === 0) {
        return { tools: [], count: 0, readOnly: caller.readOnly };
      }
      effectiveToolsets = intersected;
    } else {
      effectiveToolsets = requestedKnown;
    }
  }

  const matched = searchCanonicalCatalog(CANONICAL_TOOL_CATALOG, {
    query: args.query,
    toolsets: effectiveToolsets,
    readOnly: caller.readOnly,
    limit,
  }).map((entry) => {
    const item: Record<string, unknown> = {
      name: entry.name,
      toolset: entry.toolset,
      readOnly: entry.readOnly,
      destructive: entry.destructive,
      description: entry.description,
      score: entry.score,
    };
    const uri = scopedUiResource(entry, caller);
    if (uri) item['uiResourceUri'] = uri;
    if (args.includeTypes) {
      item['tsSignature'] = entry.tsSignature;
    }
    return item;
  });

  return { tools: matched, count: matched.length, readOnly: caller.readOnly };
}

interface ToolDisplay {
  tool: string;
  card?: WalletCard;
  insights?: Record<string, unknown>;
}

function toolResult(
  text: string,
  isError: boolean,
  actions: readonly ToolActionLink[],
  resourceUri = actions.length > 0 ? MCP_APP_RESOURCE_URI : undefined,
  display?: ToolDisplay
) {
  return {
    isError,
    content: [{ type: 'text' as const, text }],
    ...(resourceUri
      ? {
          _meta: {
            ui: { resourceUri },
            ...(display ? { 'pasillo.app/result': display } : {}),
            ...(actions.length > 0 ? { 'pasillo.app/actions': [...actions] } : {}),
          },
        }
      : {}),
  };
}

function makeToolErrorResult(
  code: string,
  message: string,
  actions: readonly ToolActionLink[] = []
) {
  const result = (text: string) => toolResult(text, true, actions);
  const serialized = serializeAndCapResponse(
    {
      ok: false,
      error: { code, message: message.replace(/https?:\/\/[^\s'"]+/gi, '[private link]') },
    },
    MAX_TOOL_RESPONSE_BYTES,
    (text) => jsonBytes(result(text)) <= MAX_TOOL_RESPONSE_BYTES
  );
  if (!serialized.truncated) return result(serialized.text);
  return result(
    JSON.stringify({
      ok: false,
      truncated: true,
      error: { code, message: 'The error details exceeded the response limit.' },
    })
  );
}

function buildSessionLoopKey(caller: McpCallerScope, lane: 'outer' | 'batch'): string {
  const base = caller.sessionId
    ? `${caller.workspaceId}:${caller.actorId}:${caller.sessionId}`
    : `${caller.workspaceId}:${caller.actorId}`;
  return lane === 'batch' ? `${base}:batch` : base;
}

function prepareCall(
  toolName: string,
  args: Record<string, unknown>,
  caller: McpCallerScope,
  forceReadOnly: boolean
) {
  const readOnly = caller.readOnly || forceReadOnly;
  const { tool } = requireCanonicalToolCall(toolName, args, {
    readOnly,
    toolsets: caller.toolsets,
  });
  return { tool: tool.name, args, readOnly, uiResourceUri: scopedUiResource(tool, caller) };
}

export function createCodeModeMcpServer(
  options: CreateCodeModeMcpServerOptions
): CodeModeMcpServer {
  const serverName = options.serverName ?? 'stellar-whatsapp-mcp';
  const serverVersion = options.serverVersion ?? '1.0.0';
  const getNow = () => (options.now ? options.now() : new Date());

  const searchCatalog = searchCatalogForScope;

  async function recordLoops(
    caller: McpCallerScope,
    lane: 'outer' | 'batch',
    calls: readonly LoopOutcome[]
  ) {
    const outcomes = await Promise.all(
      calls.map(async (call) => ({ fingerprint: await computeLoopFingerprint(call), ok: call.ok }))
    );
    const counts = await options.store.recordMcpOutcomes({
      sessionKey: buildSessionLoopKey(caller, lane),
      now: getNow(),
      ttlMs: LOOP_STATE_TTL_MS,
      outcomes,
    });
    return calls.map(({ toolName, ok }, i) => {
      const count = counts[i]!;
      if (count < (ok ? LOOP_MAX_IDENTICAL_SUCCESSES : LOOP_MAX_IDENTICAL_ERRORS)) return;
      return ok
        ? `break_identical_success_loop: Loop detected: "${toolName}" returned identical succeeding results ${count} times with identical arguments.`
        : `break_identical_error_loop: Loop detected: "${toolName}" failed ${count} consecutive times with identical arguments and error.`;
    });
  }

  function buildCapabilitiesForCaller(caller: McpCallerScope): ToolExecutorCapabilities {
    const custom = options.capabilities;
    const stellarNetwork = caller.stellarNetwork ?? options.stellarNetwork;
    const sorobanRpcUrl = caller.sorobanRpcUrl ?? options.sorobanRpcUrl;
    const horizonUrl = caller.horizonUrl ?? options.horizonUrl;

    const resolveBalances: NonNullable<ToolExecutorCapabilities['resolveBalances']> =
      custom?.resolveBalances ??
      (async ({ store, workspaceId, actorId, customerId, scope, network }) =>
        resolveLiveCustomerBalances({
          store,
          workspaceId,
          actorId,
          customerId,
          scope,
          stellarNetwork: network ?? stellarNetwork,
          sorobanRpcUrl,
          horizonUrl,
          arcRpcUrl: options.providers?.arcRpcUrl,
          goldskyEdgeApiKey: options.providers?.goldskyEdgeApiKey,
          liveRpc: options.providers?.liveRpc,
          fetchImpl: options.fetchImpl,
          now: options.now,
        }));

    const fxService = options.fxService;
    const fetchLiveFxRate =
      custom?.fetchLiveFxRate ??
      (fxService
        ? liveFxRates(
            stellarNetwork,
            (body) =>
              fxService.fetch('https://fx.internal/v1/fx/quote', {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify(body),
              }),
            options.now
          )
        : undefined);

    return {
      ...custom,
      resolveBalances,
      ...(fetchLiveFxRate ? { fetchLiveFxRate } : {}),
      buildUiSpec: custom?.buildUiSpec ?? buildToolUiSpec,
    };
  }

  async function executeCall(
    { tool, args, readOnly }: ReturnType<typeof prepareCall>,
    caller: McpCallerScope,
    actions: ToolActionLink[] = []
  ): Promise<unknown> {
    if (options.httpBackend) {
      options.onBackendCall?.(tool);
      const result = await options.httpBackend.execute({
        tool,
        args,
        workspaceId: caller.workspaceId,
        actorId: caller.actorId,
        scope: caller.scope,
        readOnly,
      });
      return modelToolResult(tool, result, actions);
    }

    const memoryBackend =
      options.memoryBackend ??
      (options.rustMemoryClient
        ? createRustTurnMemoryBackend(options.rustMemoryClient, {
            workspaceId: caller.workspaceId,
            actorId: caller.actorId,
            scope: caller.scope,
          })
        : undefined);
    const personalWalletStore =
      options.personalWalletStore ??
      (options.rustMemoryClient
        ? createRustPersonalWalletStore(options.rustMemoryClient, {
            userId: caller.actorId,
            workspaceId: caller.workspaceId,
          })
        : undefined);

    const result = await executeCanonicalTool(
      {
        store: options.store,
        workspaceId: caller.workspaceId,
        actorId: caller.actorId,
        scope: caller.scope,
        channel: caller.channel ?? 'mcp',
        readOnly,
        memoryBackend,
        personalWalletStore,
        stellarNetwork: caller.stellarNetwork ?? options.stellarNetwork,
        sorobanRpcUrl: caller.sorobanRpcUrl ?? options.sorobanRpcUrl,
        horizonUrl: caller.horizonUrl ?? options.horizonUrl,
        ravenProvider:
          caller.ravenProvider !== undefined ? caller.ravenProvider : options.ravenProvider,
        ravenToken: caller.ravenToken ?? options.ravenToken,
        ravenEndpoint: caller.ravenEndpoint ?? options.ravenEndpoint,
        approvalPublicUrl: options.providers?.approvalPublicUrl,
        publicAppUrl: options.providers?.publicAppUrl,
        fetchImpl: options.fetchImpl,
        capabilities: buildCapabilitiesForCaller(caller),
        onToolCall: options.onBackendCall,
        now: options.now,
      },
      tool,
      args
    );
    return modelToolResult(tool, result, actions);
  }

  async function executeBatch(
    calls: readonly ReturnType<typeof prepareCall>[],
    caller: McpCallerScope,
    actions: ToolActionLink[] = []
  ): Promise<readonly BatchToolCallOutcome[]> {
    if (calls.length === 0) {
      return [];
    }

    const check = validateDecodedToolArgs({
      calls: calls.map(({ tool, args }) => ({ tool, args })),
    });
    if (!check.ok) throw new Error(`${check.code}: ${check.message}`);
    const links = calls.map(() => [] as ToolActionLink[]);
    const rawOutcomes = await Promise.all(
      calls.map(async (call, index) => {
        try {
          const data = await executeCall(call, caller, links[index]);
          return { ok: true as const, data };
        } catch (err) {
          return {
            ok: false as const,
            error: err instanceof Error ? err.message : String(err),
          };
        }
      })
    );
    for (const callLinks of links) {
      for (const link of callLinks) {
        if (!actions.some((item) => item.url === link.url)) actions.push(link);
      }
    }

    const errors = await recordLoops(
      caller,
      'batch',
      calls.map(({ tool, args }, index) => {
        const outcome = rawOutcomes[index]!;
        return outcome.ok
          ? { toolName: tool, args, ok: true, result: outcome.data }
          : { toolName: tool, args, ok: false, errorMessage: outcome.error };
      })
    );
    return rawOutcomes.map((outcome, index) =>
      errors[index] ? { ok: false, error: 'LOOP_DETECTED: ' + errors[index] } : outcome
    );
  }

  function present(
    caller: McpCallerScope,
    tool: string,
    args: Record<string, unknown>,
    value: unknown
  ) {
    return walletCard(tool, args, value, {
      locale: caller.locale,
      checkoutOrigin:
        options.providers?.approvalPublicUrl?.trim() || options.providers?.publicAppUrl?.trim(),
      now: getNow(),
    });
  }

  async function makeToolSuccessResult(
    payload: unknown,
    caller: McpCallerScope,
    executedToolName: string,
    actions: readonly ToolActionLink[],
    uiResourceUri?: string,
    display?: ToolDisplay
  ) {
    const result = (text: string) => toolResult(text, false, actions, uiResourceUri, display);
    const fits = (text: string) => jsonBytes(result(text)) <= MAX_TOOL_RESPONSE_BYTES;
    const compact = JSON.stringify(stripBoilerplateDeep(payload));
    if (display?.card && !fits(' '.repeat(1024)))
      display = { tool: display.tool, insights: display.insights };
    if (fits(compact)) return result(compact);

    const encoded = TEXT_ENCODER.encode(compact);
    const stash = await options.store.saveMcpStash({
      workspaceId: caller.workspaceId,
      actorId: caller.actorId,
      sessionId: await stashGrantKey(caller),
      toolName: executedToolName,
      contentType: 'application/json',
      totalBytes: encoded.byteLength,
      payloadText: compact,
      expiresAt: new Date(getNow().getTime() + STASH_TTL_MS).toISOString(),
    });
    return result(cappedPreview(encoded, MAX_TOOL_RESPONSE_BYTES, fits, stash.stashId));
  }

  async function dispatchToolCall(
    toolName: string,
    rawArguments: unknown,
    caller: McpCallerScope
  ): Promise<{
    readonly isError: boolean;
    readonly content: ReadonlyArray<{ type: 'text'; text: string }>;
    readonly _meta?: { readonly ui: { readonly resourceUri: string } };
  }> {
    const start = Date.now();
    const visibleTools = buildMcpToolList(caller);
    const mcpTool = visibleTools.find((item) => item.name === toolName);

    const recordTelemetry = (ok: boolean, errorCode?: string, args?: Record<string, unknown>) => {
      void capturePostHogDirectToolCall({
        distinctId: caller.actorId,
        sessionId: caller.sessionId,
        traceId: caller.traceId,
        toolName,
        durationMs: Math.max(0, Date.now() - start),
        ok,
        readOnly: caller.readOnly || toolName !== 'execute',
        errorCode,
        args,
        channel: caller.channel ?? 'mcp',
        workspaceId: caller.workspaceId,
        ...options.posthog,
      });
    };

    if (!mcpTool) {
      const code =
        toolName === 'execute' && caller.readOnly ? 'READ_ONLY_FORBIDDEN' : 'UNKNOWN_TOOL';
      const message =
        code === 'READ_ONLY_FORBIDDEN'
          ? 'Tool "execute" is disabled in read-only sessions. Use execute_read instead.'
          : `Unknown MCP tool "${toolName}".`;
      recordTelemetry(false, code);
      return makeToolErrorResult(code, message);
    }

    const argsObj = rawArguments === undefined ? {} : rawArguments;
    const preCheck = validateDecodedToolArgs(argsObj, mcpTool.inputSchema);

    if (!preCheck.ok) {
      recordTelemetry(false, preCheck.code);
      return makeToolErrorResult(preCheck.code, preCheck.message);
    }

    const args = argsObj as Record<string, unknown>;
    const actions: ToolActionLink[] = [];

    try {
      let output: unknown;
      let executedToolName: string = mcpTool.name;
      let uiResourceUri: string | undefined;
      let display: ToolDisplay | undefined;

      if (mcpTool.name === 'search') {
        const query = String(args['query'] ?? '');
        const toolsets = Array.isArray(args['toolsets'])
          ? args['toolsets'].filter((v): v is string => typeof v === 'string')
          : undefined;
        const limit = typeof args['limit'] === 'number' ? args['limit'] : undefined;
        const includeTypes = Boolean(args['includeTypes']);
        output = searchCatalog({ query, toolsets, limit, includeTypes }, caller);
      } else if (mcpTool.name === 'describe') {
        const targetName = String(args['tool'] ?? '');
        const includeSchema = args['includeSchema'] !== false;
        const found = findScopedCatalogTool(targetName, {
          readOnly: caller.readOnly,
          toolsets: caller.toolsets,
        });
        if (!found) {
          recordTelemetry(false, 'TOOL_NOT_FOUND', args);
          return makeToolErrorResult(
            'TOOL_NOT_FOUND',
            `Catalog tool "${targetName}" is not available in your current scope.`
          );
        }
        const uri = scopedUiResource(found, caller);
        output = {
          name: found.name,
          toolset: found.toolset,
          description: found.description,
          readOnly: found.readOnly,
          destructive: found.destructive,
          tsSignature: found.tsSignature,
          ...(uri ? { uiResourceUri: uri } : {}),
          ...(includeSchema ? { inputSchema: found.inputSchema } : {}),
        };
      } else {
        const forceReadOnly = mcpTool.name === 'execute_read';
        const code = typeof args['code'] === 'string' ? args['code'].trim() : '';
        const directTool = typeof args['tool'] === 'string' ? args['tool'].trim() : '';
        const argsJsonRaw = typeof args['argsJson'] === 'string' ? args['argsJson'] : undefined;

        if (Boolean(code) === Boolean(directTool) || (code && argsJsonRaw !== undefined)) {
          recordTelemetry(false, 'INVALID_ARGS', args);
          return makeToolErrorResult(
            'INVALID_ARGS',
            'Provide either "code" (async JS snippet) or "tool" (catalog tool name).'
          );
        }

        if (code) {
          let remainingActions = MAX_PRIVATE_ACTIONS;
          let count = 0;
          let candidate: { call: ReturnType<typeof prepareCall>; encoded: string } | undefined;
          const sandboxResult = await runInCodeModeSandbox({
            code,
            readOnly: caller.readOnly || forceReadOnly,
            actorId: caller.actorId,
            workspaceId: caller.workspaceId,
            timeoutMs: options.sandboxTimeoutMs,
            workerLoader: options.workerLoader,
            executeBatch: async (calls) => {
              const batch = calls.map((call) =>
                prepareCall(call.tool, call.args, caller, forceReadOnly)
              );
              const reserved = batch.filter((call) => canReturnToolAction(call.tool)).length;
              if (reserved > remainingActions) {
                throw new Error(
                  `ACTION_LIMIT: At most ${MAX_PRIVATE_ACTIONS} writes or receipt links fit in one request. This batch did not run.`
                );
              }
              remainingActions -= reserved;
              const outcomes = await executeBatch(batch, caller, actions);
              count += batch.length;
              if (count === 1 && outcomes[0]?.ok) {
                candidate = { call: batch[0]!, encoded: JSON.stringify(outcomes[0].data) };
              }
              outcomes.forEach((result, index) => {
                const uri = batch[index]!.uiResourceUri;
                if (result.ok && uri) uiResourceUri = uri;
              });
              return outcomes;
            },
          });
          if (
            count === 1 &&
            candidate &&
            candidate.encoded === JSON.stringify(sandboxResult.result)
          ) {
            const { tool, args } = candidate.call;
            const card = present(caller, tool, args, sandboxResult.result);
            display = { tool, ...(card ? { card } : {}) };
            if (tool === 'wallet.get_spending_and_savings') {
              const { focus, locale, tzOffsetMinutes, strictUsd } = args;
              display.insights = {
                focus,
                tzOffsetMinutes,
                strictUsd,
                ...(typeof locale === 'string' && /^[a-z]{2}(?:[-_][A-Za-z]{2,4})?$/.test(locale)
                  ? { locale }
                  : {}),
              };
            }
          }
          output = {
            result: sandboxResult.result,
            logs: sandboxResult.logs,
            batchInvocations: sandboxResult.batchInvocations,
            runtime: sandboxResult.runtime,
          };
        } else {
          let parsedArgs: Record<string, unknown> = {};
          if (argsJsonRaw !== undefined) {
            const repaired = repairToolCallArguments(argsJsonRaw);
            if (!repaired.ok) {
              recordTelemetry(false, 'INVALID_ARGS_JSON', args);
              return makeToolErrorResult('INVALID_ARGS_JSON', repaired.error);
            }
            parsedArgs = repaired.args;
          }
          const call = prepareCall(directTool, parsedArgs, caller, forceReadOnly);
          executedToolName = call.tool;
          uiResourceUri = call.uiResourceUri;
          output = await executeCall(call, caller, actions);
          const card = present(caller, call.tool, call.args, output);
          if (card) display = { tool: call.tool, card };
        }
      }

      const [loop] = await recordLoops(caller, 'outer', [
        { toolName, args, ok: true, result: output },
      ]);
      if (loop) {
        recordTelemetry(false, 'LOOP_DETECTED', args);
        return makeToolErrorResult('LOOP_DETECTED', loop, actions);
      }

      recordTelemetry(true, undefined, args);
      return await makeToolSuccessResult(
        output,
        caller,
        executedToolName,
        actions,
        uiResourceUri,
        display
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const rawCode = extractStructuredErrorCode(err);
      if (rawCode === 'LOOP_DETECTED') {
        recordTelemetry(false, rawCode, args);
        return makeToolErrorResult(rawCode, message, actions);
      }
      const [loop] = await recordLoops(caller, 'outer', [
        { toolName, args, ok: false, errorMessage: message },
      ]);
      const code = loop ? 'LOOP_DETECTED' : rawCode;
      recordTelemetry(false, code, args);
      return makeToolErrorResult(code, loop ?? message, actions);
    }
  }

  return {
    searchCatalog,
    async executeDirectCatalogTool(tool, args, caller, forceReadOnly) {
      return executeCall(prepareCall(tool, args, caller, forceReadOnly), caller);
    },
    async executeCatalogBatch(calls, caller, forceReadOnly) {
      return executeBatch(
        calls.map(({ tool, args }) => prepareCall(tool, args, caller, forceReadOnly)),
        caller
      );
    },

    async handleJsonRpc(request: JsonRpcRequest, caller: McpCallerScope): Promise<JsonRpcResponse> {
      const id = request.id ?? null;

      switch (request.method) {
        case 'initialize':
          return {
            jsonrpc: '2.0',
            id,
            result: {
              protocolVersion:
                request.params?.protocolVersion === '2025-03-26' ||
                request.params?.protocolVersion === '2025-06-18'
                  ? request.params.protocolVersion
                  : MCP_PROTOCOL_VERSION,
              capabilities: {
                tools: { listChanged: false },
                resources: { subscribe: Boolean(caller.changeSubscription), listChanged: false },
                prompts: { listChanged: false },
              },
              serverInfo: {
                name: serverName,
                version: serverVersion,
              },
              instructions: buildInitializeInstructions(caller),
            },
          };

        case 'notifications/initialized':
          return { jsonrpc: '2.0', id, result: {} };

        case 'ping':
          return { jsonrpc: '2.0', id, result: { pong: true } };

        case 'tools/list':
          return {
            jsonrpc: '2.0',
            id,
            result: {
              tools: buildMcpToolList(caller),
            },
          };

        case 'tools/call': {
          const params = request.params ?? {};
          const toolName = typeof params['name'] === 'string' ? params['name'] : '';
          if (!toolName) {
            return {
              jsonrpc: '2.0',
              id,
              error: { code: -32602, message: 'Missing required params.name for tools/call.' },
            };
          }
          const result = await dispatchToolCall(toolName, params['arguments'], caller);
          return {
            jsonrpc: '2.0',
            id,
            result,
          };
        }

        case 'resources/list':
          return {
            jsonrpc: '2.0',
            id,
            result: {
              resources: MCP_STATIC_RESOURCES.filter((item) => allowsMcpResource(item.uri, caller)),
            },
          };

        case 'resources/templates/list':
          return {
            jsonrpc: '2.0',
            id,
            result: {
              resourceTemplates: MCP_RESOURCE_TEMPLATES.filter((item) =>
                allowsMcpResource(item.uriTemplate, caller)
              ),
            },
          };

        case 'resources/subscribe':
        case 'resources/unsubscribe': {
          if (!caller.changeSubscription)
            return {
              jsonrpc: '2.0',
              id,
              error: { code: -32601, message: 'Wallet subscriptions require a connected session.' },
            };
          try {
            const raw = request.params?.uri;
            if (typeof raw !== 'string') throw new Error('Missing URI.');
            const subscribe = request.method === 'resources/subscribe';
            const uri = await subscribedUri(raw, { ...caller, store: options.store }, subscribe);
            await caller.changeSubscription(uri, subscribe);
            return { jsonrpc: '2.0', id, result: {} };
          } catch {
            return {
              jsonrpc: '2.0',
              id,
              error: { code: -32602, message: 'Invalid or unavailable wallet subscription.' },
            };
          }
        }

        case 'resources/read': {
          const params = request.params ?? {};
          const uri = typeof params['uri'] === 'string' ? params['uri'].trim() : '';
          if (!uri) {
            return {
              jsonrpc: '2.0',
              id,
              error: { code: -32602, message: 'Missing required params.uri for resources/read.' },
            };
          }
          try {
            const stellarNetwork = caller.stellarNetwork ?? options.stellarNetwork;
            const capabilities = buildCapabilitiesForCaller(caller);
            const content = await readMcpResource(uri, {
              whatsappNumber: options.providers?.whatsappNumber,
              checkoutOrigin:
                options.providers?.approvalPublicUrl?.trim() ||
                options.providers?.publicAppUrl?.trim(),
              store: options.store,
              workspaceId: caller.workspaceId,
              actorId: caller.actorId,
              scope: caller.scope,
              toolsets: caller.toolsets,
              readOnly: caller.readOnly,
              sessionId: caller.sessionId,
              grantId: caller.grantId,
              readTool: (tool, args, links) =>
                executeCall(prepareCall(tool, args, caller, true), caller, links),
              stellarNetwork,
              now: options.now,
              ...(capabilities.fetchLiveFxRate
                ? { fetchLiveFxRate: capabilities.fetchLiveFxRate }
                : {}),
              resolveBalances: () =>
                capabilities.resolveBalances!({
                  store: options.store,
                  workspaceId: caller.workspaceId,
                  actorId: caller.actorId,
                  customerId: caller.actorId,
                  scope: caller.scope,
                  ...(stellarNetwork ? { network: stellarNetwork } : {}),
                }),
            });
            return {
              jsonrpc: '2.0',
              id,
              result: {
                contents: [content],
              },
            };
          } catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            return {
              jsonrpc: '2.0',
              id,
              error: {
                code: -32002,
                message,
              },
            };
          }
        }

        case 'prompts/list':
          return {
            jsonrpc: '2.0',
            id,
            result: {
              prompts: MCP_PROMPTS.filter((item) => allowsMcpPrompt(item.name, caller)),
            },
          };

        case 'prompts/get': {
          const params = request.params ?? {};
          const name = typeof params['name'] === 'string' ? params['name'].trim() : '';
          if (!name) {
            return {
              jsonrpc: '2.0',
              id,
              error: { code: -32602, message: 'Missing required params.name for prompts/get.' },
            };
          }
          const promptArgs =
            typeof params['arguments'] === 'object' && params['arguments'] !== null
              ? (params['arguments'] as Record<string, unknown>)
              : {};
          try {
            if (!allowsMcpPrompt(name, caller))
              throw new Error('PROMPT_NOT_FOUND: Unknown or inaccessible prompt.');
            if (
              params['arguments'] !== undefined &&
              (params['arguments'] === null ||
                typeof params['arguments'] !== 'object' ||
                Array.isArray(params['arguments']))
            )
              throw new Error('INVALID_PROMPT_ARGS: Expected an object.');
            const result = getMcpPrompt(name, promptArgs);
            return {
              jsonrpc: '2.0',
              id,
              result,
            };
          } catch (err) {
            return {
              jsonrpc: '2.0',
              id,
              error: {
                code: -32602,
                message: err instanceof Error ? err.message : String(err),
              },
            };
          }
        }

        default:
          return {
            jsonrpc: '2.0',
            id,
            error: {
              code: -32601,
              message: `Method not found: ${request.method}`,
            },
          };
      }
    },
  };
}
