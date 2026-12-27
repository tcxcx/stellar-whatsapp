import { describe, expect, test } from 'bun:test';
import { createMemoryHarnessStore } from '@stellar-whatsapp/db';
import { createSqliteHarnessStore } from '@stellar-whatsapp/db/sqlite';
import { executeCanonicalTool } from './tool-executor';

async function summarize(items: [string, number][], currency = 'USD') {
  const store = createSqliteHarnessStore();
  try {
    const user = await store.upsertUserByEmail('summary@example.org', 'Summary owner');
    const workspace = await store.createWorkspace({
      name: 'Ledger',
      ownerUserId: user.id,
      currency,
    });
    const insert = store.d1.prepare(
      "INSERT INTO ops_items (id, workspace_id, created_by_user_id, kind, title, amount_cents, currency, created_at, updated_at) VALUES (?, ?, ?, 'expense', 'Payment', ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)"
    );
    await store.d1.batch(
      items.map(([code, amountCents]) =>
        insert.bind(crypto.randomUUID(), workspace.id, user.id, amountCents, code)
      )
    );
    return await executeCanonicalTool(
      {
        store,
        workspaceId: workspace.id,
        actorId: user.id,
        scope: 'workspace',
        channel: 'mcp',
        readOnly: true,
      },
      'whatsapp.get_summary'
    );
  } finally {
    store.close();
  }
}

describe('workspace currency totals', () => {
  test('direct storage requires a real currency and never guesses USD', async () => {
    const sqlite = createSqliteHarnessStore();
    try {
      await Promise.all(
        [sqlite, createMemoryHarnessStore()].map(async (store) => {
          const user = await store.upsertUserByEmail('summary@example.org', 'Owner');
          const workspace = await store.createWorkspace({
            name: 'Madrid',
            ownerUserId: user.id,
            currency: 'EUR',
          });
          const item = {
            workspaceId: workspace.id,
            createdByUserId: user.id,
            kind: 'expense',
            title: 'Payment',
            amountCents: 300,
          };
          await Promise.all(
            ['', 'ZZZ', 'USDC'].map((currency) =>
              expect(store.createOpsItem({ ...item, currency })).rejects.toThrow()
            )
          );
          expect(await store.listOpsItems(workspace.id)).toEqual([]);
          expect(await store.createOpsItem({ ...item, currency: 'eur' })).toMatchObject({
            currency: 'EUR',
          });
        })
      );
    } finally {
      sqlite.close();
    }
  });
  test('keeps exact zero totals and derives the amount currency from actual entries', async () => {
    expect(await summarize([], 'GBP')).toMatchObject({
      currency: 'GBP',
      mixedCurrencies: false,
      totalAmountCents: 0,
      formattedTotal: '£0.00 GBP',
      byCurrency: [],
    });
    expect(
      await summarize([
        ['eur', 150],
        ['EUR', 0],
        ['EUR', 50],
      ])
    ).toMatchObject({
      currency: 'EUR',
      workspaceCurrency: 'USD',
      mixedCurrencies: false,
      formattedTotal: '€2.00 EUR',
      totalAmountCents: 200,
      byCurrency: [{ currency: 'EUR', count: 3, totalAmountCents: 200 }],
    });
  });

  test('refuses to display a rounded or unlabelled total from invalid records', async () => {
    const invalid = [
      [
        ['USD', Number.MAX_SAFE_INTEGER],
        ['USD', 1],
      ],
      [['USD', Number.MAX_SAFE_INTEGER]],
      [[' ', 350]],
      [['ZZZ', 350]],
      [['USD', 0.25]],
    ] satisfies [string, number][][];
    await Promise.all(
      invalid.map((items) =>
        expect(summarize(items)).rejects.toMatchObject({
          status: 422,
          code: 'INVALID_OPERATION_TOTAL',
        })
      )
    );
  });

  test('separates currencies without valuing EUR as USD', async () => {
    expect(
      await summarize([
        ['USD', 200],
        ['EUR', 300],
      ])
    ).toMatchObject({
      itemCount: 2,
      draftCount: 2,
      currency: null,
      mixedCurrencies: true,
      workspaceCurrency: 'USD',
      totalAmountCents: null,
      formattedTotal: null,
      byCurrency: [
        { currency: 'EUR', count: 1, totalAmountCents: 300 },
        { currency: 'USD', count: 1, totalAmountCents: 200 },
      ],
    });
  });
});
