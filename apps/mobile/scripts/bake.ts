/** Runs the lava once for every pour the app plays, and writes `src/lava/baked.ts`. */
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { beadOf, HOME, LINKS, type Point, reachOf, slimness, thickness } from '../src/lava/shape';
import { type Box, Fluid, type Pull, SPACING, TICK } from './fluid';

/** Solver units per point. The film's liquid was tuned at this size. */
const UNIT = 1010 / 844 / 1.42;
const FPS = 30;
/** Stored positions are sixteenths of a point. */
const FINE = 16;
const HALF = 195;

/** The canonical row that a share fills. The app moves the liquid to the real one. */
export const ROW = { left: -171, width: 342, y: 560 };

type Pour = {
  readonly n: number;
  readonly frames: readonly Float32Array[];
  readonly levels: number[];
};

/** Every spot inside the stretched drop, on the solver's own lattice. */
function stretched(): Point[] {
  const chain = Array.from({ length: LINKS }, (_, i) => reachOf(i, { x: 0, y: -1 }));
  const slim = slimness(chain[0]!, chain[LINKS - 1]!);
  const inside = ({ x, y }: Point) => {
    for (let i = 0; i <= 60; i++) {
      const u = (i / 60) * (LINKS - 1);
      const k = Math.min(LINKS - 2, Math.floor(u));
      const a = chain[k]!;
      const b = chain[k + 1]!;
      const px = a.x + (b.x - a.x) * (u - k);
      const py = a.y + (b.y - a.y) * (u - k);
      if (Math.hypot(x - px, y - py) < thickness(i / 60, 1, slim) - 6) return true;
    }
    return Math.hypot(x, y) < beadOf(1) - 7 || (Math.abs(x) < 33 && y < 17 && y > -33);
  };
  const spots: Point[] = [];
  const step = SPACING / UNIT;
  for (let j = -40; j <= 60; j++)
    for (let i = -24; i <= 24; i++) {
      const spot = { x: (i + (j & 1) / 2) * step, y: j * step * 0.866 };
      if (inside(spot)) spots.push(spot);
    }
  return spots;
}

type Scene = {
  readonly seconds: number;
  readonly spots: readonly Point[];
  /** Seconds since a drop reached the far phone, or 0 while it has not. */
  readonly pull: (at: {
    x: number;
    y: number;
    stay: number;
    t: number;
    level: number;
    i: number;
  }) => Pull;
  readonly arrived: (y: number) => boolean;
  readonly swallowed?: (at: Point, stay: number, level: number, t: number, i: number) => boolean;
};
function run({ seconds, spots, pull, arrived, swallowed }: Scene): Pour {
  const fluid = new Fluid(spots.map((p) => ({ x: p.x * UNIT, y: p.y * UNIT })));
  const { n } = fluid;
  const stay = new Float32Array(n);
  const frames: Float32Array[] = [];
  const levels: number[] = [];
  let taken = 0;
  let level = 0;
  const steps = Math.round(1 / FPS / TICK);
  for (let f = 0; f <= seconds * FPS; f++) {
    const frame = new Float32Array(n * 2);
    for (let i = 0; i < n; i++) {
      frame[i * 2] = fluid.alive[i] ? fluid.x[i]! / UNIT : NaN;
      frame[i * 2 + 1] = fluid.alive[i] ? fluid.y[i]! / UNIT : NaN;
    }
    frames.push(frame);
    levels.push(level);
    for (let k = 0; k < steps; k++) {
      const t = f / FPS + k * TICK;
      fluid.tick((i) => pull({ x: fluid.x[i]!, y: fluid.y[i]!, stay: stay[i]!, t, level, i }));
      for (let i = 0; i < n; i++) {
        if (!fluid.alive[i]) continue;
        const at = { x: fluid.x[i]! / UNIT, y: fluid.y[i]! / UNIT };
        if (stay[i]! > 0 || arrived(at.y)) stay[i] = stay[i]! + TICK;
        if (swallowed?.(at, stay[i]!, level, t, i)) {
          fluid.alive[i] = 0;
          taken++;
        }
      }
      level += (taken / n - level) * (1 - Math.exp(-TICK * 14));
    }
  }
  return { n, frames, levels };
}

const to = (x: number, y: number, px: number, py: number, force: number, slack: number): Point => {
  const dx = px - x;
  const dy = py - y;
  const e = Math.hypot(dx, dy) || 1;
  const f = (force * (slack ? Math.min(1, e / slack) : 1)) / e;
  return { x: dx * f, y: dy * f };
};
const walls: Box = {
  left: -HALF * UNIT + 8,
  right: HALF * UNIT - 8,
  top: -1000,
  bottom: 844 * UNIT,
};

