import type { ActivityPage, ActivityQuery } from '@stellar-whatsapp/activity';
import { hashSecretToken } from '@stellar-whatsapp/db';
import { walletActivity, walletRecords } from '@stellar-whatsapp/intelligence';
import { expect, test } from 'bun:test';
import { origin, walletPeople } from '../testing/wallet-people';
import type { WalletView } from './contract';

type People = Awaited<ReturnType<typeof walletPeople>>;
type Person = People['ana'];

async function page(person: Person, query = '') {
  const response = await person.get('activity?' + query);
  expect(response.status).toBe(200);
  return (await response.json()) as ActivityPage;
}
const history = async (person: Person, query?: string) => (await page(person, query)).activity;
const requests = async (person: Person) =>
  ((await (await person.get('overview')).json()) as WalletView).requests;

test('the person asked for money reads the note before paying, on every page that asks them', async () => {
  using f = await walletPeople();
  const { ana, diego } = f;
  const request = await ana.stage({
    action: 'request',
    recipientWaId: diego.wallet.whatsappUserId,
    currency: 'USD',
    amountCents: 1500,
    memo: 'Dinner <b>& wine</b> 0XABCDEF0123456789',
  });
  expect((await ana.approve(request)).status).toBe(200);
  const [link] = await f.store.listClaimablePaymentLinks(ana.wallet.customerId);

  const preview = await diego.get('preview?kind=payment_request&id=' + link!.id);
  expect(await preview.json()).toMatchObject({
    label: 'Ana',
    amountCents: 1500,
    note: 'Dinner <b>& wine</b> 0XABCDEF0123456789',
  });
  const shared = await (await f.app.request(origin + '/pay/' + link!.id, {}, f.env)).text();
  const payment = await diego.stage({ action: 'pay_request', requestId: link!.id });
  const review = await (await f.app.request(payment.url, {}, f.env)).text();
  for (const page of [shared, review]) {
    expect(page).toContain('Dinner &lt;b&gt;&amp; wine&lt;/b&gt; 0XABCD…6789');
    expect(page).not.toContain('<b>& wine');
  }
});

test('a request made without naming anyone can be paid by whoever opens it', async () => {
  using f = await walletPeople();
  const { ana, diego } = f;
  await ana.approve(await ana.stage({ action: 'request', currency: 'USD', amountCents: 900 }));
  const [link] = await f.store.listClaimablePaymentLinks(ana.wallet.customerId);

  const paid = await diego.approve(
    await diego.stage({ action: 'pay_request', requestId: link!.id })
  );
  expect(paid.status).toBe(200);
  expect((await f.store.getClaimablePaymentLink(link!.id))?.status).toBe('claimed');
});

test('a payment is one line for each person, with the same note and reference', async () => {
  using f = await walletPeople();
  const { ana, diego } = f;
  const sending = await ana.stage({
    recipientWaId: diego.wallet.whatsappUserId,
    currency: 'USD',
    amountCents: 1250,
    memo: 'Taxi',
  });
  const sent = { kind: 'sent', flow: 'out', amountCents: -1250, currency: 'USD', note: 'Taxi' };
  expect(await history(ana)).toMatchObject([
    {
      ...sent,
      status: 'waiting',
      party: 'Diego',
      next: { kind: 'approval', id: sending.intentId },
    },
  ]);
  expect(await history(diego)).toEqual([]);

  f.advance(60_000);
  await ana.approve(sending);
  const [mine, ...rest] = await history(ana);
  expect(mine).toMatchObject({ ...sent, status: 'completed', at: '2026-12-20T21:42:00.000Z' });
  expect(mine!.receiptUrl).toBe('/v1/wallet/receipts/' + mine!.reference + '.png');
  expect(rest).toEqual([]);
  const [theirs, ...others] = await history(diego);
  expect(theirs).toMatchObject({
    kind: 'received',
    status: 'completed',
    flow: 'in',
    amountCents: 1250,
    party: 'Ana',
    note: 'Taxi',
    reference: mine!.reference,
  });
  expect(theirs!.receiptUrl).toBeUndefined();
  expect(others).toEqual([]);
});

