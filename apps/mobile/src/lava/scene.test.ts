import { expect, test } from 'bun:test';
import { layoutDots } from '../dots';
import { CROSS, ridersOf } from './pour';
import { restFor, type Role, stepReach } from './reach';
import {
  amountScale,
  dotAt,
  type Frame,
  homeOf,
  LANDED,
  opacity,
  REFORMED,
  scaleOf,
  showsAmount,
} from './scene';
import { HOME, type Point, RADIUS } from './shape';

const { dots, radius } = layoutDots('$25.00', 132);
const riders = ridersOf(CROSS, dots, HOME);
const lean = (role: Role, goal: Point) => {
  let reach = restFor(role);
  for (let i = 0; i < 180; i++) reach = stepReach(reach, goal, role, null, { x: 0, y: 0 }, 1 / 60);
  return reach;
};
const frame = (role: Role, over: Partial<Frame> = {}): Frame => ({
  role,
  time: 0,
  reach: lean(role, { x: 0, y: -1 }),
  since: -1,
  full: 1,
  from: null,
  calm: false,
  ...over,
});
const placed = (at: Frame) => dots.map((dot, i) => dotAt(at, dot, riders[i]!));
const middle = (points: readonly Point[]) => ({
  x: points.reduce((sum, p) => sum + p.x, 0) / points.length,
  y: points.reduce((sum, p) => sum + p.y, 0) / points.length,
});
/** Sharp means every dot sits exactly where the number puts it, at one size. */
function isSharp(at: Frame) {
  const points = placed(at);
  const c = middle(points);
  const m = middle(dots);
  const size = amountScale(at);
  return points.every(
    (p, i) =>
      Math.abs(p.x - c.x - (dots[i]!.x - m.x) * size) < 0.01 &&
      Math.abs(p.y - c.y - (dots[i]!.y - m.y) * size) < 0.01
  );
}
const both: readonly Role[] = ['sender', 'receiver'];

test('the amount stays sharp at every distance until the payment is confirmed', () => {
  for (const goal of [
    { x: 0, y: 0 },
    { x: 0, y: -0.4 },
    { x: 0, y: -1 },
    { x: 0.6, y: 0.8 },
  ])
    for (const time of [0, 0.7, 13.1])
      expect(isSharp(frame('sender', { reach: lean('sender', goal), time }))).toBe(true);
  expect(isSharp(frame('sender', { since: -0.05 }))).toBe(true);
});

test('the amount loosens while the money crosses, then is sharp on the phone that was paid', () => {
  for (const role of both) expect(isSharp(frame(role, { since: 0.4 }))).toBe(false);
  const paid = frame('receiver', { since: REFORMED });
  expect(isSharp(paid)).toBe(true);
  const at = middle(placed(paid));
  expect(Math.abs(at.x)).toBeLessThan(12);
  expect(Math.abs(at.y - HOME)).toBeLessThan(20);
});

test('the phone that is paid shows no amount until the lava brings it', () => {
  const at = (since: number) => showsAmount(frame('receiver', { since }));
  expect([-1, -0.5, -0.01].map(at)).toEqual([false, false, false]);
  expect([0, LANDED, REFORMED].map(at)).toEqual([true, true, true]);
  expect(showsAmount(frame('sender'))).toBe(true);
});

test('two phones held top to top show one amount passing between them', () => {
  for (const since of [0, 0.3, 0.6, 1, 2]) {
    const sent = placed(frame('sender', { since }));
    placed(frame('receiver', { since })).forEach((seen, i) => {
      expect(seen.x).toBeCloseTo(-sent[i]!.x, 6);
      expect(seen.y).toBeCloseTo(-sent[i]!.y, 6);
    });
  }
  const gone = placed(frame('sender', { since: LANDED }));
  expect(gone.every(({ y }) => y < -radius)).toBe(true);
});

test('no dot jumps, including at the moment the money is let go', () => {
  for (const role of both) {
    let before = placed(frame(role, { since: role === 'sender' ? -0.1 : 0 }));
    for (let since = 1 / 60; since < 2.4; since += 1 / 60) {
      const now = placed(frame(role, { since }));
      now.forEach((p, i) =>
        expect(Math.hypot(p.x - before[i]!.x, p.y - before[i]!.y)).toBeLessThan(30)
      );
      before = now;
    }
  }
});

test('reduced motion fades the amount from one phone to the other without moving it', () => {
  for (const role of both)
    for (const since of [-1, 0, 0.2, 0.4, 2]) {
      const at = frame(role, { calm: true, since });
      expect(isSharp(at)).toBe(true);
      expect(middle(placed(at))).toEqual(middle(placed({ ...at, since: -1 })));
    }
  expect(opacity(frame('receiver', { calm: true, since: -1 }))).toBe(0);
  expect(opacity(frame('sender', { calm: true, since: 1 }))).toBe(0);
  expect(opacity(frame('receiver', { calm: true, since: 1 }))).toBe(1);
});

test('the longest amount fits inside the lava, on small and large phones', () => {
  const wide = layoutDots('$1,234.56', 132);
  const reach = Math.max(...wide.dots.map((dot) => Math.hypot(dot.x, dot.y))) + wide.radius;
  expect(reach).toBeLessThan(RADIUS - 6);
  for (const [width, height] of [
    [320, 568],
    [375, 667],
    [393, 852],
    [440, 956],
  ] as const) {
    const home = homeOf(width, height);
    expect(home.x).toBe(width / 2);
    expect(home.y - RADIUS * scaleOf(height)).toBeGreaterThan(40);
  }
});
