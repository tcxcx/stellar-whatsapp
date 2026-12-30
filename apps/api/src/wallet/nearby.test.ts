import { Keypair } from '@stellar/stellar-sdk';
import { createD1HarnessStore, ensureD1Schema, hashSecretToken } from '@stellar-whatsapp/db';
import type { MeetingView } from '@stellar-whatsapp/nearby';
import { createStellarWalletAdapter } from '@stellar-whatsapp/wallet-stellar';
import { signWhatsAppPayload } from '@stellar-whatsapp/whatsapp';
import { expect, test } from 'bun:test';
import { createSqliteBackedD1Shim } from '../../../../packages/db/src/d1-test-shim';
import { createApi } from '../../../mobile/src/api';
import {
  forget,
  hear,
  nearest,
  pullOf,
  type Signals,
  strongest,
} from '../../../mobile/src/meeting/closeness';
import {
  type Event,
  radioFor,
  START,
  type State,
  step,
  watchedMeeting,
} from '../../../mobile/src/meeting/machine';
import { createApiApp } from '../app';

const origin = 'https://wallet.example';
const phones = { ana: '15550100001', beto: '15550100042', caro: '15550100077' };
type Name = keyof typeof phones;
type View<S extends MeetingView['state']> = Extract<MeetingView, { state: S }>;

