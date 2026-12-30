import { expect, test } from 'bun:test';
import { join } from 'node:path';
import { webDependencies } from './export';

const { outputs } = await Bun.build({
  entrypoints: [join(import.meta.dir, 'wallet/bill-draft.tsx')],
  target: 'bun',
  plugins: [webDependencies],
});
const url = URL.createObjectURL(outputs[0]!);
const { reviewBill, draftOf } = (await import(url)) as typeof import('./wallet/bill-draft');
URL.revokeObjectURL(url);

const receipt = {
  title: 'Lunch',
  currency: null,
  items: [{ id: 'soup', name: 'Soup', quantity: 2, cents: 1300 }],
  taxCents: 50,
  tipCents: 100,
  feesCents: 25,
  discountCents: 125,
  totalCents: 1300,
  balanced: false,
};

test('a receipt without a currency needs a choice and shows the corrected sum', () => {
  const draft = draftOf(receipt);
  expect(reviewBill(draft).bill).toBeNull();
  expect(reviewBill({ ...draft, currency: 'CAD' }).bill).toBeNull();
  const review = reviewBill({ ...draft, currency: 'EUR', totalCents: '١٣٫٥٠' });
  expect(review.sum).toBe(1350);
  expect(review.bill).toEqual({
    title: 'Lunch',
    currency: 'EUR',
    items: receipt.items,
    taxCents: 50,
    tipCents: 100,
    feesCents: 25,
    discountCents: 125,
    totalCents: 1350,
  });
});

test('review never silently reuses an old price or accepts invalid extra charges', () => {
  const draft = draftOf({ ...receipt, currency: 'USD' });
  expect(reviewBill(draft).sum).toBe(1350);
  for (const invalid of ['-1', '1.009', '2oops', '100000.01']) {
    expect(reviewBill({ ...draft, tipCents: invalid }).bill).toBeNull();
    expect(
      reviewBill({ ...draft, items: [{ ...draft.items[0]!, cents: invalid }] }).bill
    ).toBeNull();
  }
  expect(reviewBill({ ...draft, discountCents: '', taxCents: '0,00' }).sum).toBe(1425);
});