test('money sent between two phones says nearby to both people', async () => {
  using f = await walletPeople();
  const { ana, diego } = f;
  const meet = async (response: Response) => {
    expect(response.status).toBe(200);
    return ((await response.json()) as { meeting: Record<string, string> }).meeting;
  };
  const { meetingId, beacon } = await meet(await diego.post('nearby', { op: 'open' }));
  await meet(await ana.post('nearby', { op: 'join', beacon }));
  const { number } = await meet(await diego.get('nearby/' + meetingId));
  await meet(await ana.post('nearby', { op: 'confirm', meetingId, number }));
  const sending = await ana.post('actions', {
    kind: 'send',
    currency: 'USD',
    amountCents: 500,
    recipient: { kind: 'nearby', meetingId },
  });
  const { approvalUrl, intentId } = (await sending.json()) as Record<string, string>;
  await ana.approve({ url: approvalUrl!, intentId: intentId! });

  const line = { nearby: true, status: 'completed' };
  expect(await history(ana, 'kind=nearby')).toMatchObject([
    { ...line, kind: 'sent', party: 'Diego', amountCents: -500 },
  ]);
  expect(await history(diego, 'kind=nearby')).toMatchObject([
    { ...line, kind: 'received', party: 'Ana', amountCents: 500 },
  ]);
});

test('a request stays one line for both people, and reaches the person asked without a link', async () => {
  using f = await walletPeople();
  const { ana, diego } = f;
  const asking = await ana.stage({
    action: 'request',
    recipientWaId: diego.wallet.whatsappUserId,
    currency: 'USD',
    amountCents: 4200,
    memo: 'Dinner',
  });
  const asked = { kind: 'request', currency: 'USD', note: 'Dinner' };
  const incoming = { ...asked, flow: 'in', amountCents: 4200 };
  const outgoing = { ...asked, flow: 'out', amountCents: -4200, party: 'Ana' };
  expect(await history(ana)).toMatchObject([
    { ...incoming, status: 'waiting', next: { kind: 'approval' } },
  ]);
  expect(await requests(diego)).toEqual([]);

  await ana.approve(asking);
  const [open] = await requests(diego);
  const { id } = open!.next!;
  const pay = { next: { kind: 'pay', id }, payUrl: origin + '/pay/' + id };
  expect(open).toMatchObject({ ...outgoing, status: 'waiting', ...pay });
  expect(await history(diego)).toEqual([open!]);
  expect(await requests(ana)).toEqual([]);
  expect(await history(ana)).toMatchObject([
    { ...incoming, status: 'waiting', party: '+15550100002', next: { kind: 'link', id } },
  ]);

  // While it waits for the passkey, the payment is listed once, with the approvals.
  const paying = await diego.stage({ action: 'pay_request', requestId: id });
  expect(await requests(diego)).toEqual([]);
  await diego.reject(paying);
  expect(await requests(diego)).toEqual([open!]);

  f.advance(60_000);
  await diego.approve(await diego.stage({ action: 'pay_request', requestId: id }));
  const [paid] = await history(ana, 'status=completed');
  expect(paid).toMatchObject({ ...incoming, party: 'Diego', at: '2026-12-20T21:42:00.000Z' });
  expect(await history(diego)).toMatchObject([
    { ...outgoing, status: 'completed', reference: paid!.reference },
  ]);
  expect(await history(ana)).toHaveLength(1);
  expect(await requests(diego)).toEqual([]);
});

test('a request appears in, and leaves, the open wallet of the person it names', async () => {
  using f = await walletPeople();
  const { ana, diego } = f;
  const woken: string[] = [];
  Object.assign(f.env, {
    WALLET_EVENTS: {
      idFromName: (name: string) => name,
      get: (id: string) => ({
        fetch: async () => {
          woken.push(id);
          return new Response(null, { status: 204 });
        },
      }),
    },
  });
  const room = await hashSecretToken(
    'customer:' + diego.wallet.customerId,
    'pasillo:wallet-events:v1'
  );
  const request = { action: 'request', currency: 'USD', amountCents: 800 };
  await ana.approve(await ana.stage(request));
  expect(woken).not.toContain(room);

  await ana.approve(await ana.stage({ ...request, recipientWaId: diego.wallet.whatsappUserId }));
  expect(woken).toContain(room);
  const [open] = await requests(diego);
  woken.length = 0;
  await ana.post('actions', { kind: 'cancel_request', id: open!.id.replace('link:', '') });
  expect(woken).toContain(room);
  expect(await requests(diego)).toEqual([]);
});

