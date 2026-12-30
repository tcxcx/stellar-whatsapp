import { expect, test } from 'bun:test';
import type { Meeting } from '../api';
import {
  type Effect,
  type Event,
  holdFor,
  radioFor,
  START,
  type State,
  step,
  watchedMeeting,
} from './machine';

const now = Date.parse('2026-12-20T00:00:00Z');
const expiresAt = now + 60_000;
const letGoAt = now + 900;
const meetingId = 'nm_00000000-0000-4000-8000-000000000001';
const beacon = '0123456789abcdef01234567';
const person = { name: 'Maya', phoneEnding: '99' };
const base = { meetingId, expiresAt };
type Loose<T> = T extends unknown ? Omit<T, 'meetingId' | 'expiresAt'> : never;
const view = (value: Loose<Meeting>): Meeting => ({ ...base, ...value });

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
const near: Event = { type: 'near', nearest: { kind: 'one', beacon } };
const alone: Event = { type: 'near', nearest: { kind: 'none' } };
const crowd: Event = { type: 'near', nearest: { kind: 'crowd' } };
const seen =
  (meeting: Meeting) =>
  (state: State): Event => ({
    type: 'view',
    run: state.run,
    meeting,
  });
const look: Event[] = [
  { type: 'send', currency: 'USD' },
  { type: 'pick', amount: { cents: 2_500, currency: 'USD' } },
  { type: 'look' },
];
const joined = [...look, near];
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
) =>
  view({
    role,
    state: 'paying',
    person: null,
    payment,
    amountCents: 2_500,
    currency: 'USD',
    letGoAt: payment === 'confirmed' ? letGoAt : null,
  });
const received = [
  { type: 'receive' } as Event,
  seen(view({ role: 'receiver', state: 'open', beacon })),
];
const showing = [...received, seen(view({ role: 'receiver', state: 'matching', number: 222 }))];
const left = (effects: Effect[]) =>
  effects.some((effect) => effect.do === 'command' && effect.command.op === 'leave');

test('the one phone beside this one is joined', () => {
  expect(play([...look, alone]).state.at).toBe('looking');
  const { state, effects } = play(joined);
  expect(state.at).toBe('joining');
  expect(effects).toEqual([{ do: 'command', run: state.run, command: { op: 'join', beacon } }]);
});

test('two close phones ask for space instead of choosing one', () => {
  const { state, effects } = play([...look, crowd]);
  expect(state).toMatchObject({ at: 'looking', crowded: true });
  expect(effects).toEqual([]);
  expect(play([near], state).state.at).toBe('joining');
});

test('lifting a phone to read the number never ends a meeting, on either side', () => {
  for (const before of [choosing, ready, showing]) {
    const { state } = play(before);
    const quiet = [alone, { type: 'tick', now: now + 50_000 } as Event, alone];
    const later = play(quiet, state);
    expect(later.state).toBe(state);
    expect(later.effects).toEqual([]);
  }
});

test('both phones can feel each other from the first moment until the review', () => {
  const says = (events: Parameters<typeof play>[0]) => radioFor(play(events).state, beacon);
  const sender = { hear: 'person', say: { kind: 'echo', beacon } } as const;
  const receiver = { hear: 'echo', say: { kind: 'person', beacon } } as const;
  for (const at of [look, joined, choosing, ready]) expect(says(at)).toEqual(sender);
  for (const at of [received, showing]) expect(says(at)).toEqual(receiver);
  expect(radioFor(play(look).state, null)).toEqual({ hear: 'person', say: null });
  expect(says(approving)).toBeNull();
});

test('at rest the phone feels for a table, and a radio that is off is no trouble there', () => {
  const { state } = play([]);
  expect(radioFor(state, beacon)).toEqual({ hear: 'table', say: { kind: 'echo', beacon } });
  expect(step(state, { type: 'radio', problem: 'off' })).toEqual([state, []]);
});

test('the lava holds on harder with each step the two people take', () => {
  const holds = [look, joined, choosing, ready, approving].map((at) => holdFor(play(at).state));
  expect(holds).toEqual([...holds].sort((a, b) => a - b));
  expect(holds[0]).toBe(0);
  expect(holds.at(-1)).toBe(1);
  const matched = [...showing, seen(view({ role: 'receiver', state: 'ready', person }))];
  expect(holdFor(play(showing).state)).toBeLessThan(1);
  expect(holdFor(play(matched).state)).toBe(1);
});

test('the drops are still linked when the money leaves, on both phones', () => {
  const sent = play([...approving, seen(paying('sender', 'confirmed'))]).state;
  const got = play([...showing, seen(paying('receiver', 'confirmed'))]).state;
  expect([sent.at, got.at]).toEqual(['sent', 'received']);
  expect([holdFor(sent), holdFor(got)]).toEqual([1, 1]);
});

