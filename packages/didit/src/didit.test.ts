import { describe, expect, test } from 'bun:test';
import {
  createDiditKycClient,
  diditVendorDataForCustomer,
  normalizeDiditStatus,
  normalizeDiditTransactionStatus,
  parseDiditWebhookEvent,
  signDiditWebhookRaw,
  signDiditWebhookV2,
  verifyDiditSignatureV2,
  verifyDiditWebhookSignature,
} from './index';

describe('@stellar-whatsapp/didit', () => {
  test('signs and verifies Didit v2 webhook payloads fail-closed on tamper or clock skew', async () => {
    const secret = 'didit-webhook-secret-32-bytes-minimum';
    const nowSec = 1_760_000_000;
    const payload = {
      status: 'Approved',
      session_id: 'sess_ec_001',
      vendor_data: diditVendorDataForCustomer('cust_ana'),
      decision: {
        id_verification: {
          full_name: 'Ana Lucia Paredes',
          document_number: '1719843210',
          issuing_state: 'EC',
        },
      },
    };

    const sig = await signDiditWebhookV2({ body: payload, secret });
    expect(
      await verifyDiditSignatureV2({
        body: payload,
        signature: sig,
        timestamp: String(nowSec - 15),
        secret,
        nowSeconds: nowSec,
      })
    ).toBe(true);

    expect(
      await verifyDiditSignatureV2({
        body: { ...payload, status: 'Declined' },
        signature: sig,
        timestamp: String(nowSec - 15),
        secret,
        nowSeconds: nowSec,
      })
    ).toBe(false);

    expect(
      await verifyDiditSignatureV2({
        body: payload,
        signature: sig,
        timestamp: String(nowSec - 400),
        secret,
        nowSeconds: nowSec,
      })
    ).toBe(false);
  });

  test('creates deterministic mock KYC session and parses verified webhook decision', async () => {
    const secret = 'didit-webhook-secret-test';
    const client = createDiditKycClient({
      mock: true,
      webhookSecret: secret,
      callbackUrl: 'https://approve.pasillo.app',
    });

    const session = await client.createSession({ customerId: 'cust_ec_1' });
    expect(session.mock).toBe(true);
    expect(session.vendorData).toBe('pasillo:cust_ec_1');
    expect(session.verificationUrl).toStartWith('https://approve.pasillo.app/kyc/session/');
    expect(normalizeDiditStatus('In Review')).toBe('in_review');

    const nowSec = 1_760_000_500;
    const body = {
      session_id: session.sessionId,
      status: 'Approved',
      vendor_data: session.vendorData,
      decision: {
        id_verification: {
          first_name: 'María',
          last_name: 'Vera',
          document_number: '0912345678',
          issuing_state: 'EC',
        },
      },
    };
    const signature = await signDiditWebhookV2({ body, secret });
    const verified = await client.verifyWebhook({
      body,
      signature,
      timestamp: String(nowSec),
      nowSeconds: nowSec,
    });
    expect(verified.ok).toBe(true);
    if (verified.ok) {
      expect(verified.summary.status).toBe('approved');
      expect(verified.summary.fullName).toBe('María Vera');
      expect(verified.summary.countryCode).toBe('EC');
    }
  });

  test('screens transactions deterministically in mock mode across low, review, and decline thresholds', async () => {
    const client = createDiditKycClient({ mock: true });

    const approved = await client.screenTransaction({
      transactionId: 'tx_low_1',
      customerId: 'cust_ana',
      direction: 'outbound',
      amount: 250,
      currency: 'USD',
      counterpartyName: 'Banco Pichincha',
    });
    expect(approved.status).toBe('APPROVED');
    expect(approved.score).toBe(5);
    expect(approved.mock).toBe(true);
    expect(approved.ruleRuns.length).toBeGreaterThan(0);

    const review = await client.screenTransaction({
      transactionId: 'tx_mid_1',
      customerId: 'cust_ana',
      direction: 'outbound',
      amount: 10_000,
      currency: 'USD',
      counterpartyName: 'Andes Imports SA',
    });
    expect(review.status).toBe('IN_REVIEW');
    expect(review.score).toBeGreaterThanOrEqual(50);

    const highValueDeclined = await client.screenTransaction({
      transactionId: 'tx_high_1',
      customerId: 'cust_ana',
      direction: 'outbound',
      amount: 50_000,
      currency: 'USD',
      counterpartyName: 'Large Wire Corp',
    });
    expect(highValueDeclined.status).toBe('DECLINED');

    const sanctionedDeclined = await client.screenTransaction({
      transactionId: 'tx_ofac_1',
      customerId: 'cust_ana',
      direction: 'outbound',
      amount: 100,
      currency: 'USD',
      counterpartyName: 'OFAC Sanctioned Entity',
    });
    expect(sanctionedDeclined.status).toBe('DECLINED');
    expect(sanctionedDeclined.ruleRuns.some((r) => r.matched)).toBe(true);
  });

  test('screens live transactions against Didit v3 API and fails closed on non-2xx', async () => {
    const requests: Array<{ url: string; method: string; headers: Headers; body: unknown }> = [];
    const fetchMock = async (input: RequestInfo | URL, init?: RequestInit) => {
      const url =
        typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      requests.push({
        url,
        method: init?.method ?? 'GET',
        headers: new Headers(init?.headers),
        body: init?.body ? JSON.parse(String(init.body)) : null,
      });
      return new Response(
        JSON.stringify({
          uuid: 'didit_uuid_1',
          txn_id: 'tx_live_42',
          status: 'IN_REVIEW',
          score: 62,
          rule_runs: [
            {
              rule_id: 'r_cross_border',
              rule_name: 'Cross-Border Threshold',
              matched: true,
              action: 'IN_REVIEW',
              severity: 'MEDIUM',
              score_delta: 62,
            },
          ],
          created_at: 1_760_001_000,
        }),
        { status: 201, headers: { 'content-type': 'application/json' } }
      );
    };

    const client = createDiditKycClient({
      apiKey: 'test_api_key_value',
      mock: false,
      fetchImpl: fetchMock,
    });

    const result = await client.screenTransaction({
      transactionId: 'tx_live_42',
      customerId: 'cust_ana',
      direction: 'outbound',
      amount: 1200,
      currency: 'USDC',
      category: 'crypto',
      subjectFullName: 'Ana Morales',
      counterpartyName: 'Carlos Perez',
      counterpartyType: 'individual',
      counterpartyWalletAddress: 'GABC1234',
      chain: 'XLM',
      txHash: 'stellar_hash_abc',
    });

    expect(requests).toHaveLength(1);
    expect(requests[0]?.url).toBe('https://verification.didit.me/v3/transactions/');
    expect(requests[0]?.headers.get('x-api-key')).toBe('test_api_key_value');
    expect(requests[0]?.body).toEqual({
      transaction_id: 'tx_live_42',
      transaction_category: 'finance',
      transaction_details: {
        direction: 'outbound',
        amount: 1200,
        currency: 'USDC',
        chain: 'XLM',
        tx_hash: 'stellar_hash_abc',
      },
      subject: {
        entity_type: 'individual',
        vendor_data: 'pasillo:cust_ana',
        full_name: 'Ana Morales',
      },
      counterparty: {
        entity_type: 'individual',
        full_name: 'Carlos Perez',
        wallet_address: 'GABC1234',
      },
    });
    expect(result.transactionId).toBe('tx_live_42');
    expect(result.status).toBe('IN_REVIEW');
    expect(result.score).toBe(62);
    expect(result.mock).toBe(false);
    expect(result.ruleRuns).toEqual([
      {
        ruleId: 'r_cross_border',
        ruleName: 'Cross-Border Threshold',
        matched: true,
        action: 'IN_REVIEW',
        severity: 'MEDIUM',
        scoreDelta: 62,
      },
    ]);
    expect(normalizeDiditTransactionStatus('rejected')).toBe('DECLINED');
    expect(normalizeDiditTransactionStatus('unexpected_value')).toBe('IN_REVIEW');

    const failClient = createDiditKycClient({
      apiKey: 'test_api_key_value',
      mock: false,
      fetchImpl: async () => new Response('upstream error', { status: 503 }),
    });
    await expect(
      failClient.screenTransaction({
        transactionId: 'tx_fail',
        customerId: 'cust_ana',
        direction: 'outbound',
        amount: 50,
        currency: 'USD',
        counterpartyName: 'Receiver',
      })
    ).rejects.toThrow('503');

    const missingKeyClient = createDiditKycClient({ mock: false });
    await expect(
      missingKeyClient.screenTransaction({
        transactionId: 'tx_no_key',
        customerId: 'cust_ana',
        direction: 'outbound',
        amount: 50,
        currency: 'USD',
        counterpartyName: 'Receiver',
      })
    ).rejects.toThrow('DIDIT_API_KEY');
  });

  test('defaults transaction_category to finance and populates subject.full_name fallback when omitted', async () => {
    const capturedBodies: Array<Record<string, unknown>> = [];
    const client = createDiditKycClient({
      apiKey: 'live_key_fallback',
      mock: false,
      fetchImpl: async (_input, init) => {
        capturedBodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
        return new Response(
          JSON.stringify({
            txn_id: 'tx_fallback',
            status: 'APPROVED',
            score: 0,
            rule_runs: [],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      },
    });

    await client.screenTransaction({
      transactionId: 'tx_fallback_1',
      customerId: 'cust_no_name',
      direction: 'outbound',
      amount: 5,
      currency: 'USD',
      counterpartyName: 'tu saldo en euros',
      counterpartyWalletAddress: 'CTOKENMESSENGER',
      chain: 'stellar-testnet',
    });

    await client.screenTransaction({
      transactionId: 'tx_fallback_2',
      customerId: '   ',
      subjectFullName: '   ',
      category: 'crypto',
      direction: 'outbound',
      amount: 5,
      currency: 'USD',
      counterpartyName: 'tu saldo en euros',
    });

    expect(capturedBodies).toHaveLength(2);
    expect(capturedBodies[0]).toMatchObject({
      transaction_id: 'tx_fallback_1',
      transaction_category: 'finance',
      subject: {
        entity_type: 'individual',
        vendor_data: 'pasillo:cust_no_name',
        full_name: 'cust_no_name',
      },
    });
    expect(capturedBodies[1]).toMatchObject({
      transaction_id: 'tx_fallback_2',
      transaction_category: 'finance',
      subject: {
        entity_type: 'individual',
        full_name: 'Pasillo Customer',
      },
    });
  });

  test('invokes globalThis.fetch with globalThis receiver when fetchImpl is omitted', async () => {
    const originalFetch = globalThis.fetch;
    let calledWithGlobalThis = false;
    globalThis.fetch = Object.assign(
      async function (this: unknown) {
        if (this !== globalThis) {
          throw new TypeError('Illegal invocation');
        }
        calledWithGlobalThis = true;
        return new Response(
          JSON.stringify({
            txn_id: 'tx_bound_fetch',
            status: 'APPROVED',
            score: 0,
            rule_runs: [],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      },
      { preconnect: originalFetch.preconnect }
    );

    try {
      const client = createDiditKycClient({ apiKey: 'live_key_bound', mock: false });
      const res = await client.screenTransaction({
        transactionId: 'tx_bound_fetch',
        customerId: 'cust_bound',
        direction: 'outbound',
        amount: 5,
        currency: 'USD',
        counterpartyName: 'Receiver',
      });
      expect(res.status).toBe('APPROVED');
      expect(calledWithGlobalThis).toBe(true);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  test('fetches session decision, discovers workflows, and idempotently ensures webhook destinations', async () => {
    const destinations: Array<Record<string, unknown>> = [];
    const fetchMock = async (input: RequestInfo | URL, init?: RequestInit) => {
      const url =
        typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const method = init?.method ?? 'GET';

      if (
        url === 'https://verification.didit.me/v3/session/sess_99/decision/' &&
        method === 'GET'
      ) {
        return new Response(
          JSON.stringify({
            session_id: 'sess_99',
            status: 'Approved',
            vendor_data: 'pasillo:cust_99',
            id_verification: {
              full_name: 'Luis Mendoza',
              document_number: '1700112233',
              issuing_state: 'EC',
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }

      if (url === 'https://verification.didit.me/v3/workflows/' && method === 'GET') {
        return new Response(
          JSON.stringify({
            count: 2,
            results: [
              { workflow_id: 'wf_live_kyc_1', workflow_label: 'Pasillo KYC v3', is_active: true },
              { workflow_id: 'wf_archived', workflow_label: 'Old KYC', status: 'inactive' },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }

      if (url === 'https://verification.didit.me/v3/webhook/destinations/' && method === 'GET') {
        return new Response(JSON.stringify({ results: destinations }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }

      if (url === 'https://verification.didit.me/v3/webhook/destinations/' && method === 'POST') {
        const body = JSON.parse(String(init?.body)) as {
          label: string;
          url: string;
          subscribed_events: string[];
          webhook_version: string;
        };
        const created = {
          uuid: 'whd_live_1',
          label: body.label,
          url: body.url,
          subscribed_events: body.subscribed_events,
          webhook_version: body.webhook_version,
          enabled: true,
          secret_shared_key: 'whsec_created_live_secret',
        };
        destinations.push({
          uuid: created.uuid,
          label: created.label,
          url: created.url,
          subscribed_events: created.subscribed_events,
          webhook_version: created.webhook_version,
          enabled: true,
        });
        return new Response(JSON.stringify(created), {
          status: 201,
          headers: { 'content-type': 'application/json' },
        });
      }

      return new Response('not found', { status: 404 });
    };

    const client = createDiditKycClient({
      apiKey: 'test_api_key',
      mock: false,
      fetchImpl: fetchMock,
    });

    const decision = await client.getSessionDecision('sess_99');
    expect(decision.sessionId).toBe('sess_99');
    expect(decision.status).toBe('approved');
    expect(decision.fullName).toBe('Luis Mendoza');
    expect(decision.countryCode).toBe('EC');

    const workflows = await client.listWorkflows();
    expect(workflows).toEqual([
      { id: 'wf_live_kyc_1', name: 'Pasillo KYC v3', status: 'active' },
      { id: 'wf_archived', name: 'Old KYC', status: 'inactive' },
    ]);

    const webhookUrl =
      'https://stellar-whatsapp-ramp.tomas-cordero-esp.workers.dev/v1/kyc/didit/webhook';
    const first = await client.ensureWebhookDestination({
      label: 'Pasillo Production',
      url: webhookUrl,
      subscribedEvents: ['status.updated', 'transaction.status.updated', 'wallet.alert.triggered'],
      webhookVersion: 'v3',
    });
    expect(first.created).toBe(true);
    if (first.created) {
      expect(first.secretSharedKey).toBe('whsec_created_live_secret');
      expect(first.destination.id).toBe('whd_live_1');
    }

    const second = await client.ensureWebhookDestination({
      label: 'Pasillo Production',
      url: webhookUrl,
      subscribedEvents: ['status.updated', 'transaction.status.updated', 'wallet.alert.triggered'],
      webhookVersion: 'v3',
    });
    expect(second.created).toBe(false);
    expect(second.destination.id).toBe('whd_live_1');

    const mockClient = createDiditKycClient({ mock: true });
    const mockWorkflows = await mockClient.listWorkflows();
    expect(mockWorkflows.length).toBe(1);
    const mockDecision = await mockClient.getSessionDecision('sess_mock_1');
    expect(mockDecision.status).toBe('approved');
    const mockCreated = await mockClient.ensureWebhookDestination({
      label: 'Mock Hook',
      url: webhookUrl,
      subscribedEvents: ['status.updated'],
    });
    expect(mockCreated.created).toBe(true);
    const mockReused = await mockClient.ensureWebhookDestination({
      label: 'Mock Hook',
      url: webhookUrl,
      subscribedEvents: ['status.updated'],
    });
    expect(mockReused.created).toBe(false);
  });

  test('verifies both raw-body HMAC and canonical v2 signatures and parses all 3 webhook event kinds', async () => {
    const secret = 'didit-v3-webhook-secret';
    const nowSec = 1_760_002_000;
    const client = createDiditKycClient({ webhookSecret: secret, mock: true });

    const txPayload = {
      webhook_type: 'transaction.status.updated',
      txn_id: 'tx_remit_007',
      status: 'DECLINED',
      score: 92,
      vendor_data: diditVendorDataForCustomer('cust_ec_7'),
      rule_runs: [{ rule_id: 'r_sanction', rule_name: 'Sanctions', matched: true }],
      timestamp: nowSec,
    };
    const rawTxBody = JSON.stringify(txPayload);
    const rawSignature = await signDiditWebhookRaw({ rawBody: rawTxBody, secret });

    expect(
      await verifyDiditWebhookSignature({
        rawBody: rawTxBody,
        body: txPayload,
        signature: rawSignature,
        timestamp: String(nowSec - 10),
        secret,
        nowSeconds: nowSec,
      })
    ).toBe(true);

    expect(
      await verifyDiditWebhookSignature({
        rawBody: rawTxBody,
        body: { ...txPayload, status: 'APPROVED' },
        signature: rawSignature,
        timestamp: String(nowSec - 10),
        secret,
        nowSeconds: nowSec,
      })
    ).toBe(false);

    const verifiedTx = await client.verifyWebhookEvent({
      rawBody: rawTxBody,
      body: txPayload,
      signature: rawSignature,
      timestamp: String(nowSec - 10),
      nowSeconds: nowSec,
    });
    expect(verifiedTx.ok).toBe(true);
    if (verifiedTx.ok) {
      expect(verifiedTx.event.kind).toBe('transaction_monitoring');
      if (verifiedTx.event.kind === 'transaction_monitoring') {
        expect(verifiedTx.event.transactionId).toBe('tx_remit_007');
        expect(verifiedTx.event.status).toBe('DECLINED');
        expect(verifiedTx.event.score).toBe(92);
        expect(verifiedTx.event.vendorData).toBe('pasillo:cust_ec_7');
        expect(verifiedTx.event.ruleRuns).toHaveLength(1);
        const persistableRules: ReadonlyArray<Record<string, unknown>> = verifiedTx.event.ruleRuns;
        expect(persistableRules).toHaveLength(1);
      }
    }

    const rawOnlyVerified = await client.verifyWebhookEvent({
      rawBody: rawTxBody,
      signature: rawSignature,
      timestamp: String(nowSec - 10),
      nowSeconds: nowSec,
    });
    expect(rawOnlyVerified.ok).toBe(true);

    expect(
      await verifyDiditWebhookSignature({
        rawBody: rawTxBody,
        signature: rawSignature,
        timestamp: `${nowSec}abc`,
        secret,
        nowSeconds: nowSec,
      })
    ).toBe(false);

    expect(
      await verifyDiditWebhookSignature({
        rawBody: rawTxBody,
        signature: rawSignature,
        timestamp: String(nowSec - 400),
        secret,
        nowSeconds: nowSec,
      })
    ).toBe(false);

    const alertPayload = {
      webhook_type: 'wallet.alert.triggered',
      alert_id: 'alert_ec_99',
      vendor_data: diditVendorDataForCustomer('cust_ec_7'),
      severity: 'CRITICAL',
      wallet_address: '0xabc123',
      timestamp: nowSec,
    };
    const v2AlertSig = await signDiditWebhookV2({ body: alertPayload, secret });
    const verifiedAlert = await client.verifyWebhookEvent({
      body: alertPayload,
      signature: null,
      signatureV2: v2AlertSig,
      timestamp: String(nowSec - 5),
      nowSeconds: nowSec,
    });
    expect(verifiedAlert.ok).toBe(true);
    if (verifiedAlert.ok) {
      expect(verifiedAlert.event.kind).toBe('wallet_alert');
      if (verifiedAlert.event.kind === 'wallet_alert') {
        expect(verifiedAlert.event.alertId).toBe('alert_ec_99');
        expect(verifiedAlert.event.severity).toBe('CRITICAL');
        expect(verifiedAlert.event.walletAddress).toBe('0xabc123');
      }
    }

    const kycPayload = {
      webhook_type: 'status.updated',
      session_id: 'sess_kyc_5',
      status: 'Approved',
      vendor_data: diditVendorDataForCustomer('cust_ec_5'),
      decision: {
        id_verification: {
          full_name: 'Diego Torres',
          document_number: '1711112222',
          issuing_state: 'EC',
        },
      },
    };
    const parsedKyc = parseDiditWebhookEvent(kycPayload);
    expect(parsedKyc?.kind).toBe('kyc_session');
    if (parsedKyc?.kind === 'kyc_session') {
      expect(parsedKyc.summary.fullName).toBe('Diego Torres');
    }

    expect(parseDiditWebhookEvent({ unrelated: true })).toBeNull();
  });

  test('supports phone OTP verification in mock and live modes', async () => {
    const mockClient = createDiditKycClient({ mock: true });
    const sentMock = await mockClient.sendPhoneVerification({
      phoneNumber: '+593991234567',
      channel: 'whatsapp',
    });
    expect(sentMock.mock).toBe(true);
    expect(sentMock.channel).toBe('whatsapp');
    expect(sentMock.status).toBe('sent');

    const badCheck = await mockClient.checkPhoneVerification({
      phoneNumber: '+593991234567',
      code: '000000',
    });
    expect(badCheck.verified).toBe(false);

    const goodCheck = await mockClient.checkPhoneVerification({
      phoneNumber: '+593991234567',
      code: '123456',
    });
    expect(goodCheck.verified).toBe(true);
    expect(goodCheck.status).toBe('approved');

    const phoneRequests: Array<{ url: string; body: unknown }> = [];
    const liveFetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const url =
        typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      phoneRequests.push({
        url,
        body: init?.body ? JSON.parse(String(init.body)) : null,
      });
      if (url === 'https://verification.didit.me/v3/phone/send/') {
        return new Response(
          JSON.stringify({ request_id: 'ph_req_1', status: 'sent', channel: 'whatsapp' }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (url === 'https://verification.didit.me/v3/phone/check/') {
        return new Response(
          JSON.stringify({
            status: 'Approved',
            phone_number: '+593991234567',
            carrier: 'Claro Ecuador',
            line_type: 'mobile',
            disposable: false,
            voip: false,
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      return new Response('not found', { status: 404 });
    };

    const liveClient = createDiditKycClient({
      apiKey: 'live_key',
      mock: false,
      fetchImpl: liveFetch,
    });
    const sentLive = await liveClient.sendPhoneVerification({
      phoneNumber: '+593991234567',
      channel: 'whatsapp',
    });
    expect(sentLive.requestId).toBe('ph_req_1');
    expect(sentLive.mock).toBe(false);

    const checkedLive = await liveClient.checkPhoneVerification({
      phoneNumber: '+593991234567',
      code: '654321',
    });
    expect(checkedLive.verified).toBe(true);
    expect(checkedLive.carrier).toBe('Claro Ecuador');
    expect(checkedLive.voip).toBe(false);
    expect(checkedLive.mock).toBe(false);
    expect(phoneRequests).toEqual([
      {
        url: 'https://verification.didit.me/v3/phone/send/',
        body: {
          phone_number: '+593991234567',
          options: { preferred_channel: 'whatsapp' },
        },
      },
      {
        url: 'https://verification.didit.me/v3/phone/check/',
        body: {
          phone_number: '+593991234567',
          code: '654321',
        },
      },
    ]);
  });
});
