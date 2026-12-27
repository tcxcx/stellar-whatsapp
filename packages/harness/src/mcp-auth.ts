import { z } from 'zod';
import { type HarnessScope, HarnessScopeSchema } from './receipt';
import { isKnownToolset, KNOWN_TOOLSETS, type KnownToolset } from './tool-catalog';

const TEXT_ENCODER = new TextEncoder();
const TEXT_DECODER = new TextDecoder('utf-8', { fatal: true });

export const MCP_BEARER_TOKEN_PREFIX = 'pas_mcp_v1';
export const DEFAULT_MCP_BEARER_TTL_SECONDS = 3_600;

const HMAC_SHA256_B64URL_LENGTH = 43;
const HMAC_KEY_CACHE_MAX_ENTRIES = 64;

const B64URL_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
const B64URL_DECODE_TABLE = (() => {
  const table = new Int8Array(128);
  table.fill(-1);
  for (let i = 0; i < B64URL_ALPHABET.length; i += 1) {
    table[B64URL_ALPHABET.charCodeAt(i)] = i;
  }
  return table;
})();

const ALLOWED_CLAIM_KEYS = new Set([
  'sub',
  'workspaceId',
  'scope',
  'readOnly',
  'toolsets',
  'exp',
  'iat',
  'jti',
]);

export interface McpBearerTokenClaims {
  readonly sub: string;
  readonly workspaceId: string;
  readonly scope: HarnessScope;
  readonly readOnly: boolean;
  readonly toolsets?: readonly KnownToolset[];
  readonly exp: number;
  readonly iat: number;
  readonly jti?: string;
}

export type IssueMcpBearerTokenInput = Omit<McpBearerTokenClaims, 'iat' | 'exp'> & {
  readonly ttlSeconds?: number;
};

export interface IssuedMcpBearerToken {
  readonly token: string;
  readonly expiresAt: string;
  readonly claims: McpBearerTokenClaims;
}

export type McpBearerVerifyFailureReason =
  | 'missing_header'
  | 'invalid_format'
  | 'invalid_signature'
  | 'expired'
  | 'invalid_claims';

export type McpBearerVerifyResult =
  | { readonly ok: true; readonly claims: McpBearerTokenClaims }
  | { readonly ok: false; readonly reason: McpBearerVerifyFailureReason };

export const McpBearerTokenClaimsSchema = z
  .object({
    sub: z.string().trim().min(1),
    workspaceId: z.string().trim().min(1),
    scope: HarnessScopeSchema,
    readOnly: z.boolean(),
    toolsets: z.array(z.enum(KNOWN_TOOLSETS)).min(1).optional(),
    exp: z.number().int().positive(),
    iat: z.number().int().nonnegative(),
    jti: z.string().trim().min(1).optional(),
  })
  .strict();

function isValidBase64UrlString(value: string): boolean {
  const len = value.length;
  if (len === 0 || len % 4 === 1) return false;
  for (let i = 0; i < len; i += 1) {
    const code = value.charCodeAt(i);
    if (code >= 128 || B64URL_DECODE_TABLE[code] === -1) {
      return false;
    }
  }
  return true;
}

function encodeBase64Url(bytes: Uint8Array): string {
  const len = bytes.length;
  const fullChunks = Math.floor(len / 3);
  let out = '';
  let i = 0;

  for (let c = 0; c < fullChunks; c += 1) {
    const b0 = bytes[i]!;
    const b1 = bytes[i + 1]!;
    const b2 = bytes[i + 2]!;
    i += 3;
    out +=
      B64URL_ALPHABET[b0 >>> 2]! +
      B64URL_ALPHABET[((b0 & 0x03) << 4) | (b1 >>> 4)]! +
      B64URL_ALPHABET[((b1 & 0x0f) << 2) | (b2 >>> 6)]! +
      B64URL_ALPHABET[b2 & 0x3f]!;
  }

  const rem = len - i;
  if (rem === 1) {
    const b0 = bytes[i]!;
    out += B64URL_ALPHABET[b0 >>> 2]! + B64URL_ALPHABET[(b0 & 0x03) << 4]!;
  } else if (rem === 2) {
    const b0 = bytes[i]!;
    const b1 = bytes[i + 1]!;
    out +=
      B64URL_ALPHABET[b0 >>> 2]! +
      B64URL_ALPHABET[((b0 & 0x03) << 4) | (b1 >>> 4)]! +
      B64URL_ALPHABET[(b1 & 0x0f) << 2]!;
  }

  return out;
}

