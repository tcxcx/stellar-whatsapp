import type { MeetingCommand, MeetingView, NearbyPerson } from '@stellar-whatsapp/nearby';
import { forget, hear, nearest, pullOf, type Signals } from './closeness';
import type { RadioProblem } from './radio-problem';

export type Currency = 'USD' | 'EUR';
export type Amount = { readonly cents: number; readonly currency: Currency };
export type StopReason =
  | 'moved_apart'
  | 'left'
  | 'cancelled'
  | 'number_mismatch'
  | 'expired'
  | 'not_approved'
  | 'failed';

type Attempt = { readonly run: number };
type Joined = Attempt & {
  readonly amount: Amount;
  readonly beacon: string;
  readonly signals: Signals;
  readonly meetingId: string;
  readonly expiresAt: number;
};
export type State =
  | { readonly at: 'home'; readonly run: number }
  | { readonly at: 'amount'; readonly run: number; readonly amount: Amount }
  | ({
      readonly at: 'radio_blocked';
      readonly problem: RadioProblem;
      /** What trying again starts. Null means receiving. */
      readonly retry: Amount | null;
    } & Attempt)
  | ({
      readonly at: 'looking';
      readonly amount: Amount;
      readonly signals: Signals;
      readonly crowded: boolean;
    } & Attempt)
  | ({
      readonly at: 'joining';
      readonly amount: Amount;
      readonly signals: Signals;
      readonly beacon: string;
    } & Attempt)
  | ({
      readonly at: 'choosing';
      readonly person: NearbyPerson;
      readonly choices: readonly number[];
      readonly answered: boolean;
    } & Joined)
  | ({
      readonly at: 'review';
      readonly person: NearbyPerson;
      readonly payment:
        | { readonly kind: 'idle' }
        | { readonly kind: 'preparing'; readonly key: string }
        /** The key survives only when the reply was lost. */
        | { readonly kind: 'failed'; readonly key: string | null };
    } & Joined)
  | ({
      readonly at: 'approving';
      readonly amount: Amount;
      readonly person: NearbyPerson;
      readonly meetingId: string;
      readonly intentId: string;
      readonly approvalUrl: string;
      readonly sheetOpen: boolean;
    } & Attempt)
  | ({
      readonly at: 'settling';
      readonly amount: Amount;
      readonly person: NearbyPerson;
      readonly meetingId: string;
    } & Attempt)
  | ({ readonly at: 'sent'; readonly amount: Amount; readonly person: NearbyPerson } & Attempt)
  | ({ readonly at: 'opening' } & Attempt)
  | ({
      readonly at: 'open';
      readonly meetingId: string;
      readonly beacon: string;
      readonly expiresAt: number;
    } & Attempt)
  | ({
      readonly at: 'showing';
      readonly meetingId: string;
      readonly number: number | null;
      readonly expiresAt: number;
    } & Attempt)
  | ({
      readonly at: 'incoming';
      readonly meetingId: string;
      readonly amount: Amount;
      readonly approved: boolean;
    } & Attempt)
  | ({ readonly at: 'received'; readonly amount: Amount } & Attempt)
  | ({
      readonly at: 'stopped';
      readonly role: 'sender' | 'receiver';
      readonly why: StopReason;
      /** The meeting this phone tried to leave. */
      readonly leaving: string | null;
      /** What a sender still has. */
      readonly amount: Amount | null;
    } & Attempt);

export type Event =
  | { readonly type: 'send'; readonly currency: Currency }
  | { readonly type: 'pick'; readonly cents: number }
  | { readonly type: 'look' }
  | { readonly type: 'receive' }
  | { readonly type: 'heard'; readonly beacon: string; readonly rssi: number; readonly now: number }
  | { readonly type: 'tick'; readonly now: number }
  | { readonly type: 'radio'; readonly problem: RadioProblem }
  | { readonly type: 'view'; readonly run: number; readonly meeting: MeetingView }
  | { readonly type: 'call_failed'; readonly run: number; readonly code: string }
  | { readonly type: 'answer'; readonly number: number | null }
  | { readonly type: 'approve'; readonly key: string }
  | {
      readonly type: 'prepared';
      readonly run: number;
      readonly intentId: string;
      readonly approvalUrl: string;
    }
  /** `refused` means the server answered, and it would replay that answer to the same key. */
  | { readonly type: 'prepare_failed'; readonly run: number; readonly refused: boolean }
  | { readonly type: 'reopen' }
  | { readonly type: 'retry_radio' }
  | { readonly type: 'sheet_closed'; readonly run: number }
  | { readonly type: 'cancel' }
  | { readonly type: 'done' };