/** The other phone's magnet takes hold, the home phone lets go, and the body runs through the neck. */
function cross(): Pour {
  const there = { x: 0, y: -(HOME + 6.7) * UNIT };
  const kept = { ...walls, bottom: -7 };
  return run({
    seconds: 2.4,
    spots: stretched(),
    arrived: (y) => y * UNIT < -14,
    pull: ({ x, y, stay, t }) => {
      if (stay > 0.05 && t < 0.4) return { ...to(x, y, 0, -62, 7000, 110), walls };
      if (stay > 0.05) return { ...to(x, y, there.x, there.y, 9000, 120), walls: kept };
      const charge = Math.min(1, t / 0.3) ** 1.2;
      const grip = 5200 * Math.max(0, 1 - Math.max(0, t - 0.12) / 0.4);
      const late = Math.max(0, t - 1.5);
      const near = Math.hypot(x, y);
      const magnet = to(
        x,
        y,
        0,
        -70,
        charge * (3400 + 17000 / (1 + (near / 92) ** 2)) + late * 9000,
        20
      );
      const home = to(x, y, 0, HOME * UNIT, y > 40 ? grip : 0, 70);
      return { x: magnet.x + home.x, y: magnet.y + home.y, walls };
    },
  });
}

/** The same crossing seen from the phone that is owed. The lava runs down into that person's line. */
function fill(): Pour {
  const bend = { x: (ROW.left + 70) * UNIT, y: (ROW.y - 150) * UNIT };
  const inside: Box = { ...walls, top: 6 };
  const linger = (i: number) => 0.06 + ((i * 0.618) % 1) * 0.16;
  const mouth = (level: number) => ({
    x: (ROW.left + 14 + level * (ROW.width - 28)) * UNIT,
    y: ROW.y * UNIT,
  });
  return run({
    seconds: 2.8,
    spots: stretched().map((p) => ({ x: -p.x, y: -p.y })),
    arrived: (y) => y > 12,
    pull: ({ x, y, stay, t, level, i }) => {
      const late = Math.max(0, t - 2);
      if (stay > linger(i)) {
        const m = mouth(level);
        return { ...to(x, y, m.x, m.y, 9500 + late * 9000, 0), walls: inside };
      }
      if (stay > 0) return { ...to(x, y, bend.x, bend.y, 9500, 60), walls: inside };
      const charge = Math.min(1, t / 0.3) ** 1.2;
      const grip = 5200 * Math.max(0, 1 - Math.max(0, t - 0.12) / 0.4);
      const near = Math.hypot(x, y);
      const magnet = to(
        x,
        y,
        0,
        70,
        charge * (3400 + 17000 / (1 + (near / 92) ** 2)) + late * 9000,
        20
      );
      const home = to(x, y, 0, -HOME * UNIT, y < -40 ? grip : 0, 70);
      return { x: magnet.x + home.x, y: magnet.y + home.y, walls };
    },
    swallowed: (at, stay, level, t, i) => {
      const m = mouth(level);
      return (
        stay > linger(i) &&
        Math.hypot(at.x - m.x / UNIT, at.y - m.y / UNIT) < 28 + Math.max(0, t - 2) * 90
      );
    },
  });
}

/** A swallowed drop keeps this value, which no real position can reach. */
const GONE = -32768;
function pack({ n, frames, levels }: Pour) {
  const words = new Int16Array(frames.length * n * 2);
  frames.forEach((frame, f) =>
    frame.forEach((v, k) => {
      words[f * n * 2 + k] = Number.isNaN(v) ? GONE : Math.round(v * FINE);
    })
  );
  return {
    drops: n,
    frames: frames.length,
    levels: levels.map((level) => Math.round(level * 1000) / 1000),
    data: Buffer.from(words.buffer).toString('base64'),
  };
}

/**
 * Identifies the code a bake came from. Two machines round the solver differently, so comparing its
 * output would fail on one of them.
 */
export function fingerprint() {
  const hash = createHash('sha256');
  for (const file of ['bake.ts', 'fluid.ts', '../src/lava/shape.ts'])
    hash.update(readFileSync(join(import.meta.dir, file)));
  return hash.digest('hex').slice(0, 16);
}

function bake() {
  const pours = { cross: pack(cross()), fill: pack(fill()) };
  return `/** Written by scripts/bake.ts from the lava solver. Do not edit it by hand. */
export const FROM = '${fingerprint()}';
export const FPS = ${FPS};
export const FINE = ${FINE};
export const GONE = ${GONE};
export const ROW = ${JSON.stringify(ROW)};
export const BAKED = ${JSON.stringify(pours)};
`;
}

if (import.meta.main) {
  const fresh = bake();
  writeFileSync(join(import.meta.dir, '../src/lava/baked.ts'), fresh);
  console.log(`Wrote ${(fresh.length / 1024).toFixed(0)} KB`);
}