function decodeBase64Url(encoded: string): Uint8Array | null {
  const len = encoded.length;
  const rem = len % 4;
  if (len === 0 || rem === 1) {
    return null;
  }

  const outLen = Math.floor(len / 4) * 3 + (rem === 2 ? 1 : rem === 3 ? 2 : 0);
  const bytes = new Uint8Array(outLen);
  const fullGroups = Math.floor(len / 4);
  let inIdx = 0;
  let outIdx = 0;

  for (let g = 0; g < fullGroups; g += 1) {
    const c0 = encoded.charCodeAt(inIdx);
    const c1 = encoded.charCodeAt(inIdx + 1);
    const c2 = encoded.charCodeAt(inIdx + 2);
    const c3 = encoded.charCodeAt(inIdx + 3);
    inIdx += 4;
    if (c0 >= 128 || c1 >= 128 || c2 >= 128 || c3 >= 128) return null;
    const v0 = B64URL_DECODE_TABLE[c0]!;
    const v1 = B64URL_DECODE_TABLE[c1]!;
    const v2 = B64URL_DECODE_TABLE[c2]!;
    const v3 = B64URL_DECODE_TABLE[c3]!;
    if ((v0 | v1 | v2 | v3) < 0) return null;
    bytes[outIdx] = (v0 << 2) | (v1 >>> 4);
    bytes[outIdx + 1] = ((v1 & 0x0f) << 4) | (v2 >>> 2);
    bytes[outIdx + 2] = ((v2 & 0x03) << 6) | v3;
    outIdx += 3;
  }

  if (rem === 2) {
    const c0 = encoded.charCodeAt(inIdx);
    const c1 = encoded.charCodeAt(inIdx + 1);
    if (c0 >= 128 || c1 >= 128) return null;
    const v0 = B64URL_DECODE_TABLE[c0]!;
    const v1 = B64URL_DECODE_TABLE[c1]!;
    if ((v0 | v1) < 0 || (v1 & 0x0f) !== 0) return null;
    bytes[outIdx] = (v0 << 2) | (v1 >>> 4);
  } else if (rem === 3) {
    const c0 = encoded.charCodeAt(inIdx);
    const c1 = encoded.charCodeAt(inIdx + 1);
    const c2 = encoded.charCodeAt(inIdx + 2);
    if (c0 >= 128 || c1 >= 128 || c2 >= 128) return null;
    const v0 = B64URL_DECODE_TABLE[c0]!;
    const v1 = B64URL_DECODE_TABLE[c1]!;
    const v2 = B64URL_DECODE_TABLE[c2]!;
    if ((v0 | v1 | v2) < 0 || (v2 & 0x03) !== 0) return null;
    bytes[outIdx] = (v0 << 2) | (v1 >>> 4);
    bytes[outIdx + 1] = ((v1 & 0x0f) << 4) | (v2 >>> 2);
  }

  return bytes;
}

function constantTimeEqualAscii(left: string, right: string): boolean {
  const maxLen = Math.max(left.length, right.length);
  let diff = left.length ^ right.length;
  for (let i = 0; i < maxLen; i += 1) {
    diff |= (left.charCodeAt(i) || 0) ^ (right.charCodeAt(i) || 0);
  }
  return diff === 0;
}

const hmacKeyCache = new Map<string, Promise<CryptoKey>>();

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

