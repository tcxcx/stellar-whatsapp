import { z } from 'zod';
import { createTraceContext, deriveChildSpan, type TraceContext } from './trace';

export const HarnessScopeSchema = z.enum(['personal', 'workspace']);
export type HarnessScope = z.infer<typeof HarnessScopeSchema>;

export const HarnessChannelSchema = z.enum(['web', 'whatsapp', 'mcp', 'cli', 'api']);
export type HarnessChannel = z.infer<typeof HarnessChannelSchema>;

export const ExecutionReceiptStatusSchema = z.enum([
  'completed',
  'hitl_required',
  'delivery_uncertain',
  'failed',
]);
export type ExecutionReceiptStatus = z.infer<typeof ExecutionReceiptStatusSchema>;

export const ToolExecutionRecordSchema = z.object({
  toolName: z.string().min(1),
  durationMs: z.number().nonnegative(),
  ok: z.boolean(),
  blocked: z.boolean().optional(),
  errorCode: z.string().optional(),
});
export type ToolExecutionRecord = z.infer<typeof ToolExecutionRecordSchema>;

export const ExecutionReceiptSchema = z.object({
  receiptId: z.string().min(1),
  traceId: z.string().min(1),
  spanId: z.string().min(1),
  scope: HarnessScopeSchema,
  channel: HarnessChannelSchema,
  workspaceId: z.string().min(1),
  actorId: z.string().min(1),
  status: ExecutionReceiptStatusSchema,
  startedAt: z.string().min(1),
  finishedAt: z.string().min(1),
  durationMs: z.number().nonnegative(),
  toolCalls: z.array(ToolExecutionRecordSchema),
  stagedApprovalIds: z.array(z.string()),
  error: z.string().optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
});
export type ExecutionReceipt = z.infer<typeof ExecutionReceiptSchema>;

export class ToolBlockedError extends Error {
  readonly code: string;
  readonly toolName: string;

  constructor(toolName: string, reason: string, code = 'TOOL_BLOCKED') {
    super(`Tool "${toolName}" blocked: ${reason}`);
    this.name = 'ToolBlockedError';
    this.code = code;
    this.toolName = toolName;
  }
}

export type BeforeToolCallDecision =
  | { readonly allow: true }
  | { readonly allow: false; readonly reason: string; readonly code?: string };

export interface TurnLifecycleHooks {
  readonly beforeToolCall?: (ctx: {
    readonly toolName: string;
    readonly args: Record<string, unknown>;
    readonly trace: TraceContext;
  }) => BeforeToolCallDecision | Promise<BeforeToolCallDecision>;
  readonly afterToolCall?: (ctx: {
    readonly toolName: string;
    readonly args: Record<string, unknown>;
    readonly result: unknown;
    readonly durationMs: number;
    readonly ok: boolean;
    readonly blocked: boolean;
    readonly error?: string;
    readonly trace: TraceContext;
  }) => void | Promise<void>;
  readonly afterTurn?: (receipt: ExecutionReceipt) => void | Promise<void>;
}

export interface TurnLifecycleOptions {
  readonly scope: HarnessScope;
  readonly channel: HarnessChannel;
  readonly workspaceId: string;
  readonly actorId: string;
  readonly trace?: TraceContext;
  readonly hooks?: TurnLifecycleHooks;
  readonly metadata?: Record<string, unknown>;
}

export interface TurnExecutionContext {
  readonly receiptId: string;
  readonly trace: TraceContext;
  readonly scope: HarnessScope;
  readonly channel: HarnessChannel;
  readonly workspaceId: string;
  readonly actorId: string;
  invokeTool<TResult>(
    toolName: string,
    args: Record<string, unknown>,
    fn: (span: TraceContext) => Promise<TResult> | TResult
  ): Promise<TResult>;
  markHitlRequired(approvalId: string): void;
  markDeliveryUncertain(reason?: string): void;
}

export interface TurnLifecycleResult<T> {
  readonly ok: true;
  readonly value: T;
  readonly receipt: ExecutionReceipt;
}

export interface TurnLifecycleFailure {
  readonly ok: false;
  readonly error: Error;
  readonly receipt: ExecutionReceipt;
}

