import { expect, test } from 'bun:test';
import {
  type Feel,
  fuse,
  type Nudge,
  type Point,
  readFrame,
  type Reading,
  REST,
  stepFeel,
} from './feel';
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
type Moment = { reading?: Reading | null; closeness?: number; nudge?: Nudge };

function replay(moments: readonly Moment[], from: Feel = REST) {
  const frames: Feel[] = [];
  let feel = from;
  moments.forEach(({ reading = null, closeness = 0, nudge }, i) => {
    feel = stepFeel(feel, fuse(closeness, reading, home), nudge ?? null, 1 / 60, 1_000 + i * 16.7);
    frames.push(feel);
  });
  return frames;
}
const hold = (moment: Moment, frames: number) => Array.from({ length: frames }, () => moment);
const neckStep = (frames: readonly Feel[]) =>
  Math.max(
    ...frames.map((feel, i) => {
      const before = frames[i - 1] ?? feel;
      const dx = feel.lean.x - before.lean.x;
      return Math.hypot(dx, feel.lean.y - before.lean.y) * FEEL.travel.neck;
    })
  );
const ticks = (frames: readonly Feel[]) =>
  frames.filter((feel, i) => feel.tick.level > (frames[i - 1] ?? feel).tick.level).length;
/** A repeatable stand-in for sensor noise, from -1 to 1. */
const noise = (i: number) =>
  ((Math.sin(i * 12.9898) * 43758.5453) % 1) * 2 - Math.sign(Math.sin(i * 12.9898));

test('without a kit, or while it takes its zero, the lean is Bluetooth alone', () => {
  for (const closeness of [0, 0.4, 1]) {
    expect(fuse(closeness, null, home)).toEqual({ x: 0, y: -closeness });
    expect(fuse(closeness, none, home).y).toBeCloseTo(-closeness, 6);
  }
  expect(readFrame({ ...strong, calibrating: true })).toBeNull();
});

test('a certain position aims the drop, and a vague one falls back to the bearing', () => {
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

test('a source that appears or drops out never snaps the drop', () => {
  const sideways = { reading: strong, closeness: 0.5 };
  const arrives = replay([...hold({ closeness: 0.5 }, 90), ...hold(sideways, 90)]);
  const leaves = replay([...hold(sideways, 90), ...hold({ closeness: 0.5 }, 90)]);
  expect(neckStep(arrives)).toBeLessThan(6);
  expect(neckStep(leaves)).toBeLessThan(6);
  expect(leaves.at(-1)!.lean.x).toBeCloseTo(0, 2);
});

test('sensor noise does not show as jitter', () => {
  const noisy = Array.from({ length: 600 }, (_, i) => ({
    reading: {
      ...strong,
      pull: 0.6 + noise(i) * 0.15,
      approachSpeed: noise(i + 900) * 30,
      spread: 30,
      pos: { x: 360 + noise(i + 300) * 30, y: 304 + noise(i + 600) * 30 },
    },
  }));
  expect(neckStep(replay(noisy).slice(120))).toBeLessThan(0.8);
});

test('approach and hold builds tension with a few ticks, then rests', () => {
  const approach = Array.from({ length: 90 }, (_, i) => ({
    reading: { ...strong, pull: (i / 90) * 0.9, approachSpeed: 20 },
  }));
  const frames = replay([...approach, ...hold({ reading: strong }, 180)]);
  expect(ticks(frames)).toBe(FEEL.ticks.steps.length);
  expect(ticks(frames.slice(120))).toBe(0);
  expect(frames.at(-1)!.lean.x).toBeCloseTo(0.9, 2);
});

test('hovering at a step does not buzz', () => {
  const edge = Array.from({ length: 600 }, (_, i) => ({
    reading: { ...strong, pull: FEEL.ticks.steps[1] + Math.sin(i / 6) * 0.05 },
  }));
  expect(ticks(replay(edge))).toBeLessThanOrEqual(2);
});

test('a yank recoils past rest, wobbles and settles', () => {
  const held = replay(hold({ reading: strong }, 120)).at(-1)!;
  const nudge: Nudge = { kind: 'pullAway', speed: 60 };
  const frames = replay([{ nudge }, ...hold({}, 180)], held);
  expect(Math.min(...frames.map((feel) => feel.lean.x))).toBeLessThan(-0.05);
  expect(Math.max(...frames.map((feel) => Math.abs(feel.wobble)))).toBeGreaterThan(0.4);
  expect(Math.max(...frames.map((feel) => Math.abs(feel.wobble)))).toBeLessThan(1);
  expect(size(frames.at(-1)!.lean)).toBeLessThan(0.01);
  expect(Math.abs(frames.at(-1)!.wobble)).toBeLessThan(0.02);
});

test('a push sends one ripple and does not move the drop', () => {
  const [frame] = replay([{ nudge: { kind: 'push', speed: 60 } }]);
  expect(frame).toMatchObject({ wave: 1, lean: { x: 0, y: 0 } });
  expect(frame!.waveAge).toBeLessThan(0.05);
});

test('a steady drift under 5 µT is ignored', () => {
  const drift = { ...strong, pull: 0.4, strength: 4.7 };
  expect(size(replay(hold({ reading: drift }, 300)).at(-1)!.lean)).toBeLessThan(0.001);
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
