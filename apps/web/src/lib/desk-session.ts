import { signServiceRequest } from '@stellar-whatsapp/harness/hmac';
import { z } from 'zod';
import { extractCookieValue } from '@/lib/locale';
import { deskError, privateHeaders, workerConfig } from '@/lib/runtime';

const walletCookieName = '__Host-pasillo-wallet';
const signedIn = z.object({
  actorId: z.string().min(1).max(160),
  workspaceId: z.string().min(1).max(160),
  role: z.enum(['owner', 'admin']),
  expiresAt: z.iso.datetime(),
});
const login = z.strictObject({
  code: z
    .string()
    .trim()
    .regex(/^[0-9a-f]{16}$/i),
});
const invalidSession = () => deskError(401, 'UNAUTHORIZED_DESK_SESSION');
const unavailable = () => deskError(503, 'DESK_UNAVAILABLE');

function walletCookie(cookies: string | null) {
  const token = extractCookieValue(cookies, walletCookieName);
  return token && /^[a-f0-9]{64}$/.test(token) ? walletCookieName + '=' + token : null;
}

function sameOrigin(request: Request) {
  const site = request.headers.get('sec-fetch-site');
  const origin = request.headers.get('origin');
  if (site && site !== 'same-origin') return false;
  if (!origin) return request.method === 'GET' || site === 'same-origin';
  const url = new URL(request.url);
  const host = request.headers.get('host') ?? url.host;
  if (
    host !== url.host &&
    !(url.hostname === 'localhost' && host === url.host.replace(/^localhost/, '127.0.0.1'))
  )
    return false;
  return origin === url.protocol + '//' + host;
}

async function worker(request: Request, secret?: string) {
  try {
    const response = await fetch(secret ? await signServiceRequest(request, secret) : request, {
      cache: 'no-store',
      redirect: 'manual',
    });
    if (
      (response.status >= 300 && response.status < 400) ||
      !response.headers.get('content-type')?.includes('application/json')
    )
      return unavailable();
    return response;
  } catch {
    return unavailable();
  }
}

function relay(response: Response) {
  return new Response(response.body, {
    status: response.status,
    headers: { ...privateHeaders, 'content-type': 'application/json' },
  });
}

async function operator(origin: string, secret: string, cookie: string) {
  const session = await worker(
    new Request(origin + '/v1/desk/session', { headers: { cookie } }),
    secret
  );
  if (!session.ok) return relay(session);
  const result = signedIn.safeParse(await session.json().catch(() => null));
  if (!result.success) return unavailable();
  if (Date.parse(result.data.expiresAt) <= Date.now()) return invalidSession();
  return result.data;
}

export async function changeDeskSession(request: Request) {
  if (!sameOrigin(request)) return deskError(403, 'CROSS_ORIGIN_DESK_SESSION_REJECTED');
  const config = await workerConfig();
  if (request.method === 'DELETE') {
    const cookie = walletCookie(request.headers.get('cookie'));
    const response = !cookie
      ? Response.json({ connected: false })
      : config
        ? await worker(
            new Request(config.origin + '/v1/wallet/session', {
              method: 'DELETE',
              headers: { cookie, origin: config.origin },
            })
          )
        : unavailable();
    return Response.json(
      { connected: false, revoked: response.ok },
      {
        status: response.status,
        headers: {
          ...privateHeaders,
          'set-cookie':
            walletCookieName + '=; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=0',
        },
      }
    );
  }
  if (!config?.secret) return unavailable();
  const { origin, secret } = config;
  const headers = new Headers({ origin, 'content-type': 'application/json' });
  const input = login.safeParse(await request.json().catch(() => null));
  if (!input.success) return deskError(400, 'INVALID_LOGIN_CODE');
  const response = await worker(
    new Request(origin + '/v1/wallet/session', {
      method: 'POST',
      headers,
      body: JSON.stringify(input.data),
    })
  );
  if (!response.ok) return response.status === 401 ? invalidSession() : unavailable();
  const issued = response.headers.get('set-cookie');
  const cookie = walletCookie(issued);
  const maxAge = /;\s*Max-Age=(\d+)/i.exec(issued ?? '')?.[1];
  if (!cookie || !maxAge) return unavailable();
  const session = await operator(origin, secret, cookie);
  if (session instanceof Response) {
    headers.set('cookie', cookie);
    await worker(new Request(origin + '/v1/wallet/session', { method: 'DELETE', headers }));
    return session;
  }
  return Response.json(
    { connected: true, expiresAt: session.expiresAt },
    {
      headers: {
        ...privateHeaders,
        'set-cookie': cookie + '; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=' + maxAge,
      },
    }
  );
}

export async function signedDeskRequest(
  request: Request,
  path: string,
  json?: unknown
): Promise<Response> {
  if (!sameOrigin(request)) return deskError(403, 'CROSS_ORIGIN_DESK_REQUEST_REJECTED');
  const cookie = walletCookie(request.headers.get('cookie'));
  if (!cookie) return invalidSession();
  const config = await workerConfig();
  if (!config?.secret) return unavailable();
  const { origin, secret } = config;
  if (path === '/v1/desk/events' && request.method === 'GET') {
    const stream = new Request(origin + path, { headers: { cookie }, signal: request.signal });
    try {
      const response = await fetch(await signServiceRequest(stream, secret), {
        cache: 'no-store',
        redirect: 'manual',
        signal: request.signal,
      });
      if (!response.ok || !response.headers.get('content-type')?.includes('text/event-stream'))
        return unavailable();
      return new Response(response.body, {
        headers: {
          'content-type': 'text/event-stream',
          'cache-control': 'private, no-store, no-transform',
        },
      });
    } catch {
      return unavailable();
    }
  }
  if (path === '/v1/desk' && request.method === 'GET')
    return relay(await worker(new Request(origin + path, { headers: { cookie } }), secret));
  const allowed =
    json === undefined
      ? request.method === 'GET' && /^\/v1\/approve\/[\w-]+\/prepare\?token=[^&]+$/.test(path)
      : (request.method === 'DELETE' && path === '/v1/mcp/token') ||
        (request.method === 'POST' &&
          /^\/v1\/(chat|mcp\/token|approvals\/[\w-]+\/(decide|intent)|approve\/[\w-]+\/complete)$/.test(
            path
          ));
  if (!allowed) return deskError(400, 'INVALID_DESK_REQUEST');
  const session = await operator(origin, secret, cookie);
  if (session instanceof Response) return session;
  const target = new Request(origin + path, {
    method: request.method,
    body: json === undefined ? undefined : JSON.stringify(json),
    headers: {
      'content-type': 'application/json',
      'x-workspace-id': session.workspaceId,
      'x-actor-id': session.actorId,
      'x-harness-scope': 'workspace',
    },
  });
  return relay(await worker(target, secret));
}
