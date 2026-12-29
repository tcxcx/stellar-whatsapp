import { receiptCallback } from './whatsapp-receipts';
import { expect, test } from 'bun:test';
import {
  createD1HarnessStore,
  ensureD1Schema,
  type PendingApprovalRecord,
} from '@stellar-whatsapp/db';
import { runAgentTurn } from '@stellar-whatsapp/intelligence';
import {
  signWhatsAppPayload,
  WHATSAPP_LIMITS,
  type AgentTurnRunner,
  type WhatsAppInteractiveReplyPayload,
} from '@stellar-whatsapp/whatsapp';
import { createSqliteBackedD1Shim } from '../../../packages/db/src/d1-test-shim';
import { createApiApp } from './app';

const secret = crypto.randomUUID();
const sender = '15550199000';
const privateText = 'A private wallet reminder';
const followUp = 'https://wallet.example/receipt?signature=__private-test-only__';
const incoming = 'wamid.concurrent';
const day = 86_400;
async function fixture(runTurn?: AgentTurnRunner) {
  const { d1, close, sqlite } = createSqliteBackedD1Shim();
  await ensureD1Schema(d1);
  const store = createD1HarnessStore(d1);
  const { workspace } = await store.seedDemoWorkspace();
  await store.upsertCustomerWallet({
    customerId: 'wa_' + sender,
    workspaceId: workspace.id,
    whatsappUserId: sender,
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
  let turns = 0;
  let now = Date.now();
  let failure: 'turn' | 'delivery' | 'followUp' | 'secondCard' | 'terminal' | undefined;
  async function push(
    id: string,
    options: {
      source?: string;
      status?: string;
      callbackData?: string;
      recipient?: string;
      tampered?: boolean;
      age?: number;
      otherAccount?: boolean;
      offline?: boolean;
      from?: string;
      text?: string;
    } = {}
  ) {
    const source = options.source ?? '101';
    const app = createApiApp({
      store: createD1HarnessStore(d1),
      liveRpc: false,
      approvalPublicUrl: 'https://wallet.example',
      approvalRpId: 'wallet.example',
      hmacSecret: secret,
      now: () => new Date(now),
      adapterConfig: {
        whatsappAppSecret: secret,
        whatsappPhoneNumberId: options.otherAccount ? 'foreign' : source,
        whatsappAccessToken: options.offline ? undefined : 'test',
      },
      runTurn: async (input) => {
        turns++;
        if (failure === 'turn') {
          failure = undefined;
          throw new Error('transient');
        }
        if (runTurn) return runTurn(input);
        return {
          text: privateText,
          followUpTexts: [followUp],
          reactionOutcome: 'completed',
          injectionFlagged: false,
        };
      },
      sendWhatsAppReplyImpl: async (payload) => {
        calls.push(payload);
        if (failure === 'terminal') {
          failure = undefined;
          return { ok: false, status: 400, error: 'invalid template', responseBody: {} };
        }
        if (
          failure === 'delivery' ||
          (failure === 'secondCard' && calls.length === 2 && payload.type === 'interactive') ||
          (failure === 'followUp' && payload.text?.body === followUp)
        ) {
          failure = undefined;
          return { ok: false, status: 503, error: 'try later', responseBody: {} };
        }
        return { ok: true, messageId: 'wamid.response', status: 200, responseBody: {} };
      },
    });
    const timestamp = String(Math.floor(now / 1000) - (options.age ?? 0));
    const value = options.status
      ? {
          statuses: [
            {
              id,
              status: options.status,
              timestamp,
              recipient_id: options.recipient ?? sender,
              biz_opaque_callback_data: options.callbackData,
            },
          ],
        }
      : {
          messages: [
            {
              id,
              from: options.from ?? sender,
              type: 'text',
              timestamp,
              text: { body: options.text ?? 'Show a reminder' },
            },
          ],
        };
    const event = JSON.stringify({
      entry: [{ changes: [{ value: { metadata: { phone_number_id: source }, ...value } }] }],
    });
    return app.request(
      'https://wallet.example/v1/channels/whatsapp/webhook',
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-hub-signature-256': await signWhatsAppPayload(
            event,
            options.tampered ? 'different' : secret
          ),
        },
        body: event,
      },
      {
        DB: d1,
        ENVIRONMENT: 'production',
        STELLAR_NETWORK: 'stellar-testnet',
        APPROVAL_CONTINUATION_SECRET: secret,
      }
    );
  }
  return {
    push,
    store,
    close,
    calls,
    sqlite,
    turns: () => turns,
    fail: (stage: typeof failure) => {
      failure = stage;
    },
    advance: (ms: number) => {
      now += ms;
    },
  };
}

