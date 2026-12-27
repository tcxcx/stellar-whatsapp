import { createD1HarnessStore, ensureD1Schema } from '@stellar-whatsapp/db';
import { createSqliteBackedD1Shim } from '../../../../packages/db/src/d1-test-shim';
import { createApiApp, type CreateApiAppDeps } from '../../../api/src/app';
import { walletLoginIssuer, walletSessionConfig } from '../../../api/src/wallet-session';
import * as session from '../app/api/desk-session/route';
export const wallet = 'https://wallet.example';
export const desk = 'https://desk.example';
export const secret = 'pasillo-live-desk-test-secret';
export const operator = {
  workspaceId: 'ws_1',
  customerId: 'authorized',
  whatsappUserId: '15550100001',
  displayName: 'Operator',
};
export function browser(
  path: string,
  cookie = '',
  json?: unknown,
  origin = desk,
  method = json === undefined ? 'GET' : 'POST'
) {
  return new Request(desk + '/api/' + path, {
    method,
    headers: {
      origin,
      cookie,
      'content-type': 'application/json',
      'x-workspace-id': 'spoofed',
      'x-actor-id': 'spoofed',
      'x-harness-scope': 'personal',
    },
    body: json === undefined ? undefined : JSON.stringify(json),
  });
}

export async function setup(deps: CreateApiAppDeps = {}) {
  const { d1, sqlite, close } = createSqliteBackedD1Shim();
  await ensureD1Schema(d1);
  const store = createD1HarnessStore(d1);
  await store.ensurePersonalWorkspace(operator);
  await store.upsertCustomerWallet({
    ...operator,
    stellarNetwork: 'stellar-testnet',
    stellarAddress: '',
    stellarDeployed: false,
    arcNetwork: 'arc-testnet',
    arcAddress: '',
    arcDeployed: false,
    passkeyCredentialId: 'cred',
    passkeyPublicKeySpki: 'spki',
    passkeyRpId: 'wallet.example',
    passkeyCounter: 0,
    holdings: [],
  });
  const env = {
    DB: d1,
    PASILLO_WALLET_ORIGIN: wallet,
    NEXT_PUBLIC_APP_URL: wallet,
    HARNESS_HMAC_SECRET: secret,
    AUTH_SESSION_SECRET: 'worker-token-key',
    STELLAR_NETWORK: 'stellar-testnet',
  };
  const code = await walletLoginIssuer(
    walletSessionConfig(env)!,
    store,
    () => new Date()
  )({ ...operator, messageId: 'login' });
  const originalFetch = globalThis.fetch;
  const before = {
    NEXT_PUBLIC_MCP_URL: process.env.NEXT_PUBLIC_MCP_URL,
    HARNESS_HMAC_SECRET: process.env.HARNESS_HMAC_SECRET,
  };
  process.env.NEXT_PUBLIC_MCP_URL = wallet + '/mcp';
  process.env.HARNESS_HMAC_SECRET = secret;
  const app = createApiApp({ store, liveRpc: false, ...deps });
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const req = input instanceof Request && !init ? input : new Request(input, init);
      if (new URL(req.url).origin !== wallet) throw new Error('Unexpected origin');
      return app.fetch(req, env);
    },
    { preconnect: originalFetch.preconnect }
  );
  return {
    store,
    sqlite,
    code,
    login: async () => session.POST(browser('desk-session', '', { code })),
    [Symbol.dispose]() {
      globalThis.fetch = originalFetch;
      for (const [key, value] of Object.entries(before)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      close();
    },
  };
}
