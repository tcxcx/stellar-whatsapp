import { expect, test } from 'bun:test';
import { RADIUS } from '../lava/shape';
import {
  dropFront,
  type Front,
  frontFor,
  isClear,
  isCovered,
  isDrop,
  stepFront,
  type Want,
} from './front';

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

test('an answer that comes early hurries the lava, and it still covers the bill first', () => {
  let front = run(glass(), 'cover', 0.4);
  while (front.melt === 0) {
    const next = stepFront(front, 'gather', 1 / 60);
    if (next.melt > 0) expect(isCovered(front)).toBe(true);
    front = next;
  }
  expect(isDrop(run(front, 'gather', 1.6))).toBe(true);
});

test('the drop swells until it covers the glass, and only then opens onto the camera', () => {
  let front = dropFront(194, 844);
  expect(isDrop(front)).toBe(true);
  let reached = front.shrink;
  let seconds = 0;
  while (front.melt > 0) {
    front = stepFront(front, 'retreat', 1 / 60);
    expect(front.shrink).toBeGreaterThanOrEqual(reached);
    if (front.melt > 0) expect(isCovered(front)).toBe(true);
    reached = front.shrink;
    seconds += 1 / 60;
  }
  expect(seconds).toBeLessThan(0.8);
  expect(isClear(run(front, 'retreat', 1.2))).toBe(true);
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
