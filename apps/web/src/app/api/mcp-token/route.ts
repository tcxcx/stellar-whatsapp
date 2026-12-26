import {
  HARNESS_SIGNATURE_HEADER,
  issueMcpBearerToken,
  KNOWN_TOOLSETS,
  type KnownToolset,
  verifyHmacPayload,
} from '@stellar-whatsapp/harness';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { getRuntimeContext } from '@/lib/runtime';

const NO_STORE_HEADERS = {
  'cache-control': 'no-store',
} as const;

const McpTokenRequestSchema = z
  .object({
    readOnly: z.boolean().optional(),
    toolsets: z.array(z.enum(KNOWN_TOOLSETS)).min(1).optional(),
    ttlSeconds: z.number().int().min(1).max(86_400).optional(),
  })
  .strict();

async function resolveMcpAuthSecret(): Promise<string | null> {
  const fromProcess =
    process.env.AUTH_SESSION_SECRET?.trim() || process.env.HARNESS_HMAC_SECRET?.trim();
  if (fromProcess) {
    return fromProcess;
  }

  try {
    const { getCloudflareContext } = await import('@opennextjs/cloudflare');
    const context = await getCloudflareContext({ async: true });
    const env = context?.env as Record<string, unknown> | undefined;
    const sessionSecret =
      typeof env?.AUTH_SESSION_SECRET === 'string' ? env.AUTH_SESSION_SECRET.trim() : '';
    if (sessionSecret) {
      return sessionSecret;
    }
    const hmacSecret =
      typeof env?.HARNESS_HMAC_SECRET === 'string' ? env.HARNESS_HMAC_SECRET.trim() : '';
    if (hmacSecret) {
      return hmacSecret;
    }
  } catch {
    return null;
  }

  return null;
}

async function authorizeTokenMintCaller(
  request: Request,
  rawText: string,
  secret: string
): Promise<boolean> {
  const hmacSig = request.headers.get(HARNESS_SIGNATURE_HEADER) ?? undefined;
  if (hmacSig) {
    const verified = await verifyHmacPayload(rawText, hmacSig, secret);
    if (verified.ok) {
      return true;
    }
    return false;
  }

  const requestOrigin = new URL(request.url).origin;
  const originHeader = request.headers.get('origin')?.trim();
  const secFetchSite = request.headers.get('sec-fetch-site')?.trim().toLowerCase();
  if (originHeader) {
    return originHeader === requestOrigin;
  }
  return secFetchSite === 'same-origin';
}

export async function POST(request: Request) {
  let rawText = '';
  let rawBody: unknown = {};
  try {
    rawText = await request.text();
    if (rawText.trim().length > 0) {
      rawBody = JSON.parse(rawText);
    }
  } catch {
    return NextResponse.json(
      { error: 'INVALID_JSON_BODY' },
      { status: 400, headers: NO_STORE_HEADERS }
    );
  }

  const secret = await resolveMcpAuthSecret();
  if (!secret) {
    return NextResponse.json(
      { error: 'MCP_AUTH_SECRET_NOT_CONFIGURED' },
      { status: 503, headers: NO_STORE_HEADERS }
    );
  }

  const authorized = await authorizeTokenMintCaller(request, rawText, secret);
  if (!authorized) {
    return NextResponse.json(
      { error: 'UNAUTHORIZED_TOKEN_MINT_ORIGIN' },
      { status: 403, headers: NO_STORE_HEADERS }
    );
  }

  const parsed = McpTokenRequestSchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: 'INVALID_MCP_TOKEN_REQUEST',
        issues: parsed.error.issues.map((issue) => ({
          path: issue.path.join('.'),
          message: issue.message,
        })),
      },
      { status: 400, headers: NO_STORE_HEADERS }
    );
  }

  const dedupedToolsets: readonly KnownToolset[] | undefined = parsed.data.toolsets
    ? Array.from(new Set(parsed.data.toolsets))
    : undefined;

  const { store, workspace, user } = await getRuntimeContext();
  const jti = `mcpt_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;

  const issued = await issueMcpBearerToken(
    {
      sub: user.id,
      workspaceId: workspace.id,
      scope: 'workspace',
      readOnly: parsed.data.readOnly ?? false,
      ...(dedupedToolsets ? { toolsets: dedupedToolsets } : {}),
      ...(parsed.data.ttlSeconds !== undefined ? { ttlSeconds: parsed.data.ttlSeconds } : {}),
      jti,
    },
    secret
  );

  await store.recordAuditEvent({
    workspaceId: workspace.id,
    actorUserId: user.id,
    category: 'auth',
    action: 'mcp.bearer_token_minted',
    targetType: 'mcp_bearer_token',
    targetId: jti,
    metadata: {
      readOnly: issued.claims.readOnly,
      toolsets: issued.claims.toolsets ?? [...KNOWN_TOOLSETS],
      expiresAt: issued.expiresAt,
      source: 'web-desk',
    },
  });

  return NextResponse.json(
    {
      token: issued.token,
      expiresAt: issued.expiresAt,
      claims: issued.claims,
      headerValue: `Bearer ${issued.token}`,
    },
    { status: 200, headers: NO_STORE_HEADERS }
  );
}
