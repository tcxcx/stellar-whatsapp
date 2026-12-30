import { expect, test } from 'bun:test';
import { forget, GUESS, hear, nearest, pullOf, type Signals, strongest } from './closeness';

const maya = 'a'.repeat(24);
const leo = 'b'.repeat(24);
const NEAR = GUESS.closeDbm + 6;
const FAR = GUESS.farDbm - 10;
const listen = (heard: readonly (readonly [string, number, number])[], from: Signals = {}) =>
  heard.reduce((signals, [who, dbm, at]) => hear(signals, who, dbm, at), from);

test('one close phone counts once it has stayed close', () => {
  const signals = listen([[maya, NEAR, 0]]);
  expect(nearest(signals, 200)).toEqual({ kind: 'none' });
  expect(nearest(signals, 700)).toEqual({ kind: 'one', beacon: maya });
});

test('a distant phone never counts, however long it is there', () => {
  const signals = listen(Array.from({ length: 50 }, (_, i) => [maya, FAR, i * 200] as const));
  expect(nearest(signals, 20_000)).toEqual({ kind: 'none' });
});

test('two close phones are a crowd until one goes quiet', () => {
  const both = listen([
    [maya, NEAR, 0],
    [leo, NEAR, 100],
  ]);
  expect(nearest(both, 900)).toEqual({ kind: 'crowd' });
  const later = forget(listen([[maya, NEAR, 4_500]], both), 4_600);
  expect(nearest(later, 4_600)).toEqual({ kind: 'one', beacon: maya });
});

test('a single weak reading does not undo closeness', () => {
  const signals = listen([
    [maya, NEAR, 0],
    [maya, NEAR, 500],
    [maya, FAR, 700],
  ]);
  expect(nearest(signals, 800)).toEqual({ kind: 'one', beacon: maya });
});

test('a reading that could not be taken changes nothing', () => {
  const signals = listen([[maya, NEAR, 0]]);
  expect(hear(signals, maya, 127, 100)).toBe(signals);
});

test('the pull grows as a phone comes closer and is gone when it is', () => {
  const pulls = [-95, -82, -70, -60, -48, -30].map((dbm) => pullOf(listen([[maya, dbm, 0]]), maya));
  expect(pulls).toEqual([...pulls].sort((a, b) => a - b));
  expect(pulls[0]).toBe(0);
  expect(pulls.at(-1)).toBe(1);
  expect(pullOf(forget(listen([[maya, NEAR, 0]]), GUESS.lostMs), maya)).toBe(0);
  expect(pullOf({}, null)).toBe(0);
});

test('the lava leans toward the strongest phone', () => {
  expect(strongest({})).toBeNull();
  expect(
    strongest(
      listen([
        [maya, -70, 0],
        [leo, -60, 0],
      ])
    )
  ).toBe(leo);
});
