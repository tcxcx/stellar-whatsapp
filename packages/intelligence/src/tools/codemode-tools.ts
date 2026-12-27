import {
  evaluateCodeModeSnippet,
  KNOWN_TOOLSETS,
  parseCodeModeInput,
  validateDecodedToolArgs,
} from '@stellar-whatsapp/harness';
import { tool, type ToolSet } from 'ai';
import { z } from 'zod';
import { MEMORY_KINDS } from '../rust-memory-client';
import { requireCanonicalToolCall } from '../tool-executor';

const READ_ONLY_CODEMODE_EXECUTE_BRAND = new WeakSet<object>();

const DEFAULT_SNIPPET_TIMEOUT_MS = 5_000;
const DEFAULT_MAX_SNIPPET_CALLS = 25;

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
  rememberMemory(input: { readonly content: string; readonly category?: string }): Promise<unknown>;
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

function codeModeCall(toolName: string, input: unknown, readOnly: boolean): CodeModeBatchCall {
  const { tool: descriptor, args } = requireCanonicalToolCall(toolName, input, { readOnly });
  return { tool: descriptor.name, args, readOnly };
}

function parseCodeModeExecuteInput(input: {
  readonly tool?: string;
  readonly args?: Record<string, unknown>;
  readonly code?: string;
}): ParsedCodeModeExecuteRequest {
  const toolName = input.tool?.trim() ?? '';
  const code = input.code?.trim() ?? '';

  if (code && (toolName || input.args !== undefined)) {
    throw new Error('Provide either "tool" or "code" to codemode_execute, not both.');
  }
  if (code) {
    return { kind: 'snippet', code };
  }
  if (toolName) {
    return { kind: 'single', tool: toolName, args: input.args === undefined ? {} : input.args };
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
    readonly args: unknown;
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

    try {
      const validatedCalls = batch.map(({ tool: name, args }) =>
        codeModeCall(name, args, options.readOnly)
      );
      const check = validateDecodedToolArgs({ calls: validatedCalls });
      if (!check.ok) throw new Error(`${check.code}: ${check.message}`);
      batchInvocations += 1;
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
          args: rawArgs,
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

const CODEMODE_SEARCH_INPUT_SCHEMA = z.strictObject({
  query: z.string().min(1).max(500).describe('Keyword or intent to match catalog tools.'),
  toolsets: z
    .array(z.enum(KNOWN_TOOLSETS))
    .min(1)
    .max(10)
    .optional()
    .describe('Optional toolset filter list.'),
  limit: z.number().int().min(1).max(25).optional().describe('Max tools to return.'),
});

const CODEMODE_EXECUTE_INPUT_SCHEMA = z.strictObject({
  tool: z
    .string()
    .min(1)
    .optional()
    .describe('Exact catalog tool name for single-call execution (e.g. whatsapp.get_summary).'),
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
});

const KNOWLEDGE_RECALL_INPUT_SCHEMA = z.strictObject({
  query: z.string().trim().min(1).describe('Search query for memory recall.'),
  limit: z.number().int().min(1).max(20).optional().describe('Max memories to return.'),
});

const KNOWLEDGE_REMEMBER_INPUT_SCHEMA = z.strictObject({
  content: z.string().trim().min(1).describe('Memory content to store.'),
  category: z.enum(MEMORY_KINDS).optional().describe('Memory category. Defaults to fact.'),
});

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
    schema: z.ZodObject,
    args: Record<string, unknown>,
    fn: () => Promise<T>
  ): Promise<T> {
    const start = Date.now();
    let output: T;
    try {
      const checked = parseCodeModeInput(schema, args);
      if (!checked.ok) throw new Error(`${checked.error.code}: ${checked.error.message}`);
      output = await fn();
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
    onToolRecorded?.({
      toolName,
      args,
      ok: true,
      durationMs: Math.max(0, Date.now() - start),
      output,
    });
    return output;
  }

  const codemodeSearchTool = tool({
    description:
      'Search available WhatsApp, wallet, approvals, memory, and session catalog tools by multilingual keyword or intent. Read-only.',
    inputSchema: CODEMODE_SEARCH_INPUT_SCHEMA,
    execute: async (input) =>
      runTracked('codemode_search', CODEMODE_SEARCH_INPUT_SCHEMA, input, () =>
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
    inputSchema: CODEMODE_EXECUTE_INPUT_SCHEMA,
    execute: async (input) =>
      runTracked('codemode_execute', CODEMODE_EXECUTE_INPUT_SCHEMA, input, async () => {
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
        return backend.execute(codeModeCall(parsed.tool, parsed.args, readOnly));
      }),
  });

  if (readOnly) {
    READ_ONLY_CODEMODE_EXECUTE_BRAND.add(codemodeExecuteTool);
  }

  const knowledgeRecallTool = tool({
    description:
      'Recall stored workspace or personal memories relevant to a query. Read-only and scope-fenced.',
    inputSchema: KNOWLEDGE_RECALL_INPUT_SCHEMA,
    execute: async (input) =>
      runTracked('knowledge_recall', KNOWLEDGE_RECALL_INPUT_SCHEMA, input, () =>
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
    inputSchema: KNOWLEDGE_REMEMBER_INPUT_SCHEMA,
    execute: async (input) =>
      runTracked('knowledge_remember', KNOWLEDGE_REMEMBER_INPUT_SCHEMA, input, () =>
        backend.rememberMemory({
          content: input.content,
          category: input.category,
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