test('both phones keep showing the number they matched', () => {
  expect(play(ready).state).toMatchObject({ at: 'review', number: 222 });
  expect(play(approving).state).toMatchObject({ at: 'approving', number: 222 });
  const matched = play([
    ...showing,
    seen(view({ role: 'receiver', state: 'ready', person })),
  ]).state;
  expect(matched).toMatchObject({ at: 'showing', number: 222, matched: true });
  expect(play([seen(paying('receiver', 'reviewing'))], matched).state).toMatchObject({
    at: 'incoming',
    number: 222,
  });
});

test('closing the sheet proves nothing, and only a confirmed payment is sent', () => {
  const closed = play([...approving, (state) => ({ type: 'sheet_closed', run: state.run })]);
  expect(closed.state).toMatchObject({ at: 'approving', sheetOpen: false });
  expect(play([seen(paying('sender', 'reviewing'))], closed.state).state.at).toBe('approving');
  const submitted = play([seen(paying('sender', 'submitted'))], closed.state).state;
  expect(submitted.at).toBe('settling');
  expect(play([seen(paying('sender', 'confirmed'))], submitted).state).toMatchObject({
    at: 'sent',
    letGoAt,
  });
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

test('an approval that arrives after the sender gave up is cancelled', () => {
  const run = play(ready).state.run;
  const { state, effects } = play([
    ...ready,
    { type: 'approve', key: 'key-one' },
    { type: 'cancel' },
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

test('anyone can close a waiting screen, and that touches no payment', () => {
  const settling = play([...approving, seen(paying('sender', 'submitted'))]).state;
  const reviewing = play([...showing, seen(paying('receiver', 'reviewing'))]).state;
  const approved = play([...showing, seen(paying('receiver', 'submitted'))]).state;
  for (const state of [settling, reviewing, approved]) {
    const [home, effects] = step(state, { type: 'cancel' });
    expect(home.at).toBe('home');
    expect(effects).toEqual([]);
  }
});

test('the receiver has the money only when it is confirmed', () => {
  const waiting = play([...showing, seen(paying('receiver', 'submitted'))]).state;
  expect(waiting).toMatchObject({ at: 'incoming', approved: true });
  expect(watchedMeeting(waiting)).toBe(meetingId);
  expect(play([seen(paying('receiver', 'confirmed'))], waiting).state).toMatchObject({
    at: 'received',
    amount: { cents: 2_500, currency: 'USD' },
    letGoAt,
  });
});

test('an open meeting expires on this phone even if no message arrives', () => {
  const open = [...received, { type: 'tick', now: now + 60_000 } as Event];
  expect(play(open).state).toMatchObject({ at: 'stopped', role: 'receiver', why: 'expired' });
});

test('losing Bluetooth stops a search, and does not interrupt an approval', () => {
  const off: Event = { type: 'radio', problem: 'off' };
  expect(play([...look, off]).state).toMatchObject({ at: 'radio_blocked', problem: 'off' });
  expect(play([...approving, off]).state.at).toBe('approving');
});

test('trying Bluetooth again returns to the same amount, or to receiving', () => {
  const off: Event = { type: 'radio', problem: 'failed' };
  const sending = play([...look, off, { type: 'retry_radio' }]).state;
  expect(sending).toMatchObject({ at: 'looking', amount: { cents: 2_500 } });
  const again = play([...received, off, { type: 'retry_radio' }]);
  expect(again.state.at).toBe('opening');
});

test('the deadline comes from the server and moves when it does', () => {
  const later = now + 180_000;
  const moved = { ...view({ role: 'sender', state: 'ready', person }), expiresAt: later };
  const { state } = play([...ready, seen(moved), { type: 'tick', now: now + 119_500 }]);
  expect(state).toMatchObject({ at: 'review', expiresAt: later });
});

test('a receiver that leaves too late still learns the real result', () => {
  const matched = play([
    ...received,
    seen(view({ role: 'receiver', state: 'ready', person })),
  ]).state;
  const reply = (payment: 'reviewing' | 'confirmed'): Event => ({
    type: 'view',
    run: matched.run,
    meeting: paying('receiver', payment),
  });
  const stopped = play([{ type: 'cancel' }], matched);
  expect(stopped.state.at).toBe('stopped');
  expect(left(stopped.effects)).toBe(true);
  const resumed = step(stopped.state, reply('reviewing'))[0];
  expect(resumed.at).toBe('incoming');
  expect(step(stopped.state, reply('confirmed'))[0].at).toBe('received');
});
