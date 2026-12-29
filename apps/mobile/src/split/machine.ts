/** What this phone is doing about a shared bill. The server's view is the truth once there is one. */
import { type Bill, sharesOf, type SplitCommand } from '@stellar-whatsapp/nearby';
import type { GuestSplit, HostSplit, Split } from '../api';
import { FILL, reachesAt } from '../lava/pour';
import { nearest, type Signals } from '../meeting/closeness';
import type { Radio } from '../radio';
import { type Currency, isComplete, type Reading, typedBill } from './bill';
import type { Photo } from './read';

export type Mode = 'items' | 'equal';
/** Who had each item, by item id. */
export type Picks = Readonly<Record<string, readonly string[]>>;
export type ScanProblem =
  | { readonly kind: 'nothing' | 'failed' }
  | { readonly kind: 'foreign'; readonly currency: string };
export type StopReason = 'number_mismatch' | 'gone' | 'failed';
/** The key survives a failure only when the reply was lost, so trying again cannot pay twice. */
export type Payment =
  | { readonly kind: 'idle' }
  | { readonly kind: 'preparing'; readonly key: string }
  | { readonly kind: 'failed'; readonly key: string | null }
  | {
      readonly kind: 'approving';
      readonly intentId: string;
      readonly approvalUrl: string;
      readonly sheetOpen: boolean;
    };

type Attempt = { readonly run: number };
export type Hosting = {
  readonly at: 'hosting';
  readonly split: HostSplit;
  /** `table` gathers people around the drop. `list` decides who pays what. */
  readonly page: 'table' | 'list';
  readonly mode: Mode;
  readonly picks: Picks;
  /** What the server is being asked to change, so one tap cannot send it twice. */
  readonly doing: SplitCommand['op'] | null;
  /** The code of the last change that failed. */
  readonly failed: string | null;
} & Attempt;
export type Guest = {
  readonly at: 'guest';
  readonly split: GuestSplit;
  /** The table's radio address. Null when this person came through WhatsApp. */
  readonly beacon: string | null;
  readonly answer: { readonly number: number | null } | null;
  readonly payment: Payment;
} & Attempt;
export type State =
  /** `left` is the table this phone was just at. Lying beside it does not join it again. */
  | ({ readonly at: 'home'; readonly left: string | null } & Attempt)
  | ({ readonly at: 'searching' } & Attempt)
  | ({ readonly at: 'camera'; readonly problem: ScanProblem | null } & Attempt)
  /** The photo is null for the moment it takes to be taken. */
  | ({ readonly at: 'reading'; readonly photo: Photo | null } & Attempt)
  | ({ readonly at: 'typing'; readonly cents: number; readonly currency: Currency } & Attempt)
  /** The lines do not add up, or the bill does not name its currency, so a person has to look. */
  | ({
      readonly at: 'checking';
      readonly bill: Bill;
      readonly currencyIsKnown: boolean;
    } & Attempt)
  | ({ readonly at: 'opening'; readonly bill: Bill; readonly failed: boolean } & Attempt)
  | ({ readonly at: 'loading'; readonly splitId: string; readonly failed: boolean } & Attempt)
  | ({ readonly at: 'joining'; readonly beacon: string } & Attempt)
  | Hosting
  | Guest
  | ({ readonly at: 'stopped'; readonly why: StopReason; readonly left: string | null } & Attempt);

