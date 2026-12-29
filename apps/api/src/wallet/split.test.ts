import { StrKey } from '@stellar/stellar-sdk';
import { createD1HarnessStore, ensureD1Schema, hashSecretToken } from '@stellar-whatsapp/db';
import {
  MAX_SEATS,
  sharesOf,
  type GuestView,
  type HostView,
  type Picks,
  type SplitView,
} from '@stellar-whatsapp/nearby';
import { bytesToBase64Url } from '@stellar-whatsapp/wallet-core';
import { createStellarWalletAdapter } from '@stellar-whatsapp/wallet-stellar';
import { signWhatsAppPayload } from '@stellar-whatsapp/whatsapp';
import { expect, test } from 'bun:test';
import { createSqliteBackedD1Shim } from '../../../../packages/db/src/d1-test-shim';
import {
  generatePasskeyFixture,
  signWebAuthnChallenge,
} from '../../../../packages/wallet-stellar/src/testing/passkeys';
import { createApiApp } from '../app';
import { signServiceRequest } from '../service-auth';

const origin = 'https://wallet.example';
const rpId = 'wallet.example';
const phones = {
  ana: '15550100001',
  leo: '15550100042',
  maya: '15550100077',
  sam: '15550100088',
  zoe: '15550100099',
};
type Name = keyof typeof phones;
const names = Object.keys(phones) as Name[];
const line = (id: string, name: string, cents: number, quantity = 1) => ({
  id,
  name,
  quantity,
  cents,
});
const dinner = {
  title: 'Mango & Mint',
  currency: 'USD' as const,
  items: [
    line('salmon', 'Grilled Salmon', 2_100),
    line('pasta', 'Truffle Pasta', 1_850),
    line('salad', 'Mango Salad', 1_200),
    line('lemonade', 'Mint Lemonade', 1_350, 3),
  ],
  taxCents: 520,
  tipCents: 0,
  feesCents: 0,
  discountCents: 0,
  totalCents: 7_020,
};

