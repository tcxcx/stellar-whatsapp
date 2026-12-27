import { expect, test } from 'bun:test';
import { createD1HarnessStore, ensureD1Schema } from './d1-store';
import { createSqliteBackedD1Shim } from './d1-test-shim';
import { createMemoryHarnessStore } from './memory-store';
import { createSqliteHarnessStore } from './sqlite-store';

test.each(['memory', 'sqlite', 'd1'] as const)(
  '%s persists a receipt once per actor and status',
  async (kind) => {
    const fixture = kind === 'd1' ? createSqliteBackedD1Shim() : null;
    const sqlite = kind === 'sqlite' ? createSqliteHarnessStore() : null;
    try {
      if (fixture) await ensureD1Schema(fixture.d1);
      const store = fixture
        ? createD1HarnessStore(fixture.d1)
        : (sqlite ?? createMemoryHarnessStore());
      const worker = fixture ? createD1HarnessStore(fixture.d1) : store;
      const event = {
        workspaceId: 'private-1',
        actorUserId: 'alice',
        category: 'wallet_approval',
        action: 'approval.cctp_convert.approved',
        targetType: 'wallet_approval_session',
        targetId: 'approval-1',
        idempotencyKey: 'conv-1',
        metadata: { receipt: 'first' },
      };
      const [a, b] = await Promise.all([
        store.recordAuditEvent(event),
        worker.recordAuditEvent(event),
      ]);
      expect(a).toEqual(b);
      expect(a.id).not.toContain('conv-1');
      expect(await worker.recordAuditEvent({ ...event, metadata: { receipt: 'replay' } })).toEqual(
        a
      );
      expect(await store.listAuditEvents('private-1')).toEqual([a]);
      const reversed = await store.recordAuditEvent({
        ...event,
        action: 'approval.cctp_convert.reversed',
      });
      const peer = await worker.recordAuditEvent({ ...event, actorUserId: 'bob' });
      const elsewhere = await worker.recordAuditEvent({ ...event, workspaceId: 'private-2' });
      expect(new Set([a.id, reversed.id, peer.id, elsewhere.id]).size).toBe(4);
      expect(await store.listAuditEvents('private-2')).toEqual([elsewhere]);
      await worker.recordAuditEvent({ ...event, idempotencyKey: undefined });
      await worker.recordAuditEvent({ ...event, idempotencyKey: undefined });
      expect(await store.listAuditEvents('private-1')).toHaveLength(5);
    } finally {
      fixture?.close();
      sqlite?.close();
    }
  }
);
