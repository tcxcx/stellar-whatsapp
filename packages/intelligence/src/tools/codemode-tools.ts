import {
  CANONICAL_TOOL_BY_NAME,
  evaluateCodeModeSnippet,
  FORBIDDEN_ARBITRARY_CALL_NAMES,
  isWriteOrStagingToolName,
} from '@stellar-whatsapp/harness';
import { tool, type ToolSet } from 'ai';
import { z } from 'zod';

const READ_ONLY_CODEMODE_EXECUTE_BRAND = new WeakSet<object>();

const DEFAULT_SNIPPET_TIMEOUT_MS = 5_000;
const DEFAULT_MAX_SNIPPET_CALLS = 25;
const FORBIDDEN_ARG_KEYS = new Set(['__proto__', 'prototype', 'constructor']);
const EXTRA_UNKNOWN_WRITE_SEGMENTS = new Set([
  'save',
  'set',
  'start',
  'prepare',
  'withdraw',
  'deposit',
  'redeem',
  'claim',
  'pay',
]);

export function isReadOnlyCodemodeExecuteTool(candidate: unknown): boolean {
  return (
    typeof candidate === 'object' &&
    candidate !== null &&
    READ_ONLY_CODEMODE_EXECUTE_BRAND.has(candidate)
  );
}

export interface CodeModeBatchCall {
  readonly tool: string;
  readonly args: Record<string, unknown>;
  readonly readOnly: boolean;
}

export type CodeModeBatchOutcome =
  | { readonly ok: true; readonly data: unknown }
  | { readonly ok: false; readonly error: string };

export interface CodeModeToolsBackend {
  search(input: {
    readonly query: string;
    readonly toolsets?: readonly string[];
    readonly limit?: number;
  }): Promise<unknown>;
  execute(input: {
    readonly tool: string;
    readonly args: Record<string, unknown>;
    readonly readOnly: boolean;
  }): Promise<unknown>;
  executeBatch?(calls: readonly CodeModeBatchCall[]): Promise<readonly CodeModeBatchOutcome[]>;
  recallMemory(input: { readonly query: string; readonly limit?: number }): Promise<unknown>;
  rememberMemory(input: {
    readonly content: string;
    readonly category?: string;
    readonly tags?: readonly string[];
  }): Promise<unknown>;
}

export interface RecordedToolInvocation {
  readonly toolName: string;
  readonly args: Record<string, unknown>;
  readonly ok: boolean;
  readonly durationMs: number;
  readonly output?: unknown;
  readonly error?: string;
}

export interface CodeModeSnippetExecutionResult {
  readonly result: unknown;
  readonly logs: readonly string[];
  readonly batchInvocations: number;
  readonly runtime: 'local_sandbox';
}

export interface CreateCodeModeToolsOptions {
  readonly backend: CodeModeToolsBackend;
  readonly readOnly: boolean;
  readonly onToolRecorded?: (record: RecordedToolInvocation) => void;
  readonly sandboxTimeoutMs?: number;
  readonly maxSnippetSteps?: number;
  readonly maxSnippetCalls?: number;
}

type ParsedCodeModeExecuteRequest =
  | {
      readonly kind: 'single';
      readonly tool: string;
      readonly args: Record<string, unknown>;
    }
  | {
      readonly kind: 'snippet';
      readonly code: string;
    };

function formatLogArg(value: unknown): string {
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function sanitizeToolArgs(raw: unknown): Record<string, unknown> {
  if (raw === undefined || raw === null) {
    return {};
  }
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('Tool arguments must be a plain object.');
  }
  const clean: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (FORBIDDEN_ARG_KEYS.has(key)) {
      continue;
    }
    clean[key] = value;
  }
  return clean;
}

function assertCodeModeToolAllowed(toolName: string, readOnly: boolean): string {
  const normalized = toolName.trim();
  if (!normalized) {
    throw new Error('Tool name must be a non-empty string.');
  }
  const lower = normalized.toLowerCase();
  if (FORBIDDEN_ARBITRARY_CALL_NAMES.has(lower)) {
    throw new Error(`SECURITY_BLOCK: Tool "${normalized}" is forbidden in Code Mode execution.`);
  }
  if (readOnly) {
    const canonical = CANONICAL_TOOL_BY_NAME.get(lower);
    if (canonical) {
      if (!canonical.readOnly) {
        throw new Error(
          `READ_ONLY_BLOCKED: Write tool "${normalized}" is blocked in read-only mode.`
        );
      }
      return canonical.name;
    }
    if (isWriteOrStagingToolName(normalized)) {
      throw new Error(
        `READ_ONLY_BLOCKED: Write tool "${normalized}" is blocked in read-only mode.`
      );
    }
    const segments = lower.split(/[._:-]+/).filter(Boolean);
    for (const segment of segments) {
      if (EXTRA_UNKNOWN_WRITE_SEGMENTS.has(segment)) {
        throw new Error(
          `READ_ONLY_BLOCKED: Write tool "${normalized}" is blocked in read-only mode.`
        );
      }
    }
  }
  return normalized;
}