test('a request to a saved contact carries the name the customer gave them', async () => {
  using f = await walletPeople();
  const { ana } = f;
  const phone = '15550100003';
  expect((await ana.post('actions', { kind: 'save_contact', name: 'Sofi', phone })).status).toBe(
    200
  );
  await ana.approve(
    await ana.stage({ action: 'request', recipientWaId: phone, currency: 'USD', amountCents: 800 })
  );
  expect(await history(ana, 'search=sofi')).toMatchObject([{ kind: 'request', party: 'Sofi' }]);
  expect(await (await ana.get('activity.csv?locale=en')).text()).toContain('"Request","Sofi"');
});

test('a request that nobody paid in time leaves the list to pay and stays in the history', async () => {
  using f = await walletPeople();
  const { ana, diego } = f;
  await ana.approve(
    await ana.stage({
      action: 'request',
      recipientWaId: diego.wallet.whatsappUserId,
      currency: 'USD',
      amountCents: 700,
    })
  );
  f.advance(73 * 3_600_000);
  expect(await requests(diego)).toEqual([]);
  for (const person of [ana, diego]) {
    const [line] = await history(person);
    expect(line).toMatchObject({ kind: 'request', status: 'cancelled', state: 'expired' });
    expect(line!.next ?? line!.payUrl).toBeUndefined();
  }
});

test('money in a link that nobody took in time still waits, and its sender can take it back', async () => {
  using f = await walletPeople();
  const { ana } = f;
  const { workspaceId, customerId } = ana.wallet;
  const now = f.now().toISOString();
  await f.store.saveClaimablePaymentLink({
    id: 'cpl_late',
    workspaceId,
    senderCustomerId: customerId,
    kind: 'claimable_link',
    claimCodeHash: 'code',
    amountCents: 1200,
    currency: 'USD',
    assetCode: 'USDC',
    status: 'funded',
    txHash: 'a'.repeat(64),
    expiresAt: now,
    createdAt: now,
    updatedAt: now,
  });
  expect(await history(ana)).toMatchObject([
    { kind: 'link', status: 'waiting', state: 'expired', next: { kind: 'link', id: 'cpl_late' } },
  ]);
});

test('an exchange whose money came back offers no receipt for it', async () => {
  using f = await walletPeople();
  const { workspaceId, customerId, stellarAddress } = f.ana.wallet;
  const now = f.now().toISOString();
  await f.store.saveWalletApprovalSession({
    intentId: 'wint_exchange',
    approvalId: null,
    workspaceId,
    customerId,
    sessionKind: 'cctp_convert',
    tokenHash: 'token',
    channelThreadId: null,
    recipientDisplayName: 'Exchange',
    bankDisplayName: '',
    destinationCity: '',
    prepared: {
      intent: {
        walletAddress: stellarAddress,
        recipientAddress: stellarAddress,
        displayCurrency: 'USD',
        displayAmountCents: 5000,
        displayFeeCents: 0,
      },
      conversionMetadata: {
        fromAmount: '50.00',
        toAmount: '42.60',
        toCurrency: 'EUR',
        rate: '0.852',
        feeAmount: '0.05',
      },
    },
    simulation: {},
    steps: [],
    executionResult: { status: 'approved', referenceCode: 'PAS-0000AAAA' },
    expiresAt: now,
    consumedAt: now,
    createdAt: now,
  });
  const conversion = { conversionId: 'conv', idempotencyKey: 'conv_wint_exchange' };
  const exchange = { kind: 'exchange', flow: 'self', reference: 'PAS-0000AAAA' };
  await f.store.saveFxConversion({ ...conversion, payload: { status: 'completed' } });
  const [done] = await history(f.ana);
  expect(done).toMatchObject({ ...exchange, status: 'completed' });
  expect(done!.receiptUrl).toBeDefined();

  await f.store.saveFxConversion({ ...conversion, payload: { status: 'unwound_to_source' } });
  const [back] = await history(f.ana);
  expect(back).toMatchObject({ ...exchange, status: 'returned' });
  expect(back!.receiptUrl).toBeUndefined();
});

