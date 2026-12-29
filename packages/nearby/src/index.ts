import { z } from 'zod';

export const MEETING_SECONDS = 60;
/** Joining replaces the broadcast deadline, so there is time to match numbers and type an amount. */
export const JOINED_SECONDS = 180;

const meetingId = z.string().regex(/^nm_[0-9a-f-]{36}$/);
const beacon = z.string().regex(/^[0-9a-f]{24}$/);
const number = z.number().int().min(100).max(999);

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

export const meetingReply = z.strictObject({ ok: z.literal(true), meeting: meetingView });

/**
 * The receiver advertises its beacon as a 128-bit Bluetooth service UUID. Both platforms can
 * advertise and scan one without connecting or pairing.
 */
const PREFIX = '50415349';
export function beaconToUuid(value: string) {
  const hex = PREFIX + beacon.parse(value);
  return [0, 8, 12, 16, 20]
    .map((at, i, all) => hex.slice(at, all[i + 1]))
    .join('-')
    .toUpperCase();
}
export function uuidToBeacon(uuid: string) {
  const hex = uuid.replaceAll('-', '').toLowerCase();
  return hex.length === 32 && hex.startsWith(PREFIX) ? hex.slice(8) : null;
}
