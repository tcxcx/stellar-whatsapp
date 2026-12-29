import {
  Canvas,
  Circle,
  DashPathEffect,
  Fill,
  ImageShader,
  Points,
  Shader,
  Skia,
  useImage,
  vec,
} from '@shopify/react-native-skia';
import * as Haptics from 'expo-haptics';
import { useEffect, useMemo } from 'react';
import { StyleSheet, useWindowDimensions, View } from 'react-native';
import {
  Easing,
  useDerivedValue,
  useFrameCallback,
  useReducedMotion,
  useSharedValue,
  withDelay,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';
import { layoutDots, money } from '../dots';
import {
  blobs,
  centre,
  dotAt,
  DROP_RADIUS,
  type Frame,
  homeOf,
  looseness,
  opacity,
  type Role,
} from './scene';
import { fuse, type Nudge, REST, STILL, stepFeel, tension } from './feel';
import type { Magnet } from './magnet';
import { SHADER } from './shader';

const effect = Skia.RuntimeEffect.Make(SHADER);
if (!effect) throw new Error('The drop shader did not compile');

const CROSS_MS = { sender: 1500, receiver: 1700 };
/** The receiver waits until the drop has left the sender. */
const RECEIVER_DELAY_MS = 500;
const DOT_WIDTH = 146;
const softTick = () => void Haptics.selectionAsync().catch(() => {});

export type DropProps = {
  readonly role: Role;
  /** Null draws no amount, for a receiver that has nothing to show yet. */
  readonly amount: { readonly cents: number; readonly currency: 'USD' | 'EUR' } | null;
  /** 0 to 1, from the meeting. */
  readonly pull: number;
  /** Marks where the money will land while a receiver waits. */
  readonly landing: boolean;
  readonly magnet: Magnet;
  readonly strained: boolean;
  /** Set only from a payment the server reports as confirmed. */
  readonly confirmed: boolean;
  readonly onArrive?: () => void;
};

export function Drop({
  role,
  amount,
  pull,
  landing,
  magnet,
  strained,
  confirmed,
  onArrive,
}: DropProps) {
  const { width, height } = useWindowDimensions();
  const calm = useReducedMotion();
  const note = useImage(require('../../assets/note.webp'));
  const clock = useSharedValue(0);
  const closeness = useSharedValue(pull);
  const feel = useSharedValue(calm ? STILL : REST);
  const felt = useSharedValue<Nudge | null>(magnet.nudge.value);
  const { reading, nudge } = magnet;
  const strain = useSharedValue(0);
  const cross = useSharedValue(0);

  useFrameCallback(({ timeSincePreviousFrame, timestamp }) => {
    if (calm) return;
    const seconds = Math.min(timeSincePreviousFrame ?? 0, 50) / 1000;
    clock.value += seconds;
    const fresh = nudge.value === felt.value ? null : nudge.value;
    felt.value = nudge.value;
    const goal = fuse(closeness.value, reading.value, homeOf(width, height));
    const before = feel.value.tick.level;
    feel.value = stepFeel(feel.value, goal, fresh, seconds, timestamp);
    if (feel.value.tick.level > before) scheduleOnRN(softTick);
  });
  useEffect(() => {
    closeness.value = pull;
  }, [closeness, pull]);
  useEffect(() => {
    strain.value = calm ? 0 : withSpring(strained ? 1 : 0, { damping: 15, stiffness: 120 });
  }, [calm, strain, strained]);
  useEffect(() => {
    if (!confirmed) {
      cross.value = 0;
      return;
    }
    const duration = calm ? 400 : CROSS_MS[role];
    cross.value = withDelay(
      role === 'receiver' ? RECEIVER_DELAY_MS : 0,
      withTiming(1, { duration, easing: Easing.linear })
    );
    const wait = duration + (role === 'receiver' ? RECEIVER_DELAY_MS : 0);
    const timer = setTimeout(() => onArrive?.(), wait);
    return () => clearTimeout(timer);
  }, [calm, confirmed, cross, onArrive, role]);

  const label = amount ? money(amount.cents, amount.currency) : null;
  const text = useMemo(() => (label ? layoutDots(label, DOT_WIDTH) : null), [label]);
  const frame = useDerivedValue<Frame>(() => ({
    role,
    width,
    height,
    time: clock.value,
    lean: feel.value.lean,
    strain: Math.min(1, Math.max(0, strain.value)),
    cross: cross.value,
    calm,
  }));
  const uniforms = useDerivedValue(() => {
    const at = centre(frame.value);
    return {
      size: [width, height],
      b: blobs(frame.value),
      c: [at.x, at.y],
      note: [1280, 512],
      t: frame.value.time,
      glow: frame.value.strain,
      ripple: 0.3 + tension(feel.value) * 0.7,
      lean: [feel.value.lean.x, feel.value.lean.y],
      axis: [feel.value.axis.x, feel.value.axis.y],
      wobble: feel.value.wobble,
      wave: [feel.value.waveAge, feel.value.wave],
      show: role === 'receiver' && !calm ? 1 : opacity(frame.value),
    };
  });
  /** Each dot is a round-capped line. At rest it has no length, so it is the font's own dot. */
  const filings = useDerivedValue(() => {
    if (!text) return [];
    const now = frame.value;
    const before = { ...now, cross: Math.max(0, now.cross - 0.012) };
    return text.dots.flatMap((dot) => {
      const at = dotAt(now, dot);
      const from = looseness(now, dot.seed) > 0 ? dotAt(before, dot) : at;
      return [vec(at.x, at.y), vec(from.x + 0.01, from.y)];
    });
  });
  const home = homeOf(width, height);
  const waiting = useDerivedValue(() => 0.5 * (1 - cross.value));
  const ink = useDerivedValue(() => opacity(frame.value));

  return (
    <View
      style={StyleSheet.absoluteFill}
      accessible={label !== null}
      accessibilityRole="text"
      accessibilityLabel={label ?? undefined}
      pointerEvents="none"
    >
      <Canvas style={StyleSheet.absoluteFill}>
        {note ? (
          <Fill>
            <Shader source={effect!} uniforms={uniforms}>
              <ImageShader image={note} />
            </Shader>
          </Fill>
        ) : null}
        {landing ? (
          <Circle
            cx={home.x}
            cy={home.y}
            r={DROP_RADIUS}
            style="stroke"
            strokeCap="round"
            strokeWidth={4}
            color="#b08aff"
            opacity={waiting}
          >
            <DashPathEffect intervals={[0.01, (2 * Math.PI * DROP_RADIUS) / 48]} />
          </Circle>
        ) : null}
        {text ? (
          <Points
            points={filings}
            mode="lines"
            style="stroke"
            strokeCap="round"
            strokeWidth={text.radius * 2}
            color="#ffffff"
            opacity={ink}
          />
        ) : null}
      </Canvas>
    </View>
  );
}
