import type { Bill, HostView } from '../../packages/nearby/src/split';
import { expect, test } from 'bun:test';
import {
  alertPrefill,
  cashPrefill,
  cashFocus,
  chargePrefill,
  historyFile,
  parseIncoming,
  parseMinor,
  toWalletUrl,
  walletApi,
} from './wallet/api';
import { money } from './wallet/money';
import { labels } from './wallet/i18n';

test('a link names only the payment preview until the customer submits', () => {
  expect(parseIncoming('#pay?id=pr_15')).toEqual({ kind: 'payment_request', id: 'pr_15' });
  expect(parseIncoming('#charge?id=pt_2')).toEqual({ kind: 'charge', id: 'pt_2' });
  expect(parseIncoming('#claim?id=cl_1&code=1244abcdef1244abcd')).toEqual({
    kind: 'claimable_link',
    id: 'cl_1',
    code: '1244abcdef1244abcd',
  });
  expect(parseIncoming('#claim?id=cl_1')).toBeNull();
  expect(parseIncoming('#pay?id=..%2Fprivate')).toBeNull();
  expect(toWalletUrl('javascript:alert(1)', 'https://wallet.example')).toBeNull();
  expect(toWalletUrl('//evil.example/g', 'https://wallet.example', true)).toBeNull();
  expect(toWalletUrl('https://approve.example/approve/p', 'https://wallet.example')).toBe(
    'https://approve.example/approve/p'
  );
});

test('only open charges accept an editable amount from a link', () => {
  const link = parseIncoming('#charge?id=mchg_abc&amountCents=1234')!;
  expect(link).toEqual({ kind: 'charge', id: 'mchg_abc', amountCents: 1234 });
  expect(chargePrefill(link, { id: 'mchg_abc', amountCents: null })).toBe('12.34');
  expect(chargePrefill(link, { id: 'mchg_abc', amountCents: 4321 })).toBeUndefined();
  expect(chargePrefill(link, { id: 'other', amountCents: null })).toBeUndefined();
  expect(parseIncoming('#pay?id=mchg_abc&amountCents=1234')).toEqual({
    kind: 'payment_request',
    id: 'mchg_abc',
  });
  for (const value of ['', '-20', '0', '12.34', '1e3', '9007199254740992', '12&amountCents=4']) {
    expect(parseIncoming('#charge?id=mchg_abc&amountCents=' + value)).toEqual({
      kind: 'charge',
      id: 'mchg_abc',
    });
  }
});

test('amounts accept a local decimal separator without silently rounding or parsing thousands', () => {
  expect(parseMinor('123,09')).toBe(12309);
  expect(parseMinor('٠٫٢٩')).toBe(29);
  expect(parseMinor('0.29')).toBe(29);
  expect(parseMinor('٣.٣٤٥٦٧٨', 6)).toBe(3345678);
  for (const invalid of [
    '−2',
    '',
    '1,000',
    '1.000,90',
    '1,34.33',
    '1e6',
    '0',
    '1.921',
    '99999999999999999',
  ])
    expect(parseMinor(invalid)).toBeNull();
});

test('balances use the decimals of their own currency in every language', () => {
  expect(money('en', 500_000, 'JPY')).toBe('¥5,000 JPY');
  expect(money('es', 100_000_000, 'CLP')).toBe('1.000.000 CLP');
  expect(money('pt', 500_000, 'KRW')).toBe('₩5.000 KRW');
  expect(money('en', 123_450, 'USD')).toBe('$1,234.50 USD');
  expect(money('es', 123_450, 'USD')).toBe('$1.234,50 USD');
  expect(money('ar', 123_450, 'USD')).toBe('$1,234.50 USD');
  expect(money('en', -500, 'EUR')).toBe('-€5.00 EUR');
  expect(money('en', 10_001, 'JPY')).toBe('¥100.01 JPY');
});

