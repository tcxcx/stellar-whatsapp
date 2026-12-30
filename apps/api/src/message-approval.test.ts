import { testMcpToken } from './testing/mcp-client';
import { expect, test } from 'bun:test';
import {
  ChannelOnboardingCore,
  signWhatsAppPayload,
  type InboundChannelMessage,
  type WhatsAppInteractiveReplyPayload,
} from '@stellar-whatsapp/whatsapp';
import { createSqliteBackedD1Shim } from '../../../packages/db/src/d1-test-shim';
import {
  createD1HarnessStore,
  createMemoryHarnessStore,
  ensureD1Schema,
  type HarnessStore,
  hashSecretToken,
} from '@stellar-whatsapp/db';
import { createApiApp } from './app';
import { signServiceRequest } from './service-auth';
import { walletIdentity } from './wallet/identity';
import { receiveNoticeCommand } from './whatsapp-notices';

const origin = 'https://wallet.example';
const recipientWaId = '15550109198';
const message = '**Confirm** <script>alert("hello")</script>\n& status';
const body = message.replaceAll('**', '*');

async function setup(
  configured = true,
  fail: boolean | 'refused' = false,
  store: HarnessStore = createMemoryHarnessStore()
) {
  const { workspace, user } = await store.seedDemoWorkspace();
  const key = crypto.randomUUID();
  const calls: unknown[] = [];
  let now = new Date();
  const app = createApiApp({
    store,
    now: () => now,
    hmacSecret: key,
    approvalPublicUrl: origin,
    liveRpc: false,
    adapterConfig: configured
      ? { whatsappAccessToken: 'test-access', whatsappPhoneNumberId: '101' }
      : {},
    sendWhatsAppReplyImpl: async (payload) => {
      calls.push(payload);
      if (fail === 'refused')
        return { ok: false, status: 400, error: '(#131026) private provider details' };
      if (fail) throw new Error('private provider details');
      return { ok: true, status: 200, messageId: 'wamid.test', responseBody: {} };
    },
  });
  const service = async (path: string, value?: unknown, actor = user.id) => {
    const request = new Request(origin + path, {
      method: value ? 'POST' : 'GET',
      headers: {
        'x-workspace-id': workspace.id,
        'x-actor-id': actor,
        'content-type': 'application/json',
      },
      body: value ? JSON.stringify(value) : undefined,
    });
    return app.fetch(await signServiceRequest(request, key, now));
  };
  const stage = async () => {
    const response = await service('/internal/codemode/execute', {
      tool: 'whatsapp.stage_outbound',
      args: { recipientWaId, body: message },
      readOnly: false,
    });
    expect(response.status).toBe(200);
    const { data } = (await response.json()) as {
      data: {
        approval: { id: string; summary: string };
        elicitation: { url: string; intentId: string };
      };
    };
    expect(data.approval.summary).not.toContain(recipientWaId);
    const target = new URL(data.elicitation.url);
    const token = target.searchParams.get('token')!;
    const id = data.elicitation.intentId;
    expect(target.pathname).toBe('/message/' + id);
    expect((await store.getApprovalIntent(id))?.tokenHash).toBe(await hashSecretToken(token));
    const decide = (decision: string, from = origin) =>
      app.fetch(
        new Request(origin + target.pathname, {
          method: 'POST',
          headers: { origin: from },
          body: new URLSearchParams({ token, decision }),
        })
      );
    return { target, token, decide, approvalId: data.approval.id, id };
  };
  return {
    app,
    stage,
    store,
    user,
    workspace,
    calls,
    service,
    expire() {
      now = new Date(now.getTime() + 901000);
    },
  };
}

