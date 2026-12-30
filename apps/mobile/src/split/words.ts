import type { Bill } from '@stellar-whatsapp/nearby';
import { money } from '../dots';
import type { Pair, Words } from '../words';
import type { ScanProblem, State } from './machine';
import type { HostSeat } from './people';

export function scanProblem({ bill }: Words, problem: ScanProblem): string {
  switch (problem.kind) {
    case 'nothing':
      return bill.noPrices;
    case 'failed':
      return bill.unreadable;
    case 'foreign':
      return bill.foreign(problem.currency);
  }
}

export function refusal({ table: { refused }, failed }: Words, code: string | null) {
  if (code === null) return null;
  return Object.hasOwn(refused, code) ? refused[code as keyof typeof refused] : failed;
}

/** What a person's row says under their name. */
export function seatLine({ table: { seat } }: Words, person: HostSeat): string {
  const { state, via, isNew, messageUrl } = person;
  switch (state) {
    case 'seated':
      return isNew ? seat.new : via === 'contact' ? seat.byNumber : seat.seated;
    case 'asked':
      // Someone who joined nearby has the app open. Everyone else hears of it only on WhatsApp.
      return messageUrl && via !== 'nearby' ? seat.tapToSend : seat.asked;
    case 'paid':
      return isNew ? seat.paidNew : seat.paid;
    case 'submitted':
    case 'cash':
    case 'stopped':
      return seat[state];
  }
}

export const titleOf = ({ bill }: Words, { title }: Pick<Bill, 'title'>) => title ?? bill.unnamed;
/** The title and the line under it, on the phone of someone who was asked for a share. */
export function guestWords({ guest: t, nearby, oneMoment, decimal }: Words, state: State): Pair {
  if (state.at === 'stopped') return t.stopped[state.why];
  if (state.at === 'searching') return t.searching;
  if (state.at !== 'guest') return t.found;
  const { split, answer, payment } = state;
  const { seat, title, currency } = split;
  const host = split.host.name;
  if (split.state === 'matching')
    return answer?.number != null ? [t.checking, oneMoment] : t.join(host);
  const share = money(seat?.shareCents ?? 0, currency, decimal);
  switch (seat?.state) {
    case 'asked':
      return payment.kind === 'failed'
        ? nearby.notReady
        : payment.kind === 'approving'
          ? t.approving(share, host)
          : [t.share(share), (title ? title + '. ' : '') + t.paidBy(host)];
    case 'submitted':
      return t.onItsWay(share, host);
    case 'paid':
      return t.settled(share, host);
    case 'cash':
      return t.settledCash(host);
    case 'stopped':
      return t.notAsked(host);
    default:
      return split.state === 'closed' ? t.closed(host) : t.seated(host, title);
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
