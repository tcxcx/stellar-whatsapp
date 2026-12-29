import { receiptReply } from '@stellar-whatsapp/nearby';
import { signWhatsAppPayload } from '@stellar-whatsapp/whatsapp';
import { expect, spyOn, test } from 'bun:test';
import { origin, phones, refused, tableFixture, type Name } from '../testing/table';

type Fixture = Awaited<ReturnType<typeof tableFixture>>;
const google = 'generativelanguage.googleapis.com';
const openai = 'api.openai.com';
const bytes = (start: string, size = 64) => {
  const file = new Uint8Array(size);
  for (let i = 0; i < start.length; i += 1) file[i] = start.charCodeAt(i);
  return file;
};
const JPEG = bytes('\xff\xd8\xff\xe0 a photo of a bill');

const row = (kind: string, text: string) => ({ kind, text });
const bill = {
  kind: 'receipt',
  rows: [
    row('title', 'MANGO & MINT'),
    row('other', '48 Garden Row, Austin'),
    row('item', 'Grilled salmon 21.00'),
    row('item', 'Truffle pasta 18.50'),
    row('item', 'Mango salad 12.00'),
    row('item', 'Mint lemonade x3 13.50'),
    row('subtotal', 'Subtotal 65.00'),
    row('tax', 'Tax 8% 5.20'),
    row('total', 'TOTAL 70.20'),
    row('payment', 'Card **** 3068 70.20'),
  ],
};

/** Stands in for the providers and remembers which one was asked. */
function reader(f: Fixture, answers: { [host: string]: unknown }) {
  const asked: string[] = [];
  const sent: string[] = [];
  f.env.GOOGLE_GENERATIVE_AI_API_KEY = google in answers ? 'fixture' : undefined;
  f.env.OPENAI_API_KEY = openai in answers ? 'fixture' : undefined;
  f.outside((url, init) => {
    if (url.host === 'graph.facebook.com')
      return Response.json({ url: 'https://lookaside.fbsbx.com/photo', mime_type: 'image/jpeg' });
    if (url.host === 'lookaside.fbsbx.com')
      return new Response(JPEG, { headers: { 'content-type': 'image/jpeg' } });
    const answer = answers[url.host];
    if (answer === undefined) return;
    asked.push(url.host);
    sent.push(String(init?.body));
    if (typeof answer === 'number') return new Response('', { status: answer });
    const text = typeof answer === 'string' ? answer : JSON.stringify(answer);
    return Response.json(
      url.host === google
        ? { candidates: [{ content: { parts: [{ text }] } }] }
        : { choices: [{ message: { content: text } }] }
    );
  });
  return { asked, sent };
}
const scan = (f: Fixture, who: Name | null, photo: BodyInit, headers: object = {}) =>
  f.app.request(
    origin + '/v1/wallet/receipts',
    { method: 'POST', body: photo, headers: { origin, ...f.cookie(who), ...headers } },
    f.env
  );
const scans = (f: Fixture) => f.sqlite.query('SELECT scans FROM receipt_scans').values().flat();

test('a photo of a bill comes back as dishes, tax and a total that add up', async () => {
  using f = await tableFixture();
  const { asked, sent } = reader(f, { [google]: bill, [openai]: bill });
  const res = await scan(f, 'ana', JPEG);
  expect(res.status).toBe(200);
  expect(res.headers.get('cache-control')).toContain('no-store');
  const { receipt } = receiptReply.parse(await res.json());
  expect(receipt).toMatchObject({
    title: 'MANGO & MINT',
    currency: null,
    taxCents: 520,
    totalCents: 7_020,
    balanced: true,
  });
  expect(receipt.items.map(({ name, quantity, cents }) => [name, quantity, cents])).toEqual([
    ['Grilled salmon', 1, 2_100],
    ['Truffle pasta', 1, 1_850],
    ['Mango salad', 1, 1_200],
    ['Mint lemonade', 3, 1_350],
  ]);
  expect(asked).toEqual([google]);
  expect(sent[0]).toContain(btoa(String.fromCharCode(...JPEG)));
});

test('a number the model adds of its own accord is never used', async () => {
  using f = await tableFixture();
  reader(f, {
    [google]: {
      ...bill,
      amount: '9999.00',
      summary: 'Dinner for 9999.00',
      totalCents: 999_900,
      items: [{ name: 'Lobster', cents: 999_900 }],
      balanced: true,
    },
  });
  const text = await (await scan(f, 'ana', JPEG)).text();
  expect(text).toContain('"totalCents":7020');
  expect(text).not.toMatch(/9999|999900|Lobster/);

  const misread = bill.rows.map(({ kind, text: printed }) =>
    row(kind, printed.replace('18.50', '13.50'))
  );
  reader(f, { [google]: { kind: 'receipt', rows: misread } });
  const { receipt } = receiptReply.parse(await (await scan(f, 'ana', JPEG)).json());
  expect(receipt).toMatchObject({ totalCents: 7_020, balanced: false });
});

test('another provider reads the photo when the first cannot, and nobody is left waiting', async () => {
  using f = await tableFixture();
  for (const broken of [500, 429, 'not json']) {
    const { asked } = reader(f, { [google]: broken, [openai]: bill });
    expect((await scan(f, 'ana', JPEG)).status).toBe(200);
    expect(asked).toEqual([google, openai]);
  }
  reader(f, { [google]: 500, [openai]: 500 });
  expect((await refused(scan(f, 'ana', JPEG), 503)).code).toBe('READER_UNAVAILABLE');

  const before = scans(f);
  reader(f, {});
  expect((await refused(scan(f, 'ana', JPEG), 503)).code).toBe('READER_NOT_CONFIGURED');
  expect(scans(f)).toEqual(before);
});

