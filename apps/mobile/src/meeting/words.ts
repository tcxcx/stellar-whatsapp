import { money } from '../dots';
import type { Pair, Words } from '../words';
import type { State } from './machine';

/** The title and the line under it. Each describes only what the server has confirmed. */
export function wordsFor({ nearby: t, home, decimal }: Words, state: State): Pair {
  const amount = 'amount' in state ? state.amount : null;
  const sum = amount ? money(amount.cents, amount.currency, decimal) : '';
  switch (state.at) {
    case 'home':
      return home.title;
    case 'amount':
      return [t.howMuch, ''];
    case 'radio_blocked':
      return t.radio[state.problem];
    case 'looking':
      return state.crowded ? t.crowded : t.looking;
    case 'joining':
      return t.found;
    case 'choosing':
      return t.isThis(state.person);
    case 'review':
      return state.payment.kind === 'failed' ? t.notReady : t.review(sum, state.person);
    case 'approving':
      return state.sheetOpen ? t.approving : t.waiting;
    case 'settling':
      return t.approved;
    case 'sent':
      return t.sent(sum, state.person);
    case 'opening':
      return [t.opening, ''];
    case 'open':
      return t.ready;
    case 'showing':
      return state.matched ? t.matched : t.show;
    case 'incoming':
      return state.approved ? t.theyApproved : t.reviewing(sum);
    case 'received':
      return t.received(sum);
    case 'stopped':
      return [t.nothing[state.role], t.why[state.why]];
  }
}