test('a dropped response can be explicitly retried once with the same key while a new payment gets a fresh key', async () => {
  const calls: { key: string; url: string; body: unknown }[] = [];
  const api = walletApi('es', async (url, init) => {
    const headers = new Headers(init?.headers);
    calls.push({ url, key: headers.get('idempotency-key')!, body: JSON.parse(String(init?.body)) });
    if (calls.length === 1) throw new TypeError('offline');
    return Response.json({ ok: true, approvalUrl: 'https://approve.example/r/x' });
  });
  const payment = {
    kind: 'send',
    recipient: { kind: 'phone', phone: '+15550102030' },
    amountCents: 129,
    currency: 'USD',
  } as const;
  await expect(api.submit(payment)).rejects.toThrow();
  expect(calls).toHaveLength(1);
  await api.submit(payment);
  await api.submit(payment);
  expect(calls[0]).toEqual(calls[1]);
  expect(calls[0]?.key.length).toBeGreaterThan(30);
  expect(calls[0]?.key).not.toEqual(calls[2]?.key);
  expect(calls[0]?.url).toBe('/v1/wallet/actions');
  expect(calls[0]?.body).toEqual(payment);
});

test('someone who could not be paid yet learns that the link still holds the money', () => {
  expect(labels('es').problem('PAYOUT_UNAVAILABLE', 503)).toBe(
    'El dinero todavía no salió y sigue en el enlace. Inténtalo de nuevo en un momento.'
  );
});

test('claim preview keeps the credential out of the URL and only a confirmed result can report money received', async () => {
  const link = { kind: 'claimable_link', id: 'cl_local', code: 'demo-token_3' } as const;
  const sends: RequestInit[] = [];
  const replies = [
    Response.json({ ok: true, status: 'submitted' }, { status: 202 }),
    Response.json({ ok: true }),
    Response.json({ ok: true, status: 'claimed' }),
  ];
  const api = walletApi('en', async (url, init) => {
    if (url.startsWith('/v1/wallet/preview?')) {
      expect(init.method).toBe('POST');
      expect(url).toBe('/v1/wallet/preview?kind=claimable_link&id=cl_local');
      expect(JSON.parse(String(init.body))).toEqual({ code: link.code });
      return Response.json({
        ok: true,
        id: 'cl_local',
        amountCents: 885,
        currency: 'USD',
        label: 'Lou',
        status: 'funded',
      });
    }
    sends.push(init);
    expect(url).toBe('/v1/claims/cl_local/redeem');
    expect(JSON.parse(String(init.body))).toEqual({ code: link.code });
    return replies.shift()!;
  });
  expect(await api.preview(link)).toMatchObject({ status: 'funded' });
  expect(sends).toHaveLength(0);
  expect(await api.redeem(link)).toBe('submitted');
  await expect(api.redeem(link)).rejects.toThrow('UNEXPECTED_RESPONSE');
  expect(await api.redeem(link)).toBe('confirmed');
});

test('unanswered actions survive reload without storing account data, then retire after a definitive rejection', async () => {
  const values = new Map<string, string>();
  const store = {
    getItem: (k: string) => values.get(k) ?? null,
    setItem: (k: string, v: string) => values.set(k, v),
    removeItem: (k: string) => values.delete(k),
  };
  const ids: string[] = [];
  const payment = {
    kind: 'request',
    phone: '+15550102039',
    amountCents: 1319,
    currency: 'USD',
    note: 'Café',
  } as const;
  const open = () =>
    walletApi(
      'es',
      async (_url, init) => {
        ids.push(new Headers(init.headers).get('idempotency-key')!);
        switch (ids.length) {
          case 1:
            throw new TypeError('offline');
          case 2:
            return Response.json({ ok: false, code: 'ACTION_IN_PROGRESS' }, { status: 409 });
          case 3:
            return Response.json({ ok: false, code: 'PROVIDER_UNAVAILABLE' }, { status: 503 });
          default:
            return Response.json({ ok: true, intentId: 'wint_done' });
        }
      },
      { store }
    );
  const first = open();
  const results = await Promise.allSettled([first.submit(payment), first.submit(payment)]);
  expect(results.every((r) => r.status === 'rejected')).toBeTrue();
  expect(ids).toHaveLength(1);
  expect(values.size).toBe(1);
  for (const data of [payment.phone, payment.note, String(payment.amountCents)]) {
    expect(JSON.stringify([...values])).not.toContain('"' + data + '"');
  }
  first.close();
  const second = open();
  await expect(second.submit(payment)).rejects.toThrow('ACTION_IN_PROGRESS');
  await expect(second.submit(payment)).rejects.toThrow('PROVIDER_UNAVAILABLE');
  expect(new Set(ids).size).toBe(1);
  const fresh = await second.submit(payment);
  expect(fresh.intentId).toBe('wint_done');
  expect(new Set(ids).size).toBe(2);
  expect(values.size).toBe(0);
});

