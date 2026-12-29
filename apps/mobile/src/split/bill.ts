/** Turning what a photo says into a bill that a person has agreed to. */
import { type Bill, bill, type Receipt } from '@stellar-whatsapp/nearby';

export type Currency = Bill['currency'];
export type Line = Bill['items'][number];

/** The parts of a bill that are not somebody's food or drink. A discount takes away. */
export const EXTRAS = {
  taxCents: 'Tax',
  tipCents: 'Tip',
  feesCents: 'Fees',
  discountCents: 'Discount',
} as const;
export type Extra = keyof typeof EXTRAS;

export const extrasOf = ({ taxCents, tipCents, feesCents, discountCents }: Pick<Bill, Extra>) =>
  taxCents + tipCents + feesCents - discountCents;
export const sumOf = (lines: Pick<Bill, 'items' | Extra>) =>
  lines.items.reduce((sum, { cents }) => sum + cents, 0) + extrasOf(lines);

export type Reading =
  /** The lines add up to the printed total, so nobody has to check them. */
  | { readonly kind: 'ready'; readonly bill: Bill }
  | { readonly kind: 'check'; readonly bill: Bill }
  | { readonly kind: 'foreign'; readonly currency: string }
  | { readonly kind: 'nothing' };

/** `home` is what a bill without a currency on it is taken to be in. */
export function judge(receipt: Receipt | null, home: Currency): Reading {
  if (!receipt) return { kind: 'nothing' };
  const { balanced, title, currency, ...lines } = receipt;
  if (currency !== null && currency !== 'USD' && currency !== 'EUR')
    return { kind: 'foreign', currency };
  const read: Bill = { ...lines, title: title ?? 'Shared bill', currency: currency ?? home };
  return { kind: balanced ? 'ready' : 'check', bill: read };
}

/** A bill nobody photographed. It has one line, so it can be shared equally or taken by one person. */
export const typedBill = (title: string, cents: number, currency: Currency): Bill => ({
  title: title.trim() || 'Shared bill',
  currency,
  items: [{ id: 'all', name: title.trim() || 'Everything', quantity: 1, cents }],
  taxCents: 0,
  tipCents: 0,
  feesCents: 0,
  discountCents: 0,
  totalCents: cents,
});

export const isComplete = (draft: Bill) => bill.safeParse(draft).success;

/** Reads what a person typed, such as "12,50" or "1,234.50". Null while it is not an amount. */
export function centsFrom(text: string): number | null {
  const clean = text.replace(/[^\d.,]/g, '');
  const parts = /^([\d.,]*?)(?:[.,](\d{1,2}))?$/.exec(clean);
  const whole = parts?.[1]?.replace(/[.,]/g, '') ?? '';
  if (!parts || (!whole && !parts[2])) return null;
  const cents = Number(whole || '0') * 100 + Number((parts[2] ?? '').padEnd(2, '0'));
  return Number.isSafeInteger(cents) && cents <= 10_000_000 ? cents : null;
}

/** What a phone in this region would expect a bill to be in. */
const EURO = new Set('AT BE BG CY DE EE ES FI FR GR HR IE IT LT LU LV MT NL PT SI SK'.split(' '));
export const currencyOf = (locale: string): Currency =>
  EURO.has(new Intl.Locale(locale).maximize().region ?? '') ? 'EUR' : 'USD';