async function setup() {
  const { d1: source, sqlite, close } = createSqliteBackedD1Shim();
  await ensureD1Schema(source);
  /** Lets another request slip in right before the statement that contains `sql` runs. */
  let ahead: { sql: string; act: () => unknown } | undefined;
  const slipIn = async (query: string) => {
    if (!ahead || !query.includes(ahead.sql)) return;
    const { act } = ahead;
    ahead = undefined;
    await act();
  };
  const d1: typeof source = {
    ...source,
    prepare(query) {
      const watch = (statement: ReturnType<typeof source.prepare>) => {
        const { all, bind } = statement;
        return Object.assign(statement, {
          query,
          bind: (...values: unknown[]) => watch(bind(...values) as typeof statement),
          all: async () => (await slipIn(query), all()),
        });
      };
      return watch(source.prepare(query));
    },
    async batch(statements) {
      for (const { query } of statements as { query: string }[]) await slipIn(query);
      return source.batch(statements);
    },
  };
  const store = createD1HarnessStore(source);
  let nowMs = Date.parse('2026-12-20T00:00:00Z');
  let outcome: 'confirmed' | 'submitted' | 'failed' = 'confirmed';
  let broadcasts = 0;
  const messages: { to: string; text: string }[] = [];
  const woken: string[] = [];
  const rpc = Object.assign(
    async (_: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      if (body.method !== 'simulateTransaction') throw new Error('Unexpected call ' + body.method);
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
    approvalRpId: rpId,
    liveRpc: true,
    fetchImpl: rpc,
    adapterConfig: {
      whatsappAppSecret: 'fixture',
      whatsappAccessToken: 'fixture',
      whatsappPhoneNumberId: 'fixture',
    },
    async sendWhatsAppReplyImpl(payload) {
      messages.push({ to: payload.to, text: JSON.stringify(payload) });
      return { ok: true, status: 200, responseBody: {} };
    },
    stellarAdapter: {
      ...createStellarWalletAdapter({
        fetchImpl: rpc,
        defaultSignatureExpirationLedger: 6_000_000,
        relayerProxy: {
          async submitSorobanAuth() {
            broadcasts += 1;
            return { txHash: String(broadcasts).padStart(64, 'a'), status: outcome, ledger: 6_401 };
          },
          async submitHostFunction() {
            throw new Error('Unexpected deployment');
          },
        },
      }),
      async getBalances() {
        return [
          {
            asset: 'USDC',
            decimals: 7,
            rawAmount: '1000000000',
            displayCurrency: 'USD',
            displayAmountCents: 10_000,
          },
        ];
      },
    },
  });
  const receiptSecret = crypto.randomUUID();
  const env = {
    DB: d1,
    PASILLO_WALLET_ORIGIN: origin,
    AUTH_SESSION_SECRET: crypto.randomUUID(),
    STELLAR_NETWORK: 'stellar-testnet',
    TRANSACTION_RECEIPT_SECRET: receiptSecret,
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
  const passkeys = {} as Record<Name, Awaited<ReturnType<typeof generatePasskeyFixture>>>;
  const addresses = {} as Record<Name, string>;
  for (const name of names) {
    passkeys[name] = await generatePasskeyFixture();
    addresses[name] = StrKey.encodeContract(
      Buffer.from(crypto.getRandomValues(new Uint8Array(32)))
    );
  }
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
      passkeyPublicKeySpki: passkeys[name].spkiBase64Url,
      passkeyRpId: rpId,
      passkeyCounter: 0,
      holdings: [],
      createdAt: '2026-11-01T00:00:00.000Z',
      ...over,
    });
  async function text(who: Name, body: string) {
    const raw = JSON.stringify({
      entry: [
        {
          changes: [
            {
              value: {
                messages: [
                  {
                    id: crypto.randomUUID(),
                    type: 'text',
                    text: { body },
                    timestamp: String(Math.floor(nowMs / 1000)),
                    from: phones[who],
                  },
                ],
              },
            },
          ],
        },
      ],
    });
    messages.length = 0;
    const res = await app.request(
      '/v1/channels/whatsapp/webhook',
      {
        method: 'POST',
        body: raw,
        headers: {
          'x-hub-signature-256': await signWhatsAppPayload(raw, 'fixture'),
          'content-type': 'application/json',
        },
      },
      env
    );
    expect(res.status).toBe(200);
    return messages.at(-1)?.text ?? '';
  }
  const cookies: Partial<Record<Name, string>> = {};
  async function login(name: Name) {
    const code = (await text(name, 'Pasillo login es')).match(/[A-F0-9]{16}/)![0];
    const res = await app.request(
      '/v1/wallet/session',
      {
        method: 'POST',
        headers: { origin, 'content-type': 'application/json' },
        body: JSON.stringify({ code }),
      },
      env
    );
    cookies[name] = res.headers.get('set-cookie')!.split(';')[0]!;
  }
  async function connect(name: Name, over?: Record<string, unknown>) {
    await addWallet(name, over);
    await login(name);
  }
  for (const name of names) if (name !== 'sam') await connect(name);

  const post = (who: Name | null, route: string, body: unknown, headers: object = {}) =>
    app.request(
      origin + '/v1/wallet/' + route,
      {
        method: 'POST',
        headers: {
          origin,
          'content-type': 'application/json',
          ...(who ? { cookie: cookies[who]! } : {}),
          ...headers,
        },
        body: JSON.stringify(body),
      },
      env
    );
  const get = (who: Name | null, route: string) =>
    app.request(
      origin + '/v1/wallet/' + route,
      { headers: who ? { cookie: cookies[who]! } : {} },
      env
    );
  const split = (who: Name | null, body: unknown, headers?: object) =>
    post(who, 'splits', body, headers);
  const read = (who: Name | null, id: string) => get(who, 'splits/' + id);
  async function view(res: Response | Promise<Response>) {
    const response = await res;
    expect(response.status).toBe(200);
    return ((await response.json()) as { split: SplitView }).split;
  }
  const asHost = async (res: Response | Promise<Response>) => {
    const seen = await view(res);
    expect(seen.role).toBe('host');
    return seen as HostView;
  };
  const asGuest = async (res: Response | Promise<Response>, state: GuestView['state']) => {
    const seen = await view(res);
    expect(seen).toMatchObject({ role: 'guest', state });
    return seen as GuestView;
  };
  const open = (who: Name = 'ana', bill: unknown = dinner) =>
    asHost(split(who, { op: 'open', bill }));
  async function sit(who: Name, splitId: string) {
    const { table } = await asHost(read('ana', splitId));
    await asGuest(split(who, { op: 'join', beacon: table!.beacon }), 'matching');
    return asGuest(split(who, { op: 'confirm', splitId, number: table!.number }), 'seated');
  }
  const add = (splitId: string, who: Name, name: string = who) =>
    asHost(split('ana', { op: 'add', splitId, name, phone: '+' + phones[who] }));
  const seatIds = (seen: HostView) =>
    Object.fromEntries(
      seen.seats.map((seat) => [
        names.find((name) => phones[name].endsWith(seat.phoneEnding!))!,
        seat.seatId,
      ])
    ) as Record<Name, string>;
  /** What the host's phone sends: the picks it holds and the shares it worked out from the seats. */
  async function ask(splitId: string, who: Partial<Record<string, Name[]>> | 'equal') {
    const seen = await asHost(read('ana', splitId));
    const ids = seatIds(seen);
    const mode = who === 'equal' ? ('equal' as const) : ('items' as const);
    const picks: Picks =
      who === 'equal'
        ? {}
        : Object.fromEntries(
            Object.entries(who).map(([item, had]) => [item, had!.map((name) => ids[name])])
          );
    const seats = seen.seats.map(({ seatId }) => seatId);
    const { shares } = sharesOf(seen.bill, mode, picks, seats);
    return { op: 'request' as const, splitId, mode, picks, shares };
  }
  const everyoneHad = {
    salmon: ['leo'],
    pasta: ['ana'],
    salad: ['maya'],
    lemonade: ['ana', 'leo', 'maya'],
  } satisfies Record<string, Name[]>;
  /** Ana, Leo and Maya are seated and have been asked for what they had. */
  async function asked() {
    const { splitId } = await open();
    await sit('leo', splitId);
    await sit('maya', splitId);
    return asHost(split('ana', await ask(splitId, everyoneHad)));
  }
  const act = (who: Name, body: unknown) =>
    post(who, 'actions', body, { 'idempotency-key': crypto.randomUUID() });
  async function review(who: Name, id: string) {
    const res = await act(who, { kind: 'pay_request', id });
    expect(res.status).toBe(200);
    const { approvalUrl, intentId } = (await res.json()) as {
      approvalUrl: string;
      intentId: string;
    };
    return { intentId, token: new URL(approvalUrl).searchParams.get('token')! };
  }
  async function approve(who: Name, { intentId, token }: { intentId: string; token: string }) {
    const path = origin + '/v1/approvals/' + intentId;
    const prepared = await app.request(path + '/prepare?token=' + token, {}, env);
    expect(prepared.status).toBe(200);
    const { webAuthnChallenge } = (await prepared.json()) as { webAuthnChallenge: string };
    const { clientDataBytes, authData, sig } = await signWebAuthnChallenge({
      privateKey: passkeys[who].keyPair.privateKey,
      challengeBase64Url: webAuthnChallenge,
      rpId,
      origin,
    });
    return app.request(
      path + '/authorize',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          token,
          customerId: who,
          decision: 'approved',
          passkeyProof: {
            credentialId: 'cred_' + who,
            clientDataJSONBase64Url: bytesToBase64Url(clientDataBytes),
            authenticatorDataBase64Url: bytesToBase64Url(authData),
            signatureBase64Url: bytesToBase64Url(sig),
          },
        }),
      },
      env
    );
  }
  const pay = async (who: Name, splitId: string) => {
    const { requestId } = await asGuest(read(who, splitId), 'requested');
    return approve(who, await review(who, requestId!));
  };
  /** The ledger check that arrives by itself, long after the phone that paid has gone. */
  async function ledgerSays(status: 'confirmed' | 'failed', txHash: string) {
    const request = new Request(origin + '/v1/webhooks/transactions', {
      method: 'POST',
      body: JSON.stringify({
        network: 'stellar-testnet',
        txHash,
        blockOrLedger: 6_401,
        blockHash: 'b'.repeat(64),
        status,
      }),
    });
    const signed = await signServiceRequest(request, receiptSecret, new Date(nowMs));
    expect((await app.request(signed, {}, env)).status).toBe(200);
  }
  const requests = (who: Name) =>
    sqlite
      .query(
        `SELECT id,status,amount_cents,currency,asset_code,recipient_hint,expires_at FROM claimable_payment_links
         WHERE sender_customer_id=? ORDER BY amount_cents`
      )
      .all(who) as Record<string, string | number>[];
  const topic = (who: Name) => hashSecretToken('customer:' + who, 'pasillo:wallet-events:v1');
  return {
    app,
    env,
    d1,
    store,
    sqlite,
    addresses,
    messages,
    addWallet,
    login,
    connect,
    get,
    split,
    read,
    view,
    asHost,
    asGuest,
    open,
    sit,
    add,
    seatIds,
    ask,
    asked,
    everyoneHad,
    act,
    review,
    approve,
    pay,
    ledgerSays,
    requests,
    text,
    before(sql: string, act: () => unknown) {
      ahead = { sql, act };
    },
    broadcasts: () => broadcasts,
    lastTx: () => String(broadcasts).padStart(64, 'a'),
    ledgerIs: (next: typeof outcome) => {
      outcome = next;
    },
    async wakes(action: () => unknown) {
      woken.length = 0;
      await action();
      const heard = await Promise.all(
        names.map(async (name) => (woken.includes(await topic(name)) ? [name] : []))
      );
      return heard.flat();
    },
    advance: (ms: number) => {
      nowMs += ms;
    },
    [Symbol.dispose]: close,
  };
}