test('a second command cannot erase the retry key of a transfer with no response', async () => {
  const records = new Map<string, string>();
  const store = {
    getItem: (key: string) => records.get(key) ?? null,
    setItem: (key: string, value: string) => records.set(key, value),
    removeItem: (key: string) => records.delete(key),
  };
  const attempts: string[] = [];
  const open = () =>
    walletApi(
      'en',
      async (_url, init) => {
        attempts.push(new Headers(init.headers).get('idempotency-key')!);
        if (attempts.length === 1) throw new TypeError('connection dropped');
        return Response.json({ ok: true });
      },
      { store }
    );
  const transfer = {
    kind: 'send',
    recipient: { kind: 'link' },
    currency: 'USD',
    amountCents: 500,
  } as const;
  const tab = open();
  await expect(tab.submit(transfer)).rejects.toThrow();
  await tab.submit({ ...transfer, amountCents: 123 });
  tab.close();
  await open().submit(transfer);
  expect(attempts[0]).not.toBe(attempts[1]);
  expect(attempts[2]).toBe(attempts[0]);
  expect(records.size).toBe(0);
});

test('an expired login while reading a payment closes the private view', async () => {
  let expired = false;
  const api = walletApi(
    'ar',
    async () => Response.json({ ok: false, code: 'NOT_CONNECTED' }, { status: 401 }),
    {
      expire: () => {
        expired = true;
      },
    }
  );
  await expect(api.preview({ kind: 'payment_request', id: 'request_1' })).rejects.toThrow(
    'NOT_CONNECTED'
  );
  expect(expired).toBeTrue();
});

test('only a complete list of bills reaches the wallet dashboard', async () => {
  const now = '2026-12-29T20:00:00.000Z';
  const list = (reply: object) => walletApi('en', async () => Response.json(reply)).splits();
  expect(await list({ ok: true, now, splits: [] })).toEqual([]);
  await expect(list({ ok: true, now })).rejects.toThrow('UNEXPECTED_RESPONSE');
  const incomplete = { role: 'host', state: 'requested' };
  await expect(list({ ok: true, now, splits: [incomplete] })).rejects.toThrow(
    'UNEXPECTED_RESPONSE'
  );
});

