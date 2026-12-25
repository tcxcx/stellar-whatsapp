import { Database, type SQLQueryBindings } from 'bun:sqlite';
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
  type D1DatabaseLike,
  ensureD1Schema,
  type FxConversionStoreRecord,
  type FxRateAlertRecord,
  type HarnessStore,
  hashSecretToken,
  type InboundDepositRecord,
  type McpLoopStateRecord,
  type McpStashRecord,
  type ReferralRecord,
  type RemittanceSettlementRecord,
  type ServiceOrderRecord,
  type SessionDelegationRecord,
  type WalletApprovalSessionKind,
  type WalletApprovalSessionRecord,
  type WalletGuardianRecord,
  type WhatsAppTurnRecord,
  type YieldPositionRecord,
} from './index';
import { createSqliteHarnessStore } from './sqlite-store';

function toSqliteBindings(values: unknown[]): SQLQueryBindings[] {
  return values.map((value) => {
    if (
      value === null ||
      typeof value === 'string' ||
      typeof value === 'number' ||
      typeof value === 'bigint' ||
      typeof value === 'boolean' ||
      value instanceof Uint8Array
    ) {
      return value;
    }
    return String(value);
  });
}

function isRunnableStatement(value: unknown): value is { all(): Promise<unknown> } {
  return (
    typeof value === 'object' && value !== null && 'all' in value && typeof value.all === 'function'
  );
}

function createSqliteBackedD1Shim(): { d1: D1DatabaseLike; sqlite: Database; close(): void } {
  const sqlite = new Database(':memory:');

  const makeStatement = (query: string, params: unknown[] = []) => ({
    bind(...values: unknown[]) {
      return makeStatement(query, values);
    },
    async all() {
      const results = sqlite.query(query).all(...toSqliteBindings(params));
      return { results, success: true, meta: {} };
    },
    async first() {
      const row = sqlite.query(query).get(...toSqliteBindings(params));
      return row ?? null;
    },
    async run() {
      const info = sqlite.query(query).run(...toSqliteBindings(params));
      return { results: [], success: true, meta: info };
    },
    async raw() {
      return sqlite.query(query).values(...toSqliteBindings(params));
    },
  });

  const d1: D1DatabaseLike = {
    prepare(query: string) {
      return makeStatement(query);
    },
    async batch(statements: unknown[]) {
      return Promise.all(
        statements.map((stmt) => {
          if (!isRunnableStatement(stmt)) {
            throw new Error('Expected prepared D1 statement');
          }
          return stmt.all();
        })
      );
    },
    async exec(query: string) {
      if (query.includes('\n')) {
        throw new Error('D1_EXEC_ERROR: multiline SQL is rejected by Cloudflare D1 exec()');
      }
      sqlite.exec(query);
      return { count: 1, duration: 0 };
    },
  };

  return {
    d1,
    sqlite,
    close() {
      sqlite.close();
    },
  };
}