test('every way a payment can end stays in the same list', async () => {
  using f = await walletPeople();
  const { ana, diego } = f;
  const send = (amountCents: number) =>
    ana.stage({ recipientWaId: diego.wallet.whatsappUserId, currency: 'USD', amountCents });
  await send(100);
  f.advance(3_600_000);
  await ana.reject(await send(200));
  f.advance(1000);
  f.chain.answers = 'failed';
  await ana.approve(await send(300));
  f.chain.answers = 'confirmed';
  f.advance(1000);
  await ana.approve(await send(400));
  f.advance(1000);
  await send(500);

  const all = await history(ana);
  expect(all.map((line) => [line.amountCents, line.status, line.state])).toEqual([
    [-500, 'waiting', 'pending'],
    [-400, 'completed', 'confirmed'],
    [-300, 'failed', 'failed'],
    [-200, 'cancelled', 'rejected'],
    [-100, 'cancelled', 'expired'],
  ]);
  expect(all.every((line) => /^PAS-[0-9A-F]{8}$/.test(line.reference))).toBe(true);
  expect(all.filter((line) => line.receiptUrl)).toHaveLength(1);
  expect(await history(diego)).toHaveLength(1);
});

test('a shop sale, its payment and its refund share one reference for both people', async () => {
  using f = await walletPeople();
  const { ana, diego } = f;
  const charge = await f.store.createMerchantCharge({
    id: 'mchg_aB_-cD3fG_hJkLm_',
    workspaceId: ana.wallet.workspaceId,
    merchantCustomerId: ana.wallet.customerId,
    concept: 'Flowers',
    detail: 'Two bunches',
    mode: 'payment_code',
    amountCents: 1800,
    currency: 'USD',
    stellarUri: '',
    payUrl: origin + '/pay/m/flowers',
    createdAt: f.now().toISOString(),
    metadata: { destination: ana.wallet.stellarAddress, network: 'stellar-testnet' },
  });
  await diego.approve(await diego.stage({ action: 'pay_charge', chargeId: charge.id }));
  f.advance(60_000);
  await ana.approve(
    await ana.stage({ action: 'refund', chargeId: charge.id }, 'wallet.cancel_or_refund_charge')
  );

  const shared = { status: 'completed', currency: 'USD', reference: 'PAS-ABCD3FGH' };
  expect(await history(ana)).toMatchObject([
    { ...shared, kind: 'refund', amountCents: -1800, title: 'Flowers', party: 'Diego' },
    { ...shared, kind: 'sale', amountCents: 1800, title: 'Flowers', party: 'Diego' },
  ]);
  expect(await history(diego)).toMatchObject([
    { ...shared, kind: 'refund', amountCents: 1800, title: 'Flowers', party: 'Ana' },
    { ...shared, kind: 'payment', amountCents: -1800, note: 'Flowers', party: 'Ana' },
  ]);
});

/** Deposits a minute apart, on top of a cancelled payment and an open request that are older. */
async function longHistory(f: People, deposits: number) {
  const { ana, diego } = f;
  await ana.reject(
    await ana.stage({
      recipientWaId: diego.wallet.whatsappUserId,
      currency: 'USD',
      amountCents: 2300,
      memo: 'Cena en el Café Luna',
    })
  );
  f.advance(60_000);
  await ana.approve(
    await ana.stage({
      action: 'request',
      recipientWaId: diego.wallet.whatsappUserId,
      currency: 'EUR',
      amountCents: 4200,
    })
  );
  const start = f.now().getTime() + 60_000;
  for (let i = 0; i < deposits; i++)
    await f.store.upsertWalletCashflowEvent({
      customerId: ana.wallet.customerId,
      workspaceId: ana.wallet.workspaceId,
      network: 'stellar-testnet',
      txHash: i.toString(16).padStart(64, '0'),
      logIndex: 0,
      direction: 'inflow',
      kind: 'income_inflow',
      provenance: 'stellar_webhook',
      asset: 'USDC',
      currency: 'USD',
      amountMinor: '10000000',
      amountDisplayCents: 100 + i,
      counterpartyAddress: diego.wallet.stellarAddress,
      occurredAtMs: start + i * 60_000,
    });
  f.advance((deposits + 1) * 60_000);
  return start;
}