async function refused(res: Response | Promise<Response>, status = 404) {
  const response = await res;
  expect(response.status).toBe(status);
  return (await response.json()) as { ok: false; code: string };
}
const byName = (seen: HostView) => Object.fromEntries(seen.seats.map((seat) => [seat.name, seat]));

test('a dinner goes from an open table to everyone square, with one payment confirmed late', async () => {
  using f = await setup();
  const opened = await f.open();
  const { splitId } = opened;
  expect(opened).toMatchObject({
    state: 'gathering',
    title: 'Mango & Mint',
    totalCents: 7_020,
    mode: null,
    picks: {},
    seats: [{ name: 'Ana', phoneEnding: '01', via: 'host', isYou: true, state: 'seated' }],
    table: { expiresAt: '2026-12-20T00:30:00.000Z' },
  });

  await f.sit('leo', splitId);
  await f.sit('maya', splitId);
  await f.add(splitId, 'sam', 'Sam');
  const gathered = await f.asHost(f.read('ana', splitId));
  expect(gathered.seats.map(({ name, via, shareCents }) => [name, via, shareCents])).toEqual([
    ['Ana', 'host', null],
    ['Leo', 'nearby', null],
    ['Maya', 'nearby', null],
    ['Sam', 'contact', null],
  ]);

  const command = await f.ask(splitId, { ...f.everyoneHad, lemonade: ['leo', 'maya', 'sam'] });
  const requested = await f.asHost(f.split('ana', command));
  expect(requested).toMatchObject({ state: 'requested', mode: 'items', table: null });
  const share = Object.fromEntries(requested.seats.map((s) => [s.name, s.shareCents]));
  expect(share).toEqual({ Ana: 1_998, Leo: 2_754, Maya: 1_782, Sam: 486 });
  expect(requested.seats.map(({ state }) => state)).toEqual(['seated', 'asked', 'asked', 'asked']);
  expect(f.requests('ana')).toEqual(
    [
      { amount_cents: 486, recipient_hint: phones.sam },
      { amount_cents: 1_782, recipient_hint: phones.maya },
      { amount_cents: 2_754, recipient_hint: phones.leo },
    ].map((row) => ({
      ...row,
      id: expect.any(String),
      status: 'open',
      currency: 'USD',
      asset_code: 'USDC',
      expires_at: '2026-12-23T00:00:00.000Z',
    }))
  );

  const leo = await f.asGuest(f.read('leo', splitId), 'requested');
  expect(leo).toMatchObject({
    host: { name: 'Ana', phoneEnding: '01' },
    seat: { state: 'asked', shareCents: 2_754, isYou: true },
    items: [
      { name: 'Grilled Salmon', cents: 2_100 },
      { name: 'Mint Lemonade', cents: 450 },
    ],
  });

  expect((await f.pay('leo', splitId)).status).toBe(200);
  let leoSaw: GuestView | undefined;
  f.before('SET let_go_at', async () => {
    f.advance(5_000);
    leoSaw = await f.asGuest(f.read('leo', splitId), 'requested');
  });
  const landed = byName(await f.asHost(f.read('ana', splitId)))['Leo']!;
  expect(landed).toMatchObject({ state: 'paid', letGoAt: '2026-12-20T00:00:05.900Z' });
  expect(leoSaw!.seat).toMatchObject({ state: 'paid', letGoAt: landed.letGoAt });
  f.advance(5_000);
  expect((await f.asGuest(f.read('leo', splitId), 'requested')).seat).toEqual(leoSaw!.seat);

  f.ledgerIs('submitted');
  expect((await f.pay('maya', splitId)).status).toBe(202);
  const waiting = await f.asGuest(f.read('maya', splitId), 'requested');
  expect(waiting).toMatchObject({ requestId: null, seat: { state: 'submitted', letGoAt: null } });

  await f.connect('sam');
  f.ledgerIs('confirmed');
  expect((await f.pay('sam', splitId)).status).toBe(200);
  expect(await f.asHost(f.read('ana', splitId))).toMatchObject({ state: 'requested' });

  f.advance(60 * 60_000);
  expect(await f.wakes(() => f.ledgerSays('confirmed', '2'.padStart(64, 'a')))).toEqual([
    'ana',
    'leo',
    'maya',
    'sam',
  ]);
  await f.login('ana');
  await f.login('maya');
  const square = await f.asHost(f.read('ana', splitId));
  expect(square.state).toBe('closed');
  expect(square.seats.map(({ state }) => state)).toEqual(['seated', 'paid', 'paid', 'paid']);
  await f.asGuest(f.read('maya', splitId), 'closed');
  expect(f.requests('ana').map(({ status }) => status)).toEqual(['claimed', 'claimed', 'claimed']);
  expect(f.broadcasts()).toBe(3);
});