export type Effect =
  | { readonly do: 'command'; readonly run: number; readonly command: MeetingCommand }
  | {
      readonly do: 'prepare';
      readonly run: number;
      readonly key: string;
      readonly meetingId: string;
      readonly amount: Amount;
    }
  | { readonly do: 'open_sheet'; readonly run: number; readonly url: string }
  | { readonly do: 'cancel_approval'; readonly intentId: string };

type Step = readonly [State, readonly Effect[]];
export const START: State = { at: 'home', run: 0 };
const stay = (state: State): Step => [state, []];
const leave = (run: number, meetingId: string): Effect => ({
  do: 'command',
  run,
  command: { op: 'leave', meetingId },
});

export function roleOf(state: State): 'sender' | 'receiver' | null {
  switch (state.at) {
    case 'home':
    case 'radio_blocked':
      return null;
    case 'opening':
    case 'open':
    case 'showing':
    case 'incoming':
    case 'received':
      return 'receiver';
    case 'stopped':
      return state.role;
    default:
      return 'sender';
  }
}

export type Radio =
  | { readonly mode: 'off' }
  | { readonly mode: 'scan' }
  | { readonly mode: 'advertise'; readonly beacon: string };
/** The radio follows the state, so no exit path can leave it running. */
export function radioFor(state: State): Radio {
  switch (state.at) {
    case 'looking':
    case 'joining':
    case 'choosing':
    case 'review':
      return { mode: 'scan' };
    case 'open':
      return { mode: 'advertise', beacon: state.beacon };
    default:
      return { mode: 'off' };
  }
}
/** 0 to 1. A sender feels real distance. A receiver only advertises, so its pull follows the state. */
export function pullFor(state: State): number {
  switch (state.at) {
    case 'looking':
      return pullOf(state.signals) * 0.8;
    case 'joining':
    case 'choosing':
    case 'review':
      return pullOf(state.signals, state.beacon);
    case 'open':
      return 0.25;
    case 'showing':
    case 'approving':
    case 'settling':
    case 'incoming':
      return 1;
    default:
      return 0;
  }
}
/** The meeting whose changes this phone listens for. */
export function watchedMeeting(state: State): string | null {
  switch (state.at) {
    case 'choosing':
    case 'review':
    case 'approving':
    case 'settling':
    case 'open':
    case 'showing':
    case 'incoming':
      return state.meetingId;
    default:
      return null;
  }
}

function stop(state: State, why: StopReason, effects: readonly Effect[] = []): Step {
  // A new run number makes every reply still in flight stale.
  const role = roleOf(state) ?? 'sender';
  const amount = role === 'sender' && 'amount' in state ? state.amount : null;
  const left = effects.find((effect) => effect.do === 'command' && effect.command.op === 'leave');
  const leaving = left ? watchedMeeting(state) : null;
  return [{ at: 'stopped', role, why, amount, leaving, run: state.run + 1 }, effects];
}

function sense(state: State, signals: Signals, now: number): Step {
  switch (state.at) {
    case 'looking': {
      const found = nearest(signals, now);
      if (found.kind === 'one')
        return [
          { at: 'joining', run: state.run, amount: state.amount, signals, beacon: found.beacon },
          [{ do: 'command', run: state.run, command: { op: 'join', beacon: found.beacon } }],
        ];
      return stay({ ...state, signals, crowded: found.kind === 'crowd' });
    }
    case 'joining':
      return stay({ ...state, signals });
    case 'choosing':
    case 'review':
      return (signals[state.beacon]?.closeSince ?? null) === null
        ? stop(state, 'moved_apart', [leave(state.run, state.meetingId)])
        : stay({ ...state, signals });
    default:
      return stay(state);
  }
}

