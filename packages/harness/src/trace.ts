const TRACEPARENT_REGEX = /^00-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})$/i;
const ALL_ZERO_TRACE_ID = '0'.repeat(32);
const ALL_ZERO_SPAN_ID = '0'.repeat(16);

export interface TraceContext {
  readonly version: '00';
  readonly traceId: string;
  readonly spanId: string;
  readonly traceFlags: string;
  readonly traceparent: string;
  readonly parentSpanId?: string;
}

export interface CreateTraceContextOptions {
  readonly sampled?: boolean;
  readonly traceId?: string;
  readonly spanId?: string;
  readonly parentSpanId?: string;
}

function randomNonZeroHex(byteLength: number): string {
  const bytes = new Uint8Array(byteLength);
  for (;;) {
    crypto.getRandomValues(bytes);
    let nonZero = false;
    let hex = '';
    for (let i = 0; i < bytes.length; i += 1) {
      const value = bytes[i] ?? 0;
      if (value !== 0) {
        nonZero = true;
      }
      hex += value.toString(16).padStart(2, '0');
    }
    if (nonZero) {
      return hex;
    }
  }
}

function isValidHexId(value: string, expectedLength: number, allZero: string): boolean {
  if (value.length !== expectedLength) return false;
  if (value === allZero) return false;
  return /^[0-9a-f]+$/.test(value);
}

export function createTraceContext(options: CreateTraceContextOptions = {}): TraceContext {
  const candidateTraceId = options.traceId?.toLowerCase();
  const traceId =
    candidateTraceId && isValidHexId(candidateTraceId, 32, ALL_ZERO_TRACE_ID)
      ? candidateTraceId
      : randomNonZeroHex(16);

  const candidateSpanId = options.spanId?.toLowerCase();
  const spanId =
    candidateSpanId && isValidHexId(candidateSpanId, 16, ALL_ZERO_SPAN_ID)
      ? candidateSpanId
      : randomNonZeroHex(8);

  const traceFlags = options.sampled === false ? '00' : '01';
  const traceparent = `00-${traceId}-${spanId}-${traceFlags}`;

  return {
    version: '00',
    traceId,
    spanId,
    traceFlags,
    traceparent,
    ...(options.parentSpanId ? { parentSpanId: options.parentSpanId.toLowerCase() } : {}),
  };
}

export function parseTraceparent(header: string | null | undefined): TraceContext | null {
  if (!header) return null;
  const trimmed = header.trim();
  const match = TRACEPARENT_REGEX.exec(trimmed);
  if (!match) return null;

  const traceId = match[1]?.toLowerCase();
  const spanId = match[2]?.toLowerCase();
  const traceFlags = match[3]?.toLowerCase();

  if (!traceId || !spanId || !traceFlags) return null;
  if (traceId === ALL_ZERO_TRACE_ID || spanId === ALL_ZERO_SPAN_ID) return null;

  return {
    version: '00',
    traceId,
    spanId,
    traceFlags,
    traceparent: `00-${traceId}-${spanId}-${traceFlags}`,
  };
}

export function extractOrCreateTraceContext(
  headers: Headers | Record<string, string | undefined> | null | undefined
): TraceContext {
  if (!headers) {
    return createTraceContext();
  }

  let raw: string | null | undefined;
  if (headers instanceof Headers) {
    raw = headers.get('traceparent');
  } else {
    for (const [key, value] of Object.entries(headers)) {
      if (key.toLowerCase() === 'traceparent' && typeof value === 'string') {
        raw = value;
        break;
      }
    }
  }

  return parseTraceparent(raw) ?? createTraceContext();
}

export function deriveChildSpan(parent: TraceContext): TraceContext {
  const spanId = randomNonZeroHex(8);
  return {
    version: '00',
    traceId: parent.traceId,
    spanId,
    traceFlags: parent.traceFlags,
    traceparent: `00-${parent.traceId}-${spanId}-${parent.traceFlags}`,
    parentSpanId: parent.spanId,
  };
}

export function injectTraceHeaders(
  trace: TraceContext,
  existing?: HeadersInit
): Record<string, string> {
  const out: Record<string, string> = {};
  if (existing) {
    const normalized = new Headers(existing);
    normalized.forEach((value, key) => {
      out[key] = value;
    });
  }
  out['traceparent'] = trace.traceparent;
  out['x-trace-id'] = trace.traceId;
  return out;
}
