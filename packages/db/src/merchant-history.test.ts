import { expect, test } from 'bun:test';
import { createMemoryHarnessStore, type HarnessStore } from './index';
import { createSqliteHarnessStore } from './sqlite-store';

const owner = { workspaceId: 'shop', merchantCustomerId: 'seller' };

for (const [implementation, create] of [
  ['memory', createMemoryHarnessStore],
  ['SQLite-backed D1', createSqliteHarnessStore],
] as const) {
  test(`merchant history on ${implementation} pages tied timestamps and searches only matching owner rows`, async () => {
    const store: HarnessStore & { close?(): void } = create();
    try {
      const at = '2026-11-14T12:00:00.000Z';
      const charge = {
        ...owner,
        mode: 'static_qr',
        concept: 'Café 10%_off',
        stellarUri: '',
        payUrl: '/pay',
        createdAt: at,
      } as const;
      await store.createMerchantCharge({
        ...charge,
        id: 'mchg_a',
        createdAt: '2026-11-01T12:00:00.000Z',
      });
      await store.createMerchantCharge({ ...charge, id: 'mchg_b' });
      await store.createMerchantCharge({ ...charge, id: 'mchg_c', concept: 'Café 100 off' });
      await store.createMerchantCharge({ ...charge, id: 'mchg_d', merchantCustomerId: 'neighbor' });
      await store.createMerchantCharge({ ...charge, id: 'mchg_e', workspaceId: 'elsewhere' });
      const scope = { merchantCustomerId: owner.merchantCustomerId, limit: 1 };
      const [first] = await store.listMerchantCharges(owner.workspaceId, scope);
      expect(first?.id).toBe('mchg_c');
      await store.createMerchantCharge({ ...charge, id: 'mchg_z', concept: 'عسل' });
      await store.cancelMerchantChargeAtomic('mchg_c', '2026-11-16T23:59:59.000Z');
      const [next] = await store.listMerchantCharges(owner.workspaceId, { ...scope, after: first });
      expect(next?.id).toBe('mchg_b');
      const [last] = await store.listMerchantCharges(owner.workspaceId, { ...scope, after: next });
      expect(last?.id).toBe('mchg_a');
      expect(await store.listMerchantCharges(owner.workspaceId, { ...scope, after: last })).toEqual(
        []
      );
      const search = async (text: string) =>
        (
          await store.listMerchantCharges(owner.workspaceId, { ...scope, search: text, limit: 10 })
        ).map((row) => row.id);
      expect(await search('CAFÉ 10%_')).toEqual(['mchg_b', 'mchg_a']);
      await store.createMerchantCharge({ ...charge, id: 'mchg_fruta', concept: 'MAÇÃ [*?]' });
      expect(await search('maçã [*?]')).toEqual(['mchg_fruta']);
      expect(await search('Caf?')).toEqual([]);
      expect(await search('*')).toEqual(['mchg_fruta']);
      expect(await search('عسل')).toEqual(['mchg_z']);
      expect(await search('mchg_c')).toEqual(['mchg_c']);
      expect(await search('mchg_e')).toEqual([]);
    } finally {
      store.close?.();
    }
  });
}