test('two guests who sit down at once both get a seat', async () => {
  using f = await setup();
  const { splitId, table } = await f.open();
  const both = ['leo', 'maya'] as const;
  await Promise.all(
    both.map((who) => f.asGuest(f.split(who, { op: 'join', beacon: table!.beacon }), 'matching'))
  );
  await Promise.all(
    both.map((who) =>
      f.asGuest(f.split(who, { op: 'confirm', splitId, number: table!.number }), 'seated')
    )
  );
  const { seats } = await f.asHost(f.read('ana', splitId));
  expect(seats.map(({ name }) => name).sort()).toEqual(['Ana', 'Leo', 'Maya']);
  expect(seats[0]).toMatchObject({ name: 'Ana', isYou: true });
  await f.asGuest(f.split('leo', { op: 'join', beacon: table!.beacon }), 'seated');
  expect((await f.asHost(f.read('ana', splitId))).seats).toEqual(seats);
});

test('one wrong number ends it for that phone, and the next person cannot learn from it', async () => {
  using f = await setup();
  const { splitId, table } = await f.open();
  const { beacon, number } = table!;
  const join = (who: Name) => f.asGuest(f.split(who, { op: 'join', beacon }), 'matching');
  const confirm = (who: Name, guess: number | null) =>
    f.split(who, { op: 'confirm', splitId, number: guess });
  const leo = await join('leo');
  const maya = await join('maya');
  expect(leo.choices).toHaveLength(3);
  expect(leo.choices).toContain(number);
  expect(maya.choices).toEqual(leo.choices);
  expect(leo).toMatchObject({ seat: null, items: [], requestId: null });

  const wrong = leo.choices!.find((choice) => choice !== number)!;
  expect(await f.wakes(() => confirm('leo', wrong))).toEqual(['ana', 'maya']);
  await f.asGuest(f.read('leo', splitId), 'closed');
  await f.asGuest(f.split('leo', { op: 'join', beacon }), 'closed');
  await f.asGuest(confirm('leo', number), 'closed');

  const redrawn = await f.asHost(f.read('ana', splitId));
  expect(redrawn.table!.number).not.toBe(number);
  expect(redrawn.seats).toHaveLength(1);
  const stale = await f.asGuest(confirm('maya', number), 'matching');
  expect(stale.choices!.some((choice) => leo.choices!.includes(choice))).toBe(false);
  await f.asGuest(confirm('maya', redrawn.table!.number), 'seated');

  await join('zoe');
  await f.asGuest(confirm('zoe', null), 'closed');
  await join('zoe');
  await f.asGuest(confirm('zoe', redrawn.table!.number), 'seated');
  await f.add(splitId, 'leo', 'Leo from work');
  expect((await f.asGuest(f.read('leo', splitId), 'seated')).seat).toMatchObject({
    name: 'Leo from work',
    via: 'contact',
  });
});

test('three guesses at once from one phone count as one', async () => {
  using f = await setup();
  const endings = new Set<string>();
  for (let round = 0; round < 12; round += 1) {
    const { splitId, table } = await f.open('ana', { ...dinner, title: 'Round ' + round });
    const { choices } = await f.asGuest(
      f.split('leo', { op: 'join', beacon: table!.beacon }),
      'matching'
    );
    const answers = await Promise.all(
      choices!.map((number) => f.view(f.split('leo', { op: 'confirm', splitId, number })))
    );
    const states = new Set(answers.map(({ state }) => state));
    expect(states.size).toBe(1);
    for (const state of states) endings.add(state);
  }
  // Three guesses that all counted would find the number every time.
  expect(endings).toContain('closed');
});

