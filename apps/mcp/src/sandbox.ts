export interface BatchToolCallRequest {
  readonly tool: string;
  readonly args: Record<string, unknown>;
}

export type BatchToolCallOutcome =
  | { readonly ok: true; readonly data: unknown }
  | { readonly ok: false; readonly error: string };

export interface SandboxExecutionOptions {
  readonly code: string;
  readonly readOnly: boolean;
  readonly actorId: string;
  readonly workspaceId: string;
  readonly timeoutMs?: number;
  readonly executeBatch: (
    calls: readonly BatchToolCallRequest[]
  ) => Promise<readonly BatchToolCallOutcome[]>;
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

function formatLogArg(value: unknown): string {
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function buildWorkerIsolateModule(): string {
  return `
const nativeSetTimeout = globalThis.setTimeout.bind(globalThis);
const nativeClearTimeout = globalThis.clearTimeout.bind(globalThis);
const nativeQueueMicrotask = globalThis.queueMicrotask.bind(globalThis);
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;

export default {
  async fetch(request, env) {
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
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            readOnly: Boolean(body.readOnly),
            calls: batch.map(item => ({ tool: item.tool, args: item.args })),
          }),
        });
        const payload = await res.json();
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
          queued.push({ tool, args: args ?? {}, resolve, reject });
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
      const fn = new AsyncFunction('harness', 'console', 'setTimeout', 'clearTimeout', body.code);
      const result = await fn(harness, lexicalConsole, nativeSetTimeout, nativeClearTimeout);
      return Response.json({ ok: true, result: result ?? null, logs, batchInvocations });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return Response.json({ ok: false, error: message, logs, batchInvocations }, { status: 400 });
    }
  },
};
`.trim();
}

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
  const isolateKey = `codemode:${options.workspaceId}:${options.actorId}:${options.readOnly ? 'ro' : 'rw'}`;

  const stub = loader.get(isolateKey, () => ({
    compatibilityDate: '2025-05-01',
    compatibilityFlags: [],
    globalOutbound: null,
    mainModule: 'sandbox.js',
    modules: {
      'sandbox.js': buildWorkerIsolateModule(),
    },
    env: {
      HOST_DISPATCH: {
        fetch: async (_input: RequestInfo | URL, init?: RequestInit) => {
          const parsed = JSON.parse(String(init?.body ?? '{}')) as {
            calls?: BatchToolCallRequest[];
          };
          const outcomes = await options.executeBatch(parsed.calls ?? []);
          return Response.json({ outcomes });
        },
      },
    },
  }));

  const entrypoint = stub.getEntrypoint();
  const response = await runWithTimeout(
    entrypoint.fetch('https://sandbox.internal/run', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ code: options.code, readOnly: options.readOnly }),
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
}

const AsyncFunctionCtor = Object.getPrototypeOf(async function () {}).constructor as new (
  ...args: string[]
) => (...values: unknown[]) => Promise<unknown>;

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
          args: typeof args === 'object' && args !== null ? args : {},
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

  const wrappedCode = `"use strict";\n${options.code}`;
  const runner = new AsyncFunctionCtor(
    'harness',
    'console',
    'globalThis',
    'process',
    'fetch',
    'Bun',
    'Deno',
    'require',
    'Function',
    wrappedCode
  );

  const result = await runWithTimeout(
    runner(
      harness,
      lexicalConsole,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined
    ),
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
