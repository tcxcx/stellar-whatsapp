import { expect, test } from 'bun:test';
import { fingerprint } from '../../scripts/bake';
import { layoutDots } from '../dots';
import { FROM, ROW } from './baked';
import { CROSS, dropAt, FILL, lengthOf, levelAt, middleAt, type Pour, ridersOf } from './pour';
import { LANDED, REFORMED } from './scene';
import { HOME } from './shape';

const all = (pour: Pour, seconds: number) =>
  Array.from({ length: pour.drops }, (_, i) => dropAt(pour, seconds, i));
const times = (pour: Pour) =>
  Array.from({ length: Math.round(lengthOf(pour) * 60) + 1 }, (_, i) => i / 60);

test('the pours the app plays came from the solver in this repository', () => {
  // When this fails, run `bun run bake`.
  expect(FROM).toBe(fingerprint());
});

test('every drop leaves the sender and lands on the receiver', () => {
  // The two phones touch at zero. The sender is below it and the receiver above.
  expect(all(CROSS, 0).filter((drop) => drop!.y > 0).length).toBeGreaterThan(CROSS.drops * 0.6);
  expect(all(CROSS, LANDED).every((drop) => drop!.y < 0)).toBe(true);
  expect(all(CROSS, LANDED)).toHaveLength(CROSS.drops);
});

test('the money comes to rest where the receiver was told it would land', () => {
  const middle = middleAt(CROSS, REFORMED);
  expect(Math.abs(middle.x)).toBeLessThan(8);
  expect(Math.abs(middle.y + HOME)).toBeLessThan(16);
});

test('no drop leaves a phone sideways or jumps between frames', () => {
  for (const pour of [CROSS, FILL]) {
    let before = all(pour, 0);
    for (const seconds of times(pour).slice(1)) {
      const now = all(pour, seconds);
      now.forEach((drop, i) => {
        const old = before[i];
        if (!drop || !old) return;
        expect(Math.abs(drop.x)).toBeLessThan(196);
        expect(Math.hypot(drop.x - old.x, drop.y - old.y)).toBeLessThan(40);
      });
      before = now;
    }
  }
});

test('a paid share fills its line from empty to full and never drains', () => {
  let before = levelAt(FILL, 0);
  expect(before).toBe(0);
  for (const seconds of times(FILL)) {
    const level = levelAt(FILL, seconds);
    expect(level).toBeGreaterThanOrEqual(before);
    before = level;
  }
  expect(before).toBeCloseTo(1, 1);
  expect(all(FILL, lengthOf(FILL)).every((drop) => drop === null)).toBe(true);
});

test('lava is swallowed at its line, not on the way', () => {
  for (const seconds of times(FILL)) {
    const now = all(FILL, seconds);
    all(FILL, seconds + 1 / 30).forEach((next, i) => {
      const drop = now[i];
      if (next || !drop) return;
      expect(Math.abs(drop.y - ROW.y)).toBeLessThan(110);
    });
  }
});

test('each dot of an amount rides a drop close to it', () => {
  const { dots } = layoutDots('$1,234.56', 132);
  ridersOf(CROSS, dots, HOME).forEach((rider, i) => {
    const drop = dropAt(CROSS, 0, rider)!;
    expect(Math.hypot(drop.x - dots[i]!.x, drop.y - HOME - dots[i]!.y)).toBeLessThan(24);
  });
});
