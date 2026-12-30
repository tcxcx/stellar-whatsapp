import { z } from 'zod';

export * from './csv';
export * from './text';

export const activityKinds = [
  'sent',
  'received',
  'request',
  'split',
  'link',
  'payment',
  'sale',
  'refund',
  'exchange',
  'cash_in',
  'cash_out',
  'deposit',
  'savings',
  'move',
] as const;
export const activityStatuses = [
  'waiting',
  'completed',
  'cancelled',
  'failed',
  'returned',
] as const;
export const activityFlows = ['in', 'out', 'self'] as const;

const id = z.string().min(1).max(512);
const currency = z.string().regex(/^[A-Z0-9]{2,16}$/);
const cents = z.number().int().safe();

export const activityLine = z.object({
  id,
  /** When the money moved. Until it does, when the record was made. */
  at: z.iso.datetime(),
  kind: z.enum(activityKinds),
  status: z.enum(activityStatuses),
  /** The owning record's own state, which explains the status more exactly. */
  state: z.string(),
  /** `self` moves between the customer's own balances, so it is neither income nor spending. */
  flow: z.enum(activityFlows),
  /**
   * What the balance in `currency` changes by once completed, in hundredths of any currency.
   * Null while the payer has yet to choose the amount.
   */
  amountCents: cents.nullable(),
  currency,
  /** What an exchange pays out. An estimate until it is completed. */
  received: z.object({ amountCents: cents, currency }).optional(),
  rate: z.string().optional(),
  feeCents: cents.nonnegative().optional(),
  title: z.string().nullable(),
  /** The person or shop on the other side. */
  party: z.string().nullable(),
  /** Written by a customer. Untrusted text. */
  note: z.string().nullable(),
  nearby: z.boolean(),
  /** What a customer quotes to support. Both people see the same one once it is paid. */
  reference: z.string(),
  group: z.object({ kind: z.literal('split'), id, title: z.string().nullable() }).optional(),
  /** The screen where the customer can act on this record. */
  next: z.object({ kind: z.enum(['approval', 'pay', 'link', 'charge', 'cash']), id }).optional(),
  payUrl: z.url().optional(),
  receiptUrl: z.string().optional(),
  receiptDelivery: z
    .enum(['accepted', 'unconfirmed', 'sent', 'delivered', 'read', 'failed', 'deleted'])
    .optional(),
});
export type ActivityLine = z.infer<typeof activityLine>;

/** One line of the list. A bill split is one line that holds everyone's share. */
export const activityEntry = activityLine.extend({ people: z.array(activityLine).optional() });
export type ActivityEntry = z.infer<typeof activityEntry>;

export const activityPage = z.object({
  activity: z.array(activityEntry),
  nextCursor: z.string().nullable(),
});
export type ActivityPage = z.infer<typeof activityPage>;

export const activityFilter = z.strictObject({
  search: z.string().trim().min(1).max(100).optional(),
  kind: z.enum([...activityKinds, 'nearby']).optional(),
  status: z.enum(activityStatuses).optional(),
  flow: z.enum(activityFlows).optional(),
  currency: currency.optional(),
  from: z.iso.datetime({ offset: true }).optional(),
  to: z.iso.datetime({ offset: true }).optional(),
});
export type ActivityFilter = z.infer<typeof activityFilter>;

export const activityQuery = z.union([
  z.strictObject({ id }),
  activityFilter.extend({ cursor: z.string().min(1).max(1024).optional() }),
]);
export type ActivityQuery = z.infer<typeof activityQuery>;

function isTimeZone(timeZone: string) {
  try {
    return Boolean(new Intl.DateTimeFormat('en', { timeZone }));
  } catch {
    return false;
  }
}

export const activityExport = activityFilter.extend({
  locale: z.enum(['en', 'es', 'pt', 'ar']).optional(),
  timeZone: z.string().max(64).refine(isTimeZone).default('UTC'),
});
export type ActivityExport = z.infer<typeof activityExport>;