async function computeHmacSha256Bytes(secret: string, signingInput: string): Promise<Uint8Array> {
  const key = await getCachedHmacKey(secret);
  const digest = await crypto.subtle.sign('HMAC', key, TEXT_ENCODER.encode(signingInput));
  return new Uint8Array(digest);
}

function parseBearerTokenClaimsDirect(raw: unknown): McpBearerTokenClaims | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return null;
  }
  const obj = raw as Record<string, unknown>;

  for (const key in obj) {
    if (Object.prototype.hasOwnProperty.call(obj, key) && !ALLOWED_CLAIM_KEYS.has(key)) {
      return null;
    }
  }

  const rawSub = obj['sub'];
  if (typeof rawSub !== 'string') return null;
  const sub = rawSub.trim();
  if (!sub) return null;

  const rawWorkspaceId = obj['workspaceId'];
  if (typeof rawWorkspaceId !== 'string') return null;
  const workspaceId = rawWorkspaceId.trim();
  if (!workspaceId) return null;

  const scope = obj['scope'];
  if (scope !== 'personal' && scope !== 'workspace') return null;

  const readOnly = obj['readOnly'];
  if (typeof readOnly !== 'boolean') return null;

  const exp = obj['exp'];
  if (typeof exp !== 'number' || !Number.isInteger(exp) || exp <= 0) return null;

  const iat = obj['iat'];
  if (typeof iat !== 'number' || !Number.isInteger(iat) || iat < 0) return null;

  if (exp <= iat) return null;

  let toolsets: KnownToolset[] | undefined;
  if ('toolsets' in obj && obj['toolsets'] !== undefined) {
    const rawToolsets = obj['toolsets'];
    if (!Array.isArray(rawToolsets) || rawToolsets.length === 0) {
      return null;
    }
    toolsets = [];
    for (let i = 0; i < rawToolsets.length; i += 1) {
      const ts = rawToolsets[i];
      if (typeof ts !== 'string' || !isKnownToolset(ts)) {
        return null;
      }
      toolsets.push(ts);
    }
  }

  let jti: string | undefined;
  if ('jti' in obj && obj['jti'] !== undefined) {
    const rawJti = obj['jti'];
    if (typeof rawJti !== 'string') return null;
    const trimmedJti = rawJti.trim();
    if (!trimmedJti) return null;
    jti = trimmedJti;
  }

  return {
    sub,
    workspaceId,
    scope,
    readOnly,
    ...(toolsets !== undefined ? { toolsets } : {}),
    exp,
    iat,
    ...(jti !== undefined ? { jti } : {}),
  };
}

export async function issueMcpBearerToken(
  claims: IssueMcpBearerTokenInput,
  secret: string,
  nowSeconds?: number
): Promise<IssuedMcpBearerToken> {
  if (!secret || !secret.trim()) {
    throw new Error('MCP bearer token secret must not be empty.');
  }

  const sub = claims.sub.trim();
  const workspaceId = claims.workspaceId.trim();
  if (!sub) {
    throw new Error('MCP bearer token sub must not be empty.');
  }
  if (!workspaceId) {
    throw new Error('MCP bearer token workspaceId must not be empty.');
  }
  if (claims.toolsets !== undefined) {
    if (!Array.isArray(claims.toolsets) || claims.toolsets.length === 0) {
      throw new Error('MCP bearer token toolsets must be a non-empty array when provided.');
    }
    for (const toolset of claims.toolsets) {
      if (!isKnownToolset(toolset)) {
        throw new Error(`Unknown MCP bearer token toolset "${String(toolset)}".`);
      }
    }
  }

  const ttlSeconds = claims.ttlSeconds ?? DEFAULT_MCP_BEARER_TTL_SECONDS;
  if (
    typeof ttlSeconds !== 'number' ||
    !Number.isFinite(ttlSeconds) ||
    Math.floor(ttlSeconds) < 1
  ) {
    throw new Error('MCP bearer token ttlSeconds must be a positive integer.');
  }

  const iat =
    typeof nowSeconds === 'number' && Number.isFinite(nowSeconds)
      ? Math.floor(nowSeconds)
      : Math.floor(Date.now() / 1000);
  const exp = iat + Math.floor(ttlSeconds);

  const normalizedClaims: McpBearerTokenClaims = {
    sub,
    workspaceId,
    scope: HarnessScopeSchema.parse(claims.scope),
    readOnly: Boolean(claims.readOnly),
    ...(claims.toolsets !== undefined ? { toolsets: [...claims.toolsets] } : {}),
    iat,
    exp,
    ...(claims.jti && claims.jti.trim() ? { jti: claims.jti.trim() } : {}),
  };

  const payloadB64Url = encodeBase64Url(TEXT_ENCODER.encode(JSON.stringify(normalizedClaims)));
  const signingInput = `${MCP_BEARER_TOKEN_PREFIX}.${payloadB64Url}`;
  const macBytes = await computeHmacSha256Bytes(secret, signingInput);
  const sigB64Url = encodeBase64Url(macBytes);

  return {
    token: `${signingInput}.${sigB64Url}`,
    expiresAt: new Date(exp * 1000).toISOString(),
    claims: normalizedClaims,
  };
}

