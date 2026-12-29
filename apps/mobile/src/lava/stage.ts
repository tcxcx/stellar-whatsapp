/** Everything on the glass behind the words: the night, the rings, the lava and the amount. */
import {
  PaintStyle,
  PointMode,
  type SkCanvas,
  Skia,
  type SkPaint,
  type SkPoint,
  StrokeCap,
  TileMode,
} from '@shopify/react-native-skia';
import type { DotText } from '../dots';
import { shapes } from './body';
import type { Bench } from './bench';
import { drawLiquid } from './liquid';
import { nearness } from './reach';
import {
  amountScale,
  dotAt,
  type Frame,
  homeOf,
  isPouring,
  opacity,
  ramp,
  REFORMED,
  scaleOf,
  showsAmount,
  softness,
  turnedFrom,
} from './scene';
import { clamp, HOME, mix, RADIUS } from './shape';

const stroke = (color: string, width: number) => {
  const paint = Skia.Paint();
  paint.setAntiAlias(true);
  paint.setStyle(PaintStyle.Stroke);
  paint.setStrokeCap(StrokeCap.Round);
  paint.setColor(Skia.Color(color));
  paint.setStrokeWidth(width);
  return paint;
};
export type Paints = {
  readonly night: SkPaint;
  readonly ring: SkPaint;
  readonly landing: SkPaint;
  readonly drops: SkPaint;
  readonly amount: SkPaint;
  readonly dot: SkPaint;
};
export function makePaints(height: number): Paints {
  const night = Skia.Paint();
  night.setShader(
    Skia.Shader.MakeLinearGradient(
      { x: 0, y: 0 },
      { x: 0, y: height },
      ['#1d0a47', '#07031a', '#05030d', '#1b0544'].map((color) => Skia.Color(color)),
      [0, 0.34, 0.66, 1],
      TileMode.Clamp
    )
  );
  const dot = Skia.Paint();
  dot.setAntiAlias(true);
  dot.setColor(Skia.Color('#ffffff'));
  return {
    night,
    dot,
    ring: stroke('#7a3bff', 2.5),
    landing: stroke('#a58be0', 3.3),
    drops: stroke('#ffffff', 15),
    amount: stroke('#ffffff', 3),
  };
}

const LANDING: readonly SkPoint[] = Array.from({ length: 42 }, (_, i) => ({
  x: Math.cos((i / 42) * Math.PI * 2) * RADIUS,
  y: HOME + Math.sin((i / 42) * Math.PI * 2) * RADIUS,
}));

export type Stage = {
  readonly width: number;
  readonly height: number;
  /** Screen pixels in one point. */
  readonly density: number;
  readonly frame: Frame;
  /** Marks where the money will land while a receiver waits. */
  readonly landing: boolean;
  readonly text: DotText | null;
  /** How much of the amount can be seen, 0 to 1. It never just pops up. */
  readonly ink: number;
  /** The drop each dot of the amount rides across. */
  readonly riders: readonly number[];
};

export function drawStage(canvas: SkCanvas, bench: Bench, paints: Paints, stage: Stage) {
  'worklet';
  const { width, height, frame, text } = stage;
  const { role, since, time } = frame;
  const unit = scaleOf(height);
  const near = nearness(frame.reach);
  const pouring = isPouring(frame);
  const sending = role === 'sender';
  canvas.drawPaint(paints.night);
  canvas.save();
  canvas.translate(homeOf(width, height).x, 0);
  canvas.scale(unit, unit);

  const charge = pouring ? (sending ? 1 - clamp((since - 1.33) / 0.93) : 1) : near;
  for (let k = 0; k < 3; k++) {
    const out = (time * 0.375 + k / 3) % 1;
    paints.ring.setAlphaf((1 - out) * (0.14 + charge * 0.3));
    canvas.drawCircle(0, HOME, 108.6 + out * 275.7, paints.ring);
  }
  if (stage.landing) {
    paints.landing.setAlphaf(0.8 * (1 - clamp((since - 0.67) / 1.4)));
    canvas.drawPoints(PointMode.Points, LANDING as SkPoint[], paints.landing);
  }

  drawLiquid(
    canvas,
    bench,
    (mask, white) => {
      'worklet';
      shapes(mask, white, frame, paints.drops);
    },
    {
      soft: softness(frame.calm ? -1 : since),
      glow: mix(0.9, 1.1, pouring ? 1 : near),
      show: opacity(frame),
      pixel: 1 / (stage.density * unit),
      turned: frame.calm ? 0 : turnedFrom(frame),
    }
  );

  if (text && showsAmount(frame)) {
    const size = amountScale(frame);
    const before = { ...frame, since: since - 1 / 60 };
    // At rest a dot has no length. While it rides, it is drawn along the way it came.
    const streaks = pouring && since < REFORMED;
    const points: SkPoint[] = [];
    for (let i = 0; i < text.dots.length; i++) {
      const dot = text.dots[i]!;
      const rider = stage.riders[i] ?? 0;
      const at = dotAt(frame, dot, rider);
      const from = streaks && since > 1 / 60 ? dotAt(before, dot, rider) : at;
      points.push(at, { x: from.x + 0.01, y: from.y });
    }
    paints.amount.setStrokeWidth(text.radius * 2 * size);
    paints.amount.setAlphaf(
      opacity(frame) * stage.ink * (sending && !pouring ? ramp(frame.full, 0.5, 1) : 1)
    );
    canvas.drawPoints(PointMode.Lines, points, paints.amount);
  }
  canvas.restore();
}
