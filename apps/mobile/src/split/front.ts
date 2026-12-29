/**
 * The scan. Lava creeps in from every edge until the bill is covered, then the sheet pulls together
 * into the drop. Two rims move by angle around the drop's home: the hole in the lava, and its outside.
 */
import type { SkCanvas, SkPaint, SkPath } from '@shopify/react-native-skia';
import { clamp, HOME, RADIUS } from '../lava/shape';

const N = 128;
const TICK = 1 / 120;
/** Share of the way in per second, and how fast the covered sheet gathers. */
const CREEP = 0.48;
const GATHER = 3.1;
const SPREAD = 5.5;
/** Neighbouring parts of a rim share speed, which is what makes it thick. */
const THICK = 0.3;
const TENSION = 26;
/** The lava starts this far outside the glass. */
const OUTSIDE = 34;

export type Front = {
  readonly rest: readonly number[];
  readonly hole: readonly number[];
  readonly body: readonly number[];
  readonly speed: readonly number[];
  readonly age: number;
  readonly spare: number;
  /** 0 while the lava still covers the glass, 1 once it is only the drop. */
  readonly melt: number;
  /** How far the sheet has shrunk, so the print and the folds are carried in with it. */
  readonly shrink: number;
};
/** `cover` closes the hole, `gather` makes the drop, and `retreat` opens the lava onto the camera. */
export type Want = 'cover' | 'gather' | 'retreat';

const angle = (i: number) => {
  'worklet';
  return ((i + 0.5) / N - 0.5) * Math.PI * 2;
};
/** `half` and `bottom` are the edges of the glass in the lava's own points. */
export function frontFor(half: number, bottom: number): Front {
  'worklet';
  const rest: number[] = [];
  for (let i = 0; i < N; i++) {
    const x = Math.cos(angle(i));
    const y = Math.sin(angle(i));
    const across = half / Math.max(Math.abs(x), 1e-6);
    const down = (y > 0 ? bottom - HOME : HOME) / Math.max(Math.abs(y), 1e-6);
    rest.push(Math.min(across, down) + OUTSIDE);
  }
  const speed = rest.map(() => 0);
  return { rest, hole: rest, body: rest, speed, age: 0, spare: 0, melt: 0, shrink: 1 };
}
const sumOf = (radii: readonly number[]) => {
  'worklet';
  let sum = 0;
  for (const r of radii) sum += r;
  return sum;
};
/** The drop as a sheet that has already gathered, so it can swell over the glass and open. */
export function dropFront(half: number, bottom: number): Front {
  'worklet';
  const front = frontFor(half, bottom);
  const hole = front.rest.map(() => 0);
  const body = front.rest.map(() => RADIUS);
  return { ...front, hole, body, melt: 1, shrink: (RADIUS * N) / sumOf(front.rest) };
}

export const isCovered = ({ hole }: Front) => {
  'worklet';
  return hole.every((r) => r < 3);
};
export const isDrop = ({ melt }: Front) => {
  'worklet';
  return melt > 0.975;
};
/** The lava is back outside the glass. Tension keeps it from filling the corners beyond it. */
export const isClear = ({ hole, rest }: Front) => {
  'worklet';
  return hole.every((r, i) => r >= rest[i]! - OUTSIDE + 10);
};

const PUSH = {
  cover: (rest: number, _at: number, age: number) => {
    'worklet';
    return -(rest * CREEP + 40) * Math.min(1, age / 0.3);
  },
  /** The bill is read before it is covered, so nobody should wait for the rest. */
  close: (rest: number) => {
    'worklet';
    return -(rest * CREEP + 40) * 2.6;
  },
  retreat: (rest: number) => {
    'worklet';
    return rest * 1.5 + 60;
  },
  spread: (_rest: number, at: number) => {
    'worklet';
    return at * SPREAD;
  },
  gather: (_rest: number, at: number) => {
    'worklet';
    return (RADIUS - at) * GATHER;
  },
} as const;

export function stepFront(before: Front, want: Want, seconds: number): Front {
  'worklet';
  const { rest } = before;
  const hole = [...before.hole];
  let body = [...before.body];
  const speed = [...before.speed];
  let { age } = before;
  let spare = Math.min(before.spare + seconds, 0.05);
  while (spare >= TICK) {
    spare -= TICK;
    age += TICK;
    const covered = hole.every((r) => r < 3);
    if (want === 'cover' && covered) continue;
    if (want === 'retreat' && body.every((r, i) => r > rest[i]! - 1)) body = [...rest];
    const spreading = want === 'retreat' && body.some((r, i) => r < rest[i]!);
    const gathering = want === 'gather' && covered;
    const rim = gathering || spreading ? body : hole;
    const floor = gathering ? RADIUS : 0;
    const push =
      PUSH[spreading ? 'spread' : gathering ? 'gather' : want === 'gather' ? 'close' : want];
    let mean = 0;
    for (const r of rim) mean += r / N;
    // The smaller the shape, the harder surface tension rounds it.
    const round = 9 * Math.min(1, (120 / (mean - floor * 0.8 + 1)) ** 2);
    for (let i = 0; i < N; i++) {
      const a = (i / N) * Math.PI * 2;
      const ease =
        1 + 0.2 * Math.sin(a * 3 + 0.6 + age * 0.9) + 0.11 * Math.sin(a * 5 - 1.1 - age * 1.3);
      speed[i]! += (push(rest[i]!, rim[i]!, age) * ease - speed[i]!) * TICK * 9;
    }
    for (let i = 0; i < N; i++) {
      const last = (i + N - 1) % N;
      const next = (i + 1) % N;
      speed[i]! += ((speed[last]! + speed[next]!) / 2 - speed[i]!) * THICK;
      const bend = (rim[last]! + rim[next]!) / 2 - rim[i]!;
      const pull = bend * TENSION * (1 + 200 / (rim[i]! + 70)) + (mean - rim[i]!) * round;
      rim[i] = Math.max(floor, Math.min(rest[i]!, rim[i]! + (speed[i]! + pull) * TICK));
    }
  }
  const whole = sumOf(rest);
  const shrink = sumOf(body) / whole;
  const melt = clamp((1 - shrink) / (1 - (RADIUS * N) / whole));
  return { rest, hole, body, speed, age, spare, melt, shrink };
}

function outline(rim: readonly number[], make: () => { moveTo: Move; quadTo: Quad; build: Build }) {
  'worklet';
  const path = make();
  const x = (i: number) => Math.cos(angle(i % N)) * rim[i % N]!;
  const y = (i: number) => HOME + Math.sin(angle(i % N)) * rim[i % N]!;
  path.moveTo((x(N - 1) + x(0)) / 2, (y(N - 1) + y(0)) / 2);
  for (let i = 0; i < N; i++) path.quadTo(x(i), y(i), (x(i) + x(i + 1)) / 2, (y(i) + y(i + 1)) / 2);
  return path.build();
}
type Move = (x: number, y: number) => unknown;
type Quad = (x1: number, y1: number, x2: number, y2: number) => unknown;
type Build = () => SkPath;

/** The sheet as a white shape. `erase` cuts the hole, and `make` starts an empty path. */
export function drawFront(
  canvas: SkCanvas,
  paint: SkPaint,
  erase: SkPaint,
  front: Front,
  make: Parameters<typeof outline>[1]
) {
  'worklet';
  if (front.melt > 0.001) {
    canvas.drawPath(outline(front.body, make), paint);
    return;
  }
  canvas.drawPaint(paint);
  if (!isCovered(front)) canvas.drawPath(outline(front.hole, make), erase);
}
