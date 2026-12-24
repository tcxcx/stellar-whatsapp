import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { createMemoryHarnessStore, DEMO_USER_EMAIL, DEMO_WORKSPACE_ID } from '@stellar-whatsapp/db';
import { HARNESS_SIGNATURE_HEADER, signHmacPayload } from '@stellar-whatsapp/harness';
import { type OtpDeliveryPayload, signWhatsAppPayload } from '@stellar-whatsapp/whatsapp';
import { createApiApp } from './app';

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
});
