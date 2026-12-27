import { evaluateCodeModeSnippet } from '@stellar-whatsapp/harness';

export interface BatchToolCallRequest {
  readonly tool: string;
  readonly args: Record<string, unknown>;
}

export type BatchToolCallOutcome =
  | { readonly ok: true; readonly data: unknown }
  | { readonly ok: false; readonly error: string };

export type ExecuteBatchFn = (
  calls: readonly BatchToolCallRequest[]
) => Promise<readonly BatchToolCallOutcome[]>;

export interface SandboxExecutionOptions {
  readonly code: string;
  readonly readOnly: boolean;
  readonly actorId: string;
  readonly workspaceId: string;
  readonly timeoutMs?: number;
  readonly executeBatch: ExecuteBatchFn;
  readonly workerLoader?: WorkerLoaderBinding;
}

export interface SandboxExecutionResult {
  readonly result: unknown;
  readonly logs: readonly string[];
  readonly batchInvocations: number;
  readonly runtime: 'worker_loader' | 'local_sandbox';
}

export interface WorkerLoaderStub {
  getEntrypoint(name?: string): {
    fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response>;
  };
}

export interface WorkerLoaderBinding {
  get(
    id: string,
    getCode: () => Promise<WorkerLoaderCodeConfig> | WorkerLoaderCodeConfig
  ): WorkerLoaderStub;
}

export interface WorkerLoaderCodeConfig {
  readonly compatibilityDate: string;
  readonly compatibilityFlags: readonly string[];
  readonly globalOutbound: null;
  readonly mainModule: string;
  readonly modules: Record<string, string>;
  readonly env?: Record<string, unknown>;
}

const DEFAULT_SANDBOX_TIMEOUT_MS = 5_000;
const DISPATCH_TOKEN_HEADER = 'x-codemode-dispatch-token';
const TEXT_ENCODER = new TextEncoder();

// Per-invocation dispatch table decouples cached WorkerLoader isolates from
// request-scoped executeBatch closures so reused isolates never call stale handlers.
const activeBatchDispatches = new Map<string, ExecuteBatchFn>();

function formatLogArg(value: unknown): string {
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

export async function hashSnippetSha256(source: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', TEXT_ENCODER.encode(source));
  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');
}

function readHeaderValue(
  input: RequestInfo | URL,
  init: RequestInit | undefined,
  headerName: string
): string | null {
  if (init?.headers) {
    const value = new Headers(init.headers).get(headerName);
    if (value) return value;
  }
  if (input instanceof Request) {
    return input.headers.get(headerName);
  }
  return null;
}

function buildWorkerIsolateModules(code: string): Record<string, string> {
  return {
    'user.js': `
export async function run(harness, console, setTimeout, clearTimeout) {
  "use strict";
  ${code}
}
`.trim(),
    'sandbox.js': `
import { run } from './user.js';

const nativeSetTimeout = globalThis.setTimeout.bind(globalThis);
const nativeClearTimeout = globalThis.clearTimeout.bind(globalThis);
const nativeQueueMicrotask = globalThis.queueMicrotask.bind(globalThis);

export default {
  async fetch(request, env) {
    const dispatchToken = request.headers.get('${DISPATCH_TOKEN_HEADER}') ?? '';
    const body = await request.json();
    const logs = [];
    const lexicalConsole = {
      log: (...a) => logs.push(a.map(String).join(' ')),
      info: (...a) => logs.push(a.map(String).join(' ')),
      warn: (...a) => logs.push('[warn] ' + a.map(String).join(' ')),
      error: (...a) => logs.push('[error] ' + a.map(String).join(' ')),
    };

    let queued = [];
    let scheduled = false;
    let batchInvocations = 0;

    const flush = async () => {
      scheduled = false;
      const batch = queued;
      queued = [];
      if (batch.length === 0) return;
      batchInvocations += 1;
      try {
        const res = await env.HOST_DISPATCH.fetch('https://internal/execute-batch', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            '${DISPATCH_TOKEN_HEADER}': dispatchToken,
          },
          body: JSON.stringify({
            readOnly: Boolean(body.readOnly),
            calls: batch.map(item => ({ tool: item.tool, args: item.args })),
          }),
        });
        const payload = await res.json();
        if (!res.ok) {
          const errMessage = (payload && payload.error) || 'Host batch dispatch rejected';
          for (const item of batch) {
            item.reject(new Error(errMessage));
          }
          return;
        }
        const outcomes = Array.isArray(payload.outcomes) ? payload.outcomes : [];
        for (let i = 0; i < batch.length; i += 1) {
          const outcome = outcomes[i];
          if (outcome && outcome.ok) {
            batch[i].resolve(outcome.data);
          } else {
            batch[i].reject(new Error((outcome && outcome.error) || 'Tool call failed'));
          }
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        for (const item of batch) {
          item.reject(new Error(message));
        }
      }
    };

    const harness = {
      call(tool, args = {}) {
        return new Promise((resolve, reject) => {
          queued.push({ tool, args, resolve, reject });
          if (!scheduled) {
            scheduled = true;
            nativeQueueMicrotask(() => {
              void flush();
            });
          }
        });
      },
    };

    try {
      const result = await run(harness, lexicalConsole, nativeSetTimeout, nativeClearTimeout);
      return Response.json({ ok: true, result: result ?? null, logs, batchInvocations });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return Response.json({ ok: false, error: message, logs, batchInvocations }, { status: 400 });
    }
  },
};
`.trim(),
  };
}

const HOST_DISPATCH_BINDING = {
  fetch: async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const dispatchToken = readHeaderValue(input, init, DISPATCH_TOKEN_HEADER);
    const executeBatch = dispatchToken ? activeBatchDispatches.get(dispatchToken) : undefined;
    if (!executeBatch) {
      return Response.json(
        { outcomes: [], error: 'STALE_OR_MISSING_DISPATCH_TOKEN' },
        { status: 403 }
      );
    }

    const rawBody =
      init?.body !== undefined
        ? String(init.body)
        : input instanceof Request
          ? await input.text()
          : '{}';
    const parsed = JSON.parse(rawBody || '{}') as { calls?: BatchToolCallRequest[] };
    const outcomes = await executeBatch(parsed.calls ?? []);
    return Response.json({ outcomes });
  },
};

