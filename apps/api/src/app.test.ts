import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { createMemoryHarnessStore, DEMO_USER_EMAIL, DEMO_WORKSPACE_ID } from '@stellar-whatsapp/db';
import { HARNESS_SIGNATURE_HEADER, signHmacPayload } from '@stellar-whatsapp/harness';
import { bytesToBase64Url } from '@stellar-whatsapp/wallet-core';
import { createStellarWalletAdapter } from '@stellar-whatsapp/wallet-stellar';
import {
  type OtpDeliveryPayload,
  type SendWhatsAppTextReceiptInput,
  signWhatsAppPayload,
} from '@stellar-whatsapp/whatsapp';
import { createApiApp } from './app';
import { createPasilloChannelHooks } from './pasillo-wiring';

const ALERT_EVAL_NOW = () => new Date('2026-12-25T21:00:00.000Z');
const CARD_MINT_NOW = () => new Date('2026-12-25T21:15:00.000Z');

describe('stellar-whatsapp-api Hono v5 application', () => {
  const previousAiProvider = process.env.AI_PROVIDER;

  beforeAll(() => {
    process.env.AI_PROVIDER = 'mock';
  });

  afterAll(() => {
    if (previousAiProvider === undefined) {
      delete process.env.AI_PROVIDER;
    } else {
      process.env.AI_PROVIDER = previousAiProvider;
    }
  });
  test('GET /health returns expected service identity and trace headers', async () => {
    const app = createApiApp({ store: createMemoryHarnessStore() });
    const res = await app.request('/health');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      ok: true,
      service: 'stellar-whatsapp-api',
      channel: 'whatsapp',
      runtime: 'hono-v5',
    });
    expect(res.headers.get('traceparent')).toMatch(/^00-[0-9a-f]{32}-[0-9a-f]{16}-01$/);
    expect(res.headers.get('x-trace-id')).toMatch(/^[0-9a-f]{32}$/);
  });

  test('supports ops items CRUD and workspace scoping', async () => {
    const store = createMemoryHarnessStore();
    await store.seedDemoWorkspace();
    const app = createApiApp({ store });

    const initial = await app.request('/v1/ops/items');
    expect(initial.status).toBe(200);
    const initialBody = (await initial.json()) as { items: unknown[]; count: number };
    expect(initialBody.count).toBeGreaterThanOrEqual(2);

    const createdRes = await app.request('/v1/ops/items', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        kind: 'whatsapp_draft',
        title: 'WhatsApp Settlement Receipt Draft',
        counterparty: 'Meridian Labs',
        amountCents: 250_000,
        currency: 'USD',
      }),
    });
    expect(createdRes.status).toBe(201);
    const createdBody = (await createdRes.json()) as {
      ok: boolean;
      item: { id: string; title: string; status: string };
    };
    expect(createdBody.ok).toBe(true);
    expect(createdBody.item.title).toBe('WhatsApp Settlement Receipt Draft');
    expect(createdBody.item.status).toBe('draft');

    const badRes = await app.request('/v1/ops/items', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: '', amountCents: -10 }),
    });
    expect(badRes.status).toBe(400);
  });

  test('stages HITL approval, mints one-time /approve/:intentId link, completes once, and blocks replay', async () => {
    const store = createMemoryHarnessStore();
    await store.seedDemoWorkspace();
    const app = createApiApp({
      store,
      appBaseUrl: 'https://desk.example.com',
    });

    const stageRes = await app.request('/v1/approvals/stage', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        actionType: 'whatsapp.execute_transfer',
        summary: 'Send $750.00 USD (USDC on stellar-testnet) to Horizon Design via WhatsApp',
        amountCents: 75_000,
        currency: 'USD',
        payload: { counterparty: 'Horizon Design', asset: 'USDC', network: 'stellar-testnet' },
        sourceChannel: 'whatsapp',
      }),
    });
    expect(stageRes.status).toBe(201);
    const staged = (await stageRes.json()) as { approval: { id: string; status: string } };
    expect(staged.approval.status).toBe('pending');

    const intentRes = await app.request(`/v1/approvals/${staged.approval.id}/intent`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ channel: 'whatsapp' }),
    });
    expect(intentRes.status).toBe(201);
    const intentBody = (await intentRes.json()) as {
      intentId: string;
      token: string;
      approvalUrl: string;
    };
    expect(intentBody.approvalUrl).toStartWith(
      `https://desk.example.com/approve/${intentBody.intentId}?token=`
    );

    const badPrepare = await app.request(
      `/v1/approve/${intentBody.intentId}/prepare?token=wrong-token`
    );
    expect(badPrepare.status).toBe(401);

    const prepareRes = await app.request(
      `/v1/approve/${intentBody.intentId}/prepare?token=${encodeURIComponent(intentBody.token)}`
    );
    expect(prepareRes.status).toBe(200);
    const prepared = (await prepareRes.json()) as {
      ok: boolean;
      approval: { id: string; status: string };
    };
    expect(prepared.ok).toBe(true);
    expect(prepared.approval.id).toBe(staged.approval.id);

    const completeRes = await app.request(`/v1/approve/${intentBody.intentId}/complete`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token: intentBody.token, decision: 'approved' }),
    });
    expect(completeRes.status).toBe(200);
    const completed = (await completeRes.json()) as {
      ok: boolean;
      approval: { status: string };
      receipt: { receiptId: string; decision: string; auditEventId: string };
    };
    expect(completed.ok).toBe(true);
    expect(completed.approval.status).toBe('approved');
    expect(completed.receipt.decision).toBe('approved');
    expect(completed.receipt.auditEventId).toStartWith('aud_');

    const replayRes = await app.request(`/v1/approve/${intentBody.intentId}/complete`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token: intentBody.token, decision: 'approved' }),
    });
    expect(replayRes.status).toBe(409);

    const auditEvents = await store.listAuditEvents(DEMO_WORKSPACE_ID);
    expect(auditEvents.some((e) => e.action === 'approval.one_tap_approved')).toBe(true);
  });

  test('accepts WhatsApp webhooks and rejects non-WhatsApp channels fail-closed', async () => {
    const store = createMemoryHarnessStore();
    await store.seedDemoWorkspace();
    const appSecret = 'wa-test-app-secret';
    const verifyToken = 'wa-verify-token-123';
    const app = createApiApp({
      store,
      adapterConfig: {
        whatsappAppSecret: appSecret,
        whatsappVerifyToken: verifyToken,
      },
    });

    const nonWaPost = await app.request('/v1/channels/other/webhook', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({}),
    });
    expect(nonWaPost.status).toBe(400);

    const nonWaGet = await app.request('/v1/channels/unsupported/webhook?hub.mode=subscribe');
    expect(nonWaGet.status).toBe(400);

    const challengeRes = await app.request(
      `/v1/channels/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=${verifyToken}&hub.challenge=challenge_ok`
    );
    expect(challengeRes.status).toBe(200);
    expect(await challengeRes.text()).toBe('challenge_ok');

    const rawBody = JSON.stringify({
      entry: [
        {
          changes: [
            {
              value: {
                contacts: [{ wa_id: '15550199000', profile: { name: 'Alex Founder' } }],
                messages: [
                  {
                    id: 'wamid.test1',
                    from: '15550199000',
                    timestamp: '1750000000',
                    type: 'text',
                    text: { body: 'Show workspace summary' },
                  },
                ],
              },
            },
          ],
        },
      ],
    });
    const sig = await signWhatsAppPayload(rawBody, appSecret);
    const signedRes = await app.request('/v1/channels/whatsapp/webhook', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-hub-signature-256': sig,
      },
      body: rawBody,
    });
    expect(signedRes.status).toBe(200);
    const webhookBody = (await signedRes.json()) as {
      ok: boolean;
      channel: string;
      reply: { text: string };
    };
    expect(webhookBody.ok).toBe(true);
    expect(webhookBody.channel).toBe('whatsapp');
    expect(webhookBody.reply.text.length).toBeGreaterThan(0);
  });

  test('links WhatsApp via hashed 6-digit OTP and blocks code replay', async () => {
    const store = createMemoryHarnessStore();
    await store.seedDemoWorkspace();
    const delivered: OtpDeliveryPayload[] = [];
    const app = createApiApp({
      store,
      deliverOtp: (payload) => {
        delivered.push(payload);
      },
    });

    const startRes = await app.request('/v1/channels/otp/start', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        channel: 'whatsapp',
        externalUserId: '+15550001111',
        email: DEMO_USER_EMAIL,
      }),
    });
    expect(startRes.status).toBe(200);
    expect(delivered).toHaveLength(1);
    const code = delivered[0]!.code;

    const wrongVerify = await app.request('/v1/channels/otp/verify', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        channel: 'whatsapp',
        externalUserId: '+15550001111',
        code: code === '123456' ? '654321' : '123456',
      }),
    });
    expect(wrongVerify.status).toBe(401);

    const okVerify = await app.request('/v1/channels/otp/verify', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        channel: 'whatsapp',
        externalUserId: '+15550001111',
        code,
      }),
    });
    expect(okVerify.status).toBe(200);
    const verified = (await okVerify.json()) as {
      ok: boolean;
      identity: { workspaceId: string; channel: string };
    };
    expect(verified.ok).toBe(true);
    expect(verified.identity.workspaceId).toBe(DEMO_WORKSPACE_ID);
    expect(verified.identity.channel).toBe('whatsapp');

    const replayVerify = await app.request('/v1/channels/otp/verify', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        channel: 'whatsapp',
        externalUserId: '+15550001111',
        code,
      }),
    });
    expect(replayVerify.status).toBe(401);
  });

  test('verifies HMAC-SHA256 on /internal/codemode/* and dispatches WhatsApp-only catalog tools', async () => {
    const store = createMemoryHarnessStore();
    await store.seedDemoWorkspace();
    const hmacSecret = 'unit-test-hmac-secret-0123456789';
    const app = createApiApp({ store, hmacSecret });

    const unsignedRes = await app.request('/internal/codemode/execute', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ tool: 'whatsapp.list_items', args: {}, readOnly: true }),
    });
    expect(unsignedRes.status).toBe(401);

    const payload = JSON.stringify({ tool: 'whatsapp.list_items', args: {}, readOnly: true });
    const signed = await signHmacPayload(payload, hmacSecret);

    const tamperedRes = await app.request('/internal/codemode/execute', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        [HARNESS_SIGNATURE_HEADER]: signed.header,
      },
      body: JSON.stringify({
        tool: 'whatsapp.list_items',
        args: { status: 'open' },
        readOnly: true,
      }),
    });
    expect(tamperedRes.status).toBe(401);

    const validRes = await app.request('/internal/codemode/execute', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        [HARNESS_SIGNATURE_HEADER]: signed.header,
      },
      body: payload,
    });
    expect(validRes.status).toBe(200);
    const validBody = (await validRes.json()) as {
      success: boolean;
      data: { count: number };
    };
    expect(validBody.success).toBe(true);
    expect(validBody.data.count).toBeGreaterThanOrEqual(2);

    const draftBlockedPayload = JSON.stringify({
      tool: 'whatsapp.draft_message',
      args: { title: 'Blocked Draft', recipientWaId: '15550199000' },
      readOnly: true,
    });
    const draftBlockedSig = await signHmacPayload(draftBlockedPayload, hmacSecret);
    const draftBlockedRes = await app.request('/internal/codemode/execute', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        [HARNESS_SIGNATURE_HEADER]: draftBlockedSig.header,
      },
      body: draftBlockedPayload,
    });
    expect(draftBlockedRes.status).toBe(403);

    const stageTransferPayload = JSON.stringify({
      tool: 'whatsapp.stage_transfer',
      args: { counterparty: 'Solstice Cafe', amountCents: 15_000, asset: 'USDC' },
      readOnly: false,
    });
    const stageTransferSig = await signHmacPayload(stageTransferPayload, hmacSecret);
    const stageTransferRes = await app.request('/internal/codemode/execute', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        [HARNESS_SIGNATURE_HEADER]: stageTransferSig.header,
      },
      body: stageTransferPayload,
    });
    expect(stageTransferRes.status).toBe(200);
    const stageTransferBody = (await stageTransferRes.json()) as {
      success: boolean;
      data: { approval: { actionType: string; status: string } };
    };
    expect(stageTransferBody.success).toBe(true);
    expect(stageTransferBody.data.approval.actionType).toBe('whatsapp.execute_transfer');
    expect(stageTransferBody.data.approval.status).toBe('pending');

    const stageOutboundPayload = JSON.stringify({
      tool: 'whatsapp.stage_outbound',
      args: { recipientWaId: '15550199000', body: 'Receipt ready for review' },
      readOnly: false,
    });
    const stageOutboundSig = await signHmacPayload(stageOutboundPayload, hmacSecret);
    const stageOutboundRes = await app.request('/internal/codemode/execute', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        [HARNESS_SIGNATURE_HEADER]: stageOutboundSig.header,
      },
      body: stageOutboundPayload,
    });
    expect(stageOutboundRes.status).toBe(200);
    const stageOutboundBody = (await stageOutboundRes.json()) as {
      success: boolean;
      data: { approval: { actionType: string } };
    };
    expect(stageOutboundBody.data.approval.actionType).toBe('whatsapp.send_message');

    const batchPayload = JSON.stringify({
      calls: [
        { tool: 'whatsapp.list_threads', args: {} },
        { tool: 'whatsapp.get_summary', args: {} },
        { tool: 'session.self_test', args: {} },
      ],
      readOnly: true,
    });
    const batchSig = await signHmacPayload(batchPayload, hmacSecret);
    const batchRes = await app.request('/internal/codemode/execute-batch', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        [HARNESS_SIGNATURE_HEADER]: batchSig.header,
      },
      body: batchPayload,
    });
    expect(batchRes.status).toBe(200);
    const batchBody = (await batchRes.json()) as {
      success: boolean;
      results: Array<{ tool: string; ok: boolean; data?: Record<string, unknown> }>;
    };
    expect(batchBody.success).toBe(true);
    expect(batchBody.results.every((r) => r.ok)).toBe(true);
    expect(batchBody.results[0]?.data?.['count']).toBe(1);
    expect(batchBody.results[1]?.data?.['linkedWhatsAppCount']).toBe(1);
  });

  test('POST /v1/chat runs an agent turn and returns structured response', async () => {
    const store = createMemoryHarnessStore();
    await store.seedDemoWorkspace();
    const app = createApiApp({
      store,
      runTurn: async (input) => ({
        text: `Summary for ${input.workspaceId}`,
        toolCalls: [{ toolName: 'whatsapp.get_summary', ok: true, durationMs: 1, args: {} }],
        stagedApprovals: [],
        uiSpecs: [{ type: 'ops_summary', title: 'Overview', props: {} }],
        reactionOutcome: 'completed',
        injectionFlagged: false,
        traceId: input.trace?.traceId ?? 'trace_chat_1',
      }),
    });

    const res = await app.request('/v1/chat', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ message: 'Give me a WhatsApp overview', channel: 'whatsapp' }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      ok: boolean;
      text: string;
      uiSpecs: unknown[];
      stagedApprovals: unknown[];
      traceId: string;
    };
    expect(body.ok).toBe(true);
    expect(body.text).toContain(DEMO_WORKSPACE_ID);
    expect(body.uiSpecs).toHaveLength(1);
    expect(body.stagedApprovals).toEqual([]);
    expect(body.traceId.length).toBeGreaterThan(0);
  });

  test('POST /internal/alerts/evaluate enforces HMAC, short-circuits with zero upstream calls when empty, and triggers localized WhatsApp rate alerts without moving funds', async () => {
    const store = createMemoryHarnessStore();
    await store.seedDemoWorkspace();
    const hmacSecret = 'alerts-test-hmac-secret-0123456789';
    const fixedNowSecs = Math.floor(ALERT_EVAL_NOW().getTime() / 1000);
    const sentMessages: SendWhatsAppTextReceiptInput[] = [];
    let upstreamCalls = 0;

    const app = createApiApp({
      store,
      hmacSecret,
      now: ALERT_EVAL_NOW,
      fetchImpl: (async () => {
        upstreamCalls += 1;
        throw new Error('Zero upstream calls expected');
      }) as unknown as typeof fetch,
      sendWhatsAppReceiptImpl: async (input) => {
        sentMessages.push(input);
        return {
          ok: true,
          status: 200,
          messageId: `wamid.alert.${sentMessages.length}`,
          responseBody: { messages: [{ id: `wamid.alert.${sentMessages.length}` }] },
        };
      },
    });

    const unauthRes = await app.request('/internal/alerts/evaluate', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    });
    expect(unauthRes.status).toBe(401);

    const emptySig = await signHmacPayload('{}', hmacSecret, fixedNowSecs);
    const emptyRes = await app.request('/internal/alerts/evaluate', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        [HARNESS_SIGNATURE_HEADER]: emptySig.header,
      },
      body: '{}',
    });
    expect(emptyRes.status).toBe(200);
    expect(await emptyRes.json()).toEqual({
      ok: true,
      checked: 0,
      triggered: 0,
      alerts: [],
    });
    expect(upstreamCalls).toBe(0);

    await store.upsertCustomerWallet({
      customerId: 'cust_ko_alert',
      workspaceId: DEMO_WORKSPACE_ID,
      whatsappUserId: '821012345678',
      displayName: 'Minji',
      stellarNetwork: 'stellar-testnet',
      stellarAddress: 'CAZ2WFUDXGX265LOEARFEOYYUL6F4BYWXZLGUAWZNJY3MRFPNLSZVS4S',
      stellarDeployed: true,
      arcNetwork: 'arc-testnet',
      arcAddress: '0xAbCdEf0123456789aBcDeF0123456789AbCdEf01',
      arcDeployed: true,
      passkeyCredentialId: 'cred_ko_1',
      passkeyPublicKeySpki: 'spki_ko_1',
      passkeyRpId: 'pasillo.example',
      passkeyCounter: 1,
      holdings: [],
      locale: 'ko-KR',
    });

    const triggeredAlert = await store.createFxRateAlert({
      workspaceId: DEMO_WORKSPACE_ID,
      customerId: 'cust_ko_alert',
      whatsappUserId: '821012345678',
      baseCurrency: 'USD',
      quoteCurrency: 'EUR',
      direction: 'above',
      targetRateMicros: 900_000,
      status: 'active',
    });

    const nonTriggeredAlert = await store.createFxRateAlert({
      workspaceId: DEMO_WORKSPACE_ID,
      customerId: 'cust_ko_alert',
      whatsappUserId: '821012345678',
      baseCurrency: 'USD',
      quoteCurrency: 'EUR',
      direction: 'below',
      targetRateMicros: 800_000,
      status: 'active',
    });

    const evalRes = await app.request(
      '/internal/alerts/evaluate',
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          [HARNESS_SIGNATURE_HEADER]: emptySig.header,
        },
        body: '{}',
      },
      { STELLAR_LIVE_RPC: 'false' }
    );
    expect(evalRes.status).toBe(200);
    const evalJson = (await evalRes.json()) as {
      ok: boolean;
      checked: number;
      triggered: number;
      alerts: Array<{ alertId: string; pair: string; locale: string; notified: boolean }>;
    };
    expect(evalJson.ok).toBe(true);
    expect(evalJson.checked).toBe(2);
    expect(evalJson.triggered).toBe(1);
    expect(evalJson.alerts[0]).toMatchObject({
      alertId: triggeredAlert.id,
      pair: 'USD/EUR',
      locale: 'ko',
      notified: true,
    });
    expect(sentMessages).toHaveLength(1);
    expect(sentMessages[0]?.to).toBe('821012345678');
    expect(sentMessages[0]?.body).toContain('환율 알림');
    expect(sentMessages[0]?.body).toContain('USD/EUR');
    expect(sentMessages[0]?.body).toContain('Face ID');

    const remainingActive = await store.listFxRateAlerts({ status: 'active' });
    expect(remainingActive.map((a) => a.id)).toEqual([nonTriggeredAlert.id]);
    const triggeredList = await store.listFxRateAlerts({ status: 'triggered' });
    expect(triggeredList).toHaveLength(1);
    expect(triggeredList[0]?.lastTriggeredAt).toBe(ALERT_EVAL_NOW().toISOString());

    const pendingApprovals = await store.listPendingApprovals(DEMO_WORKSPACE_ID, 'pending');
    expect(pendingApprovals.some((p) => p.createdByUserId === 'cust_ko_alert')).toBe(false);
  });

  test('mints localized passkey approval cards with masked risk warnings and OZ v0.8.0 / vault steps for new Stellar actions', async () => {
    const store = createMemoryHarnessStore();
    await store.seedDemoWorkspace();
    const stellarAdapter = createStellarWalletAdapter({
      mode: 'deterministic',
      now: CARD_MINT_NOW,
    });

    const keyPair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
      'sign',
      'verify',
    ]);
    const spkiBase64Url = bytesToBase64Url(
      new Uint8Array(await crypto.subtle.exportKey('spki', keyPair.publicKey))
    );
    const createdAccount = await stellarAdapter.createAccount({
      customerId: 'cust_pt_1',
      network: 'stellar-testnet',
      passkey: {
        credentialId: 'cred_pt_1',
        publicKeySpkiBase64Url: spkiBase64Url,
        rpId: 'pasillo.example',
        counter: 0,
        createdAt: CARD_MINT_NOW().toISOString(),
      },
    });

    await store.upsertCustomerWallet({
      customerId: 'cust_pt_1',
      workspaceId: DEMO_WORKSPACE_ID,
      whatsappUserId: '5511999998888',
      displayName: 'Joao',
      stellarNetwork: 'stellar-testnet',
      stellarAddress: createdAccount.address,
      stellarDeployed: true,
      arcNetwork: 'arc-testnet',
      arcAddress: '0xAbCdEf0123456789aBcDeF0123456789AbCdEf01',
      arcDeployed: true,
      passkeyCredentialId: 'cred_pt_1',
      passkeyPublicKeySpki: spkiBase64Url,
      passkeyRpId: 'pasillo.example',
      passkeyCounter: 0,
      holdings: [],
      locale: 'pt-BR',
    });

    const stagedPayloads: Array<{ path: string; body: Record<string, unknown> }> = [];
    const hooks = createPasilloChannelHooks({
      store,
      stellarAdapter,
      liveRpc: false,
      approvalPublicUrl: 'https://pay.pasillo.example',
      now: CARD_MINT_NOW,
      approvalService: {
        async fetch(input, init) {
          const req = input instanceof Request ? input : new Request(input, init);
          const url = new URL(req.url);
          const body = (await req.json()) as Record<string, unknown>;
          stagedPayloads.push({ path: url.pathname, body });
          if (url.pathname === '/v1/onboarding/sessions') {
            return Response.json(
              {
                ok: true,
                onboardingUrl:
                  'https://approval.internal/onboard/onb_pt_1?token=tok_pt_123456789012',
              },
              { status: 201 }
            );
          }
          const intent = (body['prepared'] as { intent?: { intentId?: string } } | undefined)
            ?.intent;
          const intentId = intent?.intentId ?? 'wint_test_1';
          return Response.json(
            {
              ok: true,
              intentId,
              token: 'tok_intent_123456789012',
              approvalUrl: `https://approval.internal/approve/${intentId}?token=tok_intent_123456789012`,
              expiresAt: new Date(CARD_MINT_NOW().getTime() + 300_000).toISOString(),
            },
            { status: 201 }
          );
        },
      },
    });

    const onboardRes = await hooks.ensureCustomerOnboarded!({
      externalUserId: '5511000011111',
      displayName: 'Carla',
      messageText: 'Olá, quero ver meu saldo',
    });
    expect(onboardRes.kind).toBe('needs_onboarding');
    if (onboardRes.kind === 'needs_onboarding') {
      expect(onboardRes.reply.locale).toBe('pt');
      expect(onboardRes.reply.card?.title).toBe('Ativar Pasillo');
      expect(stagedPayloads[0]?.body['locale']).toBe('pt');
    }

    const policyApproval = await store.stageApproval({
      workspaceId: DEMO_WORKSPACE_ID,
      createdByUserId: 'cust_pt_1',
      actionType: 'wallet.update_spending_policy',
      summary: 'Daily spending limit $250.00',
      amountCents: 25_000,
      currency: 'USD',
      payload: {
        dailyLimitCents: 25_000,
        currency: 'USD',
        riskLevel: 'medium',
        securityWarnings: [
          'Caution for GAAH4OT36RRCCAGKARGPN2HLHT2NOBVFHO4GUHA6CF7UKQ4MMV24WQ4N on USDC',
        ],
      },
      sourceChannel: 'whatsapp',
    });

    const mintedPolicy = await hooks.mintPasskeyApprovalCard!({
      approval: policyApproval,
      userId: 'cust_pt_1',
      customerId: 'cust_pt_1',
      channel: 'whatsapp',
      threadId: '5511999998888',
      locale: 'pt',
    });
    expect(mintedPolicy).not.toBeNull();
    expect(mintedPolicy?.card.title).toBe('Confirmar limite de gastos');
    expect(mintedPolicy?.card.body).toContain('Verificação de segurança');
    expect(mintedPolicy?.card.body).not.toContain(
      'GAAH4OT36RRCCAGKARGPN2HLHT2NOBVFHO4GUHA6CF7UKQ4MMV24WQ4N'
    );
    expect(mintedPolicy?.card.body).not.toContain('USDC');
    const policyStageBody = stagedPayloads[1]?.body;
    expect(policyStageBody?.['sessionKind']).toBe('policy_update');
    expect(policyStageBody?.['locale']).toBe('pt');
    expect(policyStageBody?.['riskLevel']).toBe('medium');
    const policySteps = policyStageBody?.['steps'] as Array<{ kind: string }> | undefined;
    expect(Array.isArray(policySteps)).toBe(true);
    expect(policySteps?.[0]?.kind).toBe('add_spending_limit_rule');

    const guardianApproval = await store.stageApproval({
      workspaceId: DEMO_WORKSPACE_ID,
      createdByUserId: 'cust_pt_1',
      actionType: 'wallet.add_guardian',
      summary: 'Add guardian Ana',
      amountCents: 0,
      currency: 'USD',
      payload: {
        guardianLabel: 'Ana',
        signerKey: 'GAAH4OT36RRCCAGKARGPN2HLHT2NOBVFHO4GUHA6CF7UKQ4MMV24WQ4N',
        threshold: 1,
      },
      sourceChannel: 'whatsapp',
    });
    const mintedGuardian = await hooks.mintPasskeyApprovalCard!({
      approval: guardianApproval,
      userId: 'cust_pt_1',
      customerId: 'cust_pt_1',
      channel: 'whatsapp',
      threadId: '5511999998888',
      locale: 'pt',
    });
    expect(mintedGuardian?.card.title).toBe('Confirmar guardião de recuperação');
    const guardianStageBody = stagedPayloads[2]?.body;
    expect(guardianStageBody?.['sessionKind']).toBe('guardian_update');
    const guardianSteps = guardianStageBody?.['steps'] as Array<{ kind: string }> | undefined;
    expect(guardianSteps?.[0]?.kind).toBe('add_guardian_rule');

    const yieldApproval = await store.stageApproval({
      workspaceId: DEMO_WORKSPACE_ID,
      createdByUserId: 'cust_pt_1',
      actionType: 'wallet.yield_deposit',
      summary: 'Deposit $50 to DeFindex',
      amountCents: 5_000,
      currency: 'USD',
      payload: {
        vaultId: 'defindex-usdc-testnet',
        amountCents: 5_000,
      },
      sourceChannel: 'whatsapp',
    });
    const mintedYield = await hooks.mintPasskeyApprovalCard!({
      approval: yieldApproval,
      userId: 'cust_pt_1',
      customerId: 'cust_pt_1',
      channel: 'whatsapp',
      threadId: '5511999998888',
      locale: 'pt',
    });
    expect(mintedYield?.card.title).toBe('Confirmar depósito na poupança');
    const yieldStageBody = stagedPayloads[3]?.body;
    expect(yieldStageBody?.['sessionKind']).toBe('yield_deposit');
    const yieldSteps = yieldStageBody?.['steps'] as Array<{ kind: string }> | undefined;
    expect(yieldSteps?.[0]?.kind).toBe('yield_deposit');
  });
});
