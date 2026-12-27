import { expect, test } from 'bun:test';
import { createD1HarnessStore, createMemoryHarnessStore, ensureD1Schema } from './index';
import { createSqliteBackedD1Shim } from './d1-test-shim';

for (const backend of ['D1', 'memory']) {
  test(
    backend +
      ' keeps private contact data and secrets out of audit records without losing payment amounts or idempotency',
    async () => {
      const { d1, sqlite, close } = createSqliteBackedD1Shim();
      try {
        await ensureD1Schema(d1);
        const store = backend === 'D1' ? createD1HarnessStore(d1) : createMemoryHarnessStore();
        const phone = '15550102030';
        const seed = 'S' + 'X'.repeat(55);
        const email = 'account@pasillo.example';
        const token = 'local-test-credential';
        const event = {
          workspaceId: 'work',
          actorUserId: 'wa_' + phone,
          category: 'merchant',
          action: 'charge.created',
          targetType: 'charge',
          targetId: 'ch_435',
          idempotencyKey: 'unique',
          metadata: {
            amountCents: 1982,
            branchId: 'Main street',
            registerId: 'terminal_26',
            reason: 'personal customer note',
            details: [
              {
                recipientPhone: phone,
                nested: { apiKey: token, seed },
                text: 'Notify ' + phone + ' about ' + email,
              },
            ],
            [email]: true,
          },
        };
        const saved = await store.recordAuditEvent(event);
        expect(saved).toMatchObject({
          action: event.action,
          targetId: event.targetId,
          metadata: { amountCents: 1982 },
        });
        expect(await store.recordAuditEvent({ ...event, metadata: {} })).toEqual(saved);
        const exposed = JSON.stringify([
          saved,
          await store.listAuditEvents('work'),
          sqlite.query('select * from audit_events').all(),
        ]);
        for (const privateField of [
          phone,
          seed,
          email,
          token,
          'Main street',
          'terminal_26',
          'personal customer note',
        ])
          expect(exposed.includes(privateField)).toBe(false);
        expect(event.metadata.details[0]?.nested.apiKey).toBe(token);
      } finally {
        close();
      }
    }
  );
}
