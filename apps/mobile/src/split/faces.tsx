/** The letters and names that ride on the lava, one for everybody it reached. */
import { useEffect } from 'react';
import { StyleSheet, Text } from 'react-native';
import Animated, {
  type SharedValue,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';
import { clamp, HOME } from '../lava/shape';
import { color, font } from '../ui';
import { unitFor } from './draw';
import type { HostSeat } from './people';
import { initialsOf } from './people';
import type { Board } from './stage';

const SIZE = 60;
/** More arms than this leave no room for names around the drop. The list has them all. */
const NAMED = 6;

type FacesProps = {
  readonly width: number;
  readonly height: number;
  readonly seats: readonly HostSeat[];
  readonly board: Board;
  /** False once the shares run together, where a letter would only cover the money. */
  readonly shown: boolean;
};
export function Faces({ seats, board, shown, width, height }: FacesProps) {
  const letters = initialsOf(seats.map(({ name }) => name));
  const show = useSharedValue(1);
  useEffect(() => {
    show.value = withTiming(shown ? 1 : 0, { duration: 160 });
  }, [show, shown]);
  return seats.map(({ seatId, name }, i) => (
    <Face
      key={seatId}
      width={width}
      height={height}
      id={seatId}
      letter={letters[i]!}
      name={seats.length > NAMED ? null : name}
      board={board}
      show={show}
    />
  ));
}

function Face(props: {
  readonly width: number;
  readonly height: number;
  readonly id: string;
  readonly letter: string;
  readonly name: string | null;
  readonly board: Board;
  readonly show: SharedValue<number>;
}) {
  const { id, letter, name, show } = props;
  const { glass, view } = props.board;
  const { width, height } = props;
  const unit = unitFor(width, height);
  const face = useAnimatedStyle(() => {
    const { front, table } = glass.value;
    const blob = front ? undefined : table.seats[id];
    if (!blob) return { opacity: 0 };
    const y = blob.y * unit;
    const { top, bottom } = view.value;
    const isOut = blob.torn > 0.5 && (y < top || y > bottom);
    return {
      opacity: isOut ? 0 : show.value * clamp((blob.r - 8) / 10),
      transform: [
        { translateX: width / 2 + (blob.x - blob.half) * unit - SIZE / 2 },
        { translateY: y - SIZE / 2 },
      ],
    };
  });
  const label = useAnimatedStyle(() => {
    const { front, table } = glass.value;
    const blob = front ? undefined : table.seats[id];
    if (!blob) return { opacity: 0 };
    const away = blob.r + 13;
    return {
      opacity: show.value * clamp((blob.r - 18) / 5) * clamp(1 - blob.torn * 3),
      transform: [
        { translateX: width / 2 + blob.x * unit - NAME_WIDTH / 2 },
        { translateY: (blob.y + (blob.y < HOME + 10 ? -away : away)) * unit - NAME_HEIGHT / 2 },
      ],
    };
  });
  return (
    <>
      <Animated.View
        style={[styles.face, face]}
        pointerEvents="none"
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
      >
        <Text style={styles.letter} allowFontScaling={false}>
          {letter}
        </Text>
      </Animated.View>
      {name ? (
        <Animated.View style={[styles.name, label]} pointerEvents="none">
          <Text style={styles.nameText} numberOfLines={1} maxFontSizeMultiplier={1.2}>
            {name}
          </Text>
        </Animated.View>
      ) : null}
    </>
  );
}

const NAME_WIDTH = 116;
const NAME_HEIGHT = 20;
const styles = StyleSheet.create({
  face: {
    position: 'absolute',
    left: 0,
    top: 0,
    width: SIZE,
    height: SIZE,
    alignItems: 'center',
    justifyContent: 'center',
  },
  letter: { color: '#ffffff', fontFamily: font.strong, fontSize: 17 },
  name: {
    position: 'absolute',
    left: 0,
    top: 0,
    width: NAME_WIDTH,
    height: NAME_HEIGHT,
    alignItems: 'center',
    justifyContent: 'center',
  },
  nameText: { color: color.cloud, fontFamily: font.regular, fontSize: 14, lineHeight: 20 },
});
