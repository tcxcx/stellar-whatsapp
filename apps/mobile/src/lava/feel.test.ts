import { expect, test } from 'bun:test';
import { fuse, nextTick, readFrame, type Reading, type Tick } from './feel';
import type { Point } from './shape';
import { FEEL } from './tuning';

const home: Point = { x: 195, y: 304 };
const none: Reading = {
  pull: 0,
  presence: 0,
  toward: { x: 0, y: 0 },
  pos: null,
  spread: 300,
  approachSpeed: 0,
  strength: 0,
  tooClose: false,
};
const strong: Reading = {
  ...none,
  pull: 0.9,
  presence: 1,
  toward: { x: 1, y: 0 },
  strength: 300,
};
const size = ({ x, y }: Point) => Math.hypot(x, y);
const ticks = (pulls: readonly number[]) => {
  let tick: Tick = { level: 0, at: 0 };
  let count = 0;
  pulls.forEach((pull, i) => {
    const next = nextTick(tick, pull, 1_000 + i * 16.7);
    if (next.level > tick.level) count += 1;
    tick = next;
  });
  return count;
};

test('without a kit, or while it takes its zero, the lean is Bluetooth alone', () => {
  for (const closeness of [0, 0.4, 1]) {
    expect(fuse(closeness, null, home)).toEqual({ x: 0, y: -closeness });
    expect(fuse(closeness, none, home).y).toBeCloseTo(-closeness, 6);
  }
  expect(readFrame({ ...strong, calibrating: true })).toBeNull();
});

test('a certain position aims the lava, and a vague one falls back to the bearing', () => {
  const below = { x: home.x, y: home.y + 300 };
  const sure = fuse(0, { ...strong, pos: below, spread: 20 }, home);
  expect(sure.y).toBeGreaterThan(0.8);
  expect(Math.abs(sure.x)).toBeLessThan(0.05);
  const vague = fuse(0, { ...strong, pos: below, spread: 400 }, home);
  expect(vague.x).toBeGreaterThan(0.8);
});

test('the aim turns gradually as spread, presence and position change', () => {
  const walk = (at: (t: number) => Reading) => {
    let before = fuse(0.3, at(0), home);
    for (let i = 1; i <= 400; i++) {
      const next = fuse(0.3, at(i / 400), home);
      expect(size({ x: next.x - before.x, y: next.y - before.y })).toBeLessThan(0.05);
      before = next;
    }
  };
  walk((t) => ({ ...strong, pos: { x: 195, y: 700 }, spread: t * 300 }));
  walk((t) => ({ ...strong, presence: t, pull: 0.9 * t }));
  walk((t) => ({ ...strong, spread: 10, pos: { x: 45 + t * 300, y: 304 } }));
});

test('coming closer ticks a few times, and holding still is silent', () => {
  const approach = Array.from({ length: 90 }, (_, i) => (i / 90) * 0.9);
  const held = Array.from({ length: 180 }, () => 0.9);
  expect(ticks([...approach, ...held])).toBe(FEEL.ticks.steps.length);
});

test('hovering at a step does not buzz', () => {
  const edge = Array.from({ length: 600 }, (_, i) => FEEL.ticks.steps[1] + Math.sin(i / 6) * 0.05);
  expect(ticks(edge)).toBeLessThanOrEqual(2);
});

test('a steady drift under 5 µT is ignored', () => {
  expect(size(fuse(0, { ...strong, pull: 0.4, strength: 4.7 }, home))).toBeLessThan(0.001);
});

test('too close keeps the pull and stops trusting the position', () => {
  const near = { ...strong, tooClose: true, pos: { x: 195, y: 800 }, spread: 5, strength: 2_400 };
  const lean = fuse(0, near, home);
  expect(lean.x).toBeCloseTo(0.9, 6);
  expect(lean.y).toBeCloseTo(0, 6);
});

test('a malformed frame reads as no pull', () => {
  const broken = readFrame({ pull: Number.NaN, presence: '1', toward: null, pos: { x: 1 } })!;
  expect(broken).toMatchObject({ pull: 0, presence: 0, pos: null });
  expect(fuse(0.3, broken, home)).toMatchObject({ x: 0 });
  expect(fuse(0.3, broken, home).y).toBeCloseTo(-0.3, 6);
});
