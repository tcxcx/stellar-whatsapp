import { Database, type SQLQueryBindings } from 'bun:sqlite';
import { describe, expect, test } from 'bun:test';
import {
  createD1HarnessStore,
  createMemoryHarnessStore,
  type CustomerComplianceRecord,
  type CustomerWalletRecord,
  type D1DatabaseLike,
  ensureD1Schema,
  type FxConversionStoreRecord,
  type HarnessStore,
  hashSecretToken,
  type InboundDepositRecord,
  type WalletApprovalSessionKind,
  type WalletApprovalSessionRecord,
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

function createSqliteBackedD1Shim(): { d1: D1DatabaseLike; close(): void } {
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
});