async function setup() {
  const { d1, sqlite, close } = createSqliteBackedD1Shim();
  await ensureD1Schema(d1);
  const store = createD1HarnessStore(d1);
  let nowMs = Date.parse('2026-12-20T00:00:00Z');
  const codes: string[] = [];
  const woken: string[] = [];
  const rpc = Object.assign(
    async (_: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      if (body.method !== 'simulateTransaction')
        throw new Error('Only transfer preparation is allowed');
      return Response.json({
        jsonrpc: '2.0',
        id: body.id,
        result: {
          latestLedger: 5_999_900,
          minResourceFee: '130000',
          results: [{ xdr: 'AAAAAQ==' }],
        },
      });
    },
    { preconnect: () => {} }
  );
  const app = createApiApp({
    now: () => new Date(nowMs),
    approvalPublicUrl: origin,
    approvalRpId: 'wallet.example',
    liveRpc: true,
    fetchImpl: rpc,
    adapterConfig: {
      whatsappAppSecret: 'fixture',
      whatsappAccessToken: 'fixture',
      whatsappPhoneNumberId: 'fixture',
    },
    async sendWhatsAppReplyImpl(payload) {
      codes.push(payload.text!.body.match(/[A-F0-9]{16}/)![0]!);
      return { ok: true, status: 200, responseBody: {} };
    },
    stellarAdapter: {
      ...createStellarWalletAdapter({
        fetchImpl: rpc,
        defaultSignatureExpirationLedger: 6_000_000,
      }),
      async getBalances() {
        return [
          {
            asset: 'USDC',
            decimals: 7,
            rawAmount: '100000000',
            displayCurrency: 'USD',
            displayAmountCents: 1000,
          },
        ];
      },
    },
  });
  const env = {
    DB: d1,
    PASILLO_WALLET_ORIGIN: origin,
    AUTH_SESSION_SECRET: crypto.randomUUID(),
    WALLET_EVENTS: {
      idFromName: (name: string) => name,
      get: (id: unknown) => ({
        fetch: async () => {
          woken.push(String(id));
          return new Response(null, { status: 204 });
        },
      }),
    },
  };
  const addresses = {} as Record<Name, string>;
  const addWallet = (name: Name, over: Record<string, unknown> = {}) =>
    store.upsertCustomerWallet({
      customerId: name,
      displayName: name[0]!.toUpperCase() + name.slice(1),
      workspaceId: 'ws_' + name,
      whatsappUserId: phones[name],
      stellarNetwork: 'stellar-testnet',
      stellarAddress: addresses[name],
      stellarDeployed: true,
      arcNetwork: 'arc-testnet',
      arcAddress: '',
      arcDeployed: false,
      passkeyCredentialId: 'cred_' + name,
      passkeyPublicKeySpki: 'spki',
      passkeyRpId: 'wallet.example',
      passkeyCounter: 0,
      holdings: [],
      ...over,
    });
  const cookies = {} as Record<Name, string>;
  async function login(name: Name) {
    const body = JSON.stringify({
      entry: [
        {
          changes: [
            {
              value: {
                messages: [
                  {
                    id: crypto.randomUUID(),
                    type: 'text',
                    text: { body: 'Pasillo login es' },
                    timestamp: String(nowMs / 1000),
                    from: phones[name],
                  },
                ],
              },
            },
          ],
        },
      ],
    });
    await app.request(
      '/v1/channels/whatsapp/webhook',
      {
        method: 'POST',
        body,
        headers: {
          'x-hub-signature-256': await signWhatsAppPayload(body, 'fixture'),
          'content-type': 'application/json',
        },
      },
      env
    );
    const res = await app.request(
      '/v1/wallet/session',
      {
        method: 'POST',
        headers: { origin, 'content-type': 'application/json' },
        body: JSON.stringify({ code: codes.pop() }),
      },
      env
    );
    cookies[name] = res.headers.get('set-cookie')!.split(';')[0]!;
  }
  for (const name of Object.keys(phones) as Name[]) {
    addresses[name] =
      name === 'ana'
        ? 'CAZ2WFUDXGX265LOEARFEOYYUL6F4BYWXZLGUAWZNJY3MRFPNLSZVS4S'
        : Keypair.random().publicKey();
    await addWallet(name);
    await login(name);
  }
  const post = (
    route: string,
    who: Name | null,
    body: unknown,
    headers: Record<string, string> = {}
  ) =>
    app.request(
      origin + '/v1/wallet/' + route,
      {
        method: 'POST',
        headers: {
          origin,
          'content-type': 'application/json',
          ...(who ? { cookie: cookies[who] } : {}),
          ...headers,
        },
        body: JSON.stringify(body),
      },
      env
    );
  const nearby = (who: Name | null, body: unknown, headers?: Record<string, string>) =>
    post('nearby', who, body, headers);
  const get = (who: Name | null, route: string) =>
    app.request(
      origin + '/v1/wallet/' + route,
      { headers: who ? { cookie: cookies[who] } : {} },
      env
    );
  const read = (who: Name | null, id: string) => get(who, 'nearby/' + id);
  async function view<S extends MeetingView['state']>(state: S, res: Response | Promise<Response>) {
    const response = await res;
    expect(response.status).toBe(200);
    const { meeting } = (await response.json()) as { meeting: MeetingView };
    expect(meeting.state).toBe(state);
    return meeting as View<S>;
  }
  const act = (who: Name, body: unknown, key: string = crypto.randomUUID()) =>
    post('actions', who, body, { 'idempotency-key': key });
  const send = (who: Name, meetingId: string, over: Record<string, unknown> = {}, key?: string) =>
    act(
      who,
      {
        kind: 'send',
        currency: 'USD',
        amountCents: 500,
        recipient: { kind: 'nearby', meetingId },
        ...over,
      },
      key
    );
  const open = (who: Name) => view('open', nearby(who, { op: 'open' }));
  const saveContact = (who: Name, phone: string) =>
    act(who, { kind: 'save_contact', name: 'Friend', phone });
  async function match(meetingId: string) {
    const { number } = await view('matching', read('beto', meetingId));
    return view('ready', nearby('ana', { op: 'confirm', meetingId, number }));
  }
  async function ready() {
    const { beacon, meetingId } = await open('beto');
    await view('choosing', nearby('ana', { op: 'join', beacon }));
    await match(meetingId);
    return meetingId;
  }
  const approvals = (who: Name) => store.listPendingApprovals('ws_' + who, 'pending');
  const topic = (who: Name) => hashSecretToken('customer:' + who, 'pasillo:wallet-events:v1');
  return {
    app,
    env,
    store,
    sqlite,
    addresses,
    cookies,
    addWallet,
    get,
    nearby,
    read,
    view,
    act,
    send,
    open,
    saveContact,
    match,
    ready,
    approvals,
    async wakes(who: Name, action: () => unknown) {
      woken.length = 0;
      await action();
      return woken.includes(await topic(who));
    },
    advance: (ms: number) => {
      nowMs += ms;
    },
    now: () => nowMs,
    [Symbol.dispose]: close,
  };
}

