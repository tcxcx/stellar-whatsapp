/** Everything on the glass behind the words while a bill is shared. It is one body of lava throughout. */
import {
  BlendMode,
  PointMode,
  type SkCanvas,
  Skia,
  type SkImage,
  type SkPaint,
  type SkPoint,
} from '@shopify/react-native-skia';
import type { DotText } from '../dots';
import { ROW } from '../lava/baked';
import type { Bench } from '../lava/bench';
import { drawLiquid } from '../lava/liquid';
import { dropAt, FILL, lengthOf, levelAt } from '../lava/pour';
import { ease, ramp, scaleOf, SWELL } from '../lava/scene';
import { clamp, mix, type Point, RADIUS } from '../lava/shape';
import type { Paints } from '../lava/stage';
import { drawFront, type Front, isCovered } from './front';
import { type Blob, type Line, neckAt, type Table, tailOf } from './table';

export type Scan = {
  readonly front: Front;
  readonly photo: SkImage | null;
  /** Where the photo lies on the screen. */
  readonly box: {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
  };
};
export type Scene = {
  readonly width: number;
  readonly height: number;
  /** Screen pixels in one point. */
  readonly density: number;
  /** Seconds. */
  readonly time: number;
  readonly scan: Scan | null;
  readonly table: Table;
  /** The shares that are landing now, by the seconds since each was let go. */
  readonly pours: readonly { readonly line: Line; readonly since: number }[];
  /** Where the list scrolls, in the lava's own points. Nothing rests outside it. */
  readonly list: { readonly top: number; readonly bottom: number } | null;
  readonly text: DotText | null;
  /** The person each dot of the amount leaves with. */
  readonly parts: readonly string[];
  readonly calm: boolean;
};

/** Screen points per lava point. A short, wide phone is covered from edge to edge too. */
export const unitFor = (width: number, height: number) => {
  'worklet';
  return Math.max(scaleOf(height), width / 440, height / 880);
};

const HALF = 32;
const erase = Skia.Paint();
erase.setBlendMode(BlendMode.Clear);
erase.setAntiAlias(true);
const emptyPath = () => {
  'worklet';
  return Skia.PathBuilder.Make();
};
const SHARP = 5.5;
const FLOWING = lengthOf(FILL);
/** Seconds until a share has landed, its line is full, and its edge is sharp again. */
export const POURED = FLOWING + 0.5;
/** The drops of a pour melt together, and the line they leave behind is sharp again. */
const soften = (since: number) => {
  'worklet';
  return mix(SHARP, 10, ramp(since, -0.2, 0) * (1 - ramp(since, FLOWING - 0.6, POURED)));
};
/** Blur swells a shape and would close the gap between two lines, so each one draws in a little. */
const drawnIn = (soft: number) => {
  'worklet';
  return (soft - SHARP) * 0.85;
};

const isResting = ({ torn, far }: Blob) => {
  'worklet';
  return torn > 0.98 && far < 3;
};
function drawBlob(canvas: SkCanvas, paint: SkPaint, blob: Blob, soft: number) {
  'worklet';
  const { x, y, vx, vy, half } = blob;
  const r = half > 0.5 ? blob.r - drawnIn(soft) : blob.r;
  if (r < 0.5) return;
  if (half > 0.5) {
    const box = Skia.XYWHRect(x - half - r, y - r, (half + r) * 2, r * 2);
    canvas.drawRRect(Skia.RRectXY(box, r, r), paint);
    return;
  }
  const speed = Math.sqrt(vx * vx + vy * vy) || 1;
  const tail = tailOf(blob);
  for (let k = 0; k <= 6; k++) {
    const u = k / 6;
    const back = (tail * u) / speed;
    canvas.drawCircle(x - vx * back, y - vy * back, r * (1 - 0.68 * u), paint);
  }
}

function drawBody(
  canvas: SkCanvas,
  paint: SkPaint,
  { middle, seats }: Table,
  time: number,
  soft: number
) {
  'worklet';
  if (middle.r > 0.5) {
    const breath = 1 + Math.sin(time * 2.3) * 0.012;
    canvas.drawCircle(middle.x, middle.y, middle.r * breath, paint);
  }
  let i = 0;
  for (const blob of Object.values(seats)) {
    i++;
    if (!isResting(blob)) drawBlob(canvas, paint, blob, soft);
    if (blob.tie < 0.03) continue;
    const dx = blob.x - middle.x;
    const dy = blob.y - middle.y;
    const length = Math.sqrt(dx * dx + dy * dy) || 1;
    const sway = (4 * Math.sin(time * 1.9 + i * 1.7) * blob.tie) / length;
    for (let k = 0; k <= 16; k++) {
      const u = k / 16;
      const r = neckAt(u, middle, blob, length);
      const off = Math.sin(u * Math.PI) * sway;
      if (r > 0.5)
        canvas.drawCircle(middle.x + dx * u - dy * off, middle.y + dy * u + dx * off, r, paint);
    }
  }
}

