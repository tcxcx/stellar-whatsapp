import { expect, test } from 'bun:test';
import {
  activityLine,
  csvFile,
  lineCaption,
  lineTitle,
  type ActivityEntry,
  type ActivityLine,
} from './index';

const line = (over: Partial<ActivityLine> = {}): ActivityLine =>
  activityLine.parse({
    id: 'approval:int_1',
    at: '2026-12-20T21:12:09.000Z',
    kind: 'payment',
    status: 'completed',
    state: 'confirmed',
    flow: 'out',
    amountCents: -1250,
    currency: 'USD',
    title: 'Café Luna',
    party: 'Café Luna',
    note: 'Coffee and pastries',
    nearby: false,
    reference: 'PAS-1A2B3C4D',
    ...over,
  });
const file = (lines: ActivityLine[], lang: 'en' | 'es' | 'pt' | 'ar' = 'en', timeZone = 'UTC') => {
  const csv = csvFile({ lang, timeZone });
  return csv.head + lines.map(csv.rows).join('');
};
const { rows } = csvFile({ lang: 'en', timeZone: 'UTC' });
const cells = (text: string) => text.trim().split('\r\n').at(-1)!.split(',');

test('the export keeps the approved columns and opens as UTF-8 with one row per record', () => {
  expect(file([line()], 'en', 'America/Guayaquil')).toBe(
    '\uFEFFDate,Type,Description,With,Direction,Amount,Settled,Currency,Status,Reference,Split,Note\r\n' +
      '"2026-12-20 16:12","Payment","Café Luna","Café Luna","Out",-12.50,-12.50,USD,"Completed","PAS-1A2B3C4D","","Coffee and pastries"\r\n'
  );
});

test('only a completed record counts as settled', () => {
  for (const status of ['waiting', 'cancelled', 'failed', 'returned'] as const) {
    const [, , , , , amount, settled] = cells(rows(line({ status })));
    expect([status, amount, settled]).toEqual([status, '-12.50', '0.00']);
  }
});

test('an exchange lists each currency it moved under one reference, with the rate and the fee', () => {
  const exchange = line({
    kind: 'exchange',
    flow: 'self',
    amountCents: -5000,
    received: { amountCents: 4260, currency: 'EUR' },
    rate: '0.852',
    feeCents: 10,
    title: null,
    party: null,
    note: null,
  });
  expect(rows(exchange).trim().split('\r\n')).toEqual([
    '"2026-12-20 21:12","Exchange","US dollars to euros","","Between your balances",-50.00,-50.00,USD,"Completed","PAS-1A2B3C4D","","You got 42.60 EUR. 1 USD = 0.852 EUR. Fee 0.10 USD."',
    '"2026-12-20 21:12","Exchange","US dollars to euros","","Between your balances",42.60,42.60,EUR,"Completed","PAS-1A2B3C4D","","You gave 50.00 USD."',
  ]);
  for (const status of ['waiting', 'cancelled', 'returned'] as const) {
    const text = rows({ ...exchange, status });
    expect(text).toContain('"For about 42.60 EUR. 1 USD = 0.852 EUR. Fee 0.10 USD."');
    expect(text).toContain('"For 50.00 USD."');
    expect(text).not.toMatch(/You (?:got|gave)/);
  }
});

test('amounts use the decimals of their currency', () => {
  const amount = (currency: string, amountCents: number) =>
    cells(rows(line({ currency, amountCents })))[5];
  expect(amount('JPY', 120000)).toBe('1200');
  expect(amount('KWD', -1234)).toBe('-12.340');
  expect(amount('USD', 5)).toBe('0.05');
});

test('text written by other people can neither start a formula nor open a new cell', () => {
  const row = (note: string) => {
    const text = rows(line({ note }));
    expect(text.match(/\r\n/g)).toHaveLength(1);
    return text.slice(text.indexOf('"PAS-1A2B3C4D","",') + 18, -2);
  };
  for (const start of ['=', '+', '-', '@'])
    expect(row(start + 'HYPERLINK("http://a.example")')).toBe(
      `"'${start}HYPERLINK(""http://a.example"")"`
    );
  expect(row('\t=1+1')).toBe(`"'=1+1"`);
  expect(row('Rent\r\n=1+1')).toBe(`"Rent =1+1"`);
  expect(row('Rent;=1+1')).toBe(`"Rent;'=1+1"`);
  expect(row('Rent; @SUM(A1)')).toBe(`"Rent; '@SUM(A1)"`);
  expect(row('Taxi, 2-4 people')).toBe('"Taxi, 2-4 people"');
});

test('the bill someone split says once what it is and who is on the other side', () => {
  const group = { kind: 'split', id: 'SPL-1', title: null } as const;
  const share = line({
    kind: 'split',
    title: null,
    note: null,
    party: 'Ana',
    group,
    state: 'open',
  });
  const words = (entry: ActivityEntry) => [lineTitle('en', entry), lineCaption('en', entry).words];
  expect(words(share)).toEqual(['Split', 'To Ana']);
  expect(words({ ...share, status: 'waiting', next: { kind: 'pay', id: 'cpl_1' } })).toEqual([
    'Split',
    'Ana · Waiting for you',
  ]);
  const people = [share, { ...share, status: 'waiting' as const }];
  expect(words({ ...share, party: null, people })).toEqual(['Split', '1 of 2 paid']);
  const named = { ...share, title: 'Dinner' };
  expect(words(named)).toEqual(['Dinner', 'Split · To Ana']);
  expect(words({ ...named, party: null, people })).toEqual(['Dinner', 'Split · 1 of 2 paid']);
});

test('each language has its own words, and a title falls back to what the record is', () => {
  const plain = { title: null, party: null, note: null } as const;
  const share = line({
    kind: 'split',
    title: 'Dinner',
    party: 'Diego',
    group: { kind: 'split', id: 'SPL-1', title: 'Dinner' },
  });
  expect(file([share], 'es')).toContain(
    '"Cuenta dividida","Dinner","Diego","Salida",-12.50,-12.50,USD,"Completado","PAS-1A2B3C4D","SPL-1"'
  );
  const unnamed = { ...plain, kind: 'split', group: { ...share.group!, title: null } } as const;
  expect(lineTitle('es', line(unnamed))).toBe('Cuenta dividida');
  expect(lineTitle('en', line({ ...plain, kind: 'savings', amountCents: -10000 }))).toBe(
    'Moved to savings'
  );
  expect(lineTitle('en', line({ ...plain, kind: 'savings', amountCents: 10000 }))).toBe(
    'Taken out of savings'
  );
  expect(lineTitle('pt', line({ ...plain, kind: 'cash_out' }))).toBe('Saque em dinheiro');
  expect(lineTitle('en', line({ ...plain, kind: 'received', party: 'Diego' }))).toBe('Diego');
  const received = { amountCents: 4260, currency: 'EUR' };
  expect(lineTitle('es', line({ ...plain, kind: 'exchange', received }))).toBe(
    'Dólares estadounidenses a euros'
  );
});
