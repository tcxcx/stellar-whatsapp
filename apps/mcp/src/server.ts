import type { HarnessStore } from '@stellar-whatsapp/db';
import {
  type HarnessScope,
  MAX_DECODED_STRING_BYTES,
  MAX_TOTAL_DECODED_ARGS_BYTES,
  repairToolCallArguments,
  RepetitionLoopGuard,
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
import type { StellarRavenKnowledgeProvider } from '@stellar-whatsapp/stellar-raven';
import type { StellarNetwork } from '@stellar-whatsapp/wallet-stellar';
import {
  type CatalogAudioTranscriber,
  type CatalogHttpBackend,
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
  type BatchToolCallOutcome,
  type BatchToolCallRequest,
  runInCodeModeSandbox,
  type WorkerLoaderBinding,
} from './sandbox';

export const MCP_PROTOCOL_VERSION = '2025-03-26';
export const MAX_TOOL_RESPONSE_BYTES = 32 * 1024;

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
  readonly transcribeAudio?: CatalogAudioTranscriber;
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

  const envelopeOverhead = 160;
  const budget = Math.max(256, maxBytes - envelopeOverhead);
  const decoder = new TextDecoder('utf-8', { fatal: false });
  const preview = decoder.decode(encoded.slice(0, budget));
  const capped = JSON.stringify({
    truncated: true,
    originalBytes: encoded.byteLength,
    maxBytes,
    preview,
  });

  let finalBytes = TEXT_ENCODER.encode(capped);
  if (finalBytes.byteLength > maxBytes) {
    const tighterPreview = decoder.decode(encoded.slice(0, Math.max(64, budget - 256)));
    const tighter = JSON.stringify({
      truncated: true,
      originalBytes: encoded.byteLength,
      maxBytes,
      preview: tighterPreview,
    });
    finalBytes = TEXT_ENCODER.encode(tighter);
    return { text: tighter, truncated: true, byteLength: finalBytes.byteLength };
  }

  return { text: capped, truncated: true, byteLength: finalBytes.byteLength };
}

export function buildInitializeInstructions(caller: McpCallerScope): string {
  const activeSets =
    caller.toolsets && caller.toolsets.length > 0 ? caller.toolsets : KNOWN_TOOLSETS;
  const setList = activeSets.join(', ');

  if (caller.readOnly) {
    return [
      `Stellar WhatsApp Code Mode MCP server (read-only session; active toolsets: ${setList}).`,
      'Use search to discover whatsapp.* and approvals.* operations, describe to inspect parameters and TypeScript signatures (e.g. whatsapp.list_threads), and execute_read to run read-only queries or Promise.all batched reads.',
      'Write and staging operations are disabled in this read-only session.',
    ].join(' ');
  }

  return [
    `Stellar WhatsApp Code Mode MCP server (read-write session; active toolsets: ${setList}).`,
    'Use search to discover whatsapp.* operations, describe to inspect parameters and signatures (e.g. whatsapp.list_threads), execute_read for safe auto-approved reads, and execute for WhatsApp drafts or HITL approval staging.',
    'All Stellar transfers (whatsapp.stage_transfer) and outbound WhatsApp messages (whatsapp.stage_outbound) stage pending human approvals and require human review before settlement or delivery.',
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
        'Find catalog tools by keyword or intent before running execute_read. Read-only; defaults to 10 results.',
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
        'Inspect one catalog tool input schema and TypeScript return signature before calling it. Read-only.',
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
        'Run mutating or staging catalog calls (writes stage HITL approvals). Use execute_read for pure queries.',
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
  const visible = getCatalogToolsForScope({
    readOnly: caller.readOnly,
    toolsets: caller.toolsets,
  });
  const extraFilter =
    args.toolsets && args.toolsets.length > 0
      ? new Set(args.toolsets.map((s) => s.toLowerCase()))
      : null;
  const q = args.query.trim().toLowerCase();
  const limit = Math.min(50, Math.max(1, args.limit ?? 10));

  const matched = visible
    .filter((entry) => {
      if (extraFilter && !extraFilter.has(entry.toolset)) return false;
      if (!q || q === '*') return true;
      return (
        entry.name.toLowerCase().includes(q) ||
        entry.toolset.toLowerCase().includes(q) ||
        entry.description.toLowerCase().includes(q)
      );
    })
    .slice(0, limit)
    .map((entry) => {
      const item: Record<string, unknown> = {
        name: entry.name,
        toolset: entry.toolset,
        readOnly: entry.readOnly,
        destructive: entry.destructive,
        description: entry.description,
      };
      if (args.includeTypes) {
        item['tsSignature'] = entry.tsSignature;
      }
      return item;
    });

  return { tools: matched, count: matched.length, readOnly: caller.readOnly };
}

export function createCodeModeMcpServer(
  options: CreateCodeModeMcpServerOptions
): CodeModeMcpServer {
  const serverName = options.serverName ?? 'stellar-whatsapp-mcp';
  const serverVersion = options.serverVersion ?? '1.0.0';
  const loopGuards = new Map<string, RepetitionLoopGuard>();

  function getLoopGuard(sessionKey: string): RepetitionLoopGuard {
    let guard = loopGuards.get(sessionKey);
    if (!guard) {
      guard = new RepetitionLoopGuard({ maxIdenticalSuccesses: 3, maxIdenticalErrors: 3 });
      loopGuards.set(sessionKey, guard);
    }
    return guard;
  }

  const searchCatalog = searchCatalogForScope;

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
      transcribeAudio: options.transcribeAudio,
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

  function makeToolErrorResult(code: string, message: string) {
    const serialized = serializeAndCapResponse({ ok: false, error: { code, message } });
    return {
      isError: true,
      content: [{ type: 'text' as const, text: serialized.text }],
    };
  }

  function makeToolSuccessResult(payload: unknown) {
    const serialized = serializeAndCapResponse(payload);
    return {
      isError: false,
      content: [{ type: 'text' as const, text: serialized.text }],
    };
  }

  async function dispatchToolCall(
    toolName: string,
    rawArguments: unknown,
    caller: McpCallerScope
  ): Promise<{
    readonly isError: boolean;
    readonly content: ReadonlyArray<{ type: 'text'; text: string }>;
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
    const sessionKey = `${caller.workspaceId}:${caller.actorId}:${caller.sessionId ?? 'default'}`;
    const loopGuard = getLoopGuard(sessionKey);

    try {
      let output: unknown;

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
            executeBatch: (calls) => executeCatalogBatch(calls, caller, forceReadOnly),
          });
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
          output = await executeDirectCatalogTool(directTool, parsedArgs, caller, forceReadOnly);
        }
      }

      const loopVerdict = loopGuard.recordAndCheck({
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
      return makeToolSuccessResult(output);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const loopVerdict = loopGuard.recordAndCheck({
        toolName,
        args,
        ok: false,
        errorMessage: message,
      });
      const code = loopVerdict.tripped ? loopVerdict.code : 'EXECUTION_ERROR';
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
