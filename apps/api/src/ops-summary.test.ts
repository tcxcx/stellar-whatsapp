import { expect, test } from 'bun:test';
import { createSqliteHarnessStore } from '@stellar-whatsapp/db/sqlite';
import { formatLocaleMoney, getLocaleBundle } from '@stellar-whatsapp/i18n';
import { renderUiSpecToMcpAppHtml } from '@stellar-whatsapp/ui/mcp-app-html';
import { createSignedMcpApp } from './testing/mcp-client';
import { serviceClient } from './testing/service-client';

test('workspace operations inherit their own currency unless the operator specifies one', async () => {
  const store = createSqliteHarnessStore();
  try {
    const owner = await store.upsertUserByEmail('operations@example.org', 'Owner');
    const workspace = await store.createWorkspace({
      name: 'Berlin',
      ownerUserId: owner.id,
      currency: 'EUR',
    });
    const app = serviceClient({ store, liveRpc: false });
    const headers = {
      'content-type': 'application/json',
      'x-workspace-id': workspace.id,
      'x-actor-id': owner.id,
    };
    const create = (currency?: string) =>
      app.request('/v1/ops/items', {
        method: 'POST',
        headers,
        body: JSON.stringify({ kind: 'expense', title: 'Audit', amountCents: 200, currency }),
      });
    expect(await (await create()).json()).toMatchObject({ item: { currency: 'EUR' } });
    expect(await (await create('usd')).json()).toMatchObject({ item: { currency: 'USD' } });
    expect((await create('  ')).status).toBe(400);
    expect((await create('EU R')).status).toBe(400);
    expect((await create('42!')).status).toBe(400);
    expect((await create('ZZZ')).status).toBe(400);
    expect((await create('USDC')).status).toBe(400);
    const list = await app.request('/v1/ops/items', { headers });
    expect(await list.json()).toMatchObject({ count: 2 });
  } finally {
    store.close();
  }
});

test('unidentified workspace currency cannot silently produce dollar entries', async () => {
  const store = createSqliteHarnessStore();
  try {
    const owner = await store.upsertUserByEmail('operations@example.org', 'Owner');
    const workspace = await store.createWorkspace({
      name: 'Ledger',
      ownerUserId: owner.id,
      currency: 'ZZZ',
    });
    const app = serviceClient({ store, liveRpc: false });
    const res = await app.request('/v1/ops/items', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-workspace-id': workspace.id,
        'x-actor-id': owner.id,
      },
      body: JSON.stringify({ kind: 'expense', title: 'Audit', amountCents: 200 }),
    });
    expect(res.status).toBe(422);
    expect(await store.listOpsItems(workspace.id)).toEqual([]);
  } finally {
    store.close();
  }
});

test('read-only MCP App renders each currency in the ledger without a fabricated conversion', async () => {
  const store = createSqliteHarnessStore();
  try {
    const owner = await store.upsertUserByEmail('operations@example.org', 'Owner');
    const workspace = await store.createWorkspace({
      name: 'Ledger',
      ownerUserId: owner.id,
      currency: 'USD',
    });
    const items = [
      ['USD', 200],
      ['EUR', 300],
    ] as const;
    await Promise.all(
      items.map(([currency, amountCents]) =>
        store.createOpsItem({
          workspaceId: workspace.id,
          createdByUserId: owner.id,
          title: 'Audit',
          kind: 'expense',
          currency,
          amountCents,
        })
      )
    );
    const res = await createSignedMcpApp({ store }).request(
      '/mcp?read_only=true&toolsets=whatsapp',
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-workspace-id': workspace.id,
          'x-actor-id': owner.id,
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: {
            name: 'execute_read',
            arguments: { tool: 'whatsapp.get_summary', argsJson: JSON.stringify({ locale: 'es' }) },
          },
        }),
      }
    );
    const { result } = (await res.json()) as {
      result: { isError: boolean; content: [{ text: string }]; _meta?: unknown };
    };
    expect(result.isError).toBe(false);
    const report = JSON.parse(result.content[0].text);
    const { locale, messages } = getLocaleBundle('es');
    expect(report).toMatchObject({
      locale,
      currency: null,
      formattedTotal: null,
      totalAmountCents: null,
      uiSpec: {
        version: '1.0',
        blocks: [
          {
            type: 'MetricGrid',
            items: [
              { label: 'EUR', value: formatLocaleMoney(300, 'EUR', locale) },
              { label: 'USD', value: formatLocaleMoney(200, 'USD', locale) },
              { label: messages.web.pendingQueue, value: '0' },
            ],
          },
        ],
      },
    });
    expect(result).toMatchObject({ _meta: { ui: { resourceUri: 'ui://pasillo/app' } } });
    const html = renderUiSpecToMcpAppHtml(report.uiSpec, { locale });
    expect(html).toContain(formatLocaleMoney(300, 'EUR', locale));
    expect(html).toContain(formatLocaleMoney(200, 'USD', locale));
  } finally {
    store.close();
  }
});
