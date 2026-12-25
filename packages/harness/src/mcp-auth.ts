import { z } from 'zod';
import { type HarnessScope, HarnessScopeSchema } from './receipt';
import { isKnownToolset, KNOWN_TOOLSETS, type KnownToolset } from './tool-catalog';

const TEXT_ENCODER = new TextEncoder();
const TEXT_DECODER = new TextDecoder('utf-8', { fatal: true });

export const MCP_BEARER_TOKEN_PREFIX = 'pas_mcp_v1';
export const DEFAULT_MCP_BEARER_TTL_SECONDS = 3_600;

const BASE64URL_RE = /^[A-Za-z0-9_-]+$/;
// 32-byte HMAC-SHA256 digest encodes to exactly 43 unpadded base64url chars.
const HMAC_SHA256_B64URL_LENGTH = 43;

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

const McpBearerTokenClaimsSchema = z
  .object({
    sub: z.string().trim().min(1),
    workspaceId: z.string().trim().min(1),
    scope: HarnessScopeSchema,
    readOnly: z.boolean(),
    toolsets: z.array(z.enum(KNOWN_TOOLSETS)).optional(),
    exp: z.number().int().positive(),
    iat: z.number().int().nonnegative(),
    jti: z.string().trim().min(1).optional(),
  })
  .strict();

function encodeBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i] ?? 0);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function decodeBase64Url(encoded: string): Uint8Array | null {
  if (!encoded || !BASE64URL_RE.test(encoded)) {
    return null;
  }
  if (encoded.length % 4 === 1) {
    return null;
  }
  const padded =
    encoded.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (encoded.length % 4)) % 4);
  try {
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    if (encodeBase64Url(bytes) !== encoded) {
      return null;
    }
    return bytes;
  } catch {
    return null;
  }
}

function constantTimeEqualBytes(left: Uint8Array, right: Uint8Array): boolean {
  const maxLen = Math.max(left.length, right.length);
  let diff = left.length ^ right.length;
  for (let i = 0; i < maxLen; i += 1) {
    diff |= (left[i] ?? 0) ^ (right[i] ?? 0);
  }
  return diff === 0;
}

async function computeHmacSha256Bytes(secret: string, signingInput: string): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey(
    'raw',
    TEXT_ENCODER.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const digest = await crypto.subtle.sign('HMAC', key, TEXT_ENCODER.encode(signingInput));
  return new Uint8Array(digest);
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
  if (claims.toolsets) {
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

  const parts = match[1].split('.');
  if (parts.length !== 3) {
    return { ok: false, reason: 'invalid_format' };
  }

  const [prefix, payloadB64Url, sigB64Url] = parts;
  if (
    prefix !== MCP_BEARER_TOKEN_PREFIX ||
    !payloadB64Url ||
    !sigB64Url ||
    !BASE64URL_RE.test(payloadB64Url) ||
    !BASE64URL_RE.test(sigB64Url)
  ) {
    return { ok: false, reason: 'invalid_format' };
  }

  if (!secret || !secret.trim()) {
    return { ok: false, reason: 'invalid_signature' };
  }

  if (sigB64Url.length !== HMAC_SHA256_B64URL_LENGTH) {
    return { ok: false, reason: 'invalid_signature' };
  }

  const signingInput = `${MCP_BEARER_TOKEN_PREFIX}.${payloadB64Url}`;
  const expectedMac = await computeHmacSha256Bytes(secret, signingInput);
  const expectedSigB64Url = encodeBase64Url(expectedMac);
  if (
    !constantTimeEqualBytes(TEXT_ENCODER.encode(expectedSigB64Url), TEXT_ENCODER.encode(sigB64Url))
  ) {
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

  const parsedClaims = McpBearerTokenClaimsSchema.safeParse(parsedJson);
  if (!parsedClaims.success) {
    return { ok: false, reason: 'invalid_claims' };
  }

  const claims: McpBearerTokenClaims = parsedClaims.data;
  if (claims.exp <= claims.iat) {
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