test('paging, search and filters reach every record, however old', async () => {
  using f = await walletPeople();
  const { ana, diego } = f;
  const start = await longHistory(f, 200);

  const seen: string[] = [];
  for (let query: string | undefined = ''; query !== undefined;) {
    const { activity, nextCursor }: ActivityPage = await page(ana, query);
    expect(activity.length).toBeLessThanOrEqual(25);
    seen.push(...activity.map((line) => line.id));
    query = nextCursor === null ? undefined : 'cursor=' + nextCursor;
  }
  expect(seen).toHaveLength(202);
  expect(new Set(seen).size).toBe(202);

  const [rejected] = await history(ana, 'status=cancelled');
  expect(rejected).toMatchObject({ kind: 'sent', amountCents: -2300 });
  for (const search of ['cafe LUNA', 'diego', rejected!.reference.slice(2, 9).toLowerCase()]) {
    const found = await history(ana, 'kind=sent&search=' + encodeURIComponent(search));
    expect([search, found]).toEqual([search, [rejected!]]);
  }
  expect(await history(ana, 'currency=EUR')).toMatchObject([{ kind: 'request' }]);
  expect(await history(ana, 'flow=out')).toEqual([rejected!]);
  expect(await history(ana, 'kind=nearby')).toEqual([]);
  expect(await history(diego, 'search=luna')).toEqual([]);

  const between = (from: number, to: number) =>
    history(ana, `from=${new Date(from).toISOString()}&to=${new Date(to).toISOString()}`);
  const minutes = (count: number) => start + count * 60_000;
  expect((await between(minutes(3), minutes(6))).map((line) => line.amountCents)).toEqual([
    105, 104, 103,
  ]);
  for (const bad of [
    'status=done',
    'kind=all',
    'from=yesterday',
    'search=',
    'customerId=' + diego.wallet.customerId,
  ])
    expect((await ana.get('activity?' + bad)).status).toBe(400);
});

test('a search through a very long history stops in time and can go on from there', async () => {
  using f = await walletPeople();
  await longHistory(f, 1100);
  const first = await page(f.ana, 'search=luna');
  expect(first.activity).toEqual([]);
  const next = await page(f.ana, 'search=luna&cursor=' + first.nextCursor);
  expect(next).toMatchObject({ activity: [{ note: 'Cena en el Café Luna' }], nextCursor: null });
}, 30_000);