type TestStoreHandle = HarnessStore & { close?: () => void };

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
        await store.createChannelOtp({
          channel: 'whatsapp',
          externalUserId: 'wa_user_1',
          email: user.email,
          codeHash,
          expiresAt: new Date(now.getTime() + 60_000).toISOString(),
        });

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

        await store.updateCustomerWalletPasskeyCounter('cust_ana', 7);
        await store.updateCustomerWalletPasskeyCounter('cust_missing', 9);
        const afterCounter = await store.getCustomerWallet('cust_ana');
        expect(afterCounter?.passkeyCounter).toBe(7);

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
          bankDisplayName: 'Banco Pichincha',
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
        const consumedWithoutExec = await store.consumeWalletApprovalSession({
          intentId: 'wint_no_exec',
          tokenHash,
          nowIso: '2026-12-24T21:05:00.000Z',
        });
        expect(consumedWithoutExec?.consumedAt).toBe('2026-12-24T21:05:00.000Z');
        expect(consumedWithoutExec?.executionResult).toEqual({ preExisting: true });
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
        expect(claimed?.txHash).toBe('stellar_fund_tx');
        expect(claimed?.claimTxHash).toBe('stellar_claim_tx');
        expect(claimed?.claimedByCustomerId).toBe('cust_bravo');
        expect(claimed?.createdAt).toBe('2026-12-25T10:00:00.000Z');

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
          'topup',
          'bill_pay',
          'session_delegation',
          'payment_request',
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
          metadata: { channel: 'whatsapp', settledVia: 'spei' },
          updatedAt: '2026-12-25T12:00:00.000Z',
        });
        expect(updated?.status).toBe('settled');
        expect(updated?.walletTxHash).toBe('stellar_tx_abc');
        expect(updated?.providerName).toBe('bitso_spei');
        expect(updated?.providerReference).toBe('SPEI-998877');
        expect(updated?.receiptUrl).toBe('https://receipts.pasillo.example/FX-2026-0001');
        expect(updated?.metadata).toEqual({ channel: 'whatsapp', settledVia: 'spei' });

        expect(
          (await store.listRemittanceSettlements('cust_ana')).map((s) => s.settlementId)
        ).toEqual([s2.settlementId, s1.settlementId]);
        expect(await store.listRemittanceSettlements('cust_ana', 1)).toHaveLength(1);
        expect(await store.listRemittanceSettlements('cust_ana', 0)).toEqual([]);
      } finally {
        store.close?.();
      }
    });

    test(`${label}: saves service orders idempotently, filters by kind, and updates lifecycle status`, async () => {
      const store = await create();
      try {
        expect(await store.getServiceOrder('ord_missing')).toBeNull();
        expect(await store.getServiceOrderByIdempotencyKey('idem_ord_missing')).toBeNull();
        expect(await store.updateServiceOrder('ord_missing', { status: 'completed' })).toBeNull();

        const topup: ServiceOrderRecord = await store.saveServiceOrder({
          id: 'ord_topup_1',
          workspaceId: 'ws_demo_stellar',
          customerId: 'cust_ana',
          kind: 'topup',
          countryCode: ' mx ',
          providerName: 'reloadly',
          operatorOrBillerId: 'telcel_mx',
          operatorOrBillerName: 'Telcel Mexico',
          targetReference: '+525512345678',
          amountCents: 1000,
          currency: ' usd ',
          feeCents: 50,
          idempotencyKey: 'idem_ord_1',
          receiptCode: 'RCP-TOPUP-01',
          createdAt: '2026-12-25T10:00:00.000Z',
          updatedAt: '2026-12-25T10:00:00.000Z',
        });
        expect(topup.countryCode).toBe('MX');
        expect(topup.currency).toBe('USD');
        expect(topup.status).toBe('staged');

        const idempotentReplay = await store.saveServiceOrder({
          id: 'ord_topup_retry',
          workspaceId: 'ws_demo_stellar',
          customerId: 'cust_ana',
          kind: 'topup',
          countryCode: 'MX',
          providerName: 'reloadly',
          operatorOrBillerId: 'telcel_mx',
          operatorOrBillerName: 'Telcel Mexico',
          targetReference: '+525512345678',
          amountCents: 9999,
          idempotencyKey: 'idem_ord_1',
          receiptCode: 'RCP-TOPUP-RETRY',
        });
        expect(idempotentReplay).toEqual(topup);

        await expect(
          store.saveServiceOrder({
            id: 'ord_receipt_conflict',
            workspaceId: 'ws_demo_stellar',
            customerId: 'cust_ana',
            kind: 'topup',
            countryCode: 'MX',
            providerName: 'reloadly',
            operatorOrBillerId: 'telcel_mx',
            operatorOrBillerName: 'Telcel Mexico',
            targetReference: '+525512345678',
            amountCents: 500,
            idempotencyKey: 'idem_ord_different',
            receiptCode: 'RCP-TOPUP-01',
          })
        ).rejects.toThrow();

        const bill = await store.saveServiceOrder({
          id: 'ord_bill_1',
          workspaceId: 'ws_demo_stellar',
          customerId: 'cust_ana',
          kind: 'bill_pay',
          countryCode: 'MX',
          providerName: 'arcus',
          operatorOrBillerId: 'cfe_mx',
          operatorOrBillerName: 'CFE Luz',
          targetReference: '123456789012',
          amountCents: 4500,
          idempotencyKey: 'idem_ord_2',
          createdAt: '2026-12-25T11:00:00.000Z',
          updatedAt: '2026-12-25T11:00:00.000Z',
        });

        expect(await store.getServiceOrder('ord_topup_1')).toEqual(topup);
        expect(await store.getServiceOrderByIdempotencyKey('idem_ord_1')).toEqual(topup);
        expect((await store.listServiceOrders('cust_ana')).map((o) => o.id)).toEqual([
          bill.id,
          topup.id,
        ]);
        expect((await store.listServiceOrders('cust_ana', 'topup')).map((o) => o.id)).toEqual([
          topup.id,
        ]);
        expect((await store.listServiceOrders('cust_ana', 'bill_pay')).map((o) => o.id)).toEqual([
          bill.id,
        ]);
        expect(await store.listServiceOrders('cust_ana', undefined, 1)).toHaveLength(1);
        expect(await store.listServiceOrders('cust_ana', undefined, 0)).toEqual([]);

        const updated = await store.updateServiceOrder('ord_topup_1', {
          approvalId: 'apr_topup_1',
          walletTxHash: 'tx_topup_1',
          externalOrderId: 'rld_999',
          status: 'completed',
          metadata: { pin: '4455' },
          updatedAt: '2026-12-25T12:00:00.000Z',
        });
        expect(updated?.approvalId).toBe('apr_topup_1');
        expect(updated?.walletTxHash).toBe('tx_topup_1');
        expect(updated?.externalOrderId).toBe('rld_999');
        expect(updated?.status).toBe('completed');
        expect(updated?.metadata).toEqual({ pin: '4455' });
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
        expect(await store.getMcpStash('stash_1', 'ws_1')).toEqual(stash);
        expect(await store.getMcpStash('stash_1', 'ws_other')).toBeNull();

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

        const loop1: McpLoopStateRecord = await store.upsertMcpLoopState({
          sessionKey: 'ws_1:sess_1',
          lastFingerprint: 'fp_aaa',
          consecutiveCount: 1,
          updatedAt: '2026-12-25T10:00:00.000Z',
        });
        expect(loop1.lastOk).toBe(true);
        expect(await store.getMcpLoopState('ws_1:sess_1')).toEqual(loop1);

        const loop2 = await store.upsertMcpLoopState({
          sessionKey: 'ws_1:sess_1',
          lastFingerprint: 'fp_aaa',
          consecutiveCount: 3,
          lastOk: false,
          updatedAt: '2026-12-25T10:01:00.000Z',
        });
        expect(loop2.consecutiveCount).toBe(3);
        expect(loop2.lastOk).toBe(false);

        const loop3 = await store.upsertMcpLoopState({
          sessionKey: 'ws_1:sess_1',
          lastFingerprint: 'fp_bbb',
          consecutiveCount: 1,
          updatedAt: '2026-12-25T10:02:00.000Z',
        });
        expect(loop3.lastFingerprint).toBe('fp_bbb');
        expect(loop3.lastOk).toBe(false);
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
          delegateLabel: 'WhatsApp Assistant Auto-Topup',
          delegatePublicKey: 'GDELEGATEKEY111111111111111111111111111111111111111111111',
          scopeKind: 'topup',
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
        service_orders: [
          'id',
          'workspace_id',
          'customer_id',
          'kind',
          'country_code',
          'provider_name',
          'operator_or_biller_id',
          'operator_or_biller_name',
          'target_reference',
          'amount_cents',
          'currency',
          'fee_cents',
          'idempotency_key',
          'approval_id',
          'wallet_tx_hash',
          'external_order_id',
          'status',
          'receipt_code',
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
        service_orders: ['idx_service_orders_customer_kind_created'],
        referrals: ['idx_referrals_referrer', 'idx_referrals_referred'],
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
    } finally {
      sqlite.close();
    }
  });
});