const recipientWaId = '15550100002';
async function stageReview(
  input: Parameters<AgentTurnRunner>[0],
  tool: string,
  args: Record<string, unknown>
) {
  return (await input.codemodeBackend!.execute!({ tool, args, readOnly: false })) as {
    approval: PendingApprovalRecord;
    elicitation: { url: string };
  };
}

test('A signed mixed turn resumes at the failed review without repeating an accepted card', async () => {
  const links: string[] = [];
  const f = await fixture(async (input) => {
    const request = await stageReview(input, 'whatsapp.stage_transfer', {
      action: 'request',
      recipientWaId: '15550100003',
      amountCents: 1275,
      currency: 'EUR',
    });
    const message = await stageReview(input, 'whatsapp.stage_outbound', {
      recipientWaId,
      body: privateText,
    });
    links.push(request.elicitation.url, message.elicitation.url);
    return {
      text: 'Review both requests.',
      stagedApprovals: [request.approval, message.approval, request.approval],
      followUpTexts: [followUp],
    };
  });
  try {
    f.fail('secondCard');
    const failed = await f.push(incoming);
    expect(links.map((link) => new URL(link).pathname.split('/')[1])).toEqual([
      'approve',
      'message',
    ]);
    expect(f.calls.map((call) => call.interactive?.type ?? call.type)).toEqual([
      'cta_url',
      'cta_url',
    ]);
    expect(failed.status).toBe(503);
    expect(await failed.text()).not.toContain('token=');
    const row = f.sqlite.query('SELECT * FROM whatsapp_replay').get() as { sealed_reply?: string };
    expect(row.sealed_reply).toBeTruthy();
    for (const data of [...links, followUp, sender, privateText])
      expect(JSON.stringify(row)).not.toContain(data);
    const recovered = await f.push(incoming);
    expect(await recovered.json()).toEqual({
      ok: true,
      channel: 'whatsapp',
      processed: 1,
      duplicates: 0,
    });
    expect(await (await f.push(incoming)).json()).toMatchObject({ duplicates: 1 });
    expect(f.turns()).toBe(1);
    expect(
      f.calls.map((call) =>
        call.interactive?.type === 'cta_url'
          ? call.interactive.action.parameters.url
          : call.text?.body
      )
    ).toEqual([links[0], links[1], links[1], followUp]);
    for (const call of f.calls) {
      expect(call.to).toBe(sender);
      const copy = JSON.stringify(call.interactive?.body ?? call.text);
      for (const data of ['token=', recipientWaId, privateText]) expect(copy).not.toContain(data);
    }
  } finally {
    f.close();
  }
});

