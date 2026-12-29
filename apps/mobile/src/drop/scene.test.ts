import { expect, test } from 'bun:test';
import { layoutDots } from '../dots';
import { BLOBS, blobs, centre, dotAt, DROP_RADIUS, type Frame, opacity } from './scene';
import { WAVE_POINTS, WOBBLE_POINTS } from './shader';

const base: Frame = {
  role: 'sender',
  width: 390,
  height: 844,
  time: 0,
  lean: { x: 0, y: 0 },
  strain: 0,
  cross: 0,
  calm: false,
};
const UP = { x: 0, y: -1 };
const { dots, radius } = layoutDots('$25.00', 146);
const steps = Array.from({ length: 21 }, (_, i) => i / 20);

function isSharp(frame: Frame) {
  const c = centre(frame);
  return dots.every((dot) => {
    const at = dotAt(frame, dot);
    return Math.abs(at.x - c.x - dot.x) < 1e-9 && Math.abs(at.y - c.y - dot.y) < 1e-9;
  });
}

test('the amount stays sharp at every distance and strain until the payment is confirmed', () => {
  for (const pull of steps)
    for (const strain of steps)
      for (const time of [0, 0.7, 13.1])
        for (const lean of [
          { x: 0, y: -pull },
          { x: pull * 0.6, y: pull * 0.8 },
        ])
          expect(isSharp({ ...base, lean, strain, time })).toBe(true);
});

test('the amount loosens while a confirmed payment crosses, then is sharp on the other phone', () => {
  expect(isSharp({ ...base, cross: 0.4 })).toBe(false);
  expect(isSharp({ ...base, role: 'receiver', cross: 0.4 })).toBe(false);
  expect(isSharp({ ...base, role: 'receiver', cross: 1 })).toBe(true);
});

test('no dot jumps between frames', () => {
  for (const role of ['sender', 'receiver'] as const)
    for (const dot of dots)
      for (let i = 1; i <= 240; i++) {
        const before = dotAt({ ...base, role, lean: UP, strain: 1, cross: (i - 1) / 240 }, dot);
        const after = dotAt({ ...base, role, lean: UP, strain: 1, cross: i / 240 }, dot);
        expect(Math.hypot(after.x - before.x, after.y - before.y)).toBeLessThan(24);
      }
});

test('the drop leaves the sender through the top edge and enters the receiver from it', () => {
  const sent = { ...base, cross: 1 };
  expect(centre(sent).y).toBeLessThan(-DROP_RADIUS);
  expect(dots.every((dot) => dotAt(sent, dot).y < -radius)).toBe(true);
  expect(centre({ ...base, role: 'receiver', cross: 0.01 }).y).toBeLessThan(-DROP_RADIUS);
  expect(centre({ ...base, role: 'receiver', cross: 1 }).y).toBeCloseTo(centre(base).y, 6);
});

test('the receiver sees no drop before the payment is confirmed', () => {
  const waiting: Frame = { ...base, role: 'receiver', lean: UP, strain: 1 };
  expect(opacity(waiting)).toBe(0);
  expect(blobs(waiting)[2]).toBe(0);
});

test('reduced motion fades in place', () => {
  for (const role of ['sender', 'receiver'] as const)
    for (const cross of steps) {
      const frame: Frame = { ...base, role, cross, calm: true };
      expect(isSharp(frame)).toBe(true);
      expect(centre(frame).y).toBe(centre({ ...frame, cross: 0 }).y);
    }
  expect(opacity({ ...base, calm: true, cross: 1 })).toBe(0);
  expect(opacity({ ...base, calm: true, role: 'receiver', cross: 1 })).toBe(1);
});

test('the shader always receives seven finite blobs', () => {
  for (const role of ['sender', 'receiver'] as const)
    for (const cross of steps) {
      const values = blobs({
        ...base,
        role,
        cross,
        lean: { x: 0.4, y: -0.5 },
        strain: 0.4,
        time: 3,
      });
      expect(values).toHaveLength(BLOBS * 3);
      expect(values.every(Number.isFinite)).toBe(true);
    }
});

test('the edge swells where a magnet pulls, and at the top once an approval is open', () => {
  const right = blobs({ ...base, lean: { x: 1, y: 0 } });
  expect(right[15]).toBeGreaterThan(base.width);
  const approving = blobs({ ...base, lean: { x: 1, y: 0 }, strain: 1 });
  expect(approving[16]).toBeLessThan(0);
});

test('the longest amount stays inside the drop at the strongest wobble', () => {
  const wide = layoutDots('$1,234.56', 146);
  const reach = Math.max(...wide.dots.map((dot) => Math.hypot(dot.x, dot.y))) + wide.radius;
  expect(reach).toBeLessThan(DROP_RADIUS - 1.5 - WOBBLE_POINTS - WAVE_POINTS);
});
