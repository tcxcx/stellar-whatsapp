const TEXT_ENCODER = new TextEncoder();

export const DEFAULT_HMAC_REPLAY_WINDOW_SECONDS = 300;
export const MAX_HMAC_FUTURE_SKEW_SECONDS = 30;
export const HARNESS_SIGNATURE_HEADER = 'x-harness-signature';

const HMAC_KEY_CACHE_MAX_ENTRIES = 64;
const hmacKeyCache = new Map<string, Promise<CryptoKey>>();

export interface SignedHmacPayload {
  readonly header: string;
  readonly timestamp: number;
  readonly signature: string;
}

export interface CanonicalHmacEnvelopeInput {
  readonly method: string;
  readonly path: string;
  readonly body: string;
  readonly workspaceId?: string;
  readonly actorId?: string;
  readonly scope?: string;
}

export interface HmacVerifyOptions {
  readonly nowSeconds?: number;
  readonly toleranceSeconds?: number;
  readonly maxFutureSkewSeconds?: number;
  readonly envelope?: Omit<CanonicalHmacEnvelopeInput, 'body'>;
}

export type HmacVerifyFailureReason =
  | 'empty_secret'
  | 'missing_header'
  | 'malformed_header'
  | 'timestamp_out_of_window'
  | 'signature_mismatch';

export type HmacVerifyResult =
  | { readonly ok: true; readonly timestamp: number }
  | { readonly ok: false; readonly reason: HmacVerifyFailureReason };

export function buildCanonicalHmacEnvelope(input: CanonicalHmacEnvelopeInput): string {
  const method = input.method.trim().toUpperCase();
  const path = input.path.trim();
  const workspaceId = (input.workspaceId ?? '').trim();
  const actorId = (input.actorId ?? '').trim();
  const scope = (input.scope ?? '').trim();
  return [
    'v1',
    `${method.length}:${method}`,
    `${path.length}:${path}`,
    `${workspaceId.length}:${workspaceId}`,
    `${actorId.length}:${actorId}`,
    `${scope.length}:${scope}`,
    `${input.body.length}:${input.body}`,
  ].join('\n');
}

function bytesToHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 1) {
    out += (bytes[i] ?? 0).toString(16).padStart(2, '0');
  }
  return out;
}

function getCachedHmacKey(secret: string): Promise<CryptoKey> {
  const cached = hmacKeyCache.get(secret);
  if (cached) {
    hmacKeyCache.delete(secret);
    hmacKeyCache.set(secret, cached);
    return cached;
  }

  const keyPromise = crypto.subtle
    .importKey('raw', TEXT_ENCODER.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, [
      'sign',
    ])
    .catch((err) => {
      hmacKeyCache.delete(secret);
      throw err;
    });

  if (hmacKeyCache.size >= HMAC_KEY_CACHE_MAX_ENTRIES) {
    const oldest = hmacKeyCache.keys().next().value;
    if (oldest !== undefined) {
      hmacKeyCache.delete(oldest);
    }
  }
  hmacKeyCache.set(secret, keyPromise);
  return keyPromise;
}

async function computeHmacSha256Hex(secret: string, message: string): Promise<string> {
  const key = await getCachedHmacKey(secret);
  const digest = await crypto.subtle.sign('HMAC', key, TEXT_ENCODER.encode(message));
  return bytesToHex(new Uint8Array(digest));
}

export function constantTimeEqualHex(a: string, b: string): boolean {
  const left = TEXT_ENCODER.encode(a.toLowerCase());
  const right = TEXT_ENCODER.encode(b.toLowerCase());
  const maxLen = Math.max(left.length, right.length);
  let diff = left.length ^ right.length;
  for (let i = 0; i < maxLen; i += 1) {
    diff |= (left[i] ?? 0) ^ (right[i] ?? 0);
  }
  return diff === 0;
}

