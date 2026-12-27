import { testMcpToken } from './testing/mcp-client';
import { test, expect } from 'bun:test';
import { createMemoryHarnessStore } from '@stellar-whatsapp/db';
import { HARNESS_SIGNATURE_HEADER, signHmacPayload } from '@stellar-whatsapp/harness';
import { createApiApp } from './app';

const secret = crypto.randomUUID();
const headers = { 'x-actor-id': 'alex', 'x-workspace-id': 'team', 'x-harness-scope': 'personal' };
test('public HTTP cannot supply its own customer, workspace, authorizations or approval challenges', async () => {
  const app = createApiApp({ store: createMemoryHarnessStore(), hmacSecret: secret });
  for (const path of [
    '/v1/ops/items',
    '/v1/audit',
    '/v1/approvals',
    '/v1/deposits?customerId=alice',
    '/v1/beneficiaries',
    '/v1/compliance/alice',
    '/v1/settlements',
    '/v1/referrals/alice',
  ]) {
    expect([path, (await app.request(path, { headers })).status]).toEqual([path, 401]);
  }
  for (const path of [
    '/v1/accounts/register',
    '/v1/onboarding/sessions',
    '/v1/approvals/intents',
    '/v1/approvals/p1/decide',
    '/v1/chat',
    '/v1/kyc/start',
    '/v1/ramp/anchors/sep24/session',
    '/v1/beneficiaries',
  ]) {
    const res = await app.request(path, {
      method: 'POST',
      headers: { ...headers, 'content-type': 'application/json' },
      body: '{}',
    });
    expect([path, res.status]).toEqual([path, 401]);
  }
});
test('service requests bind signed identity, route, search, method and body before parsing the operation', async () => {
  const app = createApiApp({ store: createMemoryHarnessStore(), hmacSecret: secret });
  const path = '/v1/ops/items?workspaceId=team';
  const signed = await signHmacPayload('', secret, undefined, {
    envelope: { method: 'GET', path, workspaceId: 'team', actorId: 'alex', scope: 'personal' },
  });
  const h = { ...headers, [HARNESS_SIGNATURE_HEADER]: signed.header };
  expect((await app.request(path, { headers: h })).status).toBe(200);
  for (const url of ['/v1/audit?workspaceId=team', '/v1/ops/items?workspaceId=other'])
    expect((await app.request(url, { headers: h })).status).toBe(401);
  expect((await app.request(path, { headers: { ...h, 'x-actor-id': 'pat' } })).status).toBe(401);
  expect((await app.request(path, { method: 'POST', body: '{}', headers: h })).status).toBe(401);
});
test('a scoped non-wallet bearer cannot read wallet insights', async () => {
  const store = createMemoryHarnessStore();
  await store.createWorkspace({ id: 'team', name: 'Team', ownerUserId: 'alex' });
  const app = createApiApp({ store, authSessionSecret: secret });
  const token = await testMcpToken(
    store,
    { workspaceId: 'team', sub: 'alex', scope: 'personal', readOnly: true, toolsets: ['memory'] },
    secret
  );
  const res = await app.request('/v1/wallet/insights', {
    headers: { authorization: 'Bearer ' + token.token },
  });
  expect(res.status).toBe(403);
});

test('signed requests also require a scoped principal and cannot create generic approvals for wallet instructions', async () => {
  const store = createMemoryHarnessStore();
  const app = createApiApp({ store, hmacSecret: secret });
  const call = async (path: string, body?: string, owner?: Record<string, string>) => {
    const data = new Request('https://wallet.example' + path, {
      method: body ? 'POST' : 'GET',
      body,
      headers: { ...owner, 'content-type': 'application/json' },
    });
    const { signServiceRequest } = await import('./service-auth');
    return app.fetch(await signServiceRequest(data, secret));
  };
  expect((await call('/v1/ops/items')).status).toBe(400);
  expect((await call('/v1/ops/items?workspaceId=another', undefined, headers)).status).toBe(403);
  const stage = await store.stageApproval({
    workspaceId: 'team',
    createdByUserId: 'alex',
    actionType: 'whatsapp.execute_transfer',
    amountCents: 1000,
    currency: 'USD',
    payload: {},
    summary: 'Send',
    sourceChannel: 'whatsapp',
  });
  expect(
    (
      await call(
        '/v1/approvals/' + stage.id + '/intent',
        JSON.stringify({ channel: 'whatsapp' }),
        headers
      )
    ).status
  ).toBe(409);
  expect(
    (
      await call(
        '/v1/approvals/' + stage.id + '/decide',
        JSON.stringify({ decision: 'approved' }),
        headers
      )
    ).status
  ).toBe(409);
  expect((await store.getPendingApproval(stage.id))?.status).toBe('pending');
});
