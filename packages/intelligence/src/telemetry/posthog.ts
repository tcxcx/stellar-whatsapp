import { scrubPii, scrubPiiDeep } from '@stellar-whatsapp/db/privacy';
export { scrubPii, scrubPiiDeep };
import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';

export function sha256HexSync(input: string): string {
  return createHash('sha256').update(input, 'utf8').digest('hex');
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ALREADY_PSEUDONYMIZED_REGEX = /^[a-z]+:sess_[0-9a-f]{24}$/;
const CHANNEL_PREFIX_REGEX = /^(whatsapp):(.+)$/i;
const EMAIL_REGEX = /(?<![A-Za-z0-9._%+-])[A-Za-z0-9._%+-]+@(?:[A-Za-z0-9-]+\.)+[A-Za-z]{2,}\b/;
const BARE_DIGITS_PHONE_REGEX = /^\d{7,15}$/;
const PHONE_LIKE_REGEX = /^(?:\+?\d[\d\s().-]{5,18}\d)$/;
const ALL_DIGITS_REGEX = /^\d+$/;

export function sanitizePostHogSessionId(sessionId: string | null | undefined): string | undefined {
  if (!sessionId) return undefined;
  const trimmed = sessionId.trim();
  if (!trimmed) return undefined;

  if (UUID_REGEX.test(trimmed) || ALREADY_PSEUDONYMIZED_REGEX.test(trimmed)) {
    return trimmed;
  }

  const channelMatch = CHANNEL_PREFIX_REGEX.exec(trimmed);
  if (channelMatch && channelMatch[1]) {
    const channel = channelMatch[1].toLowerCase();
    const hash = sha256HexSync(trimmed).slice(0, 24);
    return `${channel}:sess_${hash}`;
  }

  if (EMAIL_REGEX.test(trimmed)) {
    return `email:sess_${sha256HexSync(trimmed.toLowerCase()).slice(0, 24)}`;
  }

  if (BARE_DIGITS_PHONE_REGEX.test(trimmed) || PHONE_LIKE_REGEX.test(trimmed)) {
    return `phone:sess_${sha256HexSync(trimmed).slice(0, 24)}`;
  }

  if (
    /^[a-zA-Z0-9_-]{8,64}$/.test(trimmed) &&
    !ALL_DIGITS_REGEX.test(trimmed) &&
    scrubPii(trimmed) === trimmed
  ) {
    return trimmed;
  }

  return `session:sess_${sha256HexSync(trimmed).slice(0, 24)}`;
}

export interface PostHogTelemetryContext {
  readonly distinctId: string;
  readonly sessionId?: string;
  readonly traceId?: string;
  readonly workspaceId?: string;
  readonly channel?: string;
  readonly environment?: string;
  readonly projectToken?: string;
  readonly host?: string;
  readonly waitUntil?: (promise: Promise<unknown>) => void;
  readonly fetchImpl?: typeof fetch;
}

const posthogStorage = new AsyncLocalStorage<PostHogTelemetryContext>();

export function runWithPostHogContext<T>(ctx: PostHogTelemetryContext, fn: () => T): T {
  return posthogStorage.run(ctx, fn);
}

export function getCurrentPostHogContext(): PostHogTelemetryContext | undefined {
  return posthogStorage.getStore();
}

export interface CaptureAiGenerationInput {
  readonly distinctId?: string;
  readonly sessionId?: string;
  readonly traceId?: string;
  readonly spanId?: string;
  readonly model: string;
  readonly provider: string;
  readonly inputTokens?: number;
  readonly outputTokens?: number;
  readonly latencyMs: number;
  readonly inputPreview?: string;
  readonly outputPreview?: string;
  readonly isError?: boolean;
  readonly errorMessage?: string;
  readonly channel?: string;
  readonly workspaceId?: string;
  readonly environment?: string;
  readonly projectToken?: string;
  readonly host?: string;
  readonly waitUntil?: (promise: Promise<unknown>) => void;
  readonly fetchImpl?: typeof fetch;
}

export interface CaptureDirectToolCallInput {
  readonly distinctId?: string;
  readonly sessionId?: string;
  readonly traceId?: string;
  readonly spanId?: string;
  readonly toolName: string;
  readonly durationMs: number;
  readonly ok: boolean;
  readonly readOnly?: boolean;
  readonly errorCode?: string;
  readonly args?: Record<string, unknown>;
  readonly channel?: string;
  readonly workspaceId?: string;
  readonly environment?: string;
  readonly projectToken?: string;
  readonly host?: string;
  readonly waitUntil?: (promise: Promise<unknown>) => void;
  readonly fetchImpl?: typeof fetch;
}

/** WhatsApp messages carry what a photo or document says after the customer's own words. */
const withoutAttachment = (message: string) =>
  message.replace(/\[Attached document OCR: [\s\S]*/, '[attachment]');

function resolvePostHogConfig(override?: {
  readonly projectToken?: string;
  readonly host?: string;
  readonly waitUntil?: (promise: Promise<unknown>) => void;
  readonly fetchImpl?: typeof fetch;
}): {
  readonly token: string | null;
  readonly host: string;
  readonly waitUntil?: (promise: Promise<unknown>) => void;
  readonly fetchImpl: typeof fetch;
} {
  const ctx = getCurrentPostHogContext();
  const envToken =
    typeof process !== 'undefined' && process.env
      ? process.env['POSTHOG_PROJECT_TOKEN']
      : undefined;
  const envHost =
    typeof process !== 'undefined' && process.env ? process.env['POSTHOG_HOST'] : undefined;

  const token = (override?.projectToken ?? ctx?.projectToken ?? envToken ?? '').trim();
  const host = (override?.host ?? ctx?.host ?? envHost ?? 'https://us.i.posthog.com')
    .trim()
    .replace(/\/+$/, '');

  return {
    token: token || null,
    host,
    waitUntil: override?.waitUntil ?? ctx?.waitUntil,
    fetchImpl:
      override?.fetchImpl ??
      ctx?.fetchImpl ??
      (((input, init) => globalThis.fetch(input, init)) as typeof fetch),
  };
}

function dispatchPostHogEvent(
  eventName: string,
  distinctId: string,
  properties: Record<string, unknown>,
  config: ReturnType<typeof resolvePostHogConfig>
): Promise<boolean> {
  if (!config.token) {
    return Promise.resolve(false);
  }

  try {
    const body = JSON.stringify({
      api_key: config.token,
      event: eventName,
      distinct_id: sanitizePostHogSessionId(distinctId) ?? 'anonymous',
      properties: scrubPiiDeep(properties),
      timestamp: new Date().toISOString(),
    });

    const fetchFn = config.fetchImpl;
    const task = Promise.resolve(
      fetchFn(`${config.host}/capture/`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body,
      })
    )
      .then((res) => res.ok)
      .catch(() => false);

    if (config.waitUntil) {
      config.waitUntil(task);
    }

    return task;
  } catch {
    return Promise.resolve(false);
  }
}

export function capturePostHogAiGeneration(input: CaptureAiGenerationInput): Promise<boolean> {
  const ctx = getCurrentPostHogContext();
  const config = resolvePostHogConfig(input);
  if (!config.token) {
    return Promise.resolve(false);
  }

  const distinctId = input.distinctId ?? ctx?.distinctId ?? 'anonymous';
  const sanitizedSession = sanitizePostHogSessionId(input.sessionId ?? ctx?.sessionId);
  const envName =
    input.environment ??
    ctx?.environment ??
    (typeof process !== 'undefined' && process.env ? process.env['ENVIRONMENT'] : undefined) ??
    'development';

  return dispatchPostHogEvent(
    '$ai_generation',
    distinctId,
    {
      $ai_model: input.model,
      $ai_provider: input.provider,
      $ai_trace_id: input.traceId ?? ctx?.traceId,
      $ai_span_id: input.spanId,
      $ai_session_id: sanitizedSession,
      $ai_input_tokens: input.inputTokens ?? 0,
      $ai_output_tokens: input.outputTokens ?? 0,
      $ai_latency: Number((input.latencyMs / 1000).toFixed(4)),
      $ai_is_error: Boolean(input.isError),
      ...(input.errorMessage ? { $ai_error: scrubPii(input.errorMessage) } : {}),
      ...(input.inputPreview
        ? { $ai_input_preview: scrubPii(withoutAttachment(input.inputPreview)).slice(0, 500) }
        : {}),
      ...(input.outputPreview
        ? { $ai_output_preview: scrubPii(input.outputPreview).slice(0, 500) }
        : {}),
      channel: input.channel ?? ctx?.channel ?? 'api',
      workspace_id: input.workspaceId ?? ctx?.workspaceId,
      environment: envName,
    },
    config
  );
}

export function capturePostHogDirectToolCall(input: CaptureDirectToolCallInput): Promise<boolean> {
  const ctx = getCurrentPostHogContext();
  const config = resolvePostHogConfig(input);
  if (!config.token) {
    return Promise.resolve(false);
  }

  const distinctId = input.distinctId ?? ctx?.distinctId ?? 'anonymous';
  const sanitizedSession = sanitizePostHogSessionId(input.sessionId ?? ctx?.sessionId);
  const envName =
    input.environment ??
    ctx?.environment ??
    (typeof process !== 'undefined' && process.env ? process.env['ENVIRONMENT'] : undefined) ??
    'development';

  return dispatchPostHogEvent(
    '$mcp_tool_call',
    distinctId,
    {
      tool_name: input.toolName,
      duration_ms: input.durationMs,
      ok: input.ok,
      read_only: Boolean(input.readOnly),
      ...(input.errorCode ? { error_code: input.errorCode } : {}),
      trace_id: input.traceId ?? ctx?.traceId,
      span_id: input.spanId,
      session_id: sanitizedSession,
      arg_keys: input.args ? Object.keys(input.args).sort() : [],
      ...(input.args ? { args_scrubbed: scrubPiiDeep(input.args) } : {}),
      channel: input.channel ?? ctx?.channel ?? 'mcp',
      workspace_id: input.workspaceId ?? ctx?.workspaceId,
      environment: envName,
    },
    config
  );
}