function parseCodeModeExecuteInput(input: {
  readonly tool?: string;
  readonly args?: Record<string, unknown>;
  readonly code?: string;
}): ParsedCodeModeExecuteRequest {
  const toolName = input.tool?.trim() ?? '';
  const code = input.code?.trim() ?? '';

  if (toolName && code) {
    throw new Error('Provide either "tool" or "code" to codemode_execute, not both.');
  }
  if (code) {
    return { kind: 'snippet', code };
  }
  if (toolName) {
    return { kind: 'single', tool: toolName, args: sanitizeToolArgs(input.args) };
  }
  throw new Error(
    'Provide either "tool" (catalog tool name) or "code" (async JS snippet) to codemode_execute.'
  );
}

async function runWithTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`Code Mode snippet execution timed out after ${timeoutMs}ms.`));
    }, timeoutMs);
  });

  try {
    return await Promise.race([promise, timeoutPromise]);
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}

async function executeCodeModeSnippet(options: {
  readonly code: string;
  readonly backend: CodeModeToolsBackend;
  readonly readOnly: boolean;
  readonly timeoutMs: number;
  readonly maxSteps?: number;
  readonly maxCalls: number;
}): Promise<CodeModeSnippetExecutionResult> {
  if (/\beval\s*\(/.test(options.code)) {
    throw new Error('Direct eval() is forbidden in Code Mode sandbox.');
  }

  const logs: string[] = [];
  let batchInvocations = 0;
  let totalCalls = 0;

  interface QueuedCall {
    readonly tool: string;
    readonly args: Record<string, unknown>;
    readonly resolve: (value: unknown) => void;
    readonly reject: (reason: Error) => void;
  }

  let queue: QueuedCall[] = [];
  let flushScheduled = false;

  const flushBatch = async (): Promise<void> => {
    flushScheduled = false;
    const batch = queue;
    queue = [];
    if (batch.length === 0) return;

    const validatedCalls: CodeModeBatchCall[] = [];
    for (const entry of batch) {
      try {
        const safeTool = assertCodeModeToolAllowed(entry.tool, options.readOnly);
        validatedCalls.push({
          tool: safeTool,
          args: entry.args,
          readOnly: options.readOnly,
        });
      } catch (err) {
        const securityError = err instanceof Error ? err : new Error(String(err));
        for (const pending of batch) {
          pending.reject(securityError);
        }
        return;
      }
    }

    batchInvocations += 1;
    try {
      const outcomes: readonly CodeModeBatchOutcome[] = options.backend.executeBatch
        ? await options.backend.executeBatch(validatedCalls)
        : await Promise.all(
            validatedCalls.map(async (call): Promise<CodeModeBatchOutcome> => {
              try {
                const data = await options.backend.execute(call);
                return { ok: true, data };
              } catch (err) {
                return {
                  ok: false,
                  error: err instanceof Error ? err.message : String(err),
                };
              }
            })
          );

      for (let i = 0; i < batch.length; i += 1) {
        const entry = batch[i]!;
        const outcome = outcomes[i];
        if (outcome?.ok) {
          entry.resolve(outcome.data);
        } else {
          entry.reject(new Error(outcome?.error ?? `Tool "${entry.tool}" failed`));
        }
      }
    } catch (err) {
      const error = err instanceof Error ? err : new Error(String(err));
      for (const entry of batch) {
        entry.reject(error);
      }
    }
  };

  const harness = Object.freeze({
    call(toolName: unknown, rawArgs: unknown = {}): Promise<unknown> {
      if (typeof toolName !== 'string' || !toolName.trim()) {
        return Promise.reject(
          new Error('harness.call(tool, args) requires a non-empty string tool name.')
        );
      }
      let cleanArgs: Record<string, unknown>;
      try {
        cleanArgs = sanitizeToolArgs(rawArgs);
      } catch (err) {
        return Promise.reject(err instanceof Error ? err : new Error(String(err)));
      }
      totalCalls += 1;
      if (totalCalls > options.maxCalls) {
        return Promise.reject(
          new Error(
            `Code Mode snippet exceeded maximum of ${options.maxCalls} harness.call invocations.`
          )
        );
      }
      return new Promise((resolve, reject) => {
        queue.push({
          tool: toolName.trim(),
          args: cleanArgs,
          resolve,
          reject,
        });
        if (!flushScheduled) {
          flushScheduled = true;
          queueMicrotask(() => {
            void flushBatch();
          });
        }
      });
    },
  });

  const lexicalConsole = Object.freeze({
    log: (...args: unknown[]) => logs.push(args.map(formatLogArg).join(' ')),
    info: (...args: unknown[]) => logs.push(args.map(formatLogArg).join(' ')),
    warn: (...args: unknown[]) => logs.push(`[warn] ${args.map(formatLogArg).join(' ')}`),
    error: (...args: unknown[]) => logs.push(`[error] ${args.map(formatLogArg).join(' ')}`),
  });

  const result = await runWithTimeout(
    evaluateCodeModeSnippet({
      code: options.code,
      bindings: {
        harness,
        console: lexicalConsole,
      },
      ...(options.maxSteps !== undefined ? { maxSteps: options.maxSteps } : {}),
    }),
    options.timeoutMs
  );

  return {
    result: result ?? null,
    logs,
    batchInvocations,
    runtime: 'local_sandbox',
  };
}

export function createCodeModeTools(options: CreateCodeModeToolsOptions): ToolSet {
  const {
    backend,
    readOnly,
    onToolRecorded,
    sandboxTimeoutMs = DEFAULT_SNIPPET_TIMEOUT_MS,
    maxSnippetSteps,
    maxSnippetCalls = DEFAULT_MAX_SNIPPET_CALLS,
  } = options;

  async function runTracked<T>(
    toolName: string,
    args: Record<string, unknown>,
    fn: () => Promise<T>
  ): Promise<T> {
    const start = Date.now();
    try {
      const output = await fn();
      onToolRecorded?.({
        toolName,
        args,
        ok: true,
        durationMs: Math.max(0, Date.now() - start),
        output,
      });
      return output;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      onToolRecorded?.({
        toolName,
        args,
        ok: false,
        durationMs: Math.max(0, Date.now() - start),
        error: message,
      });
      throw err;
    }
  }

  const codemodeSearchTool = tool({
    description:
      'Search available WhatsApp, wallet, approvals, memory, and session catalog tools by multilingual keyword or intent. Read-only.',
    inputSchema: z.object({
      query: z.string().min(1).describe('Keyword or intent to match catalog tools.'),
      toolsets: z.array(z.string()).optional().describe('Optional toolset filter list.'),
      limit: z.number().int().min(1).max(25).optional().describe('Max tools to return.'),
    }),
    execute: async (input) =>
      runTracked('codemode_search', input as Record<string, unknown>, () =>
        backend.search({
          query: input.query,
          toolsets: input.toolsets,
          limit: input.limit,
        })
      ),
  });

  const codemodeExecuteTool = tool({
    description: readOnly
      ? 'Execute a read-only catalog tool ({ tool, args }) or batched async JS snippet ({ code } using harness.call) in sandboxed read-only mode. Mutating tools are blocked.'
      : 'Execute a catalog tool ({ tool, args }) or batched async JS snippet ({ code } using harness.call and Promise.all). Read tools run immediately; high-impact writes stage HITL approvals.',
    inputSchema: z.object({
      tool: z
        .string()
        .min(1)
        .optional()
        .describe(
          'Exact catalog tool name for single-call execution (e.g. whatsapp.list_threads).'
        ),
      args: z
        .record(z.string(), z.unknown())
        .optional()
        .describe('Arguments object for the catalog tool in single-call mode.'),
      code: z
        .string()
        .min(1)
        .max(32_768)
        .optional()
        .describe(
          'Multi-step async JS snippet using await harness.call(tool, args) and Promise.all for batched execution.'
        ),
    }),
    execute: async (input) =>
      runTracked('codemode_execute', input as Record<string, unknown>, async () => {
        const parsed = parseCodeModeExecuteInput(input);
        if (parsed.kind === 'snippet') {
          return executeCodeModeSnippet({
            code: parsed.code,
            backend,
            readOnly,
            timeoutMs: sandboxTimeoutMs,
            maxSteps: maxSnippetSteps,
            maxCalls: maxSnippetCalls,
          });
        }
        const safeTool = assertCodeModeToolAllowed(parsed.tool, readOnly);
        return backend.execute({
          tool: safeTool,
          args: parsed.args,
          readOnly,
        });
      }),
  });

  if (readOnly) {
    READ_ONLY_CODEMODE_EXECUTE_BRAND.add(codemodeExecuteTool);
  }

  const knowledgeRecallTool = tool({
    description:
      'Recall stored workspace or personal memories relevant to a query. Read-only and scope-fenced.',
    inputSchema: z.object({
      query: z.string().min(1).describe('Search query for memory recall.'),
      limit: z.number().int().min(1).max(20).optional().describe('Max memories to return.'),
    }),
    execute: async (input) =>
      runTracked('knowledge_recall', input as Record<string, unknown>, () =>
        backend.recallMemory({ query: input.query, limit: input.limit })
      ),
  });

  if (readOnly) {
    return {
      codemode_search: codemodeSearchTool,
      codemode_execute: codemodeExecuteTool,
      knowledge_recall: knowledgeRecallTool,
    };
  }

  const knowledgeRememberTool = tool({
    description:
      'Store a durable fact, decision, or preference in the active memory scope (personal or workspace).',
    inputSchema: z.object({
      content: z.string().min(1).describe('Memory content to store.'),
      category: z.string().optional().describe('Optional category label.'),
      tags: z.array(z.string()).optional().describe('Optional tags.'),
    }),
    execute: async (input) =>
      runTracked('knowledge_remember', input as Record<string, unknown>, () =>
        backend.rememberMemory({
          content: input.content,
          category: input.category,
          tags: input.tags,
        })
      ),
  });

  return {
    codemode_search: codemodeSearchTool,
    codemode_execute: codemodeExecuteTool,
    knowledge_recall: knowledgeRecallTool,
    knowledge_remember: knowledgeRememberTool,
  };
}