export async function signHmacPayload(
  payload: string,
  secret: string,
  timestampSeconds?: number,
  options?: { readonly envelope?: Omit<CanonicalHmacEnvelopeInput, 'body'> }
): Promise<SignedHmacPayload> {
  if (!secret) {
    throw new Error('HMAC secret must not be empty');
  }
  const timestamp =
    typeof timestampSeconds === 'number' && Number.isFinite(timestampSeconds)
      ? Math.floor(timestampSeconds)
      : Math.floor(Date.now() / 1000);
  const bodyToSign = options?.envelope
    ? buildCanonicalHmacEnvelope({ ...options.envelope, body: payload })
    : payload;
  const signature = await computeHmacSha256Hex(secret, `${timestamp}.${bodyToSign}`);
  return {
    header: `t=${timestamp},v1=${signature}`,
    timestamp,
    signature,
  };
}

function parseSignatureHeader(header: string): { timestamp: number; signature: string } | null {
  let timestamp: number | null = null;
  let signature: string | null = null;

  const parts = header.split(',');
  for (let i = 0; i < parts.length; i += 1) {
    const trimmed = parts[i]!.trim();
    if (!trimmed) return null;
    const eqIndex = trimmed.indexOf('=');
    if (eqIndex <= 0) return null;
    const key = trimmed.slice(0, eqIndex).trim();
    const value = trimmed.slice(eqIndex + 1).trim();
    if (!value) return null;

    if (key === 't') {
      if (timestamp !== null) return null;
      if (!/^\d+$/.test(value)) return null;
      const parsed = Number.parseInt(value, 10);
      if (!Number.isSafeInteger(parsed)) return null;
      timestamp = parsed;
    } else if (key === 'v1') {
      if (signature !== null) return null;
      if (!/^[0-9a-f]{64}$/i.test(value)) return null;
      signature = value.toLowerCase();
    } else {
      return null;
    }
  }

  if (timestamp === null || signature === null) {
    return null;
  }

  return { timestamp, signature };
}

export async function verifyHmacPayload(
  payload: string,
  header: string | null | undefined,
  secret: string,
  options: HmacVerifyOptions = {}
): Promise<HmacVerifyResult> {
  if (!secret) {
    return { ok: false, reason: 'empty_secret' };
  }
  if (!header || !header.trim()) {
    return { ok: false, reason: 'missing_header' };
  }

  const parsed = parseSignatureHeader(header);
  if (!parsed) {
    return { ok: false, reason: 'malformed_header' };
  }

  const nowSeconds =
    typeof options.nowSeconds === 'number' && Number.isFinite(options.nowSeconds)
      ? Math.floor(options.nowSeconds)
      : Math.floor(Date.now() / 1000);
  const toleranceSeconds = options.toleranceSeconds ?? DEFAULT_HMAC_REPLAY_WINDOW_SECONDS;
  const maxFutureSkewSeconds = Math.min(
    options.maxFutureSkewSeconds ?? MAX_HMAC_FUTURE_SKEW_SECONDS,
    toleranceSeconds
  );

  if (
    nowSeconds - parsed.timestamp > toleranceSeconds ||
    parsed.timestamp - nowSeconds > maxFutureSkewSeconds
  ) {
    return { ok: false, reason: 'timestamp_out_of_window' };
  }

  const bodyToVerify = options.envelope
    ? buildCanonicalHmacEnvelope({ ...options.envelope, body: payload })
    : payload;
  const expected = await computeHmacSha256Hex(secret, `${parsed.timestamp}.${bodyToVerify}`);
  if (!constantTimeEqualHex(expected, parsed.signature)) {
    return { ok: false, reason: 'signature_mismatch' };
  }

  return { ok: true, timestamp: parsed.timestamp };
}

export function serviceRequestPayload(request: Request, body: string) {
  const url = new URL(request.url);
  return buildCanonicalHmacEnvelope({
    method: request.method,
    path: url.pathname + url.search,
    workspaceId: request.headers.get('x-workspace-id') ?? '',
    actorId: request.headers.get('x-actor-id') ?? '',
    scope: request.headers.get('x-harness-scope') ?? '',
    body,
  });
}

export async function signServiceRequest(request: Request, secret: string, now?: Date) {
  const body = await request.clone().text();
  const payload = serviceRequestPayload(request, body);
  const signed = await signHmacPayload(
    payload,
    secret,
    now ? Math.floor(now.getTime() / 1000) : undefined
  );
  const headers = new Headers(request.headers);
  headers.set(HARNESS_SIGNATURE_HEADER, signed.header);
  return new Request(request, { headers, redirect: 'manual' });
}
