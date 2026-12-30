/** Draws the lava as white shapes that a blur then melts into one body. */
import { PointMode, type SkCanvas, type SkPaint } from '@shopify/react-native-skia';
import { CROSS, dropAt, middleAt } from './pour';
import { beadRadius, joined, nearness, type Reach } from './reach';
import { ease, type Frame, LET_GO, NECK, ramp, REFORM, SWELL } from './scene';
import { HOME, LINKS, mix, type Point, RADIUS, slimness, thickness } from './shape';

function tube(
  canvas: SkCanvas,
  paint: SkPaint,
  { links }: Reach,
  near: number,
  size: number,
  lift: number
) {
  'worklet';
  const slim = slimness(links[0]!, links[LINKS - 1]!);
  for (let i = 0; i < LINKS - 1; i++) {
    const a = links[i]!;
    const b = links[i + 1]!;
    for (let k = 0; k < 6; k++) {
      const u = k / 6;
      const radius = thickness((i + u) / (LINKS - 1), near, slim) * size;
      if (radius > 0.4) canvas.drawCircle(mix(a.x, b.x, u), mix(a.y, b.y, u) + lift, radius, paint);
    }
  }
}
function neck(canvas: SkCanvas, paint: SkPaint, from: Point, to: Point, radius: number) {
  'worklet';
  if (radius <= 0.8) return;
  for (let k = 0; k <= 10; k++)
    canvas.drawCircle(mix(from.x, to.x, k / 10), mix(from.y, to.y, k / 10), radius, paint);
}

/** Fast at first, then slower as it fills. */
const wells = (full: number) => {
  'worklet';
  return 1 - (1 - full) ** 3;
};
const awayFrom = ({ from, full, role }: Frame): Point => {
  'worklet';
  if (!from || role === 'receiver') return { x: 0, y: 0 };
  const left = 1 - wells(full);
  return { x: from.x * left, y: (from.y - HOME) * left };
};
/** White shapes that the blur melts into one body. Everything is in the sender's space. */
export function shapes(canvas: SkCanvas, paint: SkPaint, frame: Frame, drops: SkPaint) {
  'worklet';
  const { role, reach, since, time, full, calm } = frame;
  const near = nearness(reach);
  // The other phone is turned to face this one, so its half of the scene is upside down.
  if (role === 'receiver') canvas.scale(-1, -1);
  const hold = calm ? 1 : 1 - ramp(since, 0, LET_GO);
  if (calm) {
    canvas.drawCircle(0, role === 'sender' ? HOME : -HOME, RADIUS, paint);
    return;
  }
  if (hold > 0) {
    // The receiver draws the tip too. Most of it is off its glass, but it shapes the light at the edge.
    const lift = Math.sin(time * 1.6) * 4 * (1 - near);
    // Linked phones can wait a few seconds for a confirmation. The lava breathes from one to the other.
    const swell = Math.sin(time * 2.3) * mix(0.012, 0.035, near);
    const breath = 1 + swell;
    if (role === 'sender' || joined(near) > 0) {
      const away = awayFrom(frame);
      canvas.save();
      canvas.translate(away.x, away.y);
      tube(canvas, paint, reach, near, hold * breath * (role === 'sender' ? wells(full) : 1), lift);
      canvas.restore();
    }
    const { x, y } = reach.bead;
    const size = beadRadius(near) * hold * (1 - swell);
    const inward = 0.12 * size * (1 - joined(near));
    const side = role === 'sender' ? 1 : -1;
    if (size > 0.4) canvas.drawCircle(x * side, y * side - inward, size, paint);
    neck(canvas, paint, reach.links[LINKS - 1]!, { x: 0, y: -33 }, 36.8 * joined(near) * hold);
  }
  if (since < 0) return;
  neck(
    canvas,
    paint,
    { x: 0, y: HOME * 0.55 },
    { x: 0, y: -42 },
    21.7 * (1 - ease(ramp(since, NECK[0], NECK[1])))
  );
  const points: Point[] = [];
  const settled = ease(ramp(since, REFORM[0], REFORM[1]));
  const middle = middleAt(CROSS, since);
  const breath = 1 + Math.sin(time * 2.3) * 0.012 * settled;
  const lift = Math.sin(time * 1.6) * 4 * settled;
  for (let i = 0; i < CROSS.drops; i++) {
    const p = dropAt(CROSS, since, i)!;
    points.push({
      x: middle.x + (p.x - middle.x) * breath,
      y: middle.y + (p.y - middle.y) * breath + lift,
    });
  }
  drops.setStrokeWidth(2 * mix(10, 15, ramp(since, 0, SWELL)));
  canvas.drawPoints(PointMode.Points, points, drops);
}
