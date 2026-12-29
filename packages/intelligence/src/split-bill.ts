import { bill, MAX_SEATS, sharesOf } from '@stellar-whatsapp/nearby';
import { z } from 'zod';

const seatId = z.string().regex(/^st_[0-9a-f-]{36}$/);

/** A split someone asked for in a chat. Nobody else hears of it before their passkey approves it. */
export const preparedSplit = z.strictObject({
  id: z.string().regex(/^sp_[0-9a-f-]{36}$/),
  hostSeatId: seatId,
  bill,
  guests: z
    .array(
      z.strictObject({
        seatId,
        name: z.string().trim().min(1).max(80),
        phone: z.string().regex(/^[1-9]\d{6,14}$/),
      })
    )
    .min(1)
    .max(MAX_SEATS - 1),
});
export type PreparedSplit = z.infer<typeof preparedSplit>;

/** The split an approval is for. Null when it is for something else. */
export const splitIn = (terms: Readonly<Record<string, unknown>> | null | undefined) =>
  terms?.['split'] === undefined ? null : preparedSplit.parse(terms['split']);

/** Everyone has an equal part. The host already paid the bill, so only the others are asked. */
export function partsOf({ bill, hostSeatId, guests }: PreparedSplit) {
  const everyone = [hostSeatId, ...guests.map((guest) => guest.seatId)];
  const { shares } = sharesOf(bill, 'equal', {}, everyone);
  const hostCents = shares[hostSeatId]!;
  return {
    shares,
    hostCents,
    askedCents: bill.totalCents - hostCents,
    guests: guests.map((guest) => ({ ...guest, cents: shares[guest.seatId]! })),
  };
}

/** Someone without a saved name is shown by the end of their number, as at any table. */
export const labelOf = ({ name, phone }: Pick<PreparedSplit['guests'][number], 'name' | 'phone'>) =>
  name.startsWith('••') ? name : name + ' •• ' + phone.slice(-2);
