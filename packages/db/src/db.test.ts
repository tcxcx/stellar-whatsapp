import { Database } from 'bun:sqlite';
import { describe, expect, test } from 'bun:test';
import { rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  type AnchorSessionRecord,
  type BeneficiaryRecord,
  type ClaimablePaymentLinkRecord,
  createD1HarnessStore,
  createMemoryHarnessStore,
  type CustomerComplianceRecord,
  type CustomerWalletRecord,
  effectiveSpentTodayCents,
  effectiveTreasuryDailySpentUsdCents,
  effectiveTreasuryWeeklySpentUsdCents,
  ensureD1Schema,
  type FxConversionStoreRecord,
  type FxRateAlertRecord,
  type HarnessStore,
  hashSecretToken,
  type InboundDepositRecord,
  type McpStashRecord,
  stageMerchantRefund,
  type MerchantChargeRecord,
  type MerchantReportScheduleRecord,
  type MerchantWebhookRecord,
  type ReferralRecord,
  type RemittanceSettlementRecord,
  type SaveTreasuryTransferInput,
  type SessionDelegationRecord,
  toUtcIsoWeek,
  type TreasuryTransferStoreRecord,
  type WalletApprovalSessionKind,
  type WalletApprovalSessionRecord,
  type WalletCashflowEventRecord,
  type WalletGuardianRecord,
  type WhatsAppTurnRecord,
  type YieldPositionRecord,
} from './index';
import { createSqliteHarnessStore } from './sqlite-store';
import { createSqliteBackedD1Shim } from './d1-test-shim';

type TestStoreHandle = HarnessStore & { close?: () => void };

function makeBudgetTestTransfer(
  overrides: Partial<SaveTreasuryTransferInput> & {
    transferId: string;
    idempotencyKey: string;
  }
): SaveTreasuryTransferInput {
  return {
    workspaceId: 'ws_budget',
    customerId: 'cust_budget',
    rail: 'cctp',
    status: 'approved',
    sourceChain: 'stellar-testnet',
    destinationChain: 'base-sepolia',
    asset: 'USDC',
    sourceAddress: 'GSRC',
    destinationAddress: '0x2222222222222222222222222222222222222222',
    amountSourceMinor: '500000000',
    expectedDestinationMinor: '499000000',
    amountUsdCents: 50_000,
    quote: { estimatedSeconds: 30 },
    preparedPayload: { xdr: 'BBBB' },
    quoteExpiresAt: '2026-12-31T00:00:00.000Z',
    createdAt: '2026-12-25T09:00:00.000Z',
    updatedAt: '2026-12-25T09:00:00.000Z',
    ...overrides,
  };
}

async function createStoreMatrix(): Promise<
  Array<{ label: string; create: () => Promise<TestStoreHandle> }>
> {
  return [
    {
      label: 'memory',
      create: async () => createMemoryHarnessStore(),
    },
    {
      label: 'sqlite',
      create: async () => createSqliteHarnessStore(':memory:'),
    },
    {
      label: 'd1',
      create: async () => {
        const { d1, close } = createSqliteBackedD1Shim();
        await ensureD1Schema(d1);
        const store = createD1HarnessStore(d1);
        return { ...store, close };
      },
    },
  ];
}

