import { Database } from 'bun:sqlite';
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { createSqliteBackedD1Shim } from './d1-test-shim';
import {
  createD1HarnessStore,
  createMemoryHarnessStore,
  ensureD1Schema,
  type HarnessStore,
  type UpsertWalletCashflowEventInput,
} from './index';
import { createSqliteHarnessStore } from './sqlite-store';

const direct = {
  customerId: 'payer',
  workspaceId: 'shop',
  network: 'arc-testnet',
  txHash: '0x' + 'ab'.repeat(32),
  direction: 'outflow',
  kind: 'spending_outflow',
  category: 'merchant_pos',
  provenance: 'merchant_pos',
  referenceId: 'order',
  asset: 'USDC',
  amountMinor: '1000000',
  amountDisplayCents: 100,
  amountUsdCents: 100,
  fxRateMicros: 1_000_000,
  fxSource: 'identity_usd',
  counterpartyAddress: '0x' + 'AA'.repeat(20),
  occurredAtMs: Date.parse('2026-12-26T10:00:00Z'),
} as const satisfies UpsertWalletCashflowEventInput;

const indexed = {
  ...direct,
  provenance: 'goldsky_webhook',
  category: 'other',
  referenceId: null,
  logIndex: 4,
  blockOrLedger: 500,
  counterpartyAddress: direct.counterpartyAddress.toLowerCase(),
} as const satisfies UpsertWalletCashflowEventInput;

const window = { customerId: direct.customerId, fromMs: 0, toMs: direct.occurredAtMs + 1000 };
const removal = {
  network: indexed.network,
  txHash: indexed.txHash,
  logIndex: indexed.logIndex,
  blockOrLedger: indexed.blockOrLedger,
  reorgedAtIso: '2026-12-26T10:00:30Z',
};

const migration = (name: string) =>
  Bun.file(new URL(`../migrations/${name}.sql`, import.meta.url)).text();

test('migration protects previously reversed records without changing active movements', async () => {
  using database = new Database(':memory:');
  database.exec(await migration('0009_wallet_cashflow_insights'));
  const insert = database.prepare(`INSERT INTO wallet_cashflow_events (
    id, customer_id, workspace_id, network, tx_hash, log_index, block_or_ledger,
    direction, kind, provenance, asset, amount_minor, amount_display_cents,
    occurred_at_ms, reorged_at, created_at, updated_at
  ) VALUES (?, ?, 'shop', 'arc-testnet', ?, ?, 500, 'outflow', 'spending_outflow',
    'goldsky_webhook', 'USDC', '1000000', 100, ?, ?, '2026-12-26', '2026-12-26')`);
  insert.run('active', 'payer', direct.txHash, 3, direct.occurredAtMs, null);
  insert.run('removed', 'payer', direct.txHash, 4, direct.occurredAtMs, removal.reorgedAtIso);
  database.exec(await migration('0011_wallet_cashflow_removals'));
  expect(
    database
      .query('SELECT id, block_hash FROM wallet_cashflow_events WHERE reorged_at IS NULL')
      .all()
  ).toEqual([{ id: 'active', block_hash: null }]);
  expect(
    database.query('SELECT tx_hash, log_index, block_or_ledger FROM wallet_cashflow_removals').all()
  ).toEqual([{ tx_hash: direct.txHash, log_index: 4, block_or_ledger: 500 }]);
});

