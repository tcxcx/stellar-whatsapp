import { Image, Pressable, StyleSheet } from 'react-native';
import Animated, { type SharedValue, useAnimatedStyle, withTiming } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ramp } from './lava/scene';

/** The name at the top. It clears the way as the lava reaches for the other phone. */
export function Logo(props: {
  readonly closeness: SharedValue<number>;
  /** While two phones are linked, the lava and the number use this space. */
  readonly linked: boolean;
  readonly onLongPress?: () => void;
}) {
  const { closeness, linked } = props;
  const { top } = useSafeAreaInsets();
  const style = useAnimatedStyle(() => ({
    opacity: withTiming(linked ? 0 : 1 - ramp(closeness.value, 0.3, 0.6), { duration: 180 }),
  }));
  return (
    <Animated.View style={[styles.place, { top: top + 8 }, style]}>
      <Pressable
        accessibilityRole="image"
        accessibilityLabel="Pasillo"
        onLongPress={props.onLongPress}
      >
        <Image source={require('../assets/brand.png')} style={styles.lockup} resizeMode="contain" />
      </Pressable>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  place: { position: 'absolute', alignSelf: 'center' },
  lockup: { width: 108, height: 45 },
});
