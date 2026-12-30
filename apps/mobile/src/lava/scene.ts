/** Where everything is at one moment. Worklets, so the UI thread owns the motion. */
import type { Dot } from '../dots';
import { CROSS, dropAt, middleAt } from './pour';
import { nearness, type Reach, type Role } from './reach';
import { clamp, HOME, mix, type Point } from './shape';

export type Frame = {
  readonly role: Role;
  /** Seconds. Zero holds everything still. */
  readonly time: number;
  readonly reach: Reach;
  /** Seconds since the confirmed payment was let go. Below zero it has not been. */
  readonly since: number;
  /** How much lava a sender has on the glass, 0 to 1. It is less than all of it only as it fills. */
  readonly full: number;
  /** Where it wells up from, in the points of the body. Null is its own place. */
  readonly from: Point | null;
  /** Reduced motion replaces travel with a fade. */
  readonly calm: boolean;
};

/** Seconds. The film's own cues, counted from the moment the money is let go. */
export const LET_GO = 5 / 30;
export const SWELL = 14 / 30;
export const NECK = [12 / 30, 24 / 30] as const;
export const REFORM = [40 / 30, 68 / 30] as const;
const FADE = 0.4;
/** The last drops have left one phone and landed on the other. */
export const LANDED = 1.05;
/** The amount can be read again on the phone that was paid. */
export const REFORMED = REFORM[1];

/** Phones meet top edge to top edge. Bluetooth gives no direction, so this is a convention. */
export function homeOf(width: number, height: number): Point {
  'worklet';
  // Short screens lift the drop so the keypad clears it.
  return { x: width / 2, y: height * 0.355 - Math.max(0, 720 - height) * 0.35 };
}
/** Screen points per canonical point. */
export const scaleOf = (height: number) => {
  'worklet';
  return homeOf(0, height).y / HOME;
};

export const ramp = (value: number, from: number, to: number) => {
  'worklet';
  return clamp((value - from) / (to - from));
};
export const ease = (t: number) => {
  'worklet';
  return t < 0.5 ? 8 * t * t * t * t : 1 - (-2 * t + 2) ** 4 / 2;
};

export const isPouring = ({ since, calm }: Frame) => {
  'worklet';
  return since >= 0 && !calm;
};
/** Reduced motion fades the money out of one phone and into the other. */
export function opacity(frame: Frame) {
  'worklet';
  if (!frame.calm) return 1;
  const gone = clamp(frame.since / FADE);
  return frame.role === 'sender' ? 1 - gone : gone;
}

/** Points of blur. It rises just before the money is let go, so the drops never show their edges. */
export const softness = (since: number) => {
  'worklet';
  return mix(5.5, 10, ramp(since, -0.2, 0));
};

/** The light is fixed in the room. Once the money is in, it comes round to the paid person's side. */
export const turnedFrom = ({ role, since }: Frame) => {
  'worklet';
  return role === 'sender' ? 0 : 1 - ease(ramp(since, LANDED, REFORM[1]));
};

/** The lava carries the amount, so the phone that is paid shows nothing before it comes. */
export const showsAmount = (frame: Frame) => {
  'worklet';
  return frame.role === 'sender' || frame.calm || isPouring(frame);
};
/** How large the amount is. It lands half as large again, on a rounder body. */
export const amountScale = (frame: Frame) => {
  'worklet';
  return isPouring(frame) ? 1 + 0.5 * ease(ramp(frame.since, REFORM[0], REFORM[1])) : 1;
};

/**
 * Where one dot of the amount is, in this phone's own space. It is sharp until the payment is
 * confirmed. Then it rides the lava nearest to it, and is sharp again on the other phone.
 */
export function dotAt(frame: Frame, dot: Dot, rider: number): Point {
  'worklet';
  const { role, reach, since, time } = frame;
  const second = reach.links[1]!;
  const seat = { x: second.x * 0.8, y: mix(HOME, second.y, 0.8) };
  if (!isPouring(frame)) {
    if (role === 'receiver' || frame.calm) return { x: dot.x, y: HOME + dot.y };
    const lift = Math.sin(time * 1.6) * 4 * (1 - nearness(reach));
    return { x: seat.x + dot.x, y: seat.y + dot.y + lift };
  }
  const start = dropAt(CROSS, 0, rider)!;
  const now = dropAt(CROSS, since, rider)!;
  const loose = ramp(since, 0, 8 / 30);
  const x = mix(seat.x + dot.x, now.x + (dot.x - start.x) * 0.6, loose);
  const y = mix(seat.y + dot.y, now.y + (HOME + dot.y - start.y) * 0.6, loose);
  const settled = ease(ramp(since, REFORM[0], REFORM[1]));
  const size = 1 + 0.5 * settled;
  const middle = middleAt(CROSS, since);
  const lift = Math.sin(time * 1.6) * 4 * settled;
  const seatX = middle.x - dot.x * size;
  const seatY = middle.y - dot.y * size + lift;
  const side = role === 'sender' ? 1 : -1;
  return { x: mix(x, seatX, settled) * side, y: mix(y, seatY, settled) * side };
}