test('a photo of something that is not a bill says so', async () => {
  using f = await tableFixture();
  for (const answer of [
    { kind: 'other', summary: 'A cat asleep on a sofa' },
    { kind: 'receipt', rows: [row('title', 'NO PARKING'), row('other', 'Mon to Fri 8:00-18:00')] },
    { kind: 'receipt' },
  ]) {
    reader(f, { [google]: answer });
    expect((await refused(scan(f, 'ana', JPEG), 422)).code).toBe('NOT_A_RECEIPT');
  }
});

test('only photos of a sensible size are read, whatever the phone calls them', async () => {
  using f = await tableFixture();
  const { asked } = reader(f, { [google]: bill });
  const jpeg = { 'content-type': 'image/jpeg' };
  for (const file of [
    bytes('%PDF-1.7'),
    bytes('GIF89a'),
    bytes('\0\0\0\x18ftypheic'),
    bytes('RIFF\x24\0\0\0WAVE'),
    bytes('<svg onload=alert(1)>'),
    new Uint8Array(0),
  ])
    expect((await refused(scan(f, 'ana', file, jpeg), 415)).code).toBe('PHOTO_UNSUPPORTED');
  const large = bytes('\xff\xd8\xff', 2 * 1024 * 1024 + 1);
  for (const headers of [jpeg, { ...jpeg, 'content-length': String(large.byteLength) }])
    expect((await refused(scan(f, 'ana', large, headers), 413)).code).toBe('PHOTO_TOO_LARGE');
  expect((await refused(scan(f, null, JPEG), 401)).code).toBe('NOT_CONNECTED');
  expect(asked).toEqual([]);
  expect(scans(f)).toEqual([]);

  for (const photo of [bytes('\x89PNG\r\n\x1a\n'), bytes('RIFF\x24\0\0\0WEBPVP8 ')])
    expect((await scan(f, 'ana', photo)).status).toBe(200);
  expect(asked).toHaveLength(2);
});

test('a person can scan thirty photos a day, also when they arrive at once', async () => {
  using f = await tableFixture();
  const { asked } = reader(f, { [google]: bill });
  const all = await Promise.all(Array.from({ length: 33 }, () => scan(f, 'ana', JPEG)));
  expect(all.filter(({ status }) => status === 200)).toHaveLength(30);
  for (const res of all.filter(({ status }) => status !== 200))
    expect((await refused(res, 429)).code).toBe('SCAN_LIMIT');
  expect(asked).toHaveLength(30);
  expect((await scan(f, 'leo', JPEG)).status).toBe(200);

  f.advance(24 * 60 * 60_000);
  await f.login('ana');
  expect((await scan(f, 'ana', JPEG)).status).toBe(200);
  expect(scans(f)).toEqual([1, 1]);
});

test('nothing on the bill is stored or logged', async () => {
  using f = await tableFixture();
  const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((level) =>
    spyOn(console, level).mockImplementation(() => {})
  );
  for (const answer of [
    bill,
    'Grilled salmon 21.00',
    { kind: 'receipt', rows: [row('item', '')] },
  ]) {
    reader(f, { [google]: answer });
    await scan(f, 'ana', JPEG);
  }
  const logged = JSON.stringify(spies.flatMap((spy) => spy.mock.calls));
  for (const spy of spies) spy.mockRestore();
  const tables = f.sqlite
    .query(`SELECT name FROM sqlite_master WHERE type='table'`)
    .values()
    .flat() as string[];
  const stored = JSON.stringify(
    tables.map((name) => f.sqlite.query(`SELECT * FROM "${name}"`).all())
  );
  expect(stored).toContain(phones.ana);
  for (const text of [logged, stored]) expect(text).not.toMatch(/salmon|MANGO|a photo of/i);
});

test('photos sent on WhatsApp count against the same limit', async () => {
  const turns: string[] = [];
  using f = await tableFixture({
    async runTurn(input) {
      turns.push(input.message);
      return { text: 'ok' } as never;
    },
  });
  const { asked } = reader(f, { [google]: bill });
  async function send(caption: string) {
    const raw = JSON.stringify({
      entry: [
        {
          changes: [
            {
              value: {
                messages: [
                  {
                    id: crypto.randomUUID(),
                    type: 'image',
                    image: { id: 'photo', mime_type: 'image/jpeg', caption },
                    timestamp: String(Math.floor(f.now().getTime() / 1000)),
                    from: phones.ana,
                  },
                ],
              },
            },
          ],
        },
      ],
    });
    const headers = {
      'content-type': 'application/json',
      'x-hub-signature-256': await signWhatsAppPayload(raw, 'fixture'),
    };
    await f.app.request(
      '/v1/channels/whatsapp/webhook',
      { method: 'POST', body: raw, headers },
      f.env
    );
  }
  await send('what is this?');
  expect(asked).toEqual([google]);
  expect(turns.at(-1)).toContain('MANGO & MINT');
  expect(turns.at(-1)).toContain('70.20');
  expect(turns.at(-1)).not.toContain('salmon');

  for (let i = 0; i < 29; i += 1) expect((await scan(f, 'ana', JPEG)).status).toBe(200);
  await send('and this?');
  expect(asked).toHaveLength(30);
  expect(turns.at(-1)).toContain('and this?');
  expect(turns.at(-1)).not.toContain('70.20');
});
