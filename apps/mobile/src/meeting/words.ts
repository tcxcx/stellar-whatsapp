import type { NearbyPerson } from '@stellar-whatsapp/nearby';
import { money } from '../dots';
import type { State } from './machine';
import type { RadioProblem } from '../radio-problem';

export const nameOf = (person: NearbyPerson) =>
  person.name ?? `the phone ending ${person.phoneEnding}`;

const blocked: Record<RadioProblem, readonly [string, string]> = {
  off: ['Turn on Bluetooth', 'Pasillo needs it to find the phone beside yours.'],
  denied: [
    'Allow Bluetooth',
    'Pasillo needs it to find the phone beside yours. Allow it in Settings.',
  ],
  location_off: [
    'Turn on location',
    'This version of Android needs it on to find phones nearby. Pasillo does not read where you are.',
  ],
  failed: ['Bluetooth did not start', 'Nothing was sent. Try again in a moment.'],
  cannot_receive: [
    'This phone cannot receive this way',
    'It can still send to someone beside you. To receive, share your number in WhatsApp.',
  ],
  unsupported: [
    'This phone cannot do this',
    'It has no Bluetooth that Pasillo can use. You can still send from WhatsApp.',
  ],
};

function stopped(state: Extract<State, { at: 'stopped' }>): readonly [string, string] {
  const title = state.role === 'sender' ? 'Nothing was sent' : 'Nothing was received';
  switch (state.why) {
    case 'number_mismatch':
      return [title, 'The numbers did not match, so this may not be the person beside you.'];
    case 'expired':
      return [title, 'Time ran out. You can start again.'];
    case 'left':
      return [title, 'The other phone stopped.'];
    case 'cancelled':
      return [title, 'You stopped.'];
    case 'not_approved':
      return [title, 'The payment was not approved.'];
    case 'failed':
      return [title, 'We could not connect the phones. Check your connection and try again.'];
  }
}

/** While the money crosses. The payment is confirmed, and the words for that wait for the lava. */
export const crossingWords = {
  sender: ['There it goes', ''],
  receiver: ['Here it comes', ''],
} as const satisfies Record<string, readonly [string, string]>;

/** The title and the line under it. Each describes only what the server has confirmed. */
export function wordsFor(state: State): readonly [string, string] {
  switch (state.at) {
    case 'home':
      return ['Hold two phones together', 'Money passes between them.'];
    case 'amount':
      return ['How much?', ''];
    case 'radio_blocked':
      return blocked[state.problem];
    case 'looking':
      return state.crowded
        ? ['Too many phones are close', 'Move away from the others to continue.']
        : ['Bring the phones together', 'Top edge to top edge. They choose Receive.'];
    case 'joining':
      return ['Found a phone', 'Keep the phones together.'];
    case 'choosing':
      return [`Is this ${nameOf(state.person)}?`, 'Which number is on their phone?'];
    case 'review':
      return state.payment.kind === 'failed'
        ? ['Not ready yet', 'We could not open the review. Nothing was sent. Try again.']
        : [
            `Send ${money(state.amount.cents, state.amount.currency)} to ${nameOf(state.person)}?`,
            state.person.name
              ? `Phone ending ${state.person.phoneEnding}. You approve it next.`
              : 'You approve on the next screen.',
          ];
    case 'approving':
      return state.sheetOpen
        ? ['Approve to send', 'Nothing has been sent yet.']
        : ['Waiting for your approval', 'If you approved, this will update by itself.'];
    case 'settling':
      return ['Approved', 'Waiting for the payment to be confirmed. You can close this.'];
    case 'sent':
      return [
        `Sent ${money(state.amount.cents, state.amount.currency)}`,
        `To ${nameOf(state.person)}. You can move apart.`,
      ];
    case 'opening':
      return ['Getting ready', ''];
    case 'open':
      return ['Ready to receive', 'Phones beside you can see this for a minute.'];
    case 'showing':
      return state.matched
        ? ['Same number on both', 'They are reviewing. Nothing is sent yet.']
        : ['Show them this number', 'They choose it on their phone.'];
    case 'incoming':
      return state.approved
        ? ['They approved', 'Waiting for the payment to be confirmed. You can close this.']
        : [
            `They are reviewing ${money(state.amount.cents, state.amount.currency)}`,
            'Nothing has been sent yet.',
          ];
    case 'received':
      return [
        `You received ${money(state.amount.cents, state.amount.currency)}`,
        'You can move apart.',
      ];
    case 'stopped':
      return stopped(state);
  }
}
