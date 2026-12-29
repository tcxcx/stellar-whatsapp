/** What the lava does behind a shared bill, from the camera to the last payment. */
import { clamp, HOME, RADIUS } from '../lava/shape';
import type { State } from './machine';
import { dropFront, type Front, frontFor, isDrop, stepFront } from './front';
import {
  type Goal,
  goalFor,
  type Line,
  type Pose,
  setTable,
  settle,
  SMALL,
  stepTable,
  type Table,
} from './table';

/** One body of lava. It is a sheet with a rim while there is a camera or a photo, and drops after. */
export type Glass = { readonly front: Front | null; readonly table: Table };
export type Act =
  /** It waits outside the glass while the camera is open. */
  | { readonly at: 'camera' }
  /** It creeps over the photo while the bill is read. */
  | { readonly at: 'cover' }
  | { readonly at: 'drop'; readonly small: boolean }
  | { readonly at: 'star'; readonly ids: readonly string[] }
  /** `paid` has the moment each share was let go, on this phone's clock. */
  | {
      readonly at: 'list';
      readonly ids: readonly string[];
      readonly paid: Readonly<Record<string, number>>;
    }
  /** Everyone has paid since `from`, and the shares run together again. */
  | {
      readonly at: 'square';
      readonly shares: Readonly<Record<string, number>>;
      readonly from: number;
    };

/** Seconds after a share is let go when its line is full. The pour hides the change of shape. */
export const FULL = 1.7;

export function actFor(state: State, squareFrom: number | null): Act {
  switch (state.at) {
    case 'camera':
      return { at: 'camera' };
    case 'reading':
      return { at: 'cover' };
    case 'checking':
      return { at: 'drop', small: true };
    case 'hosting': {
      const others = state.split.seats.filter(({ via }) => via !== 'host');
      const ids = others.map(({ seatId }) => seatId);
      if (state.page === 'table') return { at: 'star', ids };
      const paid = others.filter(({ letGoAt }) => letGoAt !== null);
      if (squareFrom !== null)
        return {
          at: 'square',
          shares: Object.fromEntries(
            paid.map(({ seatId, shareCents }) => [seatId, shareCents ?? 0])
          ),
          from: squareFrom,
        };
      return {
        at: 'list',
        ids,
        paid: Object.fromEntries(paid.map(({ seatId, letGoAt }) => [seatId, letGoAt!])),
      };
    }
    default:
      return { at: 'drop', small: false };
  }
}

export type Now = {
  readonly lines: Readonly<Record<string, Line>>;
  /** How near a phone without a seat feels, 0 to 1. */
  readonly coming: number;
  /** Milliseconds on this phone's clock. */
  readonly clock: number;
};
function poseOf(
  act: Exclude<Act, { at: 'camera' | 'cover' }>,
  { lines, coming, clock }: Now
): Pose {
  'worklet';
  if (act.at === 'drop') return act;
  if (act.at === 'star') return { at: 'star', ids: act.ids, coming };
  if (act.at === 'square')
    return { at: 'square', lines, shares: act.shares, since: (clock - act.from) / 1000 };
  const full: string[] = [];
  for (const [id, at] of Object.entries(act.paid)) if (clock - at > FULL * 1000) full.push(id);
  return { at: 'list', ids: act.ids, lines, full };
}

/** `half` and `bottom` are the edges of the glass in the lava's own points. */
export type Edges = { readonly half: number; readonly bottom: number };

const BIG = { at: 'drop', small: false } as const;
const isWhole = ({ middle, seats }: Table) => {
  'worklet';
  return (
    middle.r > RADIUS * 0.94 && Math.abs(middle.y - HOME) < 4 && Object.keys(seats).length === 0
  );
};

/** Every change grows out of what is on the glass already, so the lava never cuts. */
export function stepGlass(
  { front, table }: Glass,
  act: Act,
  now: Now,
  edges: Edges,
  seconds: number
): Glass {
  'worklet';
  if (act.at === 'camera' || act.at === 'cover') {
    // The sheet grows out of the drop, so whatever is on the glass is one whole drop first.
    if (!front && !isWhole(table))
      return { front, table: stepTable(table, goalFor(BIG, table), seconds) };
    const sheet = front ?? dropFront(edges.half, edges.bottom);
    return { front: stepFront(sheet, act.at === 'camera' ? 'retreat' : 'cover', seconds), table };
  }
  if (front) {
    const next = stepFront(front, 'gather', seconds);
    return isDrop(next) ? { front: null, table: setTable() } : { front: next, table };
  }
  return { front, table: stepTable(table, goalFor(poseOf(act, now), table), seconds) };
}

/** How well words can be read, 0 to 1. They wait until the lava has gathered and left their place. */
export function clearFor({ front, table }: Glass, act: Act): number {
  'worklet';
  if (act.at === 'camera' || act.at === 'cover') return 1;
  if (act.at === 'drop' && act.small)
    return front ? 0 : clamp((SMALL.y + 40 - table.middle.y) / 24);
  return front ? clamp((front.melt - 0.8) / 0.15) : 1;
}

/** For people who asked for less motion. Everything is where it belongs at once. */
export function stillGlass({ table }: Glass, act: Act, now: Now, edges: Edges): Glass {
  'worklet';
  if (act.at === 'camera' || act.at === 'cover')
    return { front: frontFor(edges.half, edges.bottom), table };
  // The last drop holds what has reached it, so it needs a second look once the shares are home.
  const first = settle(goalFor(poseOf(act, now), table));
  const goal: Goal = goalFor(poseOf(act, now), first);
  return { front: null, table: settle(goal) };
}