test('photo review is separate from opening a bill, and split reads stay on the requested table', async () => {
  const now = '2026-12-29T20:00:00.000Z';
  const splitId = 'sp_00000000-0000-0000-0000-000000000001';
  const bill = {
    title: 'Lunch',
    currency: 'USD',
    items: [{ id: 'a', name: 'Soup', quantity: 1, cents: 625 }],
    totalCents: 625,
    taxCents: 0,
    feesCents: 0,
    tipCents: 0,
    discountCents: 0,
  } satisfies Bill;
  const receipt = { ...bill, balanced: true };
  const split: HostView = {
    splitId,
    title: 'Lunch',
    totalCents: 625,
    currency: 'USD',
    createdAt: now,
    role: 'host',
    state: 'gathering',
    bill,
    table: null,
    mode: null,
    picks: {},
    seats: [
      {
        seatId: 'st_00000000-0000-0000-0000-000000000001',
        name: 'Sam',
        phoneEnding: null,
        via: 'host',
        isYou: true,
        isNew: false,
        state: 'seated',
        shareCents: null,
        letGoAt: null,
        messageUrl: null,
      },
    ],
  };
  const photo = new Blob(['photo'], { type: 'image/jpeg' });
  const calls: string[] = [];
  const api = walletApi('en', async (path, init) => {
    calls.push(init.method + ' ' + path);
    expect(init.credentials).toBe('same-origin');
    expect(init.redirect).toBe('error');
    if (path.endsWith('/receipts')) {
      expect(init.body).toBe(photo);
      expect(new Headers(init.headers).get('content-type')).toBe('image/jpeg');
      return Response.json({ ok: true, receipt });
    }
    if (init.method === 'POST') expect(JSON.parse(String(init.body))).toEqual({ op: 'open', bill });
    return Response.json({ ok: true, now, split });
  });
  expect(await api.readReceipt(photo)).toEqual(receipt);
  expect(calls).toEqual(['POST /v1/wallet/receipts']);
  expect(await api.split({ op: 'open', bill })).toEqual(split);
  expect(await api.readSplit(splitId)).toEqual(split);
  expect(calls.slice(1)).toEqual(['POST /v1/wallet/splits', 'GET /v1/wallet/splits/' + splitId]);
  await expect(api.readSplit('../actions')).rejects.toThrow('INVALID_REQUEST');
  expect(calls).toHaveLength(3);
  await expect(api.readSplit(splitId.slice(0, -1) + '2')).rejects.toThrow('UNEXPECTED_RESPONSE');
  const invalid = walletApi('en', async () => Response.json({ ok: true }));
  await expect(invalid.readSplit(splitId)).rejects.toThrow('UNEXPECTED_RESPONSE');
  await expect(invalid.readReceipt(photo)).rejects.toThrow('UNEXPECTED_RESPONSE');
});

test('a phone shares only the filtered CSV and closes an expired wallet instead of exporting it', async () => {
  let expired = false;
  const csv = 'Date,Amount\n2026-12-20,12.50';
  let response = new Response(csv, { headers: { 'Content-Type': 'text/csv; charset=utf-8' } });
  const filter = { firstDay: '2026-12-20', currency: 'USD' };
  const api = walletApi(
    'es',
    async (url, init) => {
      expect(url).toBe(historyFile('es', filter));
      expect(init.credentials).toBe('same-origin');
      expect(init.cache).toBe('no-store');
      return response;
    },
    { expire: () => (expired = true) }
  );
  expect(await api.historyTable(filter)).toBe(csv);
  response = new Response('<html>Sign in</html>', { headers: { 'Content-Type': 'text/html' } });
  await expect(api.historyTable(filter)).rejects.toThrow('UNEXPECTED_RESPONSE');
  expect(expired).toBeFalse();
  response = Response.json({ code: 'NOT_CONNECTED' }, { status: 401 });
  await expect(api.historyTable(filter)).rejects.toThrow('NOT_CONNECTED');
  expect(expired).toBeTrue();
});

test('signing out everywhere asks for every session, and an ended session returns to sign-in', async () => {
  const calls: string[] = [];
  let expired = false;
  let connected = true;
  const api = walletApi(
    'es',
    async (url, init) => {
      calls.push(init.method + ' ' + url);
      return connected
        ? Response.json({ connected: false })
        : Response.json({ connected: false, code: 'NOT_CONNECTED' }, { status: 401 });
    },
    { expire: () => (expired = true) }
  );
  await api.session();
  await api.session(undefined, true);
  expect(calls).toEqual(['DELETE /v1/wallet/session', 'DELETE /v1/wallet/sessions']);
  expect(expired).toBeFalse();
  connected = false;
  await expect(api.session(undefined, true)).rejects.toThrow('NOT_CONNECTED');
  expect(expired).toBeTrue();
});

