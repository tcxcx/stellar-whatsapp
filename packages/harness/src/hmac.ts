const TEXT_ENCODER = new TextEncoder();

export const DEFAULT_HMAC_REPLAY_WINDOW_SECONDS = 300;
export const HARNESS_SIGNATURE_HEADER = 'x-harness-signature';

export interface SignedHmacPayload {
  readonly header: string;
  readonly timestamp: number;
  readonly signature: string;
}

export interface HmacVerifyOptions {
  readonly nowSeconds?: number;
  readonly toleranceSeconds?: number;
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

function bytesToHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 1) {
    out += (bytes[i] ?? 0).toString(16).padStart(2, '0');
  }
  return out;
}

async function computeHmacSha256Hex(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    TEXT_ENCODER.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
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
  timestampSeconds?: number
): Promise<SignedHmacPayload> {
  if (!secret) {
    throw new Error('HMAC secret must not be empty');
  }
  const timestamp =
    typeof timestampSeconds === 'number' && Number.isFinite(timestampSeconds)
      ? Math.floor(timestampSeconds)
      : Math.floor(Date.now() / 1000);
  const signature = await computeHmacSha256Hex(secret, `${timestamp}.${payload}`);
  return {
    header: `t=${timestamp},v1=${signature}`,
    timestamp,
    signature,
  };
}

function parseSignatureHeader(header: string): { timestamp: number; signatures: string[] } | null {
  let timestamp: number | null = null;
  const signatures: string[] = [];

  for (const part of header.split(',')) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const eqIndex = trimmed.indexOf('=');
    if (eqIndex <= 0) return null;
    const key = trimmed.slice(0, eqIndex).trim();
    const value = trimmed.slice(eqIndex + 1).trim();
    if (!value) return null;

    if (key === 't') {
      if (!/^\d+$/.test(value)) return null;
      const parsed = Number.parseInt(value, 10);
      if (!Number.isSafeInteger(parsed)) return null;
      timestamp = parsed;
    } else if (key === 'v1') {
      if (!/^[0-9a-f]{64}$/i.test(value)) return null;
      signatures.push(value.toLowerCase());
    }
  }

  if (timestamp === null || signatures.length === 0) {
    return null;
  }

  return { timestamp, signatures };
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

  if (Math.abs(nowSeconds - parsed.timestamp) > toleranceSeconds) {
    return { ok: false, reason: 'timestamp_out_of_window' };
  }

  const expected = await computeHmacSha256Hex(secret, `${parsed.timestamp}.${payload}`);
  let matched = false;
  for (const candidate of parsed.signatures) {
    if (constantTimeEqualHex(expected, candidate)) {
      matched = true;
    }
  }

  if (!matched) {
    return { ok: false, reason: 'signature_mismatch' };
  }

  return { ok: true, timestamp: parsed.timestamp };
}