export async function runWithTurnLifecycle<T>(
  options: TurnLifecycleOptions,
  execute: (ctx: TurnExecutionContext) => Promise<T>
): Promise<TurnLifecycleResult<T> | TurnLifecycleFailure> {
  const receiptId = `rcpt_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
  const trace = options.trace ?? createTraceContext();
  const startedMs = Date.now();
  const startedAt = new Date(startedMs).toISOString();

  const toolCalls: ToolExecutionRecord[] = [];
  const stagedApprovalIds: string[] = [];
  let deliveryUncertainReason: string | undefined;

  const turnCtx: TurnExecutionContext = {
    receiptId,
    trace,
    scope: options.scope,
    channel: options.channel,
    workspaceId: options.workspaceId,
    actorId: options.actorId,

    async invokeTool<TResult>(
      toolName: string,
      args: Record<string, unknown>,
      fn: (span: TraceContext) => Promise<TResult> | TResult
    ): Promise<TResult> {
      const span = deriveChildSpan(trace);
      const callStart = Date.now();

      if (options.hooks?.beforeToolCall) {
        let decision: BeforeToolCallDecision;
        try {
          decision = await options.hooks.beforeToolCall({ toolName, args, trace: span });
        } catch (hookErr) {
          const reason =
            hookErr instanceof Error ? hookErr.message : 'beforeToolCall hook rejected call';
          const durationMs = Math.max(0, Date.now() - callStart);
          toolCalls.push({
            toolName,
            durationMs,
            ok: false,
            blocked: true,
            errorCode: 'BEFORE_HOOK_FAILED',
          });
          throw new ToolBlockedError(toolName, reason, 'BEFORE_HOOK_FAILED');
        }

        if (!decision.allow) {
          const durationMs = Math.max(0, Date.now() - callStart);
          const errorCode = decision.code ?? 'TOOL_BLOCKED';
          toolCalls.push({
            toolName,
            durationMs,
            ok: false,
            blocked: true,
            errorCode,
          });
          if (options.hooks.afterToolCall) {
            await options.hooks.afterToolCall({
              toolName,
              args,
              result: undefined,
              durationMs,
              ok: false,
              blocked: true,
              error: decision.reason,
              trace: span,
            });
          }
          throw new ToolBlockedError(toolName, decision.reason, errorCode);
        }
      }

      try {
        const result = await fn(span);
        const durationMs = Math.max(0, Date.now() - callStart);
        toolCalls.push({ toolName, durationMs, ok: true });
        if (options.hooks?.afterToolCall) {
          await options.hooks.afterToolCall({
            toolName,
            args,
            result,
            durationMs,
            ok: true,
            blocked: false,
            trace: span,
          });
        }
        return result;
      } catch (err) {
        const durationMs = Math.max(0, Date.now() - callStart);
        const message = err instanceof Error ? err.message : String(err);
        const errorCode = err instanceof ToolBlockedError ? err.code : 'TOOL_EXECUTION_ERROR';
        toolCalls.push({
          toolName,
          durationMs,
          ok: false,
          blocked: err instanceof ToolBlockedError,
          errorCode,
        });
        if (options.hooks?.afterToolCall) {
          await options.hooks.afterToolCall({
            toolName,
            args,
            result: undefined,
            durationMs,
            ok: false,
            blocked: err instanceof ToolBlockedError,
            error: message,
            trace: span,
          });
        }
        throw err;
      }
    },

    markHitlRequired(approvalId: string): void {
      if (approvalId && !stagedApprovalIds.includes(approvalId)) {
        stagedApprovalIds.push(approvalId);
      }
    },

    markDeliveryUncertain(reason?: string): void {
      deliveryUncertainReason = reason ?? 'delivery_status_unknown';
    },
  };

  let executionError: Error | null = null;
  let value: T | undefined;

  try {
    value = await execute(turnCtx);
  } catch (err) {
    executionError = err instanceof Error ? err : new Error(String(err));
  }

  const finishedMs = Date.now();
  const status: ExecutionReceiptStatus = executionError
    ? 'failed'
    : deliveryUncertainReason
      ? 'delivery_uncertain'
      : stagedApprovalIds.length > 0
        ? 'hitl_required'
        : 'completed';

  const receipt = ExecutionReceiptSchema.parse({
    receiptId,
    traceId: trace.traceId,
    spanId: trace.spanId,
    scope: options.scope,
    channel: options.channel,
    workspaceId: options.workspaceId,
    actorId: options.actorId,
    status,
    startedAt,
    finishedAt: new Date(finishedMs).toISOString(),
    durationMs: Math.max(0, finishedMs - startedMs),
    toolCalls,
    stagedApprovalIds,
    ...(executionError ? { error: executionError.message } : {}),
    ...(options.metadata || deliveryUncertainReason
      ? {
          metadata: {
            ...options.metadata,
            ...(deliveryUncertainReason ? { deliveryUncertainReason } : {}),
          },
        }
      : {}),
  });

  if (options.hooks?.afterTurn) {
    try {
      await options.hooks.afterTurn(receipt);
    } catch (hookErr) {
      const err = hookErr instanceof Error ? hookErr : new Error(String(hookErr));
      const failedReceipt = ExecutionReceiptSchema.parse({
        ...receipt,
        status: 'failed',
        error: `afterTurn hook failed: ${err.message}`,
      });
      return { ok: false, error: err, receipt: failedReceipt };
    }
  }

  if (executionError) {
    return { ok: false, error: executionError, receipt };
  }

  return { ok: true, value: value as T, receipt };
}