export type Event =
  | { readonly type: 'scan' }
  | { readonly type: 'resume'; readonly splitId: string }
  /** `from` is a photo they already have. Without one, the camera takes it. */
  | { readonly type: 'shoot'; readonly from: string | null }
  | { readonly type: 'photo'; readonly run: number; readonly photo: Photo }
  | { readonly type: 'read'; readonly run: number; readonly reading: Reading }
  | { readonly type: 'read_failed'; readonly run: number }
  | { readonly type: 'type_total'; readonly currency: Currency }
  | { readonly type: 'total'; readonly cents: number; readonly currency: Currency }
  | { readonly type: 'fix'; readonly bill: Bill; readonly currencyIsKnown: boolean }
  | { readonly type: 'accept' }
  /** Looks for a friend's table instead of opening one. */
  | { readonly type: 'search' }
  /** The tables this phone can feel. */
  | { readonly type: 'sense'; readonly heard: Signals; readonly now: number }
  | { readonly type: 'answer'; readonly number: number | null }
  | { readonly type: 'view'; readonly run: number; readonly split: Split }
  | { readonly type: 'call_failed'; readonly run: number; readonly code: string }
  | { readonly type: 'page'; readonly page: Hosting['page'] }
  | { readonly type: 'mode'; readonly mode: Mode }
  | { readonly type: 'toggle'; readonly itemId: string; readonly seatId: string }
  /** Everyone had it. Asked twice, nobody did. */
  | { readonly type: 'shared'; readonly itemId: string }
  | { readonly type: 'add'; readonly name: string; readonly phone: string }
  | { readonly type: 'remove' | 'cash'; readonly seatId: string }
  | { readonly type: 'request' }
  /** Nobody can pay their part any more. Before anyone was asked, it forgets the bill. */
  | { readonly type: 'end' }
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
  | { readonly type: 'sheet_closed'; readonly run: number }
  | { readonly type: 'cancel' }
  | { readonly type: 'done' };

export type Effect =
  | { readonly do: 'take'; readonly run: number; readonly from: string | null }
  | { readonly do: 'read'; readonly run: number; readonly photo: Photo }
  | { readonly do: 'command'; readonly run: number; readonly command: SplitCommand }
  | { readonly do: 'load'; readonly run: number; readonly splitId: string }
  | {
      readonly do: 'prepare';
      readonly run: number;
      readonly key: string;
      readonly requestId: string;
    }
  | { readonly do: 'open_sheet'; readonly run: number; readonly url: string }
  | { readonly do: 'cancel_approval'; readonly intentId: string };

type Step = readonly [State, readonly Effect[]];
export const START: State = { at: 'home', run: 0, left: null };
const stay = (state: State): Step => [state, []];
const tableOf = (state: State) =>
  'beacon' in state ? state.beacon : 'left' in state ? state.left : null;
const goHome = (state: State): Step =>
  stay({ at: 'home', run: state.run + 1, left: tableOf(state) });

/** What everyone owes as the list stands. The server works it out again before it asks anyone. */
export const sharesFor = ({ split, mode, picks }: Pick<Hosting, 'split' | 'mode' | 'picks'>) =>
  sharesOf(
    split.bill,
    mode,
    picks,
    split.seats.map(({ seatId }) => seatId)
  );
export const canRequest = (state: Hosting) =>
  state.split.state === 'gathering' &&
  state.split.seats.length > 1 &&
  state.doing === null &&
  sharesFor(state).openCents === 0;

/** What was asked of other people, and how much of it has come back. */
export function progressOf({ seats }: HostSplit) {
  const others = seats.filter(({ via, shareCents }) => via !== 'host' && shareCents);
  const sum = (some: typeof others) =>
    some.reduce((cents, { shareCents }) => cents + shareCents!, 0);
  const back = others.filter(({ state }) => state === 'paid' || state === 'cash');
  return { askedCents: sum(others), backCents: sum(back), settled: back.length === others.length };
}

type HostSeat = HostSplit['seats'][number];
/**
 * The split as a person sees it at a moment. Words never run ahead of the lava, so a share that is
 * still falling is on its way. `next` is when the first of those lands.
 */
export function landed(
  split: HostSplit,
  clock: number
): { readonly split: HostSplit; readonly next: number | null } {
  const lands = ({ letGoAt }: HostSeat) =>
    letGoAt === null ? Number.NEGATIVE_INFINITY : letGoAt + reachesAt(FILL) * 1000;
  const falling = split.seats.map(lands).filter((moment) => moment > clock);
  if (!falling.length) return { split, next: null };
  const seats = split.seats.map((seat): HostSeat =>
    lands(seat) > clock ? { ...seat, state: 'submitted' } : seat
  );
  return { split: { ...split, seats }, next: Math.min(...falling) };
}

/** Whether a bill still waits for somebody. A guest is done with it once their own part is paid. */
export function isWaiting(split: Split) {
  if (split.state === 'closed') return false;
  if (split.role === 'host' || split.state !== 'requested') return true;
  return split.seat?.state === 'asked' || split.seat?.state === 'submitted';
}