test('Only an explicit same-origin POST after private WhatsApp preview can send, once across intent and desk races', async () => {
  const { app, calls, service, store, workspace, stage } = await setup();
  const { target, token, id, decide, approvalId } = await stage();
  const preview = await app.request(target.href);
  expect(preview.status).toBe(200);
  expect(preview.headers.get('cache-control')).toContain('no-store');
  expect(preview.headers.get('x-frame-options')).toBe('DENY');
  expect(preview.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
  const html = await preview.text();
  expect(html).toContain('+' + recipientWaId);
  expect(html).toContain('*Confirm* &lt;script&gt;');
  expect(html).not.toContain('<script>');
  expect((await app.request(origin + target.pathname + '?token=wrong')).status).toBe(401);
  expect((await decide('approved', 'https://other.example')).status).toBe(403);
  expect((await decide('pending')).status).toBe(400);
  expect(
    (
      await service(
        '/v1/approvals/' + approvalId + '/decide',
        { decision: 'approved' },
        'another-user'
      )
    ).status
  ).toBe(403);
  const completion = '/v1/approve/' + id + '/complete';
  expect(
    (
      await app.request(origin + completion, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ token, decision: 'approved' }),
      })
    ).status
  ).toBe(401);
  expect(calls).toEqual([]);
  const results = await Promise.all([
    decide('approved'),
    decide('approved'),
    service(completion, { token, decision: 'approved' }),
    service('/v1/approvals/' + approvalId + '/decide', { decision: 'approved' }),
  ]);
  expect(results.map((r) => r.status).sort()).toEqual([200, 409, 409, 409]);
  expect(calls).toEqual([
    {
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to: recipientWaId,
      type: 'text',
      text: { body, preview_url: false },
    },
  ]);
  expect((await app.request(target.href)).status).toBe(409);
  expect((await store.getPendingApproval(approvalId))?.status).toBe('approved');
  const audit = JSON.stringify(await store.listAuditEvents(workspace.id, 100));
  expect(audit).toContain('whatsapp.message_accepted');
  for (const secret of [recipientWaId, token, 'Confirm', 'test-access'])
    expect(audit).not.toContain(secret);
});

test('Desk complete and decide share exact submission and safely decline on expiry, rejection or provider error', async () => {
  const f = await setup();
  const first = await f.stage();
  const second = await f.stage();
  const prepare = '/v1/approve/' + first.id + '/prepare?token=' + encodeURIComponent(first.token);
  expect((await f.service(prepare, undefined, 'another-user')).status).toBe(403);
  expect((await f.service(prepare)).status).toBe(200);
  const accepted = await f.service('/v1/approve/' + first.id + '/complete', {
    token: first.token,
    decision: 'approved',
  });
  expect(accepted.status).toBe(200);
  expect(await accepted.json()).toMatchObject({ ok: true, delivery: 'accepted' });
  expect(
    (await f.service('/v1/approvals/' + second.approvalId + '/decide', { decision: 'approved' }))
      .status
  ).toBe(200);
  expect(f.calls).toHaveLength(2);
  const rejected = await f.stage();
  expect((await rejected.decide('rejected')).status).toBe(200);
  expect((await rejected.decide('approved')).status).toBe(409);
  const expired = await f.stage();
  f.expire();
  expect((await expired.decide('approved')).status).toBe(409);
  expect(f.calls).toHaveLength(2);
  const unavailable = await setup(false);
  const initial = await unavailable.store.listPendingApprovals(unavailable.workspace.id);
  const noProvider = await unavailable.service('/internal/codemode/execute', {
    tool: 'whatsapp.stage_outbound',
    args: { recipientWaId, body: message },
    readOnly: false,
  });
  expect(noProvider.status).toBe(503);
  expect(await unavailable.store.listPendingApprovals(unavailable.workspace.id)).toEqual(initial);
  const failed = await setup(true, true);
  const request = await failed.stage();
  const error = await request.decide('approved');
  expect(error.status).toBe(502);
  expect(await error.text()).not.toContain('private provider details');
  expect((await request.decide('approved')).status).toBe(409);
  expect(failed.calls).toHaveLength(1);
});

async function linkPhone(store: HarnessStore, phone: string, userId: string, workspaceId: string) {
  const identity = await store.linkChannelIdentity({
    channel: 'whatsapp',
    externalUserId: phone,
    workspaceId,
    userId,
    setActive: true,
  });
  return { id: identity.id, userId, workspaceId };
}

