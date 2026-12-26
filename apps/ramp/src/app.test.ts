import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  type AnchorSessionRecord,
  type BeneficiaryRecord,
  createMemoryHarnessStore,
  type RemittanceSettlementRecord,
} from '@stellar-whatsapp/db';
import { signDiditWebhookRaw, signDiditWebhookV2 } from '@stellar-whatsapp/didit';
import type { OfframpSettlementState } from '@stellar-whatsapp/ramp-core';
import { createRampApp, type RampWorkerEnv } from './app';
import { extractStoredQuote, StoredSettlementStateSchema } from './domain';

const VALID_EC_CEDULA_1 = '1719843219';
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
  test('reports Stellar-native readiness on /health, returns 404 on deleted fiat routes, and fails closed with 503 when Didit or FX credentials are missing', async () => {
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
      service: string;
      corridors: string[];
      supportedCountries: string[];
      diditReady: boolean;
      sep24AnchorsEnabled: boolean;
    };
    expect(Object.keys(healthJson).sort()).toEqual([
      'corridors',
      'diditReady',
      'ok',
      'sep24AnchorsEnabled',
      'service',
      'supportedCountries',
    ]);
    expect(healthJson).toEqual({
      ok: true,
      service: 'stellar-whatsapp-ramp',
      corridors: ['US-EC', 'EU-EC', 'EC-EC'],
      supportedCountries: ['EC', 'MX', 'CO', 'BR', 'GT', 'HN', 'SV', 'DO', 'NI', 'PE', 'CR'],
      diditReady: false,
      sep24AnchorsEnabled: true,
    });

    const configuredHealthRes = await app.fetch(new Request('http://localhost/health'), {
      DIDIT_API_KEY: 'didit_live_key',
      DIDIT_WORKFLOW_ID: 'wf_didit_ec',
    });
    expect(configuredHealthRes.status).toBe(200);
    expect(await configuredHealthRes.json()).toMatchObject({
      ok: true,
      diditReady: true,
      sep24AnchorsEnabled: true,
    });

    const deletedRoutes: ReadonlyArray<{ readonly method: string; readonly path: string }> = [
      { method: 'POST', path: '/v1/customers/bank-accounts' },
      { method: 'POST', path: '/v1/settle/offramp' },
      { method: 'POST', path: '/v1/topups/detect-operator' },
      { method: 'POST', path: '/v1/topups/execute' },
      { method: 'GET', path: '/v1/billers?countryCode=EC' },
      { method: 'POST', path: '/v1/bills/pay' },
      { method: 'POST', path: '/v1/onramp/card-session' },
    ];
    for (const route of deletedRoutes) {
      const res = await app.request(route.path, { method: route.method });
      expect(res.status).toBe(404);
    }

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
  });

  test('keeps wrangler.jsonc, domain.ts, and app.ts free of removed non-crypto fiat providers', () => {
    const rampRoot = join(import.meta.dir, '..');
    const wranglerRaw = readFileSync(join(rampRoot, 'wrangler.jsonc'), 'utf8');
    const domainRaw = readFileSync(join(rampRoot, 'src', 'domain.ts'), 'utf8');
    const appRaw = readFileSync(join(rampRoot, 'src', 'app.ts'), 'utf8');

    const wranglerJson = JSON.parse(wranglerRaw.replace(/,\s*([}\]])/g, '$1')) as {
      vars: Record<string, string>;
      d1_databases: Array<{ binding: string }>;
      services: Array<{ binding: string; service: string }>;
    };
    expect(Object.keys(wranglerJson.vars).sort()).toEqual([
      'DIDIT_MOCK',
      'ENVIRONMENT',
      'STABLEFX_MOCK',
    ]);
    expect(wranglerJson.vars['DIDIT_MOCK']).toBe('false');
    expect(wranglerJson.vars['STABLEFX_MOCK']).toBe('false');
    expect(wranglerJson.d1_databases.map((db) => db.binding)).toEqual(['DB']);
    expect(wranglerJson.services).toEqual([{ binding: 'FX', service: 'stellar-whatsapp-fx' }]);

    const removedPatterns = [
      ['circle', '[_\\s-]?mint'],
      ['produ', 'banco'],
      ['pich', 'incha'],
      ['relo', 'adly'],
      ['str', 'ipe'],
      ['coin', 'base'],
      ['bank', '_mock'],
      ['bank', '_payout_pending'],
      ['service', '_orders'],
    ].map(([a, b]) => new RegExp(`${a}${b}`, 'i'));

    for (const [label, source] of [
      ['wrangler.jsonc', wranglerRaw],
      ['domain.ts', domainRaw],
      ['app.ts', appRaw],
    ] as const) {
      for (const pattern of removedPatterns) {
        expect(pattern.test(source), `${label} must not match ${pattern}`).toBe(false);
      }
    }
  });

  test('quotes USD, EUR via FX service binding, and LATAM corridors and persists quotes durably', async () => {
    const store = createMemoryHarnessStore();
    const nowSec = 1_760_002_000;
    const app = createRampApp({
      store,
      now: () => new Date(nowSec * 1000),
    });

    const usdQuoteRes = await app.request('/v1/ramp/quote', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        sendAmountCents: 20_000,
        sendCurrency: 'USD',
        customerId: 'cust_quito_1',
      }),
    });
    expect(usdQuoteRes.status).toBe(200);
    const { quote: usdQuote } = (await usdQuoteRes.json()) as {
      quote: {
        quoteId: string;
        corridor: string;
        feeCents: number;
        receiveAmountCents: number;
        requiresStableFx: boolean;
      };
    };
    expect(usdQuote.corridor).toBe('US-EC');
    expect(usdQuote.feeCents).toBe(80);
    expect(usdQuote.receiveAmountCents).toBe(19_920);
    expect(usdQuote.requiresStableFx).toBe(false);

    const storedQuoteRow = await store.getRemittanceSettlement(`qrow_${usdQuote.quoteId}`);
    expect(storedQuoteRow).not.toBeNull();
    expect(storedQuoteRow ? extractStoredQuote(storedQuoteRow)?.quoteId : null).toBe(
      usdQuote.quoteId
    );

    const fxEnv: RampWorkerEnv = {
      FX: {
        fetch: async () =>
          new Response(JSON.stringify({ rate: '1.085000' }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }),
      },
    };
    const eurQuoteRes = await app.fetch(
      new Request('http://localhost/v1/ramp/quote', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          sendAmountCents: 20_000,
          sendCurrency: 'EUR',
          customerId: 'cust_quito_1',
        }),
      }),
      fxEnv
    );
    expect(eurQuoteRes.status).toBe(200);
    const { quote: eurQuote } = (await eurQuoteRes.json()) as {
      quote: {
        corridor: string;
        fxRate: string;
        feeCents: number;
        receiveAmountCents: number;
        requiresStableFx: boolean;
      };
    };
    expect(eurQuote.corridor).toBe('EU-EC');
    expect(eurQuote.fxRate).toBe('1.085000');
    expect(eurQuote.feeCents).toBe(130);
    expect(eurQuote.receiveAmountCents).toBe(Math.round((20_000 - 130) * 1.085));
    expect(eurQuote.requiresStableFx).toBe(true);

    const missingFxRes = await app.request('/v1/ramp/quote', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        sendAmountCents: 10_000,
        sendCurrency: 'USD',
        destinationCountry: 'MX',
      }),
    });
    expect(missingFxRes.status).toBe(400);
    expect(await missingFxRes.json()).toMatchObject({ ok: false, code: 'LIVE_FX_RATE_REQUIRED' });

    const unsupportedCountryRes = await app.request('/v1/ramp/quote', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        sendAmountCents: 10_000,
        sendCurrency: 'USD',
        destinationCountry: 'ZZ',
      }),
    });
    expect(unsupportedCountryRes.status).toBe(400);
    expect(await unsupportedCountryRes.json()).toMatchObject({
      ok: false,
      code: 'UNSUPPORTED_CORRIDOR',
    });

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
  });

  test('serves corridor catalog with crypto-native modes and validates Ecuador cédula/RUC and Mexican CLABE on beneficiary CRUD', async () => {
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
        settlementMode: string;
        anchorDomains: string[];
        supportedBanksOrWallets: string[];
      }>;
    };
    expect(corridorsJson.ok).toBe(true);
    expect(corridorsJson.count).toBe(11);
    for (const corridor of corridorsJson.corridors) {
      expect(['stellar_usdc_1to1', 'stellar_sep24_anchor', 'arc_fx_bridge']).toContain(
        corridor.settlementMode
      );
    }

    const ecCorridor = corridorsJson.corridors.find((c) => c.countryCode === 'EC');
    expect(ecCorridor?.settlementMode).toBe('stellar_usdc_1to1');
    expect(ecCorridor?.supportedBanksOrWallets).toEqual([
      'Stellar USDC Wallet',
      'MoneyGram Access',
      'Deuna',
      'MYKOBO SEP-24',
    ]);

    const mxCorridorRes = await app.request('/v1/corridors?countryCode=mx');
    expect(mxCorridorRes.status).toBe(200);
    const mxCorridorJson = (await mxCorridorRes.json()) as {
      count: number;
      corridors: Array<{ countryCode: string; receiveCurrency: string }>;
    };
    expect(mxCorridorJson.count).toBe(1);
    expect(mxCorridorJson.corridors[0]?.receiveCurrency).toBe('MXN');

    const badCorridorRes = await app.request('/v1/corridors?countryCode=ZZ');
    expect(badCorridorRes.status).toBe(400);
    expect(await badCorridorRes.json()).toMatchObject({ ok: false, code: 'UNSUPPORTED_CORRIDOR' });

    const missingCustomerListRes = await app.request('/v1/beneficiaries');
    expect(missingCustomerListRes.status).toBe(400);

    const badEcRes = await app.request('/v1/beneficiaries', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        customerId: 'cust_latam_1',
        fullName: 'Juan Pérez',
        countryCode: 'EC',
        deliveryRail: 'bank_deposit',
        bankCode: 'stellar_usdc',
        bankName: 'Stellar USDC Wallet',
        accountNumber: '2200112233',
        documentId: INVALID_EC_CEDULA,
      }),
    });
    expect(badEcRes.status).toBe(400);
    expect(await badEcRes.json()).toMatchObject({ ok: false, code: 'INVALID_ECUADOR_DOCUMENT' });

    const missingEcDocRes = await app.request('/v1/beneficiaries', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        customerId: 'cust_latam_1',
        fullName: 'Juan Pérez',
        countryCode: 'EC',
        deliveryRail: 'bank_deposit',
        bankName: 'Stellar USDC Wallet',
        accountNumber: '2200112233',
      }),
    });
    expect(missingEcDocRes.status).toBe(400);
    expect(await missingEcDocRes.json()).toMatchObject({
      ok: false,
      code: 'INVALID_ECUADOR_DOCUMENT',
    });

    const validEcRucRes = await app.request('/v1/beneficiaries', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        customerId: 'cust_latam_1',
        fullName: 'Juan Pérez',
        countryCode: 'EC',
        city: 'Guayaquil',
        deliveryRail: 'bank_deposit',
        bankCode: 'stellar_usdc',
        bankName: 'Stellar USDC Wallet',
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

  test('manages live Didit KYC sessions, v2/v3 webhooks, and /v1/compliance/:customerId persistence across restarts', async () => {
    const store = createMemoryHarnessStore();
    const webhookSecret = 'didit-ramp-secret-32-chars-minimum!!';
    const nowSec = 1_760_004_000;

    const liveFetch = makeFetch(async (input) => {
      const url =
        typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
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
      return new Response('not found', { status: 404 });
    });

    const liveEnv: RampWorkerEnv = {
      DIDIT_API_KEY: 'didit_live_key_1',
      DIDIT_WORKFLOW_ID: 'wf_didit_ec_1',
      DIDIT_WEBHOOK_SECRET: webhookSecret,
    };

    const app = createRampApp({
      store,
      fetchImpl: liveFetch,
      now: () => new Date(nowSec * 1000),
    });

    const initialComplianceRes = await app.request('/v1/compliance/cust_quito_1');
    expect(initialComplianceRes.status).toBe(200);
    expect(await initialComplianceRes.json()).toEqual({
      ok: true,
      compliance: { customerId: 'cust_quito_1', kycStatus: 'not_started' },
    });

    const kycSessionRes = await app.fetch(
      new Request('http://localhost/v1/kyc/didit/session', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          customerId: 'cust_quito_1',
          callbackUrl: 'https://pasillo.example/kyc/done',
        }),
      }),
      liveEnv
    );
    expect(kycSessionRes.status).toBe(201);
    const { session } = (await kycSessionRes.json()) as {
      session: { sessionId: string; vendorData: string; mock: boolean };
    };
    expect(session.sessionId).toBe('didit_live_sess_1');
    expect(session.mock).toBe(false);

    const kycWebhookBody = {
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
    const kycSig = await signDiditWebhookV2({ body: kycWebhookBody, secret: webhookSecret });
    const kycWebhookRes = await app.fetch(
      new Request('http://localhost/v1/kyc/didit/webhook', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-signature-v2': kycSig,
          'x-timestamp': String(nowSec),
        },
        body: JSON.stringify(kycWebhookBody),
      }),
      liveEnv
    );
    expect(kycWebhookRes.status).toBe(200);
    expect(await kycWebhookRes.json()).toMatchObject({ ok: true, kind: 'kyc_session' });

    const txRawBody = JSON.stringify({
      webhook_type: 'transaction.status.updated',
      txn_id: 'tx_didit_mon_1',
      status: 'IN_REVIEW',
      score: 64,
      vendor_data: 'pasillo:cust_quito_1',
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
    const txWebhookRes = await app.fetch(
      new Request('http://localhost/v1/kyc/didit/webhook', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-signature': txSig,
          'x-timestamp': String(nowSec),
        },
        body: txRawBody,
      }),
      liveEnv
    );
    expect(txWebhookRes.status).toBe(200);
    expect(await txWebhookRes.json()).toMatchObject({ ok: true, kind: 'transaction_monitoring' });

    const alertRawBody = JSON.stringify({
      webhook_type: 'wallet.alert.triggered',
      alert_id: 'alert_ec_42',
      vendor_data: 'pasillo:cust_quito_1',
      severity: 'HIGH',
      wallet_address: 'GDUKMGUGDZQK6YHYA5Z6AY2G4XDSZPSZ3SW5UN3ARVMO6QSRDWP5YLEX',
      timestamp: nowSec,
    });
    const alertSig = await signDiditWebhookRaw({ rawBody: alertRawBody, secret: webhookSecret });
    const alertRes = await app.fetch(
      new Request('http://localhost/v1/kyc/didit/webhook', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-signature': alertSig,
          'x-timestamp': String(nowSec),
        },
        body: alertRawBody,
      }),
      liveEnv
    );
    expect(alertRes.status).toBe(200);
    expect(await alertRes.json()).toMatchObject({ ok: true, kind: 'wallet_alert' });

    const tamperedRes = await app.fetch(
      new Request('http://localhost/v1/kyc/didit/webhook', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-signature': txSig,
          'x-timestamp': String(nowSec),
        },
        body: txRawBody.replace('IN_REVIEW', 'APPROVED'),
      }),
      liveEnv
    );
    expect(tamperedRes.status).toBe(401);

    const appAfterRestart = createRampApp({ store });
    const complianceRes = await appAfterRestart.request('/v1/compliance/cust_quito_1');
    expect(complianceRes.status).toBe(200);
    expect(await complianceRes.json()).toMatchObject({
      ok: true,
      compliance: {
        customerId: 'cust_quito_1',
        diditSessionId: 'didit_live_sess_1',
        kycStatus: 'approved',
        fullName: 'María Vera',
        documentNumber: VALID_EC_CEDULA_1,
        countryCode: 'EC',
        lastTransactionId: 'tx_didit_mon_1',
        lastTransactionStatus: 'IN_REVIEW',
        lastTransactionScore: 64,
        walletAlerts: [{ alertId: 'alert_ec_42', severity: 'HIGH' }],
      },
    });
  });

  test('serves Stellar-native settlements across /v1/settle/:id and /v1/settlements/* endpoints and validates OfframpSettlementState', async () => {
    const store = createMemoryHarnessStore();
    const nowIso = '2026-04-12T18:30:00.000Z';
    const app = createRampApp({ store, now: () => new Date(nowIso) });

    const paidState: OfframpSettlementState = {
      status: 'paid',
      quoteId: 'q_ec_paid_01',
      anchorDomain: 'stellar.moneygram.com',
      settlementReference: 'xlm_hash_paid_01',
      settledAt: nowIso,
    };
    const anchorPendingState: OfframpSettlementState = {
      status: 'anchor_pending',
      quoteId: 'q_ec_anchor_01',
      anchorDomain: 'mykobo.co',
      anchorReference: 'sep24_tx_01',
    };
    expect(StoredSettlementStateSchema.safeParse(paidState).success).toBe(true);
    expect(
      StoredSettlementStateSchema.safeParse({
        status: 'paid',
        quoteId: 'q_ec_direct_01',
        settlementReference: 'xlm_direct_hash_01',
        settledAt: nowIso,
      }).success
    ).toBe(true);
    expect(StoredSettlementStateSchema.safeParse(anchorPendingState).success).toBe(true);
    expect(
      StoredSettlementStateSchema.safeParse({
        status: 'legacy_bank_pending',
        quoteId: 'q_ec_bad',
      }).success
    ).toBe(false);

    await store.saveRemittanceSettlement({
      settlementId: 'qrow_quoted_only',
      workspaceId: 'ws_demo_stellar',
      customerId: 'cust_settle_1',
      quoteId: 'q_quoted_only',
      corridor: 'US-EC',
      deliveryRail: 'mobile_wallet',
      sendCurrency: 'USD',
      receiveCurrency: 'USD',
      sendAmountCents: 10_000,
      feeCents: 40,
      receiveAmountCents: 9_960,
      fxRate: '1.000000',
      idempotencyKey: 'quote:q_quoted_only',
      status: 'quoted',
      referenceCode: 'QTE-QUOTEDONLY',
      createdAt: nowIso,
      updatedAt: nowIso,
    });

    const paidSettlement = await store.saveRemittanceSettlement({
      settlementId: 'stl_xlm_01',
      workspaceId: 'ws_demo_stellar',
      customerId: 'cust_settle_1',
      quoteId: 'q_ec_paid_01',
      corridor: 'US-EC',
      deliveryRail: 'mobile_wallet',
      sendCurrency: 'USD',
      receiveCurrency: 'USD',
      sendAmountCents: 20_000,
      feeCents: 80,
      receiveAmountCents: 19_920,
      fxRate: '1.000000',
      sourceChain: 'XLM',
      walletTxHash: 'a'.repeat(64),
      idempotencyKey: 'idem_xlm_01',
      status: 'paid',
      referenceCode: 'PASILLO-XLM00001',
      providerName: 'MoneyGram Access',
      providerReference: 'xlm_hash_paid_01',
      receiptUrl: '/v1/receipts/PASILLO-XLM00001.png',
      metadata: {
        state: paidState,
        recipientDisplayName: 'Carlos Andrade',
        bankDisplayName: 'MoneyGram Access',
        destinationCity: 'Quito',
      },
      createdAt: nowIso,
      updatedAt: nowIso,
    });

    const pendingSettlement = await store.saveRemittanceSettlement({
      settlementId: 'stl_xlm_02',
      workspaceId: 'ws_demo_stellar',
      customerId: 'cust_settle_1',
      quoteId: 'q_ec_anchor_01',
      corridor: 'EU-EC',
      deliveryRail: 'cash_pickup',
      sendCurrency: 'EUR',
      receiveCurrency: 'USD',
      sendAmountCents: 15_000,
      feeCents: 98,
      receiveAmountCents: 16_169,
      fxRate: '1.085000',
      sourceChain: 'XLM',
      walletTxHash: 'b'.repeat(64),
      idempotencyKey: 'idem_xlm_02',
      status: 'anchor_pending',
      referenceCode: 'PASILLO-SEP24002',
      providerName: 'MYKOBO SEP-24',
      providerReference: 'sep24_tx_01',
      receiptUrl: '/v1/receipts/PASILLO-SEP24002.png',
      metadata: { state: anchorPendingState },
      createdAt: nowIso,
      updatedAt: nowIso,
    });

    const missingCustomerRes = await app.request('/v1/settlements');
    expect(missingCustomerRes.status).toBe(400);

    const listRes = await app.request('/v1/settlements?customerId=cust_settle_1');
    expect(listRes.status).toBe(200);
    const listJson = (await listRes.json()) as {
      ok: boolean;
      count: number;
      settlements: RemittanceSettlementRecord[];
    };
    expect(listJson.count).toBe(2);
    expect(listJson.settlements.map((s) => s.settlementId).sort()).toEqual([
      paidSettlement.settlementId,
      pendingSettlement.settlementId,
    ]);

    const filteredRes = await app.request(
      '/v1/settlements?customerId=cust_settle_1&status=anchor_pending&limit=10'
    );
    expect(filteredRes.status).toBe(200);
    const filteredJson = (await filteredRes.json()) as {
      count: number;
      settlements: RemittanceSettlementRecord[];
    };
    expect(filteredJson.count).toBe(1);
    expect(filteredJson.settlements[0]?.settlementId).toBe(pendingSettlement.settlementId);

    const byIdRes = await app.request(`/v1/settlements/${paidSettlement.settlementId}`);
    expect(byIdRes.status).toBe(200);
    expect(await byIdRes.json()).toMatchObject({
      ok: true,
      settlement: {
        settlementId: paidSettlement.settlementId,
        providerReference: 'xlm_hash_paid_01',
      },
    });

    const byLegacyRes = await app.request(`/v1/settle/${paidSettlement.settlementId}`);
    expect(byLegacyRes.status).toBe(200);
    expect(await byLegacyRes.json()).toMatchObject({
      ok: true,
      settlement: { settlementId: paidSettlement.settlementId },
      remittanceSettlement: { settlementId: paidSettlement.settlementId },
      state: paidState,
    });

    const byRefRes = await app.request(`/v1/settlements/reference/${paidSettlement.referenceCode}`);
    expect(byRefRes.status).toBe(200);
    expect(await byRefRes.json()).toMatchObject({
      ok: true,
      settlement: {
        settlementId: paidSettlement.settlementId,
        referenceCode: 'PASILLO-XLM00001',
      },
    });

    expect((await app.request('/v1/settle/qrow_quoted_only')).status).toBe(404);
    expect((await app.request('/v1/settlements/qrow_quoted_only')).status).toBe(404);
    expect((await app.request('/v1/settlements/reference/QTE-QUOTEDONLY')).status).toBe(404);

    const pendingSvgRes = await app.request('/v1/receipts/PASILLO-SEP24002.svg');
    expect(pendingSvgRes.status).toBe(200);
    expect(await pendingSvgRes.text()).toContain('PASILLO-SEP24002');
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

    const unknownClaim = await app.request('/v1/referrals/claim', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        code: 'FLX-NOPE0000',
        referredCustomerId: 'cust_friend_1',
      }),
    });
    expect(unknownClaim.status).toBe(404);
    expect(await unknownClaim.json()).toMatchObject({
      ok: false,
      code: 'REFERRAL_CODE_NOT_FOUND',
    });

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
      deliveryRail: 'mobile_wallet',
      walletProvider: 'Deuna',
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
      deliveryRail: 'mobile_wallet',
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
      providerName: 'MoneyGram Access',
      providerReference: 'MG-998877',
      receiptUrl: '/v1/receipts/PASILLO-RCPT0001.png',
      createdAt: nowIso,
      updatedAt: nowIso,
    });

    const unclaimableQualify = await app.request('/v1/referrals/qualify', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        referredCustomerId: 'cust_never_claimed',
        settlementId: settlement.settlementId,
        rewardCents: 500,
      }),
    });
    expect(unclaimableQualify.status).toBe(404);
    expect(await unclaimableQualify.json()).toMatchObject({
      ok: false,
      code: 'REFERRAL_NOT_CLAIMABLE',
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

  test('lists verified Stellar anchors with network and region filtering', async () => {
    const app = createRampApp();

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
