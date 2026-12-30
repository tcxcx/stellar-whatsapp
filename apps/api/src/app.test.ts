import { enableReceipts } from './testing/receipts';
import { signServiceRequest } from './service-auth';
import { receiptLinks } from './receipts';
import { walletIdentity } from './wallet/identity';
import { savingsRpc } from './testing/savings-rpc';
import { serviceClient } from './testing/service-client';
import { nativeToScVal } from '@stellar/stellar-sdk';
import { describe, expect, test } from 'bun:test';
import {
  createMemoryHarnessStore,
  DEMO_USER_EMAIL,
  DEMO_USER_ID,
  DEMO_WORKSPACE_ID,
} from '@stellar-whatsapp/db';
import {
  CANONICAL_TOOL_CATALOG,
  HARNESS_SIGNATURE_HEADER,
  KNOWN_TOOLSETS,
  signHmacPayload,
  verifyMcpBearerToken,
} from '@stellar-whatsapp/harness';
import {
  fxAlertConsent,
  executeCanonicalTool,
  type LanguageModelV4,
} from '@stellar-whatsapp/intelligence';
import { bytesToBase64Url } from '@stellar-whatsapp/wallet-core';
import { createStellarWalletAdapter } from '@stellar-whatsapp/wallet-stellar';
import {
  type OtpDeliveryPayload,
  PASILLO_ACTION_IDS,
  type SendWhatsAppImageMessageInput,
  signWhatsAppPayload,
  type WhatsAppTemplatePayload,
} from '@stellar-whatsapp/whatsapp';
import { createApiApp } from './app';
import { createPasilloChannelHooks } from './pasillo-wiring';

const WEBHOOK_TEST_NOW = () => new Date('2026-12-25T20:00:00.000Z');
const ALERT_EVAL_NOW = () => new Date('2026-12-25T21:00:00.000Z');
const CARD_MINT_NOW = () => new Date('2026-12-25T21:15:00.000Z');
const MCP_TOKEN_NOW = () => new Date('2026-12-25T22:00:00.000Z');
const SETTLEMENT_NOTIF_NOW = () => new Date('2026-12-25T22:10:00.000Z');
const FLOW_VISION_NOW = () => new Date('2026-12-25T22:30:00.000Z');

function createTestLanguageModel(replyText: string): LanguageModelV4 {
  return {
    specificationVersion: 'v4',
    provider: 'google',
    modelId: 'test-model',
    supportedUrls: {},
    async doGenerate() {
      return {
        content: [{ type: 'text', text: replyText }],
        finishReason: { unified: 'stop', raw: 'stop' },
        usage: {
          inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
          outputTokens: { total: 10, text: 10, reasoning: 0 },
        },
        warnings: [],
      };
    },
    async doStream() {
      throw new Error('Streaming not expected in unit test');
    },
  };
}