test('merchant date filters use UTC date strings and refuse contradictory totals', async () => {
  const calls: string[] = [];
  const api = walletApi('es', async (url) => {
    calls.push(url);
    return Response.json({
      ok: true,
      from: '2026-03-01',
      to: '2026-03-17',
      available: true,
      schedule: null,
      cadences: ['weekly'],
      totals: [
        {
          currency: 'EUR',
          grossCents: 1234,
          refundCents: 1543,
          netCents: calls.length > 1 ? 309 : -309,
          salesCount: 1,
          refundCount: 1,
        },
      ],
    });
  });
  const report = await api.reports({ from: '2026-03-01', to: '2026-03-17' });
  expect(calls).toEqual(['/v1/wallet/reports?from=2026-03-01&to=2026-03-17']);
  expect(report.totals[0]?.netCents).toBe(-309);
  await expect(api.reports()).rejects.toThrow('UNEXPECTED_RESPONSE');
});

test('a rate review link only prefills the exact configured pair and preserves all six decimal places', () => {
  const pairs = [{ fromCurrency: 'EUR', toCurrency: 'MXN' }];
  const hash = '#alert?fromCurrency=EUR&toCurrency=MXN&direction=below&rateMicros=20000001';
  expect(alertPrefill(hash, pairs)).toEqual({
    ...pairs[0]!,
    direction: 'below',
    rate: '20.000001',
  });
  expect(alertPrefill(hash.replace('20000001', '1'), pairs)?.rate).toBe('0.000001');
  expect(alertPrefill(hash, [])).toBeNull();
  for (const value of ['0', '-10', '1.1', '1e3', '9007199254740992', '1&direction=above']) {
    expect(alertPrefill(hash.replace('20000001', value), pairs)).toBeNull();
  }
});

test('merchant history preserves literal searches and rejects a mismatched detail or repeated cursor', async () => {
  const charge = {
    id: 'mchg_a',
    mode: 'static_qr',
    concept: 'Café & té',
    currency: 'USD',
    status: 'open',
    amountCents: null,
    createdAt: '2026-03-01T12:00:00.000Z',
    expiresAt: null,
    paymentCode: null,
    paymentCodeExpiresAt: null,
    payUrl: '/pay/m/mchg_a',
    qrSvgUrl: '/v1/merchant/charges/mchg_a/qr.svg',
  } as const;
  const calls: string[] = [];
  const api = walletApi('es', async (url) => {
    calls.push(url);
    return Response.json({
      ok: true,
      charges: [charge],
      nextChargeCursor: url.includes('?id=') ? null : 'mchg_a',
    });
  });
  const result = await api.charges({ search: 'Café & té', filter: 'reusable' });
  expect(result.charges).toEqual([charge]);
  expect(calls[0]).toBe('/v1/wallet/charges?search=Caf%C3%A9+%26+t%C3%A9&filter=reusable');
  await expect(api.charges({ id: 'mchg_b' })).rejects.toThrow('UNEXPECTED_RESPONSE');
  await expect(api.charges({ cursor: 'mchg_a' })).rejects.toThrow('UNEXPECTED_RESPONSE');
});

test('cash terms and previews reject stale, mismatched and unbalanced provider responses', async () => {
  const expiresAt = new Date(Date.now() + 90000).toISOString();
  const valid = {
    provider: 'moneygram_ramps',
    executable: false,
    mode: 'estimate',
    destinationCountry: 'EC',
    sendCurrency: 'USD',
    feeCurrency: 'USD',
    receiveCurrency: 'USD',
    sendAmountCents: 3010,
    receiveAmountCents: 3000,
    feeCents: 10,
    deliveryRail: 'cash_pickup',
    expiresAt,
  };
  let update: Record<string, unknown> = {};
  let minimumCents = 5;
  const requests: string[] = [];
  const api = walletApi('es', async (url, init) => {
    requests.push(url);
    if (url === '/v1/wallet/cash-terms')
      return Response.json({
        ok: true,
        deposit: null,
        withdraw: { minimumCents, maximumCents: 9900 },
        estimates: true,
      });
    expect(url).toBe('/v1/wallet/cash-estimate');
    expect(init.method).toBe('POST');
    expect(JSON.parse(String(init.body))).toEqual({ countryCode: 'EC', amountCents: 3010 });
    return Response.json({ ok: true, estimate: { ...valid, ...update } });
  });
  expect((await api.cashTerms()).withdraw?.minimumCents).toBe(5);
  minimumCents = 10000;
  await expect(api.cashTerms()).rejects.toThrow('UNEXPECTED_RESPONSE');
  expect(await api.cashEstimate('EC', 3010)).toMatchObject(valid);
  for (update of [
    { expiresAt: new Date(0).toISOString() },
    { destinationCountry: 'SV' },
    { feeCents: 9 },
    { receiveCurrency: 'EUR' },
    { executable: true },
    { sendAmountCents: 3040, receiveAmountCents: 3030 },
  ]) {
    await expect(api.cashEstimate('EC', 3010)).rejects.toThrow('UNEXPECTED_RESPONSE');
  }
  expect(requests).toHaveLength(9);
});

