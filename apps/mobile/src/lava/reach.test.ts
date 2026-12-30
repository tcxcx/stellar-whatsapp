import { expect, test } from 'bun:test';
import type { Nudge } from './feel';
import { beadRadius, joined, nearness, type Reach, restFor, type Role, stepReach } from './reach';
import { HOME, LINKS, type Point } from './shape';

const STILL = { x: 0, y: 0 };
const TOUCHING = { x: 0, y: -1 };
type Moment = { goal?: Point; shove?: Point; nudge?: Nudge };
function replay(moments: readonly Moment[], role: Role = 'sender', from = restFor(role), hz = 60) {
  const frames: Reach[] = [];
  let reach = from;
  for (const { goal = STILL, shove = STILL, nudge } of moments) {
    reach = stepReach(reach, goal, role, nudge ?? null, shove, 1 / hz);
    frames.push(reach);
  }
  return frames;
}
const hold = (moment: Moment, frames: number) => Array.from({ length: frames }, () => moment);
const tip = (reach: Reach) => reach.links[LINKS - 1]!;
const base = (reach: Reach) => reach.links[0]!;
const last = (frames: readonly Reach[]) => frames.at(-1)!;

test('as the other phone comes closer the tip reaches for the edge while the body stays', () => {
  const heights = [0, 0.3, 0.6, 1].map((near) => {
    const reach = last(replay(hold({ goal: { x: 0, y: -near } }, 180)));
    expect(base(reach).y).toBeGreaterThan(HOME * 0.9);
    return tip(reach).y;
  });
  expect(heights).toEqual([...heights].sort((a, b) => b - a));
  expect(heights[0]).toBeCloseTo(HOME, 0);
  expect(heights[3]).toBeLessThan(20);
});

test('the reach arrives quickly and does not bounce for long', () => {
  const frames = replay(hold({ goal: TOUCHING }, 180));
  expect(tip(frames[29]!).y).toBeLessThan(HOME * 0.25);
  const late = frames.slice(120).map((reach) => tip(reach).y);
  expect(Math.max(...late) - Math.min(...late)).toBeLessThan(6);
});

test('a phone that goes away lets the lava fall back home, and coming back pulls it again', () => {
  const held = last(replay(hold({ goal: TOUCHING }, 120)));
  const home = last(replay(hold({}, 180), 'sender', held));
  expect(tip(home).y).toBeCloseTo(HOME, 0);
  const again = last(replay(hold({ goal: TOUCHING }, 120), 'sender', home));
  expect(tip(again).y).toBeCloseTo(tip(held).y, 0);
});

test('moving a phone leaves its lava behind, on both phones, and it catches up', () => {
  const right = { x: 6, y: 0 };
  const sender = replay([...hold({ shove: right }, 12), ...hold({}, 150)]);
  expect(tip(sender[11]!).x).toBeLessThan(-6);
  expect(Math.abs(tip(last(sender)).x)).toBeLessThan(0.5);
  // The receiver sees the sender's space upside down, so left on its glass is positive there.
  const receiver = replay(hold({ shove: right }, 12), 'receiver');
  expect(tip(receiver[11]!).x).toBeGreaterThan(6);
  expect(receiver[11]!.bead.x).toBeLessThan(0);
});

test('a dropped phone does not throw the lava off the screen', () => {
  const frames = replay([...hold({ shove: { x: 400, y: -400 } }, 30), ...hold({}, 120)]);
  for (const reach of frames)
    for (const { x } of reach.links) expect(Math.abs(x)).toBeLessThan(110);
  expect(tip(last(frames)).x).toBeCloseTo(0, 0);
});

test('a yank snaps the tip back past where it was heading', () => {
  const held = last(replay(hold({ goal: { x: 0.7, y: 0 } }, 120)));
  const yank: Moment = { nudge: { kind: 'pullAway', speed: 60 } };
  const frames = replay([yank, ...hold({}, 180)], 'sender', held);
  expect(Math.min(...frames.map((reach) => tip(reach).x))).toBeLessThan(-4);
  expect(tip(last(frames)).x).toBeCloseTo(0, 0);
});

test('a slow phone shows the same motion as a fast one', () => {
  const at = (hz: number) => {
    const frames = replay(hold({ goal: TOUCHING }, hz / 2), 'sender', restFor('sender'), hz);
    return tip(last(frames)).y;
  };
  for (const hz of [30, 60]) expect(Math.abs(at(hz) - at(120))).toBeLessThan(6);
});

test('lava gathers on the waiting phone before they touch, and becomes one body when they do', () => {
  const waiting = restFor('receiver');
  expect(beadRadius(nearness(waiting))).toBe(0);
  const close = last(replay(hold({ goal: { x: 0, y: -0.6 } }, 120), 'receiver'));
  expect(beadRadius(nearness(close))).toBeGreaterThan(30);
  expect(joined(nearness(close))).toBe(0);
  const touching = last(replay(hold({ goal: TOUCHING }, 120), 'receiver'));
  expect(joined(nearness(touching))).toBe(1);
});