/** The split whose changes this phone listens for. */
export const watchedSplit = (state: State): string | null =>
  state.at === 'hosting' || state.at === 'guest'
    ? state.split.splitId
    : state.at === 'loading'
      ? state.splitId
      : null;

/** The radio follows the state, so no way out can leave it running. */
export function radioFor(state: State, toward: string | null): Radio | null {
  if (state.at === 'searching')
    return { hear: 'table', say: toward ? { kind: 'echo', beacon: toward } : null };
  if (state.at === 'hosting' && state.page === 'table' && state.split.table)
    return { hear: 'echo', say: { kind: 'table', beacon: state.split.table.beacon } };
  if (state.at === 'joining') return { hear: 'table', say: { kind: 'echo', beacon: state.beacon } };
  if (state.at === 'guest' && state.split.state === 'matching' && state.beacon)
    return { hear: 'table', say: { kind: 'echo', beacon: state.beacon } };
  return null;
}

const open = (run: number, bill: Bill): Step => [
  { at: 'opening', run, bill, failed: false },
  [{ do: 'command', run, command: { op: 'open', bill } }],
];
const load = (run: number, splitId: string): Step => [
  { at: 'loading', run, splitId, failed: false },
  [{ do: 'load', run, splitId }],
];
const stop = (state: State, why: StopReason): Step =>
  stay({ at: 'stopped', why, run: state.run + 1, left: tableOf(state) });

function change(state: Hosting, command: SplitCommand): Step {
  return state.doing
    ? stay(state)
    : [{ ...state, doing: command.op, failed: null }, [{ do: 'command', run: state.run, command }]];
}

function hosting(state: State, split: HostSplit): Step {
  const before = state.at === 'hosting' ? state : null;
  const wasDiscarded = split.state === 'closed' && split.mode === null;
  if (wasDiscarded) return goHome(state);
  if (split.state !== 'gathering')
    return stay({
      at: 'hosting',
      run: state.run,
      split,
      page: 'list',
      mode: split.mode ?? 'equal',
      picks: split.picks,
      doing: null,
      failed: null,
    });
  const here = new Set(split.seats.map(({ seatId }) => seatId));
  const picks = Object.fromEntries(
    Object.entries(before?.picks ?? split.picks).map(([id, had]) => [
      id,
      had.filter((seatId) => here.has(seatId)),
    ])
  );
  return stay({
    at: 'hosting',
    run: state.run,
    split,
    page: before?.page ?? 'table',
    mode: before?.mode ?? (split.bill.items.length > 1 ? 'items' : 'equal'),
    picks,
    doing: null,
    failed: null,
  });
}

function guest(state: State, split: GuestSplit): Step {
  const before = state.at === 'guest' ? state : null;
  if (split.state === 'closed' && !split.seat)
    return stop(state, before?.answer ? 'number_mismatch' : 'gone');
  const beacon = before?.beacon ?? (state.at === 'joining' ? state.beacon : null);
  // Once the approval is in, the seat says what happened and there is nothing left to approve here.
  const over = split.seat !== null && split.seat.state !== 'asked' && split.seat.state !== 'seated';
  // New numbers mean the last answer was wrong or came too late, so they can pick again.
  const isSame = before?.split.choices?.join() === split.choices?.join();
  return stay({
    at: 'guest',
    run: state.run,
    split,
    beacon,
    answer: split.state === 'matching' && isSame ? (before?.answer ?? null) : null,
    payment: over || !before ? { kind: 'idle' } : before.payment,
  });
}

function follow(state: State, split: Split): Step {
  const watched = watchedSplit(state);
  if (watched !== null && watched !== split.splitId) return stay(state);
  const expected =
    state.at === 'opening' || state.at === 'hosting'
      ? 'host'
      : state.at === 'joining' || state.at === 'guest'
        ? 'guest'
        : state.at === 'loading'
          ? split.role
          : null;
  if (split.role !== expected) return stay(state);
  return split.role === 'host' ? hosting(state, split) : guest(state, split);
}

