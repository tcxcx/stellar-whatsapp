import { describe, expect, test } from 'bun:test';
import { type AnchorSessionRecord, createMemoryHarnessStore } from '@stellar-whatsapp/db';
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

  test('lists verified Stellar anchors with network and region filtering and exposes sep24AnchorsEnabled on /health', async () => {
    const app = createRampApp({
      mockCircleMint: true,
      mockBank: true,
      mockDidit: true,
      mockStableFx: true,
    });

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

    const mockFetch: typeof fetch = (async (input: RequestInfo | URL) => {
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
    }) as typeof fetch;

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
    expect(discoverJson.anchor.transferServerSep24).toBe('https://testanchor.stellar.org/sep24');
    expect(discoverJson.anchor.webAuthEndpoint).toBe('https://testanchor.stellar.org/auth');
    expect(discoverJson.anchor.webAuthForContractsEndpoint).toBe(
      'https://testanchor.stellar.org/sep45'
    );
    expect(discoverJson.anchor.capabilities).toMatchObject({
      sep10: true,
      sep24: true,
      sep45: true,
    });
    expect(discoverJson.anchor.currencies[0]?.code).toBe('USDC');
    expect(discoverJson.anchor.sep24Info.deposit['USDC']?.enabled).toBe(true);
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

    const mockFetch: typeof fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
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
    }) as typeof fetch;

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
    expect(await store.listAnchorSessions('cust_without_wallet')).toEqual([]);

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
      sep24: {
        ok: boolean;
        status: string;
        authRequired: boolean;
        webAuthEndpoint?: string;
        webAuthForContractsEndpoint?: string;
        interactiveUrl?: string;
      };
    };
    expect(authReqJson.ok).toBe(true);
    expect(authReqJson.sep24.ok).toBe(false);
    expect(authReqJson.sep24.status).toBe('auth_required');
    expect(authReqJson.sep24.authRequired).toBe(true);
    expect(authReqJson.sep24.webAuthEndpoint).toBe('https://testanchor.stellar.org/auth');
    expect(authReqJson.sep24.webAuthForContractsEndpoint).toBe(
      'https://testanchor.stellar.org/sep45'
    );
    expect(authReqJson.sep24.interactiveUrl).toBeUndefined();
    expect(authReqJson.session.workspaceId).toBe('ws_anchor_ec');
    expect(authReqJson.session.amountCents).toBe(12_550);
    expect(authReqJson.session.status).toBe('auth_required');
    expect(authReqJson.session.interactiveUrl).toBeNull();
    expect(authReqJson.session.externalTxId).toBeNull();

    const storedAuthReq = await store.getAnchorSession(authReqJson.session.id);
    expect(storedAuthReq).toEqual(authReqJson.session);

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
      sep24: {
        ok: boolean;
        status: string;
        authRequired: boolean;
        interactiveUrl?: string;
        transactionId?: string;
      };
    };
    expect(readyJson.ok).toBe(true);
    expect(readyJson.sep24.ok).toBe(true);
    expect(readyJson.sep24.status).toBe('interactive_ready');
    expect(readyJson.sep24.authRequired).toBe(false);
    expect(readyJson.sep24.interactiveUrl).toBe(
      'https://testanchor.stellar.org/sep24/interactive?transaction_id=tx_sep24_1'
    );
    expect(readyJson.sep24.transactionId).toBe('tx_sep24_1');
    expect(readyJson.session.workspaceId).toBe('ws_custom_anchor');
    expect(readyJson.session.assetCode).toBe('USDC');
    expect(readyJson.session.amountCents).toBe(25_000);
    expect(readyJson.session.status).toBe('interactive_ready');
    expect(readyJson.session.interactiveUrl).toBe(readyJson.sep24.interactiveUrl ?? null);
    expect(readyJson.session.externalTxId).toBe('tx_sep24_1');
    expect(seenAuthHeaders).toEqual(['Bearer sep10.jwt.token.fixture']);

    const allSessions = await store.listAnchorSessions('cust_anchor_wallet');
    expect(allSessions).toHaveLength(2);
  });
});
