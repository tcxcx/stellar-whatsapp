/** Turns closeness and a magnet into one lean. Pure worklets, with no knowledge of the meeting. */
import { FEEL } from './tuning';

export type Point = { readonly x: number; readonly y: number };
export type Reading = {
  readonly pull: number;
  readonly presence: number;
  /** Unit vector in screen axes. */
  readonly toward: Point;
  /** Window points, or null while the kit is unsure. */
  readonly pos: Point | null;
  readonly spread: number;
  readonly approachSpeed: number;
  readonly strength: number;
  readonly tooClose: boolean;
};
export type Nudge = { readonly kind: 'push' | 'pullAway'; readonly speed: number };
export type Feel = {
  readonly target: Point;
  readonly lean: Point;
  readonly velocity: Point;
  /** A squash along `axis`, from about -1 to 1. */
  readonly wobble: number;
  readonly wobbleVelocity: number;
  readonly axis: Point;
  /** Seconds since the last push, and how hard it was. */
  readonly waveAge: number;
  readonly wave: number;
  readonly tick: { readonly level: number; readonly at: number };
};

const ZERO: Point = { x: 0, y: 0 };
export const REST: Feel = {
  target: ZERO,
  lean: ZERO,
  velocity: ZERO,
  wobble: 0,
  wobbleVelocity: 0,
  axis: { x: 0, y: -1 },
  waveAge: 10,
  wave: 0,
  tick: { level: 0, at: 0 },
};
/** Reduced motion keeps one still lean, because following a sensor is motion. */
export const STILL: Feel = { ...REST, lean: { x: 0, y: -0.35 } };

export function clamp(value: number) {
  'worklet';
  return value < 0 ? 0 : value > 1 ? 1 : value;
}
function between(from: number, to: number, value: number) {
  'worklet';
  const t = clamp((value - from) / (to - from));
  return t * t * (3 - 2 * t);
}
export function tension(feel: Feel) {
  'worklet';
  return clamp(Math.sqrt(feel.lean.x ** 2 + feel.lean.y ** 2));
}

const finite = (value: unknown): number =>
  typeof value === 'number' && Number.isFinite(value) ? value : 0;
const point = (value: unknown): Point | null => {
  if (typeof value !== 'object' || value === null) return null;
  const { x, y } = value as Record<string, unknown>;
  return Number.isFinite(x) && Number.isFinite(y) ? { x: x as number, y: y as number } : null;
};
/** Null while the kit is taking its zero. Anything malformed reads as no pull. */
export function readFrame(raw: Readonly<Record<string, unknown>>): Reading | null {
  if (raw.calibrating) return null;
  return {
    pull: clamp(finite(raw.pull)),
    presence: clamp(finite(raw.presence)),
    toward: point(raw.toward) ?? ZERO,
    pos: point(raw.pos),
    spread: finite(raw.spread),
    approachSpeed: finite(raw.approachSpeed),
    strength: finite(raw.strength),
    tooClose: raw.tooClose === true,
  };
}

/**
 * A soft maximum of both pulls. Every weight is continuous, so a source that appears or drops out
 * changes the target smoothly in confidence, and the spring covers the rest.
 */
export function fuse(closeness: number, reading: Reading | null, home: Point): Point {
  'worklet';
  const near = clamp(closeness);
  if (!reading) return { x: 0, y: -near };
  const { presence, pos, toward } = reading;
  let sure = 0;
  let aim = toward;
  if (pos && !reading.tooClose) {
    const dx = pos.x - home.x;
    const dy = pos.y - home.y;
    const distance = Math.sqrt(dx * dx + dy * dy) || 1;
    sure =
      presence *
      (1 - between(FEEL.spread.sure, FEEL.spread.lost, reading.spread)) *
      between(FEEL.overhead.from, FEEL.overhead.to, distance);
    aim = {
      x: toward.x + (dx / distance - toward.x) * sure,
      y: toward.y + (dy / distance - toward.y) * sure,
    };
  }
  const rush = Math.max(-1, Math.min(1, reading.approachSpeed / FEEL.approach.full));
  const magnet =
    reading.pull *
    between(FEEL.field.from, FEEL.field.to, reading.strength) *
    (1 + rush * FEEL.approach.overshoot);
  const share = magnet ** 4 / (magnet ** 4 + near ** 4 + 1e-9);
  return {
    x: aim.x * presence * magnet * share,
    y: (aim.y * presence - (1 - presence)) * magnet * share - near * (1 - share),
  };
}

// Worklets capture helpers where they are defined, so a helper has to come before its caller.
/** The level rises one step at a time. A rise is worth one soft haptic, a fall is silent. */
function nextTick(tick: Feel['tick'], pull: number, now: number): Feel['tick'] {
  'worklet';
  const { steps, hysteresis, gapMs } = FEEL.ticks;
  const { level, at } = tick;
  if (level < steps.length && pull >= steps[level]! && now - at >= gapMs)
    return { level: level + 1, at: now };
  if (level > 0 && pull < steps[level - 1]! - hysteresis) return { level: level - 1, at };
  return tick;
}

export function stepFeel(
  before: Feel,
  goal: Point,
  nudge: Nudge | null,
  seconds: number,
  now: number
): Feel {
  'worklet';
  const force = nudge ? 0.5 + 0.5 * clamp(Math.abs(nudge.speed) / FEEL.gestureFull) : 0;
  let { x, y } = before.lean;
  let { x: vx, y: vy } = before.velocity;
  let { x: tx, y: ty } = before.target;
  let { wobble, wobbleVelocity, axis, waveAge, wave } = before;
  if (nudge?.kind === 'push') {
    waveAge = 0;
    wave = force;
  } else if (nudge) {
    const length = Math.sqrt(x * x + y * y);
    if (length > 0.05) axis = { x: x / length, y: y / length };
    vx -= axis.x * FEEL.recoil.kick * force;
    vy -= axis.y * FEEL.recoil.kick * force;
    tx = -axis.x * FEEL.recoil.rebound * force;
    ty = -axis.y * FEEL.recoil.rebound * force;
    wobbleVelocity = FEEL.wobble.kick * force;
  }
  const { frequency: f, damping: d } = FEEL.spring;
  const { frequency: wf, damping: wd } = FEEL.wobble;
  const elapsed = Math.min(seconds, 0.05);
  const count = Math.max(1, Math.ceil(elapsed * 120));
  const dt = elapsed / count;
  const blend = 1 - Math.exp(-dt / FEEL.smoothing);
  for (let i = 0; i < count; i++) {
    tx += (goal.x - tx) * blend;
    ty += (goal.y - ty) * blend;
    vx += (f * f * (tx - x) - 2 * d * f * vx) * dt;
    vy += (f * f * (ty - y) - 2 * d * f * vy) * dt;
    x += vx * dt;
    y += vy * dt;
    wobbleVelocity += (-wf * wf * wobble - 2 * wd * wf * wobbleVelocity) * dt;
    wobble += wobbleVelocity * dt;
  }
  const after = {
    target: { x: tx, y: ty },
    lean: { x, y },
    velocity: { x: vx, y: vy },
    wobble,
    wobbleVelocity,
    axis,
    waveAge: Math.min(10, waveAge + elapsed),
    wave,
    tick: before.tick,
  };
  return { ...after, tick: nextTick(before.tick, tension(after), now) };
}