function cancel(state: State): Step {
  const { run } = state;
  switch (state.at) {
    case 'reading':
      return stay({ at: 'camera', run: run + 1, problem: null });
    case 'typing':
    case 'checking':
      return stay({ at: 'camera', run: run + 1, problem: null });
    case 'opening':
      return state.failed ? stay({ at: 'camera', run: run + 1, problem: null }) : goHome(state);
    case 'hosting':
      // Requests that are out stay out. Leaving the screen is not the same as calling them off.
      return state.page === 'list' && state.split.state === 'gathering'
        ? stay({ ...state, page: 'table' })
        : goHome(state);
    case 'guest':
      return state.payment.kind === 'approving'
        ? [
            { ...state, payment: { kind: 'idle' } },
            [{ do: 'cancel_approval', intentId: state.payment.intentId }],
          ]
        : goHome(state);
    default:
      return goHome(state);
  }
}

function pay(state: Guest, event: Event): Step {
  const { run, payment, split } = state;
  switch (event.type) {
    case 'approve': {
      if (!split.requestId || split.seat?.state !== 'asked') return stay(state);
      if (payment.kind !== 'idle' && payment.kind !== 'failed') return stay(state);
      const key = (payment.kind === 'failed' && payment.key) || event.key;
      return [
        { ...state, payment: { kind: 'preparing', key } },
        [{ do: 'prepare', run, key, requestId: split.requestId }],
      ];
    }
    case 'prepare_failed':
      return payment.kind === 'preparing'
        ? stay({ ...state, payment: { kind: 'failed', key: event.refused ? null : payment.key } })
        : stay(state);
    case 'prepared': {
      const { intentId, approvalUrl } = event;
      return payment.kind === 'preparing'
        ? [
            { ...state, payment: { kind: 'approving', intentId, approvalUrl, sheetOpen: true } },
            [{ do: 'open_sheet', run, url: approvalUrl }],
          ]
        : [state, [{ do: 'cancel_approval', intentId }]];
    }
    case 'reopen':
      return payment.kind === 'approving' && !payment.sheetOpen
        ? [
            { ...state, payment: { ...payment, sheetOpen: true } },
            [{ do: 'open_sheet', run, url: payment.approvalUrl }],
          ]
        : stay(state);
    case 'sheet_closed':
      return payment.kind === 'approving'
        ? stay({ ...state, payment: { ...payment, sheetOpen: false } })
        : stay(state);
    default:
      return stay(state);
  }
}

function host(state: Hosting, event: Event): Step {
  const { split, picks } = state;
  const { splitId } = split;
  const seats = split.seats.map(({ seatId }) => seatId);
  if (event.type === 'cash') return change(state, { op: 'cash', splitId, seatId: event.seatId });
  if (event.type === 'end') return change(state, { op: 'close', splitId });
  if (split.state !== 'gathering') return stay(state);
  switch (event.type) {
    case 'page':
      return stay({ ...state, page: event.page });
    case 'mode':
      return stay({ ...state, mode: event.mode });
    case 'toggle': {
      const had = picks[event.itemId] ?? [];
      const next = had.includes(event.seatId)
        ? had.filter((id) => id !== event.seatId)
        : [...had, event.seatId];
      return stay({ ...state, picks: { ...picks, [event.itemId]: next } });
    }
    case 'shared': {
      const all = seats.every((id) => picks[event.itemId]?.includes(id));
      return stay({ ...state, picks: { ...picks, [event.itemId]: all ? [] : seats } });
    }
    case 'add':
      return change(state, { op: 'add', splitId, name: event.name, phone: event.phone });
    case 'remove':
      return change(state, { op: 'remove', splitId, seatId: event.seatId });
    case 'request': {
      if (!canRequest(state)) return stay(state);
      const { mode } = state;
      const { shares } = sharesFor(state);
      // An equal split has no picks, and old ones would only confuse whoever reads it later.
      const had = mode === 'equal' ? [] : Object.entries(picks);
      return change(state, {
        op: 'request',
        splitId,
        mode,
        picks: Object.fromEntries(had.map(([id, who]) => [id, [...who]])),
        shares: { ...shares },
      });
    }
    default:
      return stay(state);
  }
}

