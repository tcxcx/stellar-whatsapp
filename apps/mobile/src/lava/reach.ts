/** The liquid before it is let go: a chain of masses on springs that leans toward the other phone. */
import type { Nudge } from './feel';
import { beadOf, clamp, HOME, LINKS, type Point, reachOf } from './shape';
import { FEEL } from './tuning';

export type Link = { x: number; y: number; vx: number; vy: number };
export type Reach = {
  /** The pull after smoothing. Its length is how near the other phone feels, 0 to 1. */
  readonly pull: Point;
  readonly links: readonly Link[];
  /** Lava gathered on the glass nearest the other phone. */
  readonly bead: Link;
};
export type Role = 'sender' | 'receiver';

/** Points from the edge to a bead that is still on the other phone. */
const APART = 300;
const rest = (x: number, y: number): Link => ({ x, y, vx: 0, vy: 0 });
export const restFor = (role: Role): Reach => ({
  pull: { x: 0, y: 0 },
  links: Array.from({ length: LINKS }, () => rest(0, HOME)),
  bead: rest(0, role === 'sender' ? -APART : 0),
});

export const nearness = ({ pull }: Reach) => {
  'worklet';
  return clamp(Math.sqrt(pull.x * pull.x + pull.y * pull.y));
};

const clampTo = (value: number, most: number) => {
  'worklet';
  return Math.max(-most, Math.min(most, value));
};

/** Semi-implicit steps this short keep the springs stable at any frame rate a phone can drop to. */
const STEP = 1 / 240;
const LONGEST = 1 / 15;

/** The far end is softest, so it trails, stretches and rings while the base stays put. */
export function stepReach(
  before: Reach,
  goal: Point,
  role: Role,
  nudge: Nudge | null,
  /** How the phone itself is being moved, in m/s² with x right and y up. */
  shove: Point,
  seconds: number
): Reach {
  'worklet';
  const elapsed = Math.min(seconds, LONGEST);
  const count = Math.max(1, Math.ceil(elapsed / STEP));
  const dt = elapsed / count;
  const blend = 1 - Math.exp(-elapsed / FEEL.smoothing);
  const pull = {
    x: before.pull.x + (goal.x - before.pull.x) * blend,
    y: before.pull.y + (goal.y - before.pull.y) * blend,
  };
  const near = clamp(Math.sqrt(pull.x * pull.x + pull.y * pull.y));
  // A yank snaps the tip back toward home. A push presses it the same way, but half as hard.
  const thrown = nudge
    ? (nudge.kind === 'pullAway' ? 1 : 0.5) *
      FEEL.throw *
      clamp(Math.abs(nudge.speed) / FEEL.gestureFull)
    : 0;
  const tip = before.links[LINKS - 1]!;
  const outX = tip.x;
  const outY = tip.y - HOME;
  const out = Math.sqrt(outX * outX + outY * outY) || 1;
  // Lava has weight, so it stays behind when the phone moves. Both phones calm down as they link.
  const loose = FEEL.weight * (1 - 0.7 * near);
  const dragX = -clampTo(shove.x, FEEL.shoveMax) * loose;
  const dragY = clampTo(shove.y, FEEL.shoveMax) * loose;
  // The links are in the sender's space, which the receiver sees upside down.
  const side = role === 'sender' ? 1 : -1;
  const links: Link[] = [];
  for (let i = 0; i < LINKS; i++) {
    const { x: tx, y: ty } = reachOf(i, pull);
    const s = i / (LINKS - 1);
    const w = 15 - 6.5 * s;
    const drag = 2 * (0.46 - 0.16 * s) * w;
    let { x, y, vx, vy } = before.links[i]!;
    vx -= (outX / out) * thrown * s;
    vy -= (outY / out) * thrown * s;
    const heft = 0.45 + 0.55 * s;
    for (let k = 0; k < count; k++) {
      vx += (w * w * (tx - x) - drag * vx + dragX * heft * side) * dt;
      vy += (w * w * (ty - y) - drag * vy + dragY * heft * side) * dt;
      x += vx * dt;
      y += vy * dt;
    }
    links.push({ x, y, vx, vy });
  }
  // The bead sits on the receiver's glass and slides toward the liquid. The sender sees it arrive.
  const wantX = near > 0.02 ? Math.max(-112, Math.min(112, (pull.x / near) * HOME * 0.55)) : 0;
  const wantY = role === 'sender' ? -APART * (1 - near) : 0;
  let { x, y, vx, vy } = before.bead;
  for (let k = 0; k < count; k++) {
    vx += (900 * (wantX - x) - 40 * vx + dragX) * dt;
    vy += (900 * (wantY - y) - 40 * vy + dragY) * dt;
    x += vx * dt;
    y += vy * dt;
  }
  return { pull, links, bead: { x, y, vx, vy } };
}

export const beadRadius = (near: number) => {
  'worklet';
  return beadOf(near) * clamp((near - 0.12) / 0.38);
};
/** The two phones touch, so the tip and the bead become one body. */
export const joined = (near: number) => {
  'worklet';
  return clamp((near - 0.86) / 0.12);
};