/** The share falls through the top edge, where phones touch, and runs into that person's line. */
function drawPour(canvas: SkCanvas, drops: SkPaint, line: Line, since: number) {
  'worklet';
  const points: SkPoint[] = [];
  const down = line.y / ROW.y;
  const across = line.width / ROW.width;
  for (let i = 0; i < FILL.drops; i++) {
    const p = dropAt(FILL, since, i);
    if (!p) continue;
    const inLine = line.left + (p.x - ROW.left) * across;
    points.push({
      x: mix(p.x, inLine, clamp(p.y / ROW.y)),
      y: p.y > 0 ? p.y * down : p.y,
    });
  }
  if (!points.length) return;
  drops.setStrokeWidth(2 * mix(10, 14, ramp(since, 0, SWELL)));
  canvas.drawPoints(PointMode.Points, points, drops);
}
function drawLevel(canvas: SkCanvas, paint: SkPaint, line: Line, level: number, soft: number) {
  'worklet';
  if (level < 0.004) return;
  const { left, width, y, height } = line;
  const long = Math.max(Math.min(height, width * level * 4), width * level);
  const tall = Math.max(2, height * Math.min(1, level * 14) - drawnIn(soft) * 2);
  const box = Skia.XYWHRect(left, y - tall / 2, long, tall);
  canvas.drawRRect(Skia.RRectXY(box, tall / 2, tall / 2), paint);
}

/** Where a dot of the amount is. It leaves with the share it belongs to, and fades before that lands. */
function dotIn({ middle, seats }: Table, dot: Point, part: string | undefined) {
  'worklet';
  const whole = middle.r / RADIUS;
  const blob = part === undefined ? undefined : seats[part];
  const loose = blob ? ease(blob.torn) : 0;
  if (!blob || loose < 0.002)
    return { x: middle.x + dot.x * whole, y: middle.y + dot.y * whole, size: whole, show: 1 };
  const size = mix(Math.max(whole, 0.6), 0.24, loose);
  return {
    x: mix(middle.x, blob.x, loose) + dot.x * size,
    y: mix(middle.y, blob.y, loose) + dot.y * size,
    size,
    show: 1 - ramp(blob.torn, 0.85, 0.985),
  };
}

export function drawTable(canvas: SkCanvas, bench: Bench, paints: Paints, scene: Scene) {
  'worklet';
  const { width, height, time, scan, table, text, calm } = scene;
  const unit = unitFor(width, height);
  const covered = !scan || isCovered(scan.front);
  const { middle } = table;
  if (covered) canvas.drawPaint(paints.night);
  canvas.save();
  canvas.translate(width / 2, 0);
  canvas.scale(unit, unit);

  const presence = clamp(middle.r / RADIUS) * (scan ? ramp(scan.front.melt, 0.8, 1) : 1);
  for (let k = 0; k < 3 && presence > 0.02; k++) {
    const out = (time * 0.375 + k / 3) % 1;
    paints.ring.setAlphaf((1 - out) * 0.26 * presence);
    canvas.drawCircle(middle.x, middle.y, 108.6 + out * 275.7, paints.ring);
  }

  let soft = SHARP;
  if (!calm) for (const { since } of scene.pours) soft = Math.max(soft, soften(since));
  if (scan || middle.r > 0.5 || scene.pours.length || Object.keys(table.seats).length)
    drawLiquid(
      canvas,
      bench,
      (mask, white) => {
        'worklet';
        if (scan) {
          drawFront(mask, white, erase, scan.front, emptyPath);
          return;
        }
        drawBody(mask, white, table, calm ? 0 : time, soft);
        if (!calm)
          for (const { line, since } of scene.pours)
            if (since >= 0 && since < FLOWING) drawPour(mask, paints.drops, line, since);
        mask.save();
        if (scene.list) {
          const { top, bottom } = scene.list;
          mask.clipRect(Skia.XYWHRect(-HALF * 10, top, HALF * 20, bottom - top), 1, true);
        }
        for (const blob of Object.values(table.seats))
          if (isResting(blob)) drawBlob(mask, white, blob, soft);
        for (const { line, since } of scene.pours)
          drawLevel(mask, white, line, calm ? 1 : levelAt(FILL, since), soft);
        mask.restore();
      },
      { soft, glow: 1, show: 1, pixel: 1 / (scene.density * unit), turned: 0 },
      scan && {
        photo: scan.photo,
        box: {
          x: (scan.box.x - width / 2) / unit,
          y: scan.box.y / unit,
          width: scan.box.width / unit,
          height: scan.box.height / unit,
        },
        melt: scan.front.melt,
        shrink: scan.front.shrink,
        time,
      }
    );

  const written = scan ? ramp(scan.front.melt, 0.55, 0.9) : ramp(middle.r, 24, 44);
  if (text) {
    for (let i = 0; i < text.dots.length; i++) {
      const at = dotIn(table, text.dots[i]!, scene.parts[i]);
      const show = at.show * (at.size < 0.6 ? at.show : written);
      if (show < 0.02) continue;
      paints.dot.setAlphaf(show);
      canvas.drawCircle(at.x, at.y, text.radius * at.size, paints.dot);
    }
  }
  canvas.restore();
}
