import { test, expect } from 'bun:test';
import { createMemoryHarnessStore } from './index';
import { createSqliteHarnessStore } from './sqlite-store';

for (const [mode, create] of [
  ['memory', createMemoryHarnessStore],
  ['D1', createSqliteHarnessStore],
] as const) {
  test(
    mode +
      ' keeps receipt consent on the verified identity and never reopens it on late messages or a relink',
    async () => {
      const store = create();
      const base = {
        channel: 'whatsapp' as const,
        externalUserId: '15550101010',
        workspaceId: 'one',
        userId: 'customer',
        setActive: true,
      };
      const identity = await store.linkChannelIdentity(base);
      expect(identity.receiptOptIn).toBe(false);
      const owner = { id: identity.id, userId: identity.userId, workspaceId: identity.workspaceId };
      const first = '2026-10-01T09:00:00.000Z',
        second = '2026-10-01T09:00:10.000Z',
        third = '2026-10-02T08:00:10.000Z';
      const on = { ...owner, action: 'enable' as const, source: 'wallet' as const, at: first };
      expect(await store.updateWhatsAppNotices({ ...on, userId: 'someone_else' })).toBeNull();
      expect(
        await store.updateWhatsAppNotices({ ...on, workspaceId: 'somewhere_else' })
      ).toBeNull();
      expect(await store.updateWhatsAppNotices(on)).toMatchObject({
        receiptOptIn: true,
        receiptChoiceSource: 'wallet',
        lastInboundAt: null,
      });
      await store.updateWhatsAppNotices({
        ...owner,
        action: 'stop',
        source: 'whatsapp',
        at: second,
      });
      await store.updateWhatsAppNotices({
        ...owner,
        action: 'inbound',
        source: 'whatsapp',
        at: third,
      });
      await store.updateWhatsAppNotices({ ...on, source: 'whatsapp' });
      await store.updateWhatsAppNotices({ ...on, source: 'whatsapp', at: second });
      expect(await store.getActiveChannelIdentity('whatsapp', base.externalUserId)).toMatchObject({
        receiptOptIn: false,
        lastInboundAt: third,
        receiptChoiceAt: second,
        optedOutAt: second,
      });
      await store.updateWhatsAppNotices({ ...on, at: third });
      expect(await store.linkChannelIdentity(base)).toMatchObject({
        receiptOptIn: true,
        optedOutAt: null,
      });
      expect(await store.linkChannelIdentity({ ...base, userId: 'different' })).toMatchObject({
        receiptOptIn: false,
        lastInboundAt: null,
        receiptChoiceAt: null,
      });
      expect(await store.updateWhatsAppNotices(on)).toBeNull();
      if ('close' in store && typeof store.close === 'function') store.close();
    }
  );
}