/** Replies carry the attempt they belong to. One that comes back after the person left is stale. */
function late(state: State, event: Event): Step {
  if (event.type === 'prepared')
    return [state, [{ do: 'cancel_approval', intentId: event.intentId }]];
  // Nobody saw this table open, so nobody could close it.
  if (event.type === 'view' && event.split.role === 'host' && event.split.state === 'gathering')
    return event.split.seats.length === 1
      ? [
          state,
          [
            {
              do: 'command',
              run: event.run,
              command: { op: 'close', splitId: event.split.splitId },
            },
          ],
        ]
      : stay(state);
  return stay(state);
}

export function step(state: State, event: Event): Step {
  if ('run' in event && event.run !== state.run) return late(state, event);
  const { run } = state;
  switch (event.type) {
    case 'scan':
      return state.at === 'home' ? stay({ at: 'camera', run, problem: null }) : stay(state);
    case 'resume':
      return state.at === 'home' || state.at === 'loading'
        ? load(run + 1, event.splitId)
        : stay(state);
    case 'shoot':
      return state.at === 'camera'
        ? [
            { at: 'reading', run: run + 1, photo: null },
            [{ do: 'take', run: run + 1, from: event.from }],
          ]
        : stay(state);
    case 'photo':
      return state.at === 'reading' && state.photo === null
        ? [{ ...state, photo: event.photo }, [{ do: 'read', run, photo: event.photo }]]
        : stay(state);
    case 'read': {
      if (state.at !== 'reading') return stay(state);
      const { reading } = event;
      if (reading.kind === 'ready') return open(run, reading.bill);
      if (reading.kind === 'check') {
        const { bill, currencyIsKnown } = reading;
        return stay({ at: 'checking', run, bill, currencyIsKnown });
      }
      return stay({ at: 'camera', run, problem: reading });
    }
    case 'read_failed':
      return state.at === 'reading'
        ? stay({ at: 'camera', run, problem: { kind: 'failed' } })
        : stay(state);
    case 'type_total':
      return state.at === 'camera'
        ? stay({ at: 'typing', run, cents: 0, currency: event.currency })
        : stay(state);
    case 'total':
      return state.at === 'typing'
        ? stay({ ...state, cents: event.cents, currency: event.currency })
        : stay(state);
    case 'fix':
      return state.at === 'checking'
        ? stay({ ...state, bill: event.bill, currencyIsKnown: event.currencyIsKnown })
        : stay(state);
    case 'accept': {
      if (state.at === 'typing' && state.cents > 0)
        return open(run + 1, typedBill('', state.cents, state.currency));
      if (state.at === 'opening' && state.failed) return open(run + 1, state.bill);
      return state.at === 'checking' && state.currencyIsKnown && isComplete(state.bill)
        ? open(run + 1, state.bill)
        : stay(state);
    }
    case 'search':
      return state.at === 'camera' ? stay({ at: 'searching', run }) : stay(state);
    case 'sense': {
      if (state.at !== 'home' && state.at !== 'searching') return stay(state);
      const near = nearest(event.heard, event.now);
      const left = tableOf(state);
      if (near.kind === 'one' && near.beacon !== left)
        return [
          { at: 'joining', run: run + 1, beacon: near.beacon },
          [{ do: 'command', run: run + 1, command: { op: 'join', beacon: near.beacon } }],
        ];
      const isApart = left !== null && event.heard[left]?.closeSince === null;
      return isApart && state.at === 'home' ? stay({ ...state, left: null }) : stay(state);
    }
    case 'answer':
      return state.at === 'guest' && state.split.state === 'matching' && !state.answer
        ? [
            { ...state, answer: { number: event.number } },
            [
              {
                do: 'command',
                run,
                command: {
                  op: 'confirm',
                  splitId: state.split.splitId,
                  number: event.number,
                },
              },
            ],
          ]
        : stay(state);
    case 'view':
      return follow(state, event.split);
    case 'call_failed':
      if (state.at === 'opening' || state.at === 'loading') return stay({ ...state, failed: true });
      if (state.at === 'joining') return stop(state, 'gone');
      if (state.at === 'guest' && state.answer) return stop(state, 'failed');
      return state.at === 'hosting'
        ? stay({ ...state, doing: null, failed: event.code })
        : stay(state);
    case 'cancel':
      return cancel(state);
    case 'done':
      return goHome(state);
    default:
      if (state.at === 'hosting') return host(state, event);
      return state.at === 'guest' ? pay(state, event) : stay(state);
  }
}
