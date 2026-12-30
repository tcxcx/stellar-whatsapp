import { expect, test } from 'bun:test';
import { type Bill, progressOf } from '@stellar-whatsapp/nearby';
import type { GuestSplit, HostSplit } from '../api';
import {
  canRequest,
  type Effect,
  type Event,
  type Guest,
  type Hosting,
  isWaiting,
  landed,
  radioFor,
  sharesFor,
  START,
  type State,
  step,
} from './machine';

const dinner: Bill = {
  title: 'Mango & Mint',
  currency: 'USD',
  items: [
    { id: 'salmon', name: 'Grilled salmon', quantity: 1, cents: 2100 },
    { id: 'pasta', name: 'Seafood pasta', quantity: 1, cents: 1900 },
    { id: 'lemonade', name: 'Mint lemonade', quantity: 3, cents: 1350 },
  ],
  taxCents: 535,
  tipCents: 0,
  feesCents: 0,
  discountCents: 0,
  totalCents: 5885,
};
type HostSeat = HostSplit['seats'][number];
const seat = (seatId: string, more: Partial<HostSeat> = {}): HostSeat => ({
  seatId,
  name: seatId,
  phoneEnding: '42',
  via: 'nearby',
  isYou: false,
  isNew: false,
  state: 'seated',
  shareCents: null,
  letGoAt: null,
  messageUrl: null,
  ...more,
});
const ana = seat('ana', { via: 'host', isYou: true });
const base = {
  splitId: 'dinner',
  title: dinner.title,
  currency: dinner.currency,
  totalCents: dinner.totalCents,
  createdAt: '2026-12-29T20:00:00.000Z',
};
const table = (seats: HostSeat[], more: Partial<HostSplit> = {}): HostSplit => ({
  ...base,
  role: 'host',
  state: 'gathering',
  bill: dinner,
  mode: null,
  picks: {},
  seats,
  table: { beacon: 'b1', number: 472, inviteUrl: 'https://wa.me/1?text=hi', expiresAt: 9e12 },
  ...more,
});
const asGuest = (more: Partial<GuestSplit> = {}): GuestSplit => ({
  ...base,
  role: 'guest',
  state: 'matching',
  host: { name: 'Ana', phoneEnding: '11' },
  choices: [118, 472, 903],
  seat: null,
  items: [],
  requestId: null,
  ...more,
});
const { messageUrl: _, ...maya } = seat('maya', { isYou: true });

/** Plays events in order. A function gets the state so far, for events that carry the attempt. */
function play(...events: (Event | ((state: State) => Event))[]) {
  let state: State = START;
  const effects: Effect[] = [];
  for (const event of events) {
    const [next, more] = step(state, typeof event === 'function' ? event(state) : event);
    state = next;
    effects.push(...more);
  }
  return { state, effects };
}
const view = (split: HostSplit | GuestSplit) => (state: State) =>
  ({ type: 'view', run: state.run, split }) as const;
const read = (kind: 'ready' | 'check') => (state: State) =>
  ({
    type: 'read',
    run: state.run,
    reading: { kind, bill: dinner, currencyIsKnown: true },
  }) as const;
const shot = (uri: string) => ({ whole: uri, small: `small-${uri}` });
const taken = (uri: string) => (state: State) =>
  ({ type: 'photo', run: state.run, photo: shot(uri) }) as const;
const scanned = [{ type: 'scan' }, { type: 'shoot', from: null }, taken('bill.jpg')] as const;
const opened = (...seats: HostSeat[]) => [...scanned, read('ready'), view(table(seats))] as const;
const commands = (effects: readonly Effect[]) =>
  effects.flatMap((effect) => (effect.do === 'command' ? [effect.command] : []));

test('a bill that adds up opens a table without another tap', () => {
  const { state, effects } = play(...scanned, read('ready'));
  expect(state.at).toBe('opening');
  expect(commands(effects)).toEqual([{ op: 'open', bill: dinner }]);
});

test('a bill that does not add up waits for a person', () => {
  const looked = play(...scanned, read('check'));
  expect(looked.state.at).toBe('checking');
  expect(commands(looked.effects)).toEqual([]);
  const fixed = { ...dinner, title: 'Friday dinner' };
  const { effects } = play(
    ...scanned,
    read('check'),
    { type: 'fix', bill: fixed, currencyIsKnown: true },
    { type: 'accept' }
  );
  expect(commands(effects)).toEqual([{ op: 'open', bill: fixed }]);
});

