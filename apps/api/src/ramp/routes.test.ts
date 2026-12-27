import { Keypair, StrKey } from '@stellar/stellar-sdk';
import { receiptLinks } from '../receipts';
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  type BeneficiaryRecord,
  createMemoryHarnessStore,
  type RemittanceSettlementRecord,
} from '@stellar-whatsapp/db';
import type { OfframpSettlementState } from '@stellar-whatsapp/intelligence';
import { Hono } from 'hono';
import { signDiditWebhookRaw, signDiditWebhookV2 } from '../didit';
import { createFxApp, type FxWorkerEnv } from '../fx/routes';
import { createSqliteHarnessStore } from '@stellar-whatsapp/db/sqlite';
import { rampConfig } from './provider';
import { quoteBindings, quoteFetch } from '../testing/cash';
import { StoredSettlementStateSchema } from './domain';
import { createRampApp, getRampHealthPayload, mountRampRoutes, type RampWorkerEnv } from './routes';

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
      moneyGramReady: boolean;
      sep24AnchorsEnabled: boolean;
    };
    expect(Object.keys(healthJson).sort()).toEqual([
      'corridors',
      'diditReady',
      'moneyGramReady',
      'ok',
      'sep24AnchorsEnabled',
      'service',
      'supportedCountries',
    ]);
    expect(healthJson).toEqual({
      ok: true,
      service: 'stellar-whatsapp-ramp',
      corridors: [],
      supportedCountries: [],
      diditReady: false,
      moneyGramReady: false,
      sep24AnchorsEnabled: false,
    });

    const configuredHealthRes = await app.fetch(new Request('http://localhost/health'), {
      DIDIT_API_KEY: 'didit_live_key',
      DIDIT_WORKFLOW_ID: 'wf_didit_ec',
      DIDIT_WEBHOOK_SECRET: 'test-secret',
    });
    expect(configuredHealthRes.status).toBe(200);
    expect(await configuredHealthRes.json()).toMatchObject({
      ok: true,
      diditReady: true,
      moneyGramReady: false,
      sep24AnchorsEnabled: false,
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
      missingEnvVars: ['DIDIT_API_KEY', 'DIDIT_WORKFLOW_ID', 'DIDIT_WEBHOOK_SECRET'],
    });

    const eurQuoteRes = await app.request('/v1/ramp/quote', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        sendAmountCents: 10_000,
        destinationCountry: 'EC',
        sendCurrency: 'EUR',
      }),
    });
    expect(eurQuoteRes.status).toBe(503);
    expect(await eurQuoteRes.json()).toMatchObject({
      ok: false,
      code: 'PROVIDER_NOT_CONFIGURED',
      provider: 'MONEYGRAM',
    });
  });

  test('keeps domain.ts and routes.ts free of removed non-crypto fiat providers', () => {
    const domainRaw = readFileSync(join(import.meta.dir, 'domain.ts'), 'utf8');
    const routesRaw = readFileSync(join(import.meta.dir, 'routes.ts'), 'utf8');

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
      ['domain.ts', domainRaw],
      ['routes.ts', routesRaw],
    ] as const) {
      for (const pattern of removedPatterns) {
        expect(pattern.test(source), `${label} must not match ${pattern}`).toBe(false);
      }
    }
  });

  test('cash estimates use live partner fees, caps and server FX without storing a settlement', async () => {
    const store = createMemoryHarnessStore();
    const now = new Date('2026-12-25T10:00:00Z');
    const app = createRampApp({ store, now: () => now, fetchImpl: quoteFetch() });
    const ask = (
      data: Record<string, unknown> = {},
      env: RampWorkerEnv = quoteBindings,
      host = app
    ) =>
      host.request(
        '/v1/ramp/quote',
        {
          method: 'POST',
          body: JSON.stringify({ sendAmountCents: 20_000, destinationCountry: 'EC', ...data }),
        },
        env
      );
    expect((await ask({ destinationCountry: undefined })).status).toBe(400);
    expect((await ask({}, {})).status).toBe(503);
    const usd = await ask();
    expect(usd.status).toBe(200);
    const { quote } = (await usd.json()) as { quote: { quoteId: string } };
    expect(quote).toMatchObject({
      mode: 'estimate',
      executable: false,
      provider: 'moneygram_ramps',
      corridor: 'US-EC',
      deliveryRail: 'cash_pickup',
      sendAmountCents: 20_000,
      feeCents: 125,
      receiveAmountCents: 19_875,
      expiresAt: '2026-12-25T10:01:30.000Z',
    });
    expect(await store.getRemittanceSettlement('qrow_' + quote.quoteId)).toBeNull();
    expect(await (await ask({ sendAmountCents: 215 })).json()).toMatchObject({
      quote: { feeCents: 45, receiveAmountCents: 170 },
    });
    expect(await (await ask({ sendAmountCents: 12_345 })).json()).toMatchObject({
      quote: { feeCents: 87, receiveAmountCents: 12_258 },
    });
    expect((await ask({ sendAmountCents: 150 })).status).toBe(422);
    expect((await ask({ sendAmountCents: 40_001 })).status).toBe(422);
    for (const data of [
      { sendAmountCents: 105.5 },
      { sendAmountCents: Number.MAX_SAFE_INTEGER },
      { destinationCountry: 'ZZ' },
      { liveFxRate: 17.5 },
      { corridor: 'EU-EC', sendCurrency: 'USD' },
    ]) {
      expect((await ask(data)).status).toBe(400);
    }
    for (const data of [
      { deliveryRail: 'bank_deposit' },
      { destinationCountry: 'MX' },
      { sendCurrency: 'EUR' },
    ]) {
      expect((await ask(data)).status).toBe(503);
    }
    for (const feeTerms of [
      {},
      { fee_percent: -1 },
      { fee_fixed: 'bad', fee_percent: 1 },
      { fee_percent: 101 },
      { enabled: false, fee_fixed: 0 },
    ]) {
      const failure = await ask(
        {},
        quoteBindings,
        createRampApp({ fetchImpl: quoteFetch(feeTerms) })
      );
      expect(failure.status).toBeGreaterThanOrEqual(500);
      expect(await failure.json()).not.toHaveProperty('quote');
    }
    const fxPayload = {
      fromAmount: '200.00',
      fromAsset: 'EURC',
      toAsset: 'USDC',
      toAmount: '217.007',
      rate: '1.085035',
      settlementNetwork: 'arc-testnet',
      expiresAt: '2026-12-25T10:00:30Z',
    };
    const euro = (override: Record<string, unknown> = {}) =>
      ask(
        { sendCurrency: 'EUR' },
        {
          ...quoteBindings,
          FX: { fetch: async () => Response.json({ ...fxPayload, ...override }) },
        }
      );
    const eur = await euro();
    expect(eur.status).toBe(200);
    expect(await eur.json()).toMatchObject({
      quote: {
        corridor: 'EU-EC',
        fxRate: '1.085035',
        feeCurrency: 'USD',
        feeCents: 134,
        receiveAmountCents: 21566,
        expiresAt: '2026-12-25T10:00:30.000Z',
      },
    });
    for (const badFx of [
      { rate: '1.08oops' },
      { rate: '1e11' },
      { fromAmount: '1.00' },
      { settlementNetwork: 'arc-mainnet' },
      { expiresAt: '2026-12-25T09:59:59Z' },
      { toAmount: '99999999999999999999999999.00' },
    ]) {
      expect((await euro(badFx)).status).toBe(502);
    }
  });

  test('serves configured cash corridors only and validates Ecuador cédula/RUC and Mexican CLABE on beneficiary CRUD', async () => {
    const store = createMemoryHarnessStore();
    const app = createRampApp({ store });
    expect(await (await app.request('/v1/corridors')).json()).toMatchObject({
      count: 0,
      corridors: [],
    });
    const configured = await app.request('/v1/corridors', {}, quoteBindings);
    expect(await configured.json()).toMatchObject({
      count: 2,
      corridors: [
        { countryCode: 'EC', deliveryRails: ['cash_pickup'] },
        { countryCode: 'SV', deliveryRails: ['cash_pickup'] },
      ],
    });
    expect(
      await (await app.request('/v1/corridors?countryCode=mx', {}, quoteBindings)).json()
    ).toMatchObject({ count: 0, corridors: [] });

    const badCorridorRes = await app.request('/v1/corridors?countryCode=ZZ');
    expect(badCorridorRes.status).toBe(400);
    expect(await badCorridorRes.json()).toMatchObject({ ok: false, code: 'UNSUPPORTED_CORRIDOR' });

    const missingCustomerListRes = await app.request('/v1/beneficiaries');
    expect(missingCustomerListRes.status).toBe(400);

    const badEcRes = await app.request('/v1/beneficiaries', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        workspaceId: 'ws_latam',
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
        workspaceId: 'ws_latam',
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
        workspaceId: 'ws_latam',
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
        workspaceId: 'ws_latam',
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
        workspaceId: 'ws_latam',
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

  test('Didit accepts only the configured callback and races never replace a completed verification', async () => {
    for (const store of [createMemoryHarnessStore(), createSqliteHarnessStore()]) {
      const env: RampWorkerEnv = {
        DIDIT_API_KEY: 'didit_test',
        DIDIT_WEBHOOK_SECRET: 'webhook_secret',
        DIDIT_WORKFLOW_ID: 'wf',
        DIDIT_CALLBACK_URL: 'https://pasillo.example/verified',
      };
      const app = new Hono<{ Bindings: RampWorkerEnv }>();
      let calls = 0;
      const customerId = 'didit-customer';
      const start = mountRampRoutes(app, {
        store,
        fetchImpl: makeFetch(async (_req, options) => {
          calls++;
          expect(JSON.parse(String(options?.body))).toMatchObject({
            callback: env.DIDIT_CALLBACK_URL,
            vendor_data: 'pasillo:' + customerId,
          });
          if (calls === 2)
            await store.upsertCustomerCompliance({
              customerId,
              diditSessionId: 's1',
              kycStatus: 'approved',
            });
          return Response.json({
            session_id: 's' + calls,
            status: 'Not Started',
            url: 'https://verify.didit.me/s/' + calls,
          });
        }),
      }).startKycSession;
      const post = (data: Record<string, unknown>) =>
        app.request(
          '/v1/kyc/didit/session',
          { method: 'POST', body: JSON.stringify({ customerId, ...data }) },
          env
        );
      expect((await post({ callbackUrl: 'https://untrusted.example/' })).status).toBe(400);
      expect(calls).toBe(0);
      expect(await start({ customerId, countryCode: 'EC' }, env)).toMatchObject({
        sessionId: 's1',
      });
      expect((await post({})).status).toBe(409);
      expect(await store.getCustomerCompliance(customerId)).toMatchObject({
        diditSessionId: 's1',
        kycStatus: 'approved',
      });
      await expect(start({ customerId }, env)).rejects.toMatchObject({ status: 409 });
      expect(calls).toBe(2);
    }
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
      DIDIT_CALLBACK_URL: 'https://pasillo.example/kyc/done',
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
      session: { sessionId: string; vendorData: string };
    };
    expect(session.sessionId).toBe('didit_live_sess_1');

    const kycWebhookBody = {
      session_id: session.sessionId,
      webhook_type: 'status.updated',
      timestamp: nowSec,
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
    async function signed(body: Record<string, unknown>) {
      const sig = await signDiditWebhookV2({ body, secret: webhookSecret });
      return app.request(
        '/v1/kyc/didit/webhook',
        {
          method: 'POST',
          headers: {
            'x-signature-v2': sig,
            'x-timestamp': String(nowSec),
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(body),
        },
        liveEnv
      );
    }
    expect((await signed({ ...kycWebhookBody, session_id: 'different' })).status).toBe(409);
    expect((await signed({ ...kycWebhookBody, vendor_data: 'pasillo:cust_unknown' })).status).toBe(
      409
    );
    expect((await signed({ ...kycWebhookBody, vendor_data: 'cust_quito_1' })).status).toBe(409);
    expect((await signed({ ...kycWebhookBody, timestamp: nowSec - 301 })).status).toBe(401);
    expect((await signed({ ...kycWebhookBody, workflow_id: 'unrelated' })).status).toBe(409);
    expect(await store.getCustomerCompliance('cust_unknown')).toBeNull();
    expect((await store.getCustomerCompliance('cust_quito_1'))?.kycStatus).toBe('not_started');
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
    expect((await signed(JSON.parse(txRawBody))).status).toBe(409);
    await store.upsertCustomerCompliance({
      customerId: 'cust_quito_1',
      lastTransactionId: 'tx_didit_mon_1',
      lastTransactionStatus: 'APPROVED',
      updatedAt: new Date(nowSec * 1000).toISOString(),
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
    expect((await signed(JSON.parse(alertRawBody))).status).toBe(409);
    await store.upsertCustomerWallet({
      customerId: 'cust_quito_1',
      workspaceId: 'ws_ec',
      whatsappUserId: null,
      displayName: null,
      stellarNetwork: 'stellar-testnet',
      stellarAddress: JSON.parse(alertRawBody).wallet_address,
      stellarDeployed: true,
      arcNetwork: 'arc-testnet',
      arcAddress: '',
      arcDeployed: false,
      passkeyCredentialId: 'cred',
      passkeyPublicKeySpki: 'spki',
      passkeyRpId: 'example.org',
      passkeyCounter: 0,
      holdings: [],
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
      anchorDomain: 'mgxanchor.moneygram.com',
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
    expect(pendingSvgRes.status).toBe(404);
  });

  test('manages referral lifecycle and renders binary PNG and SVG receipts embedding sender referral code', async () => {
    const store = createMemoryHarnessStore();
    const nowIso = '2026-04-12T18:30:00.000Z';
    const app = createRampApp({
      store,
      now: () => new Date(nowIso),
    });

    for (const [index, customerId] of ['cust_sender_ref', 'cust_friend_1'].entries()) {
      await store.upsertCustomerWallet({
        customerId,
        workspaceId: 'ws_demo_stellar',
        whatsappUserId: '1555020560' + index,
        displayName: customerId,
        stellarNetwork: 'stellar-testnet',
        stellarAddress: 'C' + String(index).repeat(55),
        stellarDeployed: true,
        arcNetwork: 'arc-testnet',
        arcAddress: '',
        arcDeployed: false,
        passkeyCredentialId: 'referral_' + index,
        passkeyPublicKeySpki: 'fixture',
        passkeyRpId: 'pasillo.example',
        passkeyCounter: 0,
        holdings: [],
      });
    }
    const refRes = await app.request('/v1/referrals/cust_sender_ref?workspaceId=ws_demo_stellar');
    expect(refRes.status).toBe(200);
    const refJson = (await refRes.json()) as {
      ok: boolean;
      referralCode: string;
      referrals: Array<{ status: string }>;
      summary: { totalReferrals: number; qualifiedCount: number; totalRewardCents: number };
    };
    expect(refJson.ok).toBe(true);
    expect(refJson.referralCode).toStartWith('INV-');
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

    const configReward = { REFERRAL_REWARD_CENTS: '650' };
    const qualify = (id: string, env: Record<string, string> = configReward, extra: object = {}) =>
      app.request(
        '/v1/referrals/qualify',
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ referredCustomerId: 'cust_friend_1', settlementId: id, ...extra }),
        },
        env
      );
    expect((await qualify(settlement.settlementId, {})).status).toBe(503);
    expect(
      (await qualify(settlement.settlementId, configReward, { rewardCents: 9_999 })).status
    ).toBe(400);
    expect((await qualify(settlement.settlementId)).status).toBe(404);
    const friendPayment = await store.saveRemittanceSettlement({
      ...settlement,
      customerId: 'cust_friend_1',
      beneficiaryId: null,
      settlementId: 'settlement_by_recipient',
      referenceCode: 'PASILLO-INVITEE',
      idempotencyKey: 'recipient_payment',
      walletTxHash: 'c'.repeat(64),
      status: 'submitted',
    });
    expect((await qualify(friendPayment.settlementId)).status).toBe(409);
    await store.updateRemittanceSettlement(friendPayment.settlementId, {
      status: 'paid',
      updatedAt: nowIso,
    });
    for (const attempt of [
      await qualify(friendPayment.settlementId),
      await qualify(friendPayment.settlementId),
    ]) {
      expect(attempt.status).toBe(200);
      expect(await attempt.json()).toMatchObject({
        ok: true,
        referral: {
          status: 'qualified',
          rewardCents: 650,
          qualifyingSettlementId: friendPayment.settlementId,
        },
      });
    }

    const config = { APPROVAL_CONTINUATION_SECRET: crypto.randomUUID() };
    const links = await receiptLinks(
      settlement,
      config.APPROVAL_CONTINUATION_SECRET,
      new Date(nowIso)
    );
    const pngRes = await app.request(links.receiptPngUrl, {}, config);
    expect(pngRes.status).toBe(200);
    expect(pngRes.headers.get('content-type')).toBe('image/png');
    const pngBytes = new Uint8Array(await pngRes.arrayBuffer());
    expect(pngBytes.length).toBeGreaterThan(500);
    expect(Array.from(pngBytes.slice(0, 8))).toEqual([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    ]);

    const svgRes = await app.request(links.receiptSvgUrl, {}, config);
    expect(svgRes.status).toBe(200);
    expect(svgRes.headers.get('content-type')).toContain('image/svg+xml');
    const svgText = await svgRes.text();
    expect(svgText).toContain('<svg');
    expect(svgText).toContain('PASILLO-RCPT0001');
    expect(svgText).toContain('Lucía Paredes');
    expect(svgText).toContain('****4712');
    expect(svgText).not.toContain('2201984712');
    expect(svgText).toContain('INV-');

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
    expect(allJson.count).toBe(7);
    expect(allJson.anchors.map((a) => a.domain)).toEqual([
      'testanchor.stellar.org',
      'extmgxanchor.moneygram.com',
      'mgxanchor.moneygram.com',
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
    expect(testnetJson.count).toBe(2);
    expect(testnetJson.anchors.map((a) => a.domain)).toEqual([
      'testanchor.stellar.org',
      'extmgxanchor.moneygram.com',
    ]);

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
    expect(globalJson.anchors.map((a) => a.domain)).toEqual(['mgxanchor.moneygram.com']);

    const badNetwork = await app.request('/v1/ramp/anchors?network=ethereum');
    expect(badNetwork.status).toBe(400);

    const badRegion = await app.request('/v1/ramp/anchors?region=mars');
    expect(badRegion.status).toBe(400);
  });

  test('discovers live SEP-1/SEP-24 anchor capabilities with SSRF protection', async () => {
    const seenUrls: string[] = [];
    const sampleToml = [
      'SIGNING_KEY="' + Keypair.random().publicKey() + '"',
      'WEB_AUTH_CONTRACT_ID="' +
        StrKey.encodeContract(crypto.getRandomValues(new Uint8Array(32))) +
        '"',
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

  test('SEP-24 rejects external account and token overrides before contacting a provider', async () => {
    const app = createRampApp({
      fetchImpl: makeFetch(async () => {
        throw Error('Unexpected request');
      }),
    });
    const data = {
      customerId: 'cust_1',
      anchorDomain: 'testanchor.stellar.org',
      kind: 'deposit',
      amount: '100.00',
      assetCode: 'USDC',
    };
    const start = (body: Record<string, unknown>) =>
      app.request('/v1/ramp/anchors/sep24/session', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
    expect((await start({ ...data, authToken: 'user-provided' })).status).toBe(400);
    expect((await start({ ...data, account: 'user-provided' })).status).toBe(400);
    expect((await start(data)).status).toBe(503);
  });

  test('mountRampRoutes skips shared routes for unified Worker and calls FX in-process via fxApp or resolveLiveFxRate', async () => {
    interface UnifiedEnv extends RampWorkerEnv, FxWorkerEnv {}
    interface UnifiedVars {
      readonly traceId: string;
    }

    const store = createMemoryHarnessStore();
    const nowMs = 1_760_008_000_000;
    const now = () => new Date(nowMs);
    const fxApp = createFxApp({
      chainId: 5042002,
      dexApiUrl: 'https://dex.arc.test',
      now,
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            quoteId: 'sfx_q_inproc_1',
            toAmount: '218.00',
            minAmountOut: '216.91',
            rate: '1.090000',
            feeAmount: '0.30',
            expiresAt: new Date(nowMs + 60_000).toISOString(),
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        ),
    });

    const host = new Hono<{ Bindings: UnifiedEnv; Variables: UnifiedVars }>();
    host.get('/health', (c) =>
      c.json({ ok: true, service: 'unified-api', ramp: getRampHealthPayload(c.env) })
    );
    host.get('/v1/receipts/:receiptFile', (c) =>
      c.json({ ok: true, owner: 'unified-api', file: c.req.param('receiptFile') })
    );

    mountRampRoutes(host, {
      store,
      fxApp,
      fetchImpl: quoteFetch(),
      now,
      skipSharedRoutes: true,
    });

    const healthRes = await host.fetch(new Request('http://localhost/health'), {
      DIDIT_API_KEY: 'didit_k',
      DIDIT_WORKFLOW_ID: 'wf_k',
      DIDIT_WEBHOOK_SECRET: 'test-secret',
    });
    expect(healthRes.status).toBe(200);
    expect(await healthRes.json()).toMatchObject({
      ok: true,
      service: 'unified-api',
      ramp: {
        ok: true,
        service: 'stellar-whatsapp-ramp',
        diditReady: true,
        moneyGramReady: false,
        sep24AnchorsEnabled: false,
      },
    });

    const sharedReceiptRes = await host.request('/v1/receipts/TEST-1.png');
    expect(sharedReceiptRes.status).toBe(200);
    expect(await sharedReceiptRes.json()).toEqual({
      ok: true,
      owner: 'unified-api',
      file: 'TEST-1.png',
    });

    const inProcEurRes = await host.fetch(
      new Request('http://localhost/v1/ramp/quote', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          sendAmountCents: 20_000,
          sendCurrency: 'EUR',
          destinationCountry: 'EC',
          customerId: 'cust_inproc_1',
        }),
      }),
      { ...quoteBindings, STABLEFX_HMAC_SECRET: 'inproc-hmac-secret-32-chars-minimum!' }
    );
    expect(inProcEurRes.status).toBe(200);
    expect(await inProcEurRes.json()).toMatchObject({
      ok: true,
      quote: {
        corridor: 'EU-EC',
        fxRate: '1.090000',
        requiresStableFx: true,
      },
    });

    const unconfiguredDiditRes = await host.request('/v1/kyc/didit/session', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ customerId: 'cust_inproc_1' }),
    });
    expect(unconfiguredDiditRes.status).toBe(503);
    expect(await unconfiguredDiditRes.json()).toMatchObject({
      ok: false,
      code: 'PROVIDER_NOT_CONFIGURED',
      provider: 'DIDIT_KYC',
    });

    const callbackHost = new Hono<{ Bindings: RampWorkerEnv }>();
    mountRampRoutes(callbackHost, {
      store,
      now,
      fetchImpl: quoteFetch(),
      resolveLiveFxRate: async () => ({
        fromAmount: '100.00',
        fromAsset: 'EURC',
        toAsset: 'USDC',
        toAmount: '110.50',
        rate: '1.105000',
        settlementNetwork: 'arc-testnet',
        expiresAt: new Date(nowMs + 30_000).toISOString(),
      }),
    });
    const callbackRes = await callbackHost.request(
      '/v1/ramp/quote',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          sendAmountCents: 10_000,
          destinationCountry: 'EC',
          sendCurrency: 'EUR',
        }),
      },
      quoteBindings
    );
    expect(callbackRes.status).toBe(200);
    expect(await callbackRes.json()).toMatchObject({
      ok: true,
      quote: { corridor: 'EU-EC', fxRate: '1.105000' },
    });
  });

  test('does not accept a user-supplied bearer for MoneyGram receipts', async () => {
    const app = createRampApp({
      fetchImpl: makeFetch(async () => {
        throw Error('Unexpected request');
      }),
    });
    expect((await app.request('/v1/ramp/moneygram/transactions/ext_id?authToken=abc')).status).toBe(
      400
    );
    expect(
      (
        await app.request('/v1/ramp/moneygram/transactions/ext_id', {
          headers: { authorization: 'Bearer abc' },
        })
      ).status
    ).toBe(400);
  });
});

test('cash routes only advertise delivery to a canonical callback origin', () => {
  const origin = quoteBindings.RAMP_CALLBACK_ORIGIN;
  for (const callback of [origin, origin + '/'])
    expect(rampConfig({ ...quoteBindings, RAMP_CALLBACK_ORIGIN: callback }).moneyGramReady).toBe(
      true
    );
  for (const callback of [
    origin + '/pay',
    origin + '?id=1',
    origin + '#hash',
    'https://internal',
    'https://1.1.1.1',
    'https://account@example.org',
    'https://example.org./',
  ])
    expect(rampConfig({ ...quoteBindings, RAMP_CALLBACK_ORIGIN: callback }).moneyGramReady).toBe(
      false
    );
});