test('asking twice, even at the same moment, asks each person once', async () => {
  using f = await setup();
  const { splitId } = await f.open();
  await f.sit('leo', splitId);
  await f.sit('maya', splitId);
  const command = await f.ask(splitId, f.everyoneHad);
  const [first, second] = await Promise.all([
    f.asHost(f.split('ana', command)),
    f.asHost(f.split('ana', command)),
  ]);
  expect(second).toEqual(first);
  const once = f.requests('ana');
  expect(once).toHaveLength(2);
  f.advance(60_000);
  expect(await f.asHost(f.split('ana', await f.ask(splitId, 'equal')))).toEqual(first);
  expect(f.requests('ana')).toEqual(once);
});

test('a request that dies between two guests asks nobody, and asking again asks both once', async () => {
  using f = await setup();
  const { splitId } = await f.open();
  await f.sit('leo', splitId);
  await f.sit('maya', splitId);
  const command = await f.ask(splitId, f.everyoneHad);
  f.sqlite.exec(
    `CREATE TRIGGER lost BEFORE INSERT ON claimable_payment_links
     WHEN EXISTS (SELECT 1 FROM claimable_payment_links) BEGIN SELECT RAISE(ABORT,'lost'); END`
  );
  await refused(f.split('ana', command), 503);
  expect(f.requests('ana')).toEqual([]);
  expect(await f.asHost(f.read('ana', splitId))).toMatchObject({ state: 'gathering', mode: null });
  f.sqlite.exec('DROP TRIGGER lost');
  const asked = await f.asHost(f.split('ana', command));
  expect(asked.seats.map(({ state }) => state)).toEqual(['seated', 'asked', 'asked']);
  expect(f.requests('ana')).toHaveLength(2);
});

test('a share the host did not see is never asked for', async () => {
  using f = await setup();
  const { splitId } = await f.open();
  await f.sit('leo', splitId);
  await f.sit('maya', splitId);
  const command = await f.ask(splitId, f.everyoneHad);
  const [ana, leo] = Object.keys(command.shares) as [string, string];
  const { [leo]: dropped, ...missing } = command.shares;
  for (const shares of [
    { ...command.shares, [leo]: dropped! + 1, [ana]: command.shares[ana]! - 1 },
    { ...missing, [ana]: command.shares[ana]! + dropped! },
    { ...command.shares, ['st_' + crypto.randomUUID()]: 0 },
    {},
  ])
    expect(await refused(f.split('ana', { ...command, shares }), 409)).toMatchObject({
      code: 'SPLIT_CHANGED',
    });
  const open = await f.ask(splitId, { ...f.everyoneHad, salad: [] });
  expect(await refused(f.split('ana', open), 409)).toMatchObject({ code: 'ITEMS_OPEN' });
  await f.add(splitId, 'zoe');
  expect(await refused(f.split('ana', command), 409)).toMatchObject({ code: 'SPLIT_CHANGED' });
  expect(f.requests('ana')).toEqual([]);
  await f.asHost(f.split('ana', await f.ask(splitId, f.everyoneHad)));
  expect(f.requests('ana')).toHaveLength(2);
});

test.each([
  ['sits down', ['Ana', 'Leo', 'Maya', 'Zoe']],
  ['leaves', ['Ana', 'Leo']],
  ['takes the seat of another', ['Ana', 'Leo', 'Zoe']],
])('when someone %s as the host asks, nobody is asked for a wrong share', async (what, names) => {
  using f = await setup();
  const { splitId, table } = await f.open();
  await f.sit('leo', splitId);
  await f.sit('maya', splitId);
  await f.asGuest(f.split('zoe', { op: 'join', beacon: table!.beacon }), 'matching');
  const { maya } = f.seatIds(await f.asHost(f.read('ana', splitId)));
  const command = await f.ask(splitId, 'equal');
  f.before("SET state='requested'", async () => {
    if (what !== 'sits down')
      await f.asGuest(f.split('maya', { op: 'remove', splitId, seatId: maya }), 'closed');
    if (what !== 'leaves')
      await f.asGuest(f.split('zoe', { op: 'confirm', splitId, number: table!.number }), 'seated');
  });
  expect(await refused(f.split('ana', command), 409)).toMatchObject({ code: 'SPLIT_CHANGED' });
  const seen = await f.asHost(f.read('ana', splitId));
  expect(seen).toMatchObject({ state: 'gathering', mode: null });
  expect(seen.seats.map(({ name }) => name)).toEqual(names);
  expect(f.requests('ana')).toEqual([]);
});

test('cash and close lose to a payment that already started', async () => {
  using f = await setup();
  const { splitId, seats } = await f.asked();
  const leo = seats.find(({ name }) => name === 'Leo')!.seatId;
  f.ledgerIs('submitted');
  expect((await f.pay('leo', splitId)).status).toBe(202);
  const before = await f.asHost(f.read('ana', splitId));
  for (const command of [
    { op: 'cash', splitId, seatId: leo },
    { op: 'close', splitId },
  ]) {
    expect(await refused(f.split('ana', command), 409)).toMatchObject({ code: 'SPLIT_IN_PAYMENT' });
    expect(await f.asHost(f.read('ana', splitId))).toEqual(before);
  }
  await f.ledgerSays('confirmed', f.lastTx());
  expect(await refused(f.split('ana', { op: 'cash', splitId, seatId: leo }), 409)).toMatchObject({
    code: 'SPLIT_IN_PAYMENT',
  });
  const closed = await f.asHost(f.split('ana', { op: 'close', splitId }));
  expect(closed.state).toBe('closed');
  expect(closed.seats.map(({ state }) => state)).toEqual(['seated', 'paid', 'stopped']);
});

