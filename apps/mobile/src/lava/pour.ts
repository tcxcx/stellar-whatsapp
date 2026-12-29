/** Plays back a baked pour. Everything here is a worklet, so the UI thread owns the motion. */
import { BAKED, FINE, FPS, GONE } from './baked';
import type { Point } from './shape';

export type Pour = {
  readonly drops: number;
  readonly frames: number;
  readonly levels: readonly number[];
  readonly at: Int16Array;
};

function unpack(source: (typeof BAKED)[keyof typeof BAKED]): Pour {
  const text = atob(source.data);
  const bytes = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i);
  return {
    drops: source.drops,
    frames: source.frames,
    levels: source.levels,
    at: new Int16Array(bytes.buffer),
  };
}
export const CROSS = unpack(BAKED.cross);
export const FILL = unpack(BAKED.fill);
export const lengthOf = (pour: Pour) => (pour.frames - 1) / FPS;
/** Seconds until the first of it is in the line. */
export const reachesAt = (pour: Pour) => pour.levels.findIndex((level) => level > 0) / FPS;

/** Where drop `i` is, or null once a line has swallowed it. */
export function dropAt(pour: Pour, seconds: number, i: number): Point | null {
  'worklet';
  const last = pour.frames - 1;
  const f = Math.max(0, Math.min(last, seconds * FPS));
  const a = Math.floor(f);
  const b = Math.min(last, a + 1);
  const from = (a * pour.drops + i) * 2;
  const to = (b * pour.drops + i) * 2;
  const x = pour.at[from]!;
  if (x === GONE) return null;
  const y = pour.at[from + 1]!;
  const next = pour.at[to]!;
  // A drop that is about to be swallowed stays where it was, so it does not streak to nowhere.
  if (next === GONE) return { x: x / FINE, y: y / FINE };
  const t = f - a;
  return {
    x: (x + (next - x) * t) / FINE,
    y: (y + (pour.at[to + 1]! - y) * t) / FINE,
  };
}

/** How full the line is, from 0 to 1. */
export function levelAt(pour: Pour, seconds: number) {
  'worklet';
  const f = Math.max(0, Math.min(pour.frames - 1, seconds * FPS));
  const a = Math.floor(f);
  const from = pour.levels[a]!;
  const to = pour.levels[Math.min(pour.frames - 1, a + 1)]!;
  return from + (to - from) * (f - a);
}

/** The drop each dot of an amount rides, chosen where the liquid stands when it lets go. */
export function ridersOf(pour: Pour, dots: readonly Point[], home: number): number[] {
  return dots.map((dot) => {
    let best = Infinity;
    let rider = 0;
    for (let i = 0; i < pour.drops; i++) {
      const p = dropAt(pour, 0, i)!;
      const far = (p.x - dot.x) ** 2 + (p.y - home - dot.y) ** 2;
      if (far < best) {
        best = far;
        rider = i;
      }
    }
    return rider;
  });
}

/** The middle of the liquid, which the amount gathers around once it lands. */
export function middleAt(pour: Pour, seconds: number): Point {
  'worklet';
  let x = 0;
  let y = 0;
  let n = 0;
  // A quarter of the drops give the same middle to within a point.
  for (let i = 0; i < pour.drops; i += 4) {
    const p = dropAt(pour, seconds, i);
    if (!p) continue;
    x += p.x;
    y += p.y;
    n++;
  }
  return n ? { x: x / n, y: y / n } : { x: 0, y: 0 };
}