test('a bill that names no currency waits until a person does', () => {
  const unnamed = (state: State) =>
    ({
      type: 'read',
      run: state.run,
      reading: { kind: 'check', bill: dinner, currencyIsKnown: false },
    }) as const;
  const asked = play(...scanned, unnamed, { type: 'accept' });
  expect(asked.state).toMatchObject({ at: 'checking', currencyIsKnown: false });
  expect(commands(asked.effects)).toEqual([]);
  const euros: Bill = { ...dinner, currency: 'EUR' };
  const { effects } = play(
    ...scanned,
    unnamed,
    { type: 'fix', bill: euros, currencyIsKnown: true },
    { type: 'accept' }
  );
  expect(commands(effects)).toEqual([{ op: 'open', bill: euros }]);
});

test('a photo that says nothing leads back to the camera with the reason', () => {
  const failed = play(...scanned, (state) => ({
    type: 'read',
    run: state.run,
    reading: { kind: 'foreign', currency: 'GBP' },
  }));
  expect(failed.state).toMatchObject({
    at: 'camera',
    problem: { kind: 'foreign', currency: 'GBP' },
  });
});

test('a reading that arrives after the person took another photo is ignored', () => {
  const { state } = play(
    ...scanned,
    { type: 'cancel' },
    { type: 'shoot', from: 'album.jpg' },
    taken('b'),
    () => ({ type: 'read', run: 1, reading: { kind: 'ready', bill: dinner } })
  );
  expect(state).toMatchObject({ at: 'reading', photo: shot('b') });
});

test('the photo is read once it is there, and a photo of an earlier attempt is not', () => {
  const { effects } = play(
    { type: 'scan' },
    { type: 'shoot', from: null },
    { type: 'cancel' },
    () => ({ type: 'photo', run: 1, photo: shot('late.jpg') }),
    { type: 'shoot', from: 'album.jpg' },
    taken('b')
  );
  expect(effects).toEqual([
    { do: 'take', run: 1, from: null },
    { do: 'take', run: 3, from: 'album.jpg' },
    { do: 'read', run: 3, photo: shot('b') },
  ]);
});

test('nothing can be asked for while part of the bill belongs to nobody', () => {
  const picked: Event[] = [
    { type: 'page', page: 'list' },
    { type: 'toggle', itemId: 'salmon', seatId: 'ana' },
    { type: 'toggle', itemId: 'pasta', seatId: 'maya' },
  ];
  const before = play(...opened(ana, seat('maya')), ...picked, { type: 'request' });
  expect(sharesFor(before.state as Hosting).openCents).toBeGreaterThan(0);
  expect(commands(before.effects)).toHaveLength(1);

  const after = play(
    ...opened(ana, seat('maya')),
    ...picked,
    { type: 'shared', itemId: 'lemonade' },
    { type: 'request' },
    { type: 'request' }
  );
  const [, asked, ...rest] = commands(after.effects);
  expect(rest).toEqual([]);
  expect(asked).toMatchObject({
    op: 'request',
    mode: 'items',
    picks: { salmon: ['ana'], pasta: ['maya'], lemonade: ['ana', 'maya'] },
  });
  if (asked?.op !== 'request') throw new Error('Expected a request');
  expect(asked.shares.ana! + asked.shares.maya!).toBe(dinner.totalCents);
});

test('an equal split needs nobody to pick anything', () => {
  const { effects } = play(
    ...opened(ana, seat('maya'), seat('leo')),
    { type: 'toggle', itemId: 'salmon', seatId: 'leo' },
    { type: 'mode', mode: 'equal' },
    { type: 'request' }
  );
  const shares = { ana: 1962, maya: 1962, leo: 1961 };
  expect(commands(effects).at(-1)).toMatchObject({ op: 'request', picks: {}, shares });
});

test('a table for one cannot ask anybody', () => {
  const { state } = play(...opened(ana), { type: 'mode', mode: 'equal' });
  expect(canRequest(state as Hosting)).toBe(false);
});

test('what somebody had is open again when they leave the table', () => {
  const { state } = play(
    ...opened(ana, seat('maya')),
    { type: 'toggle', itemId: 'salmon', seatId: 'ana' },
    { type: 'toggle', itemId: 'pasta', seatId: 'maya' },
    view(table([ana]))
  );
  expect((state as Hosting).picks).toEqual({ salmon: ['ana'], pasta: [] });
});

test('money counts as back once it is confirmed or handed over', () => {
  const split = table(
    [
      { ...ana, shareCents: 1000 },
      seat('maya', { state: 'paid', shareCents: 2000 }),
      seat('leo', { state: 'submitted', shareCents: 1885 }),
      seat('diego', { state: 'cash', shareCents: 1000 }),
      seat('eva', { state: 'seated', shareCents: 0 }),
    ],
    { state: 'requested', mode: 'items' }
  );
  expect(progressOf(split)).toEqual({ askedCents: 4885, backCents: 3000, settled: false });
});