describe('stellar-whatsapp-api Hono v5 application', () => {
  test('GET /health returns unified Worker identity, sub-module health, and security/trace headers', async () => {
    const app = createApiApp({ store: createMemoryHarnessStore(), liveRpc: false });
    const res = await app.request('/health');
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body).toMatchObject({
      ok: true,
      service: 'stellar-whatsapp-api',
      channel: 'whatsapp',
      runtime: 'hono-v5',
      toolsets: [...KNOWN_TOOLSETS],
      toolCount: 4,
      passkeyRequired: true,
      frameAncestors: 'none',
      fx: {
        ok: true,
        service: 'stellar-whatsapp-fx',
      },
      ramp: {
        ok: true,
        service: 'stellar-whatsapp-ramp',
      },
      merchant: {
        ok: true,
        service: 'stellar-whatsapp-merchant',
      },
    });
    expect(res.headers.get('traceparent')).toMatch(/^00-[0-9a-f]{32}-[0-9a-f]{16}-01$/);
    expect(res.headers.get('x-trace-id')).toMatch(/^[0-9a-f]{32}$/);
    expect(res.headers.get('x-frame-options')).toBe('DENY');
    expect(res.headers.get('content-security-policy')).toBe("frame-ancestors 'none'");
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  test('supports ops items CRUD and workspace scoping', async () => {
    const store = createMemoryHarnessStore();
    await store.seedDemoWorkspace();
    const app = serviceClient({ store });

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
    const app = serviceClient({
      store,
      appBaseUrl: 'https://desk.example.com',
    });

    const stageRes = await app.request('/v1/approvals/stage', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        actionType: 'whatsapp.send_template',
        summary: 'Send a balance reminder to Horizon Design',
        amountCents: 0,
        currency: 'USD',
        payload: { counterparty: 'Horizon Design' },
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

  test('accepts WhatsApp webhooks, answers a late delivery once and refuses its replay (INV-08), processes multi-message batches, and rejects non-WhatsApp channels fail-closed', async () => {
    const store = createMemoryHarnessStore();
    await store.seedDemoWorkspace();
    const appSecret = 'wa-test-app-secret';
    const verifyToken = 'wa-verify-token-123';
    const fixedNowSec = Math.floor(WEBHOOK_TEST_NOW().getTime() / 1000);
    const seenMessages: string[] = [];

    await store.upsertCustomerWallet({
      customerId: 'wa_15550199000',
      workspaceId: DEMO_WORKSPACE_ID,
      whatsappUserId: '15550199000',
      displayName: 'Alex Founder',
      stellarNetwork: 'stellar-testnet',
      stellarAddress: 'CAZ2WFUDXGX265LOEARFEOYYUL6F4BYWXZLGUAWZNJY3MRFPNLSZVS4S',
      stellarDeployed: true,
      arcNetwork: 'arc-testnet',
      arcAddress: '0xAbCdEf0123456789aBcDeF0123456789AbCdEf01',
      arcDeployed: true,
      passkeyCredentialId: 'cred_alex',
      passkeyPublicKeySpki: 'spki_alex',
      passkeyRpId: 'pasillo.example',
      passkeyCounter: 1,
      holdings: [],
      locale: 'en',
    });

    const app = serviceClient({
      store,
      now: WEBHOOK_TEST_NOW,
      liveRpc: false,
      modelConfig: { customModel: createTestLanguageModel('Workspace summary is ready.') },
      runTurn: async (input) => {
        seenMessages.push(input.message);
        return {
          text: `Handled: ${input.message}`,
          reactionOutcome: 'completed',
          injectionFlagged: false,
        };
      },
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

    const deliver = async (id: string, ageSeconds: number) => {
      const raw = JSON.stringify({
        entry: [
          {
            changes: [
              {
                value: {
                  contacts: [{ wa_id: '15550199000', profile: { name: 'Alex Founder' } }],
                  messages: [
                    {
                      id,
                      from: '15550199000',
                      timestamp: String(fixedNowSec - ageSeconds),
                      type: 'text',
                      text: { body: 'Sent during an outage' },
                    },
                  ],
                },
              },
            ],
          },
        ],
      });
      return app.request('/v1/channels/whatsapp/webhook', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-hub-signature-256': await signWhatsAppPayload(raw, appSecret),
        },
        body: raw,
      });
    };
    expect(await (await deliver('wamid.late', 6 * 86_400)).json()).toMatchObject({
      reply: { text: 'Handled: Sent during an outage' },
    });
    expect(await (await deliver('wamid.late', 6 * 86_400)).json()).toMatchObject({
      duplicate: true,
      replayBlocked: true,
    });
    expect((await deliver('wamid.ancient', 9 * 86_400)).status).toBe(401);
    expect(seenMessages.splice(0)).toEqual(['Sent during an outage']);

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
                    timestamp: String(fixedNowSec - 10),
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
    expect(webhookBody.reply.text).toBe('Handled: Show workspace summary');

    const batchBody = JSON.stringify({
      entry: [
        {
          changes: [
            {
              value: {
                contacts: [{ wa_id: '15550199000', profile: { name: 'Alex Founder' } }],
                messages: [
                  {
                    id: 'wamid.batch.a',
                    from: '15550199000',
                    timestamp: String(fixedNowSec - 5),
                    type: 'text',
                    text: { body: 'First batched msg' },
                  },
                  {
                    id: 'wamid.batch.b',
                    from: '15550199000',
                    timestamp: String(fixedNowSec - 3),
                    type: 'text',
                    text: { body: 'Second batched msg' },
                  },
                ],
              },
            },
          ],
        },
      ],
    });
    const batchSig = await signWhatsAppPayload(batchBody, appSecret);
    const batchRes = await app.request('/v1/channels/whatsapp/webhook', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-hub-signature-256': batchSig,
      },
      body: batchBody,
    });
    expect(batchRes.status).toBe(200);
    const batchJson = (await batchRes.json()) as {
      ok: boolean;
      processed: number;
      duplicates: number;
      results: Array<{ externalMessageId: string; duplicate: boolean }>;
    };
    expect(batchJson.ok).toBe(true);
    expect(batchJson.processed).toBe(2);
    expect(batchJson.duplicates).toBe(0);
    expect(batchJson.results.map((r) => r.externalMessageId)).toEqual([
      'wamid.batch.a',
      'wamid.batch.b',
    ]);
    expect(seenMessages).toEqual([
      'Show workspace summary',
      'First batched msg',
      'Second batched msg',
    ]);

    const batchReplayRes = await app.request('/v1/channels/whatsapp/webhook', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-hub-signature-256': batchSig,
      },
      body: batchBody,
    });
    expect(batchReplayRes.status).toBe(200);
    const batchReplayJson = (await batchReplayRes.json()) as {
      processed: number;
      duplicates: number;
    };
    expect(batchReplayJson.processed).toBe(0);
    expect(batchReplayJson.duplicates).toBe(2);
  });

  test('links WhatsApp via hashed 6-digit OTP and blocks code replay', async () => {
    const store = createMemoryHarnessStore();
    await store.seedDemoWorkspace();
    const delivered: OtpDeliveryPayload[] = [];
    const app = serviceClient({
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

  test('verifies HMAC-SHA256 on /internal/codemode/* and dispatches WhatsApp-only canonical tools', async () => {
    const store = createMemoryHarnessStore();
    await store.seedDemoWorkspace();
    const hmacSecret = 'unit-test-hmac-secret-0123456789';
    const app = createApiApp({
      store,
      hmacSecret,
      liveRpc: false,
      approvalPublicUrl: 'https://wallet.example',
      adapterConfig: { whatsappAccessToken: 'test', whatsappPhoneNumberId: '101' },
    });

    const unsignedRes = await app.request('/internal/codemode/execute', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ tool: 'whatsapp.get_summary', args: {}, readOnly: true }),
    });
    expect(unsignedRes.status).toBe(401);

    const payload = JSON.stringify({ tool: 'whatsapp.get_summary', args: {}, readOnly: true });
    const signed = await signHmacPayload(payload, hmacSecret, undefined, {
      envelope: {
        method: 'POST',
        path: '/internal/codemode/execute',
        workspaceId: DEMO_WORKSPACE_ID,
        actorId: DEMO_USER_ID,
      },
    });

    const tamperedRes = await app.request('/internal/codemode/execute', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-workspace-id': DEMO_WORKSPACE_ID,
        'x-actor-id': DEMO_USER_ID,
        [HARNESS_SIGNATURE_HEADER]: signed.header,
      },
      body: JSON.stringify({
        tool: 'whatsapp.get_summary',
        args: { extra: 'tampered' },
        readOnly: true,
      }),
    });
    expect(tamperedRes.status).toBe(401);

    const validRes = await app.request('/internal/codemode/execute', {
      method: 'POST',
      headers: {
        'x-workspace-id': DEMO_WORKSPACE_ID,
        'x-actor-id': DEMO_USER_ID,
        'content-type': 'application/json',
        [HARNESS_SIGNATURE_HEADER]: signed.header,
      },
      body: payload,
    });
    expect(validRes.status).toBe(200);
    const validBody = (await validRes.json()) as {
      success: boolean;
      data: { linkedWhatsAppCount: number };
    };
    expect(validBody.success).toBe(true);
    expect(validBody.data.linkedWhatsAppCount).toBe(1);

    const writeBlockedPayload = JSON.stringify({
      tool: 'whatsapp.stage_transfer',
      args: { counterparty: 'Blocked Transfer', amountCents: 5_000 },
      readOnly: true,
    });
    const writeBlockedSig = await signHmacPayload(writeBlockedPayload, hmacSecret, undefined, {
      envelope: {
        method: 'POST',
        path: '/internal/codemode/execute',
        workspaceId: DEMO_WORKSPACE_ID,
        actorId: DEMO_USER_ID,
      },
    });
    const writeBlockedRes = await app.request('/internal/codemode/execute', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-workspace-id': DEMO_WORKSPACE_ID,
        'x-actor-id': DEMO_USER_ID,
        [HARNESS_SIGNATURE_HEADER]: writeBlockedSig.header,
      },
      body: writeBlockedPayload,
    });
    expect(writeBlockedRes.status).toBe(403);

    const stageTransferPayload = JSON.stringify({
      tool: 'whatsapp.stage_transfer',
      args: { counterparty: 'Solstice Cafe', amountCents: 15_000, asset: 'USDC' },
      readOnly: false,
    });
    const stageTransferSig = await signHmacPayload(stageTransferPayload, hmacSecret, undefined, {
      envelope: {
        method: 'POST',
        path: '/internal/codemode/execute',
        workspaceId: DEMO_WORKSPACE_ID,
        actorId: DEMO_USER_ID,
      },
    });
    const stageTransferRes = await app.request('/internal/codemode/execute', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-workspace-id': DEMO_WORKSPACE_ID,
        'x-actor-id': DEMO_USER_ID,
        [HARNESS_SIGNATURE_HEADER]: stageTransferSig.header,
      },
      body: stageTransferPayload,
    });
    expect(stageTransferRes.status).toBe(403);
    expect(await stageTransferRes.json()).toMatchObject({ error: { code: 'WALLET_NOT_LINKED' } });

    const stageOutboundPayload = JSON.stringify({
      tool: 'whatsapp.stage_outbound',
      args: { recipientWaId: '15550199000', body: 'Receipt ready for review' },
      readOnly: false,
    });
    const stageOutboundSig = await signHmacPayload(stageOutboundPayload, hmacSecret, undefined, {
      envelope: {
        method: 'POST',
        path: '/internal/codemode/execute',
        workspaceId: DEMO_WORKSPACE_ID,
        actorId: DEMO_USER_ID,
      },
    });
    const stageOutboundRes = await app.request('/internal/codemode/execute', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-workspace-id': DEMO_WORKSPACE_ID,
        'x-actor-id': DEMO_USER_ID,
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
        { tool: 'approvals.list_pending', args: {} },
        { tool: 'whatsapp.get_summary', args: {} },
        { tool: 'session.self_test', args: {} },
      ],
      readOnly: true,
    });
    const batchSig = await signHmacPayload(batchPayload, hmacSecret, undefined, {
      envelope: {
        method: 'POST',
        path: '/internal/codemode/execute-batch',
        workspaceId: DEMO_WORKSPACE_ID,
        actorId: DEMO_USER_ID,
      },
    });
    const batchRes = await app.request('/internal/codemode/execute-batch', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-workspace-id': DEMO_WORKSPACE_ID,
        'x-actor-id': DEMO_USER_ID,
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
    expect(batchBody.results[1]?.data?.['linkedWhatsAppCount']).toBe(1);
    expect(batchBody.results[2]?.data?.['ok']).toBe(true);
  });

  test('Desk chat respects membership and read-only scope and returns public turn metadata', async () => {
    const store = createMemoryHarnessStore();
    await store.seedDemoWorkspace();
    let turns = 0;
    const app = serviceClient({
      store,
      runTurn: async (input) => {
        turns++;
        expect(input.actorRole).toBe('owner');
        expect(input.locale).toBe('es-EC');
        await expect(
          input.codemodeBackend!.execute!({
            tool: 'whatsapp.send_message',
            args: {},
            readOnly: false,
          })
        ).rejects.toMatchObject({ code: 'READ_ONLY_BLOCKED' });
        return {
          text: 'Listo',
          provider: 'openai',
          model: 'configured-model',
          toolCalls: [
            {
              toolName: 'whatsapp.get_summary',
              ok: true,
              durationMs: 5,
              args: { body: 'private' },
              output: {
                token: 'private',
                uiSpec: {
                  version: '1.0',
                  blocks: [
                    { type: 'AlertBanner', tone: 'warning', title: 'Revisión', body: 'Pendiente' },
                  ],
                },
              },
            },
          ],
        };
      },
    });
    const chat = (actorId: string) =>
      app.request('/v1/chat', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          actorId,
          message: 'Estado',
          channel: 'web',
          readOnly: true,
          locale: 'es-EC',
        }),
      });
    expect((await chat('not-a-member')).status).toBe(403);
    const result = await chat(DEMO_USER_ID);
    expect(result.status).toBe(200);
    const data = await result.json();
    expect(data).toMatchObject({
      currency: (await store.getWorkspace(DEMO_WORKSPACE_ID))!.currency,
      provider: 'openai',
      model: 'configured-model',
    });
    expect(data).toMatchObject({
      toolCalls: [{ output: { blocks: [{ type: 'AlertBanner', title: 'Revisión' }] } }],
    });
    expect(JSON.stringify(data)).not.toContain('private');
    expect(turns).toBe(1);
  });

  test('POST /v1/chat runs an agent turn and returns structured response', async () => {
    const store = createMemoryHarnessStore();
    await store.seedDemoWorkspace();
    const app = serviceClient({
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

    const unconfiguredApp = serviceClient({ store, modelConfig: { env: {} } });
    const unconfiguredRes = await unconfiguredApp.request('/v1/chat', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ message: 'Give me a WhatsApp overview', channel: 'whatsapp' }),
    });
    expect(unconfiguredRes.status).toBe(503);
    expect(await unconfiguredRes.json()).toMatchObject({
      ok: false,
      code: 'PROVIDER_NOT_CONFIGURED',
      provider: 'AI_PROVIDER',
    });
  });

  test('POST /internal/alerts/evaluate enforces HMAC and submits an opted-in template only once without moving funds', async () => {
    const store = createMemoryHarnessStore();
    await store.seedDemoWorkspace();
    const hmacSecret = 'alerts-test-hmac-secret-0123456789';
    const fixedNowSecs = Math.floor(ALERT_EVAL_NOW().getTime() / 1000);
    const sentMessages: WhatsAppTemplatePayload[] = [];
    const env = {
      FX_RATES_WEBHOOK_SECRET: crypto.randomUUID(),
      FX_RATES_PAIRS: 'USD/EUR',
      WHATSAPP_ACCESS_TOKEN: 'fixture',
      WHATSAPP_PHONE_NUMBER_ID: '12345',
      WHATSAPP_FX_ALERT_TEMPLATE: 'cambio',
      WHATSAPP_FX_ALERT_LANGUAGE: 'pt_BR',
    };
    let upstreamCalls = 0;

    const app = createApiApp({
      store,
      hmacSecret,
      now: ALERT_EVAL_NOW,
      fetchImpl: (async () => {
        upstreamCalls += 1;
        throw new Error('Zero upstream calls expected');
      }) as unknown as typeof fetch,
      sendWhatsAppTemplateImpl: async (input) => {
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

    const price = JSON.stringify({
      baseCurrency: 'USD',
      quoteCurrency: 'EUR',
      rateMicros: 951500,
      observedAt: ALERT_EVAL_NOW().toISOString(),
    });
    const emptySig = await signHmacPayload(price, env.FX_RATES_WEBHOOK_SECRET, fixedNowSecs);
    const evaluate = async () =>
      app.fetch(
        await signServiceRequest(
          new Request('https://wallet.example/internal/alerts/evaluate', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: price,
          }),
          hmacSecret,
          ALERT_EVAL_NOW()
        ),
        env
      );
    const emptyRes = await evaluate();
    expect(emptyRes.status).toBe(200);
    expect(await emptyRes.json()).toEqual({
      ok: true,
      checked: 0,
      triggered: 0,
      alerts: [],
    });
    expect(upstreamCalls).toBe(0);

    const owner = await store.upsertCustomerWallet({
      customerId: 'cust_pt_alert',
      workspaceId: DEMO_WORKSPACE_ID,
      whatsappUserId: '5511912345678',
      displayName: 'Joana',
      stellarNetwork: 'stellar-testnet',
      stellarAddress: 'CAZ2WFUDXGX265LOEARFEOYYUL6F4BYWXZLGUAWZNJY3MRFPNLSZVS4S',
      stellarDeployed: true,
      arcNetwork: 'arc-testnet',
      arcAddress: '0xAbCdEf0123456789aBcDeF0123456789AbCdEf01',
      arcDeployed: true,
      passkeyCredentialId: 'cred_pt_alert_1',
      passkeyPublicKeySpki: 'spki_pt_alert_1',
      passkeyRpId: 'pasillo.example',
      passkeyCounter: 1,
      holdings: [],
      locale: 'pt-BR',
    });

    await store.linkChannelIdentity({
      workspaceId: DEMO_WORKSPACE_ID,
      userId: 'cust_pt_alert',
      channel: 'whatsapp',
      externalUserId: '5511912345678',
      setActive: true,
    });
    const triggeredAlert = await store.createFxRateAlert({
      consentBinding: await fxAlertConsent(owner, {
        baseCurrency: 'USD',
        quoteCurrency: 'EUR',
        direction: 'above',
        targetRateMicros: 900_000,
      }),
      workspaceId: DEMO_WORKSPACE_ID,
      customerId: 'cust_pt_alert',
      createdAt: ALERT_EVAL_NOW().toISOString(),
      whatsappUserId: '5511912345678',
      baseCurrency: 'USD',
      quoteCurrency: 'EUR',
      direction: 'above',
      targetRateMicros: 900_000,
      status: 'active',
    });

    const nonTriggeredAlert = await store.createFxRateAlert({
      consentBinding: await fxAlertConsent(owner, {
        baseCurrency: 'USD',
        quoteCurrency: 'EUR',
        direction: 'below',
        targetRateMicros: 800_000,
      }),
      workspaceId: DEMO_WORKSPACE_ID,
      customerId: 'cust_pt_alert',
      createdAt: ALERT_EVAL_NOW().toISOString(),
      whatsappUserId: '5511912345678',
      baseCurrency: 'USD',
      quoteCurrency: 'EUR',
      direction: 'below',
      targetRateMicros: 800_000,
      status: 'active',
    });

    const push = () =>
      app.request(
        '/v1/webhooks/fx-rates',
        {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            [HARNESS_SIGNATURE_HEADER]: emptySig.header,
          },
          body: price,
        },
        env
      );
    const results = await Promise.all([evaluate(), evaluate()]);
    expect(results.map((result) => result.status)).toEqual([200, 200]);
    const evaluations = (await Promise.all(results.map((result) => result.json()))) as Array<{
      ok: boolean;
      checked: number;
      triggered: number;
      alerts: Array<{ alertId: string; pair: string; locale: string; notified: boolean }>;
    }>;
    expect(evaluations.filter((result) => result.triggered === 0)).toHaveLength(1);
    const evalJson = evaluations.find((result) => result.triggered === 1)!;
    expect(await (await push()).json()).toEqual({ ok: true });
    expect(upstreamCalls).toBe(0);
    expect(evalJson.ok).toBe(true);
    expect(evalJson.checked).toBe(2);
    expect(evalJson.triggered).toBe(1);
    expect(evalJson.alerts[0]).toMatchObject({
      alertId: triggeredAlert.id,
      pair: 'USD/EUR',
      locale: 'pt',
      notified: true,
    });
    expect(sentMessages).toHaveLength(1);
    expect(sentMessages[0]?.to).toBe('5511912345678');
    expect(sentMessages[0]?.template).toMatchObject({
      name: 'cambio',
      language: { code: 'pt_BR' },
      components: [
        {
          type: 'body',
          parameters: [
            { type: 'text', text: 'USD/EUR' },
            { type: 'text', text: '0.9515' },
            { type: 'text', text: '0.90' },
          ],
        },
      ],
    });

    const remainingActive = await store.listFxRateAlerts({ status: 'active' });
    expect(remainingActive.map((a) => a.id)).toEqual([nonTriggeredAlert.id]);
    const triggeredList = await store.listFxRateAlerts({ status: 'triggered' });
    expect(triggeredList).toHaveLength(1);
    expect(triggeredList[0]?.lastTriggeredAt).toBe(ALERT_EVAL_NOW().toISOString());

    const pendingApprovals = await store.listPendingApprovals(DEMO_WORKSPACE_ID, 'pending');
    expect(pendingApprovals.some((p) => p.createdByUserId === 'cust_pt_alert')).toBe(false);
  });

  test('mints localized passkey approval cards with masked risk warnings and OZ v0.8.0 / vault steps for new Stellar actions', async () => {
    const store = createMemoryHarnessStore();
    await store.seedDemoWorkspace();
    const stellarAdapter = createStellarWalletAdapter({
      defaultSignatureExpirationLedger: 6_500_000,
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
      savingsVaults: 'defindex-usdc-testnet',
      fetchImpl: savingsRpc(),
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
      expect(stagedPayloads).toEqual([]);
      const invitation = await onboardRes.invite();
      expect(invitation.locale).toBe('pt');
      expect(invitation.card?.title).toBe('Boas-vindas ao Pasillo');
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
        singleTxLimitCents: 10_000,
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
    expect(mintedGuardian).toBeNull();
    expect(stagedPayloads).toHaveLength(2);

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
    expect(mintedYield?.card.body).not.toContain('%');
    const yieldStageBody = stagedPayloads[2]?.body;
    expect(yieldStageBody?.['sessionKind']).toBe('yield_deposit');
    const yieldSteps = yieldStageBody?.['steps'] as Array<{ kind: string }> | undefined;
    expect(yieldSteps?.[0]?.kind).toBe('yield_deposit');
  });

  test('unifies codemode execution onto all 33 CANONICAL_TOOL_CATALOG tools with zero drift and multilingual search', async () => {
    expect(CANONICAL_TOOL_CATALOG).toHaveLength(33);

    const store = createMemoryHarnessStore();
    await store.seedDemoWorkspace();
    const hmacSecret = 'canonical-33-hmac-secret-0123456789';
    const app = createApiApp({
      store,
      hmacSecret,
      liveRpc: false,
      fetchImpl: (async () => {
        throw new Error('Zero live network fetches allowed during canonical tool dispatch test');
      }) as unknown as typeof fetch,
    });

    const search = async (payload: object) =>
      app.fetch(
        await signServiceRequest(
          new Request('https://api.example/internal/codemode/search', {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              'x-workspace-id': DEMO_WORKSPACE_ID,
              'x-actor-id': DEMO_USER_ID,
              'x-harness-scope': 'workspace',
            },
            body: JSON.stringify(payload),
          }),
          hmacSecret
        )
      );
    const allRes = await search({ query: '*', limit: 100 });
    expect(allRes.status).toBe(200);
    const allJson = (await allRes.json()) as { tools: Array<{ name: string }> };
    expect(allJson.tools).toHaveLength(33);

    const spanishRes = await search({ query: 'retiro efectivo', limit: 5 });
    expect(spanishRes.status).toBe(200);
    const spanishJson = (await spanishRes.json()) as { tools: Array<{ name: string }> };
    expect(
      spanishJson.tools.some(
        (t) => t.name === 'wallet.stage_anchor_cashout' || t.name === 'wallet.discover_anchors'
      )
    ).toBe(true);

    const roRes = await search({ query: '*', readOnly: true, limit: 100 });
    expect(roRes.status).toBe(200);
    const roJson = (await roRes.json()) as { tools: Array<{ name: string; readOnly: boolean }> };
    expect(roJson.tools.every((t) => t.readOnly)).toBe(true);
    expect(roJson.tools.length).toBe(
      CANONICAL_TOOL_CATALOG.filter((entry) => entry.readOnly).length
    );

    const forbiddenPayload = JSON.stringify({
      tool: 'wallet.call_contract',
      args: {},
      readOnly: false,
    });
    const forbiddenSig = await signHmacPayload(forbiddenPayload, hmacSecret, undefined, {
      envelope: {
        method: 'POST',
        path: '/internal/codemode/execute',
        workspaceId: DEMO_WORKSPACE_ID,
        actorId: DEMO_USER_ID,
      },
    });
    const forbiddenRes = await app.request('/internal/codemode/execute', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-workspace-id': DEMO_WORKSPACE_ID,
        'x-actor-id': DEMO_USER_ID,
        [HARNESS_SIGNATURE_HEADER]: forbiddenSig.header,
      },
      body: forbiddenPayload,
    });
    expect(forbiddenRes.status).toBe(403);

    const dispatchOutcomes = await Promise.all(
      CANONICAL_TOOL_CATALOG.map(async (descriptor) => {
        try {
          await executeCanonicalTool(
            {
              store,
              workspaceId: DEMO_WORKSPACE_ID,
              actorId: DEMO_USER_ID,
              scope: 'workspace',
              channel: 'mcp',
              readOnly: false,
              capabilities: {
                async resolveBalances() {
                  return {
                    walletLinked: false,
                    wallet: null,
                    stellarNetwork: 'stellar-testnet',
                    totalUsdCents: 0,
                    totalEurCents: 0,
                    currencies: [],
                    balances: [],
                    updatedAt: '2026-12-25T20:00:00.000Z',
                  };
                },
              },
            },
            descriptor.name,
            {}
          );
          return null;
        } catch (err) {
          return typeof err === 'object' && err !== null && 'code' in err
            ? String((err as { code?: unknown }).code ?? '')
            : 'OTHER';
        }
      })
    );
    for (const code of dispatchOutcomes) {
      expect(code).not.toBe('UNKNOWN_TOOL');
    }
  });

  test('POST /v1/mcp/token enforces configured secret, validates workspace/scopes, and mints verifiable bearer tokens', async () => {
    const store = createMemoryHarnessStore();
    await store.seedDemoWorkspace();
    const fixedNowSecs = Math.floor(MCP_TOKEN_NOW().getTime() / 1000);

    const prevAuthSecret = process.env.AUTH_SESSION_SECRET;
    const prevHmacSecret = process.env.HARNESS_HMAC_SECRET;
    delete process.env.AUTH_SESSION_SECRET;
    delete process.env.HARNESS_HMAC_SECRET;
    try {
      const unconfiguredApp = createApiApp({ store, now: MCP_TOKEN_NOW });
      const unconfiguredRes = await unconfiguredApp.request('/v1/mcp/token', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ workspaceId: DEMO_WORKSPACE_ID }),
      });
      expect(unconfiguredRes.status).toBe(503);
      const unconfiguredJson = (await unconfiguredRes.json()) as { code: string };
      expect(unconfiguredJson.code).toBe('PROVIDER_NOT_CONFIGURED');
    } finally {
      if (prevAuthSecret !== undefined) process.env.AUTH_SESSION_SECRET = prevAuthSecret;
      if (prevHmacSecret !== undefined) process.env.HARNESS_HMAC_SECRET = prevHmacSecret;
    }

    const authSecret = 'mcp-session-secret-for-unit-test-0123456789';
    const hmacSecret = 'mcp-hmac-secret-for-unit-test-0123456789';
    const app = createApiApp({
      store,
      authSessionSecret: authSecret,
      hmacSecret,
      now: MCP_TOKEN_NOW,
    });

    const unauthRes = await app.request('/v1/mcp/token', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ workspaceId: DEMO_WORKSPACE_ID }),
    });
    expect(unauthRes.status).toBe(401);

    const signedPost = async (payload: Record<string, unknown>) => {
      const raw = JSON.stringify(payload);
      const sig = await signHmacPayload(raw, hmacSecret, fixedNowSecs, {
        envelope: { method: 'POST', path: '/v1/mcp/token' },
      });
      return app.request('/v1/mcp/token', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          [HARNESS_SIGNATURE_HEADER]: sig.header,
        },
        body: raw,
      });
    };

    const unknownWsRes = await signedPost({ workspaceId: 'ws_does_not_exist' });
    expect(unknownWsRes.status).toBe(404);

    const invalidToolsetRes = await signedPost({
      workspaceId: DEMO_WORKSPACE_ID,
      toolsets: ['bogus_toolset'],
    });
    expect(invalidToolsetRes.status).toBe(400);

    const okRes = await signedPost({
      sub: DEMO_USER_ID,
      workspaceId: DEMO_WORKSPACE_ID,
      scope: 'personal',
      readOnly: true,
      toolsets: ['whatsapp', 'wallet', 'wallet'],
      ttlSeconds: 900,
    });
    expect(okRes.status).toBe(200);
    expect(okRes.headers.get('cache-control')).toBe('no-store');
    const okBody = (await okRes.json()) as {
      ok: boolean;
      token: string;
      expiresAt: string;
      claims: {
        sub: string;
        workspaceId: string;
        scope: string;
        readOnly: boolean;
        toolsets: string[];
        iat: number;
        exp: number;
      };
    };
    expect(okBody.ok).toBe(true);
    expect(okBody.token).toStartWith('pas_mcp_v1.');
    expect(okBody.claims.sub).toBe(DEMO_USER_ID);
    expect(okBody.claims.scope).toBe('personal');
    expect(okBody.claims.readOnly).toBe(true);
    expect(okBody.claims.toolsets).toEqual(['whatsapp', 'wallet']);
    expect(okBody.claims.exp - okBody.claims.iat).toBe(900);

    const verified = await verifyMcpBearerToken(
      `Bearer ${okBody.token}`,
      authSecret,
      fixedNowSecs + 10
    );
    expect(verified.ok).toBe(true);
    if (verified.ok) {
      expect(verified.claims.sub).toBe(DEMO_USER_ID);
      expect(verified.claims.workspaceId).toBe(DEMO_WORKSPACE_ID);
      expect(verified.claims.readOnly).toBe(true);
      expect(verified.claims.toolsets).toEqual(['whatsapp', 'wallet']);
    }

    const expired = await verifyMcpBearerToken(
      `Bearer ${okBody.token}`,
      authSecret,
      fixedNowSecs + 901
    );
    expect(expired).toEqual({ ok: false, reason: 'expired' });
  });

  test('renders GET /v1/receipts/:code.png and .svg and dispatches HMAC-protected settlement notifications with PNG + template fallback', async () => {
    const store = createMemoryHarnessStore();
    await store.seedDemoWorkspace();
    const hmacSecret = 'settlement-notif-hmac-secret-0123456789';
    const fixedNowSecs = Math.floor(SETTLEMENT_NOTIF_NOW().getTime() / 1000);

    await store.upsertCustomerWallet({
      customerId: 'cust_ec_sender',
      workspaceId: DEMO_WORKSPACE_ID,
      whatsappUserId: '593991112233',
      displayName: 'Mateo',
      stellarNetwork: 'stellar-testnet',
      stellarAddress: 'CAZ2WFUDXGX265LOEARFEOYYUL6F4BYWXZLGUAWZNJY3MRFPNLSZVS4S',
      stellarDeployed: true,
      arcNetwork: 'arc-testnet',
      arcAddress: '0xAbCdEf0123456789aBcDeF0123456789AbCdEf01',
      arcDeployed: true,
      passkeyCredentialId: 'cred_ec_1',
      passkeyPublicKeySpki: 'spki_ec_1',
      passkeyRpId: 'pasillo.example',
      passkeyCounter: 1,
      holdings: [],
      locale: 'es-EC',
    });

    const referrerCode = await store.getOrCreateReferralCode(DEMO_WORKSPACE_ID, 'cust_referrer_1');
    const claimed = await store.claimReferral(referrerCode.referralCode, 'cust_ec_sender');
    expect(claimed?.status).toBe('claimed');

    const beneficiary = await store.upsertBeneficiary({
      workspaceId: DEMO_WORKSPACE_ID,
      customerId: 'cust_ec_sender',
      fullName: 'Rosa Paredes',
      countryCode: 'EC',
      city: 'Quito',
      deliveryRail: 'mobile_wallet',
      bankCode: 'deuna',
      bankName: 'Deuna',
      accountType: 'savings',
      accountNumber: '1200456789',
      documentId: '1710034065',
    });

    await enableReceipts(store, 'cust_ec_sender', SETTLEMENT_NOTIF_NOW());
    const settlement = await store.saveRemittanceSettlement({
      settlementId: 'stl_ec_receipt_1',
      workspaceId: DEMO_WORKSPACE_ID,
      customerId: 'cust_ec_sender',
      quoteId: 'q_ec_1',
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
      walletTxHash: 'a'.repeat(64),
      idempotencyKey: 'idem_receipt_1',
      status: 'paid',
      referenceCode: 'PASILLO-RCPT1001',
      providerName: 'Deuna',
      providerReference: 'SEP24-998877',
    });

    const sentImages: SendWhatsAppImageMessageInput[] = [];
    const sentTemplates: WhatsAppTemplatePayload[] = [];
    let forceWindowExpired = false;
    const callbacks: string[] = [];
    const appSecret = crypto.randomUUID();

    const app = createApiApp({
      store,
      hmacSecret,
      appBaseUrl: 'https://api.pasillo.example',
      adapterConfig: {
        whatsappAccessToken: 'wa_token_test',
        whatsappAppSecret: appSecret,
        whatsappPhoneNumberId: '100200300',
      },
      now: SETTLEMENT_NOTIF_NOW,
      sendWhatsAppImageImpl: async (input, opts) => {
        callbacks.push(opts.callbackData!);
        sentImages.push(input);
        if (forceWindowExpired) {
          return {
            ok: false,
            status: 400,
            error: '(#131047) Re-engagement message',
            classification: {
              kind: 'terminal_recipient_or_payload',
              code: 131047,
              httpStatus: 400,
              reason: 'WhatsApp 24-hour customer service window expired; UTILITY template required',
              retryable: false,
              alertOps: false,
            },
          };
        }
        return {
          ok: true,
          status: 200,
          messageId: 'wamid.img.receipt.1',
          responseBody: { messages: [{ id: 'wamid.img.receipt.1' }] },
        };
      },
      sendWhatsAppTemplateImpl: async (payload, opts) => {
        callbacks.push(opts.callbackData!);
        sentTemplates.push(payload);
        return {
          ok: true,
          status: 200,
          messageId: 'wamid.tpl.receipt.1',
          responseBody: { messages: [{ id: 'wamid.tpl.receipt.1' }] },
        };
      },
    });

    const links = await receiptLinks(settlement, hmacSecret, SETTLEMENT_NOTIF_NOW());
    const pngRes = await app.request(links.receiptPngUrl);
    expect(pngRes.status).toBe(200);
    expect(pngRes.headers.get('content-type')).toBe('image/png');
    const pngBytes = new Uint8Array(await pngRes.arrayBuffer());
    expect(Array.from(pngBytes.slice(0, 8))).toEqual([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    ]);

    const svgRes = await app.request(links.receiptSvgUrl);
    expect(svgRes.status).toBe(200);
    expect(svgRes.headers.get('content-type')).toContain('image/svg+xml');
    const svgText = await svgRes.text();
    expect(svgText).toContain('<svg');
    expect(svgText).toContain('PASILLO-RCPT1001');
    expect(svgText).toContain('Rosa Paredes');
    expect(svgText).toContain('****6789');

    expect((await app.request('/v1/receipts/PASILLO-RCPT1001.jpg')).status).toBe(404);
    expect((await app.request('/v1/receipts/UNKNOWN-REF.png')).status).toBe(404);

    const unsignedNotif = await app.request('/v1/internal/notifications/settlement', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ settlementId: settlement.settlementId }),
    });
    expect(unsignedNotif.status).toBe(401);

    const notifPayload = JSON.stringify({ settlementId: settlement.settlementId });
    const signNotice = (body: string) =>
      signHmacPayload(body, hmacSecret, fixedNowSecs, {
        envelope: { method: 'POST', path: '/v1/internal/notifications/settlement' },
      });
    const notifSig = await signNotice(notifPayload);
    const notifRes = await app.request(
      '/v1/internal/notifications/settlement',
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          [HARNESS_SIGNATURE_HEADER]: notifSig.header,
        },
        body: notifPayload,
      },
      { REFERRAL_REWARD_CENTS: '500' }
    );
    expect(notifRes.status).toBe(200);
    const notifJson = (await notifRes.json()) as {
      ok: boolean;
      accepted: boolean;
      method: string;
      fallbackAttempted: boolean;
      referralQualified: boolean;
      receiptPngUrl: string;
      caption: string;
    };
    expect(notifJson.ok).toBe(true);
    expect(notifJson.accepted).toBe(true);
    expect(notifJson).not.toHaveProperty('delivered');
    const metadata = async () =>
      (await store.getRemittanceSettlement(settlement.settlementId))!.metadata;
    expect((await metadata())['whatsappNotice']).toBe('accepted');
    const postDelivery = async (status: string) => {
      const raw = JSON.stringify({
        entry: [
          {
            changes: [
              {
                value: {
                  metadata: { phone_number_id: '100200300' },
                  statuses: [
                    {
                      id: 'wamid.img.receipt.1',
                      recipient_id: '593991112233',
                      biz_opaque_callback_data: callbacks[0],
                      status,
                      timestamp: String(fixedNowSecs),
                    },
                  ],
                },
              },
            ],
          },
        ],
      });
      const response = await app.request('/v1/channels/whatsapp/webhook', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-hub-signature-256': await signWhatsAppPayload(raw, appSecret),
        },
        body: raw,
      });
      expect(response.status).toBe(200);
    };
    await postDelivery('delivered');
    await postDelivery('failed');
    expect((await metadata())['whatsappNotice']).toBe('delivered');
    expect(notifJson.method).toBe('image');
    expect(notifJson.fallbackAttempted).toBe(false);
    expect(notifJson.referralQualified).toBe(true);
    expect(notifJson.receiptPngUrl).toStartWith(
      'https://api.pasillo.example/v1/receipts/PASILLO-RCPT1001.png?grant='
    );
    expect(notifJson.caption).toContain('PASILLO-RCPT1001');
    expect(notifJson.caption).toContain('Rosa Paredes');
    expect(notifJson.caption).not.toContain('min.');
    for (const [i, overrides] of [
      { sendCurrency: 'MXN' },
      { walletTxHash: 'invalid' },
      { sendAmountCents: -10 },
      { metadata: { intentId: 'missing' } },
    ].entries()) {
      const invalid = await store.saveRemittanceSettlement({
        ...settlement,
        settlementId: 'bad_stl_' + i,
        referenceCode: 'BAD-' + i,
        idempotencyKey: 'idem_bad_' + i,
        ...overrides,
      });
      const body = JSON.stringify({ settlementId: invalid.settlementId });
      const invalidNotice = await app.request('/v1/internal/notifications/settlement', {
        method: 'POST',
        body,
        headers: {
          'content-type': 'application/json',
          [HARNESS_SIGNATURE_HEADER]: (await signNotice(body)).header,
        },
      });
      expect(invalidNotice.status).toBe(409);
      expect(
        (
          await app.request(
            (await receiptLinks(invalid, hmacSecret, SETTLEMENT_NOTIF_NOW())).receiptPngUrl
          )
        ).status
      ).toBe(404);
    }
    expect(sentImages).toHaveLength(1);
    const firstImg = sentImages[0]!;
    expect('bytes' in firstImg).toBe(true);
    if ('bytes' in firstImg) {
      expect(Array.from(firstImg.bytes.slice(0, 4))).toEqual([0x89, 0x50, 0x4e, 0x47]);
    }

    const referrerList = await store.listReferralsByReferrer('cust_referrer_1');
    expect(referrerList.some((r) => r.status === 'qualified' && r.rewardCents === 500)).toBe(true);

    const duplicate = await app.request('/v1/internal/notifications/settlement', {
      method: 'POST',
      headers: { [HARNESS_SIGNATURE_HEADER]: notifSig.header },
      body: notifPayload,
    });
    expect(await duplicate.json()).toMatchObject({ ok: true, duplicate: true });
    expect(sentImages).toHaveLength(1);
    const altered = JSON.stringify({
      settlementId: settlement.settlementId,
      status: 'cancelled',
      recipientWaId: '15550100001',
    });
    const rewrite = await app.request('/v1/internal/notifications/settlement', {
      method: 'POST',
      headers: { [HARNESS_SIGNATURE_HEADER]: (await signNotice(altered)).header },
      body: altered,
    });
    expect(rewrite.status).toBe(400);
    expect((await store.getRemittanceSettlement(settlement.settlementId))?.status).toBe('paid');
    const second = await store.saveRemittanceSettlement({
      ...settlement,
      settlementId: 'stl_receipt_2',
      quoteId: 'q_2',
      walletTxHash: 'b'.repeat(64),
      referenceCode: 'PASILLO-RCPT1002',
      idempotencyKey: 'idem_receipt_2',
    });
    const secondPayload = JSON.stringify({ settlementId: second.settlementId });
    forceWindowExpired = true;
    const fallbackRes = await app.request(
      '/v1/internal/notifications/settlement',
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          [HARNESS_SIGNATURE_HEADER]: (await signNotice(secondPayload)).header,
        },
        body: secondPayload,
      },
      { WHATSAPP_RECEIPT_TEMPLATE: 'receipt_test_approved' }
    );
    expect(fallbackRes.status).toBe(200);
    const fallbackJson = (await fallbackRes.json()) as {
      ok: boolean;
      accepted: boolean;
      method: string;
      fallbackAttempted: boolean;
      messageId: string;
    };
    expect(fallbackJson.ok).toBe(true);
    expect(fallbackJson.accepted).toBe(true);
    expect(fallbackJson.method).toBe('template');
    expect(fallbackJson.fallbackAttempted).toBe(true);
    expect(fallbackJson.messageId).toBe('wamid.tpl.receipt.1');
    expect(sentTemplates).toHaveLength(1);
    expect(sentTemplates[0]?.template.name).toBe('receipt_test_approved');
    expect(sentTemplates[0]?.template.components.map((c) => c.type)).toEqual(['body']);
    expect(callbacks[1]).toMatch(/^pasillo:v1:/);
    expect(callbacks[1]).toBe(callbacks[2]);
    expect(callbacks[1]).not.toBe(callbacks[0]);
  });

  test('executes canonical beneficiary CRUD, real wallet balances, session delegations, anchors, receipts, and fails closed with PROVIDER_NOT_CONFIGURED', async () => {
    const store = createMemoryHarnessStore();
    await store.createWorkspace({
      id: DEMO_WORKSPACE_ID,
      name: 'Code Mode',
      ownerUserId: 'cust_live_1',
    });
    const hmacSecret = 'codemode-live-tools-secret-0123456789';
    const app = createApiApp({
      store,
      hmacSecret,
      approvalPublicUrl: 'https://pasillo.example',
      approvalRpId: 'pasillo.example',
      stellarAdapter: createStellarWalletAdapter({
        defaultSignatureExpirationLedger: 6_000_000,
        fetchImpl: Object.assign(
          async (_: RequestInfo | URL, init?: RequestInit) => {
            const request = JSON.parse(String(init?.body));
            if (request.method !== 'simulateTransaction')
              throw new Error('Unexpected wallet broadcast');
            return Response.json({
              jsonrpc: '2.0',
              id: request.id,
              result: {
                latestLedger: 5_999_900,
                minResourceFee: '130000',
                results: [{ xdr: nativeToScVal(1_250_000_000n, { type: 'i128' }).toXdr('base64') }],
              },
            });
          },
          { preconnect: () => {} }
        ),
      }),
      fetchImpl: Object.assign(
        async (_: RequestInfo | URL, init?: RequestInit) => {
          const req = JSON.parse(String(init?.body ?? '{}'));
          if (req.method === 'simulateTransaction')
            return Response.json({
              result: {
                results: [{ xdr: nativeToScVal(1_250_000_000n, { type: 'i128' }).toXdr('base64') }],
              },
            });
          if (req.method === 'eth_chainId')
            return Response.json({ jsonrpc: '2.0', id: req.id, result: '0x4cef52' });
          if (req.method === 'eth_call')
            return Response.json({ jsonrpc: '2.0', id: req.id, result: '0x' + '0'.repeat(64) });
          throw new Error('Unconfigured test provider');
        },
        { preconnect: () => {} }
      ),
      adapterConfig: {},
      visionConfig: {},
      providers: {},
    });

    async function callTool(
      tool: string,
      args: Record<string, unknown>,
      options?: { readonly actorId?: string; readonly readOnly?: boolean }
    ) {
      const payload = JSON.stringify({
        tool,
        args,
        readOnly: options?.readOnly ?? false,
      });
      const sig = await signHmacPayload(payload, hmacSecret, undefined, {
        envelope: {
          method: 'POST',
          path: '/internal/codemode/execute',
          workspaceId: DEMO_WORKSPACE_ID,
          actorId: options?.actorId ?? 'cust_live_1',
        },
      });
      const res = await app.request(
        '/internal/codemode/execute',
        {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            [HARNESS_SIGNATURE_HEADER]: sig.header,
            'x-workspace-id': DEMO_WORKSPACE_ID,
            'x-actor-id': options?.actorId ?? 'cust_live_1',
          },
          body: payload,
        },
        {
          HARNESS_HMAC_SECRET: hmacSecret,
          STELLAR_LIVE_RPC:
            tool === 'wallet.get_fiat_balance' || tool === 'whatsapp.get_wallet' ? 'true' : 'false',
        }
      );
      return { status: res.status, body: (await res.json()) as Record<string, unknown> };
    }

    const unlinkedBal = await callTool('wallet.get_fiat_balance', {}, { readOnly: true });
    expect(unlinkedBal.status).toBe(200);
    expect((unlinkedBal.body['data'] as Record<string, unknown>)['walletLinked']).toBe(false);
    expect((unlinkedBal.body['data'] as Record<string, unknown>)['totalAvailableCents']).toBe(0);

    await store.upsertCustomerWallet({
      customerId: 'cust_live_1',
      workspaceId: DEMO_WORKSPACE_ID,
      whatsappUserId: '593990009988',
      displayName: 'Sofia',
      stellarNetwork: 'stellar-testnet',
      stellarAddress: 'CAZ2WFUDXGX265LOEARFEOYYUL6F4BYWXZLGUAWZNJY3MRFPNLSZVS4S',
      stellarDeployed: true,
      arcNetwork: 'arc-testnet',
      arcAddress: '0xAbCdEf0123456789aBcDeF0123456789AbCdEf01',
      arcDeployed: true,
      passkeyCredentialId: 'cred_live_1',
      passkeyPublicKeySpki: 'spki_live_1',
      passkeyRpId: 'pasillo.example',
      passkeyCounter: 1,
      holdings: [],
      locale: 'es-EC',
    });

    const realBal = await callTool('wallet.get_fiat_balance', {}, { readOnly: true });
    expect(realBal.status).toBe(200);
    expect((realBal.body['data'] as Record<string, unknown>)['walletLinked']).toBe(true);
    expect((realBal.body['data'] as Record<string, unknown>)['totalAvailableCents']).toBe(12_500);

    const waWallet = await callTool('whatsapp.get_wallet', {}, { readOnly: true });
    expect(waWallet.status).toBe(200);
    expect((waWallet.body['data'] as Record<string, unknown>)['available']).toBe(true);
    expect(waWallet.body['data']).toMatchObject({
      balances: [
        { currency: 'USD', availableCents: 12_500 },
        { currency: 'EUR', availableCents: 12_500 },
      ],
      unquotedCurrencies: ['EUR'],
      totalDisplayUsdCents: null,
    });

    const badCedula = await callTool('wallet.save_beneficiary', {
      fullName: 'Invalid Cedula',
      countryCode: 'EC',
      payoutMethod: 'mobile_wallet',
      bankName: 'Deuna',
      accountNumber: '1234567890',
      documentId: '1710034069',
    });
    expect(badCedula.status).toBe(400);
    expect((badCedula.body['error'] as Record<string, unknown>)['code']).toBe(
      'INVALID_ECUADOR_DOCUMENT'
    );

    const badClabe = await callTool('wallet.save_beneficiary', {
      fullName: 'Invalid CLABE',
      countryCode: 'MX',
      payoutMethod: 'bank_deposit',
      bankName: 'BBVA',
      accountType: 'clabe',
      accountNumber: '032180000118359710',
    });
    expect(badClabe.status).toBe(400);
    expect((badClabe.body['error'] as Record<string, unknown>)['code']).toBe(
      'INVALID_MEXICAN_CLABE'
    );

    const savedEc = await callTool('wallet.save_beneficiary', {
      fullName: 'Elena Vargas',
      alias: 'Mama',
      countryCode: 'EC',
      payoutMethod: 'cash_pickup',
      bankName: 'MoneyGram Access',
      accountType: 'savings',
      accountNumber: '1009988776',
      documentId: '1710034065',
      city: 'Quito',
    });
    expect(savedEc.status).toBe(200);
    const ecBen = (savedEc.body['data'] as { beneficiary: { id: string; accountLast4: string } })
      .beneficiary;
    expect(ecBen.accountLast4).toBe('8776');

    const savedMx = await callTool('wallet.save_beneficiary', {
      fullName: 'Carlos Mendez',
      countryCode: 'MX',
      payoutMethod: 'bank_deposit',
      bankName: 'BBVA Mexico',
      accountType: 'clabe',
      accountNumber: '032180000118359719',
      city: 'CDMX',
    });
    expect(savedMx.status).toBe(200);

    const listed = await callTool(
      'wallet.list_beneficiaries',
      { countryCode: 'EC' },
      { readOnly: true }
    );
    expect(listed.status).toBe(200);
    expect((listed.body['data'] as { count: number }).count).toBe(1);

    const ecQuote = await callTool(
      'wallet.quote_remittance',
      {
        sendAmountCents: 5_000,
        sendCurrency: 'USD',
        corridor: 'US-EC',
        payoutMethod: 'cash_pickup',
      },
      { readOnly: true }
    );
    expect(ecQuote.status).toBe(503);
    expect(ecQuote.body['error']).toMatchObject({ code: 'PROVIDER_NOT_CONFIGURED' });

    const stagedDel = await callTool('wallet.stage_session_delegation', {
      delegateLabel: 'Weekly family allowance',
      maxPerTxCents: 5_000,
      maxDailyCents: 15_000,
      allowedActions: ['wallet.prepare_remittance'],
      recurrence: 'weekly',
    });
    expect(stagedDel.status).toBe(200);
    const delId = (stagedDel.body['data'] as { delegationId: string }).delegationId;
    expect(delId.length).toBeGreaterThan(0);
    const { elicitation, approval } = stagedDel.body['data'] as {
      elicitation: { url: string; intentId: string };
      approval: { id: string };
    };
    expect((await store.getWalletApprovalForRequest('cust_live_1', approval.id))?.intentId).toBe(
      elicitation.intentId
    );
    const challenge = await app.request(
      '/v1/approvals/' + elicitation.intentId + '/prepare' + new URL(elicitation.url).search
    );
    expect(challenge.status).toBe(200);
    expect(await challenge.json()).toMatchObject({
      ok: true,
      sessionKind: 'session_delegation',
      hasRegisteredPasskey: true,
    });

    const listDels = await callTool(
      'wallet.list_session_delegations',
      { status: 'pending' },
      { readOnly: true }
    );
    expect(listDels.status).toBe(200);
    expect((listDels.body['data'] as { count: number }).count).toBe(1);

    const anchorsRes = await callTool(
      'wallet.discover_anchors',
      { network: 'stellar-mainnet' },
      { readOnly: true }
    );
    expect(anchorsRes.status).toBe(200);
    expect((anchorsRes.body['data'] as { count: number }).count).toBeGreaterThan(0);

    const readyWithdrawal = await store.saveAnchorSession({
      customerId: 'cust_live_1',
      workspaceId: DEMO_WORKSPACE_ID,
      network: 'stellar-testnet',
      walletAddress: (await store.getCustomerWallet('cust_live_1'))!.stellarAddress,
      anchorDomain: 'testanchor.stellar.org',
      kind: 'withdraw',
      assetCode: 'USDC',
      amountCents: 5000,
      externalTxId: 'sep_test_1',
      expiresAt: new Date(Date.now() + 300000).toISOString(),
    });
    await store.updateAnchorSessionStatus(readyWithdrawal.id, {
      expectedRevision: 0,
      status: 'pending_user_transfer_start',
      settlement: {
        providerStatus: 'pending_user_transfer_start',
        counterparty: 'GCUZ6YLL5RQBTYLTTQLPCM73C5XAIUGK2TIMWQH7HPSGWVS2KJ2F3CHS',
      },
    });
    const anchorCashoutRes = await callTool('wallet.stage_anchor_cashout', {
      anchorSessionId: readyWithdrawal.id,
      amountCents: 5_000,
      currency: 'USD',
      destinationCity: 'Quito',
    });
    expect(anchorCashoutRes.status).toBe(200);
    expect(
      (anchorCashoutRes.body['data'] as { approval: { actionType: string } }).approval.actionType
    ).toBe('wallet.anchor_cashout');

    const anchorSettlement = await store.saveRemittanceSettlement({
      settlementId: 'stl_live_anchor_1',
      workspaceId: DEMO_WORKSPACE_ID,
      customerId: 'cust_live_1',
      quoteId: 'q_live_anchor_1',
      corridor: 'US-EC',
      deliveryRail: 'cash_pickup',
      sendCurrency: 'USD',
      receiveCurrency: 'USD',
      sendAmountCents: 5_000,
      feeCents: 25,
      receiveAmountCents: 4_975,
      fxRate: '1.000000',
      sourceChain: 'XLM',
      walletTxHash: 'c'.repeat(64),
      idempotencyKey: 'idem_live_anchor_1',
      status: 'anchor_pending',
      referenceCode: 'PASILLO-ANC0001',
      providerName: 'Stellar SEP-24 Anchor',
    });

    const transferStatusRes = await callTool(
      'wallet.get_transfer_status',
      { transferId: anchorSettlement.settlementId },
      { readOnly: true }
    );
    expect(transferStatusRes.status).toBe(200);
    expect((transferStatusRes.body['data'] as { status: string }).status).toBe('processing');

    const receiptRes = await callTool(
      'wallet.get_receipt',
      { receiptId: anchorSettlement.referenceCode },
      { readOnly: true }
    );
    expect(receiptRes.status).toBe(200);
    expect(
      (receiptRes.body['data'] as { found: boolean; receipt: { status: string } }).receipt.status
    ).toBe('processing');

    const removedToolNames = [
      'wallet.detect_topup_operator',
      'wallet.stage_topup',
      'wallet.list_billers',
      'wallet.stage_bill_payment',
      'wallet.stage_card_onramp',
    ] as const;
    const removedResults = await Promise.all(removedToolNames.map((name) => callTool(name, {})));
    for (const res of removedResults) {
      expect(res.status).toBe(404);
      expect((res.body['error'] as Record<string, unknown>)['code']).toBe('UNKNOWN_TOOL');
    }

    const providerFailClosedCases: ReadonlyArray<readonly [string, Record<string, unknown>]> = [
      ['wallet.start_kyc', {}],
      [
        'wallet.quote_remittance',
        { sendAmountCents: 10_000, sendCurrency: 'USD', corridor: 'US-MX' },
      ],
    ];

    const failClosedResults = await Promise.all(
      providerFailClosedCases.map(([toolName, args]) => callTool(toolName, args))
    );
    for (const res of failClosedResults) {
      expect(res.status).toBe(503);
      expect((res.body['error'] as Record<string, unknown>)['code']).toBe(
        'PROVIDER_NOT_CONFIGURED'
      );
    }
  });

  test('wires WhatsApp Flow IDs and Vision OCR config into createWhatsAppBot and attributes referral codes on onboarding', async () => {
    const store = createMemoryHarnessStore();
    await store.seedDemoWorkspace();
    const waSecret = 'flow-vision-wa-secret';

    const referrer = await store.getOrCreateReferralCode(DEMO_WORKSPACE_ID, 'cust_referrer_wa');
    await store.upsertCustomerWallet({
      customerId: 'wa_593995554433',
      workspaceId: DEMO_WORKSPACE_ID,
      whatsappUserId: '593995554433',
      displayName: 'Lucia',
      stellarNetwork: 'stellar-testnet',
      stellarAddress: 'CAZ2WFUDXGX265LOEARFEOYYUL6F4BYWXZLGUAWZNJY3MRFPNLSZVS4S',
      stellarDeployed: true,
      arcNetwork: 'arc-testnet',
      arcAddress: '0xAbCdEf0123456789aBcDeF0123456789AbCdEf01',
      arcDeployed: true,
      passkeyCredentialId: 'cred_lucia',
      passkeyPublicKeySpki: 'spki_lucia',
      passkeyRpId: 'pasillo.example',
      passkeyCounter: 1,
      holdings: [],
      locale: 'es',
    });

    const capturedTurns: string[] = [];
    const flowNowSec = Math.floor(FLOW_VISION_NOW().getTime() / 1000);
    const app = createApiApp({
      store,
      now: FLOW_VISION_NOW,
      liveRpc: false,
      adapterConfig: {
        whatsappAppSecret: waSecret,
        whatsappAccessToken: 'wa_meta_token_test',
      },
      approvalService: {
        async fetch() {
          return Response.json(
            {
              ok: true,
              onboardingUrl:
                'https://approve.pasillo.example/onboard/onb_ref_1?token=tok_ref_12345678',
            },
            { status: 201 }
          );
        },
      },
      runTurn: async (input) => {
        capturedTurns.push(input.attachedText ?? '');
        return {
          text: 'Recibido',
          reactionOutcome: 'completed',
          injectionFlagged: false,
        };
      },
      fetchImpl: (async (input: RequestInfo | URL) => {
        const url =
          typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        if (url.startsWith('https://graph.facebook.com/')) {
          return Response.json({
            url: 'https://lookaside.fbsbx.com/whatsapp_business/attachments/?mid=img_1',
            mime_type: 'image/jpeg',
          });
        }
        if (url.startsWith('https://lookaside.fbsbx.com/')) {
          return new Response(new Uint8Array([0xff, 0xd8, 0xff, 0xd9]), {
            status: 200,
            headers: { 'content-type': 'image/jpeg' },
          });
        }
        if (url.startsWith('https://generativelanguage.googleapis.com/')) {
          return Response.json({
            candidates: [
              {
                content: {
                  parts: [
                    {
                      text: JSON.stringify({
                        kind: 'bank_slip',
                        summary: 'Deuna transfer slip for Rosa',
                        bankName: 'Deuna',
                        accountNumber: '1200456789',
                        holderName: 'Rosa Paredes',
                      }),
                    },
                  ],
                },
              },
            ],
          });
        }
        throw new Error(`Unexpected fetch URL: ${url}`);
      }) as unknown as typeof fetch,
    });

    const flowRaw = JSON.stringify({
      entry: [
        {
          changes: [
            {
              value: {
                contacts: [{ wa_id: '593995554433', profile: { name: 'Lucia' } }],
                messages: [
                  {
                    id: 'wamid.flow.1',
                    from: '593995554433',
                    timestamp: String(flowNowSec - 10),
                    type: 'interactive',
                    interactive: {
                      type: 'button_reply',
                      button_reply: { id: PASILLO_ACTION_IDS.sendGuide, title: 'Enviar dinero' },
                    },
                  },
                ],
              },
            },
          ],
        },
      ],
    });
    const flowSig = await signWhatsAppPayload(flowRaw, waSecret);
    const flowRes = await app.fetch(
      new Request('http://localhost/v1/channels/whatsapp/webhook', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-hub-signature-256': flowSig,
        },
        body: flowRaw,
      }),
      { WHATSAPP_FLOW_WALLET_SEND_ID: 'flow_send_live_123' }
    );
    expect(flowRes.status).toBe(200);
    const flowJson = (await flowRes.json()) as {
      rendered: {
        type: string;
        interactive?: { type: string; action?: { parameters?: { flow_id?: string } } };
      };
    };
    expect(flowJson.rendered.type).toBe('interactive');
    expect(flowJson.rendered.interactive?.type).toBe('flow');
    expect(flowJson.rendered.interactive?.action?.parameters?.flow_id).toBe('flow_send_live_123');

    const imgRaw = JSON.stringify({
      entry: [
        {
          changes: [
            {
              value: {
                contacts: [{ wa_id: '593995554433', profile: { name: 'Lucia' } }],
                messages: [
                  {
                    id: 'wamid.img.ocr.1',
                    from: '593995554433',
                    timestamp: String(flowNowSec - 8),
                    type: 'image',
                    image: {
                      id: 'media_bank_slip_1',
                      mime_type: 'image/jpeg',
                      caption: 'Guarda esta cuenta',
                    },
                  },
                ],
              },
            },
          ],
        },
      ],
    });
    const imgSig = await signWhatsAppPayload(imgRaw, waSecret);
    const imgRes = await app.fetch(
      new Request('http://localhost/v1/channels/whatsapp/webhook', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-hub-signature-256': imgSig,
        },
        body: imgRaw,
      }),
      { GOOGLE_GENERATIVE_AI_API_KEY: 'test-gemini-vision-key' }
    );
    expect(imgRes.status).toBe(200);
    expect(capturedTurns[0]).toContain('Deuna');
    expect(capturedTurns[0]).toContain('1200456789');

    const onboardRefRaw = JSON.stringify({
      entry: [
        {
          changes: [
            {
              value: {
                contacts: [{ wa_id: '593997776655', profile: { name: 'Nuevo Usuario' } }],
                messages: [
                  {
                    id: 'wamid.ref.onboard.1',
                    from: '593997776655',
                    timestamp: String(flowNowSec - 5),
                    type: 'text',
                    text: { body: `Hola vengo referido con codigo ${referrer.referralCode}` },
                  },
                ],
              },
            },
          ],
        },
      ],
    });
    const onboardRefSig = await signWhatsAppPayload(onboardRefRaw, waSecret);
    const onboardRefRes = await app.request('/v1/channels/whatsapp/webhook', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-hub-signature-256': onboardRefSig,
      },
      body: onboardRefRaw,
    });
    expect(onboardRefRes.status).toBe(200);

    const updatedRef = await store.getReferralByCode(referrer.referralCode);
    expect(updatedRef?.status).toBe('claimed');
    expect(updatedRef?.referredCustomerId).toBe((await walletIdentity('593997776655')).customerId);
  });

  test('INV-06: fails closed with 503 HMAC_NOT_CONFIGURED when HARNESS_HMAC_SECRET is missing and rejects dev fallback signatures', async () => {
    const store = createMemoryHarnessStore();
    await store.seedDemoWorkspace();
    const prevHmac = process.env.HARNESS_HMAC_SECRET;
    delete process.env.HARNESS_HMAC_SECRET;

    try {
      const app = createApiApp({ store, liveRpc: false });
      const oldDevSecret = 'dev-local-hmac-secret-change-in-production';
      const payload = JSON.stringify({ tool: 'whatsapp.get_summary', args: {}, readOnly: true });
      const devSigned = await signHmacPayload(payload, oldDevSecret, undefined, {
        envelope: {
          method: 'POST',
          path: '/internal/codemode/execute',
          workspaceId: DEMO_WORKSPACE_ID,
          actorId: DEMO_USER_ID,
        },
      });

      const execRes = await app.request('/internal/codemode/execute', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-workspace-id': DEMO_WORKSPACE_ID,
          'x-actor-id': DEMO_USER_ID,
          [HARNESS_SIGNATURE_HEADER]: devSigned.header,
        },
        body: payload,
      });
      expect(execRes.status).toBe(503);
      expect(await execRes.json()).toMatchObject({
        ok: false,
        code: 'HMAC_NOT_CONFIGURED',
      });

      const searchBody = JSON.stringify({ query: 'wallet' });
      const searchSig = await signHmacPayload(searchBody, oldDevSecret, undefined, {
        envelope: { method: 'POST', path: '/internal/codemode/search' },
      });
      const searchRes = await app.request('/internal/codemode/search', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          [HARNESS_SIGNATURE_HEADER]: searchSig.header,
        },
        body: searchBody,
      });
      expect(searchRes.status).toBe(503);
      expect(await searchRes.json()).toMatchObject({
        ok: false,
        code: 'HMAC_NOT_CONFIGURED',
      });

      const depositBody = JSON.stringify({
        customerId: 'cust_1',
        network: 'stellar-testnet',
        asset: 'USDC',
        amountCents: 1000,
        txHash: 'tx-dev-fallback-rejected',
      });
      const depositSig = await signHmacPayload(depositBody, oldDevSecret);
      const depositRes = await app.request('/v1/webhooks/deposits', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          [HARNESS_SIGNATURE_HEADER]: depositSig.header,
        },
        body: depositBody,
      });
      expect(depositRes.status).toBe(503);
      expect(await depositRes.json()).toMatchObject({
        ok: false,
        code: 'HMAC_NOT_CONFIGURED',
      });
    } finally {
      if (prevHmac !== undefined) process.env.HARNESS_HMAC_SECRET = prevHmac;
    }
  });

  test('mounts MCP, FX, Ramp, Approval, and API routes inside ONE unified Worker sharing one store and security headers', async () => {
    const hmacSecret = 'unified-worker-hmac-secret-0123456789';
    const authSecret = 'unified-worker-auth-secret-0123456789';
    const store = createMemoryHarnessStore();
    await store.seedDemoWorkspace();
    const app = serviceClient({
      store,
      hmacSecret,
      authSessionSecret: authSecret,
      approvalPublicUrl: 'https://unified.pasillo.example',
      approvalRpId: 'unified.pasillo.example',
      liveRpc: false,
    });

    const healthRes = await app.request('/health');
    expect(healthRes.status).toBe(200);
    const healthJson = (await healthRes.json()) as Record<string, unknown>;
    expect(healthJson).toMatchObject({
      ok: true,
      service: 'stellar-whatsapp-api',
      toolCount: 4,
      passkeyRequired: true,
      frameAncestors: 'none',
    });
    expect(healthRes.headers.get('x-frame-options')).toBe('DENY');

    const tokenPayload = JSON.stringify({
      sub: DEMO_USER_ID,
      workspaceId: DEMO_WORKSPACE_ID,
      scope: 'workspace',
      readOnly: false,
    });
    const tokenSig = await signHmacPayload(tokenPayload, hmacSecret, undefined, {
      envelope: { method: 'POST', path: '/v1/mcp/token' },
    });
    const tokenRes = await app.request('/v1/mcp/token', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        [HARNESS_SIGNATURE_HEADER]: tokenSig.header,
      },
      body: tokenPayload,
    });
    expect(tokenRes.status).toBe(200);
    const { token } = (await tokenRes.json()) as { token: string };

    const mcpToolsRes = await app.request('/mcp', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    expect(mcpToolsRes.status).toBe(200);
    expect(mcpToolsRes.headers.get('x-frame-options')).toBe('DENY');
    const mcpToolsJson = (await mcpToolsRes.json()) as {
      result: { tools: Array<{ name: string }> };
    };
    expect(mcpToolsJson.result.tools.map((t) => t.name)).toEqual([
      'search',
      'describe',
      'execute_read',
      'execute',
    ]);

    const mcpSseRes = await app.request('/mcp', {
      method: 'GET',
      headers: {
        accept: 'text/event-stream',
        authorization: `Bearer ${token}`,
      },
    });
    expect(mcpSseRes.status).toBe(405);
    expect(mcpSseRes.headers.get('allow')).toContain('POST');

    const fxPairsRes = await app.request('/v1/fx/pairs');
    expect(fxPairsRes.status).toBe(200);
    const fxPairsJson = (await fxPairsRes.json()) as { ok: boolean; pairs: unknown[] };
    expect(fxPairsJson.ok).toBe(true);
    expect(fxPairsJson.pairs.length).toBeGreaterThan(0);

    const corridorsRes = await app.request('/v1/corridors');
    expect(corridorsRes.status).toBe(200);
    const corridorsJson = (await corridorsRes.json()) as { ok: boolean; count: number };
    expect(corridorsJson.ok).toBe(true);
    expect(corridorsJson.count).toBe(0);

    const rampQuoteRes = await app.request('/v1/ramp/quote', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        sendAmountCents: 20_000,
        sendCurrency: 'USD',
        destinationCountry: 'EC',
      }),
    });
    expect(rampQuoteRes.status).toBe(503);
    expect(await rampQuoteRes.json()).toMatchObject({ code: 'PROVIDER_NOT_CONFIGURED' });

    const onboardSessionRes = await app.request('/v1/onboarding/sessions', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        customerId: 'cust_unified_1',
        workspaceId: DEMO_WORKSPACE_ID,
        displayName: 'Sofia',
        locale: 'es',
      }),
    });
    expect(onboardSessionRes.status).toBe(201);
    const onboardSessionJson = (await onboardSessionRes.json()) as {
      ok: boolean;
      sessionId: string;
      token: string;
    };
    expect(onboardSessionJson.ok).toBe(true);

    const onboardHtmlRes = await app.request(
      `/onboard/${onboardSessionJson.sessionId}?token=${encodeURIComponent(onboardSessionJson.token)}`
    );
    expect(onboardHtmlRes.status).toBe(200);
    expect(onboardHtmlRes.headers.get('content-security-policy')).toContain(
      "default-src 'self' 'unsafe-inline'; frame-ancestors 'none'"
    );
    expect(onboardHtmlRes.headers.get('x-frame-options')).toBe('DENY');

    const badIntentRes = await app.request('/v1/approvals/intents', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({}),
    });
    expect(badIntentRes.status).toBe(400);
  });

  test('mounts Merchant POS (/v1/merchant/charges, qr.svg, /pay/m/:id) and MoneyGram Ramps (/v1/ramp/moneygram/session) inside createApiApp()', async () => {
    const testnetToml = [
      'SIGNING_KEY="GCUZ6YLL5RQBTYLTTQLPCM73C5XAIUGK2TIMWQH7HPSGWVS2KJ2F3CHS"',
      'WEB_AUTH_ENDPOINT="https://extmgxanchor.moneygram.com/stellarsepservice/auth"',
      'TRANSFER_SERVER_SEP0024="https://extmgxanchor.moneygram.com/stellarsepservice/sep24"',
    ].join('\n');

    const store = createMemoryHarnessStore();
    const account = 'GAAH4OT36RRCCAGKARGPN2HLHT2NOBVFHO4GUHA6CF7UKQ4MMV24WQ4N';
    await store.upsertCustomerWallet({
      customerId: 'cust_mg_unified_1',
      workspaceId: 'ws_mg_unified',
      displayName: null,
      whatsappUserId: null,
      stellarNetwork: 'stellar-testnet',
      stellarAddress: account,
      stellarDeployed: true,
      arcNetwork: 'arc-testnet',
      arcAddress: '',
      arcDeployed: false,
      passkeyCredentialId: 'cred',
      passkeyRpId: 'pasillo.example',
      passkeyPublicKeySpki: 'spki',
      passkeyCounter: 0,
      holdings: [],
    });
    const app = serviceClient({
      store,
      approvalPublicUrl: 'https://unified.pasillo.example',
      liveRpc: false,
      fetchImpl: (async (input: RequestInfo | URL) => {
        const url =
          typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        if (url === 'https://partner.example.org/anchor')
          return Response.json({
            account,
            anchorDomain: 'extmgxanchor.moneygram.com',
            network: 'stellar-testnet',
            authToken: 'partner-issued-token',
            expiresAt: new Date(Date.now() + 300000).toISOString(),
          });
        if (url.endsWith('/sep24/info'))
          return Response.json({ deposit: { USDC: { enabled: true } } });
        if (url === 'https://extmgxanchor.moneygram.com/.well-known/stellar.toml') {
          return new Response(testnetToml, {
            status: 200,
            headers: { 'content-type': 'text/plain' },
          });
        }
        if (
          url ===
          'https://extmgxanchor.moneygram.com/stellarsepservice/sep24/transactions/deposit/interactive'
        ) {
          return Response.json({
            type: 'interactive_customer_info_needed',
            url: 'https://extmgxanchor.moneygram.com/interactive?tx=mg_unified_1',
            id: 'mg_unified_1',
          });
        }
        throw new Error(`Unexpected fetch URL in unified merchant/MoneyGram test: ${url}`);
      }) as unknown as typeof fetch,
    });

    const merchantSecret = 'merchant-integration-test-secret';
    const merchantBody = JSON.stringify({
      workspaceId: 'ws_merchant_unified',
      network: 'stellar-testnet',
      destinationAddress: 'GAAH4OT36RRCCAGKARGPN2HLHT2NOBVFHO4GUHA6CF7UKQ4MMV24WQ4N',
      mode: 'dynamic_qr',
      amountCents: 1_250,
      currency: 'USD',
      concept: 'Cafe latte',
      branchId: 'quito-norte',
      registerId: 'caja-01',
      merchantCustomerId: 'cust_merchant_unified_1',
    });
    const merchantSignature = await signHmacPayload(
      'POST\n/v1/merchant/charges\n' + merchantBody,
      merchantSecret
    );
    const chargeRes = await app.request(
      '/v1/merchant/charges',
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-harness-signature': merchantSignature.header,
        },
        body: merchantBody,
      },
      { HARNESS_HMAC_SECRET: merchantSecret }
    );
    expect(chargeRes.status).toBe(201);
    const chargeJson = (await chargeRes.json()) as {
      ok: boolean;
      charge: { id: string; payUrl: string; stellarUri: string };
      qrSvgUrl: string;
    };
    expect(chargeJson.ok).toBe(true);
    expect(chargeJson.charge.id).toStartWith('mchg_');
    expect(chargeJson.qrSvgUrl).toBe(
      `https://unified.pasillo.example/v1/merchant/charges/${chargeJson.charge.id}/qr.svg`
    );

    const qrRes = await app.request(`/v1/merchant/charges/${chargeJson.charge.id}/qr.svg`);
    expect(qrRes.status).toBe(200);
    expect(qrRes.headers.get('content-type')).toBe('image/svg+xml; charset=utf-8');
    expect(qrRes.headers.get('cache-control')).toBe('no-store');
    expect(await qrRes.text()).toContain('<svg');

    const checkoutRes = await app.request(`/pay/m/${chargeJson.charge.id}`);
    expect(checkoutRes.status).toBe(200);
    expect(checkoutRes.headers.get('x-frame-options')).toBe('DENY');
    expect(checkoutRes.headers.get('content-security-policy')).toContain(
      "default-src 'self' 'unsafe-inline'; frame-ancestors 'none'"
    );
    expect(await checkoutRes.text()).toContain('Cafe latte');

    const mgRes = await app.request(
      '/v1/ramp/moneygram/session',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          customerId: 'cust_mg_unified_1',
          kind: 'deposit',
          amount: '50.00',
          network: 'stellar-testnet',
        }),
      },
      {
        STELLAR_NETWORK: 'stellar-testnet',
        RAMP_CALLBACK_ORIGIN: 'https://unified.pasillo.example',
        RAMP_AUTH_URL: 'https://partner.example.org/anchor',
        RAMP_AUTH_TOKEN: 'test-key',
        MONEYGRAM_WEBHOOK_PUBLIC_KEY: 'GCUZ6YLL5RQBTYLTTQLPCM73C5XAIUGK2TIMWQH7HPSGWVS2KJ2F3CHS',
      }
    );
    expect(mgRes.status).toBe(201);
    const mgJson = (await mgRes.json()) as {
      ok: boolean;
      provider: string;
      anchorDomain: string;
      anchorSession: { status: string; interactiveUrl: string; externalTxId: string };
    };
    expect(mgJson.ok).toBe(true);
    expect(mgJson.provider).toBe('moneygram_ramps');
    expect(mgJson.anchorDomain).toBe('extmgxanchor.moneygram.com');
    expect(mgJson.anchorSession).toMatchObject({
      status: 'interactive_ready',
      externalTxId: 'mg_unified_1',
      interactiveUrl: 'https://extmgxanchor.moneygram.com/interactive?tx=mg_unified_1',
    });
  });
});