test('the export holds every record the filters show, and only the signed-in customer’s', async () => {
  using f = await walletPeople();
  const { ana, diego } = f;
  await longHistory(f, 1100);
  await ana.stage({
    recipientWaId: diego.wallet.whatsappUserId,
    currency: 'USD',
    amountCents: 900,
    memo: '=HYPERLINK("http://a.example")',
  });
  const rows = async (person: Person, query = '') => {
    const response = await person.get('activity.csv?locale=en&' + query);
    expect(response.status).toBe(200);
    const text = await response.text();
    expect(text.endsWith('\r\n')).toBe(true);
    return text.trimEnd().split('\r\n');
  };

  const response = await ana.get('activity.csv');
  expect(response.headers.get('content-type')).toBe('text/csv; charset=utf-8');
  expect(response.headers.get('content-disposition')).toBe(
    'attachment; filename="Pasillo-history.csv"'
  );
  expect(response.headers.get('cache-control')).toBe('private, no-store');
  expect([...new Uint8Array(await response.arrayBuffer()).slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);

  const everything = await rows(ana);
  expect(everything).toHaveLength(1 + 1103);
  expect(everything[1]).toContain(`"'=HYPERLINK(""http://a.example"")"`);
  expect(await rows(ana, 'status=cancelled&timeZone=America/Guayaquil')).toEqual([
    'Date,Type,Description,With,Direction,Amount,Settled,Currency,Status,Reference,Split,Note',
    expect.stringMatching(
      /^"2026-12-20 16:41","Sent","Diego","Diego","Out",-23\.00,0\.00,USD,"Cancelled","PAS-[0-9A-F]{8}","","Cena en el Café Luna"$/
    ),
  ]);
  const [, ...others] = await rows(diego);
  expect(others).toEqual([expect.stringContaining('"Request","Ana","Ana","Out",-42.00,0.00,EUR')]);

  for (const bad of ['customerId=' + ana.wallet.customerId, 'timeZone=Mars', 'cursor=a', 'id=a'])
    expect((await diego.get('activity.csv?' + bad)).status).toBe(400);
  expect((await f.app.request(origin + '/v1/wallet/activity.csv', {}, f.env)).status).toBe(401);
}, 30_000);

test('a bill split is one line with everyone’s share, and a guest sees only their own', async () => {
  using f = await walletPeople();
  const { ana, diego } = f;
  const ask = async (recipientWaId: string, amountCents: number) => {
    await ana.approve(
      await ana.stage({ action: 'request', recipientWaId, currency: 'USD', amountCents })
    );
    f.advance(60_000);
    return (await history(ana))[0]!.next!.id;
  };
  const requestIds = [
    await ask(diego.wallet.whatsappUserId!, 1500),
    await ask('15550100003', 2000),
  ];
  await ask(diego.wallet.whatsappUserId!, 9900);
  f.sqlite.run(
    `INSERT INTO splits (id,host_customer_id,bill_json,beacon,invite_code,number,choices_json,state,mode,table_ends_at,created_at)
     VALUES ('SPL-1',?,'{"title":"Dinner at Luna"}','beacon','code',421,'[]','requested','items',1,1)`,
    [ana.wallet.customerId]
  );
  for (const [position, id] of requestIds.entries())
    f.sqlite.run(
      `INSERT INTO split_seats (id,split_id,position,phone,name,via,state,share_cents,request_id,joined_at)
       VALUES (?,'SPL-1',?,?,'Guest','link','seated',1500,?,1)`,
      ['seat-' + position, position, 'phone-' + position, id]
    );
  const context = (person: Person) => ({ store: f.store, wallet: person.wallet, now: f.now() });
  const read = async (person: Person, query?: ActivityQuery) =>
    (await walletActivity(context(person), query))!.activity;

  const group = { kind: 'split', id: 'SPL-1', title: 'Dinner at Luna' };
  const line = { kind: 'split', title: 'Dinner at Luna', group };
  const other = { ...line, party: '+15550100003', amountCents: 2000, status: 'waiting' };
  const [alone, asked, ...rest] = await read(ana);
  expect(alone).toMatchObject({ kind: 'request', amountCents: 9900 });
  expect(asked).toMatchObject({ ...line, status: 'waiting', flow: 'in', amountCents: 3500 });
  expect(asked!.people).toMatchObject([
    other,
    { ...line, party: '+15550100002', amountCents: 1500, status: 'waiting' },
  ]);
  expect(rest).toEqual([]);

  await diego.approve(await diego.stage({ action: 'pay_request', requestId: requestIds[0] }));
  const [paid] = await read(ana);
  expect(paid).toMatchObject({ ...line, status: 'waiting', amountCents: 1500 });
  expect(paid!.people).toMatchObject([{ party: 'Diego', status: 'completed' }, other]);
  for (const query of [
    { search: 'diego' },
    { search: 'luna' },
    { status: 'completed' },
    { id: 'link:' + requestIds[1] },
  ] as const)
    expect((await read(ana, query)).filter((entry) => entry.people)).toEqual([paid!]);
  const earlier = await read(ana, { to: paid!.people![0]!.at });
  expect(earlier).toMatchObject([{ kind: 'request' }, { ...line, people: paid!.people }]);

  const own = await read(diego, { kind: 'split' });
  expect(own).toMatchObject([{ ...line, party: 'Ana', amountCents: -1500, status: 'completed' }]);
  expect(own[0]!.people).toBeUndefined();

  const records = (await Array.fromAsync(walletRecords(context(ana), { kind: 'split' }))).flat();
  expect(records.map((record) => [record.party, record.amountCents, record.group?.id])).toEqual([
    ['Diego', 1500, 'SPL-1'],
    ['+15550100003', 2000, 'SPL-1'],
  ]);
});