function incoming(state: State, meeting: Extract<MeetingView, { state: 'paying' }>): Step {
  const { run } = state;
  const { meetingId, payment } = meeting;
  const amount = { cents: meeting.amountCents, currency: meeting.currency };
  if (payment === 'confirmed') return stay({ at: 'received', run, amount });
  if (payment === 'stopped') return stop(state, 'not_approved');
  return stay({ at: 'incoming', run, meetingId, amount, approved: payment === 'submitted' });
}

function follow(state: State, meeting: MeetingView): Step {
  if (meeting.role !== roleOf(state)) return stay(state);
  const watched = watchedMeeting(state);
  if (watched && watched !== meeting.meetingId) return stay(state);
  if (!watched && state.at !== 'joining' && state.at !== 'opening') return stay(state);
  const { run } = state;
  const { meetingId } = meeting;
  const expiresAt = Date.parse(meeting.expiresAt);

  if (meeting.state === 'closed') return stop(state, meeting.reason);
  if (meeting.role === 'receiver') {
    switch (meeting.state) {
      case 'open':
        return stay({ at: 'open', run, meetingId, beacon: meeting.beacon, expiresAt });
      case 'matching':
        return stay({ at: 'showing', run, meetingId, number: meeting.number, expiresAt });
      case 'ready':
        return stay({ at: 'showing', run, meetingId, number: null, expiresAt });
      case 'paying':
        return incoming(state, meeting);
    }
  }
  if (meeting.state === 'choosing') {
    if (state.at === 'choosing') return stay({ ...state, expiresAt });
    if (state.at !== 'joining') return stay(state);
    const { amount, beacon, signals } = state;
    const { person, choices } = meeting;
    return stay({
      at: 'choosing',
      run,
      meetingId,
      expiresAt,
      amount,
      beacon,
      signals,
      person,
      choices,
      answered: false,
    });
  }
  if (meeting.state === 'ready') {
    if (state.at === 'review') return stay({ ...state, expiresAt });
    if (!meeting.person || (state.at !== 'joining' && state.at !== 'choosing')) return stay(state);
    const { amount, beacon, signals } = state;
    return stay({
      at: 'review',
      run,
      meetingId,
      expiresAt,
      amount,
      beacon,
      signals,
      person: meeting.person,
      payment: { kind: 'idle' },
    });
  }
  if (meeting.state === 'paying' && (state.at === 'approving' || state.at === 'settling')) {
    const { amount, person } = state;
    if (meeting.payment === 'confirmed') return stay({ at: 'sent', run, amount, person });
    if (meeting.payment === 'stopped') return stop(state, 'not_approved');
    if (meeting.payment === 'submitted')
      return stay({ at: 'settling', run, amount, person, meetingId });
  }
  return stay(state);
}

function cancel(state: State): Step {
  switch (state.at) {
    case 'choosing':
    case 'review':
    case 'open':
    case 'showing':
      return stop(state, 'cancelled', [leave(state.run, state.meetingId)]);
    case 'approving':
      // The server decides whether the cancel beat the approval, so the screen waits for it.
      return [state, [{ do: 'cancel_approval', intentId: state.intentId }]];
    case 'settling':
      return stay(state);
    case 'incoming':
      // Only this phone stops waiting. The review belongs to the sender, and may never be signed.
      return stay(state.approved ? state : { at: 'home', run: state.run + 1 });
    default:
      return stay({ at: 'home', run: state.run + 1 });
  }
}

