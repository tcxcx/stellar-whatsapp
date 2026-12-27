import { expect, test } from 'bun:test';
import {
  createD1HarnessStore,
  createMemoryHarnessStore,
  ensureD1Schema,
} from '@stellar-whatsapp/db';
import { issueMcpBearerToken } from '@stellar-whatsapp/harness';
import { signServiceRequest } from '@stellar-whatsapp/harness/hmac';
import { createSqliteBackedD1Shim } from '../../../../packages/db/src/d1-test-shim';
import { createApiApp } from '../app';
import { createMcpApp } from './routes';

const endpoint = 'https://wallet.example';
const caller = {
  'x-workspace-id': 'branch',
  'x-actor-id': 'owner',
  'x-harness-scope': 'workspace',
};
const rpc = {
  method: 'POST',
  body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
};

test('the Worker and standalone MCP reject unsigned calls even when no deployment secrets were supplied', async () => {
  const store = createMemoryHarnessStore();
  await store.createWorkspace({ id: 'branch', name: 'Branch', ownerUserId: 'owner' });
  await Promise.all(
    [createApiApp({ store }), createMcpApp({ store })].flatMap((app) =>
      [{}, caller].map(async (headers) => {
        const response = await app.fetch(new Request(endpoint + '/mcp', { ...rpc, headers }));
        expect(response.status).toBe(401);
        expect(response.headers.get('www-authenticate')).toContain('oauth-protected-resource');
      })
    )
  );
});

test('only a signed workspace operator can issue a workspace token. Signed identity aliases must agree', async () => {
  const store = createMemoryHarnessStore();
  await store.createWorkspace({ id: 'branch', name: 'Branch', ownerUserId: 'owner' });
  const hmacSecret = crypto.randomUUID();
  const app = createApiApp({ store, hmacSecret, authSessionSecret: crypto.randomUUID() });
  const mint = async (actorId: string, json: unknown = {}) =>
    app.fetch(
      await signServiceRequest(
        new Request(endpoint + '/v1/mcp/token', {
          method: 'POST',
          headers: { ...caller, 'x-actor-id': actorId, 'content-type': 'application/json' },
          body: JSON.stringify(json),
        }),
        hmacSecret
      )
    );
  expect((await mint('stranger')).status).toBe(403);
  expect((await mint('owner', { sub: 'stranger' })).status).toBe(403);
  expect((await mint('owner', { scope: 'personal' })).status).toBe(403);
  const result = await mint('owner', { userId: 'owner', actorId: 'owner', sub: 'owner' });
  expect(result.status).toBe(200);
  expect(await result.json()).toMatchObject({
    claims: { sub: 'owner', workspaceId: 'branch', scope: 'workspace', readOnly: true },
  });
});

test('signed Code Mode and insight requests still require the current workspace and role', async () => {
  const { d1, sqlite, close } = createSqliteBackedD1Shim();
  try {
    await ensureD1Schema(d1);
    const store = createD1HarnessStore(d1);
    await store.createWorkspace({ id: 'branch', name: 'Branch', ownerUserId: 'owner' });
    const hmacSecret = crypto.randomUUID();
    const app = createApiApp({ store, hmacSecret, liveRpc: false });
    const request = async (actor: string, path: string, payload?: object, scope = 'workspace') =>
      app.fetch(
        await signServiceRequest(
          new Request(endpoint + path, {
            method: payload ? 'POST' : 'GET',
            headers: {
              ...caller,
              'x-actor-id': actor,
              'x-harness-scope': scope,
              'content-type': 'application/json',
            },
            body: JSON.stringify(payload),
          }),
          hmacSecret
        )
      );
    const search = '/internal/codemode/search';
    const execute = '/internal/codemode/execute';
    const batch = '/internal/codemode/execute-batch';
    const read = { tool: 'wallet.list_beneficiaries', args: {} };
    const write = {
      tool: 'wallet.save_beneficiary',
      args: { fullName: 'Signed request', countryCode: 'EC', payoutMethod: 'cash_pickup' },
    };
    expect((await request('stranger', execute, read)).status).toBe(403);
    expect((await request('stranger', batch, { calls: [read] })).status).toBe(403);
    expect((await request('stranger', search, { query: '' })).status).toBe(403);
    expect((await request('stranger', '/v1/wallet/insights')).status).toBe(403);
    expect((await request('owner', execute, read, 'unknown')).status).toBe(400);
    expect((await request('owner', execute, read)).status).toBe(200);
    const invalidAuth = await signServiceRequest(
      new Request(endpoint + '/v1/wallet/insights', {
        headers: { ...caller, authorization: 'Bearer' },
      }),
      hmacSecret
    );
    expect((await app.fetch(invalidAuth)).status).toBe(401);
    sqlite.exec("UPDATE workspace_members SET role='viewer' WHERE user_id='owner'");
    expect((await request('owner', execute, { ...write, readOnly: false })).status).toBe(403);
    const results = await request('owner', batch, { calls: [write, read], readOnly: false });
    expect(await results.json()).toMatchObject({
      results: [{ ok: false }, { ok: true, data: { count: 0 } }],
    });
    const tools = await request('owner', search, {
      query: '',
      toolsets: ['wallet'],
      readOnly: false,
      limit: 100,
    });
    const catalog = await tools.text();
    expect(catalog).toContain(read.tool);
    expect(catalog).not.toContain(write.tool);
  } finally {
    close();
  }
});

