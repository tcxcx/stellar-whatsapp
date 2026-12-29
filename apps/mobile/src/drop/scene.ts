/** Pure drop geometry. Every function is a worklet, so the UI thread owns the motion. */
import type { Dot } from '../dots';
import { clamp, type Point } from './feel';
import { FEEL } from './tuning';

export type Role = 'sender' | 'receiver';
export type Frame = {
  readonly role: Role;
  readonly width: number;
  readonly height: number;
  /** Seconds. Zero holds everything still. */
  readonly time: number;
  /** Which way the drop leans, in screen axes, with a length near 0 to 1. */
  readonly lean: Point;
  /** 0 to 1. The drop leans on the edge while an approval is open or settling. */
  readonly strain: number;
  /** 0 to 1. Moves only after the payment is confirmed. */
  readonly cross: number;
  /** Reduced motion replaces travel with a fade. */
  readonly calm: boolean;
};

export const DROP_RADIUS = 86;
export const BLOBS = 7;
/** Phones meet top edge to top edge. Bluetooth gives no direction, so this is a convention. */
const HOME = 0.36;
const OUT = -DROP_RADIUS * 2.2;

function mix(from: number, to: number, amount: number) {
  'worklet';
  return from + (to - from) * amount;
}
function ease(value: number) {
  'worklet';
  const t = clamp(value);
  return t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2;
}

/** 0 at home, 1 beyond the top edge. The two roles run the same journey in opposite directions. */
function away(frame: Frame, delay: number) {
  'worklet';
  if (frame.calm) return 0;
  return frame.role === 'sender'
    ? ease((frame.cross - 0.16 - delay) / 0.74)
    : 1 - ease((frame.cross - delay) / 0.78);
}

export function opacity(frame: Frame) {
  'worklet';
  if (frame.calm) return frame.role === 'sender' ? 1 - frame.cross : frame.cross;
  return frame.role === 'receiver' && frame.cross === 0 ? 0 : 1;
}

/** Where the drop rests. The magnet's position is aimed from here. */
export function homeOf(width: number, height: number): Point {
  'worklet';
  // Short screens lift the drop so the keypad clears it.
  return { x: width / 2, y: height * HOME - Math.max(0, 720 - height) * 0.35 };
}

export function centre(frame: Frame, delay = 0): Point {
  'worklet';
  const gone = away(frame, delay);
  const strain = frame.role === 'sender' ? frame.strain * FEEL.travel.approvalDrop : 0;
  const bob = Math.sin(frame.time * 1.6) * 4;
  const home = homeOf(frame.width, frame.height);
  const y = home.y + frame.lean.y * FEEL.travel.drop - strain + bob;
  return { x: home.x + frame.lean.x * FEEL.travel.drop * (1 - gone), y: mix(y, OUT, gone) };
}

/** Where the pull meets the screen's border. An approval and a payment always use the top edge. */
function edgeOf(frame: Frame) {
  'worklet';
  const lead = 1 - clamp(frame.cross * 8);
  const x = frame.lean.x * lead;
  const y = frame.lean.y * lead - frame.strain * 2 - (1 - lead) - 0.05;
  const length = Math.sqrt(x * x + y * y) || 1;
  const dx = x / length;
  const dy = y / length;
  const home = homeOf(frame.width, frame.height);
  const sideways = (home.x + 40) / Math.max(Math.abs(dx), 1e-6);
  const upright =
    (dy < 0 ? home.y + 40 : frame.height - home.y + 40) / Math.max(Math.abs(dy), 1e-6);
  const reach = Math.min(sideways, upright);
  return { x: home.x + dx * reach, y: home.y + dy * reach, dx, dy };
}

/** x, y and radius for each of the shader's seven blobs. */
export function blobs(frame: Frame): number[] {
  'worklet';
  const c = centre(frame);
  const sending = frame.role === 'sender';
  const gone = away(frame, 0);
  const moving = !frame.calm && frame.cross > 0 && frame.cross < 1;
  const visible = opacity(frame) > 0;
  const radius = visible ? DROP_RADIUS + Math.sin(frame.time * 2.3) * 1.5 : 0;
  const reachX = frame.lean.x * FEEL.travel.neck * (1 - gone);
  const reachY =
    (frame.lean.y * FEEL.travel.neck - (sending ? frame.strain * FEEL.travel.approvalNeck : 0)) *
    (1 - gone);
  const reach = Math.sqrt(reachX * reachX + reachY * reachY);
  // The teardrop's tip turns from up toward the pull as the pull grows.
  const tipX = reachX;
  const tipY = reachY - 8;
  const tip = Math.sqrt(tipX * tipX + tipY * tipY) || 1;
  const near = radius * 0.62 + reach * 0.7;
  const far = radius * 0.9 + reach * 1.2;
  const pull = clamp(Math.sqrt(frame.lean.x ** 2 + frame.lean.y ** 2));
  const edge = edgeOf(frame);
  const late = centre(frame, 0.07);
  const later = centre(frame, 0.13);
  // The edge swells to meet the other phone, and holds a bead for a moment after the drop leaves.
  const swell = frame.calm
    ? 0
    : sending
      ? (pull * 0.3 + frame.strain * 0.7) * (1 - clamp((frame.cross - 0.7) * 4))
      : pull * (0.35 + frame.strain * 0.65) * (1 - clamp((frame.cross - 0.35) * 3));
  return [
    c.x,
    c.y,
    radius,
    c.x + (tipX / tip) * near,
    c.y + (tipY / tip) * near,
    visible ? 30 + reach * 0.1 : 0,
    c.x + (tipX / tip) * far,
    c.y + (tipY / tip) * far,
    visible && reach > 10 ? 12 + reach * 0.08 : 0,
    late.x,
    late.y,
    moving ? 48 : 0,
    later.x,
    later.y,
    moving ? 26 : 0,
    edge.x,
    edge.y,
    swell > 0.02 ? 44 + swell * 44 : 0,
    edge.x + edge.dy * 58 * swell,
    edge.y - edge.dx * 58 * swell,
    swell > 0.02 ? 30 + swell * 18 : 0,
  ];
}

/** 0 is the sharp numeral. It leaves zero only while a confirmed payment crosses. */
export function looseness(frame: Frame, seed: number) {
  'worklet';
  if (frame.calm) return 0;
  return frame.role === 'sender'
    ? ease((frame.cross - seed * 0.12) / 0.4)
    : 1 - ease((frame.cross - 0.5 - seed * 0.18) / 0.3);
}

/** Where one dot is, riding with the drop and then drawn along the field like iron dust. */
export function dotAt(frame: Frame, dot: Dot): Point {
  'worklet';
  const loose = looseness(frame, dot.seed);
  if (loose === 0) {
    const c = centre(frame);
    return { x: c.x + dot.x, y: c.y + dot.y };
  }
  const c = centre(frame, loose * (dot.seed - 0.35) * 0.16);
  const swirl = Math.sin(dot.seed * 40 + frame.cross * 5) * 34 * loose;
  const pinch = 1 - 0.55 * loose;
  return {
    x: c.x + dot.x * pinch + swirl,
    y: c.y + dot.y * (1 + loose * 0.5) + (dot.seed - 0.5) * 170 * loose,
  };
}