test('nobody can pay a part that was settled in cash or closed while they were approving it', async () => {
  using f = await setup();
  const { splitId, seats } = await f.asked();
  const reviews = {
    leo: await f.review('leo', (await f.asGuest(f.read('leo', splitId), 'requested')).requestId!),
    maya: await f.review(
      'maya',
      (await f.asGuest(f.read('maya', splitId), 'requested')).requestId!
    ),
  };
  const leo = seats.find(({ name }) => name === 'Leo')!.seatId;
  const cash = { op: 'cash', splitId, seatId: leo };
  expect(byName(await f.asHost(f.split('ana', cash)))['Leo']).toMatchObject({
    state: 'cash',
    letGoAt: null,
  });
  expect(byName(await f.asHost(f.split('ana', cash)))['Leo']!.state).toBe('cash');
  expect((await f.approve('leo', reviews.leo)).status).toBe(409);
  expect(await f.asHost(f.split('ana', { op: 'close', splitId }))).toMatchObject({
    state: 'closed',
  });
  expect((await f.approve('maya', reviews.maya)).status).toBe(409);
  expect(f.broadcasts()).toBe(0);
  expect((await f.asGuest(f.read('maya', splitId), 'closed')).requestId).toBeNull();
  expect(f.requests('ana').map(({ status }) => status)).toEqual(['cancelled', 'cancelled']);
});

test('when cash and a payment arrive together exactly one of them counts', async () => {
  using f = await setup();
  const { splitId, seats } = await f.asked();
  const guest = await f.asGuest(f.read('leo', splitId), 'requested');
  const review = await f.review('leo', guest.requestId!);
  const seatId = seats.find(({ name }) => name === 'Leo')!.seatId;
  const [paid, cash] = await Promise.all([
    f.approve('leo', review),
    f.split('ana', { op: 'cash', splitId, seatId }),
  ]);
  expect([paid.status, cash.status].sort()).toEqual([200, 409]);
  const { state } = byName(await f.asHost(f.read('ana', splitId)))['Leo']!;
  expect(state).toBe(paid.status === 200 ? 'paid' : 'cash');
  expect(f.broadcasts()).toBe(paid.status === 200 ? 1 : 0);
});

test('a payment that fails can be tried again, and a request that runs out can be settled in cash', async () => {
  using f = await setup();
  const { splitId, seats } = await f.asked();
  f.ledgerIs('submitted');
  await f.pay('leo', splitId);
  await f.ledgerSays('failed', f.lastTx());
  const again = await f.asGuest(f.read('leo', splitId), 'requested');
  expect(again).toMatchObject({ requestId: expect.any(String), seat: { state: 'asked' } });

  f.advance(72 * 60 * 60_000);
  await f.login('ana');
  await f.login('leo');
  const late = await f.asHost(f.read('ana', splitId));
  expect(late).toMatchObject({ state: 'requested' });
  expect(late.seats.map(({ state }) => state)).toEqual(['seated', 'stopped', 'stopped']);
  expect(await f.asGuest(f.read('leo', splitId), 'requested')).toMatchObject({ requestId: null });
  for (const { seatId } of seats.slice(1))
    await f.asHost(f.split('ana', { op: 'cash', splitId, seatId }));
  expect((await f.asHost(f.read('ana', splitId))).state).toBe('closed');
});

test('someone who owes nothing is not asked, and a table where nobody owes is already square', async () => {
  using f = await setup();
  const { splitId } = await f.open();
  await f.sit('leo', splitId);
  await f.sit('maya', splitId);
  const all = { salmon: ['ana'], pasta: ['ana'], salad: ['ana'], lemonade: ['ana'] } as const;
  const command = await f.ask(splitId, { ...all, salmon: ['leo'] } as never);
  const asked = await f.asHost(f.split('ana', command));
  expect(asked).toMatchObject({ state: 'requested' });
  expect(byName(asked)['Maya']).toMatchObject({ state: 'seated', shareCents: 0 });
  expect(await f.asGuest(f.read('maya', splitId), 'requested')).toMatchObject({ requestId: null });
  expect(f.requests('ana')).toHaveLength(1);
  await f.pay('leo', splitId);
  expect((await f.asHost(f.read('ana', splitId))).state).toBe('closed');

  const treat = await f.open('ana', { ...dinner, title: 'My treat' });
  await f.sit('leo', treat.splitId);
  const none = await f.asHost(f.split('ana', await f.ask(treat.splitId, all as never)));
  expect(none.state).toBe('closed');
  expect(f.requests('ana')).toHaveLength(1);
});

