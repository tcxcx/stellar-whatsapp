import { expect, test } from 'bun:test';
import { meetingView, type MeetingView } from '@stellar-whatsapp/nearby';
import { fuse } from '../drop/feel';
import { GUESS } from './closeness';
import {
  type Effect,
  type Event,
  pullFor,
  radioFor,
  START,
  type State,
  step,
  watchedMeeting,
} from './machine';

const now = Date.parse('2026-12-20T00:00:00Z');
const expiresAt = '2026-12-20T00:01:00.000Z';
const meetingId = 'nm_00000000-0000-4000-8000-000000000001';
const beacon = '0123456789abcdef01234567';
const other = 'ffffffffffffffffffffffff';
const person = { name: 'Maya', phoneEnding: '99' };
const base = { meetingId, expiresAt };
type Loose<T> = T extends unknown ? Omit<T, 'meetingId' | 'expiresAt'> : never;
const view = (value: Loose<MeetingView>) => meetingView.parse({ ...base, ...value });
const NEAR = GUESS.closeDbm + 6;
const FAR = GUESS.farDbm - 10;

function play(events: readonly (Event | ((state: State) => Event))[], from: State = START) {
  const effects: Effect[] = [];
  let state = from;
  for (const next of events) {
    const [after, added] = step(state, typeof next === 'function' ? next(state) : next);
    state = after;
    effects.push(...added);
  }
  return { state, effects };
}
const heard = (at: number, rssi = NEAR, who = beacon): Event => ({
  type: 'heard',
  beacon: who,
  rssi,
  now: now + at,
});
const seen =
  (meeting: MeetingView) =>
  (state: State): Event => ({
    type: 'view',
    run: state.run,
    meeting,
  });
const look: Event[] = [
  { type: 'send', currency: 'USD' },
  { type: 'pick', cents: 2_500 },
  { type: 'look' },
];
const joined = [...look, heard(0), heard(700)];
const choosing = [
  ...joined,
  seen(view({ role: 'sender', state: 'choosing', person, choices: [111, 222, 333] })),
];
const ready = [
  ...choosing,
  { type: 'answer', number: 222 } as Event,
  seen(view({ role: 'sender', state: 'ready', person })),
];
const prepared = (state: State): Event => ({
  type: 'prepared',
  run: state.run,
  intentId: 'intent',
  approvalUrl: 'https://wallet.example/approve/intent?token=t',
});
const approving = [...ready, { type: 'approve', key: 'key-one' } as Event, prepared];
const paying = (
  role: 'sender' | 'receiver',
  payment: 'reviewing' | 'submitted' | 'confirmed' | 'stopped'
) => view({ role, state: 'paying', person: null, payment, amountCents: 2_500, currency: 'USD' });
const left = (effects: Effect[]) =>
  effects.some((effect) => effect.do === 'command' && effect.command.op === 'leave');

test('one close phone is joined once it has stayed close', () => {
  expect(play([...look, heard(0), heard(200)]).state.at).toBe('looking');
  const { state, effects } = play(joined);
  expect(state.at).toBe('joining');
  expect(effects).toEqual([{ do: 'command', run: state.run, command: { op: 'join', beacon } }]);
});

test('a distant phone is never joined', () => {
  const far = Array.from({ length: 50 }, (_, i) => heard(i * 200, FAR));
  expect(play([...look, ...far]).state.at).toBe('looking');
});

test('two close phones ask for space instead of choosing one', () => {
  const both = [heard(0), heard(100, NEAR, other), heard(900), heard(950, NEAR, other)];
  const { state, effects } = play([...look, ...both]);
  expect(state).toMatchObject({ at: 'looking', crowded: true });
  expect(effects).toEqual([]);
  const alone = play([heard(4_000), { type: 'tick', now: now + 5_200 }], state);
  expect(alone.state.at).toBe('joining');
});

test('moving apart before the approval leaves the meeting and sends nothing', () => {
  for (const before of [choosing, ready]) {
    const { state, effects } = play([
      ...before,
      ...[1, 2, 3, 4, 5, 6].map((i) => heard(700 + i * 100, FAR - 20)),
    ]);
    expect(state).toMatchObject({ at: 'stopped', why: 'moved_apart' });
    expect(left(effects)).toBe(true);
    expect(effects.some((effect) => effect.do === 'prepare')).toBe(false);
  }
});