test('someone who typed STOP gets nothing, and the sender is told to share it without learning why', async () => {
  const f = await setup();
  const recipient = await linkPhone(f.store, recipientWaId, 'recipient', 'ws_recipient');
  await f.store.updateWhatsAppNotices({
    ...recipient,
    action: 'stop',
    source: 'whatsapp',
    at: new Date().toISOString(),
  });
  const stopped = await (await f.stage()).decide('approved');
  expect(stopped.status).toBe(502);
  const page = await stopped.text();
  expect(page).toContain('Puedes copiarlo y compartirlo tú');
  expect(page).toContain('*Confirm* &lt;script&gt;');
  expect(page).not.toMatch(/stop|baja|bloque|prefer/i);
  const fromDesk = await f.stage();
  const desk = await f.service('/v1/approvals/' + fromDesk.approvalId + '/decide', {
    decision: 'approved',
  });
  expect(await desk.json()).toEqual({ ok: false, status: 502, code: 'WHATSAPP_NOT_DELIVERED' });
  expect((await fromDesk.decide('approved')).status).toBe(409);
  expect(f.calls).toEqual([]);

  const refused = await setup(true, 'refused');
  const response = await (await refused.stage()).decide('approved');
  expect(await response.text()).toBe(page);
  expect(refused.calls).toHaveLength(1);

  await f.store.updateWhatsAppNotices({
    ...recipient,
    action: 'enable',
    source: 'whatsapp',
    at: new Date(Date.now() + 1000).toISOString(),
  });
  expect((await (await f.stage()).decide('approved')).status).toBe(200);
  expect(f.calls).toHaveLength(1);
});

test.each(['memory', 'D1'])(
  'someone without an account can type STOP too, and opening an account later does not undo it (%s)',
  async (kind) => {
    const db = createSqliteBackedD1Shim();
    try {
      await ensureD1Schema(db.d1);
      const f = await setup(true, false, kind === 'D1' ? createD1HarnessStore(db.d1) : undefined);
      const received = (text: string, context?: { forwarded: boolean }): InboundChannelMessage => {
        const seconds = Math.floor(Date.now() / 1000);
        return {
          channel: 'whatsapp',
          externalUserId: recipientWaId,
          externalMessageId: 'wamid.stop',
          threadId: recipientWaId,
          text,
          attachments: [],
          timestamp: new Date(seconds * 1000).toISOString(),
          raw: {
            type: 'text',
            from: recipientWaId,
            text: { body: text },
            timestamp: String(seconds),
            context,
          },
        };
      };
      const write = (message: InboundChannelMessage) =>
        receiveNoticeCommand({ store: f.store, now: new Date(), changed: () => {} }, message);
      const send = async () => (await (await f.stage()).decide('approved')).status;

      expect(await write(received('Hola'))).toBeNull();
      await write(received('STOP', { forwarded: true }));
      expect(await send()).toBe(200);
      const answer = await write(received('STOP'));
      expect(answer).toContain('no te enviará mensajes de sus clientes');
      expect(await write(received('STOP'))).toBe(answer);
      expect(await send()).toBe(502);

      const emailSignIn = new ChannelOnboardingCore({ store: f.store, appBaseUrl: origin });
      expect((await emailSignIn.handleInbound(received('Hola'))).kind).toBe('handled');

      const owner = await walletIdentity(recipientWaId);
      await f.store.ensurePersonalWorkspace({
        ...owner,
        displayName: 'Luz',
        whatsappUserId: recipientWaId,
      });
      expect(await send()).toBe(502);
      expect(f.calls).toHaveLength(1);
      expect(await f.store.listChannelIdentities(owner.workspaceId)).toMatchObject([
        { userId: owner.customerId, isActiveWorkspace: true, optedOutAt: expect.any(String) },
      ]);
    } finally {
      db.close();
    }
  }
);

