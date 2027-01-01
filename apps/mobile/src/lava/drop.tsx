import { Canvas, createPicture, Picture } from '@shopify/react-native-skia';
import * as Haptics from 'expo-haptics';
import { useEffect, useMemo } from 'react';
import { PixelRatio, StyleSheet, View } from 'react-native';
import {
  SensorType,
  type SharedValue,
  useAnimatedSensor,
  useFrameCallback,
  useReducedMotion,
  useSharedValue,
} from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';
import { useLayout } from '../window-regions';
import { layoutDots } from '../dots';
import { money } from '../words/spoken';
import { fuse, nextTick, type Nudge, type Tick } from './feel';
import { makeBench } from './bench';
import type { Magnet } from './magnet';
import { bench } from './one-bench';
import { lava } from './one-lava';
import { CROSS, ridersOf } from './pour';
import { nearness, restFor, type Role, stepReach } from './reach';
import { type Frame, homeOf, LANDED, LET_GO, scaleOf } from './scene';
import { HOME, type Point } from './shape';
import { drawStage, makePaints } from './stage';

const DOT_WIDTH = 132;
/** Milliseconds without a drop on screen, after which it does not matter where it was. */
const FORGOTTEN = 250;
/** Seconds. */
const FILLS_IN = 0.7;
const DRAINS_IN = 0.3;
const APPEARS_IN = 0.35;
const softTick = () => void Haptics.selectionAsync().catch(() => {});
const heavy = () => void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Heavy).catch(() => {});

export type DropProps = {
  readonly role: Role;
  /** Null draws no amount, for a receiver that has nothing to show yet. */
  readonly amount: { readonly cents: number; readonly currency: 'USD' | 'EUR' } | null;
  /** How near the other phone feels, 0 to 1. */
  readonly closeness: SharedValue<number>;
  /** The least the lava reaches. At 1 the two phones are linked and nothing else steers it. */
  readonly hold: number;
  /** Marks where the money will land while a receiver waits. */
  readonly landing: boolean;
  readonly magnet: Magnet;
  /** Where on the screen it wells up from. Its own place, unless somebody says otherwise. */
  readonly from?: Point | null;
  /** Lets the lava run out, to make room for something else. It wells up again afterwards. */
  readonly drained?: boolean;
  /**
   * When the money is let go, on this phone's clock. Both phones get the same moment.
   * Set only from a payment the server reports as confirmed.
   */
  readonly letGoAt: number | null;
  readonly onArrive?: () => void;
};

export function Drop({
  role,
  amount,
  closeness,
  hold,
  landing,
  magnet,
  from = null,
  drained = false,
  letGoAt,
  onArrive,
}: DropProps) {
  const { scene, canvasHeight: height } = useLayout();
  const { width, left } = scene;
  const calm = useReducedMotion();
  const paints = useMemo(() => makePaints(height), [height]);
  const label = amount ? money(amount.cents, amount.currency) : null;
  const text = useMemo(() => (label ? layoutDots(label, DOT_WIDTH) : null), [label]);
  const riders = useMemo(() => (text ? ridersOf(CROSS, text.dots, HOME) : []), [text]);

  const { reading, nudge } = magnet;
  const motion = useAnimatedSensor(SensorType.ACCELEROMETER);
  const held = useSharedValue<Point>({ x: 0, y: 0 });
  const felt = useSharedValue<Nudge | null | undefined>(undefined);
  const { reach, time, full, drawnAt } = lava;
  const rest = useMemo(() => restFor(role), [role]);
  const since = useSharedValue(-1);
  const tick = useSharedValue<Tick>({ level: 0, at: 0 });
  const ink = useSharedValue(0);
  const picture = useSharedValue(useMemo(() => createPicture(() => {}), []));
  const density = PixelRatio.get();
  const unit = scaleOf(height);
  const source = from && { x: (from.x - left - width / 2) / unit, y: from.y / unit };

  useFrameCallback(({ timeSincePreviousFrame, timestamp }) => {
    'worklet';
    const seconds = Math.min(timeSincePreviousFrame ?? 0, 100) / 1000;
    if (!calm) time.value += seconds;
    const isStale = timestamp - drawnAt.value > FORGOTTEN;
    // Once the money is across there is nothing left here to reach with.
    const isEmpty = role === 'sender' && since.value > LANDED;
    if (isStale || isEmpty || lava.role.value !== role) reach.value = rest;
    if (isStale) full.value = 0;
    lava.role.value = role;
    drawnAt.value = timestamp;
    const waited = since.value;
    if (waited > -1) {
      since.value = waited + seconds;
      if (waited < 0 && since.value >= 0) scheduleOnRN(heavy);
    }
    // A nudge from before this drop was on screen does not count.
    const fresh = felt.value === undefined || nudge.value === felt.value ? null : nudge.value;
    felt.value = nudge.value;
    if (!calm && !isEmpty) {
      const goal =
        hold === 1
          ? { x: 0, y: -1 }
          : fuse(Math.max(hold, closeness.value), reading.value, homeOf(width, height));
      // iOS counts gravity and Android does not, so whatever stays the same is taken out.
      const { x, y } = motion.sensor.value;
      const settle = 1 - Math.exp(-seconds / 0.4);
      const still = {
        x: held.value.x + (x - held.value.x) * settle,
        y: held.value.y + (y - held.value.y) * settle,
      };
      held.value = still;
      const shove = { x: x - still.x, y: y - still.y };
      reach.value = stepReach(reach.value, goal, role, fresh, shove, seconds);
      const before = tick.value;
      tick.value = nextTick(before, nearness(reach.value), timestamp);
      if (tick.value.level > before.level) scheduleOnRN(softTick);
    }
    if (role === 'receiver') full.value = since.value > LANDED ? 1 : 0;
    else if (since.value > LET_GO) full.value = 0;
    else if (drained) full.value = Math.max(0, full.value - seconds / DRAINS_IN);
    else full.value = calm ? 1 : Math.min(1, full.value + seconds / FILLS_IN);
    ink.value = text ? Math.min(1, ink.value + seconds / APPEARS_IN) : 0;
    const table = (bench.value ??= makeBench());
    if (!table) return;
    const frame: Frame = {
      role,
      time: time.value,
      reach: reach.value,
      since: since.value,
      full: full.value,
      from: source,
      calm,
    };
    picture.value = createPicture(
      (canvas) => {
        'worklet';
        drawStage(canvas, table, paints, {
          width,
          height,
          density,
          frame,
          landing,
          text,
          ink: ink.value,
          riders,
        });
      },
      { width, height }
    );
  });
  useEffect(() => {
    if (letGoAt === null) {
      since.value = -1;
      return;
    }
    // A phone that hears late joins the pour where it already is, so both show the same moment.
    const late = (Date.now() - letGoAt) / 1000;
    since.value = Math.max(-0.99, late);
    const timer = setTimeout(() => onArrive?.(), Math.max(0, (LANDED - late) * 1000));
    return () => clearTimeout(timer);
  }, [letGoAt, onArrive, since]);

  return (
    <View
      style={[StyleSheet.absoluteFill, scene, { height }]}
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
