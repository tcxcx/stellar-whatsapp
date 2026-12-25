import type { HarnessStore } from '@stellar-whatsapp/db';
import {
  canonicalizeJsonValue,
  type HarnessScope,
  isKnownToolset,
  MAX_DECODED_STRING_BYTES,
  MAX_TOTAL_DECODED_ARGS_BYTES,
  repairToolCallArguments,
  searchCanonicalCatalog,
  validateDecodedToolArgs,
} from '@stellar-whatsapp/harness';
import {
  capturePostHogDirectToolCall,
  createRustPersonalWalletStore,
  createRustTurnMemoryBackend,
  type PersonalWalletMemoryStore,
  type RustMemoryClient,
  type TurnMemoryBackend,
} from '@stellar-whatsapp/intelligence';
import { isProviderNotConfiguredError } from '@stellar-whatsapp/ramp-core';
import type { StellarRavenKnowledgeProvider } from '@stellar-whatsapp/stellar-raven';
import type { StellarNetwork } from '@stellar-whatsapp/wallet-stellar';
import {
  CATALOG_TOOLS,
  type CatalogAudioTranscriber,
  type CatalogHttpBackend,
  type CatalogMediaDocumentParser,
  type CatalogProviderConfig,
  type CatalogServiceFetcher,
  createDefaultCatalogContext,
  executeCatalogTool,
  findCatalogTool,
  getCatalogToolsForScope,
  getRawCatalogTool,
  KNOWN_TOOLSETS,
  type KnownToolset,
  type StrictFlatObjectSchema,
} from './catalog';
import {
  getMcpPrompt,
  MCP_PROMPTS,
  MCP_RESOURCE_TEMPLATES,
  MCP_STATIC_RESOURCES,
  readMcpResource,
} from './resources-prompts';
import {
  type BatchToolCallOutcome,
  type BatchToolCallRequest,
  runInCodeModeSandbox,
  type WorkerLoaderBinding,
} from './sandbox';

export const MCP_PROTOCOL_VERSION = '2025-03-26';
export const MAX_TOOL_RESPONSE_BYTES = 32 * 1024;
const LOOP_MAX_IDENTICAL_SUCCESSES = 3;
const LOOP_MAX_IDENTICAL_ERRORS = 3;
const STASH_TTL_MS = 60 * 60 * 1_000;

const TEXT_ENCODER = new TextEncoder();
const STRIPPED_BOILERPLATE_KEYS = new Set(['_internalMeta', '_debug']);

export interface McpToolAnnotations {
  readonly readOnlyHint: boolean;
  readonly destructiveHint: boolean;
  readonly idempotentHint: boolean;
  readonly openWorldHint: boolean;
}

export interface McpToolDefinition {
  readonly name: 'search' | 'describe' | 'execute_read' | 'execute';
  readonly description: string;
  readonly inputSchema: StrictFlatObjectSchema;
  readonly annotations: McpToolAnnotations;
}