for (const implementation of ['memory', 'sqlite', 'd1'] as const) {
  describe(`wallet ledger on ${implementation}`, () => {
    let store: HarnessStore & { close?(): void };
    beforeEach(async () => {
      if (implementation === 'memory') {
        store = createMemoryHarnessStore();
      } else if (implementation === 'sqlite') {
        store = createSqliteHarnessStore();
      } else {
        const { d1, close } = createSqliteBackedD1Shim();
        await ensureD1Schema(d1);
        store = { ...createD1HarnessStore(d1), close };
      }
    });
    afterEach(() => store.close?.());

    test('savings history discovers confirmed vaults once and forgets a removed receipt', async () => {
      const receipt = {
        ...indexed,
        network: 'stellar-testnet',
        counterpartyAddress: 'C' + 'A'.repeat(55),
        kind: 'savings_deposit',
        category: 'savings',
        provenance: 'yield_vault',
        txHash: 'ab'.repeat(32),
      } as const;
      const { workspaceId, customerId, network } = receipt;
      await store.upsertWalletCashflowEvent(receipt);
      await store.upsertWalletCashflowEvent(receipt);
      expect(await store.listSavingsDepositVaults({ workspaceId, customerId, network })).toEqual([
        receipt.counterpartyAddress,
      ]);
      expect(
        await store.listSavingsDepositVaults({ workspaceId: 'other', customerId, network })
      ).toEqual([]);
      expect(
        await store.listSavingsDepositVaults({
          workspaceId,
          customerId,
          network: 'stellar-mainnet',
        })
      ).toEqual([]);
      await store.tombstoneWalletCashflowEvents({ ...removal, network, txHash: receipt.txHash });
      expect(await store.listSavingsDepositVaults({ workspaceId, customerId, network })).toEqual(
        []
      );
    });

    test('a confirmed protocol receipt can bind an observed log without moving its posting time', async () => {
      const chain = await store.upsertWalletCashflowEvent(indexed);
      const receipt = {
        ...direct,
        logIndex: indexed.logIndex,
        blockOrLedger: indexed.blockOrLedger,
        occurredAtMs: indexed.occurredAtMs + 10,
      };
      await store.upsertWalletCashflowEvent(receipt);
      await store.upsertWalletCashflowEvent({
        ...indexed,
        occurredAtMs: indexed.occurredAtMs + 500,
      });
      expect(await store.listWalletCashflowEvents(window)).toMatchObject([
        {
          id: chain.record.id,
          logIndex: indexed.logIndex,
          provenance: direct.provenance,
          category: direct.category,
          referenceId: direct.referenceId,
          occurredAtMs: indexed.occurredAtMs,
        },
      ]);
    });

    test('a replacement can change a removed transfer amount without accepting stale evidence', async () => {
      const first = {
        ...indexed,
        direction: 'inflow',
        kind: 'income_inflow',
        blockHash: '0x' + '11'.repeat(32),
      } as const;
      const replacement = {
        ...first,
        blockHash: '0x' + '22'.repeat(32),
        amountMinor: '1250000',
        amountDisplayCents: 125,
        amountUsdCents: 125,
        occurredAtMs: first.occurredAtMs + 250,
      };
      await store.upsertWalletCashflowEvent(first);
      await store.tombstoneWalletCashflowEvents({ ...removal, blockHash: first.blockHash });
      expect(await store.isWalletCashflowRemoved(replacement)).toBe(false);
      await store.upsertWalletCashflowEvent(replacement);
      await store.upsertWalletCashflowEvent(first);
      expect(await store.listWalletCashflowEvents(window)).toMatchObject([replacement]);
    });

    test('only a removed log can be reassigned and its old protocol data stays behind', async () => {
      const first = {
        ...indexed,
        ...direct,
        blockHash: '0x' + '11'.repeat(32),
        counterpartyLabel: 'Seller',
      };
      const replacement = {
        ...indexed,
        blockHash: '0x' + '22'.repeat(32),
        asset: 'EURC',
        currency: 'EUR',
        amountUsdCents: null,
        fxRateMicros: null,
        fxSource: 'unquoted' as const,
        counterpartyAddress: '0x' + 'cc'.repeat(20),
        counterpartyLabel: null,
      };
      const original = await store.upsertWalletCashflowEvent(first);
      await expect(store.upsertWalletCashflowEvent(replacement)).rejects.toThrow();
      expect(await store.listWalletCashflowEvents(window)).toEqual([original.record]);
      await store.tombstoneWalletCashflowEvents({ ...removal, blockHash: first.blockHash });
      await expect(
        store.upsertWalletCashflowEvent({ ...replacement, workspaceId: 'other' })
      ).rejects.toThrow();
      await expect(
        store.upsertWalletCashflowEvent({ ...first, workspaceId: 'other' })
      ).rejects.toThrow();
      await store.upsertWalletCashflowEvent(replacement);
      await store.upsertWalletCashflowEvent(first);
      await store.upsertWalletCashflowEvent({ ...first, blockOrLedger: 499 });
      expect(await store.listWalletCashflowEvents(window)).toMatchObject([
        { ...replacement, id: original.record.id },
      ]);
    });

    test('a new inclusion without a block hash cannot inherit a discarded hash', async () => {
      const first = { ...indexed, blockHash: '0x' + '11'.repeat(32) };
      await store.upsertWalletCashflowEvent(first);
      await store.tombstoneWalletCashflowEvents({ ...removal, blockHash: first.blockHash });
      await store.upsertWalletCashflowEvent({ ...indexed, blockOrLedger: 501 });
      expect(await store.listWalletCashflowEvents(window)).toMatchObject([
        { blockOrLedger: 501, blockHash: null },
      ]);
      expect(
        await store.tombstoneWalletCashflowEvents({
          ...removal,
          blockOrLedger: 501,
          blockHash: '0x' + '22'.repeat(32),
        })
      ).toBe(1);
    });

    test('an indexed mint replacing a transfer cannot inherit a seller or refund', async () => {
      const first = {
        ...indexed,
        ...direct,
        direction: 'inflow',
        kind: 'refund_inflow',
        blockHash: '0x' + '11'.repeat(32),
        counterpartyLabel: 'Seller',
      } as const;
      await store.upsertWalletCashflowEvent(first);
      await store.tombstoneWalletCashflowEvents({ ...removal, blockHash: first.blockHash });
      const replacement = {
        ...indexed,
        direction: 'inflow',
        kind: 'income_inflow',
        blockHash: '0x' + '22'.repeat(32),
        counterpartyAddress: null,
        counterpartyLabel: null,
      } as const;
      await store.upsertWalletCashflowEvent(replacement);
      await store.upsertWalletCashflowEvent({
        ...direct,
        direction: 'inflow',
        kind: 'refund_inflow',
        blockHash: first.blockHash,
        blockOrLedger: first.blockOrLedger,
        counterpartyLabel: first.counterpartyLabel,
      });
      expect(await store.listWalletCashflowEvents(window)).toMatchObject([replacement]);
    });

    test('replaying an older log cannot promote an unindexed receipt over the replacement', async () => {
      const first = { ...indexed, blockHash: '0x' + '11'.repeat(32) };
      const replacement = {
        ...indexed,
        blockHash: '0x' + '22'.repeat(32),
        counterpartyAddress: '0x' + 'bb'.repeat(20),
      };
      await store.upsertWalletCashflowEvent(direct);
      await store.tombstoneWalletCashflowEvents({ ...removal, blockHash: first.blockHash });
      await store.upsertWalletCashflowEvent(replacement);
      await store.upsertWalletCashflowEvent(first);
      expect(await store.listWalletCashflowEvents(window)).toMatchObject([replacement]);
    });

    test('an older indexed replay cannot undo a later confirmed direct receipt', async () => {
      const first = { ...indexed, blockHash: '0x' + '11'.repeat(32) };
      const receipt = { ...direct, blockOrLedger: 501, blockHash: '0x' + '22'.repeat(32) };
      await store.tombstoneWalletCashflowEvents({ ...removal, blockHash: first.blockHash });
      await store.upsertWalletCashflowEvent(receipt);
      await store.upsertWalletCashflowEvent(first);
      expect(await store.listWalletCashflowEvents(window)).toMatchObject([
        { ...receipt, logIndex: -1 },
      ]);
      await store.upsertWalletCashflowEvent({
        ...indexed,
        blockOrLedger: receipt.blockOrLedger,
        blockHash: receipt.blockHash,
      });
      expect(await store.listWalletCashflowEvents(window)).toMatchObject([
        { ...receipt, logIndex: indexed.logIndex },
      ]);
    });

    test('retrying a removal that inferred its height cannot remove a later inclusion', async () => {
      const inferred = { ...removal, blockOrLedger: null };
      const replacement = { ...indexed, blockOrLedger: 501 };
      await store.upsertWalletCashflowEvent(indexed);
      expect(await store.tombstoneWalletCashflowEvents(inferred)).toBe(1);
      await store.upsertWalletCashflowEvent(replacement);
      expect(await store.tombstoneWalletCashflowEvents(inferred)).toBe(0);
      expect(await store.isWalletCashflowRemoved(replacement)).toBe(false);
      expect(await store.listWalletCashflowEvents(window)).toMatchObject([replacement]);
      expect(await store.tombstoneWalletCashflowEvents({ ...removal, blockOrLedger: 501 })).toBe(1);
    });

    test('a discarded delivery lease cannot acknowledge a replacement credit', async () => {
      const first = {
        ...indexed,
        blockHash: '0x' + '11'.repeat(32),
        direction: 'inflow',
        kind: 'income_inflow',
        currency: 'USD',
        senderAddress: indexed.counterpartyAddress,
        source: 'goldsky_webhook',
      } as const;
      await store.upsertWalletCashflowEvent(first);
      const old = (await store.recordInboundDepositIfNew(first)).record;
      expect(await store.claimInboundDepositNotification(old.id, 'lease-1')).toBe(true);
      await store.tombstoneWalletCashflowEvents({ ...removal, blockHash: first.blockHash });
      const replacement = {
        ...first,
        blockHash: '0x' + '22'.repeat(32),
        amountMinor: '1250000',
        amountDisplayCents: 125,
        amountUsdCents: 125,
      };
      await store.upsertWalletCashflowEvent(replacement);
      const results = await Promise.all([
        store.recordInboundDepositIfNew(replacement),
        store.recordInboundDepositIfNew(replacement),
      ]);
      expect(results.filter((result) => result.created)).toHaveLength(1);
      const current = results[0]!.record;
      expect(current.id).not.toBe(old.id);
      expect(await store.claimInboundDepositNotification(current.id, 'lease-2')).toBe(true);
      expect(
        await store.markInboundDepositNotified(old.id, {
          leaseMarker: 'lease-1',
          notifiedAt: removal.reorgedAtIso,
          whatsappMessageId: 'old',
        })
      ).toBeNull();
      await store.markInboundDepositNotified(current.id, {
        leaseMarker: 'lease-2',
        notifiedAt: removal.reorgedAtIso,
        whatsappMessageId: 'current',
      });
      expect(await store.listInboundDeposits(first.customerId)).toMatchObject([
        { amountMinor: '1250000', whatsappMessageId: 'current' },
      ]);
    });

    test('replacement block at the same height survives retry of the discarded block', async () => {
      const first = { ...indexed, blockHash: '0x' + '11'.repeat(32) };
      const replacement = { ...indexed, blockHash: '0x' + '22'.repeat(32) };
      const removed = { ...removal, blockHash: first.blockHash };
      await store.upsertWalletCashflowEvent(first);
      await store.tombstoneWalletCashflowEvents(removed);
      expect(await store.isWalletCashflowRemoved(first)).toBe(true);
      expect(await store.isWalletCashflowRemoved(replacement)).toBe(false);
      await store.upsertWalletCashflowEvent(replacement);
      await store.upsertWalletCashflowEvent(first);
      expect(await store.tombstoneWalletCashflowEvents(removed)).toBe(0);
      expect((await store.listWalletCashflowEvents(window)).map((e) => e.blockHash)).toEqual([
        replacement.blockHash,
      ]);
    });

    test('an unversioned removal blocks a delayed direct or indexed replay for both owners', async () => {
      const recipient = {
        ...indexed,
        customerId: 'recipient',
        direction: 'inflow',
        kind: 'income_inflow',
      } as const;
      const unversioned = { ...removal, blockOrLedger: null };
      await store.tombstoneWalletCashflowEvents(unversioned);
      await store.upsertWalletCashflowEvent(direct);
      await store.upsertWalletCashflowEvent(recipient);
      expect(await store.listWalletCashflowOwners(removal)).toEqual(['payer', 'recipient']);
      await store.upsertWalletCashflowEvent(indexed);
      expect(await store.listWalletCashflowEvents(window)).toEqual([]);
      expect(await store.listWalletCashflowEvents({ ...window, customerId: 'recipient' })).toEqual(
        []
      );
      await store.upsertWalletCashflowEvent({ ...indexed, logIndex: 5 });
      expect((await store.listWalletCashflowEvents(window)).map((e) => e.logIndex)).toEqual([5]);
      expect(await store.listWalletCashflowByTransaction(removal)).toEqual([]);
      expect(
        (
          await store.listWalletCashflowByTransaction({
            ...removal,
            customerId: 'recipient',
            includeReorged: true,
          })
        ).map((e) => e.customerId)
      ).toEqual(['recipient']);
      expect(
        (
          await store.listWalletCashflowByTransaction({
            network: indexed.network,
            txHash: indexed.txHash.toUpperCase(),
          })
        ).map((e) => e.logIndex)
      ).toEqual([5]);
    });

    test('keyset pages break timestamp ties and stay in the requested workspace', async () => {
      await Promise.all(
        ['aaa', 'bbb', 'ccc', 'ddd', 'eee'].map((id, i) =>
          store.upsertWalletCashflowEvent({
            ...indexed,
            id,
            logIndex: i,
            workspaceId: i === 3 ? 'other' : direct.workspaceId,
            occurredAtMs: indexed.occurredAtMs + (i === 0 ? 1 : 0),
          })
        )
      );
      const query = {
        ...window,
        workspaceId: direct.workspaceId,
        order: 'desc',
        limit: 2,
      } as const;
      const first = await store.listWalletCashflowEvents(query);
      expect(first.map((row) => row.id)).toEqual(['aaa', 'eee']);
      const second = await store.listWalletCashflowEvents({ ...query, after: first.at(-1) });
      expect(second.map((row) => row.id)).toEqual(['ccc', 'bbb']);
      expect(await store.listWalletCashflowEvents({ ...query, after: second.at(-1) })).toEqual([]);
    });

    test('one address on two networks resolves to the correct customer', async () => {
      await Promise.all(
        ['testnet', 'mainnet'].map((env) =>
          store.upsertCustomerWallet({
            workspaceId: 'shop',
            customerId: env,
            displayName: null,
            whatsappUserId: null,
            stellarAddress: 'G' + 'A'.repeat(55),
            stellarNetwork: 'stellar-' + env,
            stellarDeployed: true,
            arcAddress: direct.counterpartyAddress,
            arcNetwork: 'arc-' + env,
            arcDeployed: true,
            passkeyCredentialId: env,
            passkeyPublicKeySpki: env,
            passkeyRpId: env,
            passkeyCounter: 0,
            holdings: [],
          })
        )
      );
      expect(
        (await store.getCustomerWalletByAddress(indexed.counterpartyAddress, 'arc-mainnet'))
          ?.customerId
      ).toBe('mainnet');
      expect(
        (await store.getCustomerWalletByAddress('G' + 'A'.repeat(55), 'stellar-testnet'))
          ?.customerId
      ).toBe('testnet');
      expect(
        await store.getCustomerWalletByAddress(indexed.counterpartyAddress, 'stellar-mainnet')
      ).toBeNull();
    });

    for (const first of ['removal', 'direct', 'indexed']) {
      test(`${first} arrives first, removal survives replay until a later inclusion`, async () => {
        if (first === 'direct') await store.upsertWalletCashflowEvent(direct);
        if (first === 'indexed') await store.upsertWalletCashflowEvent(indexed);
        const count = await store.tombstoneWalletCashflowEvents(removal);
        expect(count).toBe(first === 'removal' ? 0 : 1);
        expect(await store.tombstoneWalletCashflowEvents(removal)).toBe(0);
        await store.upsertWalletCashflowEvent(direct);
        expect(await store.listWalletCashflowEvents(window)).toHaveLength(0);
        await store.upsertWalletCashflowEvent(indexed);
        expect(await store.listWalletCashflowEvents(window)).toHaveLength(0);
        expect(await store.listWalletCashflowOwners(removal)).toEqual(['payer']);
        await store.upsertWalletCashflowEvent({ ...indexed, blockOrLedger: 501 });
        await store.upsertWalletCashflowEvent(indexed);
        await store.tombstoneWalletCashflowEvents(removal);
        const active = await store.listWalletCashflowEvents(window);
        expect(active).toHaveLength(1);
        expect(active[0]).toMatchObject({
          blockOrLedger: 501,
          referenceId: 'order',
          reorgedAt: null,
        });
      });
    }

    for (const first of ['direct', 'indexed'] as const) {
      test(`concurrent ${first}-first delivery stores one classified movement`, async () => {
        const inputs = first === 'direct' ? [direct, indexed] : [indexed, direct];
        const outcomes = await Promise.all(
          inputs.map((row) => store.upsertWalletCashflowEvent(row))
        );
        expect(outcomes.filter((row) => row.created)).toHaveLength(1);
        expect(outcomes[0]?.record.id).toBe(outcomes[1]?.record.id);
        const events = await store.listWalletCashflowEvents(window);
        expect(events).toHaveLength(1);
        expect(events[0]).toMatchObject({
          logIndex: 4,
          blockOrLedger: 500,
          category: 'merchant_pos',
          referenceId: 'order',
          amountMinor: '1000000',
        });
      });

      test(`${first}-first confirmation only matches the exact movement in a multi-log transaction`, async () => {
        const others = [
          { ...indexed, logIndex: 1, amountMinor: '1000001' },
          { ...indexed, logIndex: 2, asset: 'EURC' },
          { ...indexed, logIndex: 3, counterpartyAddress: '0x' + 'bb'.repeat(20) },
        ];
        if (first === 'direct') await store.upsertWalletCashflowEvent(direct);
        await Promise.all(others.map((other) => store.upsertWalletCashflowEvent(other)));
        if (first === 'indexed') await store.upsertWalletCashflowEvent(direct);
        await store.upsertWalletCashflowEvent(indexed);
        await store.upsertWalletCashflowEvent({ ...indexed, logIndex: 5 });
        await store.upsertWalletCashflowEvent(direct);
        const events = await store.listWalletCashflowEvents(window);
        expect(events).toHaveLength(5);
        expect(new Set(events.map((event) => event.logIndex))).toEqual(new Set([1, 2, 3, 4, 5]));
        expect(
          events.filter((event) => event.referenceId === 'order').map((e) => e.logIndex)
        ).toEqual([4]);
      });
    }
  });
}
