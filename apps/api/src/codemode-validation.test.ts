import { createMemoryHarnessStore, DEMO_USER_ID, DEMO_WORKSPACE_ID } from '@stellar-whatsapp/db';
import { createHarnessClient } from '@stellar-whatsapp/harness';
import { expect, test } from 'bun:test';
import { createApiApp } from './app';
import { signServiceRequest } from './service-auth';
import { serviceClient } from './testing/service-client';

const list = 'wallet.list_beneficiaries';
const save = {
  tool: 'wallet.save_beneficiary',
  args: { fullName: 'Code Mode Example', countryCode: 'EC', payoutMethod: 'cash_pickup' },
};

test('signed Code Mode rejects malformed input before any writes and preserves read-only search', async () => {
  const store = createMemoryHarnessStore();
  await store.seedDemoWorkspace();
  const secret = crypto.randomUUID();
  const app = createApiApp({ store, hmacSecret: secret, liveRpc: false });
  const origin = 'https://api.example';
  const request = async (operation: string, payload: unknown) => {
    const req = new Request(origin + '/internal/codemode/' + operation, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-workspace-id': DEMO_WORKSPACE_ID,
        'x-actor-id': DEMO_USER_ID,
        'x-harness-scope': 'workspace',
      },
      body: JSON.stringify(payload),
    });
    return app.fetch(await signServiceRequest(req, secret, new Date()));
  };
  const typo = { tool: list, args: { limt: 1 } };
  const invalid = await request('execute', typo);
  expect(invalid.status).toBe(400);
  expect(await invalid.json()).toMatchObject({
    error: { code: 'UNKNOWN_KEY', suggestions: { limt: 'limit' } },
  });
  const malformed = await request('execute-batch', { calls: [save, typo] });
  expect(malformed.status).toBe(400);
  expect(await malformed.json()).toMatchObject({
    error: { code: 'UNKNOWN_KEY', index: 1, suggestions: { limt: 'limit' } },
  });
  const long = { tool: list, args: { query: 'x'.repeat(65_536) } };
  expect(await (await request('execute-batch', { calls: [long, long] })).json()).toMatchObject({
    error: { code: 'PAYLOAD_TOO_LARGE' },
  });
  expect((await request('execute', { ...save, read_only: true })).status).toBe(400);
  expect((await request('search', { toolsets: ['other'] })).status).toBe(400);
  expect((await request('search', { toolsets: [] })).status).toBe(400);
  const client = createHarnessClient({
    codemodeBaseUrl: origin,
    hmacSecret: secret,
    workspaceId: DEMO_WORKSPACE_ID,
    actorId: DEMO_USER_ID,
    scope: 'workspace',
    fetchImpl: Object.assign(
      async (url: RequestInfo | URL, init?: RequestInit) => app.fetch(new Request(url, init)),
      { preconnect: () => {} }
    ),
  });
  const query = { tool: list, args: { query: save.args.fullName }, readOnly: true };
  expect(await client.executeTool(query)).toMatchObject({ count: 0 });
  const { tools } = await client.searchTools<{ tools: { name: string }[] }>({
    query: '',
    readOnly: true,
    toolsets: ['wallet'],
    limit: 100,
    includeTypes: true,
  });
  const names = tools.map((tool) => tool.name);
  expect(names).toContain(list);
  expect(names).not.toContain(save.tool);
  expect(names.every((name) => name.startsWith('wallet.'))).toBe(true);
  expect(await client.executeBatch({ calls: [save] })).toMatchObject({ results: [{ ok: true }] });
  expect(await client.executeTool(query)).toMatchObject({ count: 1 });
});

test('Desk chat does not widen unrecognized search scopes or accept malformed calls', async () => {
  const store = createMemoryHarnessStore();
  await store.seedDemoWorkspace();
  const app = serviceClient({
    store,
    liveRpc: false,
    runTurn: async ({ codemodeBackend }) => {
      const backend = codemodeBackend!;
      await expect(backend.search!({ query: '', toolsets: ['other'] })).rejects.toMatchObject({
        status: 400,
      });
      await expect(
        backend.execute!({ tool: list, args: { query: '🌐'.repeat(16_385) }, readOnly: false })
      ).rejects.toMatchObject({ code: 'STRING_TOO_LARGE' });
      await expect(
        backend.execute!({ tool: list, args: { limt: 1 }, readOnly: false })
      ).rejects.toMatchObject({ code: 'UNKNOWN_KEY', details: { suggestions: { limt: 'limit' } } });
      await expect(backend.execute!({ ...save, readOnly: false })).rejects.toMatchObject({
        code: 'READ_ONLY_BLOCKED',
      });
      return { text: 'Listo', toolCalls: [] };
    },
  });
  const response = await app.request('/v1/chat', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ message: 'Beneficiarios', channel: 'web', readOnly: true }),
  });
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ text: 'Listo' });
});