test('MoneyGram login keeps a server-bound request id in memory and rejects expired prompts before using a passkey', async () => {
  let first = '',
    count = 0;
  const api = walletApi('en', async (_url, init) => {
    count++;
    first = new Headers(init.headers).get('idempotency-key')!;
    return Response.json({
      ok: true,
      cashLogin: {
        rpId: 'wallet.example',
        credentialId: 'test',
        challenge: 'test',
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
      },
    });
  });
  const action = {
    kind: 'ramp',
    provider: 'moneygram',
    amountCents: 500,
    currency: 'USD',
    mode: 'deposit',
  } as const;
  const result = await api.submit(action);
  expect(result.cashLogin?.requestId).toBe(first);
  const expired = { ...result.cashLogin!, expiresAt: new Date(0).toISOString() };
  await expect(api.submit(action, expired)).rejects.toMatchObject({ code: 'LOGIN_EXPIRED' });
  expect(count).toBe(1);
});

test('MoneyGram links prefill one explicit USD amount and never authorize, redirect or switch amounts', () => {
  const valid = '#moneygram?kind=deposit&amountCents=1425';
  expect(cashPrefill(valid)).toEqual({ mode: 'deposit', amount: '14.25' });
  expect(cashPrefill('#moneygram?kind=withdraw&amountCents=2')).toEqual({
    mode: 'withdraw',
    amount: '0.02',
  });
  for (const bad of [
    '#pay?kind=withdraw&amountCents=3',
    valid + '&go=1',
    valid + '&kind=withdraw',
    valid + '&amountCents=1',
    valid + '0.5',
    valid.replace('1425', '0'),
    valid.replace('1425', '9007199254740992'),
  ])
    expect(cashPrefill(bad)).toBeNull();
});

test('cash links select one withdrawal without revealing a reference or accepting another record', async () => {
  const hash = '#pickup?id=anc_abcdef-1234';
  expect(cashFocus(hash)).toBe('anc_abcdef-1234');
  for (const raw of [
    hash + '&id=b',
    hash + '&ref=123456',
    '#pickup?id=../a',
    '#cash?id=abc',
    hash + '0'.repeat(130),
  ])
    expect(cashFocus(raw)).toBeNull();
  const row = {
    id: 'anc_abcdef-1234',
    mode: 'withdraw',
    currency: 'USD',
    amountCents: 7500,
    provider: 'MoneyGram',
    pickupAvailable: true,
    readyToPay: false,
    url: null,
    status: 'pending_user_transfer_complete',
    expiresAt: '2027-01-01T00:00:00Z',
  };
  const uiSpec = {
    version: '1.0',
    blocks: [
      {
        type: 'TransferTimeline',
        transferId: row.id,
        title: 'Retiro',
        steps: [{ id: 'pickup_ready', status: 'active', label: 'Listo' }],
      },
    ],
  };
  const urls: string[] = [];
  let payload: Record<string, unknown> = {};
  const api = walletApi('es', async (url) => {
    urls.push(url);
    return Response.json({ ok: true, uiSpec, cash: [row], nextCashCursor: null, ...payload });
  });
  const query = { id: row.id };
  expect((await api.cashPage(query)).cash).toEqual([row]);
  expect(urls).toEqual(['/v1/wallet/cash?id=anc_abcdef-1234&locale=es']);
  for (payload of [
    { uiSpec: null },
    { uiSpec: { ...uiSpec, blocks: [{ ...uiSpec.blocks[0], transferId: 'other' }] } },
    { cash: [] },
    { cash: [row, row] },
    { cash: [{ ...row, id: 'anc_other' }] },
    { nextCashCursor: 'unexpected' },
    { cash: [{ ...row, url: 'https://example.org' }] },
  ])
    await expect(api.cashPage(query)).rejects.toThrow('UNEXPECTED_RESPONSE');
});

