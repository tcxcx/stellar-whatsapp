import { z } from 'zod';
import { beacon, letGoAt, now, number } from './shared';

/** Twenty includes the host. `sharesOf` depends on it. */
export const MAX_SEATS = 20;
export const TABLE_SECONDS = 30 * 60;

const splitId = z.string().regex(/^sp_[0-9a-f-]{36}$/);
const seatId = z.string().regex(/^st_[0-9a-f-]{36}$/);
const itemId = z.string().regex(/^[a-z0-9_-]{1,40}$/);
const cents = z.number().int().positive().max(10_000_000);
const extra = z.number().int().nonnegative().max(10_000_000);
const label = z.string().trim().min(1).max(80);
/** Null when nobody named the bill. Nothing makes a name up for it. */
const title = label.nullable();

const item = z.strictObject({
  id: itemId,
  name: label,
  quantity: z.number().int().min(1).max(99),
  /** The price of the whole line. */
  cents,
});
const lines = {
  items: z.array(item).min(1).max(100),
  taxCents: extra,
  tipCents: extra,
  feesCents: extra,
  discountCents: extra,
  totalCents: cents,
};
const oneOfEach = ({ items }: { items: readonly { id: string }[] }) =>
  new Set(items.map(({ id }) => id)).size === items.length;

/** What a photo says. It is a reading to check, so nothing here has been agreed by a person. */
export const receipt = z
  .strictObject({
    title,
    /** As printed. Pasillo can only split dollars and euros. */
    currency: z
      .string()
      .regex(/^[A-Z]{3}$/)
      .nullable(),
    ...lines,
    /** The lines add up to the printed total. When they do not, a person has to look. */
    balanced: z.boolean(),
  })
  .refine(oneOfEach, 'Every item needs its own id');
export type Receipt = z.infer<typeof receipt>;

export const bill = z
  .strictObject({ title, currency: z.enum(['USD', 'EUR']), ...lines })
  .refine(oneOfEach, 'Every item needs its own id');
export type Bill = z.infer<typeof bill>;

export const mode = z.enum(['items', 'equal']);
/** Who had each item. An item nobody picked belongs to nobody yet. */
export const picks = z.record(itemId, z.array(seatId).max(MAX_SEATS));
export type Picks = z.infer<typeof picks>;
const shares = z.record(seatId, z.number().int().nonnegative());

/** The least common multiple of 1 to 20, so an item divides between any table without rounding. */
const WHOLE = 232_792_560n;

/**
 * What each seat owes of the printed total. Tax, tip, fees and discounts follow what each person had.
 * The shares and `openCents` always add up to the total exactly. Odd cents go to the largest
 * remainders, then to the earliest seat, so the phone and the server agree to the cent.
 */
export function sharesOf(
  bill: {
    readonly items: readonly Pick<Bill['items'][number], 'id' | 'cents'>[];
    readonly totalCents: number;
  },
  how: z.infer<typeof mode>,
  picked: Readonly<Record<string, readonly string[]>>,
  seats: readonly string[]
): { readonly shares: Readonly<Record<string, number>>; readonly openCents: number } {
  const { items, totalCents } = bill;
  const nobody = '';
  const weights = new Map<string, bigint>([...seats, nobody].map((id) => [id, 0n]));
  for (const { id, cents: price } of items) {
    const had = how === 'equal' ? seats : seats.filter((seat) => picked[id]?.includes(seat));
    const who = had.length ? had : [nobody];
    const part = (BigInt(price) * WHOLE) / BigInt(who.length);
    for (const seat of who) weights.set(seat, weights.get(seat)! + part);
  }
  const all = [...weights.values()].reduce((sum, weight) => sum + weight, 0n);
  if (all === 0n)
    return { shares: Object.fromEntries(seats.map((id) => [id, 0])), openCents: totalCents };
  const parts = [...weights].map(([id, weight]) => {
    const exact = BigInt(totalCents) * weight;
    return { id, whole: Number(exact / all), rest: exact % all };
  });
  const odd = totalCents - parts.reduce((sum, { whole }) => sum + whole, 0);
  const first = [...parts].sort((a, b) => (a.rest === b.rest ? 0 : a.rest > b.rest ? -1 : 1));
  for (const part of first.slice(0, odd)) part.whole += 1;
  return {
    shares: Object.fromEntries(
      parts.flatMap(({ id, whole }) => (id === nobody ? [] : [[id, whole]]))
    ),
    openCents: parts.at(-1)!.whole,
  };
}