test('the sender hears once when WhatsApp reports later that the message never arrived', async () => {
  const db = createSqliteBackedD1Shim();
  try {
    await ensureD1Schema(db.d1);
    const store = createD1HarnessStore(db.d1);
    const from = '15550199000';
    const { workspace, user } = await store.seedDemoWorkspace();
    await store.upsertCustomerWallet({
      customerId: user.id,
      workspaceId: workspace.id,
      whatsappUserId: from,
      displayName: 'Alex',
      stellarNetwork: 'stellar-testnet',
      stellarAddress: 'CAZ2WFUDXGX265LOEARFEOYYUL6F4BYWXZLGUAWZNJY3MRFPNLSZVS4S',
      stellarDeployed: true,
      arcNetwork: 'arc-testnet',
      arcAddress: '',
      arcDeployed: false,
      passkeyCredentialId: 'test',
      passkeyPublicKeySpki: 'test',
      passkeyRpId: 'wallet.example',
      passkeyCounter: 0,
      holdings: [],
      locale: 'en',
    });
    const key = crypto.randomUUID();
    const appSecret = crypto.randomUUID();
    const sent: Array<{ to: string; text?: string; callbackData?: string }> = [];
    const app = createApiApp({
      hmacSecret: key,
      approvalPublicUrl: origin,
      liveRpc: false,
      store,
      adapterConfig: {
        whatsappAccessToken: 'test',
        whatsappPhoneNumberId: '101',
        whatsappAppSecret: appSecret,
      },
      sendWhatsAppReplyImpl: async (payload, options) => {
        sent.push({
          to: payload.to,
          text: payload.text?.body,
          callbackData: options?.callbackData,
        });
        return { ok: true, status: 200, messageId: 'wamid.' + sent.length, responseBody: {} };
      },
    });
    const env = { DB: db.d1, APPROVAL_CONTINUATION_SECRET: crypto.randomUUID() };
    const service = async (path: string, value: unknown) =>
      app.fetch(
        await signServiceRequest(
          new Request(origin + path, {
            method: 'POST',
            headers: {
              'x-workspace-id': workspace.id,
              'x-actor-id': user.id,
              'content-type': 'application/json',
            },
            body: JSON.stringify(value),
          }),
          key,
          new Date()
        ),
        env
      );
    const staged = (await (
      await service('/internal/codemode/execute', {
        tool: 'whatsapp.stage_outbound',
        args: { recipientWaId, body: message },
        readOnly: false,
      })
    ).json()) as { data: { approval: { id: string } } };
    const decided = await service('/v1/approvals/' + staged.data.approval.id + '/decide', {
      decision: 'approved',
    });
    expect(await decided.json()).toMatchObject({ ok: true, delivery: 'accepted' });
    expect(sent).toHaveLength(1);
    expect(sent[0]?.callbackData).toMatch(/^pasillo:v1:/);

    const report = async (status: string) => {
      const event = JSON.stringify({
        entry: [
          {
            changes: [
              {
                value: {
                  metadata: { phone_number_id: '101' },
                  statuses: [
                    {
                      id: 'wamid.1',
                      recipient_id: recipientWaId,
                      status,
                      biz_opaque_callback_data: sent[0]!.callbackData,
                      timestamp: String(Math.floor(Date.now() / 1000)),
                    },
                  ],
                },
              },
            ],
          },
        ],
      });
      const response = await app.request(
        origin + '/v1/channels/whatsapp/webhook',
        {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-hub-signature-256': await signWhatsAppPayload(event, appSecret),
          },
          body: event,
        },
        env
      );
      expect(response.status).toBe(200);
    };
    await report('sent');
    expect(sent).toHaveLength(1);
    await report('failed');
    await report('failed');
    expect(sent.slice(1)).toEqual([
      {
        to: from,
        text: 'Your message could not be delivered on WhatsApp. You can copy it and share it yourself.',
        callbackData: undefined,
      },
      { to: from, text: body, callbackData: undefined },
    ]);
  } finally {
    db.close();
  }
});

