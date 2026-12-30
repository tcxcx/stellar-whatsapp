import type { Bill } from '@stellar-whatsapp/nearby';
import type { GuestSplit } from '../api';
import { money } from '../dots';
import type { RadioProblem } from '../radio';
import type { ScanProblem, State, StopReason } from './machine';
import type { HostSeat } from './people';

export function scanProblem(problem: ScanProblem): string {
  switch (problem.kind) {
    case 'nothing':
      return 'We could not find any prices. Move closer, with more light.';
    case 'failed':
      return 'We could not read that photo. Take another, or type the total.';
    case 'foreign':
      return `That bill is in ${problem.currency}. Pasillo splits dollars and euros.`;
  }
}

/** Without Bluetooth, people still join with the code, the link or their phone number. */
export const radioNote: Record<RadioProblem, string> = {
  off: 'Bluetooth is off. Turn it on, or show them the code.',
  denied: 'Pasillo cannot use Bluetooth. Show them the code instead.',
  location_off: 'Location is off, so phones cannot be felt. Show them the code.',
  unsupported: 'This phone cannot feel others nearby. Show them the code.',
  cannot_receive: 'This phone cannot call others over. Show them the code.',
  failed: 'Phones cannot be felt right now. Show them the code.',
};

/** The same, for someone who is looking for a table. */
export const searchNote: Record<RadioProblem, string> = {
  off: 'Bluetooth is off. Turn it on, or ask them for the link.',
  denied: 'Pasillo cannot use Bluetooth. Ask them for the link instead.',
  location_off: 'Location is off, so phones cannot be felt. Ask them for the link.',
  unsupported: 'This phone cannot feel others nearby. Ask them for the link.',
  cannot_receive: 'This phone cannot feel others nearby. Ask them for the link.',
  failed: 'Phones cannot be felt right now. Ask them for the link.',
};

const REFUSED: Readonly<Record<string, string>> = {
  SPLIT_CHANGED: 'Something changed at the table. Look at the list and ask again.',
  ITEMS_OPEN: 'Some of it still needs a person.',
  NOBODY_SEATED: 'Nobody else is at the table yet.',
  TABLE_FULL: 'The table is full.',
  SPLIT_IN_PAYMENT: 'They are paying right now, so this has to wait.',
  WALLET_NOT_LINKED: 'Open your own wallet first.',
  INVALID_REQUEST: 'That phone number does not look right.',
};
export const refusal = (code: string | null) =>
  code && (REFUSED[code] ?? 'That did not work. Check your connection and try again.');

/** What a person's row says under their name. */
export function seatLine({ state, via, isNew, messageUrl }: HostSeat): string {
  switch (state) {
    case 'seated':
      return isNew
        ? 'New to Pasillo'
        : via === 'contact'
          ? 'Added by phone number'
          : 'At the table';
    case 'asked':
      // Someone who joined nearby has the app open. Everyone else hears of it only on WhatsApp.
      return messageUrl && via !== 'nearby' ? 'Tap to send it on WhatsApp' : 'Asked';
    case 'submitted':
      return 'On its way';
    case 'paid':
      return isNew ? 'Paid. New to Pasillo' : 'Paid';
    case 'cash':
      return 'Paid you in cash';
    case 'stopped':
      return 'Did not pay';
  }
}

const stopped: Record<StopReason, readonly [string, string]> = {
  number_mismatch: [
    'Not the same number',
    'Ask them for their code, or to add you by phone number.',
  ],
  gone: ['This table is closed', 'Ask them to open it again.'],
  failed: ['We could not join', 'Check your connection and try again.'],
};
/** What a list calls a bill that nobody named. */
export const titleOf = ({ title }: Pick<Bill, 'title'>) => title ?? 'Shared bill';
const owed = ({ seat, currency }: GuestSplit) => money(seat?.shareCents ?? 0, currency);
/** The title and the line under it, on the phone of someone who was asked for a share. */
export function guestWords(state: State): readonly [string, string] {
  if (state.at === 'stopped') return stopped[state.why];
  if (state.at === 'searching')
    return ['Hold your phone to theirs', 'Top edge to top edge, while they show the table.'];
  if (state.at !== 'guest') return ['Found a table', 'Keep the phones close.'];
  const { split, answer, payment } = state;
  const { host, seat, title } = split;
  if (split.state === 'matching')
    return answer?.number != null
      ? ['Checking the number', 'One moment.']
      : [`Join ${host.name}'s table?`, `Which number is on ${host.name}'s phone?`];
  switch (seat?.state) {
    case 'asked':
      return payment.kind === 'failed'
        ? ['Not ready yet', 'We could not open the review. Nothing was sent. Try again.']
        : payment.kind === 'approving'
          ? ['Waiting for your approval', `${owed(split)} goes to ${host.name} once you approve.`]
          : [
              `Your share is ${owed(split)}`,
              `${title ? title + '. ' : ''}${host.name} paid the bill.`,
            ];
    case 'submitted':
      return ['On its way', `${owed(split)} is on its way to ${host.name}.`];
    case 'paid':
      return ["You're settled", `${owed(split)} went to ${host.name}.`];
    case 'cash':
      return ["You're settled", `${host.name} says you paid in cash.`];
    case 'stopped':
      return ['Nothing to pay', `${host.name} is not asking for this any more.`];
    default:
      return split.state === 'closed'
        ? ['Nothing to pay', `${host.name} closed the table.`]
        : [
            `You're at ${host.name}'s table`,
            `Your share${title ? ' of ' + title : ''} comes here.`,
          ];
  }
}
/** How strongly the lava reaches for the other phone. The money leaves from a drop that is linked. */
export function guestHold(state: State): number {
  if (state.at === 'joining') return 0.4;
  if (state.at !== 'guest') return 0;
  const { split, payment } = state;
  if (split.state === 'matching') return 0.6;
  if (split.seat?.state === 'submitted' || split.seat?.state === 'paid') return 1;
  return payment.kind === 'approving' ? 0.6 : 0;
}
