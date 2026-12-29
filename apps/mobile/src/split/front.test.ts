import { expect, test } from 'bun:test';
import { RADIUS } from '../lava/shape';
import { type Front, frontFor, isClear, isCovered, isDrop, stepFront, type Want } from './front';

const glass = () => frontFor(194, 844);
function run(front: Front, want: Want, seconds: number, fps = 60) {
  for (let i = 0; i < seconds * fps; i++) front = stepFront(front, want, 1 / fps);
  return front;
}

test('the lava comes in from every edge at once and covers the bill in about two seconds', () => {
  const start = glass();
  expect(isClear(start)).toBe(true);
  const soon = run(start, 'cover', 0.6);
  for (const [i, r] of soon.hole.entries()) expect(r).toBeLessThan(start.rest[i]!);
  expect(isCovered(run(start, 'cover', 1.2))).toBe(false);
  expect(isCovered(run(start, 'cover', 3))).toBe(true);
});

test('a covered bill waits for its answer, then gathers into a round drop', () => {
  const waiting = run(glass(), 'cover', 6);
  expect(waiting.melt).toBe(0);
  const drop = run(waiting, 'gather', 2.2);
  expect(isDrop(drop)).toBe(true);
  for (const r of drop.body) expect(Math.abs(r - RADIUS)).toBeLessThan(RADIUS * 0.12);
});

test('an answer that comes early still lets the lava finish covering the bill', () => {
  const early = run(glass(), 'gather', 1);
  expect(early.melt).toBe(0);
  expect(isDrop(run(early, 'gather', 5))).toBe(true);
});

test('a photo that cannot be read gives the camera back', () => {
  const back = run(run(glass(), 'cover', 6), 'retreat', 2.5);
  expect(isClear(back)).toBe(true);
});

test('a slow phone sees the same lava as a fast one', () => {
  const fast = run(glass(), 'cover', 1, 120);
  const slow = run(glass(), 'cover', 1, 30);
  for (const [i, r] of fast.hole.entries()) expect(Math.abs(r - slow.hole[i]!)).toBeLessThan(4);
});
