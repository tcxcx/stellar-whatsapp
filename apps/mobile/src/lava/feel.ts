/** Turns closeness and a magnet into one pull. Pure worklets, with no knowledge of the meeting. */
import { clamp, mix, type Point } from './shape';
import { FEEL } from './tuning';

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

function between(from: number, to: number, value: number) {
  'worklet';
  const t = clamp((value - from) / (to - from));
  return t * t * (3 - 2 * t);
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
    toward: point(raw.toward) ?? { x: 0, y: 0 },
    pos: point(raw.pos),
    spread: finite(raw.spread),
    approachSpeed: finite(raw.approachSpeed),
    strength: finite(raw.strength),
    tooClose: raw.tooClose === true,
  };
}

/**
 * A soft maximum of both pulls. Every weight is continuous, so a source that appears or drops out
 * changes the target smoothly in confidence, and the springs cover the rest.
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
      x: mix(toward.x, dx / distance, sure),
      y: mix(toward.y, dy / distance, sure),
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

export type Tick = { readonly level: number; readonly at: number };
/** The level rises one step at a time. A rise is worth one soft haptic, a fall is silent. */
export function nextTick(tick: Tick, pull: number, now: number): Tick {
  'worklet';
  const { steps, hysteresis, gapMs } = FEEL.ticks;
  const { level, at } = tick;
  if (level < steps.length && pull >= steps[level]! && now - at >= gapMs)
    return { level: level + 1, at: now };
  if (level > 0 && pull < steps[level - 1]! - hysteresis) return { level: level - 1, at };
  return tick;
}