export function step(state: State, event: Event): Step {
  switch (event.type) {
    case 'send':
      return state.at === 'home'
        ? stay({ at: 'amount', run: state.run, amount: { cents: 0, currency: event.currency } })
        : stay(state);
    case 'pick':
      return state.at === 'amount'
        ? stay({ ...state, amount: { ...state.amount, cents: event.cents } })
        : stay(state);
    case 'look':
      return state.at === 'amount' && state.amount.cents > 0
        ? stay({
            at: 'looking',
            run: state.run + 1,
            amount: state.amount,
            signals: {},
            crowded: false,
          })
        : stay(state);
    case 'receive': {
      if (state.at !== 'home') return stay(state);
      const run = state.run + 1;
      return [{ at: 'opening', run }, [{ do: 'command', run, command: { op: 'open' } }]];
    }
    case 'heard':
      return 'signals' in state
        ? sense(state, hear(state.signals, event.beacon, event.rssi, event.now), event.now)
        : stay(state);
    case 'tick':
      if ('expiresAt' in state && event.now >= state.expiresAt)
        return stop(state, 'expired', [leave(state.run, state.meetingId)]);
      return 'signals' in state
        ? sense(state, forget(state.signals, event.now), event.now)
        : stay(state);
    case 'radio': {
      if (radioFor(state).mode === 'off') return stay(state);
      const watched = watchedMeeting(state);
      return [
        {
          at: 'radio_blocked',
          problem: event.problem,
          retry: 'amount' in state ? state.amount : null,
          run: state.run + 1,
        },
        watched ? [leave(state.run, watched)] : [],
      ];
    }
    case 'view':
      if (event.run === state.run) return follow(state, event.meeting);
      // The payment had already started when this phone tried to leave, so its result still matters.
      if (
        state.at === 'stopped' &&
        event.meeting.state === 'paying' &&
        event.meeting.role === 'receiver' &&
        state.leaving === event.meeting.meetingId
      )
        return incoming(state, event.meeting);
      // A join or open that answered after the person gave up would hold the other phone.
      return ['open', 'choosing', 'ready'].includes(event.meeting.state)
        ? [state, [leave(event.run, event.meeting.meetingId)]]
        : stay(state);
    case 'call_failed': {
      if (event.run !== state.run) return stay(state);
      if (state.at === 'joining' || state.at === 'opening')
        return stop(state, event.code === 'MEETING_UNAVAILABLE' ? 'left' : 'failed');
      return state.at === 'choosing' && state.answered
        ? stop(state, 'failed', [leave(state.run, state.meetingId)])
        : stay(state);
    }
    case 'answer':
      return state.at === 'choosing' && !state.answered
        ? [
            { ...state, answered: true },
            [
              {
                do: 'command',
                run: state.run,
                command: { op: 'confirm', meetingId: state.meetingId, number: event.number },
              },
            ],
          ]
        : stay(state);
    case 'approve': {
      if (state.at !== 'review' || state.payment.kind === 'preparing') return stay(state);
      // After a lost reply the first key must be reused, or a second payment could be staged.
      const key = (state.payment.kind === 'failed' && state.payment.key) || event.key;
      const { run, meetingId, amount } = state;
      return [
        { ...state, payment: { kind: 'preparing', key } },
        [{ do: 'prepare', run, key, meetingId, amount }],
      ];
    }
    case 'prepare_failed':
      return state.at === 'review' && event.run === state.run && state.payment.kind === 'preparing'
        ? stay({
            ...state,
            payment: { kind: 'failed', key: event.refused ? null : state.payment.key },
          })
        : stay(state);
    case 'prepared': {
      if (state.at !== 'review' || event.run !== state.run)
        return [state, [{ do: 'cancel_approval', intentId: event.intentId }]];
      const { run, amount, person, meetingId } = state;
      const { intentId, approvalUrl } = event;
      return [
        { at: 'approving', run, amount, person, meetingId, intentId, approvalUrl, sheetOpen: true },
        [{ do: 'open_sheet', run, url: approvalUrl }],
      ];
    }
    case 'retry_radio': {
      if (state.at !== 'radio_blocked') return stay(state);
      const { run, retry: amount } = state;
      return amount
        ? step({ at: 'amount', run, amount }, { type: 'look' })
        : step({ at: 'home', run }, { type: 'receive' });
    }
    case 'reopen':
      return state.at === 'approving' && !state.sheetOpen
        ? [
            { ...state, sheetOpen: true },
            [{ do: 'open_sheet', run: state.run, url: state.approvalUrl }],
          ]
        : stay(state);
    case 'sheet_closed':
      return state.at === 'approving' && event.run === state.run
        ? stay({ ...state, sheetOpen: false })
        : stay(state);
    case 'cancel':
      return cancel(state);
    case 'done':
      return state.at === 'sent' ||
        state.at === 'received' ||
        state.at === 'stopped' ||
        state.at === 'radio_blocked'
        ? stay({ at: 'home', run: state.run + 1 })
        : stay(state);
  }
}