test('a brief dip in strength does not end the meeting', () => {
  expect(play([...ready, heard(800, FAR), heard(900), heard(1_000)]).state.at).toBe('review');
});

test('losing the signal counts as moving apart', () => {
  const { state } = play([...ready, { type: 'tick', now: now + 700 + GUESS.lostMs }]);
  expect(state).toMatchObject({ at: 'stopped', why: 'moved_apart' });
});

test('distance no longer matters once the approval sheet is open', () => {
  const { state } = play([...approving, heard(900, -100), { type: 'tick', now: now + 50_000 }]);
  expect(state.at).toBe('approving');
  expect(radioFor(state).mode).toBe('off');
});

test('closing the sheet proves nothing, and only a confirmed payment is sent', () => {
  const closed = play([...approving, (state) => ({ type: 'sheet_closed', run: state.run })]);
  expect(closed.state).toMatchObject({ at: 'approving', sheetOpen: false });
  expect(play([seen(paying('sender', 'reviewing'))], closed.state).state.at).toBe('approving');
  const submitted = play([seen(paying('sender', 'submitted'))], closed.state).state;
  expect(submitted.at).toBe('settling');
  expect(play([{ type: 'cancel' }], submitted).state.at).toBe('settling');
  expect(play([seen(paying('sender', 'confirmed'))], submitted).state.at).toBe('sent');
  expect(play([seen(paying('sender', 'stopped'))], closed.state).state).toMatchObject({
    at: 'stopped',
    why: 'not_approved',
  });
});

test('a retry reuses the key after a lost reply, and takes a new one after a refusal', () => {
  const keysAfter = (refused: boolean) => {
    const { effects } = play([
      ...ready,
      { type: 'approve', key: 'key-one' },
      { type: 'approve', key: 'key-double-tap' },
      (state) => ({ type: 'prepare_failed', run: state.run, refused }),
      { type: 'approve', key: 'key-two' },
    ]);
    return effects.flatMap((effect) => (effect.do === 'prepare' ? [effect.key] : []));
  };
  expect(keysAfter(false)).toEqual(['key-one', 'key-one']);
  expect(keysAfter(true)).toEqual(['key-one', 'key-two']);
});

test('an approval that arrives after the phones moved apart is cancelled', () => {
  const run = play(ready).state.run;
  const { state, effects } = play([
    ...ready,
    { type: 'approve', key: 'key-one' },
    { type: 'tick', now: now + 700 + GUESS.lostMs },
    { type: 'prepared', run, intentId: 'late', approvalUrl: 'https://wallet.example/approve/late' },
  ]);
  expect(state.at).toBe('stopped');
  expect(effects).toContainEqual({ do: 'cancel_approval', intentId: 'late' });
});

test('replies from an earlier attempt are ignored', () => {
  const first = play(joined).state;
  const again = play([{ type: 'cancel' }, ...joined], first).state;
  const stale: Event = {
    type: 'view',
    run: first.run,
    meeting: view({ role: 'sender', state: 'ready', person }),
  };
  const [kept, effects] = step(again, stale);
  expect(kept).toBe(again);
  expect(left([...effects])).toBe(true);
  const wrong = { ...paying('sender', 'confirmed'), meetingId: meetingId.replace(/1$/, '2') };
  const open = play(approving).state;
  expect(play([seen(wrong)], open).state).toEqual(open);
});

test('a wrong number ends the meeting', () => {
  const { state } = play([
    ...choosing,
    { type: 'answer', number: null },
    seen(view({ role: 'sender', state: 'closed', reason: 'number_mismatch' })),
  ]);
  expect(state).toMatchObject({ at: 'stopped', role: 'sender', why: 'number_mismatch' });
});

test('the receiver can stop waiting for a review, but not for an approved payment', () => {
  const open = play([
    { type: 'receive' },
    seen(view({ role: 'receiver', state: 'open', beacon })),
  ]).state;
  const reviewing = play([seen(paying('receiver', 'reviewing'))], open).state;
  const [home, effects] = step(reviewing, { type: 'cancel' });
  expect(home.at).toBe('home');
  expect(effects).toEqual([]);
  const approved = play([seen(paying('receiver', 'submitted'))], open).state;
  expect(step(approved, { type: 'cancel' })[0]).toBe(approved);
});

