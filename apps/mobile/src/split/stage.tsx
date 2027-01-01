/** The canvas behind a bill on the phone of whoever paid it, from the camera to the last payment. */
import { Canvas, createPicture, Picture, useImage } from '@shopify/react-native-skia';
import { useMemo } from 'react';
import { PixelRatio, StyleSheet, View } from 'react-native';
import {
  type SharedValue,
  useFrameCallback,
  useReducedMotion,
  useSharedValue,
} from 'react-native-reanimated';
import { type DotText, layoutDots } from '../dots';
import { money } from '../words/spoken';
import { makeBench } from '../lava/bench';
import { bench } from '../lava/one-bench';
import { makePaints } from '../lava/stage';
import type { Currency } from './bill';
import { drawTable, POURED, type Scene, unitFor } from './draw';
import { type Act, type Glass, stepGlass, stillGlass } from './glass';
import { gathered, isStill, type Line, partOf, scrolled, seatAt, setTable } from './table';

/** Screen points on both sides of a row. */
export const MARGIN = 20;
export type Box = { readonly y: number; readonly height: number };
/** What the lava and the list tell each other. */
export type Board = {
  /** Where the lava is, for the names that ride on it. */
  readonly glass: SharedValue<Glass>;
  /** Each person's row, in screen points from the top of the list's content. */
  readonly rows: SharedValue<Readonly<Record<string, Box>>>;
  readonly scroll: SharedValue<number>;
  /** The part of the screen that the list scrolls in. */
  readonly view: SharedValue<{ readonly top: number; readonly bottom: number }>;
};
export function useBoard(): Board {
  const start = useMemo(() => ({ front: null, table: setTable() }), []);
  const glass = useSharedValue<Glass>(start);
  const rows = useSharedValue<Readonly<Record<string, Box>>>({});
  const scroll = useSharedValue(0);
  const view = useSharedValue({ top: 0, bottom: 0 });
  return useMemo(() => ({ glass, rows, scroll, view }), [glass, rows, scroll, view]);
}

const DOT_WIDTH = 132;
/** The money that comes back is counted up in this many steps. */
const STEPS = 24;

type StageProps = {
  readonly width: number;
  readonly height: number;
  readonly act: Act;
  readonly photo: string | null;
  /** Written on the drop. */
  readonly amount: { readonly cents: number; readonly currency: Currency } | null;
  readonly closeness: SharedValue<number>;
  readonly board: Board;
};
export function Stage({ act, photo, amount, closeness, board, width, height }: StageProps) {
  const calm = useReducedMotion();
  const paints = useMemo(() => makePaints(height), [height]);
  const image = useImage(photo);
  const { cents, currency } = amount ?? { cents: 0, currency: 'USD' };
  const steps = act.at === 'square' ? STEPS : 1;
  const texts = useMemo<readonly DotText[]>(() => {
    if (!amount) return [];
    const first = steps === 1 ? cents : 0;
    return Array.from({ length: steps }, (_, i) =>
      layoutDots(
        money(Math.round(first + ((cents - first) * i) / Math.max(1, steps - 1)), currency),
        DOT_WIDTH
      )
    );
  }, [!amount, cents, currency, steps]);
  const ids = act.at === 'star' || act.at === 'list' ? act.ids.join() : '';
  const parts = useMemo(() => {
    const seated = ids ? ids.split(',') : [];
    const seats = seated.map((_, i) => seatAt(i, seated.length));
    return partOf(texts[0]?.dots ?? [], seats).map((i) => seated[i] ?? '');
  }, [ids, texts]);

  const { glass, rows, scroll, view } = board;
  const time = useSharedValue(0);
  const scrolledTo = useSharedValue(0);
  const isQuiet = useSharedValue(false);
  const paintedSize = useSharedValue({ width: 0, height: 0 });
  const picture = useSharedValue(useMemo(() => createPicture(() => {}), []));
  const density = PixelRatio.get();

  useFrameCallback(({ timeSincePreviousFrame }) => {
    'worklet';
    const seconds = Math.min(timeSincePreviousFrame ?? 0, 100) / 1000;
    if (!calm) time.value += seconds;
    const unit = unitFor(width, height);
    const edges = { half: width / 2 / unit, bottom: height / unit };
    const lines: Record<string, Line> = {};
    for (const [id, row] of Object.entries(rows.value))
      lines[id] = {
        left: (MARGIN - width / 2) / unit,
        width: (width - MARGIN * 2) / unit,
        y: (view.value.top - scroll.value + row.y + row.height / 2) / unit,
        height: row.height / unit,
      };
    const moved = scroll.value - scrolledTo.value;
    scrolledTo.value = scroll.value;
    const clock = Date.now();
    const now = { lines, coming: closeness.value, clock };
    const before = { ...glass.value, table: scrolled(glass.value.table, -moved / unit) };
    const after = calm
      ? stillGlass(before, act, now, edges)
      : stepGlass(before, act, now, edges, seconds);
    glass.value = after;
    const { front, table } = after;

    const pours: { line: Line; since: number }[] = [];
    if (act.at === 'list')
      for (const [id, at] of Object.entries(act.paid)) {
        const line = lines[id];
        const since = (clock - at) / 1000;
        if (line && since > -0.2 && since < POURED) pours.push({ line, since });
      }
    // A list can stay open for an hour while people pay, so it is drawn only when something moves.
    const rests = !front && act.at === 'list' && !moved && !pours.length && isStill(table);
    if (
      rests &&
      isQuiet.value &&
      paintedSize.value.width === width &&
      paintedSize.value.height === height
    )
      return;
    const surfaces = (bench.value ??= makeBench());
    if (!surfaces) return;
    isQuiet.value = rests;
    if (rests) paintedSize.value = { width, height };

    const count = act.at === 'square' ? gathered(table, act.shares) : 1;
    const wide = image ? Math.max(width / image.width(), height / image.height()) : 0;
    const box = {
      x: image ? (width - image.width() * wide) / 2 : 0,
      y: image ? (height - image.height() * wide) / 2 : 0,
      width: image ? image.width() * wide : width,
      height: image ? image.height() * wide : height,
    };
    const scene: Scene = {
      width,
      height,
      density,
      time: time.value,
      scan: front && { front, photo: image, box },
      table,
      pours,
      list:
        act.at === 'list' ? { top: view.value.top / unit, bottom: view.value.bottom / unit } : null,
      text: texts[Math.round(count * (texts.length - 1))] ?? null,
      parts,
      calm,
    };
    picture.value = createPicture(
      (canvas) => {
        'worklet';
        drawTable(canvas, surfaces, paints, scene);
      },
      { width, height }
    );
  });

  const label = amount && act.at !== 'list' ? money(cents, currency) : null;
  return (
    <View
      style={StyleSheet.absoluteFill}
      accessible={label !== null}
      accessibilityRole="text"
      accessibilityLabel={label ?? undefined}
      pointerEvents="none"
    >
      {/* Wide colour would mix the two halves of every packed field. */}
      <Canvas style={StyleSheet.absoluteFill} colorSpace="srgb">
        <Picture picture={picture} />
      </Canvas>
    </View>
  );
}