test('a token must be issued by this workspace, and revocation survives a Worker restart across all bearer routes', async () => {
  const { d1, sqlite, close } = createSqliteBackedD1Shim();
  try {
    const migration = await Bun.file(
      new URL('../../../../packages/db/migrations/0028_mcp_tokens.sql', import.meta.url)
    ).text();
    sqlite.exec(migration);
    sqlite.exec(migration);
    await ensureD1Schema(d1);
    const store = createD1HarnessStore(d1);
    await store.createWorkspace({ id: 'branch', name: 'Branch', ownerUserId: 'owner' });
    const env = {
      DB: d1,
      ENVIRONMENT: 'production',
      HARNESS_HMAC_SECRET: crypto.randomUUID(),
      AUTH_SESSION_SECRET: crypto.randomUUID(),
      STELLAR_NETWORK: 'stellar-testnet',
      STELLAR_LIVE_RPC: 'false',
    };
    let now = new Date();
    const call = (request: Request) => createApiApp({ now: () => now }).fetch(request, env);
    const send = async (method: string, json: unknown, actor = 'owner') =>
      call(
        await signServiceRequest(
          new Request(endpoint + '/v1/mcp/token', {
            method,
            headers: { ...caller, 'x-actor-id': actor, 'content-type': 'application/json' },
            body: JSON.stringify(json),
          }),
          env.HARNESS_HMAC_SECRET,
          now
        )
      );
    const options = {
      sub: 'owner',
      workspaceId: 'branch',
      scope: 'workspace' as const,
      readOnly: true,
      toolsets: ['wallet'] as const,
      ttlSeconds: 60,
    };
    const reads = async (token: string) =>
      Promise.all(
        ['/mcp', '/v1/wallet/insights', '/v1/treasury/policy'].map(async (path) => {
          const response = await call(
            new Request(endpoint + path, {
              ...(path === '/mcp' ? rpc : {}),
              headers: { authorization: 'Bearer ' + token },
            })
          );
          return response.status;
        })
      );
    const minted = await send('POST', options);
    expect(minted.status).toBe(200);
    const {
      token,
      claims: { jti },
    } = (await minted.json()) as { token: string; claims: { jti: string } };
    const recorded = sqlite.query('SELECT * FROM mcp_tokens WHERE id = ?').get(jti);
    expect(recorded).toBeTruthy();
    expect(JSON.stringify(recorded)).not.toContain(token);
    expect(await reads(token)).toEqual([200, 200, 200]);
    const unmanaged = await issueMcpBearerToken(options, env.AUTH_SESSION_SECRET);
    expect(await reads(unmanaged.token)).toEqual([401, 401, 401]);
    const changed = await issueMcpBearerToken(
      { ...options, readOnly: false, jti },
      env.AUTH_SESSION_SECRET
    );
    expect(await reads(changed.token)).toEqual([401, 401, 401]);
    const other = await send('POST', options);
    const { token: independent } = (await other.json()) as { token: string };
    expect((await send('DELETE', { jti }, 'stranger')).status).toBe(403);
    expect(await reads(token)).toEqual([200, 200, 200]);
    expect((await send('DELETE', { jti })).status).toBe(200);
    expect(await reads(token)).toEqual([401, 401, 401]);
    expect(await reads(independent)).toEqual([200, 200, 200]);
    now = new Date(now.getTime() + 60_000);
    expect(await reads(independent)).toEqual([401, 401, 401]);
  } finally {
    close();
  }
});
