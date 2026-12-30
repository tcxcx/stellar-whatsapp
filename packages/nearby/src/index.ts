import { z } from 'zod';
import { beacon, letGoAt, now, number } from './shared';

export * from './open-bill';
export * from './receipt';
export * from './split';
export * from './wallet-page';

export const MEETING_SECONDS = 60;
/** Joining replaces the broadcast deadline, so there is time to match numbers and type an amount. */
export const JOINED_SECONDS = 180;

const meetingId = z.string().regex(/^nm_[0-9a-f-]{36}$/);

export const meetingCommand = z.discriminatedUnion('op', [
  z.strictObject({ op: z.literal('open') }),
  z.strictObject({ op: z.literal('join'), beacon }),
  z.strictObject({ op: z.literal('confirm'), meetingId, number: number.nullable() }),
  z.strictObject({ op: z.literal('leave'), meetingId }),
]);
export type MeetingCommand = z.infer<typeof meetingCommand>;

export const nearbyRecipient = z.strictObject({ kind: z.literal('nearby'), meetingId });

/** Nothing here moves money. `payment` reports what the approval ceremony and the ledger decided. */
const payment = z.enum(['reviewing', 'submitted', 'confirmed', 'stopped']);
const person = z.strictObject({
  name: z.string().nullable(),
  phoneEnding: z.string().regex(/^\d{2}$/),
});
const base = { meetingId, expiresAt: z.iso.datetime() };

export const meetingView = z.discriminatedUnion('state', [
  z.strictObject({ ...base, role: z.literal('receiver'), state: z.literal('open'), beacon }),
  z.strictObject({ ...base, role: z.literal('receiver'), state: z.literal('matching'), number }),
  z.strictObject({
    ...base,
    role: z.literal('sender'),
    state: z.literal('choosing'),
    person,
    choices: z.array(number).length(3),
  }),
  z.strictObject({
    ...base,
    role: z.enum(['sender', 'receiver']),
    state: z.literal('ready'),
    person: person.nullable(),
  }),
  z.strictObject({
    ...base,
    role: z.enum(['sender', 'receiver']),
    state: z.literal('paying'),
    person: person.nullable(),
    payment,
    amountCents: z.number().int().positive(),
    currency: z.enum(['USD', 'EUR']),
    letGoAt,
  }),
  z.strictObject({
    ...base,
    role: z.enum(['sender', 'receiver']),
    state: z.literal('closed'),
    reason: z.enum(['left', 'number_mismatch', 'expired']),
  }),
]);
export type MeetingView = z.infer<typeof meetingView>;
export type NearbyPerson = z.infer<typeof person>;

export const meetingReply = z.strictObject({ ok: z.literal(true), now, meeting: meetingView });

/**
 * What a phone says over Bluetooth, as a 128-bit service UUID. Both platforms can advertise and scan
 * one without connecting or pairing.
 *
 * `person` is someone ready to receive and `table` is a bill being split. `echo` repeats the beacon a
 * phone is moving toward, so the other phone can feel it coming. It never identifies the phone.
 */
export type Signal = { readonly kind: 'person' | 'table' | 'echo'; readonly beacon: string };
const PREFIX = '504153';
const KINDS = { person: '49', table: '54', echo: '45' } as const;
export function signalToUuid({ kind, beacon: value }: Signal) {
  const hex = PREFIX + KINDS[kind] + beacon.parse(value);
  return [0, 8, 12, 16, 20]
    .map((at, i, all) => hex.slice(at, all[i + 1]))
    .join('-')
    .toUpperCase();
}
export function uuidToSignal(uuid: string): Signal | null {
  const hex = uuid.replaceAll('-', '').toLowerCase();
  if (hex.length !== 32 || !hex.startsWith(PREFIX)) return null;
  const kind = (['person', 'table', 'echo'] as const).find(
    (name) => KINDS[name] === hex.slice(6, 8)
  );
  return kind ? { kind, beacon: hex.slice(8) } : null;
}