export async function verifyMcpBearerToken(
  authorizationHeader: string | undefined,
  secret: string,
  nowSeconds?: number
): Promise<McpBearerVerifyResult> {
  if (typeof authorizationHeader !== 'string' || !authorizationHeader.trim()) {
    return { ok: false, reason: 'missing_header' };
  }

  const match = /^Bearer\s+(\S+)$/i.exec(authorizationHeader.trim());
  if (!match?.[1]) {
    return { ok: false, reason: 'invalid_format' };
  }

  const token = match[1];
  const firstDot = token.indexOf('.');
  if (firstDot <= 0) {
    return { ok: false, reason: 'invalid_format' };
  }
  const secondDot = token.indexOf('.', firstDot + 1);
  if (secondDot <= firstDot + 1 || token.indexOf('.', secondDot + 1) !== -1) {
    return { ok: false, reason: 'invalid_format' };
  }

  const prefix = token.slice(0, firstDot);
  const payloadB64Url = token.slice(firstDot + 1, secondDot);
  const sigB64Url = token.slice(secondDot + 1);

  if (
    prefix !== MCP_BEARER_TOKEN_PREFIX ||
    !isValidBase64UrlString(payloadB64Url) ||
    !isValidBase64UrlString(sigB64Url)
  ) {
    return { ok: false, reason: 'invalid_format' };
  }

  if (!secret || !secret.trim()) {
    return { ok: false, reason: 'invalid_signature' };
  }

  if (sigB64Url.length !== HMAC_SHA256_B64URL_LENGTH) {
    return { ok: false, reason: 'invalid_signature' };
  }

  const signingInput = token.slice(0, secondDot);
  const expectedMac = await computeHmacSha256Bytes(secret, signingInput);
  const expectedSigB64Url = encodeBase64Url(expectedMac);
  if (!constantTimeEqualAscii(expectedSigB64Url, sigB64Url)) {
    return { ok: false, reason: 'invalid_signature' };
  }

  const payloadBytes = decodeBase64Url(payloadB64Url);
  if (!payloadBytes) {
    return { ok: false, reason: 'invalid_claims' };
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(TEXT_DECODER.decode(payloadBytes));
  } catch {
    return { ok: false, reason: 'invalid_claims' };
  }

  const claims = parseBearerTokenClaimsDirect(parsedJson);
  if (!claims) {
    return { ok: false, reason: 'invalid_claims' };
  }

  const now =
    typeof nowSeconds === 'number' && Number.isFinite(nowSeconds)
      ? Math.floor(nowSeconds)
      : Math.floor(Date.now() / 1000);

  if (now >= claims.exp) {
    return { ok: false, reason: 'expired' };
  }

  return { ok: true, claims };
}