test('Message review cannot consume a financial intent or another owner’s intent', async () => {
  const { app, store, user, workspace, calls } = await setup();
  for (const actionType of ['wallet.execute_transfer', 'whatsapp.send_message']) {
    const token = crypto.randomUUID();
    const other = actionType === 'whatsapp.send_message';
    const approval = await store.stageApproval({
      workspaceId: workspace.id,
      createdByUserId: user.id,
      actionType,
      summary: 'Private',
      sourceChannel: 'whatsapp',
      amountCents: 0,
      payload: { channel: 'whatsapp', recipientWaId, body },
    });
    const intent = await store.createApprovalIntent({
      approvalId: approval.id,
      workspaceId: workspace.id,
      userId: other ? 'another-user' : user.id,
      tokenHash: await hashSecretToken(token),
      channel: 'whatsapp',
    });
    const path = origin + '/message/' + intent.id;
    const preview = await app.request(path + '?token=' + token);
    expect(preview.ok).toBe(false);
    expect(await preview.text()).not.toContain(recipientWaId);
    const decision = await app.request(path, {
      method: 'POST',
      headers: { origin },
      body: new URLSearchParams({ token, decision: 'approved' }),
    });
    expect(decision.ok).toBe(false);
    expect((await store.getApprovalIntent(intent.id))?.consumedAt).toBeNull();
    expect((await store.getPendingApproval(approval.id))?.status).toBe('pending');
  }
  expect(calls).toEqual([]);
});
test('MCP keeps message capability out of model content and racing D1 consumers submit once', async () => {
  const db = createSqliteBackedD1Shim();
  try {
    await ensureD1Schema(db.d1);
    const store = createD1HarnessStore(db.d1);
    const { user, workspace } = await store.seedDemoWorkspace();
    const signingKey = crypto.randomUUID();
    const calls: WhatsAppInteractiveReplyPayload[] = [];
    function worker() {
      return createApiApp({
        store: createD1HarnessStore(db.d1),
        authSessionSecret: signingKey,
        approvalPublicUrl: origin,
        liveRpc: false,
        adapterConfig: { whatsappAccessToken: 'fixture', whatsappPhoneNumberId: '101' },
        sendWhatsAppReplyImpl: async (payload) => {
          calls.push(payload);
          return { ok: true, messageId: 'wamid.fixture', status: 200, responseBody: {} };
        },
      });
    }
    const bearer = await testMcpToken(
      store,
      { sub: user.id, workspaceId: workspace.id, scope: 'workspace', readOnly: false },
      signingKey
    );
    const result = await worker().request(origin + '/mcp', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer ' + bearer.token },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: {
          name: 'execute',
          arguments: {
            tool: 'whatsapp.stage_outbound',
            argsJson: JSON.stringify({ recipientWaId, body: message }),
          },
        },
      }),
    });
    expect(result.status).toBe(200);
    const response = (await result.json()) as {
      result: {
        isError: boolean;
        content: unknown;
        structuredContent: unknown;
        _meta: Record<string, { kind: string; url: string }[]>;
      };
    };
    expect(response.result.isError).toBe(false);
    const projected = JSON.stringify([response.result.content, response.result.structuredContent]);
    for (const privateValue of [recipientWaId, 'Confirm', '/message/', 'token='])
      expect(projected).not.toContain(privateValue);
    const review = response.result._meta['pasillo.app/actions']![0]!;
    expect(review.kind).toBe('message');
    const url = new URL(review.url);
    const token = url.searchParams.get('token')!;
    expect(calls).toHaveLength(0);
    const post = () =>
      worker().request(origin + url.pathname, {
        method: 'POST',
        headers: { origin },
        body: new URLSearchParams({ token, decision: 'approved' }),
      });
    const statuses = await Promise.all([post(), post(), post()]);
    expect(statuses.map((item) => item.status).sort()).toEqual([200, 409, 409]);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.text?.body).toBe(body);
  } finally {
    db.close();
  }
});