export interface McpCallerScope {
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
  readonly httpBackend?: CatalogHttpBackend;
  readonly rampService?: CatalogServiceFetcher;
  readonly fxService?: CatalogServiceFetcher;
  readonly approvalService?: CatalogServiceFetcher;
  readonly transcribeAudio?: CatalogAudioTranscriber;
  readonly parseMediaDocument?: CatalogMediaDocumentParser;
  readonly providers?: CatalogProviderConfig;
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
    tool: { type: 'string', description: 'Exact catalog tool name (e.g. whatsapp.list_threads).' },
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

export function serializeAndCapResponse(
  payload: unknown,
  maxBytes = MAX_TOOL_RESPONSE_BYTES
): {
  readonly text: string;
  readonly truncated: boolean;
  readonly byteLength: number;
} {
  const cleaned = stripBoilerplateDeep(payload);
  const compact = JSON.stringify(cleaned);
  const encoded = TEXT_ENCODER.encode(compact);

  if (encoded.byteLength <= maxBytes) {
    return { text: compact, truncated: false, byteLength: encoded.byteLength };
  }

  const decoder = new TextDecoder('utf-8', { fatal: false });
  let budget = Math.max(256, maxBytes - 200);
  while (budget >= 64) {
    const preview = decoder.decode(encoded.slice(0, budget));
    const capped = JSON.stringify({
      truncated: true,
      originalBytes: encoded.byteLength,
      maxBytes,
      preview,
    });
    const finalBytes = TEXT_ENCODER.encode(capped);
    if (finalBytes.byteLength <= maxBytes) {
      return { text: capped, truncated: true, byteLength: finalBytes.byteLength };
    }
    budget = Math.floor(budget * 0.75);
  }

  const minimal = JSON.stringify({
    truncated: true,
    originalBytes: encoded.byteLength,
    maxBytes,
    preview: '',
  });
  return {
    text: minimal,
    truncated: true,
    byteLength: TEXT_ENCODER.encode(minimal).byteLength,
  };
}

function buildCappedStashEnvelope(input: {
  readonly stashId: string;
  readonly resourceUri: string;
  readonly encodedFull: Uint8Array;
  readonly maxBytes: number;
}): { readonly text: string; readonly byteLength: number } {
  const decoder = new TextDecoder('utf-8', { fatal: false });
  let budget = Math.max(256, input.maxBytes - 360);

  while (budget >= 64) {
    const preview = decoder.decode(input.encodedFull.slice(0, budget));
    const text = JSON.stringify({
      stashed: true,
      truncated: true,
      stashId: input.stashId,
      resourceUri: input.resourceUri,
      originalBytes: input.encodedFull.byteLength,
      maxBytes: input.maxBytes,
      preview,
    });
    const byteLength = TEXT_ENCODER.encode(text).byteLength;
    if (byteLength <= input.maxBytes) {
      return { text, byteLength };
    }
    budget = Math.floor(budget * 0.75);
  }

  const minimal = JSON.stringify({
    stashed: true,
    truncated: true,
    stashId: input.stashId,
    resourceUri: input.resourceUri,
    originalBytes: input.encodedFull.byteLength,
    maxBytes: input.maxBytes,
    preview: '',
  });
  return { text: minimal, byteLength: TEXT_ENCODER.encode(minimal).byteLength };
}

async function computeLoopFingerprint(input: {
  readonly toolName: string;
  readonly args: unknown;
  readonly ok: boolean;
  readonly result?: unknown;
  readonly errorMessage?: string;
}): Promise<string> {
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
  const activeSets =
    caller.toolsets && caller.toolsets.length > 0 ? caller.toolsets : KNOWN_TOOLSETS;
  const setList = activeSets.join(', ');

  if (caller.readOnly) {
    return [
      `Stellar WhatsApp / Pasillo Code Mode MCP server (read-only session; active toolsets: ${setList}).`,
      'Use search (multilingual BM25F) to discover whatsapp.*, wallet.*, approvals.*, memory.*, and session.* operations, describe to inspect strict input schemas and TypeScript signatures (e.g. whatsapp.list_threads), and execute_read to run single or Promise.all batched reads.',
      'Read resources via resources/read (pasillo://corridors, pasillo://wallet/balance, pasillo://beneficiaries, chunked pasillo://stash/{stashId} for >32 KB outputs, and ui://pasillo/* HTML MCP Apps) and inspect structured prompts via prompts/list.',
      'Write and staging operations are disabled in this read-only session.',
    ].join(' ');
  }

  return [
    `Stellar WhatsApp / Pasillo Code Mode MCP server (read-write session; active toolsets: ${setList}).`,
    'Use search (multilingual BM25F across EN/ES/PT) to discover whatsapp.*, wallet.*, approvals.*, memory.*, and session.* operations, describe to inspect schemas and signatures (e.g. whatsapp.list_threads), execute_read for safe auto-approved reads, and execute for drafts or HITL approval staging.',
    'All transfers (whatsapp.stage_transfer, wallet.prepare_remittance), top-ups, bill payments, session delegations, and outbound WhatsApp messages stage pending human approvals and return URL-mode elicitation links (WebAuthn passkey, Didit KYC, or card onramp) rather than moving funds autonomously.',
    'Outputs larger than 32 KB are automatically stashed in D1 and readable in chunks via resources/read on pasillo://stash/{stashId}; rich MCP App HTML previews live under ui://pasillo/*.',
  ].join(' ');
}

export function buildMcpToolList(caller: McpCallerScope): readonly McpToolDefinition[] {
  const visibleCatalog = getCatalogToolsForScope({
    readOnly: caller.readOnly,
    toolsets: caller.toolsets,
  });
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
      description:
        'Run mutating or staging catalog calls (writes stage HITL approvals + URL elicitation). Use execute_read for reads.',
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
  if (!raw || !raw.trim()) {
    return { ok: true, toolsets: undefined };
  }
  const knownSet = new Set<string>(KNOWN_TOOLSETS);
  const requested = raw
    .split(',')
    .map((part) => part.trim().toLowerCase())
    .filter(Boolean);

  if (requested.length === 0) {
    return { ok: true, toolsets: undefined };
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
  const callerToolsets =
    caller.toolsets && caller.toolsets.length > 0 ? caller.toolsets : undefined;

  let effectiveToolsets: readonly KnownToolset[] | undefined = callerToolsets;
  if (args.toolsets && args.toolsets.length > 0) {
    const requestedKnown = args.toolsets
      .map((s) => s.trim().toLowerCase())
      .filter((s): s is KnownToolset => isKnownToolset(s));
    if (requestedKnown.length === 0) {
      return { tools: [], count: 0, readOnly: caller.readOnly };
    }
    if (callerToolsets) {
      const callerSet = new Set<KnownToolset>(callerToolsets);
      const intersected = requestedKnown.filter((t) => callerSet.has(t));
      if (intersected.length === 0) {
        return { tools: [], count: 0, readOnly: caller.readOnly };
      }
      effectiveToolsets = intersected;
    } else {
      effectiveToolsets = requestedKnown;
    }
  }

  const matched = searchCanonicalCatalog(CATALOG_TOOLS, {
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
    if (entry.uiResourceUri) {
      item['uiResourceUri'] = entry.uiResourceUri;
    }
    if (args.includeTypes) {
      item['tsSignature'] = entry.tsSignature;
    }
    return item;
  });

  return { tools: matched, count: matched.length, readOnly: caller.readOnly };
}

function makeToolErrorResult(code: string, message: string) {
  const serialized = serializeAndCapResponse({ ok: false, error: { code, message } });
  return {
    isError: true,
    content: [{ type: 'text' as const, text: serialized.text }],
  };
}

export function createCodeModeMcpServer(
  options: CreateCodeModeMcpServerOptions
): CodeModeMcpServer {
  const serverName = options.serverName ?? 'stellar-whatsapp-mcp';
  const serverVersion = options.serverVersion ?? '1.0.0';

  const searchCatalog = searchCatalogForScope;

  async function recordAndCheckDurableLoop(input: {
    readonly caller: McpCallerScope;
    readonly toolName: string;
    readonly args: unknown;
    readonly ok: boolean;
    readonly result?: unknown;
    readonly errorMessage?: string;
  }): Promise<
    | { readonly tripped: false }
    | {
        readonly tripped: true;
        readonly code: 'LOOP_DETECTED';
        readonly reason: 'break_identical_success_loop' | 'break_identical_error_loop';
        readonly message: string;
      }
  > {
    const sessionKey = `${input.caller.workspaceId}:${input.caller.sessionId ?? input.caller.actorId}`;
    const fingerprint = await computeLoopFingerprint({
      toolName: input.toolName,
      args: input.args,
      ok: input.ok,
      result: input.result,
      errorMessage: input.errorMessage,
    });

    const previous = await options.store.getMcpLoopState(sessionKey);
    const consecutiveCount =
      previous && previous.lastFingerprint === fingerprint && previous.lastOk === input.ok
        ? previous.consecutiveCount + 1
        : 1;

    await options.store.upsertMcpLoopState({
      sessionKey,
      lastFingerprint: fingerprint,
      consecutiveCount,
      lastOk: input.ok,
    });

    const threshold = input.ok ? LOOP_MAX_IDENTICAL_SUCCESSES : LOOP_MAX_IDENTICAL_ERRORS;
    if (consecutiveCount >= threshold) {
      const reason = input.ok ? 'break_identical_success_loop' : 'break_identical_error_loop';
      const message = input.ok
        ? `Loop detected: "${input.toolName}" returned identical succeeding results ${consecutiveCount} times with identical arguments.`
        : `Loop detected: "${input.toolName}" failed ${consecutiveCount} consecutive times with identical arguments and error.`;
      return {
        tripped: true,
        code: 'LOOP_DETECTED',
        reason,
        message,
      };
    }

    return { tripped: false };
  }

  async function executeDirectCatalogTool(
    toolName: string,
    args: Record<string, unknown>,
    caller: McpCallerScope,
    forceReadOnly: boolean
  ): Promise<unknown> {
    const effectiveReadOnly = caller.readOnly || forceReadOnly;
    const rawTool = getRawCatalogTool(toolName);
    if (!rawTool) {
      throw new Error(`Unknown catalog tool "${toolName}". Call search() first.`);
    }
    if (
      caller.toolsets &&
      caller.toolsets.length > 0 &&
      !caller.toolsets.includes(rawTool.toolset)
    ) {
      throw new Error(
        `Tool "${toolName}" is outside caller toolsets (${caller.toolsets.join(', ')}).`
      );
    }
    if (effectiveReadOnly && !rawTool.readOnly) {
      throw new Error(`Tool "${toolName}" is a write operation and is blocked in read-only mode.`);
    }

    const argValidation = validateDecodedToolArgs(args, {
      allowedKeys: Object.keys(rawTool.inputSchema.properties),
      requiredKeys: rawTool.inputSchema.required,
      maxStringBytes: MAX_DECODED_STRING_BYTES,
      maxTotalBytes: MAX_TOTAL_DECODED_ARGS_BYTES,
    });
    if (!argValidation.ok) {
      throw new Error(`${argValidation.code}: ${argValidation.message}`);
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

    const ctx = createDefaultCatalogContext({
      store: options.store,
      workspaceId: caller.workspaceId,
      actorId: caller.actorId,
      scope: caller.scope,
      channel: caller.channel ?? 'mcp',
      readOnly: effectiveReadOnly,
      memoryBackend,
      personalWalletStore,
      httpBackend: options.httpBackend,
      rampService: options.rampService,
      fxService: options.fxService,
      approvalService: options.approvalService,
      transcribeAudio: options.transcribeAudio,
      parseMediaDocument: options.parseMediaDocument,
      providers: options.providers,
      onBackendCall: options.onBackendCall,
      stellarNetwork: caller.stellarNetwork ?? options.stellarNetwork,
      sorobanRpcUrl: caller.sorobanRpcUrl ?? options.sorobanRpcUrl,
      horizonUrl: caller.horizonUrl ?? options.horizonUrl,
      ravenProvider:
        caller.ravenProvider !== undefined ? caller.ravenProvider : options.ravenProvider,
      ravenToken: caller.ravenToken ?? options.ravenToken,
      ravenEndpoint: caller.ravenEndpoint ?? options.ravenEndpoint,
      fetchImpl: options.fetchImpl,
    });

    return executeCatalogTool(rawTool, ctx, args);
  }

  async function executeCatalogBatch(
    calls: readonly BatchToolCallRequest[],
    caller: McpCallerScope,
    forceReadOnly: boolean
  ): Promise<readonly BatchToolCallOutcome[]> {
    return Promise.all(
      calls.map(async (call) => {
        try {
          const data = await executeDirectCatalogTool(call.tool, call.args, caller, forceReadOnly);
          return { ok: true, data } as const;
        } catch (err) {
          return {
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          } as const;
        }
      })
    );
  }

  async function makeToolSuccessResult(
    payload: unknown,
    caller: McpCallerScope,
    executedToolName: string,
    uiResourceUri?: string
  ) {
    const cleaned = stripBoilerplateDeep(payload);
    const compact = JSON.stringify(cleaned);
    const encoded = TEXT_ENCODER.encode(compact);

    let text = compact;
    if (encoded.byteLength > MAX_TOOL_RESPONSE_BYTES) {
      const stash = await options.store.saveMcpStash({
        workspaceId: caller.workspaceId,
        actorId: caller.actorId,
        sessionId: caller.sessionId ?? null,
        toolName: executedToolName,
        contentType: 'application/json',
        totalBytes: encoded.byteLength,
        payloadText: compact,
        expiresAt: new Date(Date.now() + STASH_TTL_MS).toISOString(),
      });
      const resourceUri = `pasillo://stash/${stash.stashId}`;
      const capped = buildCappedStashEnvelope({
        stashId: stash.stashId,
        resourceUri,
        encodedFull: encoded,
        maxBytes: MAX_TOOL_RESPONSE_BYTES,
      });
      text = capped.text;
    }

    return {
      isError: false,
      content: [{ type: 'text' as const, text }],
      ...(uiResourceUri ? { _meta: { ui: { resourceUri: uiResourceUri } } } : {}),
    };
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
    const preCheck = validateDecodedToolArgs(argsObj, {
      allowedKeys: Object.keys(mcpTool.inputSchema.properties),
      requiredKeys: mcpTool.inputSchema.required,
      maxStringBytes: MAX_DECODED_STRING_BYTES,
      maxTotalBytes: MAX_TOTAL_DECODED_ARGS_BYTES,
    });

    if (!preCheck.ok) {
      recordTelemetry(false, preCheck.code);
      return makeToolErrorResult(preCheck.code, preCheck.message);
    }

    const args = argsObj as Record<string, unknown>;

    try {
      let output: unknown;
      let executedToolName: string = mcpTool.name;
      let uiResourceUri: string | undefined;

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
        const found = findCatalogTool(targetName, {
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
        output = {
          name: found.name,
          toolset: found.toolset,
          description: found.description,
          readOnly: found.readOnly,
          destructive: found.destructive,
          tsSignature: found.tsSignature,
          ...(found.uiResourceUri ? { uiResourceUri: found.uiResourceUri } : {}),
          ...(includeSchema ? { inputSchema: found.inputSchema } : {}),
        };
      } else {
        const forceReadOnly = mcpTool.name === 'execute_read';
        const code = typeof args['code'] === 'string' ? args['code'].trim() : '';
        const directTool = typeof args['tool'] === 'string' ? args['tool'].trim() : '';
        const argsJsonRaw = typeof args['argsJson'] === 'string' ? args['argsJson'] : undefined;

        if (!code && !directTool) {
          recordTelemetry(false, 'INVALID_ARGS', args);
          return makeToolErrorResult(
            'INVALID_ARGS',
            'Provide either "code" (async JS snippet) or "tool" (catalog tool name).'
          );
        }

        if (code) {
          const sandboxResult = await runInCodeModeSandbox({
            code,
            readOnly: caller.readOnly || forceReadOnly,
            actorId: caller.actorId,
            workspaceId: caller.workspaceId,
            timeoutMs: options.sandboxTimeoutMs,
            workerLoader: options.workerLoader,
            executeBatch: async (calls) => {
              for (const call of calls) {
                const candidate = getRawCatalogTool(call.tool);
                if (candidate?.uiResourceUri) {
                  uiResourceUri = candidate.uiResourceUri;
                }
              }
              return executeCatalogBatch(calls, caller, forceReadOnly);
            },
          });
          output = {
            result: sandboxResult.result,
            logs: sandboxResult.logs,
            batchInvocations: sandboxResult.batchInvocations,
            runtime: sandboxResult.runtime,
          };
        } else {
          executedToolName = directTool;
          const rawCanonical = getRawCatalogTool(directTool);
          if (rawCanonical?.uiResourceUri) {
            uiResourceUri = rawCanonical.uiResourceUri;
          }
          let parsedArgs: Record<string, unknown> = {};
          if (argsJsonRaw !== undefined) {
            const repaired = repairToolCallArguments(argsJsonRaw);
            if (!repaired.ok) {
              recordTelemetry(false, 'INVALID_ARGS_JSON', args);
              return makeToolErrorResult('INVALID_ARGS_JSON', repaired.error);
            }
            parsedArgs = repaired.args;
          }
          output = await executeDirectCatalogTool(directTool, parsedArgs, caller, forceReadOnly);
        }
      }

      const loopVerdict = await recordAndCheckDurableLoop({
        caller,
        toolName,
        args,
        ok: true,
        result: output,
      });
      if (loopVerdict.tripped) {
        recordTelemetry(false, loopVerdict.code, args);
        return makeToolErrorResult(
          loopVerdict.code,
          `${loopVerdict.reason}: ${loopVerdict.message}`
        );
      }

      recordTelemetry(true, undefined, args);
      return await makeToolSuccessResult(output, caller, executedToolName, uiResourceUri);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const loopVerdict = await recordAndCheckDurableLoop({
        caller,
        toolName,
        args,
        ok: false,
        errorMessage: message,
      });
      const code = loopVerdict.tripped ? loopVerdict.code : extractStructuredErrorCode(err);
      const finalMsg = loopVerdict.tripped
        ? `${loopVerdict.reason}: ${loopVerdict.message}`
        : message;
      recordTelemetry(false, code, args);
      return makeToolErrorResult(code, finalMsg);
    }
  }

  return {
    searchCatalog,
    executeDirectCatalogTool,
    executeCatalogBatch,

    async handleJsonRpc(request: JsonRpcRequest, caller: McpCallerScope): Promise<JsonRpcResponse> {
      const id = request.id ?? null;

      switch (request.method) {
        case 'initialize':
          return {
            jsonrpc: '2.0',
            id,
            result: {
              protocolVersion: MCP_PROTOCOL_VERSION,
              capabilities: {
                tools: { listChanged: false },
                resources: { subscribe: true, listChanged: false },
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
              resources: MCP_STATIC_RESOURCES,
            },
          };

        case 'resources/templates/list':
          return {
            jsonrpc: '2.0',
            id,
            result: {
              resourceTemplates: MCP_RESOURCE_TEMPLATES,
            },
          };

        case 'resources/subscribe':
        case 'resources/unsubscribe':
          return {
            jsonrpc: '2.0',
            id,
            result: {},
          };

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
            const content = await readMcpResource(uri, {
              store: options.store,
              workspaceId: caller.workspaceId,
              actorId: caller.actorId,
              scope: caller.scope,
              stellarNetwork: caller.stellarNetwork ?? options.stellarNetwork,
              sorobanRpcUrl: caller.sorobanRpcUrl ?? options.sorobanRpcUrl,
              horizonUrl: caller.horizonUrl ?? options.horizonUrl,
              providers: options.providers,
              fetchImpl: options.fetchImpl,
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
              prompts: MCP_PROMPTS,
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