async function refused(res: Response | Promise<Response>, status = 404) {
  const response = await res;
  expect(response.status).toBe(status);
  return (await response.json()) as { ok: false; code: string };
}

test('two phones go from meeting to one approval that pays the receiver', async () => {
  using f = await setup();
  const opened = await f.open('beto');
  expect(opened.beacon).toMatch(/^[0-9a-f]{24}$/);
  expect(opened).toMatchObject({ role: 'receiver', expiresAt: '2026-12-20T00:01:00.000Z' });
  expect(await f.view('open', f.read('beto', opened.meetingId))).toEqual(opened);
  const { meetingId, beacon } = opened;
  await f.view('choosing', f.nearby('ana', { op: 'join', beacon }));
  expect(await f.match(meetingId)).toMatchObject({
    role: 'sender',
    person: { name: 'Beto', phoneEnding: '42' },
  });
  expect(await f.view('ready', f.read('beto', meetingId))).toMatchObject({
    role: 'receiver',
    person: { name: 'Ana', phoneEnding: '01' },
  });
  expect(await f.approvals('ana')).toEqual([]);

  const key = crypto.randomUUID();
  const sent = await f.send('ana', meetingId, {}, key);
  expect(sent.status).toBe(200);
  const { approvalUrl, intentId } = (await sent.json()) as {
    approvalUrl: string;
    intentId: string;
  };
  expect(await (await f.send('ana', meetingId, {}, key)).json()).toMatchObject({ intentId });
  const session = await f.store.getWalletApprovalSession(intentId);
  expect(session).toMatchObject({
    customerId: 'ana',
    consumedAt: null,
    recipientDisplayName: 'Beto',
    prepared: { intent: { recipientAddress: f.addresses.beto, displayAmountCents: 500 } },
  });
  const page = await (await f.app.request(approvalUrl, {}, f.env)).text();
  expect(page).toContain('Beto');
  expect(page).not.toContain(phones.beto);

  for (const who of ['ana', 'beto'] as const)
    expect(await f.view('paying', f.read(who, meetingId))).toMatchObject({
      payment: 'reviewing',
      amountCents: 500,
      currency: 'USD',
    });
  const consumed = await f.store.consumeWalletApprovalSession({
    intentId,
    tokenHash: session!.tokenHash,
    nowIso: '2026-12-20T00:00:10.000Z',
    executionResult: { status: 'submitted' },
  });
  expect(consumed).not.toBeNull();
  f.advance(120_000);
  for (const [status, payment] of [
    ['submitted', 'submitted'],
    ['unverified', 'submitted'],
    ['approved', 'confirmed'],
    ['reversed', 'stopped'],
  ] as const) {
    await f.store.updateWalletApprovalSessionExecution(intentId, { status });
    const seen = await f.view('paying', f.read('beto', meetingId));
    expect(seen).toMatchObject({ payment });
    expect(seen.letGoAt !== null).toBe(payment === 'confirmed');
  }
});

test('the sender needs the number on the other phone, and the sender is never told which it is', async () => {
  using f = await setup();
  const { meetingId, beacon } = await f.open('beto');
  const choosing = await f.view('choosing', f.nearby('ana', { op: 'join', beacon }));
  expect(new Set(choosing.choices).size).toBe(3);
  expect(choosing.person).toEqual({ name: 'Beto', phoneEnding: '42' });
  expect(await f.view('choosing', f.read('ana', meetingId))).toEqual(choosing);
  expect(await f.view('choosing', f.nearby('ana', { op: 'join', beacon }))).toEqual(choosing);
  const matching = await f.view('matching', f.read('beto', meetingId));
  expect(choosing.choices).toContain(matching.number);
  expect(choosing).not.toHaveProperty('number');
  expect(JSON.stringify(choosing)).not.toMatch(new RegExp(phones.beto + '|' + f.addresses.beto));
  await refused(f.send('ana', meetingId));
  await refused(f.nearby('beto', { op: 'confirm', meetingId, number: matching.number }));
  await f.view('ready', f.nearby('ana', { op: 'confirm', meetingId, number: matching.number }));
  await f.addWallet('beto', { displayName: null });
  const sent = await f.send('ana', meetingId);
  expect(sent.status).toBe(200);
  const { approvalUrl } = (await sent.json()) as { approvalUrl: string };
  const page = await (await f.app.request(approvalUrl, {}, f.env)).text();
  expect(page).toContain('•• 42');
  const overview = await (await f.get('ana', 'overview')).text();
  expect(overview).toContain('•• 42');
  for (const text of [page, overview]) expect(text).not.toContain(phones.beto);
});