export const splitCommand = z.discriminatedUnion('op', [
  /** Opens a table for a bill the host already paid. The host takes the first seat. */
  z.strictObject({ op: z.literal('open'), bill }),
  z.strictObject({ op: z.literal('join'), beacon }),
  z.strictObject({ op: z.literal('confirm'), splitId, number: number.nullable() }),
  z.strictObject({
    op: z.literal('add'),
    splitId,
    name: label,
    phone: z.string().regex(/^\+[1-9]\d{6,14}$/),
  }),
  /** The host can clear any seat but their own, and a guest can leave theirs, until it is asked for. */
  z.strictObject({ op: z.literal('remove'), splitId, seatId }),
  /** `shares` is what the host saw. The server works them out again and refuses any difference. */
  z.strictObject({ op: z.literal('request'), splitId, mode, picks, shares }),
  /** The host was paid outside Pasillo. It closes the request and never counts as a payment. */
  z.strictObject({ op: z.literal('cash'), splitId, seatId }),
  z.strictObject({ op: z.literal('close'), splitId }),
]);
export type SplitCommand = z.infer<typeof splitCommand>;

const seat = z.strictObject({
  seatId,
  name: label,
  phoneEnding: z
    .string()
    .regex(/^\d{2}$/)
    .nullable(),
  via: z.enum(['host', 'nearby', 'link', 'contact']),
  isYou: z.boolean(),
  /** They opened their wallet through this table. */
  isNew: z.boolean(),
  /**
   * `submitted` is approved and waiting for the ledger, and `paid` is confirmed there. `cash` is only
   * the host's word. `stopped` is a request that was cancelled or ran out of time.
   */
  state: z.enum(['seated', 'asked', 'submitted', 'paid', 'cash', 'stopped']),
  shareCents: z.number().int().nonnegative().nullable(),
  letGoAt,
});
export type Seat = z.infer<typeof seat>;

const base = {
  splitId,
  title,
  currency: z.enum(['USD', 'EUR']),
  totalCents: cents,
  createdAt: z.iso.datetime(),
};
export const splitView = z.discriminatedUnion('role', [
  z.strictObject({
    ...base,
    role: z.literal('host'),
    state: z.enum(['gathering', 'requested', 'closed']),
    bill,
    mode: mode.nullable(),
    picks,
    /** The host is always first. */
    seats: z
      .array(
        seat.extend({
          /** Opens the host's own WhatsApp with this person's request written out. */
          messageUrl: z.url().nullable(),
        })
      )
      .min(1)
      .max(MAX_SEATS),
    /** Null once nobody else can sit down. */
    table: z
      .strictObject({
        beacon,
        number,
        /** Opens a chat with Pasillo that seats whoever sends it. Null without a WhatsApp number. */
        inviteUrl: z.url().nullable(),
        expiresAt: z.iso.datetime(),
      })
      .nullable(),
  }),
  z.strictObject({
    ...base,
    role: z.literal('guest'),
    state: z.enum(['matching', 'seated', 'requested', 'closed']),
    host: z.strictObject({ name: label, phoneEnding: z.string().regex(/^\d{2}$/) }),
    /** Only while matching. */
    choices: z.array(number).length(3).nullable(),
    seat: seat.nullable(),
    /** What this person had, with their part of each. Empty for an equal split. */
    items: z.array(z.strictObject({ name: label, cents: z.number().int().nonnegative() })),
    /** What to approve, as the `id` of a `pay_request` wallet action. */
    requestId: z.string().min(1).nullable(),
  }),
]);
export type SplitView = z.infer<typeof splitView>;
export type HostView = Extract<SplitView, { role: 'host' }>;
export type GuestView = Extract<SplitView, { role: 'guest' }>;

/** What was asked of the others, and how much of it has come back, in cash or through Pasillo. */
export function progressOf({
  seats,
}: {
  readonly seats: readonly Readonly<Pick<Seat, 'via' | 'state' | 'shareCents'>>[];
}) {
  const asked = seats.filter(({ via, shareCents }) => via !== 'host' && shareCents);
  const back = asked.filter(({ state }) => state === 'paid' || state === 'cash');
  const sum = (some: typeof asked) =>
    some.reduce((cents, { shareCents }) => cents + shareCents!, 0);
  return { askedCents: sum(asked), backCents: sum(back), settled: back.length === asked.length };
}

export const splitReply = z.strictObject({ ok: z.literal(true), now, split: splitView });
export const splitsReply = z.strictObject({ ok: z.literal(true), now, splits: z.array(splitView) });
export const receiptReply = z.strictObject({ ok: z.literal(true), receipt });