test('an outsider learns nothing from any endpoint', async () => {
  using f = await setup();
  const { splitId, seats } = await f.asked();
  const seatId = seats[1]!.seatId;
  const unknown = 'sp_' + crypto.randomUUID();
  const expected = await refused(f.read('zoe', unknown));
  expect(expected.code).toBe('SPLIT_UNAVAILABLE');
  const command = await f.ask(splitId, f.everyoneHad);
  for (const id of [splitId, unknown]) {
    expect(await refused(f.read('zoe', id))).toEqual(expected);
    for (const attempt of [
      { op: 'join', beacon: 'f'.repeat(24) },
      { op: 'confirm', splitId: id, number: 500 },
      { op: 'confirm', splitId: id, number: null },
      { op: 'add', splitId: id, name: 'Zoe', phone: '+' + phones.zoe },
      { op: 'remove', splitId: id, seatId },
      { ...command, splitId: id },
      { op: 'cash', splitId: id, seatId },
      { op: 'close', splitId: id },
    ])
      expect(await refused(f.split('zoe', attempt))).toEqual(expected);
  }
  expect(await (await f.get('zoe', 'splits')).json()).toMatchObject({ splits: [] });
  for (const attempt of [
    { op: 'add', splitId, name: 'Zoe', phone: '+' + phones.zoe },
    { op: 'remove', splitId, seatId: seats[2]!.seatId },
    { op: 'remove', splitId, seatId: seats[0]!.seatId },
    command,
    { op: 'cash', splitId, seatId },
    { op: 'close', splitId },
  ])
    expect(await refused(f.split('leo', attempt))).toEqual(expected);
  await refused(f.split('ana', { op: 'remove', splitId, seatId: seats[0]!.seatId }));
  await refused(f.split('ana', { op: 'cash', splitId, seatId: seats[0]!.seatId }));
  const review = await f.get('zoe', 'preview?kind=payment_request&id=' + requestOf(f, 'Leo'));
  expect(review.status).toBe(404);

  await refused(f.split(null, { op: 'open', bill: dinner }), 401);
  await refused(f.get(null, 'splits'), 401);
  await refused(f.read(null, splitId), 401);
  await refused(f.split('ana', { op: 'close', splitId }, { origin: 'https://evil.example' }), 403);
  await refused(f.split('ana', { op: 'close', splitId, hostId: 'zoe' }), 400);
  await refused(f.split('ana', { op: 'open', bill: { ...dinner, currency: 'MXN' } }), 400);
  expect((await f.asHost(f.read('ana', splitId))).state).toBe('requested');
});
function requestOf(f: Awaited<ReturnType<typeof setup>>, name: string) {
  const row = f.sqlite.query('SELECT request_id FROM split_seats WHERE name=?').get(name);
  return (row as { request_id: string }).request_id;
}

test('phone numbers stay with their owners', async () => {
  using f = await setup();
  const { splitId } = await f.asked();
  for (const who of ['ana', 'leo', 'maya'] as const)
    for (const body of [await f.read(who, splitId), await f.get(who, 'splits')]) {
      const seen = await body.text();
      for (const name of names) expect(seen).not.toContain(phones[name]);
      if (who !== 'ana') expect(seen).not.toContain(who === 'leo' ? 'Maya' : 'Leo');
    }
});

test('the host clears a seat and a guest leaves theirs, until people have been asked', async () => {
  using f = await setup();
  const { splitId, table } = await f.open();
  await f.sit('leo', splitId);
  await f.sit('maya', splitId);
  const ids = f.seatIds(await f.asHost(f.read('ana', splitId)));
  const remove = (who: Name, seat: Name) =>
    f.split(who, { op: 'remove', splitId, seatId: ids[seat] });

  await refused(remove('maya', 'leo'));
  await refused(remove('ana', 'ana'));
  expect(await f.wakes(() => remove('ana', 'leo'))).toEqual(['ana', 'leo', 'maya']);
  expect((await f.asGuest(f.read('leo', splitId), 'closed')).seat).toBeNull();
  expect((await f.asHost(remove('ana', 'leo'))).seats).toHaveLength(2);
  await f.asGuest(remove('maya', 'maya'), 'closed');
  await f.asGuest(remove('maya', 'maya'), 'closed');
  expect((await f.asHost(f.read('ana', splitId))).seats).toHaveLength(1);

  // Being shown the door also spends the number Leo knew.
  await f.asGuest(f.split('leo', { op: 'join', beacon: table!.beacon }), 'matching');
  const back = await f.asGuest(
    f.split('leo', { op: 'confirm', splitId, number: table!.number }),
    'matching'
  );
  expect(back.choices).not.toContain(table!.number);
  await f.sit('leo', splitId);
  await f.asHost(f.split('ana', await f.ask(splitId, 'equal')));
  for (const who of ['ana', 'leo'] as const)
    expect(await refused(remove(who, 'leo'), 409)).toMatchObject({ code: 'SPLIT_CHANGED' });
  expect(
    await refused(f.split('ana', { op: 'add', splitId, name: 'Zoe', phone: '+' + phones.zoe }), 409)
  ).toMatchObject({ code: 'SPLIT_CHANGED' });
});

test('the beacon stops when the table expires, when people are asked and when it closes', async () => {
  using f = await setup();
  const { splitId, table } = await f.open();
  const join = (who: Name) => f.split(who, { op: 'join', beacon: table!.beacon });
  await refused(join('ana'));
  await f.sit('leo', splitId);
  await f.asGuest(join('maya'), 'matching');
  f.advance(29 * 60_000);
  for (const who of ['ana', 'leo', 'maya', 'zoe'] as const) await f.login(who);
  await f.asGuest(join('maya'), 'matching');
  f.advance(60_000);
  await refused(join('zoe'));
  await f.asGuest(f.read('maya', splitId), 'closed');
  await f.asGuest(f.split('maya', { op: 'confirm', splitId, number: table!.number }), 'closed');
  await f.asGuest(join('leo'), 'seated');
  expect((await f.asHost(f.read('ana', splitId))).table).toBeNull();
  // The host can still name someone and ask, because that needs nobody to be close by.
  await f.add(splitId, 'maya', 'Maya');
  const asked = await f.asHost(f.split('ana', await f.ask(splitId, 'equal')));
  expect(asked.seats.map(({ shareCents }) => shareCents)).toEqual([2_340, 2_340, 2_340]);

  const next = await f.open('ana', { ...dinner, title: 'Coffee' });
  await f.asHost(f.split('ana', { op: 'close', splitId: next.splitId }));
  await refused(f.split('leo', { op: 'join', beacon: next.table!.beacon }));
});