test('a saved contact using another name still has to match the number, and the page shows whose phone it is', async () => {
  using f = await setup();
  await f.saveContact('ana', phones.caro);
  await f.addWallet('caro', { displayName: 'Beto' });
  const { meetingId, beacon } = await f.open('caro');
  const { person } = await f.view('choosing', f.nearby('ana', { op: 'join', beacon }));
  expect(person).toEqual({ name: 'Beto', phoneEnding: '77' });
  await refused(f.send('ana', meetingId));
  const { number } = await f.view('matching', f.read('caro', meetingId));
  await f.view('ready', f.nearby('ana', { op: 'confirm', meetingId, number }));
  const sent = (await (await f.send('ana', meetingId)).json()) as { approvalUrl: string };
  const page = await (await f.app.request(sent.approvalUrl, {}, f.env)).text();
  expect(page).toContain('Beto');
  expect(page).toContain('•• 77');
  expect(page).not.toContain(phones.caro);
});

test('one wrong or missing number closes the meeting for good', async () => {
  using f = await setup();
  for (const guess of ['wrong', 'none'] as const) {
    const { meetingId, beacon } = await f.open('beto');
    const { choices } = await f.view('choosing', f.nearby('ana', { op: 'join', beacon }));
    const { number } = await f.view('matching', f.read('beto', meetingId));
    const answer = guess === 'none' ? null : choices.find((n) => n !== number)!;
    const closed = await f.view(
      'closed',
      f.nearby('ana', { op: 'confirm', meetingId, number: answer })
    );
    expect(closed.reason).toBe('number_mismatch');
    await f.view('closed', f.nearby('ana', { op: 'confirm', meetingId, number }));
    expect((await f.view('closed', f.read('beto', meetingId))).reason).toBe('number_mismatch');
    await refused(f.send('ana', meetingId));
  }
  expect(await f.approvals('ana')).toEqual([]);
});

test('two guesses at once count as one', async () => {
  using f = await setup();
  const { meetingId, beacon } = await f.open('beto');
  const { choices } = await f.view('choosing', f.nearby('ana', { op: 'join', beacon }));
  const replies = await Promise.all(
    choices.map((number) => f.nearby('ana', { op: 'confirm', meetingId, number }))
  );
  const states = await Promise.all(
    replies.map(async (r) => ((await r.json()) as { meeting: MeetingView }).meeting.state)
  );
  expect(new Set(states).size).toBe(1);
});

test('the right number is not always in the same place', async () => {
  using f = await setup();
  const positions = new Set<number>();
  for (let i = 0; i < 60; i += 1) {
    const { meetingId, beacon } = await f.open('beto');
    const { choices } = await f.view('choosing', f.nearby('ana', { op: 'join', beacon }));
    const { number } = await f.view('matching', f.read('beto', meetingId));
    positions.add(choices.indexOf(number));
  }
  expect(positions).toEqual(new Set([0, 1, 2]));
});

test('outsiders learn nothing and every refused join looks the same', async () => {
  using f = await setup();
  const { meetingId, beacon } = await f.open('beto');
  const join = (who: Name, value = beacon) => f.nearby(who, { op: 'join', beacon: value });
  const unknown = await refused(join('ana', 'f'.repeat(24)));
  expect(await refused(join('beto'))).toEqual(unknown);
  await f.view('choosing', join('ana'));
  expect(await refused(join('caro'))).toEqual(unknown);
  expect(await refused(f.read('caro', meetingId))).toEqual(unknown);
  expect(await refused(f.read('caro', 'nm_' + crypto.randomUUID()))).toEqual(unknown);
  for (const op of [
    { op: 'leave', meetingId },
    { op: 'confirm', meetingId, number: 500 },
  ])
    expect(await refused(f.nearby('caro', op))).toEqual(unknown);
  await f.view('choosing', f.read('ana', meetingId));

  const second = await f.open('beto');
  await f.addWallet('beto', { stellarNetwork: 'stellar-mainnet' });
  expect(await refused(join('ana', second.beacon))).toEqual(unknown);
  await f.addWallet('beto');
  f.advance(60_000);
  expect(await refused(join('ana', second.beacon))).toEqual(unknown);
});