test('a share counts as back when the lava reaches its line, and not before', () => {
  const letGoAt = 1_000_000;
  const split = table(
    [
      ana,
      seat('leo', { state: 'paid', shareCents: 2100, letGoAt }),
      seat('maya', { state: 'paid', shareCents: 1800, letGoAt: letGoAt - 60_000 }),
    ],
    { state: 'requested', mode: 'items' }
  );
  const early = landed(split, letGoAt + 100);
  expect(early.split.seats.map(({ state }) => state)).toEqual(['seated', 'submitted', 'paid']);
  expect(progressOf(early.split)).toEqual({ askedCents: 3900, backCents: 1800, settled: false });
  expect(progressOf(landed(split, early.next!).split).settled).toBe(true);
});

test('a bill leaves the home screen once nobody is waiting for it', () => {
  const asked = [ana, seat('leo', { state: 'asked', shareCents: 2100 })];
  expect(isWaiting(table(asked, { state: 'requested', mode: 'equal' }))).toBe(true);
  expect(isWaiting(table(asked, { state: 'closed', mode: 'equal' }))).toBe(false);
  const waits = (state: HostSeat['state']) =>
    isWaiting(asGuest({ state: 'requested', seat: { ...maya, state } }));
  expect([waits('asked'), waits('submitted'), waits('paid'), waits('cash')]).toEqual([
    true,
    true,
    false,
    false,
  ]);
});

test('leaving the screen does not call off requests that are out', () => {
  const asked = table([ana, seat('maya', { state: 'asked', shareCents: 2000 })], {
    state: 'requested',
    mode: 'equal',
  });
  const { state, effects } = play(...opened(ana, seat('maya')), view(asked), { type: 'cancel' });
  expect(state.at).toBe('home');
  expect(commands(effects)).toHaveLength(1);
});

test('a bill that is discarded before anyone was asked is gone, and later it only stops asking', () => {
  const early = play(...opened(ana, seat('leo')), { type: 'end' });
  expect(commands(early.effects).at(-1)).toEqual({ op: 'close', splitId: 'dinner' });
  const discarded = view(table([ana, seat('leo', { state: 'stopped' })], { state: 'closed' }));
  expect(step(early.state, discarded(early.state))[0].at).toBe('home');

  const asked = [ana, seat('leo', { state: 'asked', shareCents: 2100 })];
  const late = play(
    ...opened(ana, seat('leo')),
    view(table(asked, { state: 'requested', mode: 'equal', table: null })),
    { type: 'end' },
    view(
      table([ana, seat('leo', { state: 'stopped', shareCents: 2100 })], {
        state: 'closed',
        mode: 'equal',
        table: null,
      })
    )
  );
  expect(late.state).toMatchObject({ at: 'hosting', page: 'list', split: { state: 'closed' } });
});

test('a table that opened after the person left is closed again', () => {
  const { effects } = play(...scanned, read('ready'), { type: 'cancel' }, () => ({
    type: 'view',
    run: 1,
    split: table([ana]),
  }));
  expect(commands(effects).at(-1)).toEqual({ op: 'close', splitId: 'dinner' });
});

test('the phone speaks for the table only while people are gathering', () => {
  const { state } = play(...opened(ana));
  expect(radioFor(state, null)).toEqual({ hear: 'echo', say: { kind: 'table', beacon: 'b1' } });
  expect(radioFor(step(state, { type: 'page', page: 'list' })[0], null)).toBeNull();
  expect(radioFor(step(state, { type: 'cancel' })[0], null)).toBeNull();
});

/** Held to a table long enough, or a few steps away from it. */
const feels = (beacon: string, near = true) =>
  ({
    type: 'sense',
    heard: { [beacon]: { dbm: near ? -40 : -75, seenAt: 9_000, closeSince: near ? 1_000 : null } },
    now: 9_000,
  }) as const;
const sat = [feels('b1'), view(asGuest())] as const;
const owing = asGuest({
  state: 'requested',
  choices: null,
  seat: { ...maya, state: 'asked', shareCents: 1962 },
  requestId: 'inv_1',
});

test('holding a phone to a table joins it, from the first screen or from the search', () => {
  const join = [{ op: 'join', beacon: 'b1' }];
  expect(commands(play(feels('b1', false)).effects)).toEqual([]);
  expect(commands(play(feels('b1')).effects)).toEqual(join as never);
  const searching = play({ type: 'scan' }, { type: 'search' });
  expect(searching.state.at).toBe('searching');
  expect(radioFor(searching.state, 'b1')).toEqual({
    hear: 'table',
    say: { kind: 'echo', beacon: 'b1' },
  });
  expect(commands(step(searching.state, feels('b1'))[1])).toEqual(join as never);
  // Someone who is pointing the camera at a bill is opening a table of their own.
  expect(commands(play({ type: 'scan' }, feels('b1')).effects)).toEqual([]);
});

