import { DEMO_USER_ID, DEMO_WORKSPACE_ID } from '@stellar-whatsapp/db';
import { HARNESS_SIGNATURE_HEADER } from '@stellar-whatsapp/harness';
import { createApiApp, type CreateApiAppDeps } from '../app';
import { requiresServiceAccess, signServiceRequest } from '../service-auth';

export function serviceClient(deps: CreateApiAppDeps) {
  const secret = deps.hmacSecret ?? crypto.randomUUID();
  const app = createApiApp(deps);
  const dispatch = app.fetch.bind(app);
  app.fetch = async (request, env, ctx) => {
    const path = new URL(request.url).pathname;
    if (
      !path.startsWith('/v1/') ||
      path === '/v1/mcp/token' ||
      request.headers.has(HARNESS_SIGNATURE_HEADER) ||
      !requiresServiceAccess(request.method, path)
    )
      return dispatch(request, env, ctx);
    const hmacSecret =
      deps.hmacSecret ??
      (env && 'HARNESS_HMAC_SECRET' in env ? env.HARNESS_HMAC_SECRET : undefined) ??
      secret;
    const headers = new Headers(request.headers);
    const data =
      request.method === 'GET'
        ? null
        : ((await request
            .clone()
            .json()
            .catch(() => null)) as Record<string, string> | null);
    if (
      !headers.has('x-workspace-id') &&
      !new URL(request.url).searchParams.has('workspaceId') &&
      !data?.['workspaceId']
    )
      headers.set('x-workspace-id', DEMO_WORKSPACE_ID);
    if (!headers.has('x-actor-id') && !data?.['actorId'] && !data?.['userId'])
      headers.set('x-actor-id', DEMO_USER_ID);
    return dispatch(
      await signServiceRequest(new Request(request, { headers }), hmacSecret, deps.now?.()),
      { ...env, HARNESS_HMAC_SECRET: hmacSecret },
      ctx
    );
  };
  return app;
}