test('a meeting nobody joins ends after a minute', async () => {
  using f = await setup();
  const { meetingId } = await f.open('beto');
  f.advance(59_999);
  await f.view('open', f.read('beto', meetingId));
  f.advance(1);
  expect((await f.view('closed', f.read('beto', meetingId))).reason).toBe('expired');
});

test('joining at the last moment leaves three minutes to pay, and joining again adds none', async () => {
  using f = await setup();
  const { meetingId, beacon } = await f.open('beto');
  f.advance(59_999);
  await f.view('choosing', f.nearby('ana', { op: 'join', beacon }));
  await f.match(meetingId);
  f.advance(100_000);
  await f.view('ready', f.nearby('ana', { op: 'join', beacon }));
  f.advance(79_999);
  await f.view('ready', f.read('ana', meetingId));
  f.advance(1);
  for (const who of ['ana', 'beto'] as const)
    expect((await f.view('closed', f.read(who, meetingId))).reason).toBe('expired');
  await refused(f.send('ana', meetingId));
  expect((await f.view('closed', f.nearby('ana', { op: 'leave', meetingId }))).reason).toBe(
    'expired'
  );
  expect(await f.approvals('ana')).toEqual([]);
});

test('when two people join at once exactly one gets the meeting', async () => {
  using f = await setup();
  const { beacon } = await f.open('beto');
  const replies = await Promise.all([
    f.nearby('ana', { op: 'join', beacon }),
    f.nearby('caro', { op: 'join', beacon }),
  ]);
  expect(replies.map((r) => r.status).sort()).toEqual([200, 404]);
});

test('two sends racing on one meeting make one approval', async () => {
  using f = await setup();
  const meetingId = await f.ready();
  const replies = await Promise.all([
    f.send('ana', meetingId),
    f.send('ana', meetingId, { amountCents: 700 }),
  ]);
  expect(replies.map((r) => r.status).sort()).toEqual([200, 404]);
  expect(await f.approvals('ana')).toHaveLength(1);
  await refused(f.send('ana', meetingId));
  expect(await f.approvals('ana')).toHaveLength(1);
});

test('only the sender can pay, and the client cannot name another recipient', async () => {
  using f = await setup();
  const meetingId = await f.ready();
  await refused(f.send('caro', meetingId));
  await refused(f.send('beto', meetingId));
  for (const extra of [
    { phone: phones.caro },
    { address: f.addresses.caro },
    { nearbyCustomerId: 'caro' },
  ])
    await refused(
      f.send('ana', meetingId, { recipient: { kind: 'nearby', meetingId, ...extra } }),
      400
    );
  for (const who of ['ana', 'beto', 'caro'] as const) expect(await f.approvals(who)).toEqual([]);
  await f.view('ready', f.read('ana', meetingId));
});

test('either person can leave before payment, and leaving twice changes nothing', async () => {
  using f = await setup();
  for (const who of ['ana', 'beto'] as const) {
    const meetingId = await f.ready();
    const left = await f.view('closed', f.nearby(who, { op: 'leave', meetingId }));
    expect(left.reason).toBe('left');
    expect(await f.view('closed', f.nearby(who, { op: 'leave', meetingId }))).toEqual(left);
    await refused(f.send('ana', meetingId));
  }
  const paying = await f.ready();
  expect((await f.send('ana', paying)).status).toBe(200);
  expect(await refused(f.nearby('beto', { op: 'leave', meetingId: paying }), 409)).toMatchObject({
    code: 'MEETING_IN_PAYMENT',
  });
});

test('opening again ends the previous unpaid meeting but not one being paid', async () => {
  using f = await setup();
  const paying = await f.ready();
  await f.send('ana', paying);
  const first = await f.ready();
  const second = await f.open('beto');
  expect(second.meetingId).not.toBe(first);
  expect((await f.view('closed', f.read('ana', first))).reason).toBe('left');
  await f.view('paying', f.read('ana', paying));
});