test('a phone that left a table joins it again only after they were apart, or when asked to', () => {
  const left = play(...sat, { type: 'cancel' }).state;
  expect(step(left, feels('b1'))).toEqual([left, []]);
  expect(commands(step(left, feels('b2'))[1])).toHaveLength(1);
  const [apart] = step(left, feels('b1', false));
  expect(commands(step(apart, feels('b1'))[1])).toHaveLength(1);
  const [scanning] = step(left, { type: 'scan' });
  const [searching] = step(scanning, { type: 'search' });
  expect(commands(step(searching, feels('b1'))[1])).toHaveLength(1);
  const closed = asGuest({ state: 'closed', choices: null });
  const wrong = play(...sat, { type: 'answer', number: 118 }, view(closed), { type: 'done' });
  expect(step(wrong.state, feels('b1'))).toEqual([wrong.state, []]);
});

test('matching the number is what seats a guest', () => {
  const { state, effects } = play(...sat, { type: 'answer', number: 472 });
  expect(commands(effects)).toEqual([
    { op: 'join', beacon: 'b1' },
    { op: 'confirm', splitId: 'dinner', number: 472 },
  ]);
  const closed = asGuest({ state: 'closed', choices: null });
  expect(step(state, view(closed)(state))[0]).toMatchObject({ why: 'number_mismatch' });
  const seated = asGuest({ state: 'seated', choices: null, seat: maya });
  expect(step(state, view(seated)(state))[0]).toMatchObject({ at: 'guest', split: seated });
});

test('an answer counts only for the numbers it was given to', () => {
  const { state } = play(...sat, { type: 'answer', number: 903 });
  const [waiting] = step(state, view(asGuest())(state));
  expect(waiting).toMatchObject({ answer: { number: 903 } });
  const [again] = step(state, view(asGuest({ choices: [205, 640, 771] }))(state));
  expect(again).toMatchObject({ at: 'guest', answer: null });
  expect(commands(step(again, { type: 'answer', number: 640 })[1])).toEqual([
    { op: 'confirm', splitId: 'dinner', number: 640 },
  ]);
});

test('a share is approved once, on the approval page', () => {
  const { state, effects } = play(
    ...sat,
    view(owing),
    { type: 'approve', key: 'one' },
    { type: 'approve', key: 'two' },
    ({ run }) => ({ type: 'prepared', run, intentId: 'i1', approvalUrl: 'https://p/approve/i1' })
  );
  expect(effects.filter((effect) => effect.do === 'prepare')).toEqual([
    { do: 'prepare', run: 1, key: 'one', requestId: 'inv_1' },
  ]);
  expect(effects.at(-1)).toMatchObject({ do: 'open_sheet', url: 'https://p/approve/i1' });
  const { run } = state;
  const paid = asGuest({
    ...owing,
    seat: { ...maya, state: 'paid', shareCents: 1962, letGoAt: 5 },
  });
  const [after] = step(state, { type: 'view', run, split: paid });
  expect((after as Guest).payment).toEqual({ kind: 'idle' });
  expect(step(after, { type: 'approve', key: 'three' })[1]).toEqual([]);
});

test('a lost reply reuses its key and a refusal does not', () => {
  const retry = (refused: boolean) =>
    play(
      ...sat,
      view(owing),
      { type: 'approve', key: 'one' },
      ({ run }) => ({ type: 'prepare_failed', run, refused }),
      { type: 'approve', key: 'two' }
    ).effects.at(-1);
  expect(retry(false)).toMatchObject({ key: 'one' });
  expect(retry(true)).toMatchObject({ key: 'two' });
});

test('an approval that was prepared after the guest left is withdrawn', () => {
  const { effects } = play(
    ...sat,
    view(owing),
    { type: 'approve', key: 'one' },
    { type: 'cancel' },
    () => ({ type: 'prepared', run: 1, intentId: 'i1', approvalUrl: 'https://p/approve/i1' })
  );
  expect(effects.at(-1)).toEqual({ do: 'cancel_approval', intentId: 'i1' });
});

test('a typed total opens a table with one line, called what this phone calls it', () => {
  const typed = play(
    ...scanned.slice(0, 1),
    { type: 'type_total', currency: 'USD' },
    { type: 'typed', name: 'Todo' },
    { type: 'total', cents: 4_000, currency: 'USD' },
    { type: 'typed', name: 'Todo' }
  );
  expect(typed.state.at).toBe('opening');
  expect(commands(typed.effects)).toEqual([
    {
      op: 'open',
      bill: expect.objectContaining({
        title: null,
        totalCents: 4_000,
        items: [{ id: 'all', name: 'Todo', quantity: 1, cents: 4_000 }],
      }),
    },
  ]);
});