test('the receiver advertises only while open, and has the money only when it is confirmed', () => {
  const open = play([
    { type: 'receive' },
    seen(view({ role: 'receiver', state: 'open', beacon })),
  ]).state;
  expect(radioFor(open)).toEqual({ mode: 'advertise', beacon });
  const matching = play(
    [seen(view({ role: 'receiver', state: 'matching', number: 222 }))],
    open
  ).state;
  expect(matching).toMatchObject({ at: 'showing', number: 222 });
  expect(radioFor(matching).mode).toBe('off');
  const waiting = play([seen(paying('receiver', 'submitted'))], matching).state;
  expect(waiting).toMatchObject({ at: 'incoming', approved: true });
  expect(watchedMeeting(waiting)).toBe(meetingId);
  expect(play([seen(paying('receiver', 'confirmed'))], waiting).state).toMatchObject({
    at: 'received',
    amount: { cents: 2_500, currency: 'USD' },
  });
});

test('an open meeting expires on this phone even if no message arrives', () => {
  const open = [
    { type: 'receive' } as Event,
    seen(view({ role: 'receiver', state: 'open', beacon })),
    { type: 'tick', now: now + 60_000 } as Event,
  ];
  expect(play(open).state).toMatchObject({ at: 'stopped', role: 'receiver', why: 'expired' });
});

test('losing Bluetooth stops a search, and does not interrupt an approval', () => {
  const off: Event = { type: 'radio', problem: 'off' };
  expect(play([...look, off]).state).toMatchObject({ at: 'radio_blocked', problem: 'off' });
  expect(play([...approving, off]).state.at).toBe('approving');
});

test('a magnet at full pull, with no phone heard, moves the drop and nothing else', () => {
  const looking = play(look).state;
  const full = {
    pull: 1,
    presence: 1,
    toward: { x: 1, y: 0 },
    pos: null,
    spread: 0,
    approachSpeed: 0,
    strength: 900,
    tooClose: true,
  };
  expect(fuse(pullFor(looking), full, { x: 195, y: 304 }).x).toBeCloseTo(1, 6);
  const later = play(
    Array.from({ length: 40 }, (_, i): Event => ({ type: 'tick', now: now + i * 500 })),
    looking
  );
  expect(later.state).toEqual(looking);
  expect(later.effects).toEqual([]);
});

test('trying Bluetooth again returns to the same amount, or to receiving', () => {
  const off: Event = { type: 'radio', problem: 'failed' };
  const sending = play([...look, off, { type: 'retry_radio' }]).state;
  expect(sending).toMatchObject({ at: 'looking', amount: { cents: 2_500 } });
  const open = seen(view({ role: 'receiver', state: 'open', beacon }));
  const again = play([{ type: 'receive' }, open, off, { type: 'retry_radio' }]);
  expect(again.state.at).toBe('opening');
});

test('the deadline comes from the server and moves when it does', () => {
  const later = '2026-12-20T00:03:00.000Z';
  const moved = { ...view({ role: 'sender', state: 'ready', person }), expiresAt: later };
  const { state } = play([
    ...ready,
    seen(moved),
    heard(119_000),
    { type: 'tick', now: now + 119_500 },
  ]);
  expect(state).toMatchObject({ at: 'review', expiresAt: Date.parse(later) });
});

test('a receiver that leaves too late still learns the real result', () => {
  const showing = play([
    { type: 'receive' },
    seen(view({ role: 'receiver', state: 'open', beacon })),
    seen(view({ role: 'receiver', state: 'ready', person })),
  ]).state;
  const reply = (payment: 'reviewing' | 'confirmed'): Event => ({
    type: 'view',
    run: showing.run,
    meeting: paying('receiver', payment),
  });
  const stopped = play([{ type: 'cancel' }], showing);
  expect(stopped.state.at).toBe('stopped');
  expect(left(stopped.effects)).toBe(true);
  const resumed = step(stopped.state, reply('reviewing'))[0];
  expect(resumed.at).toBe('incoming');
  expect(step(stopped.state, reply('confirmed'))[0].at).toBe('received');
});