test('a payment that cannot be prepared returns the meeting to ready', async () => {
  using f = await setup();
  const meetingId = await f.ready();
  expect(await refused(f.send('ana', meetingId, { amountCents: 1001 }), 422)).toMatchObject({
    code: 'INSUFFICIENT_BALANCE',
  });
  await f.view('ready', f.read('beto', meetingId));
  await f.store.updateCustomerWalletOnchainPolicy('ana', {
    dailyLimitCents: 100,
    singleTxLimitCents: 100,
  });
  expect(await refused(f.send('ana', meetingId), 403)).toMatchObject({
    code: 'DENY_SINGLE_TX_LIMIT',
  });
  expect(await f.approvals('ana')).toEqual([]);
  await f.view('ready', f.read('ana', meetingId));
  expect((await f.send('ana', meetingId, { amountCents: 100 })).status).toBe(200);
  expect(await f.approvals('ana')).toHaveLength(1);
});

test('a send that died halfway expires instead of allowing a second approval', async () => {
  using f = await setup();
  const meetingId = await f.ready();
  f.sqlite
    .query("UPDATE nearby_meetings SET state='paying',amount_cents=500,currency='USD' WHERE id=?")
    .run(meetingId);
  await refused(f.send('ana', meetingId));
  await f.view('paying', f.read('beto', meetingId));
  f.advance(180_000);
  expect((await f.view('closed', f.read('beto', meetingId))).reason).toBe('expired');
  await refused(f.send('ana', meetingId));
});

test('each step wakes the other phone, including the decision on the approval page', async () => {
  using f = await setup();
  let { meetingId, beacon } = await f.open('beto');
  expect(await f.wakes('beto', () => f.nearby('ana', { op: 'join', beacon }))).toBe(true);
  expect(await f.wakes('ana', () => f.nearby('beto', { op: 'leave', meetingId }))).toBe(true);
  ({ meetingId, beacon } = await f.open('beto'));
  await f.nearby('ana', { op: 'join', beacon });
  await f.match(meetingId);
  let approval = { approvalUrl: '', intentId: '' };
  expect(
    await f.wakes('beto', async () => {
      approval = (await (await f.send('ana', meetingId)).json()) as typeof approval;
    })
  ).toBe(true);
  const token = new URL(approval.approvalUrl).searchParams.get('token');
  expect(
    await f.wakes('beto', () =>
      f.app.request(
        origin + '/v1/approvals/' + approval.intentId + '/authorize',
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ token, customerId: 'ana', decision: 'rejected' }),
        },
        f.env
      )
    )
  ).toBe(true);
  expect(await f.view('paying', f.read('beto', meetingId))).toMatchObject({ payment: 'stopped' });
  await refused(f.send('ana', meetingId));
});

test('a request needs a session and the wallet origin', async () => {
  using f = await setup();
  const open = { op: 'open' };
  await refused(f.nearby(null, open), 401);
  await refused(f.read(null, 'nm_' + crypto.randomUUID()), 401);
  await refused(f.nearby('ana', open, { origin: 'https://evil.example' }), 403);
  await refused(f.nearby('ana', { ...open, customerId: 'caro' }), 400);
});

