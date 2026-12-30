/**
 * The liquid before it is let go. Lengths are points on a phone 844 tall, measured from the middle of
 * its top edge, where the two phones touch. Every phone scales the whole scene by one number.
 */
export type Point = { readonly x: number; readonly y: number };

export const HOME = 299.6;
export const RADIUS = 86.9;
export const LINKS = 9;
/** How close to the edge the tip comes when the other phone is touching. */
const SHY = 10;

export const mix = (from: number, to: number, amount: number) => {
  'worklet';
  return from + (to - from) * amount;
};
export const clamp = (value: number) => {
  'worklet';
  return value < 0 ? 0 : value > 1 ? 1 : value;
};

/** Where each link wants to be. The base barely moves and the tip goes all the way. */
export function reachOf(link: number, pull: Point): Point {
  'worklet';
  const share = 0.07 + 0.93 * (link / (LINKS - 1)) ** 1.15;
  const far = (HOME - SHY) * share;
  return { x: pull.x * far, y: HOME + pull.y * far };
}

/** A tip, a neck and a full tail. `near` is 0 to 1, and `slim` is how stretched the body is. */
export function thickness(along: number, near: number, slim: number) {
  'worklet';
  const body = RADIUS * (1 - 0.1 * near);
  return (
    body * (1 - along) ** (0.55 + slim * 0.75) * (1 - 0.1 * slim * along) +
    (13.4 + 10 * near) * along * slim +
    (1 - slim) * body * 0.35 * along
  );
}
export function slimness(tail: Point, tip: Point) {
  'worklet';
  return Math.min(1, Math.sqrt((tip.x - tail.x) ** 2 + (tip.y - tail.y) ** 2) / 217);
}

/** The bead the liquid gathers into on the glass nearest the other phone. */
export const beadOf = (near: number) => {
  'worklet';
  return 21.7 + 61.8 * near;
};