test('a table holds twenty people, whatever happens at other tables', async () => {
  using f = await setup();
  const busy = await f.open('ana', { ...dinner, title: 'Other table' });
  const fill = async (splitId: string, count: number) => {
    let seen: HostView | undefined;
    for (let i = 0; i < count; i += 1)
      seen = await f.asHost(
        f.split('ana', { op: 'add', splitId, name: 'Guest ' + i, phone: '+1555020' + (1000 + i) })
      );
    return seen!;
  };
  await fill(busy.splitId, 15);
  const { splitId, table } = await f.open();
  await f.asGuest(f.split('leo', { op: 'join', beacon: table!.beacon }), 'matching');
  const full = await fill(splitId, MAX_SEATS - 1);
  expect(full.seats).toHaveLength(MAX_SEATS);
  expect(full.table).toBeNull();
  const extra = { op: 'add', splitId, name: 'Zoe', phone: '+' + phones.zoe };
  expect(await refused(f.split('ana', extra), 409)).toMatchObject({ code: 'TABLE_FULL' });
  expect(
    await refused(f.split('leo', { op: 'confirm', splitId, number: table!.number }), 409)
  ).toMatchObject({ code: 'TABLE_FULL' });
  const asked = await f.asHost(f.split('ana', await f.ask(splitId, 'equal')));
  expect(asked.seats.reduce((sum, { shareCents }) => sum + shareCents!, 0)).toBe(7_020);
  expect(f.requests('ana')).toHaveLength(MAX_SEATS - 1);
});

test('opening the same bill twice gives one table, and asking an empty table is refused', async () => {
  using f = await setup();
  const [first, second] = await Promise.all([f.open(), f.open()]);
  expect(second).toEqual(first);
  expect(((await (await f.get('ana', 'splits')).json()) as { splits: [] }).splits).toHaveLength(1);
  const { splitId } = first;
  expect(await refused(f.split('ana', await f.ask(splitId, 'equal')), 409)).toMatchObject({
    code: 'NOBODY_SEATED',
  });
  expect((await f.open('leo')).splitId).not.toBe(splitId);
  await f.asHost(f.split('ana', { op: 'close', splitId }));
  expect((await f.open()).splitId).not.toBe(splitId);
});

test('the list puts what someone can still act on first, then the newest', async () => {
  using f = await setup();
  const list = async (who: Name) => {
    const { splits } = (await (await f.get(who, 'splits')).json()) as { splits: SplitView[] };
    return splits.map(({ title }) => title);
  };
  const table = async (title: string, who: Name = 'ana') => {
    f.advance(1_000);
    return (await f.open(who, { ...dinner, title })).splitId;
  };
  const paid = await table('Paid');
  await f.sit('leo', paid);
  await f.asHost(f.split('ana', await f.ask(paid, 'equal')));
  const waiting = await table('Waiting');
  await f.sit('leo', waiting);
  await f.asHost(f.split('ana', await f.ask(waiting, 'equal')));
  const closed = await table('Closed');
  await f.asHost(f.split('ana', { op: 'close', splitId: closed }));
  await table('Leo hosts', 'leo');
  await f.pay('leo', paid);
  expect(await list('ana')).toEqual(['Waiting', 'Closed', 'Paid']);
  expect(await list('leo')).toEqual(['Leo hosts', 'Waiting', 'Paid']);

  const { seats } = await f.asHost(f.read('ana', waiting));
  await f.asHost(f.split('ana', { op: 'cash', splitId: waiting, seatId: seats[1]!.seatId }));
  expect(await list('ana')).toEqual(['Closed', 'Waiting', 'Paid']);
  for (let i = 0; i < 22; i += 1) await table('Bill ' + i);
  expect(await list('ana')).toEqual(Array.from({ length: 20 }, (_, i) => 'Bill ' + (21 - i)));
});

test('a bill nobody was asked to pay is forgotten after a week, and one that was asked stays', async () => {
  using f = await setup();
  const { splitId } = await f.asked();
  const idle = await f.open('ana', { ...dinner, title: 'Never asked' });
  await f.sit('leo', idle.splitId);
  f.advance(7 * 24 * 60 * 60_000 + 1);
  for (const who of ['ana', 'leo'] as const) await f.login(who);
  await f.open('leo');
  await refused(f.read('ana', idle.splitId));
  await refused(f.read('leo', idle.splitId));
  await f.asHost(f.read('ana', splitId));
  const kept = 'SELECT (SELECT COUNT(*) FROM splits) AS splits, COUNT(*) AS seats FROM split_seats';
  expect(f.sqlite.query(kept).get()).toEqual({ splits: 2, seats: 4 });
});

test('a request cancelled from the wallet shows as stopped, and everyone at the table hears', async () => {
  using f = await setup();
  const { splitId } = await f.asked();
  const id = requestOf(f, 'Leo');
  const cancel = () => f.act('ana', { kind: 'cancel_request', id });
  expect(await f.wakes(cancel)).toEqual(['ana', 'leo', 'maya']);
  expect(byName(await f.asHost(f.read('ana', splitId)))['Leo']!.state).toBe('stopped');
});

test('a bill in euros is asked for in euros', async () => {
  using f = await setup();
  const { splitId } = await f.open('ana', { ...dinner, currency: 'EUR' });
  await f.sit('leo', splitId);
  await f.asHost(f.split('ana', await f.ask(splitId, 'equal')));
  expect(f.requests('ana')).toMatchObject([
    { currency: 'EUR', asset_code: 'EURC', amount_cents: 3_510 },
  ]);
});