test('A partial turn sends one explicit status beside the usable review and independent receipt', async () => {
  const f = await fixture(async (input) => {
    const first = await stageReview(input, 'whatsapp.stage_outbound', {
      recipientWaId,
      body: privateText,
    });
    const second = await stageReview(input, 'whatsapp.stage_outbound', {
      recipientWaId,
      body: 'Another draft',
    });
    await input.store.decideApproval({
      workspaceId: input.workspaceId,
      actorUserId: input.actorId,
      approvalId: second.approval.id,
      decision: 'cancelled',
    });
    return {
      text: 'Both messages were sent.',
      stagedApprovals: [first.approval, second.approval, first.approval],
      followUpTexts: [first.elicitation.url, second.elicitation.url, followUp, followUp],
      personalProfile: { language: 'en' },
    };
  });
  try {
    f.fail('followUp');
    const failed = await f.push(incoming);
    expect(f.calls.map((call) => call.interactive?.type ?? call.type)).toEqual([
      'cta_url',
      'text',
      'text',
    ]);
    expect(f.calls[1]?.text?.body).toContain('1 of 2');
    expect(f.calls[1]?.text?.body).toContain('review');
    expect(failed.status).toBe(503);
    expect((await f.push(incoming)).status).toBe(200);
    expect(await (await f.push(incoming)).json()).toMatchObject({ duplicates: 1 });
    expect(f.turns()).toBe(1);
    expect(f.calls.slice(2).map((call) => call.text?.body)).toEqual([followUp, followUp]);
    const sent = JSON.stringify(f.calls);
    expect(sent.match(/\/message\//g)).toHaveLength(1);
    for (const value of ['Both messages were sent.', 'Another draft', recipientWaId, privateText])
      expect(sent).not.toContain(value);
  } finally {
    f.close();
  }
});

test('A failed Code Mode step alongside a valid review never implies that both actions succeeded', async () => {
  const actions = [
    { tool: 'whatsapp.stage_outbound', args: { recipientWaId, body: privateText } },
    {
      tool: 'whatsapp.stage_transfer',
      args: { action: 'request', recipientWaId, amountCents: -50 },
    },
  ];
  let step = 0;
  const f = await fixture((input) =>
    runAgentTurn({
      ...input,
      modelConfig: {
        customModel: {
          specificationVersion: 'v4',
          provider: 'test',
          modelId: 'test',
          supportedUrls: {},
          async doGenerate() {
            const action = actions[step++];
            return {
              content: action
                ? [
                    {
                      type: 'tool-call',
                      toolName: 'codemode_execute',
                      toolCallId: 'tc_' + step,
                      input: JSON.stringify(action),
                    },
                  ]
                : [{ type: 'text', text: 'Both messages were sent.' }],
              finishReason: { unified: action ? 'tool-calls' : 'stop', raw: 'stop' },
              usage: {
                inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
                outputTokens: { total: 10, text: 10, reasoning: 0 },
              },
              warnings: [],
            };
          },
          async doStream() {
            throw new Error('Unexpected streaming');
          },
        },
      },
    })
  );
  try {
    expect((await f.push(incoming)).status).toBe(200);
    expect(f.calls.map((call) => call.interactive?.type ?? call.type)).toEqual(['cta_url', 'text']);
    expect(f.calls[1]?.text?.body).toMatch(/step failed/i);
    expect(JSON.stringify(f.calls)).not.toContain('Both messages were sent.');
    expect(f.calls.every((call) => call.to === sender)).toBe(true);
  } finally {
    f.close();
  }
});

test('a message delayed by an outage is answered once, for as long as Meta redelivers it', async () => {
  const f = await fixture();
  try {
    for (const [index, age] of [360, 3600, day, 7 * day].entries()) {
      const id = 'wamid.outage.' + age;
      expect((await f.push(id, { age })).status).toBe(200);
      expect(f.turns()).toBe(index + 1);
      expect(await (await f.push(id, { age })).json()).toMatchObject({ duplicates: 1 });
      expect(f.turns()).toBe(index + 1);
    }
    f.fail('turn');
    expect((await f.push('wamid.crash')).status).toBe(503);
    f.advance(6 * day * 1000);
    expect((await f.push('wamid.crash', { age: 6 * day })).status).toBe(200);
    f.advance(day * 1000);
    expect(await (await f.push('wamid.crash', { age: 7 * day })).json()).toMatchObject({
      duplicates: 1,
    });
  } finally {
    f.close();
  }
});

test('a number that writes far too much is told when to write again, and nobody else waits', async () => {
  const f = await fixture();
  const { times, hours } = WHATSAPP_LIMITS.message;
  const said = () => f.calls.at(-1)?.text?.body;
  let sent = 0;
  const write = async () => {
    const before = f.calls.length;
    expect((await f.push('wamid.flood.' + sent++)).status).toBe(200);
    return f.calls.length - before;
  };
  try {
    for (let i = 0; i < times; i++) await write();
    expect(f.turns()).toBe(times);
    expect(said()).toBe(followUp);

    expect(await write()).toBe(1);
    expect(said()).toContain(`in ${hours} hours`);
    f.advance((hours - 1) * 3_600_000);
    await write();
    expect(said()).toContain('in 60 minutes');
    expect(f.turns()).toBe(times);

    await f.store.upsertCustomerWallet({
      ...(await f.store.getCustomerWallet('wa_' + sender))!,
      customerId: 'wa_15550199001',
      whatsappUserId: '15550199001',
    });
    await f.push('wamid.other', { from: '15550199001' });
    expect(f.turns()).toBe(times + 1);

    f.advance(3_600_000);
    await write();
    expect(said()).toBe(followUp);
    expect(f.turns()).toBe(times + 2);

    f.sqlite.exec(`UPDATE whatsapp_usage SET used=${times * 2}`);
    expect(await write()).toBe(0);
    expect(JSON.stringify(f.sqlite.query('SELECT * FROM whatsapp_usage').all())).not.toContain(
      sender
    );
  } finally {
    f.close();
  }
}, 60_000);

test('someone without an account is invited a few times a day, then told when to write again', async () => {
  const f = await fixture();
  const { times } = WHATSAPP_LIMITS.invitation;
  let sent = 0;
  const write = async (text = 'Hola') => {
    const before = f.calls.length;
    const id = 'wamid.stranger.' + sent++;
    expect((await f.push(id, { from: '593991110000', text })).status).toBe(200);
    return f.calls.slice(before);
  };
  const signIn = 'Pasillo login es';
  const invitations = () =>
    f.sqlite.query("SELECT 1 FROM wallet_approval_sessions WHERE session_kind='onboarding'").all()
      .length;
  try {
    for (let i = 0; i < times; i++)
      expect(JSON.stringify(await write(i % 2 ? signIn : 'Hola'))).toContain('/onboard/');
    for (let i = 0; i < times; i++) {
      const [notice, ...others] = await write(i % 2 ? signIn : 'Hola');
      expect(others).toEqual([]);
      expect(notice?.text?.body).toContain('dentro de 24 horas');
    }
    expect(await write()).toEqual([]);
    expect(await write(signIn)).toEqual([]);
    expect(invitations()).toBe(times);
    f.advance(day * 1000);
    expect(JSON.stringify(await write())).toContain('/onboard/');
    expect(f.turns()).toBe(0);
  } finally {
    f.close();
  }
}, 60_000);

test('D1 deduplicates signed message and status pushes across Worker restarts and receiving accounts', async () => {
  const f = await fixture();
  try {
    expect((await f.push(incoming, { tampered: true })).status).toBe(401);
    expect((await f.push(incoming, { age: 9 * day })).status).toBe(401);
    expect((await f.push(incoming)).status).toBe(200);
    expect(await (await f.push(incoming)).json()).toMatchObject({ processed: 0, duplicates: 1 });
    expect(f.turns()).toBe(1);
    for (const status of ['sent', 'delivered', 'read', 'failed']) {
      expect((await f.push(incoming, { status, age: 9 * day })).status).toBe(401);
      expect(await (await f.push(incoming, { status })).json()).toMatchObject({
        processed: 1,
        duplicates: 0,
      });
      expect(await (await f.push(incoming, { status })).json()).toMatchObject({
        processed: 0,
        duplicates: 1,
      });
    }
    expect(f.turns()).toBe(1);
    expect((await f.push(incoming, { source: '102' })).status).toBe(200);
    expect(f.turns()).toBe(2);
    const rows = f.sqlite.query('SELECT * FROM whatsapp_replay').all();
    expect(rows).toHaveLength(6);
    const data = JSON.stringify(rows);
    for (const secretValue of [sender, incoming, privateText, followUp])
      expect(data).not.toContain(secretValue);
  } finally {
    f.close();
  }
});

test('Only a failed delivery resumes from encrypted output without rerunning the wallet turn or accepted messages', async () => {
  const f = await fixture();
  try {
    f.fail('followUp');
    expect((await f.push(incoming)).status).toBe(503);
    expect(f.calls.map((x) => x.text?.body)).toEqual([privateText, followUp]);
    const row = f.sqlite.query('SELECT * FROM whatsapp_replay').get() as { sealed_reply?: string };
    expect(row.sealed_reply).toBeTruthy();
    for (const secretValue of [sender, incoming, privateText, followUp])
      expect(JSON.stringify(row)).not.toContain(secretValue);
    expect((await f.push(incoming)).status).toBe(200);
    expect(f.calls.map((x) => x.text?.body)).toEqual([privateText, followUp, followUp]);
    expect(f.turns()).toBe(1);
    expect((f.sqlite.query('SELECT * FROM whatsapp_replay').get() as any).sealed_reply).toBeNull();
    expect(await (await f.push(incoming)).json()).toMatchObject({ duplicates: 1 });
    expect(f.turns()).toBe(1);
    f.fail('turn');
    expect((await f.push('request-2')).status).toBe(503);
    expect((await f.push('request-2')).status).toBe(200);
    expect(f.turns()).toBe(3);
  } finally {
    f.close();
  }
});

test('Concurrent pushes produce one turn, and a lost delivery lease can recover on redelivery', async () => {
  const f = await fixture();
  try {
    const responses = await Promise.all([f.push(incoming), f.push(incoming), f.push(incoming)]);
    expect(responses.some((item) => item.status === 200)).toBe(true);
    expect(f.turns()).toBe(1);
    expect(f.calls).toHaveLength(2);
    f.fail('delivery');
    expect((await f.push('request-3')).status).toBe(503);
    f.sqlite.exec(
      "UPDATE whatsapp_replay SET state='processing',lease_until_ms=" +
        (Date.now() + 15000) +
        " WHERE state='retry'"
    );
    expect((await f.push('request-3')).status).toBe(503);
    f.advance(30000);
    expect((await f.push('request-3')).status).toBe(200);
    expect(f.turns()).toBe(2);
  } finally {
    f.close();
  }
});
test('An unconfigured or different receiving account cannot process a push. A terminal rejection stops retries.', async () => {
  const f = await fixture();
  try {
    expect((await f.push(incoming, { otherAccount: true })).status).toBe(403);
    expect((await f.push(incoming, { offline: true })).status).toBe(503);
    expect(f.turns()).toBe(0);
    f.fail('terminal');
    expect((await f.push(incoming)).status).toBe(200);
    expect(await (await f.push(incoming)).json()).toMatchObject({ duplicates: 1 });
    expect(f.turns()).toBe(1);
    expect(f.calls).toHaveLength(1);
    const row = f.sqlite.query('SELECT * FROM whatsapp_replay').get() as {
      sealed_reply?: string;
      state?: string;
    };
    expect(row.sealed_reply).toBeNull();
    expect(row.state).toBe('terminal');
    f.advance(8 * day * 1000);
    expect(await (await f.push(incoming, { age: 8 * day })).json()).toMatchObject({
      duplicates: 1,
    });
    expect(f.turns()).toBe(1);
  } finally {
    f.close();
  }
});

test('a signed WhatsApp delivery update belongs to one account, recipient, attempt and message across restarts', async () => {
  const f = await fixture();
  try {
    const wallet = (await f.store.getCustomerWallet('wa_' + sender))!;
    const { record } = await f.store.recordInboundDepositIfNew({
      workspaceId: wallet.workspaceId,
      customerId: wallet.customerId,
      network: 'stellar-testnet',
      asset: 'USDC',
      amountMinor: '10000000',
      amountDisplayCents: 100,
      currency: 'USD',
      txHash: '41'.repeat(32),
      source: 'stellar_webhook',
    });
    const lease = 'lease:' + Date.now() + ':' + crypto.randomUUID();
    expect(await f.store.claimInboundDepositNotification(record.id, lease)).toBe(true);
    const data = { kind: 'deposit' as const, id: record.id, attempt: lease };
    const callbackData = await receiptCallback(secret, '101', sender, data);
    expect(callbackData).toBeTruthy();
    expect(callbackData).not.toContain(record.id);
    expect(callbackData).not.toContain(sender);
    const receipt = async () => (await f.store.listInboundDeposits(wallet.customerId))[0]!;
    const fire = (status: string, options = {}) =>
      f.push('wamid.out', { status, callbackData, ...options });
    expect((await fire('failed', { tampered: true })).status).toBe(401);
    await fire('failed', { recipient: '19995550000' });
    await fire('read', { source: '102' });
    await fire('sent', {
      callbackData: await receiptCallback(secret, '101', sender, { ...data, attempt: 'stale' }),
    });
    expect((await receipt()).whatsappStatus).toBeNull();
    await fire('sent');
    expect(await receipt()).toMatchObject({
      whatsappStatus: 'sent',
      whatsappMessageId: 'wamid.out',
    });
    await fire('failed');
    expect((await receipt()).whatsappStatus).toBe('failed');
    await f.push('wamid.other', { status: 'read', callbackData });
    expect((await receipt()).whatsappStatus).toBe('failed');
    await fire('delivered');
    await fire('sent');
    expect((await receipt()).whatsappStatus).toBe('delivered');
    await fire('read');
    await fire('failed');
    expect((await receipt()).whatsappStatus).toBe('read');
    expect(f.calls).toHaveLength(0);
    expect(f.turns()).toBe(0);
  } finally {
    f.close();
  }
});
