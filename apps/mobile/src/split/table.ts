/**
 * The lava once the bill is read. One drop reaches for everyone who sits down, tears into their
 * shares, and is one drop again when the money is back. Lengths are the lava's own points.
 */
import { clamp, HOME, mix, type Point, RADIUS } from '../lava/shape';

export type Blob = {
  readonly x: number;
  readonly y: number;
  readonly vx: number;
  readonly vy: number;
  readonly r: number;
  /** Half the length of a line it lies along. Zero is round. */
  readonly half: number;
  /** How whole the neck to the middle is, 0 to 1. */
  readonly tie: number;
  /** 0 until it is let go, 1 once it is on its own. */
  readonly torn: number;
  /** Points from where it wants to be. */
  readonly far: number;
};
export type Table = {
  readonly middle: Blob;
  readonly seats: Readonly<Record<string, Blob>>;
};
export type Place = Point & {
  readonly r: number;
  readonly half: number;
  readonly tied: boolean;
};
export type Goal = {
  readonly middle: Point & { readonly r: number };
  readonly seats: Readonly<Record<string, Place>>;
};
/** Someone whose phone is close and who has not matched the number yet. */
export const COMING = 'coming';

/** Somebody's line in the list. `y` is its middle, and their picture sits in its round end. */
export type Line = {
  readonly left: number;
  readonly width: number;
  readonly y: number;
  readonly height: number;
};
/** What the lava is asked to do. */
export type Pose =
  /** One drop. A small one leaves room for a list under it. */
  | { readonly at: 'drop'; readonly small: boolean }
  /** It reaches for everyone at the table. `coming` is how near a phone without a seat feels. */
  | { readonly at: 'star'; readonly ids: readonly string[]; readonly coming: number }
  /** A share on every line, and all of the line once that share is `full`. */
  | {
      readonly at: 'list';
      readonly ids: readonly string[];
      /** A line is missing until the screen has laid it out. The star waits for all of them. */
      readonly lines: Readonly<Record<string, Line>>;
      readonly full: readonly string[];
    }
  /** The money that came back is one drop again. */
  | {
      readonly at: 'square';
      readonly lines: Readonly<Record<string, Line>>;
      readonly shares: Readonly<Record<string, number>>;
      readonly since: number;
    };

const RING = 156;
export const TIP = 25;
/** Where someone sits around the drop. The first arm goes up, the way phones meet. */
export function seatAt(i: number, count: number): Point {
  'worklet';
  const step = count < 6 ? Math.min(72, 240 / Math.max(1, count - 1)) : 360 / count;
  const a = ((-90 + (i - (count - 1) / 2) * step) * Math.PI) / 180;
  return { x: Math.cos(a) * RING, y: HOME + Math.sin(a) * RING };
}
/** What is left of the drop once it has reached for everyone. */
export const spentOn = (count: number) => {
  'worklet';
  return RADIUS * (1 - 0.065 * Math.min(5, count));
};

/** Lines let go one after another, so the last drop is fed by a stream and not by a block. */
const STREAM = 0.09;
const inLine = ({ left, width, y, height }: Line): Place => {
  'worklet';
  return {
    x: left + width / 2,
    y,
    r: height / 2,
    half: (width - height) / 2,
    tied: false,
  };
};
const asPicture = ({ left, y, height }: Line): Place => {
  'worklet';
  return { x: left + height / 2, y, r: height / 3, half: 0, tied: false };
};
/** The drop that gathers again holds as much as has reached it. */
export function gathered(
  { middle, seats }: Table,
  shares: Readonly<Record<string, number>>
): number {
  'worklet';
  let back = 0;
  let all = 0;
  for (const [id, share] of Object.entries(shares)) {
    const blob = seats[id];
    all += share;
    if (!blob) continue;
    const away = Math.sqrt((blob.x - middle.x) ** 2 + (blob.y - middle.y) ** 2);
    back += share * (1 - clamp((away - RADIUS * 0.4) / RADIUS));
  }
  return all ? back / all : 0;
}
const HOMEWARD: Place = { x: 0, y: HOME, r: 32, half: 0, tied: false };
/** Small enough to sit over a list. */
export const SMALL = { x: 0, y: 156, r: 50 };

export function goalFor(pose: Pose, table: Table): Goal {
  'worklet';
  const middle = { x: 0, y: HOME, r: RADIUS };
  const seats: Record<string, Place> = {};
  if (pose.at === 'drop') return { middle: pose.small ? SMALL : middle, seats };
  if (pose.at === 'star') {
    const { ids, coming } = pose;
    const count = ids.length + (coming > 0.02 ? 1 : 0);
    const sit = (i: number, near: number): Place => {
      'worklet';
      const to = seatAt(i, count);
      return { x: to.x * near, y: mix(HOME, to.y, near), r: TIP * near, half: 0, tied: true };
    };
    ids.forEach((id, i) => {
      'worklet';
      seats[id] = sit(i, 1);
    });
    if (count > ids.length) seats[COMING] = sit(count - 1, 0.45 + 0.5 * clamp(coming));
    return { middle: { ...middle, r: spentOn(count) }, seats };
  }
  if (pose.at === 'list') {
    const { ids, lines, full } = pose;
    const ready = table.middle.r < 1 || ids.every((id) => lines[id]);
    ids.forEach((id, i) => {
      'worklet';
      const line = lines[id];
      if (!ready) seats[id] = { ...seatAt(i, ids.length), r: TIP, half: 0, tied: true };
      else if (line) seats[id] = full.includes(id) ? inLine(line) : asPicture(line);
    });
    return { middle: { ...middle, r: ready ? 0 : spentOn(ids.length) }, seats };
  }
  const { lines, shares, since } = pose;
  Object.keys(shares).forEach((id, i) => {
    'worklet';
    const line = lines[id];
    seats[id] = line && since < i * STREAM ? inLine(line) : HOMEWARD;
  });
  return { middle: { ...middle, r: RADIUS * Math.sqrt(gathered(table, shares)) }, seats };
}

