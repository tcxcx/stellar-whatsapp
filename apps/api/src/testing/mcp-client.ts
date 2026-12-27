import { DEMO_USER_ID, DEMO_WORKSPACE_ID, type HarnessStore } from '@stellar-whatsapp/db';
import { type IssueMcpBearerTokenInput, signServiceRequest } from '@stellar-whatsapp/harness';
import { issueMcpGrant } from '../mcp/grants';
import { createMcpApp, type CreateMcpAppOptions } from '../mcp/routes';

export async function testMcpToken(
  store: HarnessStore,
  input: IssueMcpBearerTokenInput,
  secret: string,
  nowSeconds = Math.floor(Date.now() / 1000)
) {
  const result = await issueMcpGrant(store, input, secret, nowSeconds);
  if (!result.ok) throw new Error(result.code);
  return result.issued;
}

export function createSignedMcpApp(options: CreateMcpAppOptions) {
  const hmacSecret = crypto.randomUUID();
  const app = createMcpApp({ ...options, hmacSecret });
  const dispatch = app.fetch.bind(app);
  app.fetch = async (request, env, ctx) => {
    if (new URL(request.url).pathname !== '/mcp') return dispatch(request, env, ctx);
    const headers = new Headers(request.headers);
    if (!headers.has('x-workspace-id')) headers.set('x-workspace-id', DEMO_WORKSPACE_ID);
    if (!headers.has('x-actor-id')) headers.set('x-actor-id', DEMO_USER_ID);
    if (!headers.has('x-harness-scope')) headers.set('x-harness-scope', 'workspace');
    const signed = await signServiceRequest(
      new Request(request, { headers }),
      hmacSecret,
      options.now?.()
    );
    return dispatch(signed, env, ctx);
  };
  return app;
}
