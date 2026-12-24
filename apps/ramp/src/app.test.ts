import { describe, expect, test } from 'bun:test';
import { createMemoryHarnessStore } from '@stellar-whatsapp/db';
import { signDiditWebhookRaw, signDiditWebhookV2 } from '@stellar-whatsapp/didit';
import { createRampApp } from './app';

describe('stellar-whatsapp-ramp Worker', () => {
  test('enforces Didit KYC approval before settling Ecuador USD bank payout', async () => {
    const webhookSecret = 'didit-ramp-secret-32-chars-minimum!!';
    const nowSec = 1_760_002_000;
    const app = createRampApp({
      mockCircleMint: true,
      mockBank: true,
      mockDidit: true,
      mockStableFx: true,
      diditWebhookSecret: webhookSecret,
      now: () => new Date(nowSec * 1000),
    });

    const quoteRes = await app.request('/v1/ramp/quote', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sendAmountCents: 20_000, sendCurrency: 'USD' }),
    });
    expect(quoteRes.status).toBe(200);
    const { quote } = (await quoteRes.json()) as {
      quote: { quoteId: string; feeCents: number; receiveAmountCents: number };
    };
    expect(quote.feeCents).toBe(80);
    expect(quote.receiveAmountCents).toBe(19_920);

    const bankRes = await app.request('/v1/customers/bank-accounts', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        customerId: 'cust_quito_1',
        bankId: 'produbanco',
        accountType: 'savings',
        accountNumber: '2201984712',
        holderName: 'María Vera',
        cedulaOrRuc: '1719843210',
        city: 'Quito',
      }),
    });
    expect(bankRes.status).toBe(201);
    const { bankAccount } = (await bankRes.json()) as { bankAccount: { id: string } };

    const blockedSettle = await app.request('/v1/settle/offramp', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        customerId: 'cust_quito_1',
        quoteId: quote.quoteId,
        bankAccountId: bankAccount.id,
        chain: 'XLM',
        walletTxHash: 'a'.repeat(64),
        idempotencyKey: 'idem_blocked_kyc',
      }),
    });
    expect(blockedSettle.status).toBe(403);

    const kycSessionRes = await app.request('/v1/kyc/didit/session', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ customerId: 'cust_quito_1' }),
    });
    expect(kycSessionRes.status).toBe(201);
    const { session } = (await kycSessionRes.json()) as {
      session: { sessionId: string; vendorData: string };
    };

    const webhookBody = {
      session_id: session.sessionId,
      status: 'Approved',
      vendor_data: session.vendorData,
    };
    const sig = await signDiditWebhookV2({ body: webhookBody, secret: webhookSecret });
    const webhookRes = await app.request('/v1/kyc/didit/webhook', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-signature-v2': sig,
        'x-timestamp': String(nowSec),
      },
      body: JSON.stringify(webhookBody),
    });
    expect(webhookRes.status).toBe(200);

    const settledRes = await app.request('/v1/settle/offramp', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        customerId: 'cust_quito_1',
        quoteId: quote.quoteId,
        bankAccountId: bankAccount.id,
        chain: 'XLM',
        walletTxHash: 'b'.repeat(64),
        idempotencyKey: 'idem_paid_ec_1',
      }),
    });
    expect(settledRes.status).toBe(201);
    const settledJson = (await settledRes.json()) as {
      ok: boolean;
      settlement: { state: { status: string; bankReference?: string } };
    };
    expect(settledJson.ok).toBe(true);
    expect(settledJson.settlement.state.status).toBe('paid');
    expect(settledJson.settlement.state.bankReference).toStartWith('PB-');
  });

  test('persists Didit KYC compliance durably across two createRampApp instances sharing HarnessStore', async () => {
    const store = createMemoryHarnessStore();
    const webhookSecret = 'didit-durable-secret-32-chars-min!!';
    const nowSec = 1_760_003_000;

    const appBeforeRestart = createRampApp({
      store,
      mockCircleMint: true,
      mockBank: true,
      mockDidit: true,
      mockStableFx: true,
      diditWebhookSecret: webhookSecret,
      now: () => new Date(nowSec * 1000),
    });

    const initialComplianceRes = await appBeforeRestart.request('/v1/compliance/cust_durable_ec');
    expect(initialComplianceRes.status).toBe(200);
    expect(await initialComplianceRes.json()).toEqual({
      ok: true,
      compliance: { customerId: 'cust_durable_ec', kycStatus: 'not_started' },
    });

    const sessionRes = await appBeforeRestart.request('/v1/kyc/didit/session', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ customerId: 'cust_durable_ec' }),
    });
    expect(sessionRes.status).toBe(201);
    const { session } = (await sessionRes.json()) as {
      session: { sessionId: string; vendorData: string };
    };

    const persistedStart = await store.getCustomerCompliance('cust_durable_ec');
    expect(persistedStart?.diditSessionId).toBe(session.sessionId);
    expect(persistedStart?.kycStatus).toBe('not_started');

    const kycRawBody = JSON.stringify({
      webhook_type: 'status.updated',
      session_id: session.sessionId,
      status: 'Approved',
      vendor_data: session.vendorData,
      decision: {
        id_verification: {
          full_name: 'Elena Morales',
          document_number: '1712345678',
          issuing_state: 'EC',
        },
      },
      timestamp: nowSec,
    });
    const rawSig = await signDiditWebhookRaw({ rawBody: kycRawBody, secret: webhookSecret });
    const kycHookRes = await appBeforeRestart.request('/v1/kyc/didit/webhook', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-signature': rawSig,
        'x-timestamp': String(nowSec),
      },
      body: kycRawBody,
    });
    expect(kycHookRes.status).toBe(200);
    const kycHookJson = (await kycHookRes.json()) as {
      ok: boolean;
      kind: string;
      summary: { status: string; fullName?: string; countryCode?: string };
    };
    expect(kycHookJson.ok).toBe(true);
    expect(kycHookJson.kind).toBe('kyc_session');
    expect(kycHookJson.summary.status).toBe('approved');
    expect(kycHookJson.summary.fullName).toBe('Elena Morales');

    const appAfterRestart = createRampApp({
      store,
      mockCircleMint: true,
      mockBank: true,
      mockDidit: true,
      mockStableFx: true,
      diditWebhookSecret: webhookSecret,
      now: () => new Date(nowSec * 1000),
    });

    const complianceRes = await appAfterRestart.request('/v1/compliance/cust_durable_ec');
    expect(complianceRes.status).toBe(200);
    const complianceJson = (await complianceRes.json()) as {
      ok: boolean;
      compliance: {
        customerId: string;
        diditSessionId: string;
        kycStatus: string;
        fullName: string;
        documentNumber: string;
        countryCode: string;
      };
    };
    expect(complianceJson.ok).toBe(true);
    expect(complianceJson.compliance.kycStatus).toBe('approved');
    expect(complianceJson.compliance.diditSessionId).toBe(session.sessionId);
    expect(complianceJson.compliance.fullName).toBe('Elena Morales');
    expect(complianceJson.compliance.documentNumber).toBe('1712345678');
    expect(complianceJson.compliance.countryCode).toBe('EC');

    const quoteRes = await appAfterRestart.request('/v1/ramp/quote', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sendAmountCents: 15_000, sendCurrency: 'USD' }),
    });
    const { quote } = (await quoteRes.json()) as { quote: { quoteId: string } };
    const bankRes = await appAfterRestart.request('/v1/customers/bank-accounts', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        customerId: 'cust_durable_ec',
        bankId: 'pichincha',
        accountType: 'savings',
        accountNumber: '2209988776',
        holderName: 'Elena Morales',
        cedulaOrRuc: '1712345678',
        city: 'Cuenca',
      }),
    });
    const { bankAccount } = (await bankRes.json()) as { bankAccount: { id: string } };

    const settleRes = await appAfterRestart.request('/v1/settle/offramp', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        customerId: 'cust_durable_ec',
        quoteId: quote.quoteId,
        bankAccountId: bankAccount.id,
        chain: 'XLM',
        walletTxHash: 'c'.repeat(64),
        idempotencyKey: 'idem_durable_restart_1',
      }),
    });
    expect(settleRes.status).toBe(201);
  });

  test('verifies Didit v3 raw-body webhooks for kyc_session, transaction_monitoring, and wallet_alert', async () => {
    const store = createMemoryHarnessStore();
    const webhookSecret = 'didit-v3-raw-body-secret-32chars!!';
    const nowSec = 1_760_004_000;
    const app = createRampApp({
      store,
      mockDidit: true,
      diditWebhookSecret: webhookSecret,
      now: () => new Date(nowSec * 1000),
    });

    const txRawBody = JSON.stringify({
      webhook_type: 'transaction.status.updated',
      txn_id: 'tx_didit_mon_1',
      status: 'IN_REVIEW',
      score: 64,
      vendor_data: 'pasillo:cust_webhook_ec',
      rule_runs: [
        {
          rule_id: 'rule_velocity',
          rule_name: 'Velocity Threshold',
          matched: true,
          action: 'IN_REVIEW',
          severity: 'MEDIUM',
          score_delta: 64,
        },
      ],
      timestamp: nowSec,
    });
    const txSig = await signDiditWebhookRaw({ rawBody: txRawBody, secret: webhookSecret });

    const txWebhookRes = await app.request('/v1/kyc/didit/webhook', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-signature': txSig,
        'x-timestamp': String(nowSec),
      },
      body: txRawBody,
    });
    expect(txWebhookRes.status).toBe(200);
    const txWebhookJson = (await txWebhookRes.json()) as {
      ok: boolean;
      kind: string;
      event: { transactionId: string; status: string; score: number };
    };
    expect(txWebhookJson.ok).toBe(true);
    expect(txWebhookJson.kind).toBe('transaction_monitoring');
    expect(txWebhookJson.event.transactionId).toBe('tx_didit_mon_1');
    expect(txWebhookJson.event.status).toBe('IN_REVIEW');
    expect(txWebhookJson.event.score).toBe(64);

    const alertRawBody = JSON.stringify({
      webhook_type: 'wallet.alert.triggered',
      alert_id: 'alert_ec_42',
      vendor_data: 'pasillo:cust_webhook_ec',
      severity: 'HIGH',
      wallet_address: 'GDUKMGUGDZQK6YHYA5Z6AY2G4XDSZPSZ3SW5UN3ARVMO6QSRDWP5YLEX',
      timestamp: nowSec,
    });
    const alertSig = await signDiditWebhookRaw({ rawBody: alertRawBody, secret: webhookSecret });
    const alertRes = await app.request('/v1/kyc/didit/webhook', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-signature': alertSig,
        'x-timestamp': String(nowSec),
      },
      body: alertRawBody,
    });
    expect(alertRes.status).toBe(200);
    const alertJson = (await alertRes.json()) as { ok: boolean; kind: string };
    expect(alertJson.ok).toBe(true);
    expect(alertJson.kind).toBe('wallet_alert');

    const tamperedRes = await app.request('/v1/kyc/didit/webhook', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-signature': txSig,
        'x-timestamp': String(nowSec),
      },
      body: txRawBody.replace('IN_REVIEW', 'APPROVED'),
    });
    expect(tamperedRes.status).toBe(401);

    const compliance = await store.getCustomerCompliance('cust_webhook_ec');
    expect(compliance?.lastTransactionId).toBe('tx_didit_mon_1');
    expect(compliance?.lastTransactionStatus).toBe('IN_REVIEW');
    expect(compliance?.lastTransactionScore).toBe(64);
    expect(compliance?.lastTransactionRules).toHaveLength(1);
    expect(compliance?.walletAlerts).toHaveLength(1);
    expect(compliance?.walletAlerts[0]?.['alertId']).toBe('alert_ec_42');
  });

  test('fails closed with 403 DIDIT_TRANSACTION_DECLINED when transaction monitoring declines settlement', async () => {
    const store = createMemoryHarnessStore();
    await store.upsertCustomerCompliance({
      customerId: 'cust_screened_ec',
      diditSessionId: 'didit_approved_1',
      kycStatus: 'approved',
      fullName: 'Carlos Andrade',
      documentNumber: '1709876543',
      countryCode: 'EC',
    });

    const nowSec = 1_760_005_000;
    const app = createRampApp({
      store,
      mockCircleMint: true,
      mockBank: true,
      mockDidit: true,
      mockStableFx: true,
      enableTransactionMonitoring: true,
      now: () => new Date(nowSec * 1000),
    });

    const quoteRes = await app.request('/v1/ramp/quote', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sendAmountCents: 25_000, sendCurrency: 'USD' }),
    });
    const { quote } = (await quoteRes.json()) as { quote: { quoteId: string } };

    const sanctionedBankRes = await app.request('/v1/customers/bank-accounts', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        customerId: 'cust_screened_ec',
        bankId: 'produbanco',
        accountType: 'savings',
        accountNumber: '2200001111',
        holderName: 'OFAC Sanctioned Entity',
        cedulaOrRuc: '1709876543',
        city: 'Quito',
      }),
    });
    const { bankAccount: sanctionedBank } = (await sanctionedBankRes.json()) as {
      bankAccount: { id: string };
    };

    const declinedRes = await app.request('/v1/settle/offramp', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        customerId: 'cust_screened_ec',
        quoteId: quote.quoteId,
        bankAccountId: sanctionedBank.id,
        chain: 'XLM',
        walletTxHash: 'd'.repeat(64),
        idempotencyKey: 'idem_declined_tx_1',
      }),
    });
    expect(declinedRes.status).toBe(403);
    const declinedJson = (await declinedRes.json()) as {
      ok: boolean;
      code: string;
      screening: { transactionId: string; status: string; score: number };
    };
    expect(declinedJson.ok).toBe(false);
    expect(declinedJson.code).toBe('DIDIT_TRANSACTION_DECLINED');
    expect(declinedJson.screening.status).toBe('DECLINED');
    expect(declinedJson.screening.score).toBe(95);

    const complianceAfterDecline = await store.getCustomerCompliance('cust_screened_ec');
    expect(complianceAfterDecline?.lastTransactionId).toBe('idem_declined_tx_1');
    expect(complianceAfterDecline?.lastTransactionStatus).toBe('DECLINED');
    expect(complianceAfterDecline?.lastTransactionScore).toBe(95);
    expect(complianceAfterDecline?.lastTransactionRules.length).toBeGreaterThan(0);

    const cleanBankRes = await app.request('/v1/customers/bank-accounts', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        customerId: 'cust_screened_ec',
        bankId: 'produbanco',
        accountType: 'savings',
        accountNumber: '2200002222',
        holderName: 'Rosa Delgado',
        cedulaOrRuc: '1709876543',
        city: 'Quito',
      }),
    });
    const { bankAccount: cleanBank } = (await cleanBankRes.json()) as {
      bankAccount: { id: string };
    };

    const approvedRes = await app.request('/v1/settle/offramp', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        customerId: 'cust_screened_ec',
        quoteId: quote.quoteId,
        bankAccountId: cleanBank.id,
        chain: 'XLM',
        walletTxHash: 'e'.repeat(64),
        idempotencyKey: 'idem_approved_tx_1',
      }),
    });
    expect(approvedRes.status).toBe(201);
    const approvedJson = (await approvedRes.json()) as {
      ok: boolean;
      complianceScreening: { status: string; score: number };
    };
    expect(approvedJson.ok).toBe(true);
    expect(approvedJson.complianceScreening.status).toBe('APPROVED');
    expect(approvedJson.complianceScreening.score).toBe(5);
  });
});
