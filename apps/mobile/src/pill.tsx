import { useEffect } from 'react';
import { StyleSheet, Text } from 'react-native';
import Animated, {
  interpolateColor,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withSpring,
} from 'react-native-reanimated';
import { useLayout } from './window-regions';
import { homeOf } from './lava/scene';
import { color, font } from './ui';
import { t } from './words/spoken';

const WIDTH = 250;
const HEIGHT = 124;
const SMALL = 0.5;

/**
 * The number both people compare. It stands large where the money will land, then moves beside the neck
 * and lights up once the other phone has picked it. It is drawn large and scaled down, so it is sharp.
 */
export function NumberPill(props: {
  readonly number: number;
  readonly matched: boolean;
  readonly top: number;
}) {
  const { number, matched, top } = props;
  const {
    scene: { left, width },
    canvasHeight: height,
  } = useLayout();
  const calm = useReducedMotion();
  const home = homeOf(width, height);
  const edge = { x: 20 + (WIDTH * SMALL) / 2, y: top + (HEIGHT * SMALL) / 2 };
  const settled = useSharedValue(matched ? 1 : 0);
  const shown = useSharedValue(0);
  useEffect(() => {
    const spring = { stiffness: 190, damping: 21, mass: 0.9 };
    shown.value = calm ? 1 : withSpring(1, spring);
    settled.value = calm ? Number(matched) : withSpring(Number(matched), spring);
  }, [calm, matched, settled, shown]);
  const style = useAnimatedStyle(() => {
    const t = settled.value;
    return {
      opacity: shown.value,
      backgroundColor: interpolateColor(t, [0, 1], ['rgba(114, 39, 255, 0)', color.violet]),
      transform: [
        { translateX: home.x + (edge.x - home.x) * t - WIDTH / 2 },
        { translateY: home.y + (edge.y - home.y) * t - HEIGHT / 2 },
        { scale: (1 + (SMALL - 1) * t) * (0.86 + 0.14 * shown.value) },
      ],
    };
  });
  return (
    <Animated.View style={[styles.pill, { left }, style]} pointerEvents="none">
      <Text
        style={styles.number}
        accessibilityLabel={(matched ? t.nearby.sameNumber : t.nearby.yourNumber)(
          [...String(number)].join(' ')
        )}
      >
        {number}
      </Text>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  pill: {
    position: 'absolute',
    top: 0,
    width: WIDTH,
    height: HEIGHT,
    borderRadius: HEIGHT / 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  number: {
    color: color.cloud,
    fontFamily: font.strong,
    fontSize: 88,
    lineHeight: 106,
    letterSpacing: 2,
    fontVariant: ['tabular-nums'],
  },
});
