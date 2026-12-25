import { describe, expect, test } from 'bun:test';
import {
  type AnchorSessionRecord,
  type BeneficiaryRecord,
  createMemoryHarnessStore,
  type RemittanceSettlementRecord,
  type ServiceOrderRecord,
} from '@stellar-whatsapp/db';
import { signDiditWebhookRaw, signDiditWebhookV2 } from '@stellar-whatsapp/didit';
import { createRampApp, type RampWorkerEnv } from './app';

const VALID_EC_CEDULA_1 = '1719843219';
const VALID_EC_CEDULA_2 = '1710034065';
const VALID_EC_RUC_NATURAL = '1710034065001';
const INVALID_EC_CEDULA = '1719843210';
const VALID_MX_CLABE = '032180000118359719';
const INVALID_MX_CLABE = '032180000118359710';

function makeFetch(
  handler: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>
): typeof fetch {
  return Object.assign(handler, {
    preconnect: globalThis.fetch.preconnect,
  });
}

describe('stellar-whatsapp-ramp Worker', () => {
  test('reports truthful readiness on /health and fails closed with 503 PROVIDER_NOT_CONFIGURED when external credentials are missing', async () => {
    const store = createMemoryHarnessStore();
    const nowSec = 1_760_001_000;
    const app = createRampApp({
      store,
      now: () => new Date(nowSec * 1000),
    });

    const healthRes = await app.request('/health');
    expect(healthRes.status).toBe(200);
    const healthJson = (await healthRes.json()) as {
      ok: boolean;
      banks: string[];
      supportedCountries: string[];
      circleMintReady: boolean;
      bankAdaptersReady: boolean;
      reloadlyReady: boolean;
      cardOnrampReady: boolean;
      diditReady: boolean;
      sep24AnchorsEnabled: boolean;
    };
    expect(healthJson.ok).toBe(true);
    expect(healthJson.banks).toEqual(['produbanco', 'pichincha']);
    expect(healthJson.supportedCountries.length).toBe(11);
    expect(healthJson.circleMintReady).toBe(false);
    expect(healthJson.bankAdaptersReady).toBe(false);
    expect(healthJson.reloadlyReady).toBe(false);
    expect(healthJson.cardOnrampReady).toBe(false);
    expect(healthJson.diditReady).toBe(false);
    expect(healthJson.sep24AnchorsEnabled).toBe(true);

    const diditRes = await app.request('/v1/kyc/didit/session', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ customerId: 'cust_unconfigured' }),
    });
    expect(diditRes.status).toBe(503);
    expect(await diditRes.json()).toMatchObject({
      ok: false,
      code: 'PROVIDER_NOT_CONFIGURED',
      provider: 'DIDIT_KYC',
      missingEnvVars: ['DIDIT_API_KEY', 'DIDIT_WORKFLOW_ID'],
    });

    const eurQuoteRes = await app.request('/v1/ramp/quote', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sendAmountCents: 10_000, sendCurrency: 'EUR' }),
    });
    expect(eurQuoteRes.status).toBe(503);
    expect(await eurQuoteRes.json()).toMatchObject({
      ok: false,
      code: 'PROVIDER_NOT_CONFIGURED',
      provider: 'FX_SERVICE',
      missingEnvVars: ['FX'],
    });

    const quoteRes = await app.request('/v1/ramp/quote', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sendAmountCents: 20_000, sendCurrency: 'USD' }),
    });
    expect(quoteRes.status).toBe(200);
    const { quote } = (await quoteRes.json()) as { quote: { quoteId: string } };

    const bankRes = await app.request('/v1/customers/bank-accounts', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        customerId: 'cust_unconfigured',
        bankId: 'produbanco',
        accountType: 'savings',
        accountNumber: '2201984712',
        holderName: 'María Vera',
        cedulaOrRuc: VALID_EC_CEDULA_1,
        city: 'Quito',
      }),
    });
    expect(bankRes.status).toBe(201);
    const { bankAccount } = (await bankRes.json()) as { bankAccount: { id: string } };

    await store.upsertCustomerCompliance({
      customerId: 'cust_unconfigured',
      kycStatus: 'approved',
    });

    const settleNoCircle = await app.request('/v1/settle/offramp', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        customerId: 'cust_unconfigured',
        quoteId: quote.quoteId,
        bankAccountId: bankAccount.id,
        chain: 'XLM',
        walletTxHash: 'a'.repeat(64),
        idempotencyKey: 'idem_no_circle',
      }),
    });
    expect(settleNoCircle.status).toBe(503);
    expect(await settleNoCircle.json()).toMatchObject({
      ok: false,
      code: 'PROVIDER_NOT_CONFIGURED',
      provider: 'CIRCLE_MINT',
      missingEnvVars: ['CIRCLE_MINT_API_KEY'],
    });

    let circleCalledWithoutBank = false;
    const partialApp = createRampApp({
      store,
      now: () => new Date(nowSec * 1000),
      fetchImpl: makeFetch(async () => {
        circleCalledWithoutBank = true;
        return new Response(JSON.stringify({ data: { id: 'p1', status: 'complete' } }), {
          status: 200,
        });
      }),
    });

    const settleNoBank = await partialApp.fetch(
      new Request('http://localhost/v1/settle/offramp', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          customerId: 'cust_unconfigured',
          quoteId: quote.quoteId,
          bankAccountId: bankAccount.id,
          chain: 'XLM',
          walletTxHash: 'a'.repeat(64),
          idempotencyKey: 'idem_no_bank',
        }),
      }),
      { CIRCLE_MINT_API_KEY: 'circle-live-key' }
    );
    expect(settleNoBank.status).toBe(503);
    expect(circleCalledWithoutBank).toBe(false);
    expect(await settleNoBank.json()).toMatchObject({
      ok: false,
      code: 'PROVIDER_NOT_CONFIGURED',
      provider: 'PRODUBANCO',
      missingEnvVars: ['PRODUBANCO_API_URL', 'PRODUBANCO_API_KEY'],
    });

    const detectRes = await app.request('/v1/topups/detect-operator', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ phone: '+593991234567', countryCode: 'EC' }),
    });
    expect(detectRes.status).toBe(503);
    expect(await detectRes.json()).toMatchObject({
      ok: false,
      code: 'PROVIDER_NOT_CONFIGURED',
      provider: 'RELOADLY_TOPUPS',
    });

    const topupExecRes = await app.request('/v1/topups/execute', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        customerId: 'cust_unconfigured',
        operatorId: 173,
        recipientPhone: '+593991234567',
        countryCode: 'EC',
        amountCents: 1000,
        idempotencyKey: 'topup_unconf_1',
      }),
    });
    expect(topupExecRes.status).toBe(503);
    expect(await topupExecRes.json()).toMatchObject({
      ok: false,
      code: 'PROVIDER_NOT_CONFIGURED',
      provider: 'RELOADLY_TOPUPS',
    });

    const billersRes = await app.request('/v1/billers?countryCode=EC');
    expect(billersRes.status).toBe(503);
    expect(await billersRes.json()).toMatchObject({
      ok: false,
      code: 'PROVIDER_NOT_CONFIGURED',
      provider: 'RELOADLY_UTILITIES',
    });

    const payBillRes = await app.request('/v1/bills/pay', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        customerId: 'cust_unconfigured',
        billerId: 402,
        countryCode: 'EC',
        subscriberAccountNumber: 'CNEL-88421',
        amountCents: 3500,
        idempotencyKey: 'bill_unconf_1',
      }),
    });
    expect(payBillRes.status).toBe(503);
    expect(await payBillRes.json()).toMatchObject({
      ok: false,
      code: 'PROVIDER_NOT_CONFIGURED',
      provider: 'RELOADLY_UTILITIES',
    });

    const cardRes = await app.request('/v1/onramp/card-session', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        destinationAddress: 'GDUKMGUGDZQK6YHYA5Z6AY2G4XDSZPSZ3SW5UN3ARVMO6QSRDWP5YLEX',
        fiatAmountCents: 5000,
      }),
    });
    expect(cardRes.status).toBe(503);
    expect(await cardRes.json()).toMatchObject({
      ok: false,
      code: 'PROVIDER_NOT_CONFIGURED',
      provider: 'CARD_ONRAMP',
    });
  });

  test('persists quotes, Ecuador bank accounts, Didit KYC, and settlements durably across restarts using live HTTP adapters', async () => {
    const store = createMemoryHarnessStore();
    const webhookSecret = 'didit-ramp-secret-32-chars-minimum!!';
    const nowSec = 1_760_002_000;
    const seenRequests: Array<{
      url: string;
      method: string;
      auth: string | null;
      apiKey: string | null;
    }> = [];

    const liveFetch = makeFetch(async (input, init) => {
      const url =
        typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const headers = new Headers(init?.headers);
      seenRequests.push({
        url,
        method: init?.method ?? 'GET',
        auth: headers.get('authorization'),
        apiKey: headers.get('x-api-key'),
      });

      if (url === 'https://api-sandbox.circle.com/v1/businessAccount/wallets') {
        return new Response(JSON.stringify({ data: [] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (url === 'https://verification.didit.me/v3/session/') {
        return new Response(
          JSON.stringify({
            session_id: 'didit_live_sess_1',
            url: 'https://verify.didit.me/session/didit_live_sess_1',
            status: 'Not Started',
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (url === 'https://api-sandbox.circle.com/v1/payouts') {
        return new Response(
          JSON.stringify({
            data: {
              id: 'circle_live_payout_99',
              status: 'complete',
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (url === 'https://produbanco.partner.example/core/produbanco/releases') {
        return new Response(
          JSON.stringify({
            status: 'completed',
            bankReference: 'PB-LIVE-9901',
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      return new Response('not found', { status: 404 });
    });

    const liveEnv: RampWorkerEnv = {
      CIRCLE_MINT_API_URL: 'https://api-sandbox.circle.com',
      CIRCLE_MINT_API_KEY: 'circle_live_key_1',
      PRODUBANCO_API_URL: 'https://produbanco.partner.example',
      PRODUBANCO_API_KEY: 'produbanco_live_key_1',
      DIDIT_API_KEY: 'didit_live_key_1',
      DIDIT_WORKFLOW_ID: 'wf_didit_ec_1',
      DIDIT_WEBHOOK_SECRET: webhookSecret,
      RELOADLY_CLIENT_ID: 'rl_id',
      RELOADLY_CLIENT_SECRET: 'rl_sec',
      STRIPE_SECRET_KEY: 'sk_test_live',
    };

    const appBeforeRestart = createRampApp({
      store,
      enableTransactionMonitoring: false,
      fetchImpl: liveFetch,
      now: () => new Date(nowSec * 1000),
    });

    const liveHealthRes = await appBeforeRestart.fetch(
      new Request('http://localhost/health'),
      liveEnv
    );
    expect(liveHealthRes.status).toBe(200);
    expect(await liveHealthRes.json()).toMatchObject({
      ok: true,
      circleMintReady: true,
      bankAdaptersReady: true,
      reloadlyReady: true,
      cardOnrampReady: true,
      diditReady: true,
      sep24AnchorsEnabled: true,
    });

    const quoteRes = await appBeforeRestart.fetch(
      new Request('http://localhost/v1/ramp/quote', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          sendAmountCents: 20_000,
          sendCurrency: 'USD',
          customerId: 'cust_quito_1',
        }),
      }),
      liveEnv
    );
    expect(quoteRes.status).toBe(200);
    const { quote } = (await quoteRes.json()) as {
      quote: { quoteId: string; feeCents: number; receiveAmountCents: number };
    };
    expect(quote.feeCents).toBe(80);
    expect(quote.receiveAmountCents).toBe(19_920);

    const invalidCedulaRes = await appBeforeRestart.fetch(
      new Request('http://localhost/v1/customers/bank-accounts', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          customerId: 'cust_quito_1',
          bankId: 'produbanco',
          accountType: 'savings',
          accountNumber: '2201984712',
          holderName: 'María Vera',
          cedulaOrRuc: INVALID_EC_CEDULA,
          city: 'Quito',
        }),
      }),
      liveEnv
    );
    expect(invalidCedulaRes.status).toBe(400);
    expect(await invalidCedulaRes.json()).toMatchObject({
      ok: false,
      code: 'INVALID_ECUADOR_DOCUMENT',
    });

    const bankRes = await appBeforeRestart.fetch(
      new Request('http://localhost/v1/customers/bank-accounts', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          customerId: 'cust_quito_1',
          bankId: 'produbanco',
          accountType: 'savings',
          accountNumber: '2201984712',
          holderName: 'María Vera',
          cedulaOrRuc: VALID_EC_CEDULA_1,
          city: 'Quito',
        }),
      }),
      liveEnv
    );
    expect(bankRes.status).toBe(201);
    const { bankAccount } = (await bankRes.json()) as { bankAccount: { id: string } };

    const blockedSettle = await appBeforeRestart.fetch(
      new Request('http://localhost/v1/settle/offramp', {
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
      }),
      liveEnv
    );
    expect(blockedSettle.status).toBe(403);

    const kycSessionRes = await appBeforeRestart.fetch(
      new Request('http://localhost/v1/kyc/didit/session', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ customerId: 'cust_quito_1' }),
      }),
      liveEnv
    );
    expect(kycSessionRes.status).toBe(201);
    const { session } = (await kycSessionRes.json()) as {
      session: { sessionId: string; vendorData: string; mock: boolean };
    };
    expect(session.sessionId).toBe('didit_live_sess_1');
    expect(session.mock).toBe(false);

    const webhookBody = {
      session_id: session.sessionId,
      status: 'Approved',
      vendor_data: session.vendorData,
      decision: {
        id_verification: {
          full_name: 'María Vera',
          document_number: VALID_EC_CEDULA_1,
          issuing_state: 'EC',
        },
      },
    };
    const sig = await signDiditWebhookV2({ body: webhookBody, secret: webhookSecret });
    const webhookRes = await appBeforeRestart.fetch(
      new Request('http://localhost/v1/kyc/didit/webhook', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-signature-v2': sig,
          'x-timestamp': String(nowSec),
        },
        body: JSON.stringify(webhookBody),
      }),
      liveEnv
    );
    expect(webhookRes.status).toBe(200);

    const appAfterRestart = createRampApp({
      store,
      enableTransactionMonitoring: false,
      fetchImpl: liveFetch,
      now: () => new Date(nowSec * 1000),
    });

    const settledRes = await appAfterRestart.fetch(
      new Request('http://localhost/v1/settle/offramp', {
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
      }),
      liveEnv
    );
    expect(settledRes.status).toBe(201);
    const settledJson = (await settledRes.json()) as {
      ok: boolean;
      idempotentReplay: boolean;
      referenceCode: string;
      receiptPngUrl: string;
      receiptSvgUrl: string;
      circlePayoutId: string;
      settlement: {
        settlementId: string;
        state: { status: string; bankReference?: string };
      };
      remittanceSettlement: RemittanceSettlementRecord;
    };
    expect(settledJson.ok).toBe(true);
    expect(settledJson.idempotentReplay).toBe(false);
    expect(settledJson.circlePayoutId).toBe('circle_live_payout_99');
    expect(settledJson.settlement.state.status).toBe('paid');
    expect(settledJson.settlement.state.bankReference).toBe('PB-LIVE-9901');
    expect(settledJson.referenceCode).toStartWith('PASILLO-');
    expect(settledJson.receiptPngUrl).toBe(`/v1/receipts/${settledJson.referenceCode}.png`);
    expect(settledJson.receiptSvgUrl).toBe(`/v1/receipts/${settledJson.referenceCode}.svg`);

    const countBeforeReplay = seenRequests.length;
    const replayRes = await appAfterRestart.fetch(
      new Request('http://localhost/v1/settle/offramp', {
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
      }),
      liveEnv
    );
    expect(replayRes.status).toBe(200);
    const replayJson = (await replayRes.json()) as {
      ok: boolean;
      idempotentReplay: boolean;
      referenceCode: string;
    };
    expect(replayJson.idempotentReplay).toBe(true);
    expect(replayJson.referenceCode).toBe(settledJson.referenceCode);
    expect(seenRequests.length).toBe(countBeforeReplay);

    const appReadOnlyRestart = createRampApp({ store });
    const listRes = await appReadOnlyRestart.request('/v1/settlements?customerId=cust_quito_1');
    expect(listRes.status).toBe(200);
    const listJson = (await listRes.json()) as {
      ok: boolean;
      count: number;
      settlements: RemittanceSettlementRecord[];
    };
    expect(listJson.count).toBe(1);
    expect(listJson.settlements[0]?.settlementId).toBe(settledJson.settlement.settlementId);

    const byIdRes = await appReadOnlyRestart.request(
      `/v1/settlements/${settledJson.settlement.settlementId}`
    );
    expect(byIdRes.status).toBe(200);

    const byLegacyRes = await appReadOnlyRestart.request(
      `/v1/settle/${settledJson.settlement.settlementId}`
    );
    expect(byLegacyRes.status).toBe(200);

    const byRefRes = await appReadOnlyRestart.request(
      `/v1/settlements/reference/${settledJson.referenceCode}`
    );
    expect(byRefRes.status).toBe(200);
    const byRefJson = (await byRefRes.json()) as {
      ok: boolean;
      settlement: RemittanceSettlementRecord;
    };
    expect(byRefJson.settlement.providerReference).toBe('PB-LIVE-9901');

    const storedBeneficiary = await store.getBeneficiary(bankAccount.id);
    expect(storedBeneficiary?.lastUsedAt).toBe(new Date(nowSec * 1000).toISOString());

    expect(
      seenRequests.some(
        (req) =>
          req.url === 'https://api-sandbox.circle.com/v1/payouts' &&
          req.auth === 'Bearer circle_live_key_1'
      )
    ).toBe(true);
    expect(
      seenRequests.some(
        (req) =>
          req.url === 'https://produbanco.partner.example/core/produbanco/releases' &&
          req.apiKey === 'produbanco_live_key_1'
      )
    ).toBe(true);
  });

  test('verifies Didit v3 raw-body webhooks and screens outbound settlements via live HTTP transaction monitoring', async () => {
    const store = createMemoryHarnessStore();
    const webhookSecret = 'didit-v3-raw-body-secret-32chars!!';
    const nowSec = 1_760_004_000;

    const liveFetch = makeFetch(async (input, init) => {
      const url =
        typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url === 'https://verification.didit.me/v3/transactions/') {
        const body = JSON.parse(String(init?.body ?? '{}')) as {
          transaction_id?: string;
          counterparty?: { full_name?: string };
        };
        const isSanctioned = (body.counterparty?.full_name ?? '').toLowerCase().includes('ofac');
        return new Response(
          JSON.stringify({
            txn_id: body.transaction_id ?? 'tx_screened',
            status: isSanctioned ? 'DECLINED' : 'APPROVED',
            score: isSanctioned ? 95 : 5,
            rule_runs: isSanctioned
              ? [
                  {
                    rule_id: 'ofac_watch',
                    rule_name: 'OFAC Screening',
                    matched: true,
                    action: 'DECLINE',
                    severity: 'CRITICAL',
                    score_delta: 95,
                  },
                ]
              : [],
            screened_at: new Date(nowSec * 1000).toISOString(),
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (url === 'https://api-sandbox.circle.com/v1/payouts') {
        return new Response(
          JSON.stringify({ data: { id: 'circle_screened_ok', status: 'complete' } }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (url === 'https://produbanco.partner.example/core/produbanco/releases') {
        return new Response(JSON.stringify({ status: 'completed', bankReference: 'PB-SCR-001' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response('not found', { status: 404 });
    });

    const liveEnv: RampWorkerEnv = {
      CIRCLE_MINT_API_URL: 'https://api-sandbox.circle.com',
      CIRCLE_MINT_API_KEY: 'circle_key_screen',
      PRODUBANCO_API_URL: 'https://produbanco.partner.example',
      PRODUBANCO_API_KEY: 'pb_key_screen',
      DIDIT_API_KEY: 'didit_key_screen',
      DIDIT_WORKFLOW_ID: 'wf_screen',
      DIDIT_WEBHOOK_SECRET: webhookSecret,
      DIDIT_TX_MONITORING: 'true',
    };

    const app = createRampApp({
      store,
      fetchImpl: liveFetch,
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
    expect(compliance?.walletAlerts[0]?.['alertId']).toBe('alert_ec_42');

    await store.upsertCustomerCompliance({
      customerId: 'cust_screened_ec',
      diditSessionId: 'didit_approved_1',
      kycStatus: 'approved',
      fullName: 'Carlos Andrade',
      documentNumber: VALID_EC_CEDULA_2,
      countryCode: 'EC',
    });

    const quoteRes = await app.fetch(
      new Request('http://localhost/v1/ramp/quote', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sendAmountCents: 25_000, sendCurrency: 'USD' }),
      }),
      liveEnv
    );
    const { quote } = (await quoteRes.json()) as { quote: { quoteId: string } };

    const sanctionedBankRes = await app.fetch(
      new Request('http://localhost/v1/customers/bank-accounts', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          customerId: 'cust_screened_ec',
          bankId: 'produbanco',
          accountType: 'savings',
          accountNumber: '2200001111',
          holderName: 'OFAC Sanctioned Entity',
          cedulaOrRuc: VALID_EC_CEDULA_2,
          city: 'Quito',
        }),
      }),
      liveEnv
    );
    const { bankAccount: sanctionedBank } = (await sanctionedBankRes.json()) as {
      bankAccount: { id: string };
    };

    const declinedRes = await app.fetch(
      new Request('http://localhost/v1/settle/offramp', {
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
      }),
      liveEnv
    );
    expect(declinedRes.status).toBe(403);
    expect(await declinedRes.json()).toMatchObject({
      ok: false,
      code: 'DIDIT_TRANSACTION_DECLINED',
      screening: { status: 'DECLINED', score: 95 },
    });

    const cleanBankRes = await app.fetch(
      new Request('http://localhost/v1/customers/bank-accounts', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          customerId: 'cust_screened_ec',
          bankId: 'produbanco',
          accountType: 'savings',
          accountNumber: '2200002222',
          holderName: 'Rosa Delgado',
          cedulaOrRuc: VALID_EC_CEDULA_2,
          city: 'Quito',
        }),
      }),
      liveEnv
    );
    const { bankAccount: cleanBank } = (await cleanBankRes.json()) as {
      bankAccount: { id: string };
    };

    const approvedRes = await app.fetch(
      new Request('http://localhost/v1/settle/offramp', {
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
      }),
      liveEnv
    );
    expect(approvedRes.status).toBe(201);
    const approvedJson = (await approvedRes.json()) as {
      ok: boolean;
      complianceScreening: { status: string; score: number; mock: boolean };
    };
    expect(approvedJson.complianceScreening.status).toBe('APPROVED');
    expect(approvedJson.complianceScreening.mock).toBe(false);
  });

  test('serves corridor catalog and validates Ecuador cédula/RUC and Mexican CLABE on beneficiary CRUD', async () => {
    const store = createMemoryHarnessStore();
    const app = createRampApp({ store });

    const corridorsRes = await app.request('/v1/corridors');
    expect(corridorsRes.status).toBe(200);
    const corridorsJson = (await corridorsRes.json()) as {
      ok: boolean;
      count: number;
      corridors: Array<{
        countryCode: string;
        receiveCurrency: string;
        anchorDomains: string[];
      }>;
    };
    expect(corridorsJson.ok).toBe(true);
    expect(corridorsJson.count).toBe(11);
    expect(corridorsJson.corridors.map((c) => c.countryCode)).toContain('EC');
    expect(corridorsJson.corridors.map((c) => c.countryCode)).toContain('MX');

    const mxCorridorRes = await app.request('/v1/corridors?countryCode=mx');
    expect(mxCorridorRes.status).toBe(200);
    const mxCorridorJson = (await mxCorridorRes.json()) as {
      count: number;
      corridors: Array<{ countryCode: string; receiveCurrency: string }>;
    };
    expect(mxCorridorJson.count).toBe(1);
    expect(mxCorridorJson.corridors[0]?.receiveCurrency).toBe('MXN');

    const mxQuoteRes = await app.request('/v1/ramp/quote', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        sendAmountCents: 10_000,
        sendCurrency: 'USD',
        destinationCountry: 'MX',
        deliveryRail: 'bank_deposit',
        liveFxRate: 17.5,
      }),
    });
    expect(mxQuoteRes.status).toBe(200);
    const mxQuoteJson = (await mxQuoteRes.json()) as {
      ok: boolean;
      quote: { corridor: string; receiveCurrency: string; receiveAmountCents: number };
    };
    expect(mxQuoteJson.quote.corridor).toBe('US-MX');
    expect(mxQuoteJson.quote.receiveCurrency).toBe('MXN');
    expect(mxQuoteJson.quote.receiveAmountCents).toBe(174_125);

    const badEcRes = await app.request('/v1/beneficiaries', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        customerId: 'cust_latam_1',
        fullName: 'Juan Pérez',
        countryCode: 'EC',
        deliveryRail: 'bank_deposit',
        bankCode: 'pichincha',
        bankName: 'Banco Pichincha',
        accountNumber: '2200112233',
        documentId: INVALID_EC_CEDULA,
      }),
    });
    expect(badEcRes.status).toBe(400);
    expect(await badEcRes.json()).toMatchObject({ ok: false, code: 'INVALID_ECUADOR_DOCUMENT' });

    const validEcRucRes = await app.request('/v1/beneficiaries', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        customerId: 'cust_latam_1',
        fullName: 'Juan Pérez',
        countryCode: 'EC',
        city: 'Guayaquil',
        deliveryRail: 'bank_deposit',
        bankCode: 'pichincha',
        bankName: 'Banco Pichincha',
        accountType: 'savings',
        accountNumber: '2200112233',
        documentId: VALID_EC_RUC_NATURAL,
      }),
    });
    expect(validEcRucRes.status).toBe(201);
    const { beneficiary: ecBeneficiary } = (await validEcRucRes.json()) as {
      beneficiary: BeneficiaryRecord;
    };
    expect(ecBeneficiary.documentId).toBe(VALID_EC_RUC_NATURAL);
    expect(ecBeneficiary.metadata['documentKind']).toBe('ruc_natural');

    const badMxRes = await app.request('/v1/beneficiaries', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        customerId: 'cust_latam_1',
        fullName: 'Sofía Hernández',
        countryCode: 'MX',
        deliveryRail: 'bank_deposit',
        bankName: 'BBVA México',
        accountNumber: INVALID_MX_CLABE,
      }),
    });
    expect(badMxRes.status).toBe(400);
    expect(await badMxRes.json()).toMatchObject({ ok: false, code: 'INVALID_MEXICAN_CLABE' });

    const validMxRes = await app.request('/v1/beneficiaries', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        customerId: 'cust_latam_1',
        fullName: 'Sofía Hernández',
        countryCode: 'MX',
        city: 'CDMX',
        deliveryRail: 'bank_deposit',
        bankName: 'IXE / Banorte',
        accountNumber: VALID_MX_CLABE,
      }),
    });
    expect(validMxRes.status).toBe(201);
    const { beneficiary: mxBeneficiary } = (await validMxRes.json()) as {
      beneficiary: BeneficiaryRecord;
    };
    expect(mxBeneficiary.accountNumber).toBe(VALID_MX_CLABE);
    expect(mxBeneficiary.bankCode).toBe('032');

    const listRes = await app.request('/v1/beneficiaries?customerId=cust_latam_1');
    expect(listRes.status).toBe(200);
    const listJson = (await listRes.json()) as {
      ok: boolean;
      count: number;
      beneficiaries: BeneficiaryRecord[];
    };
    expect(listJson.count).toBe(2);

    const wrongOwnerDelete = await app.request(
      `/v1/beneficiaries/${mxBeneficiary.id}?customerId=cust_other`,
      { method: 'DELETE' }
    );
    expect(wrongOwnerDelete.status).toBe(404);

    const deleteRes = await app.request(
      `/v1/beneficiaries/${mxBeneficiary.id}?customerId=cust_latam_1`,
      { method: 'DELETE' }
    );
    expect(deleteRes.status).toBe(200);
    expect(await deleteRes.json()).toMatchObject({ ok: true, deleted: true, id: mxBeneficiary.id });

    const afterDeleteRes = await app.request('/v1/beneficiaries?customerId=cust_latam_1');
    const afterDeleteJson = (await afterDeleteRes.json()) as { count: number };
    expect(afterDeleteJson.count).toBe(1);
  });

  test('executes live Reloadly top-ups and utility bill payments with idempotent D1 service_orders', async () => {
    const store = createMemoryHarnessStore();
    const nowSec = 1_760_005_000;
    let topupPostCalls = 0;
    let billPayPostCalls = 0;

    const reloadlyFetch = makeFetch(async (input, init) => {
      const url =
        typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url === 'https://auth.reloadly.com/oauth/token') {
        const body = JSON.parse(String(init?.body ?? '{}')) as { audience?: string };
        return new Response(
          JSON.stringify({
            access_token: `tok_${body.audience?.includes('utilities') ? 'util' : 'topup'}`,
            token_type: 'Bearer',
            expires_in: 3600,
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (
        url ===
        'https://topups-sandbox.reloadly.com/operators/auto-detect/phone/593991234567/countries/EC'
      ) {
        return new Response(
          JSON.stringify({
            operatorId: 173,
            name: 'Claro Ecuador',
            country: { isoName: 'EC', name: 'Ecuador' },
            senderCurrencyCode: 'USD',
            destinationCurrencyCode: 'USD',
            minAmount: 1,
            maxAmount: 50,
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (url === 'https://topups-sandbox.reloadly.com/topups') {
        topupPostCalls += 1;
        return new Response(
          JSON.stringify({
            transactionId: 908812,
            status: 'SUCCESSFUL',
            operatorId: 173,
            operatorName: 'Claro Ecuador',
            deliveredAmount: 10,
            deliveredAmountCurrencyCode: 'USD',
            requestedAmount: 10,
            requestedAmountCurrencyCode: 'USD',
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (url === 'https://utilities-sandbox.reloadly.com/billers?countryISOCode=EC') {
        return new Response(
          JSON.stringify({
            content: [
              {
                id: 402,
                name: 'CNEL EP Electricidad',
                countryIsoCode: 'EC',
                type: 'ELECTRICITY_BILL_PAYMENT',
                localTransactionCurrencyCode: 'USD',
                minLocalTransactionAmount: 5,
                maxLocalTransactionAmount: 500,
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (url === 'https://utilities-sandbox.reloadly.com/pay') {
        billPayPostCalls += 1;
        return new Response(
          JSON.stringify({
            id: 'util_tx_7741',
            status: 'SUCCESSFUL',
            referenceId: 'bill_idem_ec_1',
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      return new Response('not found', { status: 404 });
    });

    const env: RampWorkerEnv = {
      RELOADLY_CLIENT_ID: 'reloadly_client_1',
      RELOADLY_CLIENT_SECRET: 'reloadly_secret_1',
      RELOADLY_SANDBOX: 'true',
    };

    const app = createRampApp({
      store,
      fetchImpl: reloadlyFetch,
      now: () => new Date(nowSec * 1000),
    });

    const detectRes = await app.fetch(
      new Request('http://localhost/v1/topups/detect-operator', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ phone: '+593 99 123 4567', countryCode: 'ec' }),
      }),
      env
    );
    expect(detectRes.status).toBe(200);
    expect(await detectRes.json()).toMatchObject({
      ok: true,
      operator: { operatorId: 173, name: 'Claro Ecuador', countryCode: 'EC' },
    });

    const topupPayload = {
      customerId: 'cust_services_1',
      operatorId: 173,
      recipientPhone: '+593991234567',
      countryCode: 'EC',
      amountCents: 1000,
      idempotencyKey: 'topup_idem_ec_1',
    };
    const topupRes = await app.fetch(
      new Request('http://localhost/v1/topups/execute', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(topupPayload),
      }),
      env
    );
    expect(topupRes.status).toBe(201);
    const topupJson = (await topupRes.json()) as {
      ok: boolean;
      idempotentReplay: boolean;
      order: ServiceOrderRecord;
    };
    expect(topupJson.idempotentReplay).toBe(false);
    expect(topupJson.order.kind).toBe('topup');
    expect(topupJson.order.externalOrderId).toBe('908812');
    expect(topupJson.order.status).toBe('completed');
    expect(topupPostCalls).toBe(1);

    const topupReplay = await app.fetch(
      new Request('http://localhost/v1/topups/execute', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(topupPayload),
      }),
      env
    );
    expect(topupReplay.status).toBe(200);
    const topupReplayJson = (await topupReplay.json()) as {
      idempotentReplay: boolean;
      order: ServiceOrderRecord;
    };
    expect(topupReplayJson.idempotentReplay).toBe(true);
    expect(topupReplayJson.order.id).toBe(topupJson.order.id);
    expect(topupPostCalls).toBe(1);

    const billersRes = await app.fetch(
      new Request('http://localhost/v1/billers?countryCode=EC'),
      env
    );
    expect(billersRes.status).toBe(200);
    expect(await billersRes.json()).toMatchObject({
      ok: true,
      countryCode: 'EC',
      count: 1,
      billers: [{ billerId: 402, name: 'CNEL EP Electricidad' }],
    });

    const billPayload = {
      customerId: 'cust_services_1',
      billerId: 402,
      billerName: 'CNEL EP Electricidad',
      countryCode: 'EC',
      subscriberAccountNumber: 'CNEL-88421',
      amountCents: 4500,
      idempotencyKey: 'bill_idem_ec_1',
    };
    const billRes = await app.fetch(
      new Request('http://localhost/v1/bills/pay', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(billPayload),
      }),
      env
    );
    expect(billRes.status).toBe(201);
    const billJson = (await billRes.json()) as {
      ok: boolean;
      idempotentReplay: boolean;
      order: ServiceOrderRecord;
    };
    expect(billJson.order.kind).toBe('bill_pay');
    expect(billJson.order.externalOrderId).toBe('util_tx_7741');
    expect(billJson.order.status).toBe('completed');
    expect(billPayPostCalls).toBe(1);

    const billReplay = await app.fetch(
      new Request('http://localhost/v1/bills/pay', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(billPayload),
      }),
      env
    );
    expect(billReplay.status).toBe(200);
    expect(billPayPostCalls).toBe(1);

    const storedOrders = await store.listServiceOrders('cust_services_1');
    expect(storedOrders).toHaveLength(2);
  });

  test('creates live Stripe and Coinbase card on-ramp sessions and resolves customer wallet addresses', async () => {
    const store = createMemoryHarnessStore();
    const stellarAccount = 'CA66Q2WFBND6V4UEB7RD4SAXSVIWMD6RA4X3U32ELVFGXV5PJK4T4VSZ';
    await store.upsertCustomerWallet({
      customerId: 'cust_card_1',
      workspaceId: 'ws_card_ec',
      whatsappUserId: 'wa_593991000222',
      displayName: 'Diego Castro',
      stellarNetwork: 'stellar-testnet',
      stellarAddress: stellarAccount,
      stellarDeployed: true,
      arcNetwork: 'arc-testnet',
      arcAddress: '0x2222222222222222222222222222222222222222',
      arcDeployed: false,
      passkeyCredentialId: 'cred_card_1',
      passkeyPublicKeySpki: 'spki_card_1',
      passkeyRpId: 'pasillo.example',
      passkeyCounter: 1,
      holdings: [],
      locale: 'es-EC',
      onchainPolicy: {},
    });

    const cardFetch = makeFetch(async (input, init) => {
      const url =
        typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url === 'https://api.stripe.com/v1/crypto/onramp_sessions') {
        expect(String(init?.body ?? '')).toContain(
          `wallet_addresses%5Bstellar%5D=${stellarAccount}`
        );
        return new Response(
          JSON.stringify({
            id: 'cos_live_123',
            client_secret: 'cos_secret_abc',
            redirect_url: 'https://crypto.link.com/session/cos_live_123',
            status: 'initialized',
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (url === 'https://api.developer.coinbase.com/onramp/v1/token') {
        return new Response(
          JSON.stringify({
            data: {
              token: 'cb_session_tok_999',
              channel_id: 'chan_1',
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      return new Response('not found', { status: 404 });
    });

    const app = createRampApp({ store, fetchImpl: cardFetch });
    const env: RampWorkerEnv = {
      STRIPE_SECRET_KEY: 'sk_live_stripe_key',
      COINBASE_ONRAMP_APP_ID: 'cb_app_id_1',
      COINBASE_API_KEY: 'cb_api_key_1',
    };

    const stripeRes = await app.fetch(
      new Request('http://localhost/v1/onramp/card-session', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          customerId: 'cust_card_1',
          fiatAmountCents: 10_000,
          preferredProvider: 'stripe',
        }),
      }),
      env
    );
    expect(stripeRes.status).toBe(201);
    expect(await stripeRes.json()).toMatchObject({
      ok: true,
      session: {
        provider: 'stripe',
        sessionId: 'cos_live_123',
        clientSecret: 'cos_secret_abc',
        hostedUrl: 'https://crypto.link.com/session/cos_live_123',
        mock: false,
      },
    });

    const coinbaseRes = await app.fetch(
      new Request('http://localhost/v1/onramp/card-session', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          customerId: 'cust_card_1',
          fiatAmountCents: 15_000,
          preferredProvider: 'coinbase',
        }),
      }),
      env
    );
    expect(coinbaseRes.status).toBe(201);
    const coinbaseJson = (await coinbaseRes.json()) as {
      ok: boolean;
      session: { provider: string; sessionToken: string; hostedUrl: string; mock: boolean };
    };
    expect(coinbaseJson.session.provider).toBe('coinbase');
    expect(coinbaseJson.session.sessionToken).toBe('cb_session_tok_999');
    expect(coinbaseJson.session.hostedUrl).toContain('sessionToken=cb_session_tok_999');
    expect(coinbaseJson.session.hostedUrl).toContain('appId=cb_app_id_1');
    expect(coinbaseJson.session.mock).toBe(false);
  });

  test('manages referral lifecycle and renders binary PNG and SVG receipts embedding sender referral code', async () => {
    const store = createMemoryHarnessStore();
    const nowIso = '2026-04-12T18:30:00.000Z';
    const app = createRampApp({
      store,
      now: () => new Date(nowIso),
    });

    const refRes = await app.request('/v1/referrals/cust_sender_ref');
    expect(refRes.status).toBe(200);
    const refJson = (await refRes.json()) as {
      ok: boolean;
      referralCode: string;
      referrals: Array<{ status: string }>;
      summary: { totalReferrals: number; qualifiedCount: number; totalRewardCents: number };
    };
    expect(refJson.ok).toBe(true);
    expect(refJson.referralCode).toStartWith('FLX-');
    expect(refJson.summary.totalReferrals).toBe(1);

    const selfClaim = await app.request('/v1/referrals/claim', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        code: refJson.referralCode,
        referredCustomerId: 'cust_sender_ref',
      }),
    });
    expect(selfClaim.status).toBe(400);
    expect(await selfClaim.json()).toMatchObject({ ok: false, code: 'SELF_REFERRAL_FORBIDDEN' });

    const claimRes = await app.request('/v1/referrals/claim', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        code: refJson.referralCode,
        referredCustomerId: 'cust_friend_1',
      }),
    });
    expect(claimRes.status).toBe(200);
    expect(await claimRes.json()).toMatchObject({
      ok: true,
      referral: {
        referralCode: refJson.referralCode,
        referredCustomerId: 'cust_friend_1',
        status: 'claimed',
      },
    });

    const duplicateClaim = await app.request('/v1/referrals/claim', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        code: refJson.referralCode,
        referredCustomerId: 'cust_friend_2',
      }),
    });
    expect(duplicateClaim.status).toBe(409);

    const beneficiary = await store.upsertBeneficiary({
      workspaceId: 'ws_demo_stellar',
      customerId: 'cust_sender_ref',
      fullName: 'Lucía Paredes',
      countryCode: 'EC',
      city: 'Quito',
      deliveryRail: 'bank_deposit',
      bankCode: 'produbanco',
      bankName: 'Produbanco',
      accountType: 'savings',
      accountNumber: '2201984712',
      documentId: VALID_EC_CEDULA_1,
      createdAt: nowIso,
      updatedAt: nowIso,
    });

    const settlement = await store.saveRemittanceSettlement({
      settlementId: 'stl_ec_receipt_01',
      workspaceId: 'ws_demo_stellar',
      customerId: 'cust_sender_ref',
      quoteId: 'q_ec_receipt_01',
      beneficiaryId: beneficiary.id,
      corridor: 'US-EC',
      deliveryRail: 'bank_deposit',
      sendCurrency: 'USD',
      receiveCurrency: 'USD',
      sendAmountCents: 20_000,
      feeCents: 80,
      receiveAmountCents: 19_920,
      fxRate: '1.000000',
      sourceChain: 'XLM',
      walletTxHash: 'f'.repeat(64),
      idempotencyKey: 'idem_receipt_01',
      status: 'paid',
      referenceCode: 'PASILLO-RCPT0001',
      providerName: 'Produbanco',
      providerReference: 'PB-998877',
      receiptUrl: '/v1/receipts/PASILLO-RCPT0001.png',
      createdAt: nowIso,
      updatedAt: nowIso,
    });

    const qualifyRes = await app.request('/v1/referrals/qualify', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        referredCustomerId: 'cust_friend_1',
        settlementId: settlement.settlementId,
        rewardCents: 500,
      }),
    });
    expect(qualifyRes.status).toBe(200);
    expect(await qualifyRes.json()).toMatchObject({
      ok: true,
      referral: {
        status: 'qualified',
        rewardCents: 500,
        qualifyingSettlementId: settlement.settlementId,
      },
    });

    const pngRes = await app.request('/v1/receipts/PASILLO-RCPT0001.png');
    expect(pngRes.status).toBe(200);
    expect(pngRes.headers.get('content-type')).toBe('image/png');
    const pngBytes = new Uint8Array(await pngRes.arrayBuffer());
    expect(pngBytes.length).toBeGreaterThan(500);
    expect(Array.from(pngBytes.slice(0, 8))).toEqual([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    ]);

    const svgRes = await app.request('/v1/receipts/PASILLO-RCPT0001.svg');
    expect(svgRes.status).toBe(200);
    expect(svgRes.headers.get('content-type')).toContain('image/svg+xml');
    const svgText = await svgRes.text();
    expect(svgText).toContain('<svg');
    expect(svgText).toContain('PASILLO-RCPT0001');
    expect(svgText).toContain('Lucía Paredes');
    expect(svgText).toContain('****4712');
    expect(svgText).not.toContain('2201984712');
    expect(svgText).toContain('FLX-');

    const missingPng = await app.request('/v1/receipts/UNKNOWN-REF.png');
    expect(missingPng.status).toBe(404);
    const missingSvg = await app.request('/v1/receipts/UNKNOWN-REF.svg');
    expect(missingSvg.status).toBe(404);
    const badExt = await app.request('/v1/receipts/PASILLO-RCPT0001.jpg');
    expect(badExt.status).toBe(404);
  });

  test('lists verified Stellar anchors with network and region filtering and exposes sep24AnchorsEnabled on /health', async () => {
    const app = createRampApp();

    const healthRes = await app.request('/health');
    expect(healthRes.status).toBe(200);
    const healthJson = (await healthRes.json()) as {
      ok: boolean;
      sep24AnchorsEnabled: boolean;
    };
    expect(healthJson.ok).toBe(true);
    expect(healthJson.sep24AnchorsEnabled).toBe(true);

    const allRes = await app.request('/v1/ramp/anchors');
    expect(allRes.status).toBe(200);
    const allJson = (await allRes.json()) as {
      ok: boolean;
      count: number;
      anchors: Array<{ domain: string; network: string; region: string }>;
    };
    expect(allJson.ok).toBe(true);
    expect(allJson.count).toBe(6);
    expect(allJson.anchors.map((a) => a.domain)).toEqual([
      'testanchor.stellar.org',
      'stellar.moneygram.com',
      'mykobo.co',
      'anclap.com',
      'clpx.finance',
      'etherfuse.com',
    ]);

    const testnetRes = await app.request('/v1/ramp/anchors?network=stellar-testnet');
    expect(testnetRes.status).toBe(200);
    const testnetJson = (await testnetRes.json()) as {
      ok: boolean;
      count: number;
      anchors: Array<{ domain: string }>;
    };
    expect(testnetJson.count).toBe(1);
    expect(testnetJson.anchors[0]?.domain).toBe('testanchor.stellar.org');

    const latamRes = await app.request('/v1/ramp/anchors?network=stellar-mainnet&region=latam');
    expect(latamRes.status).toBe(200);
    const latamJson = (await latamRes.json()) as {
      ok: boolean;
      count: number;
      anchors: Array<{ domain: string }>;
    };
    expect(latamJson.count).toBe(3);
    expect(latamJson.anchors.map((a) => a.domain)).toEqual([
      'anclap.com',
      'clpx.finance',
      'etherfuse.com',
    ]);

    const europeRes = await app.request('/v1/ramp/anchors?region=europe');
    expect(europeRes.status).toBe(200);
    const europeJson = (await europeRes.json()) as { anchors: Array<{ domain: string }> };
    expect(europeJson.anchors.map((a) => a.domain)).toEqual(['mykobo.co']);

    const globalRes = await app.request('/v1/ramp/anchors?region=global');
    expect(globalRes.status).toBe(200);
    const globalJson = (await globalRes.json()) as { anchors: Array<{ domain: string }> };
    expect(globalJson.anchors.map((a) => a.domain)).toEqual(['stellar.moneygram.com']);

    const badNetwork = await app.request('/v1/ramp/anchors?network=ethereum');
    expect(badNetwork.status).toBe(400);

    const badRegion = await app.request('/v1/ramp/anchors?region=mars');
    expect(badRegion.status).toBe(400);
  });

  test('discovers live SEP-1/SEP-24 anchor capabilities with SSRF protection', async () => {
    const seenUrls: string[] = [];
    const sampleToml = [
      'SIGNING_KEY="GDUKMGUGDZQK6YHYA5Z6AY2G4XDSZPSZ3SW5UN3ARVMO6QSRDWP5YLEX"',
      'WEB_AUTH_ENDPOINT="https://testanchor.stellar.org/auth"',
      'WEB_AUTH_FOR_CONTRACTS_ENDPOINT="https://testanchor.stellar.org/sep45"',
      'TRANSFER_SERVER_SEP0024="https://testanchor.stellar.org/sep24"',
      '[[CURRENCIES]]',
      'code="USDC"',
      'issuer="GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5"',
      'is_asset_anchored=true',
    ].join('\n');

    const mockFetch = makeFetch(async (input) => {
      const url =
        typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      seenUrls.push(url);
      if (url === 'https://testanchor.stellar.org/.well-known/stellar.toml') {
        return new Response(sampleToml, {
          status: 200,
          headers: { 'content-type': 'text/plain' },
        });
      }
      if (url === 'https://testanchor.stellar.org/sep24/info') {
        return new Response(
          JSON.stringify({
            deposit: {
              USDC: { enabled: true, min_amount: 5, max_amount: 10000, fee_fixed: 0 },
            },
            withdraw: {
              USDC: { enabled: true, min_amount: 5, max_amount: 5000, fee_percent: 0.5 },
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      return new Response('not found', { status: 404 });
    });

    const app = createRampApp({ fetchImpl: mockFetch });

    const ssrfRes = await app.request('/v1/ramp/anchors/discover', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ domain: '169.254.169.254' }),
    });
    expect(ssrfRes.status).toBe(400);
    const ssrfJson = (await ssrfRes.json()) as { ok: boolean; error: string };
    expect(ssrfJson.ok).toBe(false);
    expect(ssrfJson.error).toContain('SECURITY_BLOCK');
    expect(seenUrls).toHaveLength(0);

    const discoverRes = await app.request('/v1/ramp/anchors/discover', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ domain: 'testanchor.stellar.org' }),
    });
    expect(discoverRes.status).toBe(200);
    const discoverJson = (await discoverRes.json()) as {
      ok: boolean;
      anchor: {
        domain: string;
        transferServerSep24: string;
        webAuthEndpoint: string;
        webAuthForContractsEndpoint: string;
        capabilities: { sep10: boolean; sep24: boolean; sep45: boolean };
        currencies: Array<{ code: string }>;
        sep24Info: { deposit: Record<string, { enabled: boolean; minAmount?: number }> };
      };
    };
    expect(discoverJson.ok).toBe(true);
    expect(discoverJson.anchor.domain).toBe('testanchor.stellar.org');
    expect(discoverJson.anchor.capabilities).toMatchObject({
      sep10: true,
      sep24: true,
      sep45: true,
    });
    expect(discoverJson.anchor.sep24Info.deposit['USDC']?.minAmount).toBe(5);
    expect(seenUrls).toEqual([
      'https://testanchor.stellar.org/.well-known/stellar.toml',
      'https://testanchor.stellar.org/sep24/info',
    ]);
  });

  test('starts and persists SEP-24 interactive sessions for auth_required and authenticated flows', async () => {
    const store = createMemoryHarnessStore();
    const stellarAccount = 'CA66Q2WFBND6V4UEB7RD4SAXSVIWMD6RA4X3U32ELVFGXV5PJK4T4VSZ';
    const nowSec = 1_760_007_000;
    const seenAuthHeaders: Array<string | null> = [];

    await store.upsertCustomerWallet({
      customerId: 'cust_anchor_wallet',
      workspaceId: 'ws_anchor_ec',
      whatsappUserId: 'wa_593999000111',
      displayName: 'Mateo Silva',
      stellarNetwork: 'stellar-testnet',
      stellarAddress: stellarAccount,
      stellarDeployed: true,
      arcNetwork: 'arc-testnet',
      arcAddress: '0x1111111111111111111111111111111111111111',
      arcDeployed: false,
      passkeyCredentialId: 'cred_anchor_1',
      passkeyPublicKeySpki: 'spki_anchor_1',
      passkeyRpId: 'stellar-whatsapp.example',
      passkeyCounter: 1,
      holdings: [],
      locale: 'es-EC',
      onchainPolicy: {},
    });

    const sampleToml = [
      'SIGNING_KEY="GDUKMGUGDZQK6YHYA5Z6AY2G4XDSZPSZ3SW5UN3ARVMO6QSRDWP5YLEX"',
      'WEB_AUTH_ENDPOINT="https://testanchor.stellar.org/auth"',
      'WEB_AUTH_FOR_CONTRACTS_ENDPOINT="https://testanchor.stellar.org/sep45"',
      'TRANSFER_SERVER_SEP0024="https://testanchor.stellar.org/sep24"',
    ].join('\n');

    const mockFetch = makeFetch(async (input, init) => {
      const url =
        typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url === 'https://testanchor.stellar.org/.well-known/stellar.toml') {
        return new Response(sampleToml, {
          status: 200,
          headers: { 'content-type': 'text/plain' },
        });
      }
      if (url === 'https://testanchor.stellar.org/sep24/info') {
        return new Response(
          JSON.stringify({ deposit: { USDC: { enabled: true } }, withdraw: {} }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (url === 'https://testanchor.stellar.org/sep24/transactions/deposit/interactive') {
        seenAuthHeaders.push(new Headers(init?.headers).get('authorization'));
        return new Response(
          JSON.stringify({
            type: 'interactive_customer_info_needed',
            url: 'https://testanchor.stellar.org/sep24/interactive?transaction_id=tx_sep24_1',
            id: 'tx_sep24_1',
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      return new Response('not found', { status: 404 });
    });

    const app = createRampApp({
      store,
      fetchImpl: mockFetch,
      now: () => new Date(nowSec * 1000),
    });

    const missingAccountRes = await app.request('/v1/ramp/anchors/sep24/session', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        customerId: 'cust_without_wallet',
        anchorDomain: 'testanchor.stellar.org',
        kind: 'deposit',
        assetCode: 'USDC',
      }),
    });
    expect(missingAccountRes.status).toBe(400);

    const authReqRes = await app.request('/v1/ramp/anchors/sep24/session', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        customerId: 'cust_anchor_wallet',
        anchorDomain: 'testanchor.stellar.org',
        kind: 'deposit',
        assetCode: 'USDC',
        amount: '125.50',
      }),
    });
    expect(authReqRes.status).toBe(201);
    const authReqJson = (await authReqRes.json()) as {
      ok: boolean;
      session: AnchorSessionRecord;
      sep24: { status: string; authRequired: boolean };
    };
    expect(authReqJson.sep24.status).toBe('auth_required');
    expect(authReqJson.session.amountCents).toBe(12_550);

    const readyRes = await app.request('/v1/ramp/anchors/sep24/session', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        customerId: 'cust_anchor_wallet',
        workspaceId: 'ws_custom_anchor',
        anchorDomain: 'testanchor.stellar.org',
        kind: 'deposit',
        assetCode: 'usdc',
        amount: '250.00',
        account: stellarAccount,
        authToken: 'sep10.jwt.token.fixture',
      }),
    });
    expect(readyRes.status).toBe(201);
    const readyJson = (await readyRes.json()) as {
      ok: boolean;
      session: AnchorSessionRecord;
      sep24: { status: string; transactionId?: string };
    };
    expect(readyJson.sep24.status).toBe('interactive_ready');
    expect(readyJson.session.externalTxId).toBe('tx_sep24_1');
    expect(seenAuthHeaders).toEqual(['Bearer sep10.jwt.token.fixture']);
    expect(await store.listAnchorSessions('cust_anchor_wallet')).toHaveLength(2);
  });
});
