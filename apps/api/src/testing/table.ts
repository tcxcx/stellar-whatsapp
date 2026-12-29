import { StrKey } from '@stellar/stellar-sdk';
import { createD1HarnessStore, ensureD1Schema, hashSecretToken } from '@stellar-whatsapp/db';
import {
  sharesOf,
  type GuestView,
  type HostView,
  type Picks,
  type SplitView,
} from '@stellar-whatsapp/nearby';
import { bytesToBase64Url } from '@stellar-whatsapp/wallet-core';
import { ALLOWED_SAC_ASSETS, createStellarWalletAdapter } from '@stellar-whatsapp/wallet-stellar';
import { signWhatsAppPayload } from '@stellar-whatsapp/whatsapp';
import { expect } from 'bun:test';
import { createSqliteBackedD1Shim } from '../../../../packages/db/src/d1-test-shim';
import {
  generatePasskeyFixture,
  signWebAuthnChallenge,
} from '../../../../packages/wallet-stellar/src/testing/passkeys';
import { createApiApp, type ApiWorkerEnv } from '../app';
import { enrollmentBody } from '../approval/registration-fixture';
import { signServiceRequest } from '../service-auth';
import { connectWalletOwner, walletIdentity } from '../wallet/identity';

export const origin = 'https://wallet.example';
const rpId = 'wallet.example';
const pasillo = '15550100599';
export const phones = {
  ana: '15550100001',
  leo: '15550100042',
  maya: '15550100077',
  sam: '15550100088',
  zoe: '5215550100099',
};
export type Name = keyof typeof phones;
export const names = Object.keys(phones) as Name[];
const called = (name: Name) => name[0]!.toUpperCase() + name.slice(1);
const credential = (name: Name) => bytesToBase64Url(new TextEncoder().encode('cred_' + name));
const line = (id: string, name: string, cents: number, quantity = 1) => ({
  id,
  name,
  quantity,
  cents,
});
export const dinner = {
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

/** Five people with phones, and the real API on a real database. Sam has no wallet yet. */
export async function tableFixture(deps: Partial<Parameters<typeof createApiApp>[0]> = {}) {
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
        const { all, raw, bind } = statement;
        return Object.assign(statement, {
          query,
          bind: (...values: unknown[]) => watch(bind(...values) as typeof statement),
          all: async () => (await slipIn(query), all()),
          raw: async () => (await slipIn(query), raw()),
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
  let whatsAppTakes = (_message: string) => true;
  function arrives(text: string) {
    if (!whatsAppTakes(text)) return false;
    messages.push({ to: JSON.parse(text).to, text });
    return true;
  }
  const woken: string[] = [];
  /** Answers for every service outside, by address. The network answers by itself. */
  let outside: ((url: URL, init?: RequestInit) => unknown) | undefined;
  const rpc = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      if (url.host === 'graph.facebook.com' && init?.method === 'POST') {
        return arrives(String(init.body))
          ? Response.json({ messages: [{ id: crypto.randomUUID() }] })
          : Response.json({}, { status: 503 });
      }
      const answer = await outside?.(url, init);
      if (answer instanceof Response) return answer;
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
      if (!arrives(JSON.stringify(payload))) throw new Error('WhatsApp is not answering');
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
      async deployAccount() {
        return { deployed: true };
      },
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
    ...deps,
  });
  const receiptSecret = crypto.randomUUID();
  const eventSecret = crypto.randomUUID();
  const env: { -readonly [K in keyof ApiWorkerEnv]: ApiWorkerEnv[K] } = {
    DB: d1,
    PASILLO_WALLET_ORIGIN: origin,
    PASILLO_WHATSAPP_NUMBER: '+' + pasillo,
    AUTH_SESSION_SECRET: crypto.randomUUID(),
    STELLAR_NETWORK: 'stellar-testnet',
    TRANSACTION_RECEIPT_SECRET: receiptSecret,
    STELLAR_WEBHOOK_SECRET: eventSecret,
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
  const owners = {} as Record<Name, Awaited<ReturnType<typeof walletIdentity>>>;
  for (const name of names) {
    owners[name] = await walletIdentity(phones[name]);
    passkeys[name] = await generatePasskeyFixture();
    addresses[name] = StrKey.encodeContract(
      Buffer.from(crypto.getRandomValues(new Uint8Array(32)))
    );
  }
  async function addWallet(name: Name, over: Record<string, unknown> = {}) {
    const wallet = await store.upsertCustomerWallet({
      ...owners[name],
      displayName: called(name),
      whatsappUserId: phones[name],
      stellarNetwork: 'stellar-testnet',
      stellarAddress: addresses[name],
      stellarDeployed: true,
      arcNetwork: 'arc-testnet',
      arcAddress: '',
      arcDeployed: false,
      passkeyCredentialId: credential(name),
      passkeyPublicKeySpki: passkeys[name].spkiBase64Url,
      passkeyRpId: rpId,
      passkeyCounter: 0,
      holdings: [],
      createdAt: '2026-11-01T00:00:00.000Z',
      ...over,
    });
    await connectWalletOwner(store, wallet, wallet.createdAt);
  }
  async function say(who: Name, message: object) {
    const raw = JSON.stringify({
      entry: [
        {
          changes: [
            {
              value: {
                contacts: [{ wa_id: phones[who], profile: { name: called(who) } }],
                messages: [
                  {
                    ...message,
                    id: crypto.randomUUID(),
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
  const text = (who: Name, body: string) => say(who, { type: 'text', text: { body } });
  const photo = (who: Name, caption: string) =>
    say(who, { type: 'image', image: { id: 'photo', mime_type: 'image/jpeg', caption } });
  /** Opens a chat with Pasillo from a link and sends the text it filled in. */
  function tap(who: Name, link: string) {
    const url = new URL(link);
    expect(url.origin + url.pathname).toBe('https://wa.me/' + pasillo);
    return text(who, url.searchParams.get('text')!);
  }
  /** What someone without a wallet does with the card Pasillo sends them. */
  async function openWallet(who: Name, card: string) {
    const link = new URL(card.match(/https:[^"]+\/onboard\/[^"]+/)![0]);
    const sessionId = link.pathname.split('/').at(-1)!;
    const body = await enrollmentBody(
      { request: (path) => app.request(path, {}, env) },
      sessionId,
      {
        token: link.searchParams.get('token')!,
        passkey: {
          credentialId: credential(who),
          publicKeySpkiBase64Url: passkeys[who].spkiBase64Url,
          rpId,
        },
      }
    );
    const res = await app.request(
      '/v1/onboarding/' + sessionId + '/complete',
      { method: 'POST', headers: { 'content-type': 'application/json' }, body },
      env
    );
    expect(res.status).toBe(200);
  }
  async function speaks(languages: Partial<Record<Name, string>>) {
    for (const [who, language] of Object.entries(languages))
      await store.updateCustomerWalletLocale(owners[who as Name].customerId, language);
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

  const cookie = (who: Name | null): Record<string, string> =>
    who ? { cookie: cookies[who]! } : {};
  const post = (who: Name | null, route: string, body: unknown, headers: object = {}) =>
    app.request(
      origin + '/v1/wallet/' + route,
      {
        method: 'POST',
        headers: {
          origin,
          'content-type': 'application/json',
          ...cookie(who),
          ...headers,
        },
        body: JSON.stringify(body),
      },
      env
    );
  const get = (who: Name | null, route: string) =>
    app.request(origin + '/v1/wallet/' + route, { headers: cookie(who) }, env);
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
          customerId: owners[who].customerId,
          decision: 'approved',
          passkeyProof: {
            credentialId: credential(who),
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
  const lastTx = () => String(broadcasts).padStart(64, 'a');
  /** Money reaching a wallet, as the network's event feed reports it. */
  function moneyLands(to: Name, cents: number, { from = addresses.zoe, txHash = lastTx() } = {}) {
    const { contractId, issuer } = ALLOWED_SAC_ASSETS['stellar-testnet'].USDC;
    return app.request(
      '/v1/webhooks/stellar-events',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-webhook-secret': eventSecret },
        body: JSON.stringify([
          {
            network: 'stellar-testnet',
            contract_id: contractId,
            topics: JSON.stringify([
              { symbol: 'transfer' },
              { address: from },
              { address: addresses[to] },
              { string: 'USDC:' + issuer },
            ]),
            data: JSON.stringify({ i128: String(cents * 100_000) }),
            transaction_successful: true,
            in_successful_contract_call: true,
            event_id: `6401-${txHash}-op-0-event-${Object.keys(addresses).indexOf(to)}`,
            tx_hash: txHash,
            ledger_sequence: 6_401,
            ledger_hash: 'b'.repeat(64),
            ledger_closed_at: new Date(nowMs).toISOString(),
            _gs_op: 'i',
          },
        ]),
      },
      env
    );
  }
  const requests = (who: Name) =>
    sqlite
      .query(
        `SELECT id,status,amount_cents,currency,asset_code,recipient_hint,expires_at FROM claimable_payment_links
         WHERE sender_customer_id=? ORDER BY amount_cents`
      )
      .all(owners[who].customerId) as Record<string, string | number>[];
  const topic = (who: Name) =>
    hashSecretToken('customer:' + owners[who].customerId, 'pasillo:wallet-events:v1');
  return {
    app,
    env,
    d1,
    store,
    sqlite,
    addresses,
    owners,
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
    moneyLands,
    requests,
    text,
    photo,
    tap,
    openWallet,
    speaks,
    before(sql: string, act: () => unknown) {
      ahead = { sql, act };
    },
    cookie,
    now: () => new Date(nowMs),
    outside(answer: typeof outside) {
      outside = answer;
    },
    broadcasts: () => broadcasts,
    lastTx,
    ledgerIs: (next: typeof outcome) => {
      outcome = next;
    },
    whatsAppTakes: (next: boolean | typeof whatsAppTakes) => {
      whatsAppTakes = typeof next === 'boolean' ? () => next : next;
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

export async function refused(res: Response | Promise<Response>, status = 404) {
  const response = await res;
  expect(response.status).toBe(status);
  return (await response.json()) as { ok: false; code: string };
}
/** What a message says, without how WhatsApp wraps it. */
export function said(message: string) {
  const { text, interactive } = JSON.parse(message) as {
    text?: { body: string };
    interactive?: {
      header: { text: string };
      body: { text: string };
      action: { parameters: { url: string } };
    };
  };
  return {
    title: interactive?.header.text ?? null,
    words: text?.body ?? interactive!.body.text,
    url: interactive?.action.parameters.url ?? null,
  };
}
export const byName = (seen: HostView) =>
  Object.fromEntries(seen.seats.map((seat) => [seat.name, seat]));