describe('@stellar-whatsapp/db stores (memory + sqlite + d1)', async () => {
  const stores = await createStoreMatrix();

  for (const { label, create } of stores) {
    test(`${label}: only payments without a result and links that never came back count as open`, async () => {
      const store = await create();
      try {
        const early = '2026-12-24T21:00:00.000Z';
        const late = '2026-12-24T21:30:00.000Z';
        const approve = (status: string | null, consumedAt: string | null = early) =>
          store.saveWalletApprovalSession({
            intentId: crypto.randomUUID(),
            approvalId: null,
            workspaceId: 'ws',
            customerId: 'ana',
            sessionKind: 'transfer',
            tokenHash: 'hash',
            channelThreadId: null,
            recipientDisplayName: 'Beto',
            bankDisplayName: 'Pasillo',
            destinationCity: '',
            prepared: {},
            simulation: {},
            steps: [],
            executionResult: status ? { status } : null,
            expiresAt: late,
            consumedAt,
          });
        for (const status of ['approved', 'completed', 'failed', 'rejected', 'reversed'])
          await approve(status);
        await approve(null, null);
        expect(await store.countOpenPayments(late)).toBe(0);
        await approve('submitted');
        await approve('broadcast_uncertain');
        await approve('unverified');
        await approve('submitted', late);
        const link = (
          id: string,
          status: 'funded' | 'redeeming' | 'returned',
          updatedAt: string,
          expiresAt = late
        ) =>
          store.saveClaimablePaymentLink({
            id,
            senderCustomerId: 'ana',
            workspaceId: 'ws',
            claimCodeHash: id,
            amountCents: 100,
            currency: 'USD',
            assetCode: 'USDC',
            status,
            expiresAt,
            updatedAt,
          });
        await link('waiting', 'funded', early);
        await link('came-back', 'returned', early, early);
        await link('paying-out', 'redeeming', early);
        await link('just-now', 'redeeming', late);
        expect(await store.countOpenPayments(late)).toBe(4);
        await link('never-came-back', 'funded', early, early);
        expect(await store.countOpenPayments(late)).toBe(5);
      } finally {
        store.close?.();
      }
    });

    test(`${label}: a relay job joins only verified receipts for its own invocation and ledger`, async () => {
      const store = await create();
      try {
        const network = 'stellar-testnet';
        const event = {
          network,
          txHash: '1'.repeat(64),
          status: 'failed',
          blockOrLedger: 400,
          blockHash: '2'.repeat(64),
        } as const;
        const innerHash = '3'.repeat(64);
        const invocationHash = '4'.repeat(64);
        const match = { relayTransactionId: 'job-a', invocationHash };
        const lookup = () => store.getStellarRelayReceipt(network, match);
        await store.recordChainReceipt(event, {
          invocationHash,
          innerHash,
          relayTransactionId: 'job-b',
        });
        expect(await lookup()).toBeNull();
        await store.recordChainReceipt(event, { ...match, innerHash });
        await store.recordChainReceipt(event, { ...match, innerHash });
        expect(await lookup()).toEqual({ ...event, innerHash });
        expect(await store.getStellarRelayReceipt('stellar-mainnet', match)).toBeNull();
        expect(
          await store.getStellarRelayReceipt(network, { ...match, invocationHash: '5'.repeat(64) })
        ).toBeNull();
        const other = {
          ...event,
          txHash: '6'.repeat(64),
          status: 'confirmed' as const,
          blockOrLedger: 402,
        };
        await store.recordChainReceipt(other, { invocationHash, innerHash });
        for (const hash of [innerHash, other.txHash, event.txHash]) {
          const family = await store.getStellarReceiptFamily(network, hash);
          expect(family?.innerHash).toBe(innerHash);
          expect(family?.txHashes.slice().sort()).toEqual([event.txHash, other.txHash]);
          expect(await store.getStellarReceiptFamily('stellar-mainnet', hash)).toBeNull();
        }
        await store.recordChainReceipt({ ...event, blockHash: '7'.repeat(64), blockOrLedger: 445 });
        expect(await lookup()).toBeNull();
      } finally {
        store.close?.();
      }
    });

    test(`${label}: a relayer push before submission survives redelivery and stale receipts`, async () => {
      const store = await create();
      try {
        const event = {
          network: 'stellar-testnet',
          txHash: 'Ab'.repeat(32),
          status: 'confirmed',
          blockOrLedger: 202,
          blockHash: 'c'.repeat(64),
        } as const;
        const lower = event.txHash.toLowerCase();
        expect(await store.getChainReceipt(event.network, lower)).toBeNull();
        await Promise.all([
          store.recordChainReceipt(event),
          store.recordChainReceipt({ ...event, txHash: lower }),
        ]);
        await store.recordChainReceipt({ ...event, blockOrLedger: 201, status: 'failed' });
        await store.recordChainReceipt({ ...event, status: 'failed' });
        expect(await store.getChainReceipt(event.network, event.txHash)).toEqual({
          ...event,
          txHash: lower,
        });
        expect(await store.getChainReceipt('stellar-mainnet', lower)).toBeNull();
        const replacement = { ...event, blockOrLedger: 203, blockHash: 'd'.repeat(64) };
        await store.recordChainReceipt(replacement);
        expect(await store.getChainReceipt(event.network, lower)).toEqual({
          ...replacement,
          txHash: lower,
        });
      } finally {
        store.close?.();
      }
    });
    test(`${label}: seeds workspace, runs OTP verification, stages HITL approval, and consumes one-time intent`, async () => {
      const store = await create();
      try {
        const { workspace, user } = await store.seedDemoWorkspace();
        expect(workspace.name).toBe('Stellar WhatsApp Studio');
        const identities = await store.listChannelIdentities(workspace.id);
        expect(identities.length).toBeGreaterThanOrEqual(1);
        expect(identities[0]?.channel).toBe('whatsapp');

        const codeHash = await hashSecretToken('123456', 'otp');
        const now = new Date();
        const otp = {
          channel: 'whatsapp',
          externalUserId: 'wa_user_1',
          email: user.email,
          codeHash,
          expiresAt: new Date(now.getTime() + 60_000).toISOString(),
          createdAt: now.toISOString(),
          limit: 1,
          since: new Date(now.getTime() - 60_000).toISOString(),
        } as const;
        const starts = await Promise.all([
          store.createChannelOtp(otp),
          store.createChannelOtp(otp),
        ]);
        expect(starts.filter(Boolean)).toHaveLength(1);
        const elsewhere = { ...otp, externalUserId: 'wa_user_2' };
        expect(await store.createChannelOtp(elsewhere)).toBe(true);
        expect(await store.createChannelOtp({ ...elsewhere, since: otp.createdAt })).toBe(true);

        const bad = await store.verifyAndConsumeChannelOtp({
          channel: 'whatsapp',
          externalUserId: 'wa_user_1',
          codeHash: await hashSecretToken('999999', 'otp'),
          nowIso: now.toISOString(),
        });
        expect(bad).toEqual({ ok: false, reason: 'invalid_code' });

        const good = await store.verifyAndConsumeChannelOtp({
          channel: 'whatsapp',
          externalUserId: 'wa_user_1',
          codeHash,
          nowIso: now.toISOString(),
        });
        expect(good).toEqual({ ok: true, email: user.email });

        const replay = await store.verifyAndConsumeChannelOtp({
          channel: 'whatsapp',
          externalUserId: 'wa_user_1',
          codeHash,
          nowIso: now.toISOString(),
        });
        expect(replay.ok).toBe(false);

        const staged = await store.stageApproval({
          workspaceId: workspace.id,
          createdByUserId: user.id,
          actionType: 'ops.send_invoice',
          summary: 'Send Q1 invoice to Northwind',
          amountCents: 420_000,
          payload: { invoiceId: 'inv_1' },
          sourceChannel: 'whatsapp',
        });
        const intentTokenHash = await hashSecretToken('secret_one_tap_token', 'intent');
        const intent = await store.createApprovalIntent({
          approvalId: staged.id,
          workspaceId: workspace.id,
          userId: user.id,
          tokenHash: intentTokenHash,
          channel: 'whatsapp',
        });

        const consumed = await store.consumeApprovalIntent(
          intent.id,
          intentTokenHash,
          now.toISOString()
        );
        expect(consumed?.id).toBe(intent.id);
        const secondConsume = await store.consumeApprovalIntent(
          intent.id,
          intentTokenHash,
          now.toISOString()
        );
        expect(secondConsume).toBeNull();

        const decided = await store.decideApproval({
          approvalId: staged.id,
          workspaceId: workspace.id,
          actorUserId: user.id,
          decision: 'approved',
        });
        expect(decided?.status).toBe('approved');
      } finally {
        store.close?.();
      }
    });

    test(`${label}: persists customer wallets with idempotent upsert, WhatsApp uniqueness, passkey counter, and holdings`, async () => {
      const store = await create();
      try {
        expect(await store.getCustomerWallet('cust_missing')).toBeNull();
        expect(await store.getCustomerWalletByWhatsApp('15550000000')).toBeNull();

        const initialCreatedAt = '2026-12-24T20:00:00.000Z';
        const initialUpdatedAt = '2026-12-24T20:00:00.000Z';
        const created: CustomerWalletRecord = await store.upsertCustomerWallet({
          customerId: 'cust_ana',
          workspaceId: 'ws_demo_stellar',
          whatsappUserId: '15551234567',
          displayName: 'Ana Morales',
          stellarNetwork: 'stellar-testnet',
          stellarAddress: 'CA66Q2WFBND6V4UEB7RD4SAXSVIWMD6RA4X3U32ELVFGXV5PJK4T4VSZ',
          stellarDeployed: false,
          arcNetwork: 'arc-testnet',
          arcAddress: '0x1111111111111111111111111111111111111111',
          arcDeployed: false,
          passkeyCredentialId: 'cred_ana_1',
          passkeyPublicKeySpki: 'MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEtestkey',
          passkeyRpId: 'approve.pasillo.example',
          passkeyCounter: 1,
          holdings: [{ asset: 'USDC', balanceMinor: '125000000', network: 'stellar-testnet' }],
          createdAt: initialCreatedAt,
          updatedAt: initialUpdatedAt,
        });

        expect(created.customerId).toBe('cust_ana');
        expect(created.whatsappUserId).toBe('15551234567');
        expect(created.stellarDeployed).toBe(false);
        expect(created.passkeyCounter).toBe(1);
        expect(created.holdings).toEqual([
          { asset: 'USDC', balanceMinor: '125000000', network: 'stellar-testnet' },
        ]);
        expect(created.createdAt).toBe(initialCreatedAt);

        const byId = await store.getCustomerWallet('cust_ana');
        expect(byId).toEqual(created);

        const byWa = await store.getCustomerWalletByWhatsApp('15551234567');
        expect(byWa).toEqual(created);

        const laterUpdatedAt = '2026-12-24T20:05:00.000Z';
        const upserted = await store.upsertCustomerWallet({
          customerId: 'cust_ana',
          workspaceId: 'ws_demo_stellar',
          whatsappUserId: '15551234567',
          displayName: 'Ana M.',
          stellarNetwork: 'stellar-testnet',
          stellarAddress: 'CA66Q2WFBND6V4UEB7RD4SAXSVIWMD6RA4X3U32ELVFGXV5PJK4T4VSZ',
          stellarDeployed: true,
          arcNetwork: 'arc-testnet',
          arcAddress: '0x1111111111111111111111111111111111111111',
          arcDeployed: true,
          passkeyCredentialId: 'cred_ana_1',
          passkeyPublicKeySpki: 'MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEtestkey',
          passkeyRpId: 'approve.pasillo.example',
          passkeyCounter: 2,
          holdings: [
            { asset: 'USDC', balanceMinor: '100000000', network: 'stellar-testnet' },
            { asset: 'EURC', balanceMinor: '22000000', network: 'arc-testnet' },
          ],
          createdAt: '2099-01-01T00:00:00.000Z',
          updatedAt: laterUpdatedAt,
        });

        expect(upserted.createdAt).toBe(initialCreatedAt);
        expect(upserted.updatedAt).toBe(laterUpdatedAt);
        expect(upserted.displayName).toBe('Ana M.');
        expect(upserted.stellarDeployed).toBe(true);
        expect(upserted.arcDeployed).toBe(true);
        expect(upserted.passkeyCounter).toBe(2);
        expect(upserted.holdings).toHaveLength(2);

        const competing = await Promise.all([
          store.updateCustomerWalletPasskeyCounter('cust_ana', 7, 'cred_ana_1'),
          store.updateCustomerWalletPasskeyCounter('cust_ana', 7, 'cred_ana_1'),
        ]);
        expect(competing.filter(Boolean)).toHaveLength(1);
        const latest = await store.getCustomerWallet('cust_ana');
        expect(await store.updateCustomerWalletPasskeyCounter('cust_ana', 4)).toBe(false);
        expect(await store.updateCustomerWalletPasskeyCounter('cust_ana', 0)).toBe(false);
        expect(
          await store.updateCustomerWalletPasskeyCounter('cust_ana', 11, 'previous_credential')
        ).toBe(false);
        expect(await store.updateCustomerWalletPasskeyCounter('cust_missing', 9)).toBe(false);
        const afterCounter = await store.getCustomerWallet('cust_ana');
        expect(afterCounter?.passkeyCounter).toBe(7);
        expect(afterCounter).toEqual(latest);

        expect(await store.updateCustomerWalletHoldings('cust_missing', [])).toBeNull();
        const afterHoldings = await store.updateCustomerWalletHoldings('cust_ana', [
          { asset: 'EURC', balanceMinor: '95000000', network: 'arc-testnet' },
        ]);
        expect(afterHoldings?.holdings).toEqual([
          { asset: 'EURC', balanceMinor: '95000000', network: 'arc-testnet' },
        ]);
        expect((await store.getCustomerWallet('cust_ana'))?.holdings).toEqual([
          { asset: 'EURC', balanceMinor: '95000000', network: 'arc-testnet' },
        ]);

        const nullWaFirst = await store.upsertCustomerWallet({
          customerId: 'cust_web_1',
          workspaceId: 'ws_demo_stellar',
          whatsappUserId: null,
          displayName: null,
          stellarNetwork: 'stellar-testnet',
          stellarAddress: 'CB22Q2WFBND6V4UEB7RD4SAXSVIWMD6RA4X3U32ELVFGXV5PJK4T4VSZ',
          stellarDeployed: false,
          arcNetwork: 'arc-testnet',
          arcAddress: '0x2222222222222222222222222222222222222222',
          arcDeployed: false,
          passkeyCredentialId: 'cred_web_1',
          passkeyPublicKeySpki: 'MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEweb1',
          passkeyRpId: 'approve.pasillo.example',
          passkeyCounter: 0,
          holdings: [],
        });
        const nullWaSecond = await store.upsertCustomerWallet({
          customerId: 'cust_web_2',
          workspaceId: 'ws_demo_stellar',
          whatsappUserId: null,
          displayName: null,
          stellarNetwork: 'stellar-testnet',
          stellarAddress: 'CC33Q2WFBND6V4UEB7RD4SAXSVIWMD6RA4X3U32ELVFGXV5PJK4T4VSZ',
          stellarDeployed: false,
          arcNetwork: 'arc-testnet',
          arcAddress: '0x3333333333333333333333333333333333333333',
          arcDeployed: false,
          passkeyCredentialId: 'cred_web_2',
          passkeyPublicKeySpki: 'MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEweb2',
          passkeyRpId: 'approve.pasillo.example',
          passkeyCounter: 0,
          holdings: [],
        });
        expect(nullWaFirst.whatsappUserId).toBeNull();
        expect(nullWaSecond.whatsappUserId).toBeNull();

        await expect(
          store.upsertCustomerWallet({
            customerId: 'cust_conflict',
            workspaceId: 'ws_demo_stellar',
            whatsappUserId: '15551234567',
            displayName: 'Duplicate WA',
            stellarNetwork: 'stellar-testnet',
            stellarAddress: 'CD44Q2WFBND6V4UEB7RD4SAXSVIWMD6RA4X3U32ELVFGXV5PJK4T4VSZ',
            stellarDeployed: false,
            arcNetwork: 'arc-testnet',
            arcAddress: '0x4444444444444444444444444444444444444444',
            arcDeployed: false,
            passkeyCredentialId: 'cred_conflict',
            passkeyPublicKeySpki: 'MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEconflict',
            passkeyRpId: 'approve.pasillo.example',
            passkeyCounter: 0,
            holdings: [],
          })
        ).rejects.toThrow();

        await store.upsertCustomerWallet({
          ...upserted,
          whatsappUserId: '15559998888',
        });
        expect(await store.getCustomerWalletByWhatsApp('15551234567')).toBeNull();
        expect((await store.getCustomerWalletByWhatsApp('15559998888'))?.customerId).toBe(
          'cust_ana'
        );
      } finally {
        store.close?.();
      }
    });

    test(`${label}: only successful drafts consume a signed limit, once per approval and UTC period`, async () => {
      const store = await create();
      try {
        const createdAt = '2026-12-24T21:00:00.000Z';
        const expiresAt = '2027-01-20T00:00:00.000Z';
        const owner = { workspaceId: 'ws', customerId: 'alice' };
        const setup = async (recurrence: 'one_time' | 'weekly' | 'monthly' | 'daily') => {
          const pending = await store.saveSessionDelegation({
            ...owner,
            delegateLabel: 'Food',
            delegatePublicKey: 'alice-key',
            scopeKind: 'remittance',
            maxPerTxCents: 750,
            maxDailyCents: 1000,
            recurrence,
            expiresAt,
            createdAt,
          });
          const live = await store.updateSessionDelegation(pending.id, {
            expectedStatus: 'staged',
            termsHash: pending.id,
            status: 'active',
            updatedAt: createdAt,
          });
          expect(live?.termsHash).toBe(pending.id);
          return pending.id;
        };
        const draft = (
          id: string,
          key: string,
          amountCents = 600,
          when = createdAt,
          opts: {
            customerId?: string;
            termsHash?: string;
            approvalId?: string;
            kind?: 'transfer' | 'cctp_convert';
          } = {}
        ) =>
          store.saveWalletApprovalSession(
            {
              ...owner,
              customerId: opts.customerId ?? owner.customerId,
              intentId: key,
              approvalId: opts.approvalId ?? key,
              sessionKind: opts.kind ?? 'transfer',
              tokenHash: key,
              channelThreadId: null,
              recipientDisplayName: 'Andrea',
              bankDisplayName: 'Pasillo',
              destinationCity: '',
              prepared: { intent: { displayAmountCents: amountCents, displayCurrency: 'USD' } },
              simulation: { ok: true },
              steps: [],
              executionResult: null,
              expiresAt,
              consumedAt: null,
              createdAt: when,
              preparation: { id, termsHash: opts.termsHash ?? id, amountCents },
            },
            'insertOnly'
          );
        const daily = await setup('daily');
        for (const [index, override] of [
          { customerId: 'bob' },
          { termsHash: 'wrong' },
          { kind: 'cctp_convert' as const },
        ].entries()) {
          await expect(draft(daily, 'invalid-' + index, 500, createdAt, override)).rejects.toThrow(
            'DELEGATION_UNAVAILABLE'
          );
        }
        await expect(draft(daily, 'too-much', 751)).rejects.toThrow('DELEGATION_UNAVAILABLE');
        const writes = await Promise.allSettled([draft(daily, 'a'), draft(daily, 'b')]);
        expect(writes.filter((x) => x.status === 'fulfilled')).toHaveLength(1);
        const winner = writes[0]?.status === 'fulfilled' ? 'a' : 'b';
        expect((await draft(daily, winner)).intentId).toBe(winner);
        await expect(draft(daily, 'dup', 100, createdAt, { approvalId: winner })).rejects.toThrow(
          'DELEGATION_UNAVAILABLE'
        );
        await draft(daily, 'cap', 400);
        expect((await store.getSessionDelegation(daily, createdAt))?.spentTodayCents).toBe(1000);
        expect(await store.getWalletApprovalSession('dup')).toBeNull();
        await draft(daily, 'reset', 710, '2026-12-25T01:00:00.000Z');
        expect((await store.getSessionDelegation(daily, '2026-12-25'))?.spentTodayCents).toBe(710);
        await expect(draft(daily, 'late', 100, createdAt)).rejects.toThrow(
          'DELEGATION_UNAVAILABLE'
        );
        await expect(draft(daily, 'expired', 100, expiresAt)).rejects.toThrow(
          'DELEGATION_UNAVAILABLE'
        );
        await store.updateSessionDelegation(daily, { status: 'revoked' });
        await expect(draft(daily, 'revoked', 200, '2026-12-26')).rejects.toThrow(
          'DELEGATION_UNAVAILABLE'
        );
        for (const period of ['one_time', 'weekly', 'monthly'] as const) {
          const id = await setup(period);
          await draft(id, period);
          await expect(draft(id, period + '-early', 300, '2026-12-26')).rejects.toThrow(
            'DELEGATION_UNAVAILABLE'
          );
          if (period === 'one_time')
            await expect(draft(id, period + '-late', 300, '2027-01-03')).rejects.toThrow(
              'DELEGATION_UNAVAILABLE'
            );
          else
            await draft(
              id,
              period + '-next',
              700,
              period === 'weekly' ? '2026-12-28' : '2027-01-01'
            );
        }
      } finally {
        store.close?.();
      }
    });

    test(`${label}: limits simultaneous euro authorizations by their USD values and preserves an unknown historical cost`, async () => {
      const store = await create();
      try {
        const nowIso = '2026-12-26T21:03:00.000Z';
        const sinceIso = '2026-12-25T21:03:00.000Z';
        const customerId = 'zoe';
        const session = (id: string) =>
          store.saveWalletApprovalSession(
            {
              intentId: id,
              approvalId: id,
              customerId,
              workspaceId: 'ws',
              sessionKind: 'transfer',
              tokenHash: id,
              channelThreadId: null,
              recipientDisplayName: 'Amira',
              bankDisplayName: 'Pasillo',
              destinationCity: '',
              prepared: { intent: { nonce: id, displayCurrency: 'EUR', displayAmountCents: 480 } },
              simulation: { ok: true },
              steps: [],
              executionResult: null,
              expiresAt: '2026-12-26T21:05:00.000Z',
              consumedAt: null,
              createdAt: nowIso,
            },
            'insertOnly'
          );
        for (const id of ['a', 'b', 'c', 'past']) await session(id);
        const consume = (intentId: string, fxUsdCents?: number) =>
          store.consumeWalletApprovalSession({
            intentId,
            tokenHash: intentId,
            nowIso,
            authorization: { sinceIso, dailyLimitCents: 1000, fxUsdCents },
            executionResult: { status: 'executing' },
          });
        expect(await consume('c')).toBeNull();
        const records = await Promise.all([consume('a', 536), consume('b', 536)]);
        expect(records.filter(Boolean)).toHaveLength(1);
        const accepted = records.find(Boolean)!;
        await store.updateWalletApprovalSessionExecution(accepted.intentId, { status: 'approved' });
        const payment = await store.saveRemittanceSettlement({
          customerId,
          workspaceId: 'ws',
          quoteId: 'eur-1',
          corridor: 'EU-US',
          sendCurrency: 'EUR',
          receiveCurrency: 'USD',
          sendAmountCents: 480,
          feeCents: 0,
          receiveAmountCents: 536,
          idempotencyKey: 'euro-paid',
          status: 'paid',
          metadata: { intentId: accepted.intentId },
          createdAt: '2026-12-26T21:05:00.000Z',
        });
        expect(await store.walletSpendSince(customerId, sinceIso)).toBe(536);
        expect(await store.walletSpendSince(customerId, nowIso)).toBe(536);
        expect(await store.walletSpendSince(customerId, '2026-12-26T21:04:00.000Z')).toBe(0);
        await store.updateRemittanceSettlement(payment.settlementId, { status: 'reversed' });
        await store.updateWalletApprovalSessionExecution(accepted.intentId, { status: 'reversed' });
        expect(await store.walletSpendSince(customerId, sinceIso)).toBe(0);
        await store.consumeWalletApprovalSession({
          intentId: 'past',
          tokenHash: 'past',
          nowIso,
          executionResult: { status: 'approved' },
        });
        expect(await store.walletSpendSince(customerId, sinceIso)).toBeNull();
        expect(await consume('c', 510)).toBeNull();
        expect(await store.walletSpendSince(customerId, '2026-12-26T21:04:00.000Z')).toBe(0);
      } finally {
        await store.close?.();
      }
    });

    test(`${label}: reserves a nonce, one approval and a daily spend in the same write`, async () => {
      const store = await create();
      try {
        const createdAt = '2026-12-24T21:00:00.000Z';
        const nowIso = '2026-12-24T21:03:00.000Z';
        const customerId = 'alice';
        const createSession = (
          intentId: string,
          nonce: string,
          approvalId: string,
          amount: number
        ) =>
          store.saveWalletApprovalSession(
            {
              intentId,
              approvalId,
              customerId,
              workspaceId: 'ws',
              sessionKind: 'transfer',
              tokenHash: intentId,
              channelThreadId: null,
              recipientDisplayName: 'Andrea',
              bankDisplayName: 'Pasillo',
              destinationCity: '',
              prepared: { intent: { nonce, displayAmountCents: amount } },
              simulation: { ok: true },
              steps: [],
              executionResult: null,
              expiresAt: '2026-12-24T21:05:00.000Z',
              consumedAt: null,
              createdAt,
            },
            'insertOnly'
          );
        const consume = (intentId: string) =>
          store.consumeWalletApprovalSession({
            intentId,
            tokenHash: intentId,
            nowIso,
            authorization: { sinceIso: createdAt, dailyLimitCents: 1000 },
            executionResult: { status: 'executing' },
          });
        await createSession('first', 'n', 'p', 300);
        await createSession('other', 'n', 'p2', 300);
        const results = await Promise.all([consume('first'), consume('other')]);
        expect(results.filter(Boolean)).toHaveLength(1);
        const consumed = results.find((row) => row !== null)!;
        expect(await store.hasConsumedWalletNonce(customerId, 'n')).toBe(true);
        await createSession('duplicate', 'n3', consumed.approvalId!, 100);
        expect(await consume('duplicate')).toBeNull();
        await createSession('x', 'n4', 'p4', 700);
        await createSession('y', 'n5', 'p5', 700);
        const racing = await Promise.all([consume('x'), consume('y')]);
        expect(racing.filter(Boolean)).toHaveLength(1);
        expect(await store.walletSpendSince(customerId, createdAt)).toBe(1000);
        expect(await store.walletSpendSince(customerId, '2026-12-26T12:00:00Z')).toBe(0);
        const transaction = racing.find((row) => row !== null)!;
        await store.updateWalletApprovalSessionExecution(transaction.intentId, {
          status: 'reversed',
        });
        expect(await store.walletSpendSince(customerId, createdAt)).toBe(300);
        expect((await createSession(consumed.intentId, 'n7', 'p7', 5)).consumedAt).toBe(nowIso);
        expect(await consume(consumed.intentId)).toBeNull();
      } finally {
        await store.close?.();
      }
    });

    test(`${label}: saves wallet approval sessions and enforces atomic consume replay, token, and expiry checks`, async () => {
      const store = await create();
      try {
        expect(await store.getWalletApprovalSession('int_missing')).toBeNull();
        expect(
          await store.updateWalletApprovalSessionExecution('int_missing', { txHash: '0x0' })
        ).toBeNull();

        const tokenHash = await hashSecretToken('passkey_session_secret', 'wallet_approval');
        const wrongHash = await hashSecretToken('wrong_secret', 'wallet_approval');
        const createdAt = '2026-12-24T21:00:00.000Z';
        const expiresAt = '2026-12-24T21:05:00.000Z';
        const sessionKind: WalletApprovalSessionKind = 'cctp_convert';

        const saved: WalletApprovalSessionRecord = await store.saveWalletApprovalSession({
          intentId: 'wint_1',
          approvalId: 'apr_1',
          workspaceId: 'ws_demo_stellar',
          customerId: 'cust_ana',
          sessionKind,
          tokenHash,
          channelThreadId: 'wa_thread_42',
          recipientDisplayName: 'Maria Lopez',
          bankDisplayName: 'Stellar SEP-24 Anchor',
          destinationCity: 'Quito, Ecuador',
          prepared: { intentHash: 'abc123', unsignedPayload: 'AAAA', sponsorMode: 'oz-channels' },
          simulation: { ok: true, estimatedFeeStroopsOrWei: '100' },
          steps: [
            { step: 'burn_stellar', status: 'pending' },
            { step: 'mint_arc', status: 'pending' },
          ],
          executionResult: null,
          expiresAt,
          consumedAt: null,
          createdAt,
        });

        expect(saved.intentId).toBe('wint_1');
        expect(saved.sessionKind).toBe('cctp_convert');
        expect(saved.consumedAt).toBeNull();
        expect(saved.executionResult).toBeNull();
        expect(saved.steps).toHaveLength(2);
        expect(await store.getWalletApprovalSession('wint_1')).toEqual(saved);
        expect(await store.getWalletApprovalForRequest(saved.customerId, 'apr_1')).toEqual(saved);
        expect(await store.getWalletApprovalForRequest('other', 'apr_1')).toBeNull();

        const resaved = await store.saveWalletApprovalSession({
          ...saved,
          destinationCity: 'Guayaquil, Ecuador',
          createdAt: '2099-01-01T00:00:00.000Z',
        });
        expect(resaved.createdAt).toBe(createdAt);
        expect(resaved.destinationCity).toBe('Guayaquil, Ecuador');

        expect(
          await store.consumeWalletApprovalSession({
            intentId: 'int_missing',
            tokenHash,
            nowIso: '2026-12-24T21:01:00.000Z',
          })
        ).toBeNull();

        expect(
          await store.consumeWalletApprovalSession({
            intentId: 'wint_1',
            tokenHash: wrongHash,
            nowIso: '2026-12-24T21:01:00.000Z',
          })
        ).toBeNull();
        expect((await store.getWalletApprovalSession('wint_1'))?.consumedAt).toBeNull();

        expect(
          await store.consumeWalletApprovalSession({
            intentId: 'wint_1',
            tokenHash,
            nowIso: '2026-12-24T21:05:01.000Z',
          })
        ).toBeNull();
        expect((await store.getWalletApprovalSession('wint_1'))?.consumedAt).toBeNull();

        const consumeAt = '2026-12-24T21:02:00.000Z';
        const [firstAttempt, secondAttempt] = await Promise.all([
          store.consumeWalletApprovalSession({
            intentId: 'wint_1',
            tokenHash,
            nowIso: consumeAt,
            executionResult: { status: 'submitted', txHash: 'stellar_tx_1' },
          }),
          store.consumeWalletApprovalSession({
            intentId: 'wint_1',
            tokenHash,
            nowIso: consumeAt,
            executionResult: { status: 'submitted', txHash: 'stellar_tx_replay' },
          }),
        ]);

        const successes = [firstAttempt, secondAttempt].filter((r) => r !== null);
        expect(successes).toHaveLength(1);
        expect(successes[0]?.consumedAt).toBe(consumeAt);
        expect(successes[0]?.executionResult).toEqual({
          status: 'submitted',
          txHash: 'stellar_tx_1',
        });

        const replayAfter = await store.consumeWalletApprovalSession({
          intentId: 'wint_1',
          tokenHash,
          nowIso: '2026-12-24T21:02:05.000Z',
        });
        expect(replayAfter).toBeNull();

        const updatedExec = await store.updateWalletApprovalSessionExecution('wint_1', {
          status: 'settled',
          txHash: 'stellar_tx_1',
          arcTxHash: '0xarc999',
        });
        expect(updatedExec?.executionResult).toEqual({
          status: 'settled',
          txHash: 'stellar_tx_1',
          arcTxHash: '0xarc999',
        });
        expect((await store.getWalletApprovalSession('wint_1'))?.executionResult).toEqual({
          status: 'settled',
          txHash: 'stellar_tx_1',
          arcTxHash: '0xarc999',
        });

        const observed = { status: 'submitted', network: 'stellar:testnet', txHash: 'ABC' };
        const pending = await store.updateWalletApprovalSessionExecution(
          'wint_1',
          observed,
          updatedExec!.executionResult
        );
        expect(pending?.executionResult).toEqual(observed);
        expect(
          await store.listWalletApprovalSessionsByTransaction('stellar:mainnet', 'abc')
        ).toEqual([]);
        expect(
          await store.listWalletApprovalSessionsByTransaction('stellar:testnet', 'abc')
        ).toEqual([pending!]);
        expect(await store.listWalletApprovalSessions(pending!.customerId)).toContainEqual(
          pending!
        );
        const commits = await Promise.all(
          ['confirmed', 'reversed'].map((status) =>
            store.updateWalletApprovalSessionExecution('wint_1', { ...observed, status }, observed)
          )
        );
        expect(commits.filter(Boolean)).toHaveLength(1);

        await store.saveWalletApprovalSession({
          intentId: 'wint_no_exec',
          approvalId: null,
          workspaceId: 'ws_demo_stellar',
          customerId: 'cust_ana',
          sessionKind: 'onboarding',
          tokenHash,
          channelThreadId: null,
          recipientDisplayName: 'Ana Morales',
          bankDisplayName: 'Pasillo Wallet',
          destinationCity: 'Quito, Ecuador',
          prepared: { action: 'deploy_wallet' },
          simulation: { ok: true },
          steps: [],
          executionResult: { preExisting: true },
          expiresAt,
          consumedAt: null,
        });
        expect(
          await store.consumeWalletApprovalSession({
            intentId: 'wint_no_exec',
            tokenHash,
            nowIso: expiresAt,
          })
        ).toBeNull();
        const lastValid = new Date(Date.parse(expiresAt) - 1).toISOString();
        const consumedWithoutExec = await store.consumeWalletApprovalSession({
          intentId: 'wint_no_exec',
          tokenHash,
          nowIso: lastValid,
        });
        expect(consumedWithoutExec?.consumedAt).toBe(lastValid);
        expect(consumedWithoutExec?.executionResult).toEqual({ preExisting: true });
      } finally {
        store.close?.();
      }
    });

    test(`${label}: two FX callbacks cannot both advance the same conversion revision`, async () => {
      const store = await create();
      try {
        const key = { conversionId: 'events-a', idempotencyKey: 'intent-a' };
        await store.saveFxConversion({ ...key, payload: { status: 'submitted' } });
        const update = (stamp: string) =>
          store.saveFxConversion({
            ...key,
            expectedRevision: 0,
            payload: { status: 'confirmed', revision: 1, stamp },
          });
        const results = await Promise.allSettled([update('first'), update('second')]);
        expect(results.filter((item) => item.status === 'fulfilled')).toHaveLength(1);
        expect(results.filter((item) => item.status === 'rejected')[0]?.reason?.message).toBe(
          'FX_CONVERSION_REVISION_CONFLICT'
        );
        await expect(update('replay')).rejects.toThrow('FX_CONVERSION_REVISION_CONFLICT');
        expect((await store.getFxConversion(key.conversionId))?.payload['revision']).toBe(1);
      } finally {
        store.close?.();
      }
    });

    test(`${label}: a delayed transfer finds its conversion by either leg, independent of display limits`, async () => {
      const store = await create();
      try {
        const txHash = 'a1'.repeat(32);
        for (const key of [
          'sourceTxHash',
          'sourceBurnTxHash',
          'destinationMintTxHash',
          'fxTxHash',
        ]) {
          await store.saveFxConversion({
            conversionId: key,
            idempotencyKey: key,
            payload: { [key]: key === 'fxTxHash' ? txHash : '0x' + txHash },
          });
        }
        expect(await store.listFxConversionsByTxHash(txHash.toUpperCase())).toHaveLength(4);
        expect(await store.listFxConversionsByTxHash('0x' + txHash)).toHaveLength(4);
        expect(await store.listFxConversionsByTxHash('aa')).toEqual([]);
      } finally {
        store.close?.();
      }
    });

    test(`${label}: persists FX conversions with idempotency lookup, upsert updates, uniqueness, and ordered listing`, async () => {
      const store = await create();
      try {
        expect(await store.getFxConversion('conv_missing')).toBeNull();
        expect(await store.getFxConversionByIdempotencyKey('idem_missing')).toBeNull();

        const conv1: FxConversionStoreRecord = await store.saveFxConversion({
          conversionId: 'conv_1',
          idempotencyKey: 'idem_fx_1',
          payload: { status: 'quoted', fromAsset: 'USDC', toAsset: 'EURC', fromAmount: '250.00' },
          createdAt: '2026-12-24T21:00:00.000Z',
          updatedAt: '2026-12-24T21:00:00.000Z',
        });
        expect(conv1.conversionId).toBe('conv_1');
        expect(conv1.idempotencyKey).toBe('idem_fx_1');
        expect(await store.getFxConversion('conv_1')).toEqual(conv1);
        expect(await store.getFxConversionByIdempotencyKey('idem_fx_1')).toEqual(conv1);

        const conv2 = await store.saveFxConversion({
          conversionId: 'conv_2',
          idempotencyKey: 'idem_fx_2',
          payload: { status: 'quoted', fromAsset: 'EURC', toAsset: 'USDC', fromAmount: '100.00' },
          createdAt: '2026-12-24T21:01:00.000Z',
          updatedAt: '2026-12-24T21:01:00.000Z',
        });

        const conv1Updated = await store.saveFxConversion({
          conversionId: 'conv_1',
          idempotencyKey: 'idem_fx_1',
          payload: {
            status: 'settled',
            fromAsset: 'USDC',
            toAsset: 'EURC',
            fromAmount: '250.00',
            txHash: '0xsettled1',
          },
          createdAt: '2099-01-01T00:00:00.000Z',
          updatedAt: '2026-12-24T21:03:00.000Z',
        });
        expect(conv1Updated.createdAt).toBe('2026-12-24T21:00:00.000Z');
        expect(conv1Updated.updatedAt).toBe('2026-12-24T21:03:00.000Z');
        expect(conv1Updated.payload.status).toBe('settled');
        expect(await store.getFxConversionByIdempotencyKey('idem_fx_1')).toEqual(conv1Updated);

        await expect(
          store.saveFxConversion({
            conversionId: 'conv_3',
            idempotencyKey: 'idem_fx_1',
            payload: { status: 'quoted' },
          })
        ).rejects.toThrow();

        const conv3 = await store.saveFxConversion({
          conversionId: 'conv_3',
          idempotencyKey: 'idem_fx_3',
          payload: { status: 'authorized' },
          createdAt: '2026-12-24T21:02:00.000Z',
          updatedAt: '2026-12-24T21:02:00.000Z',
        });

        const all = await store.listFxConversions();
        expect(all.map((item) => item.conversionId)).toEqual([
          conv1Updated.conversionId,
          conv3.conversionId,
          conv2.conversionId,
        ]);

        const topTwo = await store.listFxConversions(2);
        expect(topTwo.map((item) => item.conversionId)).toEqual([
          conv1Updated.conversionId,
          conv3.conversionId,
        ]);
      } finally {
        store.close?.();
      }
    });

    test(`${label}: persists customer compliance with idempotent partial upserts and preserves non-null fields`, async () => {
      const store = await create();
      try {
        expect(await store.getCustomerCompliance('cust_missing')).toBeNull();

        const t1 = '2026-12-24T22:00:00.000Z';
        const initial: CustomerComplianceRecord = await store.upsertCustomerCompliance({
          customerId: 'cust_ana',
          diditSessionId: 'sess_didit_001',
          kycStatus: 'in_progress',
          createdAt: t1,
          updatedAt: t1,
        });
        expect(initial).toEqual({
          customerId: 'cust_ana',
          diditSessionId: 'sess_didit_001',
          kycStatus: 'in_progress',
          fullName: null,
          documentNumber: null,
          countryCode: null,
          lastTransactionId: null,
          lastTransactionStatus: null,
          lastTransactionScore: null,
          lastTransactionRules: [],
          walletAlerts: [],
          createdAt: t1,
          updatedAt: t1,
        });
        expect(await store.getCustomerCompliance('cust_ana')).toEqual(initial);

        const t2 = '2026-12-24T22:05:00.000Z';
        const kycApproved = await store.upsertCustomerCompliance({
          customerId: 'cust_ana',
          kycStatus: 'approved',
          fullName: 'Ana Lucia Paredes',
          documentNumber: '1719843210',
          countryCode: 'EC',
          createdAt: '2099-01-01T00:00:00.000Z',
          updatedAt: t2,
        });
        expect(kycApproved.createdAt).toBe(t1);
        expect(kycApproved.updatedAt).toBe(t2);
        expect(kycApproved.diditSessionId).toBe('sess_didit_001');
        expect(kycApproved.kycStatus).toBe('approved');
        expect(kycApproved.fullName).toBe('Ana Lucia Paredes');
        expect(kycApproved.documentNumber).toBe('1719843210');
        expect(kycApproved.countryCode).toBe('EC');

        const t3 = '2026-12-24T22:10:00.000Z';
        const txScreened = await store.upsertCustomerCompliance({
          customerId: 'cust_ana',
          lastTransactionId: 'tx_pasillo_100',
          lastTransactionStatus: 'IN_REVIEW',
          lastTransactionScore: 55,
          lastTransactionRules: [
            { ruleId: 'rule_vel_1', ruleName: 'Velocity Threshold', matched: true },
          ],
          updatedAt: t3,
        });
        expect(txScreened.createdAt).toBe(t1);
        expect(txScreened.updatedAt).toBe(t3);
        expect(txScreened.diditSessionId).toBe('sess_didit_001');
        expect(txScreened.kycStatus).toBe('approved');
        expect(txScreened.fullName).toBe('Ana Lucia Paredes');
        expect(txScreened.documentNumber).toBe('1719843210');
        expect(txScreened.countryCode).toBe('EC');
        expect(txScreened.lastTransactionId).toBe('tx_pasillo_100');
        expect(txScreened.lastTransactionStatus).toBe('IN_REVIEW');
        expect(txScreened.lastTransactionScore).toBe(55);
        expect(txScreened.lastTransactionRules).toEqual([
          { ruleId: 'rule_vel_1', ruleName: 'Velocity Threshold', matched: true },
        ]);
        expect(txScreened.walletAlerts).toEqual([]);

        const t4 = '2026-12-24T22:15:00.000Z';
        const alertRecorded = await store.upsertCustomerCompliance({
          customerId: 'cust_ana',
          fullName: null,
          walletAlerts: [{ alertId: 'alert_001', severity: 'HIGH', walletAddress: '0xdeadbeef' }],
          updatedAt: t4,
        });
        expect(alertRecorded.fullName).toBe('Ana Lucia Paredes');
        expect(alertRecorded.lastTransactionId).toBe('tx_pasillo_100');
        expect(alertRecorded.lastTransactionRules).toEqual([
          { ruleId: 'rule_vel_1', ruleName: 'Velocity Threshold', matched: true },
        ]);
        expect(alertRecorded.walletAlerts).toEqual([
          { alertId: 'alert_001', severity: 'HIGH', walletAddress: '0xdeadbeef' },
        ]);

        const t5 = '2026-12-24T22:20:00.000Z';
        const cleanTx = await store.upsertCustomerCompliance({
          customerId: 'cust_ana',
          lastTransactionId: 'tx_pasillo_101',
          lastTransactionStatus: 'APPROVED',
          lastTransactionScore: 0,
          lastTransactionRules: [],
          updatedAt: t5,
        });
        expect(cleanTx.lastTransactionScore).toBe(0);
        expect(cleanTx.lastTransactionRules).toEqual([]);
        expect(cleanTx.walletAlerts).toEqual([
          { alertId: 'alert_001', severity: 'HIGH', walletAddress: '0xdeadbeef' },
        ]);

        const idempotentReplay = await store.upsertCustomerCompliance({
          customerId: 'cust_ana',
          lastTransactionId: 'tx_pasillo_101',
          lastTransactionStatus: 'APPROVED',
          lastTransactionScore: 0,
          lastTransactionRules: [],
          updatedAt: t5,
        });
        expect(idempotentReplay).toEqual(cleanTx);
        expect(await store.getCustomerCompliance('cust_ana')).toEqual(cleanTx);
      } finally {
        store.close?.();
      }
    });

    test(`${label}: lists customer wallets in deterministic order and looks up by Stellar exact or Arc case-insensitive address`, async () => {
      const store = await create();
      try {
        expect(await store.listCustomerWallets()).toEqual([]);
        expect(await store.getCustomerWalletByAddress('')).toBeNull();
        expect(await store.getCustomerWalletByAddress('   ')).toBeNull();
        expect(await store.getCustomerWalletByAddress('0xdeadbeef')).toBeNull();

        await store.upsertCustomerWallet({
          customerId: 'cust_charlie',
          workspaceId: 'ws_demo_stellar',
          whatsappUserId: '15550000003',
          displayName: 'Charlie',
          stellarNetwork: 'stellar-testnet',
          stellarAddress: 'CC66Q2WFBND6V4UEB7RD4SAXSVIWMD6RA4X3U32ELVFGXV5PJK4T4VSZ',
          stellarDeployed: true,
          arcNetwork: 'arc-testnet',
          arcAddress: '0xAbCdEf0123456789AbCdEf0123456789AbCdEf01',
          arcDeployed: true,
          passkeyCredentialId: 'cred_charlie',
          passkeyPublicKeySpki: 'spki_charlie',
          passkeyRpId: 'approve.pasillo.example',
          passkeyCounter: 1,
          holdings: [],
          createdAt: '2026-12-25T10:00:00.000Z',
          updatedAt: '2026-12-25T10:00:00.000Z',
        });

        await store.upsertCustomerWallet({
          customerId: 'cust_bravo',
          workspaceId: 'ws_demo_stellar',
          whatsappUserId: '15550000002',
          displayName: 'Bravo',
          stellarNetwork: 'stellar-testnet',
          stellarAddress: 'CB55Q2WFBND6V4UEB7RD4SAXSVIWMD6RA4X3U32ELVFGXV5PJK4T4VSZ',
          stellarDeployed: false,
          arcNetwork: 'arc-testnet',
          arcAddress: '0x2222222222222222222222222222222222222222',
          arcDeployed: false,
          passkeyCredentialId: 'cred_bravo',
          passkeyPublicKeySpki: 'spki_bravo',
          passkeyRpId: 'approve.pasillo.example',
          passkeyCounter: 0,
          holdings: [],
          createdAt: '2026-12-25T09:00:00.000Z',
          updatedAt: '2026-12-25T09:00:00.000Z',
        });

        await store.upsertCustomerWallet({
          customerId: 'cust_alpha',
          workspaceId: 'ws_demo_stellar',
          whatsappUserId: '15550000001',
          displayName: 'Alpha',
          stellarNetwork: 'stellar-testnet',
          stellarAddress: 'CA44Q2WFBND6V4UEB7RD4SAXSVIWMD6RA4X3U32ELVFGXV5PJK4T4VSZ',
          stellarDeployed: true,
          arcNetwork: 'arc-testnet',
          arcAddress: '0x1111111111111111111111111111111111111111',
          arcDeployed: true,
          passkeyCredentialId: 'cred_alpha',
          passkeyPublicKeySpki: 'spki_alpha',
          passkeyRpId: 'approve.pasillo.example',
          passkeyCounter: 0,
          holdings: [],
          createdAt: '2026-12-25T09:00:00.000Z',
          updatedAt: '2026-12-25T09:00:00.000Z',
        });

        const listed = await store.listCustomerWallets();
        expect(listed.map((w) => w.customerId)).toEqual([
          'cust_alpha',
          'cust_bravo',
          'cust_charlie',
        ]);

        const byStellarExact = await store.getCustomerWalletByAddress(
          '  CC66Q2WFBND6V4UEB7RD4SAXSVIWMD6RA4X3U32ELVFGXV5PJK4T4VSZ  '
        );
        expect(byStellarExact?.customerId).toBe('cust_charlie');

        const byStellarWrongCase = await store.getCustomerWalletByAddress(
          'cc66q2wfbnd6v4ueb7rd4saxsviwmd6ra4x3u32elvfgxv5pjk4t4vsz'
        );
        expect(byStellarWrongCase).toBeNull();

        const byArcLower = await store.getCustomerWalletByAddress(
          '0xabcdef0123456789abcdef0123456789abcdef01'
        );
        expect(byArcLower?.customerId).toBe('cust_charlie');

        expect(
          await store.getCustomerWalletByAddress('0x2222222222222222222222222222222222222222')
        ).toBeNull();
        const byArcUpper = await store.getCustomerWalletByAddress(
          '  0XABCDEF0123456789ABCDEF0123456789ABCDEF01  '
        );
        expect(byArcUpper?.customerId).toBe('cust_charlie');

        expect(await store.getCustomerWalletByAddress('')).toBeNull();
        expect(await store.getCustomerWalletByAddress('   ')).toBeNull();
        expect(
          await store.getCustomerWalletByAddress('0x9999999999999999999999999999999999999999')
        ).toBeNull();
      } finally {
        store.close?.();
      }
    });

    test(`${label}: records inbound deposits idempotently across duplicates, concurrency, logIndex, notifications, and listing`, async () => {
      const store = await create();
      try {
        expect(await store.listInboundDeposits('cust_ana')).toEqual([]);
        expect(
          await store.markInboundDepositNotified('dep_missing', {
            notifiedAt: '2026-12-25T12:00:00.000Z',
            whatsappMessageId: 'wamid.missing',
          })
        ).toBeNull();

        const first = await store.recordInboundDepositIfNew({
          id: 'dep_001',
          customerId: 'cust_ana',
          workspaceId: 'ws_demo_stellar',
          network: 'arc-testnet',
          asset: ' usdc ',
          amountMinor: '25000000',
          amountDisplayCents: 2500,
          currency: ' usd ',
          txHash: '  0xAbCdEf1234567890  ',
          senderAddress: ' 0xSender111 ',
          source: 'webhook',
          createdAt: '2026-12-25T12:00:00.000Z',
        });

        expect(first.created).toBe(true);
        const expectedFirst: InboundDepositRecord = {
          id: 'dep_001',
          customerId: 'cust_ana',
          workspaceId: 'ws_demo_stellar',
          network: 'arc-testnet',
          asset: 'USDC',
          amountMinor: '25000000',
          amountDisplayCents: 2500,
          currency: 'USD',
          txHash: '0xabcdef1234567890',
          logIndex: 0,
          senderAddress: '0xSender111',
          source: 'webhook',
          notifiedAt: null,
          whatsappMessageId: null,
          whatsappAttempt: null,
          whatsappStatus: null,
          createdAt: '2026-12-25T12:00:00.000Z',
        };
        expect(first.record).toEqual(expectedFirst);

        const dupUppercase = await store.recordInboundDepositIfNew({
          id: 'dep_001_duplicate',
          customerId: 'cust_ana',
          workspaceId: 'ws_demo_stellar',
          network: 'arc-testnet',
          asset: 'USDC',
          amountMinor: '99999999',
          amountDisplayCents: 9999,
          currency: 'USD',
          txHash: '0XABCDEF1234567890',
          logIndex: 0,
          source: 'arc_rpc_poll',
          createdAt: '2026-12-25T12:05:00.000Z',
        });
        expect(dupUppercase.created).toBe(false);
        expect(dupUppercase.record).toEqual(first.record);

        const differentLogIndex = await store.recordInboundDepositIfNew({
          id: 'dep_002',
          customerId: 'cust_ana',
          workspaceId: 'ws_demo_stellar',
          network: 'arc-testnet',
          asset: 'eurc',
          amountMinor: '10000000',
          amountDisplayCents: 1000,
          currency: 'eur',
          txHash: '0xabcdef1234567890',
          logIndex: 1,
          senderAddress: null,
          source: 'arc_rpc_poll',
          createdAt: '2026-12-25T12:01:00.000Z',
        });
        expect(differentLogIndex.created).toBe(true);
        expect(differentLogIndex.record.id).toBe('dep_002');
        expect(differentLogIndex.record.logIndex).toBe(1);
        expect(differentLogIndex.record.asset).toBe('EURC');
        expect(differentLogIndex.record.currency).toBe('EUR');
        expect(differentLogIndex.record.senderAddress).toBeNull();

        const [raceA, raceB] = await Promise.all([
          store.recordInboundDepositIfNew({
            customerId: 'cust_ana',
            workspaceId: 'ws_demo_stellar',
            network: 'stellar-testnet',
            asset: 'usdc',
            amountMinor: '50000000',
            amountDisplayCents: 5000,
            currency: 'usd',
            txHash: 'AABBCCDD11223344',
            source: 'webhook',
            createdAt: '2026-12-25T12:02:00.000Z',
          }),
          store.recordInboundDepositIfNew({
            customerId: 'cust_ana',
            workspaceId: 'ws_demo_stellar',
            network: 'stellar-testnet',
            asset: 'USDC',
            amountMinor: '50000000',
            amountDisplayCents: 5000,
            currency: 'USD',
            txHash: 'aabbccdd11223344',
            source: 'stellar_rpc_poll',
            createdAt: '2026-12-25T12:02:00.000Z',
          }),
        ]);

        const createdResults = [raceA, raceB].filter((res) => res.created);
        const existingResults = [raceA, raceB].filter((res) => !res.created);
        expect(createdResults).toHaveLength(1);
        expect(existingResults).toHaveLength(1);
        expect(raceA.record.id).toBe(raceB.record.id);
        expect(raceA.record.txHash).toBe('aabbccdd11223344');

        const notifiedFirst = await store.markInboundDepositNotified('dep_001', {
          notifiedAt: '2026-12-25T12:00:05.000Z',
          whatsappMessageId: 'wamid.first',
        });
        expect(notifiedFirst?.notifiedAt).toBe('2026-12-25T12:00:05.000Z');
        expect(notifiedFirst?.whatsappMessageId).toBe('wamid.first');

        const notifiedSecond = await store.markInboundDepositNotified('dep_001', {
          notifiedAt: '2026-12-25T12:59:59.000Z',
          whatsappMessageId: 'wamid.overwrite_attempt',
        });
        expect(notifiedSecond?.notifiedAt).toBe('2026-12-25T12:00:05.000Z');
        expect(notifiedSecond?.whatsappMessageId).toBe('wamid.first');

        const notifiedWithoutMsgId = await store.markInboundDepositNotified('dep_002', {
          notifiedAt: '2026-12-25T12:01:05.000Z',
        });
        expect(notifiedWithoutMsgId?.notifiedAt).toBe('2026-12-25T12:01:05.000Z');
        expect(notifiedWithoutMsgId?.whatsappMessageId).toBeNull();

        const notifiedFillMsgId = await store.markInboundDepositNotified('dep_002', {
          notifiedAt: '2026-12-25T12:09:00.000Z',
          whatsappMessageId: 'wamid.backfill',
        });
        expect(notifiedFillMsgId?.notifiedAt).toBe('2026-12-25T12:01:05.000Z');
        expect(notifiedFillMsgId?.whatsappMessageId).toBe('wamid.backfill');

        await store.recordInboundDepositIfNew({
          id: 'dep_003_a',
          customerId: 'cust_ana',
          workspaceId: 'ws_demo_stellar',
          network: 'stellar-mainnet',
          asset: 'USDC',
          amountMinor: '1000000',
          amountDisplayCents: 100,
          currency: 'USD',
          txHash: 'tx_tie_a',
          source: 'stellar_webhook',
          createdAt: '2026-12-25T12:05:00.000Z',
        });
        await store.recordInboundDepositIfNew({
          id: 'dep_003_b',
          customerId: 'cust_ana',
          workspaceId: 'ws_demo_stellar',
          network: 'arc-mainnet',
          asset: 'USDC',
          amountMinor: '2000000',
          amountDisplayCents: 200,
          currency: 'USD',
          txHash: 'tx_tie_b',
          source: 'goldsky_webhook',
          createdAt: '2026-12-25T12:05:00.000Z',
        });
        await store.recordInboundDepositIfNew({
          id: 'dep_other_cust',
          customerId: 'cust_bravo',
          workspaceId: 'ws_demo_stellar',
          network: 'arc-testnet',
          asset: 'USDC',
          amountMinor: '3000000',
          amountDisplayCents: 300,
          currency: 'USD',
          txHash: 'tx_other_customer',
          source: 'webhook',
          createdAt: '2026-12-25T13:00:00.000Z',
        });

        const allAna = await store.listInboundDeposits('cust_ana');
        expect(allAna.map((d) => d.id)).toEqual([
          'dep_003_b',
          'dep_003_a',
          raceA.record.id,
          'dep_002',
          'dep_001',
        ]);
        expect(allAna[0]?.source).toBe('goldsky_webhook');

        const topTwoAna = await store.listInboundDeposits('cust_ana', 2);
        expect(topTwoAna.map((d) => d.id)).toEqual(['dep_003_b', 'dep_003_a']);

        expect(await store.listInboundDeposits('cust_ana', 0)).toEqual([]);
        const bravoList = await store.listInboundDeposits('cust_bravo');
        expect(bravoList.map((d) => d.id)).toEqual(['dep_other_cust']);
      } finally {
        store.close?.();
      }
    });

    test(`${label}: persists wallet locale, onchain policy, and approval session locale with backwards-compatible defaults`, async () => {
      const store = await create();
      try {
        expect(await store.updateCustomerWalletLocale('cust_missing', 'es-EC')).toBeNull();
        expect(
          await store.updateCustomerWalletOnchainPolicy('cust_missing', { dailyCapCents: 10000 })
        ).toBeNull();

        const created = await store.upsertCustomerWallet({
          customerId: 'cust_locale',
          workspaceId: 'ws_demo_stellar',
          whatsappUserId: '15552223333',
          displayName: 'Sofia',
          stellarNetwork: 'stellar-testnet',
          stellarAddress: 'CD77Q2WFBND6V4UEB7RD4SAXSVIWMD6RA4X3U32ELVFGXV5PJK4T4VSZ',
          stellarDeployed: true,
          arcNetwork: 'arc-testnet',
          arcAddress: '0x7777777777777777777777777777777777777777',
          arcDeployed: true,
          passkeyCredentialId: 'cred_sofia',
          passkeyPublicKeySpki: 'spki_sofia',
          passkeyRpId: 'approve.pasillo.example',
          passkeyCounter: 1,
          holdings: [],
        });
        expect(created.locale).toBeNull();
        expect(created.onchainPolicy).toEqual({});

        const withLocale = await store.updateCustomerWalletLocale('cust_locale', '  es-EC  ');
        expect(withLocale?.locale).toBe('es-EC');

        const withPolicy = await store.updateCustomerWalletOnchainPolicy('cust_locale', {
          dailyLimitCents: 50000,
          allowedAssets: ['USDC', 'EURC'],
        });
        expect(withPolicy?.onchainPolicy).toEqual({
          dailyLimitCents: 50000,
          allowedAssets: ['USDC', 'EURC'],
        });

        const legacyUpsert = await store.upsertCustomerWallet({
          customerId: 'cust_locale',
          workspaceId: 'ws_demo_stellar',
          whatsappUserId: '15552223333',
          displayName: 'Sofia R.',
          stellarNetwork: 'stellar-testnet',
          stellarAddress: 'CD77Q2WFBND6V4UEB7RD4SAXSVIWMD6RA4X3U32ELVFGXV5PJK4T4VSZ',
          stellarDeployed: true,
          arcNetwork: 'arc-testnet',
          arcAddress: '0x7777777777777777777777777777777777777777',
          arcDeployed: true,
          passkeyCredentialId: 'cred_sofia',
          passkeyPublicKeySpki: 'spki_sofia',
          passkeyRpId: 'approve.pasillo.example',
          passkeyCounter: 2,
          holdings: [],
        });
        expect(legacyUpsert.locale).toBe('es-EC');
        expect(legacyUpsert.onchainPolicy).toEqual({
          dailyLimitCents: 50000,
          allowedAssets: ['USDC', 'EURC'],
        });

        const explicitUpdate = await store.upsertCustomerWallet({
          customerId: 'cust_locale',
          workspaceId: 'ws_demo_stellar',
          whatsappUserId: '15552223333',
          displayName: 'Sofia R.',
          stellarNetwork: 'stellar-testnet',
          stellarAddress: 'CD77Q2WFBND6V4UEB7RD4SAXSVIWMD6RA4X3U32ELVFGXV5PJK4T4VSZ',
          stellarDeployed: true,
          arcNetwork: 'arc-testnet',
          arcAddress: '0x7777777777777777777777777777777777777777',
          arcDeployed: true,
          passkeyCredentialId: 'cred_sofia',
          passkeyPublicKeySpki: 'spki_sofia',
          passkeyRpId: 'approve.pasillo.example',
          passkeyCounter: 3,
          holdings: [],
          locale: 'pt-BR',
          onchainPolicy: { dailyLimitCents: 25000 },
        });
        expect(explicitUpdate.locale).toBe('pt-BR');
        expect(explicitUpdate.onchainPolicy).toEqual({ dailyLimitCents: 25000 });

        const allNewKinds: WalletApprovalSessionKind[] = [
          'claimable_link',
          'policy_update',
          'guardian_update',
          'yield_deposit',
          'yield_withdraw',
          'anchor_cashout',
        ];
        const tokenHash = await hashSecretToken('session_locale_secret', 'wallet_approval');
        for (const kind of allNewKinds) {
          const saved = await store.saveWalletApprovalSession({
            intentId: `wint_${kind}`,
            approvalId: null,
            workspaceId: 'ws_demo_stellar',
            customerId: 'cust_locale',
            sessionKind: kind,
            tokenHash,
            channelThreadId: null,
            recipientDisplayName: 'Sofia',
            bankDisplayName: 'Pasillo',
            destinationCity: 'Quito',
            prepared: { action: kind },
            simulation: { ok: true },
            steps: [],
            executionResult: null,
            locale: 'fr-FR',
            expiresAt: '2026-12-26T00:00:00.000Z',
            consumedAt: null,
          });
          expect(saved.sessionKind).toBe(kind);
          expect(saved.locale).toBe('fr-FR');
        }

        const resavedWithoutLocale = await store.saveWalletApprovalSession({
          intentId: 'wint_claimable_link',
          approvalId: 'apr_link_1',
          workspaceId: 'ws_demo_stellar',
          customerId: 'cust_locale',
          sessionKind: 'claimable_link',
          tokenHash,
          channelThreadId: null,
          recipientDisplayName: 'Sofia',
          bankDisplayName: 'Pasillo',
          destinationCity: 'Quito',
          prepared: { action: 'claimable_link' },
          simulation: { ok: true },
          steps: [],
          executionResult: null,
          expiresAt: '2026-12-26T00:00:00.000Z',
          consumedAt: null,
        });
        expect(resavedWithoutLocale.locale).toBe('fr-FR');
        expect(resavedWithoutLocale.approvalId).toBe('apr_link_1');
      } finally {
        store.close?.();
      }
    });

    test(`${label}: manages claimable payment links with code-hash uniqueness, listing, and status updates`, async () => {
      const store = await create();
      try {
        expect(await store.getClaimablePaymentLink('cpl_missing')).toBeNull();
        expect(await store.getClaimablePaymentLinkByCodeHash('hash_missing')).toBeNull();
        expect(await store.listClaimablePaymentLinks('cust_ana')).toEqual([]);
        expect(
          await store.updateClaimablePaymentLinkStatus('cpl_missing', { status: 'claimed' })
        ).toBeNull();

        const link1: ClaimablePaymentLinkRecord = await store.saveClaimablePaymentLink({
          id: 'cpl_1',
          workspaceId: 'ws_demo_stellar',
          senderCustomerId: 'cust_ana',
          claimCodeHash: 'sha256_code_1',
          recipientHint: '+593999111222',
          note: 'Cinema',
          assetCode: ' usdc ',
          amountCents: 2500,
          currency: ' usd ',
          expiresAt: '2026-12-30T00:00:00.000Z',
          createdAt: '2026-12-25T10:00:00.000Z',
          updatedAt: '2026-12-25T10:00:00.000Z',
        });
        expect(link1).toEqual({
          id: 'cpl_1',
          workspaceId: 'ws_demo_stellar',
          senderCustomerId: 'cust_ana',
          kind: 'claimable_link',
          claimCodeHash: 'sha256_code_1',
          recipientHint: '+593999111222',
          note: 'Cinema',
          assetCode: 'USDC',
          amountCents: 2500,
          currency: 'USD',
          escrowMode: 'soroban_escrow',
          onchainEscrowId: null,
          status: 'staged',
          txHash: null,
          claimTxHash: null,
          claimedByCustomerId: null,
          expiresAt: '2026-12-30T00:00:00.000Z',
          createdAt: '2026-12-25T10:00:00.000Z',
          updatedAt: '2026-12-25T10:00:00.000Z',
        });
        expect(await store.getClaimablePaymentLink('cpl_1')).toEqual(link1);
        expect(await store.getClaimablePaymentLinkByCodeHash('sha256_code_1')).toEqual(link1);

        await expect(
          store.saveClaimablePaymentLink({
            id: 'cpl_dup',
            workspaceId: 'ws_demo_stellar',
            senderCustomerId: 'cust_ana',
            claimCodeHash: 'sha256_code_1',
            amountCents: 1000,
            expiresAt: '2026-12-30T00:00:00.000Z',
          })
        ).rejects.toThrow();

        const link2 = await store.saveClaimablePaymentLink({
          id: 'cpl_2',
          workspaceId: 'ws_demo_stellar',
          senderCustomerId: 'cust_ana',
          claimCodeHash: 'sha256_code_2',
          amountCents: 5000,
          escrowMode: 'claimable_balance',
          expiresAt: '2026-12-31T00:00:00.000Z',
          createdAt: '2026-12-25T11:00:00.000Z',
          updatedAt: '2026-12-25T11:00:00.000Z',
        });

        const claimed = await store.updateClaimablePaymentLinkStatus('cpl_1', {
          status: 'claimed',
          onchainEscrowId: 'escrow_001',
          txHash: 'stellar_fund_tx',
          claimTxHash: 'stellar_claim_tx',
          claimedByCustomerId: 'cust_bravo',
          updatedAt: '2026-12-25T12:00:00.000Z',
        });
        expect(claimed?.status).toBe('claimed');
        expect(claimed?.onchainEscrowId).toBe('escrow_001');
        const replay = {
          ...link1,
          status: 'funded',
          onchainEscrowId: 'escrow_001',
          txHash: 'stellar_fund_tx',
          expiresAt: '2027-03-30T00:00:00.000Z',
        };
        expect(await store.saveClaimablePaymentLink(replay)).toEqual(claimed!);
        await expect(
          store.saveClaimablePaymentLink({ ...replay, senderCustomerId: 'cust_else' })
        ).rejects.toThrow();
        await expect(
          store.saveClaimablePaymentLink({ ...replay, amountCents: 1 })
        ).rejects.toThrow();
        expect(
          await store.updateClaimablePaymentLinkStatus('cpl_1', {
            expectedStatus: 'claimed',
            expectedClaimTxHash: 'other_tx',
            status: 'funded',
          })
        ).toBeNull();
        expect(await store.getClaimablePaymentLink('cpl_1')).toEqual(claimed!);
        expect(claimed?.txHash).toBe('stellar_fund_tx');
        expect(claimed?.claimTxHash).toBe('stellar_claim_tx');
        expect(claimed?.claimedByCustomerId).toBe('cust_bravo');
        expect(claimed?.createdAt).toBe('2026-12-25T10:00:00.000Z');

        expect(await store.getClaimablePaymentLinkByTransaction('STELLAR_FUND_TX')).toEqual(
          claimed
        );
        expect(await store.getClaimablePaymentLinkByTransaction('stellar_claim_tx')).toEqual(
          claimed
        );
        expect(
          await store.updateClaimablePaymentLinkStatus('cpl_1', {
            status: 'expired',
            expectedStatus: 'staged',
          })
        ).toBeNull();
        const locks = await Promise.all(
          ['cust_a', 'cust_b'].map((claimedByCustomerId) =>
            store.updateClaimablePaymentLinkStatus(link2.id, {
              status: 'redeeming',
              expectedStatus: link2.status,
              claimedByCustomerId,
            })
          )
        );
        expect(locks.filter(Boolean)).toHaveLength(1);
        await expect(
          store.updateClaimablePaymentLinkStatus(link2.id, { claimTxHash: 'STELLAR_CLAIM_TX' })
        ).rejects.toThrow();

        const listed = await store.listClaimablePaymentLinks('cust_ana');
        expect(listed.map((item) => item.id)).toEqual([link2.id, link1.id]);
        expect(await store.listClaimablePaymentLinks('cust_ana', 1)).toHaveLength(1);
        expect(await store.listClaimablePaymentLinks('cust_ana', 0)).toEqual([]);
      } finally {
        store.close?.();
      }
    });

    test(`${label}: manages wallet guardians with upsert, per-customer listing, and recovery patches`, async () => {
      const store = await create();
      try {
        expect(await store.listWalletGuardians('cust_ana')).toEqual([]);
        expect(
          await store.updateWalletGuardianStatus('grd_missing', { status: 'active' })
        ).toBeNull();

        const g1: WalletGuardianRecord = await store.upsertWalletGuardian({
          id: 'grd_1',
          customerId: 'cust_ana',
          guardianLabel: 'Mom',
          guardianWaId: '15551110001',
          signerKey: 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF',
          createdAt: '2026-12-25T09:00:00.000Z',
          updatedAt: '2026-12-25T09:00:00.000Z',
        });
        expect(g1).toEqual({
          id: 'grd_1',
          customerId: 'cust_ana',
          guardianLabel: 'Mom',
          guardianWaId: '15551110001',
          signerKey: 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF',
          policyType: 'threshold',
          contextRuleId: null,
          weight: 1,
          status: 'pending',
          recoveryStatus: null,
          recoveryUnlockAt: null,
          recoveryNewPasskeySpki: null,
          createdAt: '2026-12-25T09:00:00.000Z',
          updatedAt: '2026-12-25T09:00:00.000Z',
        });

        await store.upsertWalletGuardian({
          id: 'grd_2',
          customerId: 'cust_ana',
          guardianLabel: 'Brother',
          signerKey: 'GBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB4',
          weight: 2,
          status: 'active',
          contextRuleId: 4,
          createdAt: '2026-12-25T10:00:00.000Z',
          updatedAt: '2026-12-25T10:00:00.000Z',
        });
        await store.upsertWalletGuardian({
          id: 'grd_other',
          customerId: 'cust_bravo',
          guardianLabel: 'Partner',
          signerKey: 'GCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCK',
          createdAt: '2026-12-25T08:00:00.000Z',
          updatedAt: '2026-12-25T08:00:00.000Z',
        });

        const updated = await store.updateWalletGuardianStatus('grd_1', {
          status: 'active',
          contextRuleId: 3,
          recoveryStatus: 'timelocked',
          recoveryUnlockAt: '2026-12-27T09:00:00.000Z',
          recoveryNewPasskeySpki: 'spki_recovery_new',
          updatedAt: '2026-12-25T11:00:00.000Z',
        });
        expect(updated?.status).toBe('active');
        expect(updated?.contextRuleId).toBe(3);
        expect(updated?.recoveryStatus).toBe('timelocked');
        expect(updated?.recoveryUnlockAt).toBe('2026-12-27T09:00:00.000Z');
        expect(updated?.recoveryNewPasskeySpki).toBe('spki_recovery_new');

        const anaGuardians = await store.listWalletGuardians('cust_ana');
        expect(anaGuardians.map((g) => g.id)).toEqual(['grd_1', 'grd_2']);
        expect((await store.listWalletGuardians('cust_bravo')).map((g) => g.id)).toEqual([
          'grd_other',
        ]);
      } finally {
        store.close?.();
      }
    });

    test(`${label}: a replaced Didit session rejects late provider decisions atomically`, async () => {
      const store = await create();
      try {
        const old = await store.upsertCustomerCompliance({
          customerId: 'ana',
          diditSessionId: 'old',
        });
        const next = await store.upsertCustomerCompliance({
          customerId: 'ana',
          diditSessionId: 'fresh',
        });
        await expect(
          store.upsertCustomerCompliance({
            customerId: 'ana',
            kycStatus: 'approved',
            expected: old,
          })
        ).rejects.toThrow('DIDIT_BINDING_CHANGED');
        expect(await store.getCustomerCompliance('ana')).toEqual(next);
        const current = await store.upsertCustomerCompliance({
          customerId: 'ana',
          expected: next,
          kycStatus: 'approved',
        });
        expect(current).toMatchObject({ diditSessionId: 'fresh', kycStatus: 'approved' });
        await expect(
          store.upsertCustomerCompliance({
            customerId: 'ana',
            kycStatus: 'in_progress',
            expected: next,
          })
        ).rejects.toThrow('DIDIT_BINDING_CHANGED');
      } finally {
        store.close?.();
      }
    });

    test(`${label}: binds SEP-24 references and transfer hashes once, with atomic revisions`, async () => {
      const store = await create();
      try {
        const key = {
          network: 'stellar-testnet',
          externalTxId: 'sep-123',
          anchorDomain: 'testanchor.stellar.org',
        } as const;
        const input = {
          ...key,
          customerId: 'cust_ana',
          walletAddress: 'wallet-ana',
          workspaceId: 'ws_1',
          kind: 'deposit',
          assetCode: 'USDC',
          amountCents: 147,
          expiresAt: '2026-12-26T11:30:00.000Z',
        };
        const s = await store.saveAnchorSession(input);
        expect(await store.getAnchorSessionByExternal(key)).toEqual(s);
        expect(
          await store.getAnchorSessionByExternal({ ...key, network: 'stellar-mainnet' })
        ).toBeNull();
        await expect(
          store.saveAnchorSession({ ...input, customerId: 'cust_else' })
        ).rejects.toThrow();
        await expect(
          store.saveAnchorSession({ ...input, id: s.id, walletAddress: 'else' })
        ).rejects.toThrow();
        expect(await store.updateAnchorSessionStatus(s.id, { status: 'completed' })).toBeNull();
        const hash = 'a'.repeat(64);
        const patch = {
          stellarTxHash: hash,
          settlement: { providerStatus: 'completed' },
          expectedRevision: s.revision,
        };
        const updates = await Promise.all([
          store.updateAnchorSessionStatus(s.id, patch),
          store.updateAnchorSessionStatus(s.id, patch),
        ]);
        expect(updates.filter(Boolean)).toHaveLength(1);
        expect(await store.getAnchorSession(s.id)).toMatchObject({
          revision: 1,
          settlement: patch.settlement,
          stellarTxHash: hash,
          walletAddress: input.walletAddress,
        });
        const another = await store.saveAnchorSession({ ...input, externalTxId: 'sep-456' });
        await expect(store.updateAnchorSessionStatus(another.id, patch)).rejects.toThrow();
        const found = await store.listAnchorSessionsByTransaction({
          network: key.network,
          txHash: hash,
        });
        expect(found.map((row) => row.id)).toEqual([s.id]);
      } finally {
        store.close?.();
      }
    });

    test(`${label}: persists SEP-24 anchor sessions with lookup, ordered listing, and status updates`, async () => {
      const store = await create();
      try {
        expect(await store.getAnchorSession('anc_missing')).toBeNull();
        expect(await store.listAnchorSessions('cust_ana')).toEqual([]);
        expect(
          await store.updateAnchorSessionStatus('anc_missing', { status: 'completed' })
        ).toBeNull();

        const s1: AnchorSessionRecord = await store.saveAnchorSession({
          id: 'anc_1',
          customerId: 'cust_ana',
          workspaceId: 'ws_demo_stellar',
          anchorDomain: 'testanchor.stellar.org',
          kind: 'withdraw',
          assetCode: ' usdc ',
          amountCents: 15000,
          interactiveUrl: 'https://testanchor.stellar.org/sep24/interactive?id=1',
          expiresAt: '2026-12-26T00:00:00.000Z',
          createdAt: '2026-12-25T10:00:00.000Z',
          updatedAt: '2026-12-25T10:00:00.000Z',
        });
        expect(s1.assetCode).toBe('USDC');
        expect(s1.status).toBe('initiated');
        expect(await store.getAnchorSession('anc_1')).toEqual(s1);

        await store.saveAnchorSession({
          id: 'anc_2',
          customerId: 'cust_ana',
          workspaceId: 'ws_demo_stellar',
          anchorDomain: 'testanchor.stellar.org',
          kind: 'deposit',
          expiresAt: '2026-12-26T01:00:00.000Z',
          createdAt: '2026-12-25T11:00:00.000Z',
          updatedAt: '2026-12-25T11:00:00.000Z',
        });

        const updated = await store.updateAnchorSessionStatus('anc_1', {
          status: 'pending_user_transfer_start',
          externalTxId: 'anchor_ext_99',
          memo: 'MEMO12345',
          stellarTxHash: 'stellar_cashout_tx_1',
          updatedAt: '2026-12-25T12:00:00.000Z',
        });
        expect(updated?.status).toBe('pending_user_transfer_start');
        expect(updated?.externalTxId).toBe('anchor_ext_99');
        expect(updated?.memo).toBe('MEMO12345');
        expect(updated?.stellarTxHash).toBe('stellar_cashout_tx_1');

        const listed = await store.listAnchorSessions('cust_ana');
        expect(listed.map((s) => s.id)).toEqual(['anc_2', 'anc_1']);
        expect(await store.listAnchorSessions('cust_ana', 1)).toHaveLength(1);
        expect(await store.listAnchorSessions('cust_ana', 0)).toEqual([]);
        const owner = {
          workspaceId: 'ws_demo_stellar',
          network: 'stellar-testnet' as const,
          walletAddress: 'owned',
        };
        const cash = {
          ...owner,
          customerId: 'cust_ana',
          anchorDomain: 'testanchor.stellar.org',
          kind: 'deposit',
          createdAt: s1.createdAt,
          expiresAt: s1.expiresAt,
        };
        for (const row of [
          { id: 'page1' },
          { id: 'page2' },
          { id: 'page3', walletAddress: 'other' },
          { id: 'page4', network: 'stellar-mainnet' as const },
        ])
          await store.saveAnchorSession({ ...cash, ...row });
        expect(
          (await store.listAnchorSessions(cash.customerId, 1, owner)).map((s) => s.id)
        ).toEqual(['page2']);
        expect(
          (
            await store.listAnchorSessions(cash.customerId, 2, {
              ...owner,
              after: { id: 'page2', createdAt: s1.createdAt },
            })
          ).map((s) => s.id)
        ).toEqual(['page1']);
        expect(
          await store.listAnchorSessions(cash.customerId, 5, { ...owner, workspaceId: 'other' })
        ).toEqual([]);
      } finally {
        store.close?.();
      }
    });

    test(`${label}: upserts yield positions idempotently by (customerId, vaultAddress) and lists newest updates first`, async () => {
      const store = await create();
      try {
        expect(await store.listYieldPositions('cust_ana')).toEqual([]);

        const pos1: YieldPositionRecord = await store.upsertYieldPosition({
          id: 'yld_1',
          customerId: 'cust_ana',
          protocol: 'defindex',
          vaultAddress: 'CVAULT_USDC_1',
          assetCode: ' usdc ',
          principalUnits: '100000000',
          sharesUnits: '99500000',
          usdEquivalentCents: 10000,
          apyBps: 485,
          lastTxHash: 'tx_dep_1',
          createdAt: '2026-12-25T10:00:00.000Z',
          updatedAt: '2026-12-25T10:00:00.000Z',
        });
        expect(pos1.id).toBe('yld_1');
        expect(pos1.assetCode).toBe('USDC');

        const pos1Updated = await store.upsertYieldPosition({
          customerId: 'cust_ana',
          protocol: 'defindex',
          vaultAddress: 'CVAULT_USDC_1',
          principalUnits: '250000000',
          sharesUnits: '248000000',
          usdEquivalentCents: 25120,
          apyBps: 510,
          lastTxHash: 'tx_dep_2',
          updatedAt: '2026-12-25T12:00:00.000Z',
        });
        expect(pos1Updated.id).toBe('yld_1');
        expect(pos1Updated.createdAt).toBe('2026-12-25T10:00:00.000Z');
        expect(pos1Updated.principalUnits).toBe('250000000');
        expect(pos1Updated.usdEquivalentCents).toBe(25120);
        expect(pos1Updated.apyBps).toBe(510);

        const pos2 = await store.upsertYieldPosition({
          id: 'yld_2',
          customerId: 'cust_ana',
          protocol: 'blend',
          vaultAddress: 'CVAULT_EURC_2',
          assetCode: 'eurc',
          principalUnits: '50000000',
          sharesUnits: '50000000',
          usdEquivalentCents: 5400,
          apyBps: 390,
          createdAt: '2026-12-25T11:00:00.000Z',
          updatedAt: '2026-12-25T11:00:00.000Z',
        });

        await store.upsertYieldPosition({
          id: 'yld_bravo',
          customerId: 'cust_bravo',
          protocol: 'defindex',
          vaultAddress: 'CVAULT_USDC_1',
          principalUnits: '10000000',
          sharesUnits: '10000000',
          usdEquivalentCents: 1000,
          apyBps: 510,
        });

        const anaPositions = await store.listYieldPositions('cust_ana');
        expect(anaPositions.map((p) => p.id)).toEqual([pos1Updated.id, pos2.id]);
        expect(await store.listYieldPositions('cust_bravo')).toHaveLength(1);
      } finally {
        store.close?.();
      }
    });

    test(`${label}: creates, filters, and updates FX rate alerts`, async () => {
      const store = await create();
      try {
        expect(await store.listFxRateAlerts()).toEqual([]);
        expect(await store.updateFxRateAlert('fxa_missing', { status: 'cancelled' })).toBeNull();

        const a1: FxRateAlertRecord = await store.createFxRateAlert({
          id: 'fxa_1',
          workspaceId: 'ws_demo_stellar',
          customerId: 'cust_ana',
          whatsappUserId: '15551234567',
          baseCurrency: ' usd ',
          quoteCurrency: ' mxn ',
          direction: 'above',
          targetRateMicros: 20_500_000,
          createdAt: '2026-12-25T10:00:00.000Z',
          updatedAt: '2026-12-25T10:00:00.000Z',
        });
        expect(a1.baseCurrency).toBe('USD');
        expect(a1.quoteCurrency).toBe('MXN');
        expect(a1.status).toBe('active');
        expect(a1.targetRateMicros).toBe(20_500_000);

        const a2 = await store.createFxRateAlert({
          id: 'fxa_2',
          workspaceId: 'ws_demo_stellar',
          customerId: 'cust_ana',
          baseCurrency: 'eur',
          quoteCurrency: 'usd',
          direction: 'below',
          targetRateMicros: 1_050_000,
          status: 'paused',
          createdAt: '2026-12-25T11:00:00.000Z',
          updatedAt: '2026-12-25T11:00:00.000Z',
        });

        const a3 = await store.createFxRateAlert({
          id: 'fxa_3',
          workspaceId: 'ws_demo_stellar',
          customerId: 'cust_bravo',
          baseCurrency: 'USD',
          quoteCurrency: 'MXN',
          direction: 'below',
          targetRateMicros: 19_000_000,
          createdAt: '2026-12-25T12:00:00.000Z',
          updatedAt: '2026-12-25T12:00:00.000Z',
        });

        expect((await store.listFxRateAlerts()).map((a) => a.id)).toEqual([a3.id, a2.id, a1.id]);
        expect((await store.listFxRateAlerts({ customerId: 'cust_ana' })).map((a) => a.id)).toEqual(
          [a2.id, a1.id]
        );
        expect((await store.listFxRateAlerts({ status: 'active' })).map((a) => a.id)).toEqual([
          a3.id,
          a1.id,
        ]);
        expect(
          (await store.listFxRateAlerts({ customerId: 'cust_ana', status: 'active' })).map(
            (a) => a.id
          )
        ).toEqual([a1.id]);
        expect(
          (
            await store.listFxRateAlerts({
              status: 'active',
              baseCurrency: 'usd',
              quoteCurrency: 'mxn',
            })
          ).map((a) => a.id)
        ).toEqual([a3.id, a1.id]);

        const triggered = await store.updateFxRateAlert('fxa_1', {
          status: 'triggered',
          lastTriggeredAt: '2026-12-25T13:00:00.000Z',
          cooldownUntil: '2026-12-25T19:00:00.000Z',
          updatedAt: '2026-12-25T13:00:00.000Z',
        });
        expect(triggered?.status).toBe('triggered');
        expect(triggered?.lastTriggeredAt).toBe('2026-12-25T13:00:00.000Z');
        expect(triggered?.cooldownUntil).toBe('2026-12-25T19:00:00.000Z');
        expect((await store.listFxRateAlerts({ status: 'triggered' })).map((a) => a.id)).toEqual([
          'fxa_1',
        ]);
      } finally {
        store.close?.();
      }
    });

    test(`${label}: supports extended WalletApprovalSessionKind variants`, async () => {
      const store = await create();
      try {
        const kinds: WalletApprovalSessionKind[] = [
          'session_delegation',
          'payment_request',
          'treasury_transfer',
        ];
        const savedAll = await Promise.all(
          kinds.map((kind) =>
            store.saveWalletApprovalSession({
              intentId: `wint_${kind}`,
              approvalId: `apr_${kind}`,
              workspaceId: 'ws_demo_stellar',
              customerId: 'cust_ana',
              sessionKind: kind,
              tokenHash: `hash_${kind}`,
              channelThreadId: '15551234567',
              recipientDisplayName: 'Test Target',
              bankDisplayName: 'Test Rail',
              destinationCity: 'CDMX',
              prepared: { kind },
              simulation: { ok: true },
              steps: [],
              executionResult: null,
              expiresAt: '2026-12-30T00:00:00.000Z',
              consumedAt: null,
            })
          )
        );
        const fetchedAll = await Promise.all(
          kinds.map((kind) => store.getWalletApprovalSession(`wint_${kind}`))
        );
        for (let i = 0; i < kinds.length; i += 1) {
          expect(savedAll[i]?.sessionKind).toBe(kinds[i]);
          expect(fetchedAll[i]?.sessionKind).toBe(kinds[i]);
        }
      } finally {
        store.close?.();
      }
    });

    test(`${label}: manages beneficiaries with upsert, last-used ordering, workspace filtering, touch, and customer-scoped delete`, async () => {
      const store = await create();
      try {
        expect(await store.getBeneficiary('ben_missing')).toBeNull();
        expect(await store.listBeneficiaries('cust_ana')).toEqual([]);
        expect(await store.touchBeneficiaryUsed('ben_missing')).toBeNull();
        expect(await store.deleteBeneficiary('ben_missing', 'cust_ana')).toBe(false);

        const b1: BeneficiaryRecord = await store.upsertBeneficiary({
          id: 'ben_1',
          workspaceId: 'ws_1',
          customerId: 'cust_ana',
          fullName: 'Maria Lopez',
          countryCode: ' mx ',
          city: 'Guadalajara',
          bankCode: '012',
          bankName: 'BBVA Mexico',
          accountType: 'clabe',
          accountNumber: '012345678901234567',
          metadata: { relationship: 'mother' },
          createdAt: '2026-12-25T10:00:00.000Z',
          updatedAt: '2026-12-25T10:00:00.000Z',
        });
        expect(b1.countryCode).toBe('MX');
        expect(b1.deliveryRail).toBe('bank_deposit');
        expect(b1.lastUsedAt).toBeNull();
        expect(b1.metadata).toEqual({ relationship: 'mother' });
        expect(await store.getBeneficiary('ben_1')).toEqual(b1);

        const b1Updated = await store.upsertBeneficiary({
          id: 'ben_1',
          workspaceId: 'ws_1',
          customerId: 'cust_ana',
          fullName: 'Maria Elena Lopez',
          countryCode: 'mx',
          documentId: 'CURP12345',
          updatedAt: '2026-12-25T10:05:00.000Z',
        });
        expect(b1Updated.createdAt).toBe('2026-12-25T10:00:00.000Z');
        expect(b1Updated.fullName).toBe('Maria Elena Lopez');
        expect(b1Updated.bankName).toBe('BBVA Mexico');
        expect(b1Updated.documentId).toBe('CURP12345');

        await store.upsertBeneficiary({
          id: 'ben_2',
          workspaceId: 'ws_1',
          customerId: 'cust_ana',
          fullName: 'Carlos Ruiz',
          countryCode: 'CO',
          deliveryRail: 'mobile_wallet',
          walletProvider: 'Nequi',
          phoneNumber: '+573001112233',
          lastUsedAt: '2026-12-25T11:00:00.000Z',
          createdAt: '2026-12-25T09:00:00.000Z',
          updatedAt: '2026-12-25T11:00:00.000Z',
        });

        await store.upsertBeneficiary({
          id: 'ben_3',
          workspaceId: 'ws_2',
          customerId: 'cust_ana',
          fullName: 'Lucia Vega',
          countryCode: 'GT',
          deliveryRail: 'cash_pickup',
          pickupPartner: 'Elektra',
          lastUsedAt: '2026-12-25T12:00:00.000Z',
          createdAt: '2026-12-25T08:00:00.000Z',
          updatedAt: '2026-12-25T12:00:00.000Z',
        });

        expect((await store.listBeneficiaries('cust_ana')).map((b) => b.id)).toEqual([
          'ben_3',
          'ben_2',
          'ben_1',
        ]);
        expect((await store.listBeneficiaries('cust_ana', 'ws_1')).map((b) => b.id)).toEqual([
          'ben_2',
          'ben_1',
        ]);

        const touched = await store.touchBeneficiaryUsed('ben_1', '2026-12-25T13:00:00.000Z');
        expect(touched?.lastUsedAt).toBe('2026-12-25T13:00:00.000Z');
        expect((await store.listBeneficiaries('cust_ana')).map((b) => b.id)).toEqual([
          'ben_1',
          'ben_3',
          'ben_2',
        ]);

        expect(await store.deleteBeneficiary('ben_1', 'cust_other')).toBe(false);
        expect(await store.getBeneficiary('ben_1')).not.toBeNull();
        expect(await store.deleteBeneficiary('ben_1', 'cust_ana')).toBe(true);
        expect(await store.getBeneficiary('ben_1')).toBeNull();
      } finally {
        store.close?.();
      }
    });

    test(`${label}: saves remittance settlements idempotently on idempotencyKey with reference lookup, listing, and patches`, async () => {
      const store = await create();
      try {
        expect(await store.getRemittanceSettlement('stl_missing')).toBeNull();
        expect(await store.getRemittanceSettlementByReference('FX-MISSING')).toBeNull();
        expect(await store.getRemittanceSettlementByIdempotencyKey('idem_missing')).toBeNull();
        expect(
          await store.updateRemittanceSettlement('stl_missing', { status: 'failed' })
        ).toBeNull();

        const s1: RemittanceSettlementRecord = await store.saveRemittanceSettlement({
          settlementId: 'stl_1',
          workspaceId: 'ws_demo_stellar',
          customerId: 'cust_ana',
          quoteId: 'q_1',
          beneficiaryId: 'ben_1',
          corridor: 'US-MX',
          sendCurrency: ' usd ',
          receiveCurrency: ' mxn ',
          sendAmountCents: 10000,
          feeCents: 299,
          receiveAmountCents: 201500,
          fxRate: '20.150000',
          idempotencyKey: 'idem_stl_1',
          referenceCode: 'FX-2026-0001',
          metadata: { channel: 'whatsapp' },
          createdAt: '2026-12-25T10:00:00.000Z',
          updatedAt: '2026-12-25T10:00:00.000Z',
        });
        expect(s1.sendCurrency).toBe('USD');
        expect(s1.receiveCurrency).toBe('MXN');
        expect(s1.deliveryRail).toBe('bank_deposit');
        expect(s1.sourceChain).toBe('XLM');
        expect(s1.status).toBe('quoted');

        const retryDifferentId = await store.saveRemittanceSettlement({
          settlementId: 'stl_retry_diff',
          workspaceId: 'ws_demo_stellar',
          customerId: 'cust_ana',
          quoteId: 'q_other',
          corridor: 'US-MX',
          sendCurrency: 'USD',
          receiveCurrency: 'MXN',
          sendAmountCents: 99999,
          feeCents: 0,
          receiveAmountCents: 1,
          idempotencyKey: 'idem_stl_1',
          referenceCode: 'FX-2026-RETRY',
        });
        expect(retryDifferentId).toEqual(s1);

        const retrySameId = await store.saveRemittanceSettlement({
          settlementId: 'stl_1',
          workspaceId: 'ws_demo_stellar',
          customerId: 'cust_ana',
          quoteId: 'q_1',
          corridor: 'US-MX',
          sendCurrency: 'USD',
          receiveCurrency: 'MXN',
          sendAmountCents: 10000,
          feeCents: 299,
          receiveAmountCents: 201500,
          idempotencyKey: 'idem_stl_1',
          referenceCode: 'FX-2026-0001',
        });
        expect(retrySameId).toEqual(s1);

        await expect(
          store.saveRemittanceSettlement({
            settlementId: 'stl_conflict_ref',
            workspaceId: 'ws_demo_stellar',
            customerId: 'cust_ana',
            quoteId: 'q_2',
            corridor: 'US-MX',
            sendCurrency: 'USD',
            receiveCurrency: 'MXN',
            sendAmountCents: 5000,
            feeCents: 100,
            receiveAmountCents: 100000,
            idempotencyKey: 'idem_stl_other',
            referenceCode: 'FX-2026-0001',
          })
        ).rejects.toThrow();

        expect(await store.getRemittanceSettlement('stl_1')).toEqual(s1);
        expect(await store.getRemittanceSettlementByReference('FX-2026-0001')).toEqual(s1);
        expect(await store.getRemittanceSettlementByIdempotencyKey('idem_stl_1')).toEqual(s1);

        const s2 = await store.saveRemittanceSettlement({
          settlementId: 'stl_2',
          workspaceId: 'ws_demo_stellar',
          customerId: 'cust_ana',
          quoteId: 'q_2',
          corridor: 'US-CO',
          deliveryRail: 'mobile_wallet',
          sendCurrency: 'USD',
          receiveCurrency: 'COP',
          sendAmountCents: 5000,
          feeCents: 199,
          receiveAmountCents: 21000000,
          idempotencyKey: 'idem_stl_2',
          createdAt: '2026-12-25T11:00:00.000Z',
          updatedAt: '2026-12-25T11:00:00.000Z',
        });

        const updated = await store.updateRemittanceSettlement('stl_1', {
          status: 'settled',
          walletTxHash: 'stellar_tx_abc',
          providerName: 'bitso_spei',
          providerReference: 'SPEI-998877',
          receiptUrl: 'https://receipts.pasillo.example/FX-2026-0001',
          metadata: { channel: 'whatsapp', settledVia: 'spei', approvalId: 'apr_paid' },
          updatedAt: '2026-12-25T12:00:00.000Z',
        });
        expect(updated?.status).toBe('settled');
        expect(updated?.walletTxHash).toBe('stellar_tx_abc');
        expect(updated?.providerName).toBe('bitso_spei');
        expect(updated?.providerReference).toBe('SPEI-998877');
        expect(updated?.receiptUrl).toBe('https://receipts.pasillo.example/FX-2026-0001');
        expect(updated?.metadata).toEqual({
          channel: 'whatsapp',
          settledVia: 'spei',
          approvalId: 'apr_paid',
        });
        const owner = { workspaceId: s1.workspaceId, customerId: s1.customerId };
        for (const lookup of [
          { referenceOrId: s1.settlementId },
          { referenceOrId: s1.referenceCode },
          { txHash: 'STELLAR_TX_ABC' },
          { approvalId: 'apr_paid' },
        ]) {
          expect(await store.findRemittanceSettlement({ ...owner, ...lookup })).toEqual(updated);
          expect(
            await store.findRemittanceSettlement({ ...owner, ...lookup, customerId: 'other' })
          ).toBeNull();
          expect(
            await store.findRemittanceSettlement({ ...owner, ...lookup, workspaceId: 'other' })
          ).toBeNull();
        }
        expect(await store.findRemittanceSettlement(owner)).toEqual(s2);
        expect(
          await store.findRemittanceSettlement({
            ...owner,
            txHash: 'wrong',
            approvalId: 'apr_paid',
          })
        ).toBeNull();

        expect(
          (await store.listRemittanceSettlements('cust_ana')).map((s) => s.settlementId)
        ).toEqual([s2.settlementId, s1.settlementId]);
        expect(await store.listRemittanceSettlements('cust_ana', 1)).toHaveLength(1);
        expect(await store.listRemittanceSettlements('cust_ana', 0)).toEqual([]);
      } finally {
        store.close?.();
      }
    });

    test(`${label}: drives referral code issuance, case-insensitive lookup, guarded claims, and single qualification`, async () => {
      const store = await create();
      try {
        expect(await store.getReferralByCode('FLX-MISSING')).toBeNull();
        expect(await store.claimReferral('FLX-MISSING', 'cust_bob')).toBeNull();
        expect(await store.qualifyReferral('cust_bob', 'stl_1', 500)).toBeNull();

        const first: ReferralRecord = await store.getOrCreateReferralCode('ws_1', 'cust_alice');
        expect(first.status).toBe('issued');
        expect(first.referredCustomerId).toBeNull();
        expect(first.rewardCents).toBe(0);
        expect(first.currency).toBe('USD');

        const repeat = await store.getOrCreateReferralCode('ws_1', 'cust_alice');
        expect(repeat.id).toBe(first.id);
        expect(repeat.referralCode).toBe(first.referralCode);

        const lookedUp = await store.getReferralByCode(`  ${first.referralCode.toLowerCase()}  `);
        expect(lookedUp).toEqual(first);

        expect(await store.claimReferral(first.referralCode, 'cust_alice')).toBeNull();

        const claimed = await store.claimReferral(first.referralCode.toLowerCase(), 'cust_bob');
        expect(claimed?.status).toBe('claimed');
        expect(claimed?.referredCustomerId).toBe('cust_bob');

        const claimedRetry = await store.claimReferral(first.referralCode, 'cust_bob');
        expect(claimedRetry?.id).toBe(first.id);
        expect(claimedRetry?.status).toBe('claimed');

        expect(await store.claimReferral(first.referralCode, 'cust_carol')).toBeNull();

        const secondCode = await store.getOrCreateReferralCode('ws_1', 'cust_alice');
        expect(secondCode.id).not.toBe(first.id);
        expect(secondCode.status).toBe('issued');

        expect(await store.claimReferral(secondCode.referralCode, 'cust_bob')).toBeNull();

        expect(await store.qualifyReferral('cust_bob', 'unknown', 500)).toBeNull();
        const payment = await store.saveRemittanceSettlement(
          referralPayment('cust_bob', 'stl_first')
        );
        await store.updateRemittanceSettlement(payment.settlementId, { status: 'reversed' });
        expect(await store.qualifyReferral('cust_bob', payment.settlementId, 500)).toBeNull();
        await store.updateRemittanceSettlement(payment.settlementId, { status: 'paid' });
        const qualified = await store.qualifyReferral('cust_bob', 'stl_first', 500);
        expect(qualified?.status).toBe('qualified');
        expect(qualified?.qualifyingSettlementId).toBe('stl_first');
        expect(qualified?.rewardCents).toBe(500);

        const qualifiedRetry = await store.qualifyReferral('cust_bob', 'stl_first', 500);
        expect(qualifiedRetry?.id).toBe(first.id);
        expect(qualifiedRetry?.qualifyingSettlementId).toBe('stl_first');

        expect(await store.qualifyReferral('cust_bob', 'stl_second', 500)).toBeNull();

        const aliceReferrals = await store.listReferralsByReferrer('cust_alice');
        expect(aliceReferrals).toHaveLength(2);
        expect(new Set(aliceReferrals.map((r) => r.id))).toEqual(
          new Set([first.id, secondCode.id])
        );
      } finally {
        store.close?.();
      }
    });

    test(`${label}: persists workspace-scoped MCP stashes and MCP loop state`, async () => {
      const store = await create();
      try {
        expect(await store.getMcpStash('stash_missing', 'ws_1')).toBeNull();
        expect(await store.getMcpLoopState('sess_missing')).toBeNull();

        const payload = JSON.stringify({ rows: [1, 2, 3], note: 'café' });
        const expectedBytes = new TextEncoder().encode(payload).byteLength;
        const stash: McpStashRecord = await store.saveMcpStash({
          stashId: 'stash_1',
          workspaceId: 'ws_1',
          actorId: 'usr_1',
          sessionId: 'mcp_sess_1',
          toolName: 'whatsapp.list_beneficiaries',
          payloadText: payload,
          expiresAt: '2026-12-26T00:00:00.000Z',
          createdAt: '2026-12-25T10:00:00.000Z',
        });
        expect(stash.contentType).toBe('application/json');
        expect(stash.totalBytes).toBe(expectedBytes);
        expect(
          await store.getMcpStash('stash_1', 'ws_1', { nowIso: '2026-12-25T12:00:00.000Z' })
        ).toEqual(stash);
        expect(
          await store.getMcpStash('stash_1', 'ws_other', { nowIso: '2026-12-25T12:00:00.000Z' })
        ).toBeNull();

        const updatedStash = await store.saveMcpStash({
          stashId: 'stash_1',
          workspaceId: 'ws_1',
          actorId: 'usr_1',
          toolName: 'whatsapp.list_beneficiaries',
          contentType: 'text/plain',
          payloadText: 'updated',
          expiresAt: '2026-12-27T00:00:00.000Z',
          createdAt: '2099-01-01T00:00:00.000Z',
        });
        expect(updatedStash.createdAt).toBe('2026-12-25T10:00:00.000Z');
        expect(updatedStash.contentType).toBe('text/plain');
        expect(updatedStash.totalBytes).toBe(7);

        const sessionKey = 'ws_1:sess_1';
        const now = new Date('2026-12-25T10:00:00.000Z');
        const success = { fingerprint: 'fp_aaa', ok: true };
        const failure = { fingerprint: 'fp_aaa', ok: false };
        const other = { fingerprint: 'fp_bbb', ok: false };
        const record = (...outcomes: (typeof success)[]) =>
          store.recordMcpOutcomes({ sessionKey, now, ttlMs: 60_000, outcomes });
        expect(await record(success)).toEqual([1]);
        expect(await store.getMcpLoopState(sessionKey)).toEqual({
          sessionKey,
          lastFingerprint: 'fp_aaa',
          lastOk: true,
          consecutiveCount: 1,
          updatedAt: now.toISOString(),
        });
        expect(await record(success, success, failure, failure, other)).toEqual([2, 3, 1, 2, 1]);
        expect(await store.getMcpLoopState(sessionKey)).toMatchObject({
          lastFingerprint: 'fp_bbb',
          lastOk: false,
          consecutiveCount: 1,
        });
        now.setTime(now.getTime() + 59_999);
        expect(await record(other)).toEqual([2]);
        now.setTime(now.getTime() + 60_000);
        expect(await record(other, other)).toEqual([1, 2]);
      } finally {
        store.close?.();
      }
    });

    test(`${label}: manages session delegations with corridor arrays, spend tracking, and status updates`, async () => {
      const store = await create();
      try {
        expect(await store.getSessionDelegation('del_missing')).toBeNull();
        expect(await store.listSessionDelegations('cust_ana')).toEqual([]);
        expect(
          await store.updateSessionDelegation('del_missing', { status: 'revoked' })
        ).toBeNull();

        const d1: SessionDelegationRecord = await store.saveSessionDelegation({
          id: 'del_1',
          workspaceId: 'ws_demo_stellar',
          customerId: 'cust_ana',
          delegateLabel: 'WhatsApp Assistant Auto-Remittance',
          delegatePublicKey: 'GDELEGATEKEY111111111111111111111111111111111111111111111',
          scopeKind: 'remittance',
          maxPerTxCents: 2500,
          maxDailyCents: 10000,
          allowedCorridors: ['US-MX', 'US-CO'],
          expiresAt: '2026-12-31T00:00:00.000Z',
          createdAt: '2026-12-25T10:00:00.000Z',
          updatedAt: '2026-12-25T10:00:00.000Z',
        });
        expect(d1.status).toBe('staged');
        expect(d1.spentTodayCents).toBe(0);
        expect(d1.allowedCorridors).toEqual(['US-MX', 'US-CO']);
        expect(await store.getSessionDelegation('del_1')).toEqual(d1);

        const d2 = await store.saveSessionDelegation({
          id: 'del_2',
          workspaceId: 'ws_demo_stellar',
          customerId: 'cust_ana',
          delegateLabel: 'Remittance Cap',
          delegatePublicKey: 'GDELEGATEKEY222222222222222222222222222222222222222222222',
          scopeKind: 'all_bounded',
          maxPerTxCents: 5000,
          maxDailyCents: 20000,
          status: 'active',
          expiresAt: '2026-12-31T00:00:00.000Z',
          createdAt: '2026-12-25T11:00:00.000Z',
          updatedAt: '2026-12-25T11:00:00.000Z',
        });

        await store.saveSessionDelegation({
          id: 'del_other',
          workspaceId: 'ws_demo_stellar',
          customerId: 'cust_bravo',
          delegateLabel: 'Other',
          delegatePublicKey: 'GDELEGATEKEY333333333333333333333333333333333333333333333',
          scopeKind: 'fx_convert',
          maxPerTxCents: 1000,
          maxDailyCents: 5000,
          expiresAt: '2026-12-31T00:00:00.000Z',
        });

        const updated = await store.updateSessionDelegation('del_1', {
          status: 'active',
          contextRuleId: 7,
          spentTodayCents: 1500,
          spentDayIso: '2026-12-25',
          allowedCorridors: ['US-MX'],
          updatedAt: '2026-12-25T12:00:00.000Z',
        });
        expect(updated?.status).toBe('active');
        expect(updated?.contextRuleId).toBe(7);
        expect(
          await store.updateSessionDelegation('del_1', {
            expectedStatus: 'staged',
            status: 'revoked',
          })
        ).toBeNull();
        expect((await store.getSessionDelegation('del_1'))?.status).toBe('active');
        expect(updated?.spentTodayCents).toBe(1500);
        expect(updated?.spentDayIso).toBe('2026-12-25');
        expect(updated?.allowedCorridors).toEqual(['US-MX']);

        expect((await store.listSessionDelegations('cust_ana')).map((d) => d.id)).toEqual([
          d2.id,
          d1.id,
        ]);
        expect((await store.listSessionDelegations('cust_bravo')).map((d) => d.id)).toEqual([
          'del_other',
        ]);
      } finally {
        store.close?.();
      }
    });

    test(`${label}: appends WhatsApp turn history and returns the last N turns ordered oldest to newest`, async () => {
      const store = await create();
      try {
        expect(await store.listWhatsAppTurnHistory('ws_1', 'thread_1')).toEqual([]);

        const t1: WhatsAppTurnRecord = await store.appendWhatsAppTurn({
          id: 'wht_1',
          workspaceId: 'ws_1',
          channelThreadId: 'thread_1',
          role: 'user',
          content: 'Hola, quiero enviar $100 a Mexico',
          metadata: { waMessageId: 'wamid_1' },
          createdAt: '2026-12-25T10:00:00.000Z',
        });
        const t2 = await store.appendWhatsAppTurn({
          id: 'wht_2',
          workspaceId: 'ws_1',
          channelThreadId: 'thread_1',
          role: 'assistant',
          content: 'Con gusto. Tipo de cambio: 20.15 MXN/USD.',
          createdAt: '2026-12-25T10:00:01.000Z',
        });
        const t3 = await store.appendWhatsAppTurn({
          id: 'wht_z_same_ts',
          workspaceId: 'ws_1',
          channelThreadId: 'thread_1',
          role: 'user',
          content: 'A mi mama Maria',
          createdAt: '2026-12-25T10:00:02.000Z',
        });
        const t4 = await store.appendWhatsAppTurn({
          id: 'wht_a_same_ts',
          workspaceId: 'ws_1',
          channelThreadId: 'thread_1',
          role: 'assistant',
          content: 'Listo, confirma en este enlace.',
          createdAt: '2026-12-25T10:00:02.000Z',
        });

        await store.appendWhatsAppTurn({
          workspaceId: 'ws_1',
          channelThreadId: 'thread_other',
          role: 'user',
          content: 'Different thread',
          createdAt: '2026-12-25T10:00:03.000Z',
        });
        await store.appendWhatsAppTurn({
          workspaceId: 'ws_other',
          channelThreadId: 'thread_1',
          role: 'user',
          content: 'Different workspace',
          createdAt: '2026-12-25T10:00:03.000Z',
        });

        expect(t1.metadata).toEqual({ waMessageId: 'wamid_1' });
        expect((await store.listWhatsAppTurnHistory('ws_1', 'thread_1')).map((t) => t.id)).toEqual([
          t1.id,
          t2.id,
          t3.id,
          t4.id,
        ]);
        expect(
          (await store.listWhatsAppTurnHistory('ws_1', 'thread_1', 2)).map((t) => t.id)
        ).toEqual([t3.id, t4.id]);
        expect(await store.listWhatsAppTurnHistory('ws_1', 'thread_1', 0)).toEqual([]);
      } finally {
        store.close?.();
      }
    });

    test(`${label}: INV-27 atomically consumes session_delegations budget with concurrency guard and UTC day rollover`, async () => {
      const store = await create();
      try {
        await store.saveSessionDelegation({
          id: 'del_atomic',
          workspaceId: 'ws_demo_stellar',
          customerId: 'cust_ana',
          delegateLabel: 'Daily Remittance Assistant',
          delegatePublicKey: 'GDELEGATEATOMIC11111111111111111111111111111111111111111',
          scopeKind: 'remittance',
          maxPerTxCents: 2_500,
          maxDailyCents: 5_000,
          status: 'staged',
          expiresAt: '2026-12-30T00:00:00.000Z',
          createdAt: '2026-12-26T00:00:00.000Z',
          updatedAt: '2026-12-26T00:00:00.000Z',
        });

        const day1 = '2026-12-26T10:00:00.000Z';
        expect(
          await store.consumeSessionDelegationBudget({
            id: 'del_atomic',
            amountCents: 1_000,
            nowIso: day1,
          })
        ).toBeNull();

        await store.updateSessionDelegation('del_atomic', { status: 'active' });

        expect(
          await store.consumeSessionDelegationBudget({
            id: 'del_atomic',
            amountCents: 0,
            nowIso: day1,
          })
        ).toBeNull();
        expect(
          await store.consumeSessionDelegationBudget({
            id: 'del_atomic',
            amountCents: -500,
            nowIso: day1,
          })
        ).toBeNull();
        expect(
          await store.consumeSessionDelegationBudget({
            id: 'del_atomic',
            amountCents: 2_501,
            nowIso: day1,
          })
        ).toBeNull();
        expect(
          await store.consumeSessionDelegationBudget({
            id: 'del_atomic',
            amountCents: 1_000,
            nowIso: '2026-12-30T00:00:00.000Z',
          })
        ).toBeNull();

        const firstSpend = await store.consumeSessionDelegationBudget({
          id: 'del_atomic',
          amountCents: 2_500,
          nowIso: day1,
        });
        expect(firstSpend?.spentTodayCents).toBe(2_500);
        expect(firstSpend?.spentDayIso).toBe('2026-12-26');

        const [raceA, raceB] = await Promise.all([
          store.consumeSessionDelegationBudget({
            id: 'del_atomic',
            amountCents: 2_500,
            nowIso: '2026-12-26T10:05:00.000Z',
          }),
          store.consumeSessionDelegationBudget({
            id: 'del_atomic',
            amountCents: 2_500,
            nowIso: '2026-12-26T10:05:00.000Z',
          }),
        ]);
        const winners = [raceA, raceB].filter((item) => item !== null);
        expect(winners).toHaveLength(1);
        expect(winners[0]?.spentTodayCents).toBe(5_000);

        const sameDayRead = await store.getSessionDelegation('del_atomic', day1);
        expect(sameDayRead?.spentTodayCents).toBe(5_000);
        expect(effectiveSpentTodayCents(sameDayRead!, day1)).toBe(5_000);

        const day2 = '2026-12-27T00:00:01.000Z';
        expect(effectiveSpentTodayCents(sameDayRead!, day2)).toBe(0);
        const nextDayRead = await store.getSessionDelegation('del_atomic', day2);
        expect(nextDayRead?.spentTodayCents).toBe(0);
        const nextDayList = await store.listSessionDelegations('cust_ana', day2);
        expect(nextDayList[0]?.spentTodayCents).toBe(0);

        const afterRollover = await store.consumeSessionDelegationBudget({
          id: 'del_atomic',
          amountCents: 2_000,
          nowIso: day2,
        });
        expect(afterRollover?.spentTodayCents).toBe(2_000);
        expect(afterRollover?.spentDayIso).toBe('2026-12-27');
      } finally {
        store.close?.();
      }
    });

    test(`${label}: INV-28 blocks concurrent referral double-claims and qualifies only one claimed row`, async () => {
      const store = await create();
      try {
        const refA = await store.getOrCreateReferralCode('ws_1', 'cust_ref_a');
        const refB = await store.getOrCreateReferralCode('ws_1', 'cust_ref_b');

        const [claimA, claimB] = await Promise.all([
          store.claimReferral(refA.referralCode, 'cust_target'),
          store.claimReferral(refB.referralCode, 'cust_target'),
        ]);
        const claimed = [claimA, claimB].filter((row) => row !== null);
        expect(claimed).toHaveLength(1);
        expect(claimed[0]?.referredCustomerId).toBe('cust_target');
        expect(claimed[0]?.status).toBe('claimed');

        const otherCode = claimed[0]?.id === refA.id ? refB.referralCode : refA.referralCode;
        expect(await store.claimReferral(otherCode, 'cust_target')).toBeNull();

        await store.saveRemittanceSettlement(referralPayment('cust_target', 'stl_single'));
        const qualified = await store.qualifyReferral('cust_target', 'stl_single', 500);
        expect(qualified?.id).toBe(claimed[0]?.id);
        expect(qualified?.status).toBe('qualified');
        expect(qualified?.rewardCents).toBe(500);

        const allRefs = [
          ...(await store.listReferralsByReferrer('cust_ref_a')),
          ...(await store.listReferralsByReferrer('cust_ref_b')),
        ];
        expect(allRefs.filter((r) => r.status === 'qualified')).toHaveLength(1);
      } finally {
        store.close?.();
      }
    });

    test(`${label}: INV-29 isolates MCP stashes by actorId and enforces expiry`, async () => {
      const store = await create();
      try {
        const saved = await store.saveMcpStash({
          stashId: 'stash_inv29',
          workspaceId: 'ws_1',
          actorId: 'usr_owner',
          toolName: 'wallet.list_beneficiaries',
          payloadText: '{"secret":true}',
          expiresAt: '2026-12-26T12:00:00.000Z',
          createdAt: '2026-12-26T11:00:00.000Z',
        });

        expect(
          await store.getMcpStash('stash_inv29', 'ws_1', {
            actorId: 'usr_owner',
            nowIso: '2026-12-26T11:30:00.000Z',
          })
        ).toEqual(saved);

        expect(
          await store.getMcpStash('stash_inv29', 'ws_1', {
            actorId: 'usr_other_actor',
            nowIso: '2026-12-26T11:30:00.000Z',
          })
        ).toBeNull();

        expect(
          await store.getMcpStash('stash_inv29', 'ws_1', {
            actorId: 'usr_owner',
            nowIso: '2026-12-26T12:00:00.000Z',
          })
        ).toBeNull();

        expect(
          await store.getMcpStash('stash_inv29', 'ws_1', {
            nowIso: '2026-12-26T12:00:01.000Z',
          })
        ).toBeNull();
      } finally {
        store.close?.();
      }
    });

    test(`${label}: INV-30 enforces atomic inbound_deposits notification leases across concurrent webhook and reconcile`, async () => {
      const store = await create();
      try {
        const created = await store.recordInboundDepositIfNew({
          id: 'dep_inv30',
          customerId: 'cust_ana',
          workspaceId: 'ws_demo_stellar',
          network: 'stellar-testnet',
          asset: 'USDC',
          amountMinor: '50000000',
          amountDisplayCents: 500,
          currency: 'USD',
          txHash: 'tx_inv30_lease',
          source: 'stellar_webhook',
          createdAt: '2026-12-26T10:00:00.000Z',
        });
        expect(created.created).toBe(true);

        const [leaseA, leaseB] = await Promise.all([
          store.claimInboundDepositNotification('dep_inv30', 'lease:webhook'),
          store.claimInboundDepositNotification('dep_inv30', 'lease:reconcile'),
        ]);
        expect([leaseA, leaseB].filter(Boolean)).toHaveLength(1);

        const winnerLease = leaseA ? 'lease:webhook' : 'lease:reconcile';
        const loserLease = leaseA ? 'lease:reconcile' : 'lease:webhook';

        await store.releaseInboundDepositNotification('dep_inv30', loserLease);
        expect(await store.claimInboundDepositNotification('dep_inv30', 'lease:third')).toBe(false);

        await store.releaseInboundDepositNotification('dep_inv30', winnerLease);
        expect(await store.claimInboundDepositNotification('dep_inv30', 'lease:retry')).toBe(true);

        expect(
          await store.markInboundDepositNotified('dep_inv30', {
            notifiedAt: '2026-12-26T10:00:00.000Z',
            whatsappMessageId: 'wamid.lost',
            leaseMarker: winnerLease,
          })
        ).toBeNull();
        const finalized = await store.markInboundDepositNotified('dep_inv30', {
          notifiedAt: '2026-12-26T10:01:00.000Z',
          whatsappMessageId: 'wamid.inv30',
          leaseMarker: 'lease:retry',
        });
        expect(finalized?.notifiedAt).toBe('2026-12-26T10:01:00.000Z');
        expect(finalized?.whatsappMessageId).toBe('wamid.inv30');

        await store.releaseInboundDepositNotification('dep_inv30', 'lease:retry');
        expect(await store.claimInboundDepositNotification('dep_inv30', 'lease:late')).toBe(false);
        const listAfter = await store.listInboundDeposits('cust_ana');
        expect(listAfter[0]?.notifiedAt).toBe('2026-12-26T10:01:00.000Z');
      } finally {
        store.close?.();
      }
    });

    test(`${label}: Merchant POS charges enforce 3-min payment_code expiry, immutable fixed amount, and single-use atomic CAS`, async () => {
      const store = await create();
      try {
        const t0 = '2026-12-26T10:00:00.000Z';
        const tBeforeExpiry = '2026-12-26T10:02:59.999Z';
        const tAtExpiry = '2026-12-26T10:03:00.000Z';

        const expiredCodeCharge: MerchantChargeRecord = await store.createMerchantCharge({
          id: 'mchg_code_exp',
          workspaceId: 'ws_pos',
          merchantCustomerId: 'cust_merchant_1',
          mode: 'payment_code',
          branchId: 'suc_norte',
          registerId: 'caja_01',
          concept: 'Almuerzo ejecutivo',
          detail: 'Mesa 4',
          currency: 'usd',
          amountCents: 1_250,
          paymentCode: '482910',
          paymentCodeExpiresAt: '2026-12-26T12:00:00.000Z',
          stellarUri: 'web+stellar:pay?destination=GMERCHANT&amount=12.50',
          payUrl: 'https://pasillo.example/pay/mchg_code_exp',
          createdAt: t0,
        });

        expect(expiredCodeCharge.currency).toBe('USD');
        expect(expiredCodeCharge.fixedAmount).toBe(true);
        expect(expiredCodeCharge.paymentCode).toBe('482910');
        expect(expiredCodeCharge.paymentCodeExpiresAt).toBe(tAtExpiry);
        await expect(
          store.createMerchantCharge({
            ...expiredCodeCharge,
            id: 'mchg_duplicate_code',
            workspaceId: 'someone_else',
          })
        ).rejects.toThrow('MERCHANT_CODE_IN_USE');
        expect((await store.getLatestMerchantChargeByCode('482910'))?.id).toBe(
          expiredCodeCharge.id
        );
        expect(await store.getActiveMerchantChargeByCode('482910', tBeforeExpiry)).toEqual(
          expiredCodeCharge
        );
        expect(await store.getActiveMerchantChargeByCode('482910', tAtExpiry)).toBeNull();

        const expiredPay = await store.payMerchantChargeAtomic({
          id: expiredCodeCharge.id,
          paidAmountCents: 1_250,
          payerCustomerId: 'cust_buyer_1',
          payerAddress: 'GBUYER1',
          txHash: 'tx_late',
          nowIso: tAtExpiry,
        });
        expect(expiredPay).toEqual({ ok: false, reason: 'expired' });

        const singleUseCodeCharge = await store.createMerchantCharge({
          id: 'mchg_code_live',
          workspaceId: 'ws_pos',
          merchantCustomerId: 'cust_merchant_1',
          mode: 'payment_code',
          branchId: 'suc_norte',
          registerId: 'caja_01',
          concept: 'Cafe americano',
          amountCents: 350,
          paymentCode: '007419',
          stellarUri: 'web+stellar:pay?destination=GMERCHANT&amount=3.50',
          payUrl: 'https://pasillo.example/pay/mchg_code_live',
          createdAt: t0,
        });

        expect(
          await store.payMerchantChargeAtomic({
            id: 'mchg_does_not_exist',
            paidAmountCents: 350,
            txHash: 'tx_missing',
            nowIso: tBeforeExpiry,
          })
        ).toEqual({ ok: false, reason: 'not_found' });

        expect(
          await store.payMerchantChargeAtomic({
            id: singleUseCodeCharge.id,
            paidAmountCents: 0,
            txHash: 'tx_zero',
            nowIso: tBeforeExpiry,
          })
        ).toEqual({ ok: false, reason: 'invalid_amount' });

        expect(
          await store.payMerchantChargeAtomic({
            id: singleUseCodeCharge.id,
            paidAmountCents: 349,
            txHash: 'tx_tampered',
            nowIso: tBeforeExpiry,
          })
        ).toEqual({ ok: false, reason: 'amount_immutable' });

        const [raceA, raceB] = await Promise.all([
          store.payMerchantChargeAtomic({
            id: singleUseCodeCharge.id,
            paidAmountCents: 350,
            payerCustomerId: 'cust_buyer_a',
            payerAddress: 'GBUYERA',
            txHash: 'tx_win_a',
            nowIso: '2026-12-26T10:01:00.000Z',
          }),
          store.payMerchantChargeAtomic({
            id: singleUseCodeCharge.id,
            paidAmountCents: 350,
            payerCustomerId: 'cust_buyer_b',
            payerAddress: 'GBUYERB',
            txHash: 'tx_win_b',
            nowIso: '2026-12-26T10:01:01.000Z',
          }),
        ]);

        const wins = [raceA, raceB].filter((res) => res.ok);
        const losses = [raceA, raceB].filter((res) => !res.ok);
        expect(wins).toHaveLength(1);
        expect(losses).toHaveLength(1);
        expect(losses[0]).toEqual({ ok: false, reason: 'already_used' });
        if (wins[0]?.ok) {
          expect(wins[0].charge.status).toBe('paid');
          expect(wins[0].charge.paidAmountCents).toBe(350);
          expect(wins[0].charge.settlementDayIso).toBe('2026-12-26');
          expect(wins[0].charge.paidAt).toBeTruthy();
        }

        expect(
          await store.payMerchantChargeAtomic({
            id: singleUseCodeCharge.id,
            paidAmountCents: 350,
            txHash: 'tx_replay',
            nowIso: '2026-12-26T10:01:30.000Z',
          })
        ).toEqual({ ok: false, reason: 'already_used' });
        expect(await store.getActiveMerchantChargeByCode('007419', tBeforeExpiry)).toBeNull();

        await expect(
          store.createMerchantCharge({
            workspaceId: 'ws_pos',
            merchantCustomerId: 'cust_merchant_1',
            mode: 'dynamic_qr',
            concept: 'Invalid zero',
            amountCents: 0,
            stellarUri: 'web+stellar:pay?destination=GMERCHANT',
            payUrl: 'https://pasillo.example/pay/bad',
          })
        ).rejects.toThrow(/positive integer/i);

        await expect(
          store.createMerchantCharge({
            workspaceId: 'ws_pos',
            merchantCustomerId: 'cust_merchant_1',
            mode: 'static_qr',
            concept: 'Static with forbidden amount',
            amountCents: 500,
            stellarUri: 'web+stellar:pay?destination=GMERCHANT',
            payUrl: 'https://pasillo.example/pay/bad_static',
          })
        ).rejects.toThrow(/null amountCents/i);
      } finally {
        store.close?.();
      }
    });

    test(`${label}: Merchant POS static_qr accepts multiple open amounts while keeping parent open, and cancel/refund transitions are atomic`, async () => {
      const store = await create();
      try {
        const staticQr = await store.createMerchantCharge({
          id: 'mchg_static_main',
          workspaceId: 'ws_pos',
          merchantCustomerId: 'cust_merchant_1',
          mode: 'static_qr',
          branchId: 'suc_centro',
          registerId: 'caja_02',
          concept: 'Mostrador principal',
          currency: 'USD',
          stellarUri: 'web+stellar:pay?destination=GMERCHANT',
          payUrl: 'https://pasillo.example/pay/mchg_static_main',
          metadata: { stickerId: 'stk_01' },
          createdAt: '2026-12-26T08:00:00.000Z',
        });

        expect(staticQr.amountCents).toBeNull();
        expect(staticQr.fixedAmount).toBe(false);
        expect(staticQr.paymentCode).toBeNull();
        expect(staticQr.paymentCodeExpiresAt).toBeNull();
        expect(staticQr.status).toBe('open');

        expect(
          await store.payMerchantChargeAtomic({
            id: staticQr.id,
            paidAmountCents: -10,
            txHash: 'tx_neg',
            nowIso: '2026-12-26T09:00:00.000Z',
          })
        ).toEqual({ ok: false, reason: 'invalid_amount' });

        const receipt1 = await store.payMerchantChargeAtomic({
          id: staticQr.id,
          paidAmountCents: 450,
          payerCustomerId: 'cust_c1',
          payerAddress: 'GCUST1',
          txHash: 'tx_static_1',
          observation: { intentId: 'intent_static_payment' },
          nowIso: '2026-12-26T09:10:00.000Z',
        });
        const receipt2 = await store.payMerchantChargeAtomic({
          id: staticQr.id,
          paidAmountCents: 1_875,
          payerCustomerId: 'cust_c2',
          payerAddress: 'GCUST2',
          txHash: 'tx_static_2',
          nowIso: '2026-12-26T09:20:00.000Z',
        });

        expect(receipt1.ok).toBe(true);
        expect(receipt2.ok).toBe(true);
        if (!receipt1.ok || !receipt2.ok) throw new Error('Expected static QR receipts to succeed');

        const replay = await store.payMerchantChargeAtomic({
          id: staticQr.id,
          paidAmountCents: 450,
          txHash: 'tx_static_distinct',
          observation: { intentId: 'intent_static_payment' },
          nowIso: '2026-12-26T09:25:00.000Z',
        });
        expect(replay).toEqual({ ok: false, reason: 'already_used' });
        expect(receipt1.charge.id).not.toBe(staticQr.id);
        expect(receipt2.charge.id).not.toBe(receipt1.charge.id);
        expect(receipt1.charge.parentStaticChargeId).toBe(staticQr.id);
        expect(receipt2.charge.parentStaticChargeId).toBe(staticQr.id);
        expect(receipt1.charge.paidAmountCents).toBe(450);
        expect(receipt2.charge.paidAmountCents).toBe(1_875);
        expect(receipt1.charge.settlementDayIso).toBe('2026-12-26');
        expect(receipt2.charge.settlementDayIso).toBe('2026-12-26');
        expect(receipt1.charge.status).toBe('paid');
        expect(receipt2.charge.status).toBe('paid');
        const duplicated = await Promise.all(
          ['tx_static_3', 'TX_STATIC_3'].map((txHash) =>
            store.payMerchantChargeAtomic({
              id: staticQr.id,
              paidAmountCents: 250,
              txHash,
              nowIso: '2026-12-26T09:21:00.000Z',
            })
          )
        );
        expect(duplicated.filter((item) => item.ok)).toHaveLength(1);
        expect(duplicated.filter((item) => !item.ok)).toEqual([
          { ok: false, reason: 'already_used' },
        ]);
        expect((await store.getMerchantChargeByTransaction('TX_STATIC_1'))?.id).toBe(
          receipt1.charge.id
        );
        expect(receipt1.charge.metadata).toEqual({
          stickerId: 'stk_01',
          paymentReceipt: { intentId: 'intent_static_payment' },
        });

        const parentStillOpen = await store.getMerchantCharge(staticQr.id);
        expect(parentStillOpen?.status).toBe('open');
        expect(parentStillOpen?.paidAmountCents).toBeNull();

        expect(
          await store.cancelMerchantChargeAtomic(receipt1.charge.id, '2026-12-26T09:25:00.000Z')
        ).toBeNull();
        expect(
          await store.markMerchantChargeRefundPending(
            staticQr.id,
            'appr_bad',
            '2026-12-26T09:25:00.000Z'
          )
        ).toBeNull();
        expect(
          await store.completeMerchantChargeRefund(
            staticQr.id,
            'tx_bad',
            '2026-12-26T09:25:00.000Z'
          )
        ).toBeNull();

        expect(
          await store.markMerchantChargeRefundPending(
            receipt1.charge.id,
            'unchecked',
            '2026-12-26T09:30:00.000Z'
          )
        ).toBeNull();
        async function approveRefund(charge: MerchantChargeRecord, amountDate: string) {
          const staged = await stageMerchantRefund({
            store,
            charge,
            actorId: 'cust_merchant_1',
            now: new Date(amountDate),
            channel: 'api',
          });
          expect(staged?.charge.status).toBe('refund_pending');
          expect(staged?.charge.refundApprovalId).toBe(staged?.approval.id);
          expect(
            await store.completeMerchantChargeRefund(charge.id, 'unapproved', amountDate)
          ).toBeNull();
          if (!staged) throw new Error('Expected a staged refund');
          await store.decideApproval({
            approvalId: staged.approval.id,
            workspaceId: charge.workspaceId,
            actorUserId: charge.merchantCustomerId,
            decision: 'approved',
          });
        }
        await approveRefund(receipt1.charge, '2026-12-26T09:30:00.000Z');
        expect(
          await store.markMerchantChargeRefundPending(
            receipt1.charge.id,
            'appr_refund_dup',
            '2026-12-26T09:31:00.000Z'
          )
        ).toBeNull();

        const refunded = await store.completeMerchantChargeRefund(
          receipt1.charge.id,
          'tx_refund_1',
          '2026-12-26T09:35:00.000Z'
        );
        expect(refunded?.status).toBe('refunded');
        expect(refunded?.refundTxHash).toBe('tx_refund_1');
        expect(refunded?.refundedAt).toBe('2026-12-26T09:35:00.000Z');
        expect(
          await store.completeMerchantChargeRefund(
            receipt1.charge.id,
            'tx_refund_dup',
            '2026-12-26T09:36:00.000Z'
          )
        ).toBeNull();

        expect(
          await store.completeMerchantChargeRefund(
            receipt2.charge.id,
            'tx_without_approval',
            '2026-12-26T09:39:00.000Z'
          )
        ).toBeNull();
        await approveRefund(receipt2.charge, '2026-12-26T09:39:30.000Z');
        expect(
          await store.completeMerchantChargeRefund(
            receipt2.charge.id,
            'tx_refund_1',
            '2026-12-26T09:40:00.000Z'
          )
        ).toBeNull();
        expect((await store.getMerchantChargeByTransaction('TX_REFUND_1'))?.id).toBe(
          receipt1.charge.id
        );
        const directRefund = await store.completeMerchantChargeRefund(
          receipt2.charge.id,
          'tx_refund_2',
          '2026-12-26T09:40:00.000Z'
        );
        expect(directRefund?.status).toBe('refunded');
        expect(directRefund?.refundTxHash).toBe('tx_refund_2');

        const cancelledParent = await store.cancelMerchantChargeAtomic(
          staticQr.id,
          '2026-12-26T10:00:00.000Z'
        );
        expect(cancelledParent?.status).toBe('cancelled');
        expect(cancelledParent?.cancelledAt).toBe('2026-12-26T10:00:00.000Z');
        expect(
          await store.cancelMerchantChargeAtomic(staticQr.id, '2026-12-26T10:01:00.000Z')
        ).toBeNull();
        expect(
          await store.payMerchantChargeAtomic({
            id: staticQr.id,
            paidAmountCents: 200,
            txHash: 'tx_after_cancel',
            nowIso: '2026-12-26T10:02:00.000Z',
          })
        ).toEqual({ ok: false, reason: 'already_used' });

        await store.createMerchantCharge({
          id: 'mchg_link_other_branch',
          workspaceId: 'ws_pos',
          merchantCustomerId: 'cust_merchant_1',
          mode: 'payment_link',
          branchId: 'suc_sur',
          registerId: 'caja_09',
          concept: 'Pedido delivery',
          amountCents: 2_500,
          stellarUri: 'web+stellar:pay?destination=GMERCHANT&amount=25.00',
          payUrl: 'https://pasillo.example/pay/mchg_link_other_branch',
          createdAt: '2026-12-26T11:00:00.000Z',
        });

        const centroRefunded = await store.listMerchantCharges('ws_pos', {
          branchId: 'suc_centro',
          registerId: 'caja_02',
          status: 'refunded',
          fromIso: '2026-12-26T09:00:00.000Z',
          toIso: '2026-12-26T09:30:00.000Z',
        });
        expect(centroRefunded.map((c) => c.id)).toEqual([receipt2.charge.id, receipt1.charge.id]);

        const limited = await store.listMerchantCharges('ws_pos', { limit: 2 });
        expect(limited).toHaveLength(2);
        expect(limited[0]?.id).toBe('mchg_link_other_branch');
        expect(await store.listMerchantCharges('ws_pos', { status: 'nonexistent' })).toEqual([]);
      } finally {
        store.close?.();
      }
    });

    test(`${label}: a service webhook cannot be claimed by another workspace and always tracks payment reversals by default`, async () => {
      const store = await create();
      try {
        const original = {
          id: 'mwh_binding',
          workspaceId: 'ws_merchant',
          url: 'https://merchant.example/callback',
          signingSecret: 'whsec_original',
        };
        const saved = await store.upsertMerchantWebhook(original);
        await expect(
          store.upsertMerchantWebhook({
            ...original,
            workspaceId: 'ws_other',
            url: 'https://elsewhere.example/',
            signingSecret: 'whsec_changed',
          })
        ).rejects.toThrow('MERCHANT_WEBHOOK_CONFLICT');
        expect(await store.listMerchantWebhooks('ws_other')).toEqual([]);
        expect(await store.listMerchantWebhooks('ws_merchant')).toEqual([saved]);
        expect(saved).toMatchObject({
          ...original,
          events: ['charge.paid', 'charge.payment_reversed'],
          merchantCustomerId: null,
          revision: 1,
          revokedAt: null,
        });
        expect(await store.upsertMerchantWebhook({ ...original, active: false })).toMatchObject({
          revision: 2,
          active: false,
        });
      } finally {
        store.close?.();
      }
    });

    test(`${label}: Merchant POS persists and updates webhooks and report schedules`, async () => {
      const store = await create();
      try {
        const webhook: MerchantWebhookRecord = await store.upsertMerchantWebhook({
          id: 'mwh_primary',
          workspaceId: 'ws_pos',
          url: 'https://pos.merchant.example/webhooks/payments',
          signingSecret: 'whsec_initial',
          events: ['charge.paid', 'charge.refunded'],
          notifyWhatsappPhone: '+593991234567',
          notifyEmail: 'caja@merchant.example',
          createdAt: '2026-12-26T08:00:00.000Z',
          updatedAt: '2026-12-26T08:00:00.000Z',
        });
        expect(webhook.active).toBe(true);
        expect(webhook.events).toEqual(['charge.paid', 'charge.refunded']);

        const webhookUpdated = await store.upsertMerchantWebhook({
          id: 'mwh_primary',
          workspaceId: 'ws_pos',
          url: 'https://pos.merchant.example/webhooks/v2',
          signingSecret: 'whsec_rotated',
          active: false,
          updatedAt: '2026-12-26T09:00:00.000Z',
        });
        expect(webhookUpdated.createdAt).toBe('2026-12-26T08:00:00.000Z');
        expect(webhookUpdated.url).toBe('https://pos.merchant.example/webhooks/v2');
        expect(webhookUpdated.events).toEqual(['charge.paid', 'charge.refunded']);
        expect(webhookUpdated.notifyWhatsappPhone).toBe('+593991234567');
        expect(webhookUpdated.active).toBe(false);

        const webhooks = await store.listMerchantWebhooks('ws_pos');
        expect(webhooks).toEqual([webhookUpdated]);
        expect(await store.listMerchantWebhooks('ws_other')).toEqual([]);

        const schedule: MerchantReportScheduleRecord = await store.upsertMerchantReportSchedule({
          id: 'mrs_daily_norte',
          workspaceId: 'ws_pos',
          branchId: 'suc_norte',
          cadence: 'daily',
          deliveryChannel: 'whatsapp',
          destination: '+593991234567',
          createdAt: '2026-12-26T08:00:00.000Z',
          updatedAt: '2026-12-26T08:00:00.000Z',
        });
        expect(schedule.active).toBe(true);
        expect(schedule.lastSentAt).toBeNull();

        const scheduleUpdated = await store.upsertMerchantReportSchedule({
          id: 'mrs_daily_norte',
          workspaceId: 'ws_pos',
          cadence: 'biweekly',
          deliveryChannel: 'email_export',
          destination: 'finanzas@merchant.example',
          lastSentAt: '2026-12-26T23:00:00.000Z',
          updatedAt: '2026-12-26T23:00:00.000Z',
        });
        expect(scheduleUpdated.createdAt).toBe('2026-12-26T08:00:00.000Z');
        expect(scheduleUpdated.branchId).toBe('suc_norte');
        expect(scheduleUpdated.cadence).toBe('biweekly');
        expect(scheduleUpdated.deliveryChannel).toBe('email_export');
        expect(scheduleUpdated.lastSentAt).toBe('2026-12-26T23:00:00.000Z');

        const schedules = await store.listMerchantReportSchedules('ws_pos');
        expect(schedules).toEqual([scheduleUpdated]);
      } finally {
        store.close?.();
      }
    });

    test(`${label}: a direct payment only moves an orphaned leg to a verified replacement transaction`, async () => {
      const store = await create();
      try {
        const tx = { network: 'stellar-testnet' as const, txHash: 'c'.repeat(64) };
        const a = { ...tx, blockOrLedger: 1101, blockHash: 'a'.repeat(64) };
        const b = { ...tx, blockOrLedger: 1102, blockHash: 'b'.repeat(64) };
        const at = '2026-03-01T01:00:00.000Z';
        const leg = {
          ...a,
          id: 'cf_move',
          customerId: 'alice',
          workspaceId: 'ws_a',
          logIndex: 9,
          direction: 'outflow' as const,
          kind: 'spending_outflow' as const,
          category: 'peer_transfer' as const,
          provenance: 'approval_execution' as const,
          asset: 'USDC',
          currency: 'USD',
          amountMinor: '25000000',
          amountDisplayCents: 2500,
          amountUsdCents: 2500,
          fxRateMicros: 1000000,
          fxSource: 'identity_usd' as const,
          counterpartyAddress: 'CB',
          counterpartyLabel: 'Bob',
          referenceId: 'paid',
          occurredAtMs: Date.parse(at),
          createdAt: at,
          updatedAt: at,
        };
        const direct = { ...leg, ...b, logIndex: -1 };
        const rows = () => store.listWalletCashflowByTransaction(tx);
        await store.upsertWalletCashflowEvent(leg);
        await store.tombstoneWalletCashflowEvents({ ...a, reorgedAtIso: at });
        await store.upsertWalletCashflowEvent(direct);
        expect(await rows()).toHaveLength(0);
        await store.recordChainReceipt({ ...b, status: 'confirmed' });
        await store.upsertWalletCashflowEvent(direct);
        expect(await rows()).toMatchObject([
          { ...b, reorgedAt: null, id: 'cf_move', logIndex: -1 },
        ]);
        await store.upsertWalletCashflowEvent({
          ...direct,
          logIndex: 6,
          provenance: 'stellar_webhook',
        });
        await store.upsertWalletCashflowEvent(direct);
        await store.upsertWalletCashflowEvent({ ...direct, ...a });
        expect(await rows()).toMatchObject([{ ...b, logIndex: 6, reorgedAt: null, id: 'cf_move' }]);
      } finally {
        store.close?.();
      }
    });

    test(`${label}: wallet_cashflow_events handles dual-side recording, hook-to-chain promotion, reverse enrichment, and concurrent upserts without double-counting`, async () => {
      const store = await create();
      try {
        const baseMs = 1_766_700_000_000;

        const payerLeg = await store.upsertWalletCashflowEvent({
          id: 'cf_p2p_payer',
          customerId: 'cust_alice',
          workspaceId: 'ws_demo_stellar',
          network: 'stellar-testnet',
          txHash: '  0xA1B2C3D4  ',
          logIndex: 0,
          blockOrLedger: 510001,
          direction: 'outflow',
          kind: 'spending_outflow',
          category: 'peer_transfer',
          provenance: 'stellar_webhook',
          asset: ' usdc ',
          currency: ' usd ',
          amountMinor: '25000000',
          amountDisplayCents: 2500,
          amountUsdCents: 2500,
          fxRateMicros: 1_000_000,
          fxSource: 'identity_usd',
          counterpartyAddress: 'CBOB_ADDR',
          counterpartyLabel: 'Bob',
          referenceId: 'tx_ref_p2p',
          occurredAtMs: baseMs,
          createdAt: '2026-12-26T01:00:00.000Z',
          updatedAt: '2026-12-26T01:00:00.000Z',
        });
        const recipientLeg = await store.upsertWalletCashflowEvent({
          id: 'cf_p2p_recipient',
          customerId: 'cust_bob',
          workspaceId: 'ws_demo_stellar',
          network: 'stellar-testnet',
          txHash: '0xa1b2c3d4',
          logIndex: 0,
          blockOrLedger: 510001,
          direction: 'inflow',
          kind: 'income_inflow',
          category: 'peer_transfer',
          provenance: 'stellar_webhook',
          asset: 'USDC',
          currency: 'USD',
          amountMinor: '25000000',
          amountDisplayCents: 2500,
          amountUsdCents: 2500,
          fxRateMicros: 1_000_000,
          fxSource: 'identity_usd',
          counterpartyAddress: 'CALICE_ADDR',
          counterpartyLabel: 'Alice',
          referenceId: 'tx_ref_p2p',
          occurredAtMs: baseMs,
          createdAt: '2026-12-26T01:00:00.000Z',
          updatedAt: '2026-12-26T01:00:00.000Z',
        });
        expect(payerLeg.created).toBe(true);
        expect(recipientLeg.created).toBe(true);
        expect(payerLeg.record.txHash).toBe('0xa1b2c3d4');
        expect(payerLeg.record.asset).toBe('USDC');
        expect(payerLeg.record.currency).toBe('USD');
        expect(
          await store.listWalletCashflowEvents({
            customerId: 'cust_alice',
            fromMs: baseMs - 1000,
            toMs: baseMs + 1000,
          })
        ).toHaveLength(1);
        expect(
          await store.listWalletCashflowEvents({
            customerId: 'cust_bob',
            fromMs: baseMs - 1000,
            toMs: baseMs + 1000,
          })
        ).toHaveLength(1);

        const hookFirst = await store.upsertWalletCashflowEvent({
          id: 'cf_hook_savings',
          customerId: 'cust_alice',
          workspaceId: 'ws_demo_stellar',
          network: 'stellar-testnet',
          txHash: '  0xPROMO001  ',
          logIndex: -1,
          direction: 'self',
          kind: 'savings_deposit',
          category: 'savings',
          provenance: 'yield_vault',
          asset: 'USDC',
          currency: 'USD',
          amountMinor: '50000001',
          amountDisplayCents: 5000,
          amountUsdCents: 5000,
          fxRateMicros: 1_000_000,
          fxSource: 'identity_usd',
          counterpartyLabel: 'DeFindex USDC Vault',
          referenceId: 'yld_101',
          occurredAtMs: baseMs + 10_000,
          createdAt: '2026-12-26T01:01:00.000Z',
          updatedAt: '2026-12-26T01:01:00.000Z',
        });
        expect(hookFirst.created).toBe(true);
        expect(hookFirst.record.logIndex).toBe(-1);

        const promoted = await store.upsertWalletCashflowEvent({
          id: 'cf_chain_savings_ignored_id',
          customerId: 'cust_alice',
          workspaceId: 'ws_demo_stellar',
          network: 'stellar-testnet',
          txHash: '0xpromo001',
          logIndex: 4,
          blockOrLedger: 510010,
          direction: 'self',
          kind: 'spending_outflow',
          category: 'other',
          provenance: 'goldsky_webhook',
          asset: 'USDC',
          currency: 'USD',
          amountMinor: '50000001',
          amountDisplayCents: 5000,
          amountUsdCents: null,
          fxRateMicros: null,
          fxSource: 'unquoted',
          counterpartyAddress: 'CVAULT_DEFINDEX_1',
          counterpartyLabel: null,
          referenceId: null,
          occurredAtMs: baseMs + 12_000,
          updatedAt: '2026-12-26T01:01:10.000Z',
        });
        expect(promoted.created).toBe(false);
        expect(promoted.record.id).toBe('cf_hook_savings');
        expect(promoted.record.logIndex).toBe(4);
        expect(promoted.record.blockOrLedger).toBe(510010);
        expect(promoted.record.amountMinor).toBe('50000001');
        expect(promoted.record.kind).toBe('savings_deposit');
        expect(promoted.record.category).toBe('savings');
        expect(promoted.record.counterpartyAddress).toBe('CVAULT_DEFINDEX_1');
        expect(promoted.record.counterpartyLabel).toBe('DeFindex USDC Vault');
        expect(promoted.record.referenceId).toBe('yld_101');
        expect(promoted.record.amountUsdCents).toBe(5000);
        expect(promoted.record.fxSource).toBe('identity_usd');
        expect(promoted.record.reorgedAt).toBeNull();

        const chainReplay = await store.upsertWalletCashflowEvent({
          customerId: 'cust_alice',
          workspaceId: 'ws_demo_stellar',
          network: 'stellar-testnet',
          txHash: '0xPROMO001',
          logIndex: 4,
          blockOrLedger: 510010,
          direction: 'self',
          kind: 'spending_outflow',
          category: 'other',
          provenance: 'goldsky_webhook',
          asset: 'USDC',
          currency: 'USD',
          amountMinor: '50000001',
          amountDisplayCents: 5000,
          amountUsdCents: null,
          fxSource: 'unquoted',
          occurredAtMs: baseMs + 12_000,
          updatedAt: '2026-12-26T01:01:20.000Z',
        });
        expect(chainReplay.created).toBe(false);
        expect(chainReplay.record.id).toBe('cf_hook_savings');
        expect(chainReplay.record.kind).toBe('savings_deposit');
        expect(chainReplay.record.category).toBe('savings');
        expect(chainReplay.record.counterpartyLabel).toBe('DeFindex USDC Vault');

        const chainFirst = await store.upsertWalletCashflowEvent({
          id: 'cf_chain_refund',
          customerId: 'cust_alice',
          workspaceId: 'ws_demo_stellar',
          network: 'arc-testnet',
          txHash: '0xREVERSE999',
          logIndex: 7,
          blockOrLedger: 980123,
          direction: 'inflow',
          kind: 'income_inflow',
          category: 'other',
          provenance: 'arc_rpc_poll',
          asset: 'EURC',
          currency: 'EUR',
          amountMinor: '20000000',
          amountDisplayCents: 2000,
          amountUsdCents: null,
          fxRateMicros: null,
          fxSource: 'unquoted',
          counterpartyAddress: '0xMerchantCafe001',
          counterpartyLabel: null,
          referenceId: null,
          occurredAtMs: baseMs + 20_000,
          createdAt: '2026-12-26T01:02:00.000Z',
          updatedAt: '2026-12-26T01:02:00.000Z',
        });
        expect(chainFirst.created).toBe(true);
        expect(chainFirst.record.amountUsdCents).toBeNull();
        expect(chainFirst.record.fxSource).toBe('unquoted');

        const enriched = await store.upsertWalletCashflowEvent({
          id: 'cf_hook_refund_ignored_id',
          customerId: 'cust_alice',
          workspaceId: 'ws_demo_stellar',
          network: 'arc-testnet',
          txHash: '  0xreverse999  ',
          logIndex: -1,
          direction: 'inflow',
          kind: 'refund_inflow',
          category: 'merchant_pos',
          provenance: 'merchant_pos',
          asset: 'EURC',
          currency: 'EUR',
          amountMinor: '20000000',
          amountDisplayCents: 2000,
          amountUsdCents: 2170,
          fxRateMicros: 1_085_000,
          fxSource: 'settlement_quote',
          counterpartyLabel: 'Cafe Sol',
          referenceId: 'mchg_refund_77',
          occurredAtMs: baseMs + 20_500,
          updatedAt: '2026-12-26T01:02:05.000Z',
        });
        expect(enriched.created).toBe(false);
        expect(enriched.record.id).toBe('cf_chain_refund');
        expect(enriched.record.logIndex).toBe(7);
        expect(enriched.record.blockOrLedger).toBe(980123);
        expect(enriched.record.kind).toBe('refund_inflow');
        expect(enriched.record.category).toBe('merchant_pos');
        expect(enriched.record.counterpartyAddress).toBe('0xMerchantCafe001');
        expect(enriched.record.counterpartyLabel).toBe('Cafe Sol');
        expect(enriched.record.referenceId).toBe('mchg_refund_77');
        expect(enriched.record.amountUsdCents).toBe(2170);
        expect(enriched.record.fxRateMicros).toBe(1_085_000);
        expect(enriched.record.fxSource).toBe('settlement_quote');

        const enrichedAgain = await store.upsertWalletCashflowEvent({
          customerId: 'cust_alice',
          workspaceId: 'ws_demo_stellar',
          network: 'arc-testnet',
          txHash: '0xreverse999',
          logIndex: -1,
          direction: 'inflow',
          kind: 'refund_inflow',
          category: 'merchant_pos',
          provenance: 'merchant_pos',
          asset: 'EURC',
          currency: 'EUR',
          amountMinor: '20000000',
          amountDisplayCents: 2000,
          amountUsdCents: 9999,
          fxRateMicros: 4_999_500,
          fxSource: 'stablefx_live',
          counterpartyLabel: 'Cafe Sol',
          referenceId: 'mchg_refund_77',
          occurredAtMs: baseMs + 20_500,
          updatedAt: '2026-12-26T01:02:10.000Z',
        });
        expect(enrichedAgain.created).toBe(false);
        expect(enrichedAgain.record.amountUsdCents).toBe(2170);
        expect(enrichedAgain.record.fxRateMicros).toBe(1_085_000);
        expect(enrichedAgain.record.fxSource).toBe('settlement_quote');

        const [raceA, raceB] = await Promise.all([
          store.upsertWalletCashflowEvent({
            customerId: 'cust_alice',
            workspaceId: 'ws_demo_stellar',
            network: 'arc-mainnet',
            txHash: '0xRACE777',
            logIndex: 2,
            direction: 'outflow',
            kind: 'spending_outflow',
            category: 'remittance',
            provenance: 'goldsky_webhook',
            asset: 'USDC',
            amountMinor: '10000000',
            amountDisplayCents: 1000,
            amountUsdCents: 1000,
            fxRateMicros: 1_000_000,
            fxSource: 'identity_usd',
            occurredAtMs: baseMs + 30_000,
          }),
          store.upsertWalletCashflowEvent({
            customerId: 'cust_alice',
            workspaceId: 'ws_demo_stellar',
            network: 'arc-mainnet',
            txHash: '0xrace777',
            logIndex: 2,
            direction: 'outflow',
            kind: 'spending_outflow',
            category: 'remittance',
            provenance: 'goldsky_webhook',
            asset: 'USDC',
            amountMinor: '10000000',
            amountDisplayCents: 1000,
            amountUsdCents: 1000,
            fxRateMicros: 1_000_000,
            fxSource: 'identity_usd',
            occurredAtMs: baseMs + 30_000,
          }),
        ]);
        expect([raceA, raceB].filter((res) => res.created)).toHaveLength(1);
        expect([raceA, raceB].filter((res) => !res.created)).toHaveLength(1);
        expect(raceA.record.id).toBe(raceB.record.id);

        const aliceEvents = await store.listWalletCashflowEvents({
          customerId: 'cust_alice',
          fromMs: baseMs - 1000,
          toMs: baseMs + 60_000,
        });
        expect(aliceEvents.map((e) => e.id)).toEqual([
          'cf_p2p_payer',
          'cf_hook_savings',
          'cf_chain_refund',
          raceA.record.id,
        ]);
      } finally {
        store.close?.();
      }
    });

    test(`${label}: wallet_cashflow_events supports reorg tombstoning, re-confirmation, nullable unquoted FX, ordering, and limit bounds`, async () => {
      const store = await create();
      try {
        const t0 = 1_766_800_000_000;

        const unquoted: WalletCashflowEventRecord = (
          await store.upsertWalletCashflowEvent({
            id: 'cf_unquoted_eurc',
            customerId: 'cust_reorg',
            workspaceId: 'ws_demo_stellar',
            network: 'stellar-mainnet',
            txHash: '0xUNQUOTED1',
            logIndex: 0,
            blockOrLedger: 700001,
            direction: 'inflow',
            kind: 'income_inflow',
            category: 'cash_in',
            provenance: 'stellar_rpc_poll',
            asset: 'EURC',
            currency: 'EUR',
            amountMinor: '15000000',
            amountDisplayCents: 1500,
            amountUsdCents: null,
            fxRateMicros: null,
            fxSource: 'unquoted',
            occurredAtMs: t0,
          })
        ).record;
        expect(unquoted.amountUsdCents).toBeNull();
        expect(unquoted.fxRateMicros).toBeNull();
        expect(unquoted.fxSource).toBe('unquoted');

        await store.upsertWalletCashflowEvent({
          id: 'cf_reorg_log0_alice',
          customerId: 'cust_reorg',
          workspaceId: 'ws_demo_stellar',
          network: 'arc-testnet',
          txHash: '0xREORGTX01',
          logIndex: 0,
          blockOrLedger: 100,
          direction: 'outflow',
          kind: 'spending_outflow',
          category: 'merchant_pos',
          provenance: 'goldsky_webhook',
          asset: 'USDC',
          amountMinor: '30000000',
          amountDisplayCents: 3000,
          amountUsdCents: 3000,
          fxRateMicros: 1_000_000,
          fxSource: 'identity_usd',
          counterpartyLabel: 'Tienda Central',
          referenceId: 'mchg_reorg_1',
          occurredAtMs: t0 + 1000,
        });
        await store.upsertWalletCashflowEvent({
          id: 'cf_reorg_log0_bob',
          customerId: 'cust_reorg_peer',
          workspaceId: 'ws_demo_stellar',
          network: 'arc-testnet',
          txHash: '0xreorgtx01',
          logIndex: 0,
          blockOrLedger: 100,
          direction: 'inflow',
          kind: 'income_inflow',
          category: 'merchant_pos',
          provenance: 'goldsky_webhook',
          asset: 'USDC',
          amountMinor: '30000000',
          amountDisplayCents: 3000,
          amountUsdCents: 3000,
          fxRateMicros: 1_000_000,
          fxSource: 'identity_usd',
          occurredAtMs: t0 + 1000,
        });
        await store.upsertWalletCashflowEvent({
          id: 'cf_reorg_log1_alice',
          customerId: 'cust_reorg',
          workspaceId: 'ws_demo_stellar',
          network: 'arc-testnet',
          txHash: '0xreorgtx01',
          logIndex: 1,
          blockOrLedger: 100,
          direction: 'outflow',
          kind: 'spending_outflow',
          category: 'other',
          provenance: 'goldsky_webhook',
          asset: 'USDC',
          amountMinor: '5000000',
          amountDisplayCents: 500,
          amountUsdCents: 500,
          fxRateMicros: 1_000_000,
          fxSource: 'identity_usd',
          occurredAtMs: t0 + 1000,
        });

        const tombstonedLog0 = await store.tombstoneWalletCashflowEvents({
          network: 'arc-testnet',
          txHash: '  0XREORGTX01  ',
          logIndex: 0,
          reorgedAtIso: '2026-12-26T02:00:00.000Z',
        });
        expect(tombstonedLog0).toBe(2);

        const duplicateTombstone = await store.tombstoneWalletCashflowEvents({
          network: 'arc-testnet',
          txHash: '0xreorgtx01',
          logIndex: 0,
          reorgedAtIso: '2026-12-26T02:05:00.000Z',
        });
        expect(duplicateTombstone).toBe(0);

        const activeAfterLog0 = await store.listWalletCashflowEvents({
          customerId: 'cust_reorg',
          fromMs: t0,
          toMs: t0 + 5000,
        });
        expect(activeAfterLog0.map((e) => e.id)).toEqual([
          'cf_unquoted_eurc',
          'cf_reorg_log1_alice',
        ]);

        const allWithReorged = await store.listWalletCashflowEvents({
          customerId: 'cust_reorg',
          fromMs: t0,
          toMs: t0 + 5000,
          includeReorged: true,
        });
        expect(allWithReorged.map((e) => e.id)).toEqual([
          'cf_unquoted_eurc',
          'cf_reorg_log0_alice',
          'cf_reorg_log1_alice',
        ]);
        expect(allWithReorged[1]?.reorgedAt).toBe('2026-12-26T02:00:00.000Z');

        const tombstonedRest = await store.tombstoneWalletCashflowEvents({
          network: 'arc-testnet',
          txHash: '0xreorgtx01',
          reorgedAtIso: '2026-12-26T02:10:00.000Z',
        });
        expect(tombstonedRest).toBe(1);
        expect(
          await store.tombstoneWalletCashflowEvents({
            network: 'arc-testnet',
            txHash: '0xreorgtx01',
            reorgedAtIso: '2026-12-26T02:15:00.000Z',
          })
        ).toBe(0);

        const reconfirmed = await store.upsertWalletCashflowEvent({
          customerId: 'cust_reorg',
          workspaceId: 'ws_demo_stellar',
          network: 'arc-testnet',
          txHash: '0xreorgtx01',
          logIndex: 0,
          blockOrLedger: 102,
          direction: 'outflow',
          kind: 'spending_outflow',
          category: 'other',
          provenance: 'goldsky_webhook',
          asset: 'USDC',
          amountMinor: '30000000',
          amountDisplayCents: 3000,
          amountUsdCents: null,
          fxSource: 'unquoted',
          counterpartyLabel: null,
          referenceId: null,
          occurredAtMs: t0 + 1000,
          updatedAt: '2026-12-26T02:20:00.000Z',
        });
        expect(reconfirmed.created).toBe(false);
        expect(reconfirmed.record.id).toBe('cf_reorg_log0_alice');
        expect(reconfirmed.record.reorgedAt).toBeNull();
        expect(reconfirmed.record.blockOrLedger).toBe(102);
        expect(reconfirmed.record.category).toBe('merchant_pos');
        expect(reconfirmed.record.counterpartyLabel).toBe('Tienda Central');
        expect(reconfirmed.record.referenceId).toBe('mchg_reorg_1');
        expect(reconfirmed.record.amountUsdCents).toBe(3000);

        const activeAfterReconfirm = await store.listWalletCashflowEvents({
          customerId: 'cust_reorg',
          fromMs: t0,
          toMs: t0 + 1000,
        });
        expect(activeAfterReconfirm.map((e) => e.id)).toEqual([
          'cf_unquoted_eurc',
          'cf_reorg_log0_alice',
        ]);
        expect(
          await store.listWalletCashflowEvents({
            customerId: 'cust_reorg',
            fromMs: t0,
            toMs: t0 + 1000,
            limit: 1,
          })
        ).toHaveLength(1);
        expect(
          await store.listWalletCashflowEvents({
            customerId: 'cust_reorg',
            fromMs: t0,
            toMs: t0 + 1000,
            limit: 0,
          })
        ).toEqual([]);
        expect(
          await store.listWalletCashflowEvents({
            customerId: 'cust_reorg',
            fromMs: t0 + 500,
            toMs: t0 + 999,
          })
        ).toEqual([]);
      } finally {
        store.close?.();
      }
    });

    test(`${label}: stale treasury edits cannot replace a newer owner, freeze or limit`, async () => {
      const store = await create();
      try {
        const initial = {
          workspaceId: 'ws_treasury_race',
          customerId: 'first',
          expectedPolicyVersion: 0,
          killSwitchEngaged: false,
          maxSingleTransferUsdCents: 1_000,
          maxDailyVolumeUsdCents: 5_000,
          maxWeeklyVolumeUsdCents: 15_000,
          updatedByUserId: 'first',
        };
        const created = await store.upsertTreasuryPolicy(initial);
        expect(created?.policyVersion).toBe(1);
        const edit = { ...initial, expectedPolicyVersion: 1 };
        const newer = await store.upsertTreasuryPolicy({
          ...edit,
          customerId: 'second',
          killSwitchEngaged: true,
          maxDailyVolumeUsdCents: 2_000,
        });
        expect(newer?.policyVersion).toBe(2);
        expect(await store.upsertTreasuryPolicy(edit)).toBeNull();
        expect(await store.upsertTreasuryPolicy(initial)).toBeNull();
        expect(await store.upsertTreasuryPolicy({ ...edit, workspaceId: 'absent' })).toBeNull();
        expect(await store.getTreasuryPolicy(initial.workspaceId)).toEqual(newer);
        const concurrent = await Promise.all(
          [500, 600].map((maxSingleTransferUsdCents) =>
            store.upsertTreasuryPolicy({
              ...newer!,
              expectedPolicyVersion: 2,
              maxSingleTransferUsdCents,
            })
          )
        );
        expect(concurrent.filter(Boolean)).toHaveLength(1);
        expect(await store.getTreasuryPolicy(initial.workspaceId)).toEqual(
          concurrent.find(Boolean)!
        );
      } finally {
        store.close?.();
      }
    });

    test(`${label}: treasury changes and their pending decisions commit together`, async () => {
      const store = await create();
      try {
        const workspaceId = 'ws_policy_decisions';
        const actorId = 'operator';
        const stage = (version: number) =>
          store.stageApproval({
            workspaceId,
            createdByUserId: actorId,
            actionType: 'wallet.update_treasury_policy',
            summary: 'Raise treasury limits',
            amountCents: 500,
            sourceChannel: 'api',
            payload: { currentPolicyVersion: version },
          });
        const commit = (pendingApproval: Awaited<ReturnType<typeof stage>>) =>
          store.upsertTreasuryPolicy({
            workspaceId,
            customerId: actorId,
            expectedPolicyVersion: Number(pendingApproval.payload['currentPolicyVersion']),
            pendingApproval,
            maxSingleTransferUsdCents: 100,
            maxDailyVolumeUsdCents: 500,
            maxWeeklyVolumeUsdCents: 1_000,
            updatedByUserId: actorId,
          });
        const checkDecision = async (version: number) => {
          const cancelled = await stage(version);
          await store.decideApproval({
            workspaceId,
            approvalId: cancelled.id,
            actorUserId: actorId,
            decision: 'cancelled',
          });
          expect(await commit(cancelled)).toBeNull();
          const winning = await stage(version);
          const stale = await stage(version);
          const committed = await commit(winning);
          expect(committed?.updatedByApprovalId).toBe(winning.id);
          expect((await store.getPendingApproval(winning.id))?.status).toBe('approved');
          expect(await commit(stale)).toBeNull();
          expect((await store.getPendingApproval(stale.id))?.status).toBe('pending');
          expect(await store.getTreasuryPolicy(workspaceId)).toEqual(committed);
        };
        await checkDecision(0);
        await checkDecision(1);
      } finally {
        store.close?.();
      }
    });

    test(`${label}: a treasury freeze advances the version and preserves the current owner, rules and usage`, async () => {
      const store = await create();
      try {
        const freeze = {
          workspaceId: 'ws_treasury_freeze',
          actorId: 'admin',
          environment: 'testnet' as const,
          nowIso: '2026-12-26T00:00:00.000Z',
        };
        const initial = await store.engageTreasuryKillSwitch(freeze);
        expect(initial).toMatchObject({
          policyVersion: 1,
          enabled: false,
          killSwitchEngaged: true,
          allowedRails: [],
          allowedAssets: [],
          maxWeeklyVolumeUsdCents: 0,
        });
        const configured = await store.upsertTreasuryPolicy({
          ...initial,
          expectedPolicyVersion: 1,
          customerId: 'owner',
          environment: 'mainnet',
          enabled: true,
          killSwitchEngaged: false,
          maxDailyVolumeUsdCents: 5_000,
          dailySpentUsdCents: 1_000,
          allowedDestinations: ['office'],
          updatedByApprovalId: 'previous',
          updatedByUserId: 'owner',
        });
        if (!configured) throw new Error('Unexpected treasury policy conflict');
        const frozen = await store.engageTreasuryKillSwitch(freeze);
        expect(frozen).toEqual({
          ...configured,
          policyVersion: 3,
          killSwitchEngaged: true,
          updatedByUserId: 'admin',
          updatedByApprovalId: null,
          updatedAt: freeze.nowIso,
        });
        expect(await store.getTreasuryPolicy(freeze.workspaceId)).toEqual(frozen);
      } finally {
        store.close?.();
      }
    });

    test(`${label}: treasury_policies upsert preserves rolling spend across version bumps and validates bounds`, async () => {
      const store = await create();
      try {
        expect(await store.getTreasuryPolicy('ws_treasury_1')).toBeNull();

        const created = await store.upsertTreasuryPolicy({
          expectedPolicyVersion: 0,
          workspaceId: 'ws_treasury_1',
          customerId: 'cust_treasury_1',
          allowedRails: ['cctp', 'layerzero'],
          allowedChains: ['stellar-testnet', 'base-sepolia', 'arbitrum-sepolia'],
          allowedAssets: ['USDC'],
          allowedDestinations: ['0x1111111111111111111111111111111111111111'],
          maxSingleTransferUsdCents: 100_000,
          maxDailyVolumeUsdCents: 250_000,
          maxWeeklyVolumeUsdCents: 1_000_000,
          requirePasskeyAboveUsdCents: 50_000,
          maxSlippageBps: 75,
          maxBridgeFeeUsdCents: 750,
          maxNativeGasStroops: '75000000',
          minLayerzeroDvnCount: 3,
          requiredLayerzeroDvns: ['dvn_lz_labs', 'dvn_nethermind', 'dvn_horizen'],
          allowedAxelarItsTokenIds: ['0xaaaa'],
          cooldownSeconds: 60,
          updatedByUserId: 'usr_owner',
          updatedByApprovalId: 'apr_pol_1',
          createdAt: '2026-12-25T10:00:00.000Z',
          updatedAt: '2026-12-25T10:00:00.000Z',
        });

        if (!created) throw new Error('Unexpected treasury policy conflict');
        expect(created.policyVersion).toBe(1);
        expect(created.enabled).toBe(true);
        expect(created.killSwitchEngaged).toBe(false);
        expect(created.environment).toBe('testnet');
        expect(created.requireOwnTreasuryDestination).toBe(true);
        expect(created.allowedRails).toEqual(['cctp', 'layerzero']);
        expect(created.dailySpentUsdCents).toBe(0);
        expect(created.weeklySpentUsdCents).toBe(0);

        const transfer = await store.saveTreasuryTransfer({
          transferId: 'trf_pol_keep_1',
          workspaceId: 'ws_treasury_1',
          customerId: 'cust_treasury_1',
          idempotencyKey: 'idem_pol_keep_1',
          rail: 'cctp',
          status: 'approved',
          sourceChain: 'stellar-testnet',
          destinationChain: 'base-sepolia',
          asset: 'USDC',
          sourceAddress: 'GABC123',
          destinationAddress: '0x1111111111111111111111111111111111111111',
          amountSourceMinor: '400000000',
          expectedDestinationMinor: '399500000',
          amountUsdCents: 40_000,
          quote: { rail: 'cctp', feeBps: 10 },
          preparedPayload: { xdr: 'AAAA' },
          quoteExpiresAt: '2026-12-25T10:15:00.000Z',
          createdAt: '2026-12-25T10:01:00.000Z',
          updatedAt: '2026-12-25T10:01:00.000Z',
        });

        const consumed = await store.consumeTreasuryPolicyBudget({
          workspaceId: 'ws_treasury_1',
          transferId: transfer.transferId,
          amountUsdCents: 40_000,
          nowIso: '2026-12-25T10:05:00.000Z',
        });
        expect(consumed.ok).toBe(true);

        const bumped = await store.upsertTreasuryPolicy({
          expectedPolicyVersion: 1,
          workspaceId: 'ws_treasury_1',
          customerId: 'cust_treasury_1',
          allowedRails: ['cctp', 'layerzero', 'axelar'],
          maxSingleTransferUsdCents: 150_000,
          maxDailyVolumeUsdCents: 300_000,
          maxWeeklyVolumeUsdCents: 1_200_000,
          updatedByUserId: 'usr_owner',
          updatedByApprovalId: 'apr_pol_2',
          updatedAt: '2026-12-25T10:10:00.000Z',
        });
        if (!bumped) throw new Error('Unexpected treasury policy conflict');
        expect(bumped.policyVersion).toBe(2);
        expect(bumped.createdAt).toBe('2026-12-25T10:00:00.000Z');
        expect(bumped.dailySpentUsdCents).toBe(40_000);
        expect(bumped.spentDayUtcIso).toBe('2026-12-25');
        expect(bumped.weeklySpentUsdCents).toBe(40_000);
        expect(bumped.spentWeekUtcIso).toBe('2026-W52');
        expect(bumped.lastExecutedAt).toBe('2026-12-25T10:05:00.000Z');
        expect(bumped.allowedRails).toEqual(['cctp', 'layerzero', 'axelar']);
        expect(bumped.allowedChains).toEqual([
          'stellar-testnet',
          'base-sepolia',
          'arbitrum-sepolia',
        ]);
        expect(bumped.minLayerzeroDvnCount).toBe(3);

        const overridden = await store.upsertTreasuryPolicy({
          expectedPolicyVersion: 2,
          workspaceId: 'ws_treasury_1',
          customerId: 'cust_treasury_1',
          maxSingleTransferUsdCents: 150_000,
          maxDailyVolumeUsdCents: 300_000,
          maxWeeklyVolumeUsdCents: 1_200_000,
          dailySpentUsdCents: 10_000,
          spentDayUtcIso: '2026-12-25',
          weeklySpentUsdCents: 10_000,
          spentWeekUtcIso: '2026-W52',
          lastExecutedAt: null,
          updatedByUserId: 'usr_owner',
          updatedAt: '2026-12-25T10:15:00.000Z',
        });
        if (!overridden) throw new Error('Unexpected treasury policy conflict');
        expect(overridden.policyVersion).toBe(3);
        expect(overridden.dailySpentUsdCents).toBe(10_000);
        expect(overridden.weeklySpentUsdCents).toBe(10_000);
        expect(overridden.lastExecutedAt).toBeNull();

        await expect(
          store.upsertTreasuryPolicy({
            expectedPolicyVersion: 0,
            workspaceId: 'ws_treasury_bad',
            customerId: 'cust_1',
            maxSingleTransferUsdCents: 1000,
            maxDailyVolumeUsdCents: 2000,
            maxWeeklyVolumeUsdCents: 5000,
            maxSlippageBps: 1001,
            updatedByUserId: 'usr_owner',
          })
        ).rejects.toThrow();

        await expect(
          store.upsertTreasuryPolicy({
            expectedPolicyVersion: 0,
            workspaceId: 'ws_treasury_bad',
            customerId: 'cust_1',
            maxSingleTransferUsdCents: 1000,
            maxDailyVolumeUsdCents: 2000,
            maxWeeklyVolumeUsdCents: 5000,
            minLayerzeroDvnCount: 0,
            updatedByUserId: 'usr_owner',
          })
        ).rejects.toThrow();
      } finally {
        store.close?.();
      }
    });

    test(`${label}: consumeTreasuryPolicyBudget enforces caps, cooldown, kill-switch, UTC day/week rollovers, concurrency, and idempotency`, async () => {
      const store = await create();
      try {
        expect(
          await store.consumeTreasuryPolicyBudget({
            workspaceId: 'ws_budget',
            transferId: 'trf_missing',
            amountUsdCents: 0,
          })
        ).toEqual({ ok: false, reason: 'limit_or_cooldown_exceeded' });

        expect(
          await store.consumeTreasuryPolicyBudget({
            workspaceId: 'ws_budget',
            transferId: 'trf_missing',
            amountUsdCents: -100,
          })
        ).toEqual({ ok: false, reason: 'limit_or_cooldown_exceeded' });

        expect(
          await store.consumeTreasuryPolicyBudget({
            workspaceId: 'ws_budget',
            transferId: 'trf_missing',
            amountUsdCents: 1_000,
          })
        ).toEqual({ ok: false, reason: 'transfer_not_found' });

        const unapproved = await store.saveTreasuryTransfer(
          makeBudgetTestTransfer({
            transferId: 'trf_quoted',
            idempotencyKey: 'idem_quoted',
            status: 'staged_approval',
          })
        );

        expect(
          await store.consumeTreasuryPolicyBudget({
            workspaceId: 'ws_other',
            transferId: unapproved.transferId,
            amountUsdCents: 50_000,
          })
        ).toEqual({ ok: false, reason: 'transfer_not_found' });

        expect(
          await store.consumeTreasuryPolicyBudget({
            workspaceId: 'ws_budget',
            transferId: unapproved.transferId,
            amountUsdCents: 50_000,
          })
        ).toEqual({ ok: false, reason: 'transfer_not_approved' });

        const trf1 = await store.saveTreasuryTransfer(
          makeBudgetTestTransfer({
            transferId: 'trf_1',
            idempotencyKey: 'idem_1',
            amountUsdCents: 60_000,
          })
        );

        expect(
          await store.consumeTreasuryPolicyBudget({
            workspaceId: 'ws_budget',
            transferId: trf1.transferId,
            amountUsdCents: 60_000,
            nowIso: '2026-12-25T10:00:00.500Z',
          })
        ).toEqual({ ok: false, reason: 'policy_not_found' });
        expect((await store.getTreasuryTransfer(trf1.transferId))?.budgetConsumed).toBe(false);

        await store.upsertTreasuryPolicy({
          expectedPolicyVersion: 0,
          workspaceId: 'ws_budget',
          customerId: 'cust_budget',
          enabled: true,
          killSwitchEngaged: true,
          maxSingleTransferUsdCents: 70_000,
          maxDailyVolumeUsdCents: 100_000,
          maxWeeklyVolumeUsdCents: 150_000,
          cooldownSeconds: 60,
          updatedByUserId: 'usr_admin',
        });

        expect(
          await store.consumeTreasuryPolicyBudget({
            workspaceId: 'ws_budget',
            transferId: trf1.transferId,
            amountUsdCents: 60_000,
            nowIso: '2026-12-25T10:00:00.500Z',
          })
        ).toEqual({ ok: false, reason: 'policy_disabled_or_killed' });
        expect((await store.getTreasuryTransfer(trf1.transferId))?.budgetConsumed).toBe(false);

        await store.upsertTreasuryPolicy({
          expectedPolicyVersion: 1,
          workspaceId: 'ws_budget',
          customerId: 'cust_budget',
          enabled: false,
          killSwitchEngaged: false,
          maxSingleTransferUsdCents: 70_000,
          maxDailyVolumeUsdCents: 100_000,
          maxWeeklyVolumeUsdCents: 150_000,
          cooldownSeconds: 60,
          updatedByUserId: 'usr_admin',
        });

        expect(
          await store.consumeTreasuryPolicyBudget({
            workspaceId: 'ws_budget',
            transferId: trf1.transferId,
            amountUsdCents: 60_000,
            nowIso: '2026-12-25T10:00:00.500Z',
          })
        ).toEqual({ ok: false, reason: 'policy_disabled_or_killed' });

        await store.upsertTreasuryPolicy({
          expectedPolicyVersion: 2,
          workspaceId: 'ws_budget',
          customerId: 'cust_budget',
          enabled: true,
          killSwitchEngaged: false,
          maxSingleTransferUsdCents: 70_000,
          maxDailyVolumeUsdCents: 100_000,
          maxWeeklyVolumeUsdCents: 150_000,
          cooldownSeconds: 60,
          updatedByUserId: 'usr_admin',
        });

        const trfTooBig = await store.saveTreasuryTransfer(
          makeBudgetTestTransfer({
            transferId: 'trf_too_big',
            idempotencyKey: 'idem_too_big',
            amountUsdCents: 70_001,
          })
        );
        expect(
          await store.consumeTreasuryPolicyBudget({
            workspaceId: 'ws_budget',
            transferId: trfTooBig.transferId,
            amountUsdCents: 70_001,
            nowIso: '2026-12-25T10:00:00.500Z',
          })
        ).toEqual({ ok: false, reason: 'limit_or_cooldown_exceeded' });
        expect((await store.getTreasuryTransfer(trfTooBig.transferId))?.budgetConsumed).toBe(false);

        const [firstCall, secondCall] = await Promise.all([
          store.consumeTreasuryPolicyBudget({
            workspaceId: 'ws_budget',
            transferId: trf1.transferId,
            amountUsdCents: 60_000,
            nowIso: '2026-12-25T10:00:00.500Z',
          }),
          store.consumeTreasuryPolicyBudget({
            workspaceId: 'ws_budget',
            transferId: trf1.transferId,
            amountUsdCents: 60_000,
            nowIso: '2026-12-25T10:00:00.500Z',
          }),
        ]);
        expect(firstCall.ok).toBe(true);
        expect(secondCall.ok).toBe(true);
        if (firstCall.ok && secondCall.ok) {
          expect(firstCall.alreadyConsumedForTransfer).not.toBe(
            secondCall.alreadyConsumedForTransfer
          );
          expect(firstCall.policy.dailySpentUsdCents).toBe(60_000);
          expect(firstCall.policy.weeklySpentUsdCents).toBe(60_000);
        }

        await store.saveTreasuryTransfer({
          ...trf1,
          status: 'source_submitted',
          sourceTxHash: '0xtx1',
          updatedAt: '2026-12-25T10:00:05.000Z',
        });
        const replayAfterSubmit = await store.consumeTreasuryPolicyBudget({
          workspaceId: 'ws_budget',
          transferId: trf1.transferId,
          amountUsdCents: 60_000,
          nowIso: '2026-12-25T10:00:10.000Z',
        });
        expect(replayAfterSubmit.ok).toBe(true);
        if (replayAfterSubmit.ok) {
          expect(replayAfterSubmit.alreadyConsumedForTransfer).toBe(true);
          expect(replayAfterSubmit.policy.dailySpentUsdCents).toBe(60_000);
        }

        const trf2 = await store.saveTreasuryTransfer(
          makeBudgetTestTransfer({
            transferId: 'trf_2',
            idempotencyKey: 'idem_2',
            amountUsdCents: 35_000,
          })
        );
        expect(
          await store.consumeTreasuryPolicyBudget({
            workspaceId: 'ws_budget',
            transferId: trf2.transferId,
            amountUsdCents: 35_000,
            nowIso: '2026-12-25T10:01:00.499Z',
          })
        ).toEqual({ ok: false, reason: 'limit_or_cooldown_exceeded' });
        expect((await store.getTreasuryTransfer(trf2.transferId))?.budgetConsumed).toBe(false);

        const trf2Ok = await store.consumeTreasuryPolicyBudget({
          workspaceId: 'ws_budget',
          transferId: trf2.transferId,
          amountUsdCents: 35_000,
          nowIso: '2026-12-25T10:01:00.500Z',
        });
        expect(trf2Ok.ok).toBe(true);
        if (trf2Ok.ok) {
          expect(trf2Ok.policy.dailySpentUsdCents).toBe(95_000);
          expect(trf2Ok.policy.weeklySpentUsdCents).toBe(95_000);
          expect(trf2Ok.policy.spentDayUtcIso).toBe('2026-12-25');
          expect(trf2Ok.policy.spentWeekUtcIso).toBe('2026-W52');
        }

        await store.upsertTreasuryPolicy({
          expectedPolicyVersion: 3,
          workspaceId: 'ws_budget',
          customerId: 'cust_budget',
          maxSingleTransferUsdCents: 70_000,
          maxDailyVolumeUsdCents: 100_000,
          maxWeeklyVolumeUsdCents: 150_000,
          cooldownSeconds: 0,
          updatedByUserId: 'usr_admin',
        });
        const trfRaceA = await store.saveTreasuryTransfer(
          makeBudgetTestTransfer({
            transferId: 'trf_race_a',
            idempotencyKey: 'idem_race_a',
            amountUsdCents: 5_000,
          })
        );
        const trfRaceB = await store.saveTreasuryTransfer(
          makeBudgetTestTransfer({
            transferId: 'trf_race_b',
            idempotencyKey: 'idem_race_b',
            amountUsdCents: 5_000,
          })
        );
        const [raceResA, raceResB] = await Promise.all([
          store.consumeTreasuryPolicyBudget({
            workspaceId: 'ws_budget',
            transferId: trfRaceA.transferId,
            amountUsdCents: 5_000,
            nowIso: '2026-12-25T10:05:00.000Z',
          }),
          store.consumeTreasuryPolicyBudget({
            workspaceId: 'ws_budget',
            transferId: trfRaceB.transferId,
            amountUsdCents: 5_000,
            nowIso: '2026-12-25T10:05:00.000Z',
          }),
        ]);
        const raceWins = [raceResA, raceResB].filter((r) => r.ok);
        const raceLosses = [raceResA, raceResB].filter((r) => !r.ok);
        expect(raceWins).toHaveLength(1);
        expect(raceLosses).toHaveLength(1);
        expect(raceLosses[0]).toEqual({ ok: false, reason: 'limit_or_cooldown_exceeded' });
        const afterRaceA = await store.getTreasuryTransfer(trfRaceA.transferId);
        const afterRaceB = await store.getTreasuryTransfer(trfRaceB.transferId);
        expect(typeof afterRaceA?.budgetConsumed).toBe('boolean');
        expect(typeof afterRaceB?.budgetConsumed).toBe('boolean');
        expect(afterRaceA?.budgetConsumed).not.toBe(afterRaceB?.budgetConsumed);

        const trfNextDayOverWeekly = await store.saveTreasuryTransfer(
          makeBudgetTestTransfer({
            transferId: 'trf_sat_over_week',
            idempotencyKey: 'idem_sat_over_week',
            amountUsdCents: 50_001,
          })
        );
        expect(
          await store.consumeTreasuryPolicyBudget({
            workspaceId: 'ws_budget',
            transferId: trfNextDayOverWeekly.transferId,
            amountUsdCents: 50_001,
            nowIso: '2026-12-26T00:00:01.000Z',
          })
        ).toEqual({ ok: false, reason: 'limit_or_cooldown_exceeded' });

        const trfSat = await store.saveTreasuryTransfer(
          makeBudgetTestTransfer({
            transferId: 'trf_sat_ok',
            idempotencyKey: 'idem_sat_ok',
            amountUsdCents: 50_000,
          })
        );
        const satResult = await store.consumeTreasuryPolicyBudget({
          workspaceId: 'ws_budget',
          transferId: trfSat.transferId,
          amountUsdCents: 50_000,
          nowIso: '2026-12-26T00:00:02.000Z',
        });
        expect(satResult.ok).toBe(true);
        if (satResult.ok) {
          expect(satResult.policy.dailySpentUsdCents).toBe(50_000);
          expect(satResult.policy.spentDayUtcIso).toBe('2026-12-26');
          expect(satResult.policy.weeklySpentUsdCents).toBe(150_000);
          expect(satResult.policy.spentWeekUtcIso).toBe('2026-W52');
        }

        const trfMon = await store.saveTreasuryTransfer(
          makeBudgetTestTransfer({
            transferId: 'trf_mon_new_week',
            idempotencyKey: 'idem_mon_new_week',
            amountUsdCents: 70_000,
          })
        );
        const monResult = await store.consumeTreasuryPolicyBudget({
          workspaceId: 'ws_budget',
          transferId: trfMon.transferId,
          amountUsdCents: 70_000,
          nowIso: '2026-12-28T00:00:01.000Z',
        });
        expect(monResult.ok).toBe(true);
        if (monResult.ok) {
          expect(monResult.policy.dailySpentUsdCents).toBe(70_000);
          expect(monResult.policy.spentDayUtcIso).toBe('2026-12-28');
          expect(monResult.policy.weeklySpentUsdCents).toBe(70_000);
          expect(monResult.policy.spentWeekUtcIso).toBe('2026-W53');
        }
      } finally {
        store.close?.();
      }
    });

    test(`${label}: releaseTreasuryPolicyBudgetPreBurn refunds when sourceTxHash is null, refuses once broadcast, and guards cross-day buckets`, async () => {
      const store = await create();
      try {
        await store.upsertTreasuryPolicy({
          expectedPolicyVersion: 0,
          workspaceId: 'ws_preburn',
          customerId: 'cust_preburn',
          maxSingleTransferUsdCents: 100_000,
          maxDailyVolumeUsdCents: 200_000,
          maxWeeklyVolumeUsdCents: 500_000,
          updatedByUserId: 'usr_owner',
        });

        const baseTransfer: SaveTreasuryTransferInput = {
          transferId: 'trf_preburn_1',
          workspaceId: 'ws_preburn',
          customerId: 'cust_preburn',
          idempotencyKey: 'idem_preburn_1',
          rail: 'layerzero',
          status: 'approved',
          sourceChain: 'stellar-testnet',
          destinationChain: 'arbitrum-sepolia',
          asset: 'USDC',
          sourceAddress: 'GPRE',
          destinationAddress: '0x3333333333333333333333333333333333333333',
          amountSourceMinor: '300000000',
          expectedDestinationMinor: '299000000',
          amountUsdCents: 30_000,
          quote: { rail: 'layerzero' },
          preparedPayload: { xdr: 'CCCC' },
          quoteExpiresAt: '2026-12-31T00:00:00.000Z',
          createdAt: '2026-12-25T10:00:00.000Z',
          updatedAt: '2026-12-25T10:00:00.000Z',
        };
        const trf1 = await store.saveTreasuryTransfer(baseTransfer);

        expect(
          await store.releaseTreasuryPolicyBudgetPreBurn({
            workspaceId: 'ws_preburn',
            transferId: trf1.transferId,
          })
        ).toBe(false);

        const burn1 = await store.consumeTreasuryPolicyBudget({
          workspaceId: 'ws_preburn',
          transferId: trf1.transferId,
          amountUsdCents: 30_000,
          nowIso: '2026-12-25T10:01:00.000Z',
        });
        expect(burn1.ok).toBe(true);

        const released = await store.releaseTreasuryPolicyBudgetPreBurn({
          workspaceId: 'ws_preburn',
          transferId: trf1.transferId,
          nowIso: '2026-12-25T10:01:05.000Z',
        });
        expect(released).toBe(true);

        expect(
          await store.releaseTreasuryPolicyBudgetPreBurn({
            workspaceId: 'ws_preburn',
            transferId: trf1.transferId,
            nowIso: '2026-12-25T10:01:06.000Z',
          })
        ).toBe(false);

        const policyAfterRelease = await store.getTreasuryPolicy('ws_preburn');
        expect(policyAfterRelease?.dailySpentUsdCents).toBe(0);
        expect(policyAfterRelease?.weeklySpentUsdCents).toBe(0);
        const transferAfterRelease = await store.getTreasuryTransfer(trf1.transferId);
        expect(transferAfterRelease?.budgetConsumed).toBe(false);
        expect(transferAfterRelease?.budgetDayUtcIso).toBeNull();
        expect(transferAfterRelease?.budgetWeekUtcIso).toBeNull();

        const burn2 = await store.consumeTreasuryPolicyBudget({
          workspaceId: 'ws_preburn',
          transferId: trf1.transferId,
          amountUsdCents: 30_000,
          nowIso: '2026-12-25T10:02:00.000Z',
        });
        expect(burn2.ok).toBe(true);

        const submitted = await store.saveTreasuryTransfer({
          ...trf1,
          status: 'source_submitted',
          sourceTxHash: '0xdeadbeef01',
          updatedAt: '2026-12-25T10:02:05.000Z',
        });
        expect(submitted.budgetConsumed).toBe(true);
        expect(submitted.budgetDayUtcIso).toBe('2026-12-25');
        expect(submitted.budgetWeekUtcIso).toBe('2026-W52');

        const refusedAfterBroadcast = await store.releaseTreasuryPolicyBudgetPreBurn({
          workspaceId: 'ws_preburn',
          transferId: trf1.transferId,
          nowIso: '2026-12-25T10:02:10.000Z',
        });
        expect(refusedAfterBroadcast).toBe(false);
        const policyStillCharged = await store.getTreasuryPolicy('ws_preburn');
        expect(policyStillCharged?.dailySpentUsdCents).toBe(30_000);
        expect(policyStillCharged?.weeklySpentUsdCents).toBe(30_000);

        const trfFri = await store.saveTreasuryTransfer({
          ...baseTransfer,
          transferId: 'trf_fri_unbroadcast',
          idempotencyKey: 'idem_fri_unbroadcast',
          amountUsdCents: 20_000,
        });
        expect(
          (
            await store.consumeTreasuryPolicyBudget({
              workspaceId: 'ws_preburn',
              transferId: trfFri.transferId,
              amountUsdCents: 20_000,
              nowIso: '2026-12-25T23:59:50.000Z',
            })
          ).ok
        ).toBe(true);

        const trfSat = await store.saveTreasuryTransfer({
          ...baseTransfer,
          transferId: 'trf_sat_broadcast',
          idempotencyKey: 'idem_sat_broadcast',
          amountUsdCents: 15_000,
        });
        expect(
          (
            await store.consumeTreasuryPolicyBudget({
              workspaceId: 'ws_preburn',
              transferId: trfSat.transferId,
              amountUsdCents: 15_000,
              nowIso: '2026-12-26T00:01:00.000Z',
            })
          ).ok
        ).toBe(true);

        expect(
          await store.releaseTreasuryPolicyBudgetPreBurn({
            workspaceId: 'ws_preburn',
            transferId: trfFri.transferId,
            nowIso: '2026-12-26T00:02:00.000Z',
          })
        ).toBe(true);

        const policyCrossDay = await store.getTreasuryPolicy('ws_preburn');
        expect(policyCrossDay?.spentDayUtcIso).toBe('2026-12-26');
        expect(policyCrossDay?.dailySpentUsdCents).toBe(15_000);
        expect(policyCrossDay?.spentWeekUtcIso).toBe('2026-W52');
        expect(policyCrossDay?.weeklySpentUsdCents).toBe(45_000);
      } finally {
        store.close?.();
      }
    });

    test(`${label}: treasury_transfers supports lookup by idempotencyKey and approvalId, uniqueness, and filtered listing`, async () => {
      const store = await create();
      try {
        const t1: TreasuryTransferStoreRecord = await store.saveTreasuryTransfer({
          transferId: 'trf_list_1',
          workspaceId: 'ws_list_a',
          customerId: 'cust_a',
          idempotencyKey: 'idem_shared_key',
          rail: 'cctp',
          status: 'staged_approval',
          sourceChain: 'stellar-testnet',
          destinationChain: 'base-sepolia',
          asset: 'USDC',
          sourceAddress: 'G1',
          destinationAddress: '0x1111111111111111111111111111111111111111',
          amountSourceMinor: '100000000',
          expectedDestinationMinor: '99900000',
          amountUsdCents: 10_000,
          bridgeFeeUsdCents: 10,
          nativeGasFeeMinor: '100000',
          approvalId: 'apr_trf_1',
          approvalIntentId: 'wint_trf_1',
          quote: { route: 'cctp-v2' },
          preparedPayload: { step: 1 },
          tracking: { stage: 'pending_approval' },
          history: [{ status: 'quoted', at: '2026-12-25T08:00:00.000Z' }],
          quoteExpiresAt: '2026-12-25T09:00:00.000Z',
          createdAt: '2026-12-25T08:00:00.000Z',
          updatedAt: '2026-12-25T08:00:00.000Z',
        });

        const t2 = await store.saveTreasuryTransfer({
          transferId: 'trf_list_2',
          workspaceId: 'ws_list_a',
          customerId: 'cust_a',
          idempotencyKey: 'idem_key_2',
          rail: 'axelar',
          status: 'completed',
          sourceChain: 'stellar-testnet',
          destinationChain: 'avalanche-fuji',
          asset: 'USDC',
          sourceAddress: 'G1',
          destinationAddress: '0x2222222222222222222222222222222222222222',
          isOwnTreasuryRebalance: false,
          amountSourceMinor: '200000000',
          expectedDestinationMinor: '199000000',
          actualDestinationMinor: '199000000',
          amountUsdCents: 20_000,
          approvalId: 'apr_trf_2',
          sourceTxHash: '0xsrc2',
          externalMessageId: 'axl_msg_2',
          destinationTxHash: '0xdst2',
          quote: { route: 'axelar-its' },
          preparedPayload: { step: 2 },
          quoteExpiresAt: '2026-12-25T10:00:00.000Z',
          createdAt: '2026-12-25T09:00:00.000Z',
          updatedAt: '2026-12-25T09:05:00.000Z',
          completedAt: '2026-12-25T09:05:00.000Z',
        });

        const tOtherWs = await store.saveTreasuryTransfer({
          transferId: 'trf_list_other_ws',
          workspaceId: 'ws_list_b',
          customerId: 'cust_b',
          idempotencyKey: 'idem_shared_key',
          rail: 'layerzero',
          status: 'quoted',
          sourceChain: 'stellar-testnet',
          destinationChain: 'optimism-sepolia',
          asset: 'USDC',
          sourceAddress: 'G2',
          destinationAddress: '0x3333333333333333333333333333333333333333',
          amountSourceMinor: '50000000',
          expectedDestinationMinor: '49500000',
          amountUsdCents: 5_000,
          quote: { route: 'lz-v2' },
          preparedPayload: { step: 1 },
          quoteExpiresAt: '2026-12-25T11:00:00.000Z',
          createdAt: '2026-12-25T09:30:00.000Z',
          updatedAt: '2026-12-25T09:30:00.000Z',
        });

        await expect(
          store.saveTreasuryTransfer({
            transferId: 'trf_list_dup',
            workspaceId: 'ws_list_a',
            customerId: 'cust_a',
            idempotencyKey: 'idem_shared_key',
            rail: 'cctp',
            status: 'quoted',
            sourceChain: 'stellar-testnet',
            destinationChain: 'base-sepolia',
            asset: 'USDC',
            sourceAddress: 'G1',
            destinationAddress: '0x1111111111111111111111111111111111111111',
            amountSourceMinor: '100000000',
            expectedDestinationMinor: '99900000',
            amountUsdCents: 10_000,
            quote: {},
            preparedPayload: {},
            quoteExpiresAt: '2026-12-25T09:00:00.000Z',
          })
        ).rejects.toThrow();

        expect(
          (await store.getTreasuryTransferByIdempotencyKey('ws_list_a', 'idem_shared_key'))
            ?.transferId
        ).toBe(t1.transferId);
        expect(
          (await store.getTreasuryTransferByIdempotencyKey('ws_list_b', 'idem_shared_key'))
            ?.transferId
        ).toBe(tOtherWs.transferId);
        expect(
          await store.getTreasuryTransferByIdempotencyKey('ws_list_a', 'idem_missing')
        ).toBeNull();

        expect((await store.getTreasuryTransferByApprovalId('apr_trf_1'))?.transferId).toBe(
          t1.transferId
        );
        expect((await store.getTreasuryTransferByApprovalId('apr_trf_2'))?.transferId).toBe(
          t2.transferId
        );
        expect(await store.getTreasuryTransferByApprovalId('apr_missing')).toBeNull();

        const allWsA = await store.listTreasuryTransfers('ws_list_a');
        expect(allWsA.map((item) => item.transferId)).toEqual(['trf_list_2', 'trf_list_1']);

        expect(
          (await store.listTreasuryTransfers('ws_list_a', { status: 'completed' })).map(
            (item) => item.transferId
          )
        ).toEqual(['trf_list_2']);
        expect(
          (await store.listTreasuryTransfers('ws_list_a', { rail: 'cctp' })).map(
            (item) => item.transferId
          )
        ).toEqual(['trf_list_1']);
        expect(
          (
            await store.listTreasuryTransfers('ws_list_a', {
              rail: 'axelar',
              status: 'completed',
            })
          ).map((item) => item.transferId)
        ).toEqual(['trf_list_2']);
        expect(
          (await store.listTreasuryTransfers('ws_list_a', { limit: 1 })).map(
            (item) => item.transferId
          )
        ).toEqual(['trf_list_2']);
        expect(await store.listTreasuryTransfers('ws_list_a', { limit: 0 })).toEqual([]);
      } finally {
        store.close?.();
      }
    });
  }

  test('0003_didit_compliance.sql migration applies cleanly to SQLite', async () => {
    const migrationSql = await Bun.file(
      new URL('../migrations/0003_didit_compliance.sql', import.meta.url)
    ).text();
    const sqlite = new Database(':memory:');
    try {
      sqlite.exec(migrationSql);
      const columns = sqlite.query('PRAGMA table_info(customer_compliance)').all() as Array<{
        name: string;
      }>;
      expect(columns.map((c) => c.name)).toEqual([
        'customer_id',
        'didit_session_id',
        'kyc_status',
        'full_name',
        'document_number',
        'country_code',
        'last_transaction_id',
        'last_transaction_status',
        'last_transaction_score',
        'last_transaction_rules_json',
        'wallet_alerts_json',
        'created_at',
        'updated_at',
      ]);
    } finally {
      sqlite.close();
    }
  });

  test('0004_inbound_deposits.sql migration applies cleanly to SQLite with expected columns and unique constraint', async () => {
    const migrationSql = await Bun.file(
      new URL('../migrations/0004_inbound_deposits.sql', import.meta.url)
    ).text();
    const sqlite = new Database(':memory:');
    try {
      sqlite.exec(migrationSql);
      const columns = sqlite.query('PRAGMA table_info(inbound_deposits)').all() as Array<{
        name: string;
      }>;
      expect(columns.map((c) => c.name)).toEqual([
        'id',
        'customer_id',
        'workspace_id',
        'network',
        'asset',
        'amount_minor',
        'amount_display_cents',
        'currency',
        'tx_hash',
        'log_index',
        'sender_address',
        'source',
        'notified_at',
        'whatsapp_message_id',
        'created_at',
      ]);

      const indexes = sqlite.query('PRAGMA index_list(inbound_deposits)').all() as Array<{
        name: string;
        unique: number;
      }>;
      const uniqueEventIdx = indexes.find(
        (idx) => idx.name === 'idx_inbound_deposits_unique_event'
      );
      const customerCreatedIdx = indexes.find(
        (idx) => idx.name === 'idx_inbound_deposits_customer_created'
      );
      expect(uniqueEventIdx?.unique).toBe(1);
      expect(customerCreatedIdx?.unique).toBe(0);

      const uniqueIdxColumns = sqlite
        .query('PRAGMA index_info(idx_inbound_deposits_unique_event)')
        .all() as Array<{ name: string }>;
      expect(uniqueIdxColumns.map((c) => c.name)).toEqual(['network', 'tx_hash', 'log_index']);

      const insertStmt = sqlite.query(
        `INSERT INTO inbound_deposits (
          id, customer_id, workspace_id, network, asset, amount_minor,
          amount_display_cents, currency, tx_hash, log_index, sender_address,
          source, notified_at, whatsapp_message_id, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );
      insertStmt.run(
        'dep_mig_1',
        'cust_ana',
        'ws_1',
        'arc-testnet',
        'USDC',
        '1000000',
        100,
        'USD',
        '0xabc',
        0,
        null,
        'webhook',
        null,
        null,
        '2026-12-25T12:00:00.000Z'
      );
      expect(() =>
        insertStmt.run(
          'dep_mig_2',
          'cust_ana',
          'ws_1',
          'arc-testnet',
          'USDC',
          '1000000',
          100,
          'USD',
          '0xabc',
          0,
          null,
          'arc_rpc_poll',
          null,
          null,
          '2026-12-25T12:01:00.000Z'
        )
      ).toThrow();
      insertStmt.run(
        'dep_mig_3',
        'cust_ana',
        'ws_1',
        'arc-testnet',
        'USDC',
        '1000000',
        100,
        'USD',
        '0xabc',
        1,
        null,
        'arc_rpc_poll',
        null,
        null,
        '2026-12-25T12:02:00.000Z'
      );
    } finally {
      sqlite.close();
    }
  });

  test('0005_stellar_native_features.sql applies cleanly on top of 0001-0004 migrations', async () => {
    const migrations = [
      '0001_initial.sql',
      '0002_pasillo_durable_state.sql',
      '0003_didit_compliance.sql',
      '0004_inbound_deposits.sql',
      '0005_stellar_native_features.sql',
    ];
    const sqlite = new Database(':memory:');
    try {
      for (const file of migrations) {
        const sqlText = await Bun.file(new URL(`../migrations/${file}`, import.meta.url)).text();
        sqlite.exec(sqlText);
      }

      const walletCols = (
        sqlite.query('PRAGMA table_info(customer_wallets)').all() as Array<{ name: string }>
      ).map((c) => c.name);
      expect(walletCols).toContain('locale');
      expect(walletCols).toContain('onchain_policy_json');

      const sessionCols = (
        sqlite.query('PRAGMA table_info(wallet_approval_sessions)').all() as Array<{ name: string }>
      ).map((c) => c.name);
      expect(sessionCols).toContain('locale');

      const expectedTables: Record<string, string[]> = {
        claimable_payment_links: [
          'id',
          'workspace_id',
          'sender_customer_id',
          'kind',
          'claim_code_hash',
          'recipient_hint',
          'asset_code',
          'amount_cents',
          'currency',
          'escrow_mode',
          'onchain_escrow_id',
          'status',
          'tx_hash',
          'claim_tx_hash',
          'claimed_by_customer_id',
          'expires_at',
          'created_at',
          'updated_at',
        ],
        wallet_guardians: [
          'id',
          'customer_id',
          'guardian_label',
          'guardian_wa_id',
          'signer_key',
          'policy_type',
          'context_rule_id',
          'weight',
          'status',
          'recovery_status',
          'recovery_unlock_at',
          'recovery_new_passkey_spki',
          'created_at',
          'updated_at',
        ],
        anchor_sessions: [
          'id',
          'customer_id',
          'workspace_id',
          'anchor_domain',
          'kind',
          'external_tx_id',
          'interactive_url',
          'asset_code',
          'amount_cents',
          'status',
          'memo',
          'stellar_tx_hash',
          'expires_at',
          'created_at',
          'updated_at',
        ],
        yield_positions: [
          'id',
          'customer_id',
          'protocol',
          'vault_address',
          'asset_code',
          'principal_units',
          'shares_units',
          'usd_equivalent_cents',
          'apy_bps',
          'last_tx_hash',
          'created_at',
          'updated_at',
        ],
        fx_rate_alerts: [
          'id',
          'workspace_id',
          'customer_id',
          'whatsapp_user_id',
          'base_currency',
          'quote_currency',
          'direction',
          'target_rate_micros',
          'status',
          'cooldown_until',
          'last_triggered_at',
          'created_at',
          'updated_at',
        ],
      };

      for (const [tableName, expectedCols] of Object.entries(expectedTables)) {
        const cols = (
          sqlite.query(`PRAGMA table_info(${tableName})`).all() as Array<{ name: string }>
        ).map((c) => c.name);
        expect(cols).toEqual(expectedCols);
      }

      const claimIndexes = sqlite
        .query('PRAGMA index_list(claimable_payment_links)')
        .all() as Array<{ name: string; unique: number }>;
      expect(
        claimIndexes.find((i) => i.name === 'idx_claimable_payment_links_code_hash')?.unique
      ).toBe(1);
      expect(
        claimIndexes.find((i) => i.name === 'idx_claimable_payment_links_sender_created')?.unique
      ).toBe(0);

      const yieldIndexes = sqlite.query('PRAGMA index_list(yield_positions)').all() as Array<{
        name: string;
        unique: number;
      }>;
      expect(
        yieldIndexes.find((i) => i.name === 'idx_yield_positions_customer_vault')?.unique
      ).toBe(1);
    } finally {
      sqlite.close();
    }
  });

  test('0029 preserves old alerts without granting consent and permits one active opt-in per binding', async () => {
    const { d1, sqlite, close } = createSqliteBackedD1Shim();
    try {
      const files = [
        '0001_initial.sql',
        '0002_pasillo_durable_state.sql',
        '0003_didit_compliance.sql',
        '0004_inbound_deposits.sql',
        '0005_stellar_native_features.sql',
        '0029_fx_alert_consent.sql',
      ];
      const statements = await Promise.all(
        files.map((file) => Bun.file(new URL('../migrations/' + file, import.meta.url)).text())
      );
      const migration = statements.pop()!;
      sqlite.exec(statements.join('\n'));
      sqlite.exec(`INSERT INTO fx_rate_alerts
        (id,workspace_id,customer_id,base_currency,quote_currency,direction,target_rate_micros,created_at,updated_at)
        VALUES ('legacy','personal','owner','USD','MXN','above',17000000,'2026-01-01','2026-01-01')`);
      sqlite.exec(migration);
      await ensureD1Schema(d1);
      const store = createD1HarnessStore(d1);
      expect(await store.listFxRateAlerts()).toMatchObject([
        { id: 'legacy', consentBinding: null, observedRateMicros: null },
      ]);
      const create = () =>
        store.createFxRateAlert({
          workspaceId: 'personal',
          customerId: 'owner',
          baseCurrency: 'USD',
          quoteCurrency: 'MXN',
          direction: 'above',
          targetRateMicros: 17_000_000,
          consentBinding: 'owner-consent',
        });
      const [a, b] = await Promise.all([create(), create()]);
      expect(a.id).toBe(b.id);
      await store.updateFxRateAlert(a.id, { expectedStatus: 'active', status: 'cancelled' });
      expect(
        await store.updateFxRateAlert(b.id, { expectedStatus: 'active', status: 'triggered' })
      ).toBeNull();
      expect((await create()).id).not.toBe(a.id);
    } finally {
      close();
    }
  });

  test('sqlite and d1 stores idempotently upgrade pre-0005 databases lacking new columns and tables', async () => {
    const preMigrations = [
      '0001_initial.sql',
      '0002_pasillo_durable_state.sql',
      '0003_didit_compliance.sql',
      '0004_inbound_deposits.sql',
    ];
    const preMigrationSqls = await Promise.all(
      preMigrations.map((file) =>
        Bun.file(new URL(`../migrations/${file}`, import.meta.url)).text()
      )
    );

    const seedLegacyRows = (sqlite: Database) => {
      for (const sqlText of preMigrationSqls) {
        sqlite.exec(sqlText);
      }
      sqlite.exec(`
        INSERT INTO customer_wallets (
          customer_id, workspace_id, whatsapp_user_id, display_name,
          stellar_network, stellar_address, stellar_deployed,
          arc_network, arc_address, arc_deployed,
          passkey_credential_id, passkey_public_key_spki, passkey_rp_id,
          passkey_counter, holdings_json, created_at, updated_at
        ) VALUES (
          'cust_legacy', 'ws_demo_stellar', '15550009999', 'Legacy User',
          'stellar-testnet', 'CLEGACY111', 1,
          'arc-testnet', '0x9999999999999999999999999999999999999999', 1,
          'cred_legacy', 'spki_legacy', 'approve.pasillo.example',
          3, '[]', '2026-12-20T00:00:00.000Z', '2026-12-20T00:00:00.000Z'
        );
        INSERT INTO wallet_approval_sessions (
          intent_id, approval_id, workspace_id, customer_id, session_kind,
          token_hash, channel_thread_id, recipient_display_name, bank_display_name,
          destination_city, prepared_json, simulation_json, steps_json,
          execution_result_json, expires_at, consumed_at, created_at
        ) VALUES (
          'wint_legacy', NULL, 'ws_demo_stellar', 'cust_legacy', 'transfer',
          'hash_legacy', NULL, 'Recipient', 'Bank',
          'Quito', '{}', '{}', '[]',
          NULL, '2026-12-30T00:00:00.000Z', NULL, '2026-12-20T00:00:00.000Z'
        );
      `);
    };

    const tmpDbPath = join(tmpdir(), `stellar-db-upgrade-${crypto.randomUUID()}.sqlite`);
    try {
      const legacyDb = new Database(tmpDbPath);
      seedLegacyRows(legacyDb);
      legacyDb.close();

      const upgradedSqlite = createSqliteHarnessStore(tmpDbPath);
      try {
        const wallet = await upgradedSqlite.getCustomerWallet('cust_legacy');
        expect(wallet?.locale).toBeNull();
        expect(wallet?.onchainPolicy).toEqual({});
        const session = await upgradedSqlite.getWalletApprovalSession('wint_legacy');
        expect(session?.locale).toBeNull();

        await upgradedSqlite.updateCustomerWalletLocale('cust_legacy', 'es-EC');
        await upgradedSqlite.updateCustomerWalletOnchainPolicy('cust_legacy', { maxCents: 75000 });
        await upgradedSqlite.createFxRateAlert({
          id: 'fxa_legacy_upgrade',
          workspaceId: 'ws_demo_stellar',
          customerId: 'cust_legacy',
          baseCurrency: 'USD',
          quoteCurrency: 'EUR',
          direction: 'below',
          targetRateMicros: 920_000,
        });
      } finally {
        upgradedSqlite.close();
      }

      const reopenedSqlite = createSqliteHarnessStore(tmpDbPath);
      try {
        const wallet = await reopenedSqlite.getCustomerWallet('cust_legacy');
        expect(wallet?.locale).toBe('es-EC');
        expect(wallet?.onchainPolicy).toEqual({ maxCents: 75000 });
        expect(await reopenedSqlite.listFxRateAlerts({ customerId: 'cust_legacy' })).toHaveLength(
          1
        );
      } finally {
        reopenedSqlite.close();
      }
    } finally {
      rmSync(tmpDbPath, { force: true });
      rmSync(`${tmpDbPath}-wal`, { force: true });
      rmSync(`${tmpDbPath}-shm`, { force: true });
    }

    const { d1, sqlite, close } = createSqliteBackedD1Shim();
    try {
      seedLegacyRows(sqlite);
      await ensureD1Schema(d1);
      await ensureD1Schema(d1);

      const d1Store = createD1HarnessStore(d1);
      const wallet = await d1Store.getCustomerWallet('cust_legacy');
      expect(wallet?.locale).toBeNull();
      expect(wallet?.onchainPolicy).toEqual({});
      const session = await d1Store.getWalletApprovalSession('wint_legacy');
      expect(session?.locale).toBeNull();

      const updated = await d1Store.updateCustomerWalletLocale('cust_legacy', 'ja-JP');
      expect(updated?.locale).toBe('ja-JP');
      await ensureD1Schema(d1);
      expect((await d1Store.getCustomerWallet('cust_legacy'))?.locale).toBe('ja-JP');
    } finally {
      close();
    }
  });

  test('0006_felix_parity_and_mcp.sql applies cleanly and idempotently on top of 0001-0005 migrations', async () => {
    const migrations = [
      '0001_initial.sql',
      '0002_pasillo_durable_state.sql',
      '0003_didit_compliance.sql',
      '0004_inbound_deposits.sql',
      '0005_stellar_native_features.sql',
      '0006_felix_parity_and_mcp.sql',
    ];
    const sqlite = new Database(':memory:');
    try {
      const migrationSqls = await Promise.all(
        migrations.map((file) => Bun.file(new URL(`../migrations/${file}`, import.meta.url)).text())
      );
      for (const sqlText of migrationSqls) {
        sqlite.exec(sqlText);
      }
      sqlite.exec(migrationSqls[migrationSqls.length - 1]!);

      const expectedTables: Record<string, string[]> = {
        beneficiaries: [
          'id',
          'workspace_id',
          'customer_id',
          'full_name',
          'country_code',
          'city',
          'delivery_rail',
          'bank_code',
          'bank_name',
          'account_type',
          'account_number',
          'document_id',
          'wallet_provider',
          'phone_number',
          'pickup_partner',
          'metadata_json',
          'last_used_at',
          'created_at',
          'updated_at',
        ],
        remittance_settlements: [
          'settlement_id',
          'workspace_id',
          'customer_id',
          'quote_id',
          'beneficiary_id',
          'corridor',
          'delivery_rail',
          'send_currency',
          'receive_currency',
          'send_amount_cents',
          'fee_cents',
          'receive_amount_cents',
          'fx_rate',
          'source_chain',
          'wallet_tx_hash',
          'idempotency_key',
          'status',
          'reference_code',
          'provider_name',
          'provider_reference',
          'receipt_url',
          'error_code',
          'error_message',
          'metadata_json',
          'created_at',
          'updated_at',
        ],
        referrals: [
          'id',
          'workspace_id',
          'referrer_customer_id',
          'referral_code',
          'referred_customer_id',
          'status',
          'reward_cents',
          'currency',
          'qualifying_settlement_id',
          'created_at',
          'updated_at',
        ],
        mcp_stashes: [
          'stash_id',
          'workspace_id',
          'actor_id',
          'session_id',
          'tool_name',
          'content_type',
          'total_bytes',
          'payload_text',
          'expires_at',
          'created_at',
        ],
        mcp_loop_state: [
          'session_key',
          'last_fingerprint',
          'consecutive_count',
          'last_ok',
          'updated_at',
        ],
        session_delegations: [
          'id',
          'workspace_id',
          'customer_id',
          'delegate_label',
          'delegate_public_key',
          'scope_kind',
          'max_per_tx_cents',
          'max_daily_cents',
          'spent_today_cents',
          'spent_day_iso',
          'allowed_corridors_json',
          'context_rule_id',
          'status',
          'expires_at',
          'created_at',
          'updated_at',
        ],
        whatsapp_turn_history: [
          'id',
          'workspace_id',
          'channel_thread_id',
          'role',
          'content',
          'metadata_json',
          'created_at',
        ],
      };

      for (const [tableName, expectedCols] of Object.entries(expectedTables)) {
        const cols = (
          sqlite.query(`PRAGMA table_info(${tableName})`).all() as Array<{ name: string }>
        ).map((c) => c.name);
        expect(cols).toEqual(expectedCols);
      }

      const expectedNamedIndexes: Record<string, string[]> = {
        beneficiaries: [
          'idx_beneficiaries_customer_last_used',
          'idx_beneficiaries_workspace_customer',
        ],
        remittance_settlements: [
          'idx_remittance_settlements_customer_created',
          'idx_remittance_settlements_status',
        ],
        referrals: ['idx_referrals_referrer', 'idx_referrals_referred_unique'],
        mcp_stashes: ['idx_mcp_stashes_workspace_created'],
        session_delegations: ['idx_session_delegations_customer_status'],
        whatsapp_turn_history: ['idx_whatsapp_turn_history_ws_thread_created'],
      };

      for (const [tableName, requiredIndexes] of Object.entries(expectedNamedIndexes)) {
        const idxNames = (
          sqlite.query(`PRAGMA index_list(${tableName})`).all() as Array<{ name: string }>
        ).map((idx) => idx.name);
        for (const required of requiredIndexes) {
          expect(idxNames).toContain(required);
        }
      }

      const serviceOrdersTable = sqlite
        .query(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'service_orders'`)
        .get();
      expect(serviceOrdersTable).toBeNull();

      const referralIdx = (
        sqlite.query(`PRAGMA index_list(referrals)`).all() as Array<{
          name: string;
          unique: number;
          partial: number;
        }>
      ).find((idx) => idx.name === 'idx_referrals_referred_unique');
      expect(referralIdx?.unique).toBe(1);
      expect(referralIdx?.partial).toBe(1);

      const now = '2026-12-26T00:00:00.000Z';
      sqlite
        .query(
          `INSERT INTO referrals (id, workspace_id, referrer_customer_id, referral_code, referred_customer_id, status, reward_cents, currency, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 0, 'USD', ?, ?)`
        )
        .run('ref_null_1', 'ws_1', 'cust_r1', 'FLX-NULL0001', null, 'issued', now, now);
      sqlite
        .query(
          `INSERT INTO referrals (id, workspace_id, referrer_customer_id, referral_code, referred_customer_id, status, reward_cents, currency, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 0, 'USD', ?, ?)`
        )
        .run('ref_null_2', 'ws_1', 'cust_r2', 'FLX-NULL0002', null, 'issued', now, now);
      sqlite
        .query(
          `INSERT INTO referrals (id, workspace_id, referrer_customer_id, referral_code, referred_customer_id, status, reward_cents, currency, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 0, 'USD', ?, ?)`
        )
        .run('ref_c1', 'ws_1', 'cust_r3', 'FLX-CLM00001', 'cust_unique', 'claimed', now, now);
      expect(() =>
        sqlite
          .query(
            `INSERT INTO referrals (id, workspace_id, referrer_customer_id, referral_code, referred_customer_id, status, reward_cents, currency, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 0, 'USD', ?, ?)`
          )
          .run('ref_c2', 'ws_1', 'cust_r4', 'FLX-CLM00002', 'cust_unique', 'claimed', now, now)
      ).toThrow();
    } finally {
      sqlite.close();
    }
  });

  test('0007_merchant_pos.sql applies cleanly and idempotently on top of 0001-0006 migrations', async () => {
    const migrations = [
      '0001_initial.sql',
      '0002_pasillo_durable_state.sql',
      '0003_didit_compliance.sql',
      '0004_inbound_deposits.sql',
      '0005_stellar_native_features.sql',
      '0006_felix_parity_and_mcp.sql',
      '0007_merchant_pos.sql',
    ];
    const sqlite = new Database(':memory:');
    try {
      const migrationSqls = await Promise.all(
        migrations.map((file) => Bun.file(new URL(`../migrations/${file}`, import.meta.url)).text())
      );
      for (const sqlText of migrationSqls) {
        sqlite.exec(sqlText);
      }
      sqlite.exec(migrationSqls[migrationSqls.length - 1]!);

      const expectedTables: Record<string, string[]> = {
        merchant_charges: [
          'id',
          'workspace_id',
          'merchant_customer_id',
          'mode',
          'branch_id',
          'register_id',
          'concept',
          'detail',
          'currency',
          'amount_cents',
          'fixed_amount',
          'payment_code',
          'payment_code_expires_at',
          'stellar_uri',
          'pay_url',
          'status',
          'paid_amount_cents',
          'payer_customer_id',
          'payer_address',
          'tx_hash',
          'settlement_day_iso',
          'parent_static_charge_id',
          'refund_approval_id',
          'refund_tx_hash',
          'metadata_json',
          'created_at',
          'updated_at',
          'paid_at',
          'cancelled_at',
          'refunded_at',
        ],
        merchant_webhooks: [
          'id',
          'workspace_id',
          'url',
          'signing_secret',
          'events_json',
          'notify_whatsapp_phone',
          'notify_email',
          'active',
          'created_at',
          'updated_at',
        ],
        merchant_report_schedules: [
          'id',
          'workspace_id',
          'branch_id',
          'cadence',
          'delivery_channel',
          'destination',
          'active',
          'last_sent_at',
          'created_at',
          'updated_at',
        ],
      };

      for (const [tableName, expectedCols] of Object.entries(expectedTables)) {
        const cols = (
          sqlite.query(`PRAGMA table_info(${tableName})`).all() as Array<{ name: string }>
        ).map((c) => c.name);
        expect(cols).toEqual(expectedCols);
      }

      const expectedIndexes: Record<string, string[]> = {
        merchant_charges: [
          'idx_merchant_charges_ws_created',
          'idx_merchant_charges_ws_branch_settlement',
          'idx_merchant_charges_code_status',
        ],
        merchant_webhooks: ['idx_merchant_webhooks_ws_active'],
        merchant_report_schedules: ['idx_merchant_report_schedules_ws_active'],
      };

      for (const [tableName, requiredIndexes] of Object.entries(expectedIndexes)) {
        const idxNames = (
          sqlite.query(`PRAGMA index_list(${tableName})`).all() as Array<{ name: string }>
        ).map((idx) => idx.name);
        for (const required of requiredIndexes) {
          expect(idxNames).toContain(required);
        }
      }
    } finally {
      sqlite.close();
    }
  });

  test('0009_wallet_cashflow_insights.sql applies cleanly and idempotently on top of 0001-0008 migrations with constraints and indexes', async () => {
    const migrations = [
      '0001_initial.sql',
      '0002_pasillo_durable_state.sql',
      '0003_didit_compliance.sql',
      '0004_inbound_deposits.sql',
      '0005_stellar_native_features.sql',
      '0006_felix_parity_and_mcp.sql',
      '0007_merchant_pos.sql',
      '0008_wallet_browser_sessions.sql',
      '0009_wallet_cashflow_insights.sql',
    ];
    const sqlite = new Database(':memory:');
    try {
      const migrationSqls = await Promise.all(
        migrations.map((file) => Bun.file(new URL(`../migrations/${file}`, import.meta.url)).text())
      );
      for (const sqlText of migrationSqls) {
        sqlite.exec(sqlText);
      }
      sqlite.exec(migrationSqls[migrationSqls.length - 1]!);

      const cols = (
        sqlite.query('PRAGMA table_info(wallet_cashflow_events)').all() as Array<{ name: string }>
      ).map((c) => c.name);
      expect(cols).toEqual([
        'id',
        'customer_id',
        'workspace_id',
        'network',
        'tx_hash',
        'log_index',
        'block_or_ledger',
        'direction',
        'kind',
        'category',
        'provenance',
        'asset',
        'currency',
        'amount_minor',
        'amount_display_cents',
        'amount_usd_cents',
        'fx_rate_micros',
        'fx_source',
        'counterparty_address',
        'counterparty_label',
        'reference_id',
        'occurred_at_ms',
        'reorged_at',
        'created_at',
        'updated_at',
      ]);

      const indexes = sqlite.query('PRAGMA index_list(wallet_cashflow_events)').all() as Array<{
        name: string;
        unique: number;
        partial: number;
      }>;
      const uniqueIdx = indexes.find((idx) => idx.name === 'idx_wallet_cashflow_unique_event');
      const activeWindowIdx = indexes.find(
        (idx) => idx.name === 'idx_wallet_cashflow_active_window'
      );
      const chainTxIdx = indexes.find((idx) => idx.name === 'idx_wallet_cashflow_chain_tx');
      expect(uniqueIdx?.unique).toBe(1);
      expect(activeWindowIdx?.unique).toBe(0);
      expect(activeWindowIdx?.partial).toBe(1);
      expect(chainTxIdx?.unique).toBe(0);

      const now = '2026-12-26T00:00:00.000Z';
      sqlite
        .query(
          `INSERT INTO wallet_cashflow_events (
            id, customer_id, workspace_id, network, tx_hash, log_index, direction, kind,
            category, provenance, asset, currency, amount_minor, amount_display_cents,
            amount_usd_cents, fx_rate_micros, fx_source, occurred_at_ms, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          'cf_sql_ok',
          'cust_1',
          'ws_1',
          'stellar-testnet',
          '0xabc',
          -1,
          'outflow',
          'spending_outflow',
          'other',
          'approval_execution',
          'EURC',
          'EUR',
          '10000000',
          1000,
          null,
          null,
          'unquoted',
          1_766_800_000_000,
          now,
          now
        );

      expect(() =>
        sqlite
          .query(
            `INSERT INTO wallet_cashflow_events (
              id, customer_id, workspace_id, network, tx_hash, direction, kind,
              provenance, asset, amount_minor, amount_display_cents, occurred_at_ms, created_at, updated_at
            ) VALUES ('cf_bad_dir', 'cust_1', 'ws_1', 'stellar-testnet', '0x1', 'sideways', 'spending_outflow', 'webhook', 'USDC', '100', 10, 1000, ?, ?)`
          )
          .run(now, now)
      ).toThrow();

      expect(() =>
        sqlite
          .query(
            `INSERT INTO wallet_cashflow_events (
              id, customer_id, workspace_id, network, tx_hash, direction, kind,
              provenance, asset, amount_minor, amount_display_cents, amount_usd_cents, occurred_at_ms, created_at, updated_at
            ) VALUES ('cf_neg_usd', 'cust_1', 'ws_1', 'stellar-testnet', '0x2', 'outflow', 'spending_outflow', 'webhook', 'USDC', '100', 10, -1, 1000, ?, ?)`
          )
          .run(now, now)
      ).toThrow();

      expect(() =>
        sqlite
          .query(
            `INSERT INTO wallet_cashflow_events (
              id, customer_id, workspace_id, network, tx_hash, direction, kind,
              provenance, asset, amount_minor, amount_display_cents, fx_rate_micros, occurred_at_ms, created_at, updated_at
            ) VALUES ('cf_zero_fx', 'cust_1', 'ws_1', 'stellar-testnet', '0x3', 'outflow', 'spending_outflow', 'webhook', 'USDC', '100', 10, 0, 1000, ?, ?)`
          )
          .run(now, now)
      ).toThrow();

      expect(() =>
        sqlite
          .query(
            `INSERT INTO wallet_cashflow_events (
              id, customer_id, workspace_id, network, tx_hash, direction, kind,
              provenance, asset, amount_minor, amount_display_cents, fx_source, occurred_at_ms, created_at, updated_at
            ) VALUES ('cf_bad_fx_src', 'cust_1', 'ws_1', 'stellar-testnet', '0x4', 'outflow', 'spending_outflow', 'webhook', 'USDC', '100', 10, 'mock_rate', 1000, ?, ?)`
          )
          .run(now, now)
      ).toThrow();
    } finally {
      sqlite.close();
    }
  });

  test('toUtcIsoWeek and effective treasury spend helpers handle ISO-8601 Monday boundaries and year transitions', () => {
    expect(toUtcIsoWeek('2025-12-28T23:59:59.999Z')).toBe('2025-W52');
    expect(toUtcIsoWeek('2025-12-29T00:00:00.000Z')).toBe('2026-W01');
    expect(toUtcIsoWeek('2026-01-01T00:00:00.000Z')).toBe('2026-W01');
    expect(toUtcIsoWeek('2026-12-27T23:59:59.999Z')).toBe('2026-W52');
    expect(toUtcIsoWeek('2026-12-28T00:00:00.000Z')).toBe('2026-W53');
    expect(toUtcIsoWeek('2027-01-03T23:59:59.999Z')).toBe('2026-W53');
    expect(toUtcIsoWeek('2027-01-04T00:00:00.000Z')).toBe('2027-W01');

    const policySpend = {
      dailySpentUsdCents: 25_000,
      spentDayUtcIso: '2026-12-26',
      weeklySpentUsdCents: 90_000,
      spentWeekUtcIso: '2026-W52',
    };
    expect(effectiveTreasuryDailySpentUsdCents(policySpend, '2026-12-26T23:59:59.000Z')).toBe(
      25_000
    );
    expect(effectiveTreasuryDailySpentUsdCents(policySpend, '2026-12-27T00:00:00.000Z')).toBe(0);
    expect(effectiveTreasuryWeeklySpentUsdCents(policySpend, '2026-12-27T23:59:59.000Z')).toBe(
      90_000
    );
    expect(effectiveTreasuryWeeklySpentUsdCents(policySpend, '2026-12-28T00:00:00.000Z')).toBe(0);
  });

  test('0045 builds the same fee payer table as the runtime schema', async () => {
    const migrated = new Database(':memory:');
    const { d1, sqlite, close } = createSqliteBackedD1Shim();
    try {
      const file = new URL('../migrations/0045_fee_payer_turns.sql', import.meta.url);
      migrated.exec(await Bun.file(file).text());
      await ensureD1Schema(d1);
      const table = (db: Database) => {
        const query = "SELECT sql FROM sqlite_schema WHERE name='stellar_fee_payer_turns'";
        return (db.query(query).get() as { sql: string }).sql.replace(/\s+/g, ' ');
      };
      expect(table(sqlite)).toBe(table(migrated));
    } finally {
      migrated.close();
      close();
    }
  });

  test('0010_cross_chain_treasury.sql applies cleanly and idempotently on top of 0001-0009 migrations with constraints and indexes', async () => {
    const migrations = [
      '0001_initial.sql',
      '0002_pasillo_durable_state.sql',
      '0003_didit_compliance.sql',
      '0004_inbound_deposits.sql',
      '0005_stellar_native_features.sql',
      '0006_felix_parity_and_mcp.sql',
      '0007_merchant_pos.sql',
      '0008_wallet_browser_sessions.sql',
      '0009_wallet_cashflow_insights.sql',
      '0010_cross_chain_treasury.sql',
    ];
    const sqlite = new Database(':memory:');
    try {
      const migrationSqls = await Promise.all(
        migrations.map((file) => Bun.file(new URL(`../migrations/${file}`, import.meta.url)).text())
      );
      for (const sqlText of migrationSqls) {
        sqlite.exec(sqlText);
      }
      sqlite.exec(migrationSqls[migrationSqls.length - 1]!);

      const policyCols = (
        sqlite.query('PRAGMA table_info(treasury_policies)').all() as Array<{ name: string }>
      ).map((c) => c.name);
      expect(policyCols).toEqual([
        'workspace_id',
        'customer_id',
        'policy_version',
        'enabled',
        'kill_switch_engaged',
        'environment',
        'allowed_rails_json',
        'allowed_chains_json',
        'allowed_assets_json',
        'allowed_destinations_json',
        'require_own_treasury_destination',
        'max_single_transfer_usd_cents',
        'max_daily_volume_usd_cents',
        'daily_spent_usd_cents',
        'spent_day_utc_iso',
        'max_weekly_volume_usd_cents',
        'weekly_spent_usd_cents',
        'spent_week_utc_iso',
        'require_passkey_above_usd_cents',
        'max_slippage_bps',
        'max_bridge_fee_usd_cents',
        'max_native_gas_stroops',
        'min_layerzero_dvn_count',
        'required_layerzero_dvns_json',
        'allowed_axelar_its_token_ids_json',
        'cooldown_seconds',
        'last_executed_at',
        'updated_by_user_id',
        'updated_by_approval_id',
        'created_at',
        'updated_at',
      ]);

      const transferCols = (
        sqlite.query('PRAGMA table_info(treasury_transfers)').all() as Array<{ name: string }>
      ).map((c) => c.name);
      expect(transferCols).toEqual([
        'transfer_id',
        'workspace_id',
        'customer_id',
        'idempotency_key',
        'rail',
        'status',
        'source_chain',
        'destination_chain',
        'asset',
        'source_address',
        'destination_address',
        'is_own_treasury_rebalance',
        'amount_source_minor',
        'expected_destination_minor',
        'actual_destination_minor',
        'amount_usd_cents',
        'bridge_fee_usd_cents',
        'native_gas_fee_minor',
        'approval_id',
        'approval_intent_id',
        'budget_consumed',
        'budget_day_utc_iso',
        'budget_week_utc_iso',
        'source_tx_hash',
        'external_message_id',
        'destination_tx_hash',
        'quote_json',
        'prepared_payload_json',
        'tracking_json',
        'history_json',
        'error_code',
        'error_message',
        'quote_expires_at',
        'created_at',
        'updated_at',
        'completed_at',
      ]);

      const policyIndexes = sqlite.query('PRAGMA index_list(treasury_policies)').all() as Array<{
        name: string;
        unique: number;
      }>;
      expect(policyIndexes.map((idx) => idx.name)).toContain('idx_treasury_policies_customer');

      const transferIndexes = sqlite.query('PRAGMA index_list(treasury_transfers)').all() as Array<{
        name: string;
        unique: number;
        partial: number;
      }>;
      const wsIdemIdx = transferIndexes.find(
        (idx) => idx.name === 'idx_treasury_transfers_ws_idempotency'
      );
      const wsCreatedIdx = transferIndexes.find(
        (idx) => idx.name === 'idx_treasury_transfers_ws_created'
      );
      const approvalIdx = transferIndexes.find(
        (idx) => idx.name === 'idx_treasury_transfers_approval'
      );
      const statusUpdatedIdx = transferIndexes.find(
        (idx) => idx.name === 'idx_treasury_transfers_status_updated'
      );
      expect(wsIdemIdx?.unique).toBe(1);
      expect(wsCreatedIdx?.unique).toBe(0);
      expect(approvalIdx?.unique).toBe(0);
      expect(approvalIdx?.partial).toBe(1);
      expect(statusUpdatedIdx?.unique).toBe(0);

      const now = '2026-12-26T00:00:00.000Z';
      sqlite
        .query(
          `INSERT INTO treasury_policies (
            workspace_id, customer_id, max_single_transfer_usd_cents,
            max_daily_volume_usd_cents, max_weekly_volume_usd_cents,
            updated_by_user_id, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run('ws_sql_1', 'cust_1', 50_000, 100_000, 300_000, 'usr_1', now, now);

      expect(() =>
        sqlite
          .query(
            `INSERT INTO treasury_policies (
              workspace_id, customer_id, environment, max_single_transfer_usd_cents,
              max_daily_volume_usd_cents, max_weekly_volume_usd_cents,
              updated_by_user_id, created_at, updated_at
            ) VALUES ('ws_bad_env', 'cust_1', 'devnet', 100, 200, 300, 'usr_1', ?, ?)`
          )
          .run(now, now)
      ).toThrow();

      expect(() =>
        sqlite
          .query(
            `INSERT INTO treasury_policies (
              workspace_id, customer_id, max_slippage_bps, max_single_transfer_usd_cents,
              max_daily_volume_usd_cents, max_weekly_volume_usd_cents,
              updated_by_user_id, created_at, updated_at
            ) VALUES ('ws_bad_slip', 'cust_1', 1001, 100, 200, 300, 'usr_1', ?, ?)`
          )
          .run(now, now)
      ).toThrow();

      expect(() =>
        sqlite
          .query(
            `INSERT INTO treasury_policies (
              workspace_id, customer_id, min_layerzero_dvn_count, max_single_transfer_usd_cents,
              max_daily_volume_usd_cents, max_weekly_volume_usd_cents,
              updated_by_user_id, created_at, updated_at
            ) VALUES ('ws_bad_dvn', 'cust_1', 0, 100, 200, 300, 'usr_1', ?, ?)`
          )
          .run(now, now)
      ).toThrow();

      const insertTransfer = sqlite.query(
        `INSERT INTO treasury_transfers (
          transfer_id, workspace_id, customer_id, idempotency_key, rail, status,
          source_chain, destination_chain, asset, source_address, destination_address,
          amount_source_minor, expected_destination_minor, amount_usd_cents,
          quote_json, prepared_payload_json, quote_expires_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );
      insertTransfer.run(
        'trf_sql_1',
        'ws_sql_1',
        'cust_1',
        'idem_1',
        'cctp',
        'quoted',
        'stellar-testnet',
        'base-sepolia',
        'USDC',
        'G1',
        '0x1',
        '10000000',
        '9990000',
        1_000,
        '{}',
        '{}',
        now,
        now,
        now
      );
      insertTransfer.run(
        'trf_sql_2',
        'ws_sql_1',
        'cust_1',
        'idem_2',
        'axelar',
        'failed_stranded',
        'stellar-testnet',
        'avalanche-fuji',
        'USDC',
        'G1',
        '0x2',
        '10000000',
        '9990000',
        1_000,
        '{}',
        '{}',
        now,
        now,
        now
      );

      expect(() =>
        insertTransfer.run(
          'trf_sql_dup',
          'ws_sql_1',
          'cust_1',
          'idem_1',
          'cctp',
          'quoted',
          'stellar-testnet',
          'base-sepolia',
          'USDC',
          'G1',
          '0x1',
          '10000000',
          '9990000',
          1_000,
          '{}',
          '{}',
          now,
          now,
          now
        )
      ).toThrow();

      expect(() =>
        insertTransfer.run(
          'trf_sql_bad_rail',
          'ws_sql_1',
          'cust_1',
          'idem_bad_rail',
          'wormhole',
          'quoted',
          'stellar-testnet',
          'base-sepolia',
          'USDC',
          'G1',
          '0x1',
          '10000000',
          '9990000',
          1_000,
          '{}',
          '{}',
          now,
          now,
          now
        )
      ).toThrow();

      expect(() =>
        insertTransfer.run(
          'trf_sql_zero_usd',
          'ws_sql_1',
          'cust_1',
          'idem_zero_usd',
          'layerzero',
          'quoted',
          'stellar-testnet',
          'base-sepolia',
          'USDC',
          'G1',
          '0x1',
          '10000000',
          '9990000',
          0,
          '{}',
          '{}',
          now,
          now,
          now
        )
      ).toThrow();
    } finally {
      sqlite.close();
    }
  });

  test('0037 and 0038 build the same meeting table as the runtime schema and reject impossible states', async () => {
    const migrated = new Database(':memory:');
    const { d1, sqlite, close } = createSqliteBackedD1Shim();
    try {
      for (const name of ['0037_nearby_meetings', '0038_nearby_let_go'])
        migrated.exec(await Bun.file(new URL(`../migrations/${name}.sql`, import.meta.url)).text());
      await ensureD1Schema(d1);
      const shape = (db: Database) =>
        (
          db
            .query(
              "SELECT name, sql FROM sqlite_schema WHERE tbl_name='nearby_meetings' AND sql IS NOT NULL ORDER BY name"
            )
            .all() as Array<{ name: string; sql: string }>
        ).map(({ name, sql }) => [name, sql.replace(/\s+/g, ' ')]);
      expect(shape(migrated)).toHaveLength(3);
      expect(shape(sqlite)).toEqual(shape(migrated));
      const insert = (state: string, sender: string | null, reason: string | null = null) =>
        migrated
          .query(
            `INSERT INTO nearby_meetings
              (id,beacon,receiver_customer_id,sender_customer_id,number,choices_json,state,closed_reason,expires_at)
            VALUES (?,?,'receiver',?,421,'[421,500,600]',?,?,1)`
          )
          .run(crypto.randomUUID(), crypto.randomUUID(), sender, state, reason);
      expect(() => insert('open', null)).not.toThrow();
      expect(() => insert('closed', null, 'left')).not.toThrow();
      expect(() => insert('ready', null)).toThrow();
      expect(() => insert('ready', 'receiver')).toThrow();
      expect(() => insert('paying', 'sender')).toThrow();
      expect(() => insert('closed', 'sender')).toThrow();
    } finally {
      migrated.close();
      close();
    }
  });

  test('0044 builds the same split tables as the runtime schema and rejects impossible states', async () => {
    const migrated = new Database(':memory:');
    const { d1, sqlite, close } = createSqliteBackedD1Shim();
    try {
      migrated.exec(
        await Bun.file(new URL('../migrations/0044_splits.sql', import.meta.url)).text()
      );
      await ensureD1Schema(d1);
      const shape = (db: Database) =>
        (
          db
            .query(
              `SELECT name, sql FROM sqlite_schema WHERE sql IS NOT NULL
               AND tbl_name IN ('splits','split_seats') ORDER BY name`
            )
            .all() as Array<{ name: string; sql: string }>
        ).map(({ name, sql }) => [name, sql.replace(/\s+/g, ' ')]);
      expect(shape(migrated)).toHaveLength(5);
      expect(shape(sqlite)).toEqual(shape(migrated));

      const split = (state: string, mode: string | null) =>
        migrated
          .query(
            `INSERT INTO splits
              (id,host_customer_id,bill_json,beacon,invite_code,number,choices_json,state,mode,table_ends_at,created_at)
            VALUES (?,'host','{}',?,?,421,'[421,500,600]',?,?,1,1)`
          )
          .run(crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID(), state, mode);
      expect(() => split('gathering', null)).not.toThrow();
      expect(() => split('closed', null)).not.toThrow();
      expect(() => split('requested', 'items')).not.toThrow();
      expect(() => split('requested', null)).toThrow();
      expect(() => split('gathering', 'equal')).toThrow();

      const seat = (over: Record<string, string | number | null>) => {
        const row = {
          id: crypto.randomUUID(),
          split_id: 'table',
          position: null,
          phone: crypto.randomUUID(),
          name: 'Leo',
          via: 'link',
          state: 'seated',
          joined_at: 1,
          ...over,
        };
        return migrated
          .query(
            `INSERT INTO split_seats (${Object.keys(row)}) VALUES (${Object.keys(row).map(() => '?')})`
          )
          .run(...Object.values(row));
      };
      expect(() => seat({ position: 0, via: 'host', share_cents: 10 })).not.toThrow();
      expect(() => seat({ position: 1, share_cents: 10, request_id: 'r1' })).not.toThrow();
      expect(() => seat({ state: 'matching' })).not.toThrow();
      expect(() => seat({ position: null })).toThrow();
      expect(() => seat({ position: 1 })).toThrow();
      expect(() => seat({ position: 2, share_cents: 10, request_id: 'r1' })).toThrow();
      expect(() => seat({ position: 3, request_id: 'r2' })).toThrow();
      expect(() => seat({ position: 4, share_cents: 0, request_id: 'r3' })).toThrow();
      expect(() => seat({ position: 5, share_cents: 1, request_id: 'r4', via: 'host' })).toThrow();
      expect(() => seat({ position: 6, share_cents: 1, paid_in_cash: 1 })).toThrow();
      expect(() => seat({ state: 'left', share_cents: 1 })).toThrow();
      expect(() => seat({ state: 'removed', via: 'host' })).toThrow();
    } finally {
      migrated.close();
      close();
    }
  });

  test('createSqliteBackedD1Shim enforces atomic batch rollback, multiline exec guard, and file dbPath persistence', async () => {
    const tmpDbPath = join(tmpdir(), `stellar-d1-shim-${crypto.randomUUID()}.sqlite`);
    try {
      const first = createSqliteBackedD1Shim(tmpDbPath);
      try {
        await expect(first.d1.exec('SELECT 1;\nSELECT 2;')).rejects.toThrow(/D1_EXEC_ERROR/);
        await first.d1.exec('CREATE TABLE batch_items (id TEXT PRIMARY KEY, label TEXT NOT NULL)');

        const committed = await first.d1.batch([
          first.d1.prepare('INSERT INTO batch_items (id, label) VALUES (?, ?)').bind('a', 'first'),
          first.d1
            .prepare('INSERT INTO batch_items (id, label) VALUES (?, ?) RETURNING id, label')
            .bind('b', 'second'),
        ]);
        expect(committed).toHaveLength(2);
        expect(committed[1]).toMatchObject({ results: [{ id: 'b', label: 'second' }] });

        await expect(
          first.d1.batch([
            first.d1
              .prepare('INSERT INTO batch_items (id, label) VALUES (?, ?)')
              .bind('c', 'should-rollback'),
            first.d1
              .prepare('INSERT INTO batch_items (id, label) VALUES (?, ?)')
              .bind('a', 'duplicate-key'),
          ])
        ).rejects.toThrow();

        const afterRollback = first.sqlite
          .query('SELECT id FROM batch_items ORDER BY id ASC')
          .all() as Array<{ id: string }>;
        expect(afterRollback.map((row) => row.id)).toEqual(['a', 'b']);

        await expect(first.d1.batch([{}])).rejects.toThrow(/Expected prepared D1 statement/);
      } finally {
        first.close();
      }

      const reopened = createSqliteBackedD1Shim(tmpDbPath);
      try {
        const persisted = reopened.sqlite
          .query('SELECT id, label FROM batch_items ORDER BY id ASC')
          .all() as Array<{ id: string; label: string }>;
        expect(persisted).toEqual([
          { id: 'a', label: 'first' },
          { id: 'b', label: 'second' },
        ]);
      } finally {
        reopened.close();
      }
    } finally {
      rmSync(tmpDbPath, { force: true });
      rmSync(`${tmpDbPath}-wal`, { force: true });
      rmSync(`${tmpDbPath}-shm`, { force: true });
    }
  });
});

function referralPayment(customerId: string, settlementId: string) {
  return {
    customerId,
    settlementId,
    workspaceId: 'ws_1',
    quoteId: 'q_' + settlementId,
    corridor: 'USD-USD',
    deliveryRail: 'mobile_wallet' as const,
    sendCurrency: 'USD',
    receiveCurrency: 'USD',
    sendAmountCents: 1850,
    receiveAmountCents: 1850,
    feeCents: 0,
    fxRate: '1',
    sourceChain: 'XLM',
    walletTxHash: 'a'.repeat(64),
    idempotencyKey: 'payment_' + settlementId,
    status: 'paid',
    referenceCode: 'PAY-' + settlementId,
  };
}

test('counting open payments reads only small indexes, because anyone can open the health page', async () => {
  const { d1, sqlite, close } = createSqliteBackedD1Shim();
  try {
    await ensureD1Schema(d1);
    const queries: string[] = [];
    const store = createD1HarnessStore({
      ...d1,
      prepare(query: string) {
        queries.push(query);
        return d1.prepare(query);
      },
    });
    await store.countOpenPayments('2026-12-24T21:00:00.000Z');
    const plan = sqlite.query('EXPLAIN QUERY PLAN ' + queries.at(-1)).all('', '', '') as {
      detail: string;
    }[];
    const reads = plan
      .map((step) => step.detail)
      .filter((detail) => /SEARCH|SCAN [a-z]/.test(detail));
    expect(reads).toEqual([
      expect.stringContaining('USING INDEX idx_approval_open'),
      expect.stringContaining('USING INDEX idx_claim_open'),
      expect.stringContaining('USING COVERING INDEX idx_claim_due'),
    ]);
  } finally {
    close();
  }
});