const still = (x: number, y: number, r: number): Blob => {
  'worklet';
  return { x, y, vx: 0, vy: 0, r, half: 0, tie: 0, torn: 0, far: 0 };
};
export const setTable = (r = RADIUS): Table => {
  'worklet';
  return { middle: still(0, HOME, r), seats: {} };
};
/** Puts everything where it wants to be, for a screen that opens in the middle of a split. */
export function settle(goal: Goal): Table {
  'worklet';
  const { x, y, r } = goal.middle;
  const seats: Record<string, Blob> = {};
  for (const [id, place] of Object.entries(goal.seats))
    seats[id] = {
      ...still(place.x, place.y, place.r),
      half: place.half,
      tie: place.tied ? 1 : 0,
      torn: place.tied ? 0 : 1,
    };
  return { middle: still(x, y, r), seats };
}

/** The list scrolls under a finger, so whatever rests on a line goes along without a spring. */
export function scrolled(table: Table, by: number): Table {
  'worklet';
  if (!by) return table;
  const seats: Record<string, Blob> = {};
  for (const [id, blob] of Object.entries(table.seats))
    seats[id] = { ...blob, y: blob.y + by * blob.torn };
  return { ...table, seats };
}
/** Nothing is left to draw again until something happens. */
export const isStill = ({ middle, seats }: Table) => {
  'worklet';
  return (
    middle.r < 0.5 &&
    Object.values(seats).every(({ vx, vy, far }) => far < 0.2 && Math.abs(vx) + Math.abs(vy) < 0.5)
  );
};

const STEP = 1 / 240;
const LONGEST = 1 / 15;
/** A tied tip is quick and rings. A torn drop is heavy and glides. */
const TIED = { pull: 14, drag: 0.46 };
const TORN = { pull: 9.5, drag: 0.8 };
const HELD = { pull: 10, drag: 0.7 };

function move(before: Blob, to: Place, spring: typeof TIED, seconds: number): Blob {
  'worklet';
  const { pull, drag } = spring;
  const count = Math.max(1, Math.ceil(seconds / STEP));
  const dt = seconds / count;
  let { x, y, vx, vy } = before;
  for (let k = 0; k < count; k++) {
    vx += (pull * pull * (to.x - x) - 2 * drag * pull * vx) * dt;
    vy += (pull * pull * (to.y - y) - 2 * drag * pull * vy) * dt;
    x += vx * dt;
    y += vy * dt;
  }
  const soon = 1 - Math.exp(-seconds * 9);
  const loosen = 1 - Math.exp(-seconds * 7);
  return {
    x,
    y,
    vx,
    vy,
    r: before.r + (to.r - before.r) * soon,
    half: before.half + (to.half - before.half) * soon,
    tie: before.tie + ((to.tied ? 1 : 0) - before.tie) * loosen,
    torn: before.torn + ((to.tied ? 0 : 1) - before.torn) * loosen,
    far: Math.sqrt((to.x - x) ** 2 + (to.y - y) ** 2),
  };
}

export function stepTable(before: Table, goal: Goal, elapsed: number): Table {
  'worklet';
  const seconds = Math.min(elapsed, LONGEST);
  const middle = move(before.middle, { ...goal.middle, half: 0, tied: true }, HELD, seconds);
  const seats: Record<string, Blob> = {};
  // Whoever was coming closer is the person who sits down next, so their arm carries on as theirs.
  const arms = { ...before.seats };
  const coming = arms[COMING];
  if (Object.keys(goal.seats).some((id) => !arms[id])) delete arms[COMING];
  for (const [id, place] of Object.entries(goal.seats)) {
    // Someone who joins the list from far away starts on their own line.
    const { x, y, r } = before.middle;
    const from =
      arms[id] ??
      (id === COMING ? undefined : coming) ??
      still(...((r > 1 ? [x, y] : [place.x, place.y]) as [number, number]), 0);
    seats[id] = move(from, place, place.tied ? TIED : TORN, seconds);
  }
  for (const [id, blob] of Object.entries(arms)) {
    if (goal.seats[id]) continue;
    const { x, y } = before.middle;
    const back = move(blob, { x, y, r: 0, half: 0, tied: true }, TORN, seconds);
    if (back.r > 1) seats[id] = back;
  }
  return { middle, seats };
}

/** Which arm each dot of the total leaves with, so nobody's money crosses anybody else's. */
export function partOf(dots: readonly Point[], seats: readonly Point[]): number[] {
  return dots.map((dot) => {
    let best = -Infinity;
    let at = 0;
    seats.forEach((seat, i) => {
      const toward = dot.x * seat.x + dot.y * 3 * (seat.y - HOME);
      if (toward > best) {
        best = toward;
        at = i;
      }
    });
    return at;
  });
}

/** Radius of the neck between the drop and a tip, thinnest in the middle, where it will tear. */
export function neckAt(along: number, from: Blob, to: Blob, length: number) {
  'worklet';
  const waist = 9 * to.tie * clamp(1.5 - length / 320);
  const flare = Math.max(0, from.r * 0.6 - waist) * to.tie;
  const tip = Math.max(0, to.r * 0.85 - waist) * to.tie;
  return waist + flare * (1 - along) ** 4 + tip * along ** 5;
}
/** How far a moving drop trails behind itself. */
export const tailOf = ({ vx, vy, r, torn }: Blob) => {
  'worklet';
  const speed = Math.sqrt(vx * vx + vy * vy);
  return mix(0.25, 1, torn) * Math.min(r * 3.2, speed * 0.075);
};
