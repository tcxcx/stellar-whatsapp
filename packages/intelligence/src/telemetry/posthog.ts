import { AsyncLocalStorage } from 'node:async_hooks';

const TEXT_ENCODER = new TextEncoder();

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function rotr(x: number, n: number): number {
  return (x >>> n) | (x << (32 - n));
}

export function sha256HexSync(input: string): string {
  const bytes = TEXT_ENCODER.encode(input);
  const bitLen = bytes.length * 8;
  const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64;
  const buffer = new Uint8Array(paddedLen);
  buffer.set(bytes);
  buffer[bytes.length] = 0x80;

  const view = new DataView(buffer.buffer);
  const highBits = Math.floor(bitLen / 0x100000000);
  const lowBits = bitLen >>> 0;
  view.setUint32(paddedLen - 8, highBits, false);
  view.setUint32(paddedLen - 4, lowBits, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  const w = new Uint32Array(64);

  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i += 1) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i += 1) {
      const w15 = w[i - 15] ?? 0;
      const w2 = w[i - 2] ?? 0;
      const s0 = rotr(w15, 7) ^ rotr(w15, 18) ^ (w15 >>> 3);
      const s1 = rotr(w2, 17) ^ rotr(w2, 19) ^ (w2 >>> 10);
      w[i] = ((w[i - 16] ?? 0) + s0 + (w[i - 7] ?? 0) + s1) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let i = 0; i < 64; i += 1) {
      const s1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + s1 + ch + (SHA256_K[i] ?? 0) + (w[i] ?? 0)) >>> 0;
      const s0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (s0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map((word) => word.toString(16).padStart(8, '0'))
    .join('');
}

const PII_REPLACEMENTS: ReadonlyArray<{ readonly regex: RegExp; readonly replacement: string }> = [
  {
    regex: /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g,
    replacement: '[REDACTED_JWT]',
  },
  {
    regex: /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi,
    replacement: 'Bearer [REDACTED_TOKEN]',
  },
  {
    regex: /\b(?:sk|pk|phc|phx|ghp|gho|xoxb|xoxp|AIza)[A-Za-z0-9_-]{10,}\b/g,
    replacement: '[REDACTED_API_KEY]',
  },
  {
    regex: /\bS[A-Z2-7]{55}\b/g,
    replacement: '[REDACTED_STELLAR_SECRET]',
  },
  {
    regex: /\b0x[a-fA-F0-9]{40}\b/g,
    replacement: '[REDACTED_EVM_ADDRESS]',
  },
  {
    regex: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g,
    replacement: '[REDACTED_EMAIL]',
  },
  {
    regex:
      /(?<!\w)(?:\+\d{1,3}[\s.-]?)?(?:\(\d{2,4}\)[\s.-]?|\d{2,4}[\s.-])\d{3,4}[\s.-]\d{4}\b|\+\d{10,15}\b/g,
    replacement: '[REDACTED_PHONE]',
  },
];

export function scrubPii(input: string): string {
  let result = input;
  for (const rule of PII_REPLACEMENTS) {
    result = result.replace(rule.regex, rule.replacement);
  }
  return result;
}

export function scrubPiiDeep(value: unknown, maxDepth = 8): unknown {
  if (maxDepth <= 0) return '[TRUNCATED]';
  if (typeof value === 'string') return scrubPii(value);
  if (Array.isArray(value)) {
    return value.map((item) => scrubPiiDeep(item, maxDepth - 1));
  }
  if (typeof value === 'object' && value !== null) {
    const out: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value)) {
      if (/(?:secret|token|password|apikey|api_key|authorization|private_key)/i.test(key)) {
        out[key] = '[REDACTED]';
      } else {
        out[key] = scrubPiiDeep(entry, maxDepth - 1);
      }
    }
    return out;
  }
  return value;
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ALREADY_PSEUDONYMIZED_REGEX = /^[a-z]+:sess_[0-9a-f]{24}$/;
const CHANNEL_PREFIX_REGEX = /^(whatsapp):(.+)$/i;
const EMAIL_REGEX = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/;
const PHONE_LIKE_REGEX = /^(?:\+?\d[\d\s().-]{7,18}\d)$/;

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

  if (PHONE_LIKE_REGEX.test(trimmed)) {
    return `phone:sess_${sha256HexSync(trimmed).slice(0, 24)}`;
  }

  if (/^[a-zA-Z0-9_-]{8,64}$/.test(trimmed)) {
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

  const body = JSON.stringify({
    api_key: config.token,
    event: eventName,
    distinct_id: scrubPii(distinctId),
    properties: scrubPiiDeep(properties),
    timestamp: new Date().toISOString(),
  });

  const fetchFn = config.fetchImpl;
  const task = fetchFn(`${config.host}/capture/`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body,
  })
    .then((res) => res.ok)
    .catch(() => false);

  if (config.waitUntil) {
    config.waitUntil(task);
  }

  return task;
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
        ? { $ai_input_preview: scrubPii(input.inputPreview.slice(0, 500)) }
        : {}),
      ...(input.outputPreview
        ? { $ai_output_preview: scrubPii(input.outputPreview.slice(0, 500)) }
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