test.each([
  ['approved', '&return=app', 200, 'pasillo://nearby'],
  ['submitted', '&return=app', 202, 'pasillo://nearby'],
  ['rejected', '&return=app', 200, 'pasillo://nearby'],
  ['unknown', '&return=app', 500, undefined],
  ['approved', '', 200, undefined],
  ['approved', '&return=https://evil.example', 200, undefined],
  ['rejected', '&return=pasillo://evil', 200, undefined],
  ['approved', '&return=https://evil.example&return=app', 200, undefined],
])('a payment %s with "%s" (%i) returns to %s', async (outcome, query, status, target) => {
  using f = await setup();
  const sent = await f.send('ana', await f.ready());
  const { approvalUrl } = (await sent.json()) as { approvalUrl: string };
  const res = await f.app.request(approvalUrl + query, {}, f.env);
  expect(res.status).toBe(200);
  const html = await res.text();
  expect(html).not.toContain('evil');
  const script = html.match(/<script>([\s\S]*?)<\/script>/)![1]!;
  class Node extends EventTarget {
    hidden = true;
    disabled = false;
    textContent = '';
    setAttribute() {}
    async click() {
      this.dispatchEvent(new Event('click'));
      await Bun.sleep(5);
    }
  }
  const nodes = new Map<string, Node>();
  const node = (id: string) => {
    if (!nodes.has(id)) nodes.set(id, new Node());
    return nodes.get(id)!;
  };
  const location: { search: string; origin: string; href?: string } = {
    search: new URL(approvalUrl + query).search,
    origin,
  };
  const browser = Object.assign(new EventTarget(), {
    PublicKeyCredential: {},
    location,
    WebSocket: class extends EventTarget {
      close() {}
    },
  });
  const bytes = new Uint8Array([1]);
  new Function('window', 'document', 'navigator', 'fetch', script)(
    browser,
    { getElementById: (id: string) => (id === 'flight' ? null : node(id)) },
    {
      credentials: {
        get: async () => ({
          rawId: bytes,
          response: { clientDataJSON: bytes, authenticatorData: bytes, signature: bytes },
        }),
      },
    },
    async (path: string) =>
      path.includes('/prepare')
        ? Response.json({
            ok: true,
            customerId: 'ana',
            sessionKind: 'transfer',
            hasRegisteredPasskey: true,
            allowCredentials: [{ id: 'AQ' }],
            webAuthnChallenge: 'AQ',
            rpId: 'wallet.example',
            customerView: { receiveAmountCents: 500, currency: 'USD', recipientName: 'Beto' },
          })
        : Response.json({ ok: status < 500, status: outcome }, { status })
  );
  expect(location.href).toBeUndefined();
  await node(outcome === 'rejected' ? 'cancel-btn' : 'approve-btn').click();
  expect(location.href).toBe(target!);
});

/** One person's phone: the app's own meeting logic and server client, with a clock that may be wrong. */
function phone(f: Awaited<ReturnType<typeof setup>>, who: Name, clockOff = 0) {
  const clock = () => f.now() + clockOff;
  const fetcher = ((url: string, init: RequestInit) =>
    f.app.request(
      url,
      { ...init, headers: { ...(init.headers as object), cookie: f.cookies[who] } },
      f.env
    )) as typeof fetch;
  const api = createApi(origin, fetcher, clock);
  let state: State = START;
  let signals: Signals = {};
  const sheets: string[] = [];
  const send = async (event: Event): Promise<void> => {
    const [next, effects] = step(state, event);
    state = next;
    for (const effect of effects) {
      if (effect.do === 'command')
        await send({ type: 'view', run: effect.run, meeting: await api.meeting(effect.command) });
      else if (effect.do === 'prepare')
        await send({
          type: 'prepared',
          run: effect.run,
          ...(await api.prepare(effect.meetingId, effect.amount, effect.key)),
        });
      else if (effect.do === 'open_sheet') sheets.push(effect.url);
      else await api.cancelApproval(effect.intentId, crypto.randomUUID());
    }
  };
  const at = <A extends State['at']>(where: A) => {
    expect(state.at).toBe(where);
    return state as Extract<State, { at: A }>;
  };
  return {
    send,
    at,
    sheets,
    clock,
    radio: () => radioFor(state, strongest(signals)),
    pull: () => pullOf(signals, 'beacon' in state ? state.beacon : strongest(signals)),
    async refresh() {
      const id = watchedMeeting(state);
      if (id) await send({ type: 'view', run: state.run, meeting: await api.readMeeting(id) });
    },
    async sense(now: number, heard?: { beacon: string; rssi: number }) {
      signals = heard ? hear(signals, heard.beacon, heard.rssi, now) : forget(signals, now);
      await send({ type: 'near', nearest: nearest(signals, now) });
      if (!heard) await send({ type: 'tick', now });
    },
  };
}
type Phone = ReturnType<typeof phone>;

/** Bluetooth between two phones. Each hears only what the other says and it is listening for. */
async function together(
  f: { advance(ms: number): void },
  pair: [Phone, Phone],
  dbm: number,
  ms: number
) {
  for (let spent = 0; spent < ms; spent += 250) {
    f.advance(250);
    for (const [me, other] of [pair, [pair[1], pair[0]]] as const) {
      const now = me.clock();
      const said = other.radio()?.say;
      if (said && said.kind === me.radio()?.hear)
        await me.sense(now, { beacon: said.beacon, rssi: dbm });
      await me.sense(now);
    }
  }
}
const TOUCHING = -40;
const ACROSS_A_TABLE = -76;
const LIFTED_TO_READ = -90;