test('history pages keep the chosen filters and refuse mixed pages, malformed receipts and other records', async () => {
  const row = {
    id: 'approval:wint_1244abcd',
    at: '2026-12-20T21:41:00.000Z',
    kind: 'sent',
    status: 'completed',
    state: 'confirmed',
    flow: 'out',
    amountCents: -480,
    currency: 'USD',
    title: null,
    party: 'Lou',
    note: 'Dinner',
    nearby: false,
    reference: 'PAS-1244ABCD',
    receiptUrl: '/v1/wallet/receipts/PAS-1244ABCD.png',
  };
  const paths: string[] = [];
  let patch: Record<string, unknown> = {};
  const api = walletApi('pt', async (url) => {
    paths.push(url);
    return Response.json({ ok: true, activity: [row], nextCursor: null, ...patch });
  });
  const id = { id: row.id };
  expect((await api.page(id)).activity as unknown[]).toEqual([row]);
  await api.page({ flow: 'out', search: 'José & co', cursor: 'abc-xyz' });
  expect(paths).toEqual([
    '/v1/wallet/activity?id=approval%3Awint_1244abcd',
    '/v1/wallet/activity?flow=out&search=Jos%C3%A9+%26+co&cursor=abc-xyz',
  ]);
  await expect(api.page({ flow: 'in' })).rejects.toThrow('UNEXPECTED_RESPONSE');
  for (patch of [
    { activity: [] },
    { activity: [row, row] },
    { activity: [{ ...row, id: 'other' }] },
    { activity: [{ ...row, amountCents: '42' }] },
    { activity: [{ ...row, status: 'settled' }] },
    { activity: [{ ...row, people: [{ ...row, at: 'yesterday' }] }] },
    { nextCursor: 'unexpected' },
    { activity: [{ ...row, receiptUrl: 'https://example.org/receipt.png' }] },
  ])
    await expect(api.page(id)).rejects.toThrow('UNEXPECTED_RESPONSE');
  patch = { activity: [{ ...row, id: 'link:cpl_newest', people: [{ ...row }] }] };
  expect((await api.page(id)).activity).toHaveLength(1);
});

test('deletionCheck validates structured eligibility responses and rejects malformed payloads', async () => {
  const valid = {
    ok: true as const,
    eligible: false,
    passkeyAvailable: true,
    blockers: [
      { code: 'BALANCE_REMAINING' as const, balances: ['4.50 USD'] },
      { code: 'PENDING_ACTIVITY' as const, count: 2, areas: ['payment' as const, 'link' as const] },
    ],
    retainedAccountingRows: 1,
    erasedRecordCount: 8,
    externalCleanupPending: { diditSessionCount: 1, posthogApplicable: false },
  };
  let payload: Record<string, unknown> = valid;
  const seen: string[] = [];
  const api = walletApi('en', async (url) => {
    seen.push(url);
    return Response.json(payload);
  });
  expect(await api.deletionCheck()).toEqual(valid);
  expect(seen).toEqual(['/v1/wallet/deletion-check']);
  for (payload of [
    { ...valid, eligible: 'yes' },
    { ...valid, passkeyAvailable: null },
    { ...valid, blockers: [{ code: 'UNKNOWN_BLOCKER' }] },
    { ...valid, blockers: [{ code: 'PENDING_ACTIVITY', count: 0, areas: ['link'] }] },
    { ...valid, retainedAccountingRows: -1 },
    { ...valid, externalCleanupPending: { diditSessionCount: 0 } },
  ])
    await expect(api.deletionCheck()).rejects.toThrow('UNEXPECTED_RESPONSE');
});