async function runWithTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`Code Mode sandbox execution timed out after ${timeoutMs}ms.`));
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

export async function runInWorkerLoaderSandbox(
  options: SandboxExecutionOptions
): Promise<SandboxExecutionResult> {
  const loader = options.workerLoader;
  if (!loader) {
    throw new Error('WorkerLoader binding is not configured.');
  }

  const timeoutMs = options.timeoutMs ?? DEFAULT_SANDBOX_TIMEOUT_MS;
  const codeHash = await hashSnippetSha256(options.code);
  const isolateKey = `codemode:${options.workspaceId}:${options.actorId}:${options.readOnly ? 'ro' : 'rw'}:${codeHash}`;
  const dispatchToken = crypto.randomUUID();

  activeBatchDispatches.set(dispatchToken, options.executeBatch);
  try {
    const stub = loader.get(isolateKey, () => ({
      compatibilityDate: '2025-05-01',
      compatibilityFlags: [],
      globalOutbound: null,
      mainModule: 'sandbox.js',
      modules: buildWorkerIsolateModules(options.code),
      env: {
        HOST_DISPATCH: HOST_DISPATCH_BINDING,
      },
    }));

    const entrypoint = stub.getEntrypoint();
    const response = await runWithTimeout(
      entrypoint.fetch('https://sandbox.internal/run', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          [DISPATCH_TOKEN_HEADER]: dispatchToken,
        },
        body: JSON.stringify({ readOnly: options.readOnly }),
      }),
      timeoutMs
    );

    const payload = (await response.json()) as {
      ok?: boolean;
      result?: unknown;
      error?: string;
      logs?: string[];
      batchInvocations?: number;
    };

    if (!payload.ok) {
      throw new Error(payload.error ?? 'Sandbox execution failed');
    }

    return {
      result: payload.result ?? null,
      logs: payload.logs ?? [],
      batchInvocations: payload.batchInvocations ?? 0,
      runtime: 'worker_loader',
    };
  } finally {
    activeBatchDispatches.delete(dispatchToken);
  }
}

export async function runInLocalSandbox(
  options: SandboxExecutionOptions
): Promise<SandboxExecutionResult> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_SANDBOX_TIMEOUT_MS;
  const logs: string[] = [];
  let batchInvocations = 0;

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

    batchInvocations += 1;
    try {
      const outcomes = await options.executeBatch(
        batch.map((item) => ({ tool: item.tool, args: item.args }))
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
    call(tool: string, args: Record<string, unknown> = {}): Promise<unknown> {
      return new Promise((resolve, reject) => {
        queue.push({
          tool,
          args,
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

  if (/\beval\s*\(/.test(options.code)) {
    throw new Error('Direct eval() is forbidden in Code Mode sandbox.');
  }

  const result = await runWithTimeout(
    evaluateCodeModeSnippet({
      code: options.code,
      bindings: {
        harness,
        console: lexicalConsole,
      },
    }),
    timeoutMs
  );

  return {
    result: result ?? null,
    logs,
    batchInvocations,
    runtime: 'local_sandbox',
  };
}

export async function runInCodeModeSandbox(
  options: SandboxExecutionOptions
): Promise<SandboxExecutionResult> {
  if (options.workerLoader) {
    return runInWorkerLoaderSandbox(options);
  }
  return runInLocalSandbox(options);
}
