import { expect, test } from 'bun:test';
import type { Receipt } from '@stellar-whatsapp/nearby';
import { centsFrom, extrasOf, homeOf, isComplete, judge, sumOf, typedBill } from './bill';

const receipt: Receipt = {
  title: 'Mango & Mint',
  currency: null,
  items: [
    { id: 'l1', name: 'Grilled salmon', quantity: 1, cents: 2100 },
    { id: 'l2', name: 'Mint lemonade', quantity: 3, cents: 1350 },
  ],
  taxCents: 276,
  tipCents: 0,
  feesCents: 0,
  discountCents: 100,
  totalCents: 3626,
  balanced: true,
};

const austin = homeOf('US');
const madrid = homeOf('ES');

test('a photo whose lines add up needs no checking', () => {
  expect(sumOf(receipt)).toBe(receipt.totalCents);
  const reading = judge(receipt, austin);
  expect(reading).toMatchObject({
    kind: 'ready',
    bill: { title: 'Mango & Mint', currency: 'USD' },
  });
  if (reading.kind === 'ready') expect(isComplete(reading.bill)).toBe(true);
});

test('lines that do not add up are shown to the person first', () => {
  expect(judge({ ...receipt, balanced: false }, austin)).toMatchObject({
    kind: 'check',
    currencyIsKnown: true,
  });
});

test('a bill that does not name its currency is taken as dollars only where people pay in them', () => {
  const quito = homeOf('EC');
  const mexico = homeOf('MX');
  expect(judge(receipt, quito)).toMatchObject({ kind: 'ready', bill: { currency: 'USD' } });
  expect(judge(receipt, mexico)).toMatchObject({ kind: 'check', currencyIsKnown: false });
  expect(judge(receipt, madrid)).toMatchObject({
    kind: 'check',
    bill: { currency: 'EUR' },
    currencyIsKnown: false,
  });
  expect(judge({ ...receipt, currency: 'EUR' }, mexico)).toMatchObject({ kind: 'ready' });
});

test('a currency on the bill wins over the phone, and other currencies are refused', () => {
  expect(judge({ ...receipt, currency: 'EUR' }, austin)).toMatchObject({
    bill: { currency: 'EUR' },
  });
  expect(judge({ ...receipt, currency: 'GBP' }, austin)).toEqual({
    kind: 'foreign',
    currency: 'GBP',
  });
  expect(judge(null, austin)).toEqual({ kind: 'nothing' });
});

test('a total without a photo is a complete bill', () => {
  const dinner = typedBill(' Dinner ', 7020, 'USD');
  expect(isComplete(dinner)).toBe(true);
  expect(sumOf(dinner)).toBe(7020);
  expect(extrasOf(dinner)).toBe(0);
  expect(isComplete(typedBill('', 100, 'EUR'))).toBe(true);
  expect(isComplete(typedBill('Dinner', 0, 'USD'))).toBe(false);
});

test.each([
  ['12.50', 1250],
  ['12,5', 1250],
  ['1,234.50', 123450],
  ['1.234,50', 123450],
  ['1,234', 123400],
  ['$ 7', 700],
  ['.50', 50],
  ['', null],
  ['abc', null],
  ['99999999', null],
])('reads %p as %p cents', (text, cents) => {
  expect(centsFrom(text)).toBe(cents);
});

test('a typed total starts in the currency of the phone', () => {
  expect(homeOf('ES').currency).toBe('EUR');
  expect(homeOf('DE').currency).toBe('EUR');
  expect(homeOf('US').currency).toBe('USD');
  expect(homeOf('MX').currency).toBe('USD');
});