test('WhatsApp Code Mode returns one private consent card to the originating phone before sending the approved body', async () => {
  const from = '15550199000';
  const store = createMemoryHarnessStore();
  const { workspace } = await store.seedDemoWorkspace();
  await store.upsertCustomerWallet({
    customerId: 'wa_' + from,
    workspaceId: workspace.id,
    whatsappUserId: from,
    displayName: 'Alex',
    stellarNetwork: 'stellar-testnet',
    stellarAddress: 'CAZ2WFUDXGX265LOEARFEOYYUL6F4BYWXZLGUAWZNJY3MRFPNLSZVS4S',
    stellarDeployed: true,
    arcNetwork: 'arc-testnet',
    arcAddress: '',
    arcDeployed: false,
    passkeyCredentialId: 'test',
    passkeyPublicKeySpki: 'test',
    passkeyRpId: 'wallet.example',
    passkeyCounter: 0,
    holdings: [],
    locale: 'en',
  });
  const calls: WhatsAppInteractiveReplyPayload[] = [];
  const appSecret = crypto.randomUUID();
  let step = 0;
  const app = createApiApp({
    store,
    liveRpc: false,
    approvalPublicUrl: origin,
    adapterConfig: {
      whatsappAccessToken: 'test',
      whatsappPhoneNumberId: '101',
      whatsappAppSecret: appSecret,
    },
    sendWhatsAppReplyImpl: async (payload) => {
      calls.push(payload);
      return { ok: true, messageId: 'wamid.test', status: 200, responseBody: {} };
    },
    modelConfig: {
      customModel: {
        specificationVersion: 'v4',
        provider: 'test',
        modelId: 'test',
        supportedUrls: {},
        async doGenerate() {
          const tool = step++ === 0;
          return {
            content: tool
              ? [
                  {
                    type: 'tool-call',
                    toolName: 'codemode_execute',
                    toolCallId: 'tc_1',
                    input: JSON.stringify({
                      tool: 'whatsapp.stage_outbound',
                      args: { recipientWaId, body: message },
                    }),
                  },
                ]
              : [{ type: 'text', text: 'Review the message first.' }],
            finishReason: { unified: tool ? 'tool-calls' : 'stop', raw: 'stop' },
            usage: {
              inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
              outputTokens: { total: 10, text: 10, reasoning: 0 },
            },
            warnings: [],
          };
        },
        async doStream() {
          throw new Error('Streaming unavailable in fixture');
        },
      },
    },
  });
  const event = JSON.stringify({
    entry: [
      {
        changes: [
          {
            value: {
              contacts: [{ wa_id: from, profile: { name: 'Alex' } }],
              messages: [
                {
                  id: 'wamid.approve-message',
                  from,
                  timestamp: String(Math.floor(Date.now() / 1000)),
                  type: 'text',
                  text: { body: 'Please prepare a WhatsApp reminder.' },
                },
              ],
            },
          },
        ],
      },
    ],
  });
  const result = await app.request(
    origin + '/v1/channels/whatsapp/webhook',
    {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-hub-signature-256': await signWhatsAppPayload(event, appSecret),
      },
      body: event,
    },
    { ENVIRONMENT: 'production', STELLAR_NETWORK: 'stellar-testnet' }
  );
  if (!result.ok) throw new Error(await result.text());
  expect(await result.json()).toEqual({
    ok: true,
    channel: 'whatsapp',
    processed: 1,
    duplicates: 0,
  });
  const text = JSON.stringify(calls);
  expect(text).toContain('/message/');
  expect(text).not.toContain(recipientWaId);
  expect(text).not.toContain('Confirm');
  expect(calls.every((call) => call.to === from)).toBe(true);
  const urls = [
    ...new Set(text.match(/https:\/\/wallet\.example\/message\/[\w-]+\?token=[a-f0-9]+/g)),
  ];
  expect(urls).toHaveLength(1);
  const link = new URL(urls[0]!);
  const consent = await app.request(origin + link.pathname, {
    method: 'POST',
    headers: { origin },
    body: new URLSearchParams({ token: link.searchParams.get('token')!, decision: 'approved' }),
  });
  expect(consent.status).toBe(200);
  expect(calls.filter((call) => call.to === recipientWaId)).toEqual([
    {
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to: recipientWaId,
      type: 'text',
      text: { body, preview_url: false },
    },
  ]);
});
test('Signed desk staging ignores caller summaries, requires a valid message and isolates other actors', async () => {
  const { app, service, calls, store, workspace } = await setup();
  const input = {
    actionType: 'whatsapp.send_message',
    summary: 'misleading',
    amountCents: 0,
    payload: { recipientWaId, channel: 'whatsapp', body: message },
  };
  const path = '/v1/approvals/stage';
  const initial = await store.listPendingApprovals(workspace.id);
  for (const payload of [
    { ...input.payload, recipientWaId: 'invalid' },
    { ...input.payload, requiresPasskey: true },
    { ...input.payload, channel: 'sms' },
    { ...input.payload, body: 'https://wallet.example/approve/private?token=secret' },
    { ...input.payload, body: 'x'.repeat(4097) },
  ])
    expect((await service(path, { ...input, payload })).status).toBe(400);
  expect(await store.listPendingApprovals(workspace.id)).toEqual(initial);
  const staged = await service(path, input);
  expect(staged.status).toBe(201);
  const { approval } = (await staged.json()) as { approval: { id: string; summary: string } };
  expect(approval.summary).not.toContain(input.summary);
  const list = await service('/v1/approvals', undefined, 'different-user');
  expect(await list.text()).not.toContain(approval.id);
  const link = await service('/v1/approvals/' + approval.id + '/intent', {
    channel: 'whatsapp',
    ttlSeconds: 900,
  });
  expect(link.status).toBe(201);
  const data = (await link.json()) as { approvalUrl: string; intentId: string };
  expect(new URL(data.approvalUrl).pathname).toBe('/message/' + data.intentId);
  const original = await store.getPendingApproval(approval.id);
  const replacement = await store.getApprovalIntent(data.intentId);
  expect(Date.parse(replacement!.expiresAt)).toBeLessThanOrEqual(Date.parse(original!.expiresAt));
  const localized = await app.request(data.approvalUrl + '&lang=ar');
  expect(await localized.text()).toContain('dir="rtl"');
  expect(calls).toEqual([]);
});