test('a range of days covers both days in full where the customer is, on the screen and in the file', async () => {
  const { timeZone: before } = new Intl.DateTimeFormat().resolvedOptions();
  process.env.TZ = 'America/Guayaquil';
  try {
    const paths: string[] = [];
    const api = walletApi('es', async (url) => {
      paths.push(url);
      return Response.json({ ok: true, activity: [], nextCursor: null });
    });
    const filter = { firstDay: '2026-12-20', lastDay: '2026-12-20', currency: 'USD' };
    await api.page(filter);
    expect(Object.fromEntries(new URL(paths[0]!, 'https://wallet.example').searchParams)).toEqual({
      currency: 'USD',
      from: '2026-12-20T05:00:00.000Z',
      to: '2026-12-21T05:00:00.000Z',
    });
    const file = new URL(historyFile('es', filter), 'https://wallet.example');
    expect(file.pathname).toBe('/v1/wallet/activity.csv');
    expect(Object.fromEntries(file.searchParams)).toEqual({
      currency: 'USD',
      from: '2026-12-20T05:00:00.000Z',
      to: '2026-12-21T05:00:00.000Z',
      locale: 'es',
      timeZone: 'America/Guayaquil',
    });
  } finally {
    process.env.TZ = before;
  }
});

test('support and sendSupportMessage validate structured responses and reject malformed payloads', async () => {
  const readyTicket = {
    status: 'ready' as const,
    transcript: {
      business: { name: 'Pasillo', accent: '#0f766e' },
      messages: [
        {
          id: 'msg_1',
          role: 'customer' as const,
          text: 'Hello support',
          at: '2027-01-01T15:00:00.000Z',
        },
      ],
      handoff: false,
      checking: false,
    },
  };
  const validSnapshot = {
    ok: true as const,
    privacyEmail: 'tomas@bufi.tech',
    faq: [{ id: 'sign-in', question: 'Q', answer: 'A' }],
    ticket: readyTicket,
  };
  let payload: Record<string, unknown> = validSnapshot;
  const calls: Array<{ url: string; method: string; body?: string }> = [];
  const api = walletApi('es', async (url, init) => {
    calls.push({ url, method: init?.method ?? 'GET', body: init?.body ? String(init.body) : undefined });
    return Response.json(payload);
  });

  expect(await api.support()).toEqual(validSnapshot);
  expect(calls[0]).toEqual({ url: '/v1/wallet/support?locale=es', method: 'GET', body: undefined });

  const sentPayload = { ok: true as const, ticket: readyTicket };
  payload = sentPayload;
  const msg = { id: '11111111-2222-4333-8444-555555555555', text: 'Hello support' };
  expect(await api.sendSupportMessage(msg)).toEqual(sentPayload);
  expect(calls[1]).toEqual({
    url: '/v1/wallet/support',
    method: 'POST',
    body: JSON.stringify(msg),
  });

  for (payload of [
    { ...validSnapshot, privacyEmail: 'invalid' },
    { ...validSnapshot, faq: [{ id: 'x', question: 123, answer: 'A' }] },
    { ...validSnapshot, ticket: { status: 'unknown' } },
    { ...validSnapshot, ticket: { status: 'unavailable', reason: 'other' } },
    {
      ...validSnapshot,
      ticket: {
        status: 'ready',
        transcript: { ...readyTicket.transcript, messages: [{ id: 'm', role: 'bot', text: 'x', at: 'now' }] },
      },
    },
  ])
    await expect(api.support()).rejects.toThrow('UNEXPECTED_RESPONSE');

  payload = { ok: true, ticket: { status: 'unconfigured' } };
  await expect(api.sendSupportMessage(msg)).rejects.toThrow('UNEXPECTED_RESPONSE');
});