test('two phones with wrong clocks meet, are lifted to read the number, and pay at one moment', async () => {
  using f = await setup();
  const [slow, fast] = [-7 * 60_000, 12 * 60_000];
  const ana = phone(f, 'ana', slow);
  const beto = phone(f, 'beto', fast);
  const pair: [Phone, Phone] = [ana, beto];
  await beto.send({ type: 'receive' });
  await ana.send({ type: 'send', currency: 'USD' });
  await ana.send({ type: 'pick', amount: { cents: 500, currency: 'USD' } });
  await ana.send({ type: 'look' });

  await together(f, pair, ACROSS_A_TABLE, 3_000);
  ana.at('looking');
  beto.at('open');
  for (const side of pair) {
    expect(side.pull()).toBeGreaterThan(0.05);
    expect(side.pull()).toBeLessThan(0.5);
  }

  await together(f, pair, TOUCHING, 2_000);
  ana.at('choosing');
  await beto.refresh();
  for (const side of pair) expect(side.pull()).toBe(1);
  const { number } = beto.at('showing');

  await together(f, pair, LIFTED_TO_READ, 20_000);
  await ana.send({ type: 'answer', number });
  await beto.refresh();
  expect(ana.at('review').number).toBe(number);
  expect(beto.at('showing')).toMatchObject({ number, matched: true });

  await together(f, pair, LIFTED_TO_READ, 20_000);
  await ana.send({ type: 'approve', key: crypto.randomUUID() });
  const { intentId } = ana.at('approving');
  await beto.refresh();
  expect(beto.at('incoming')).toMatchObject({ approved: false, number });

  const session = await f.store.getWalletApprovalSession(intentId);
  await f.store.consumeWalletApprovalSession({
    intentId,
    tokenHash: session!.tokenHash,
    nowIso: new Date(f.now()).toISOString(),
    executionResult: { status: 'approved' },
  });
  await beto.refresh();
  f.advance(3_000);
  await ana.refresh();
  const landed = beto.at('received');
  expect(landed.amount).toEqual({ cents: 500, currency: 'USD' });
  expect(ana.at('sent').letGoAt - slow).toBe(landed.letGoAt - fast);
});

test('the mobile app reaches the approval page through this server, and cancelling stops both phones', async () => {
  using f = await setup();
  const ana = phone(f, 'ana');
  const beto = phone(f, 'beto');
  const overview = await f.get('ana', 'overview');
  expect(overview.status).toBe(200);
  expect(await overview.json()).toMatchObject({
    capabilities: { sendCurrencies: expect.arrayContaining(['USD']) },
  });

  await beto.send({ type: 'receive' });
  await ana.send({ type: 'send', currency: 'USD' });
  await ana.send({ type: 'pick', amount: { cents: 500, currency: 'USD' } });
  await ana.send({ type: 'look' });
  await together(f, [ana, beto], TOUCHING, 2_000);
  ana.at('choosing');
  await beto.refresh();
  await ana.send({ type: 'answer', number: beto.at('showing').number });
  ana.at('review');
  expect(await f.approvals('ana')).toEqual([]);

  await ana.send({ type: 'approve', key: crypto.randomUUID() });
  const { intentId } = ana.at('approving');
  expect(ana.sheets).toHaveLength(1);
  const page = await f.app.request(ana.sheets[0]! + '&return=app', {}, f.env);
  expect(await page.text()).toContain('Beto');
  await beto.refresh();
  expect(beto.at('incoming')).toMatchObject({ amount: { cents: 500 }, approved: false });

  await ana.send({ type: 'cancel' });
  await ana.refresh();
  await beto.refresh();
  expect(ana.at('stopped').why).toBe('not_approved');
  expect(beto.at('stopped').why).toBe('not_approved');
  expect(await f.approvals('ana')).toEqual([]);
  expect(await f.store.getWalletApprovalSession(intentId)).toMatchObject({
    executionResult: { status: 'rejected' },
  });
});
