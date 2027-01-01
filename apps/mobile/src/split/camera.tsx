import { CameraView, type PermissionResponse, useCameraPermissions } from 'expo-camera';
import * as ImagePicker from 'expo-image-picker';
import { type RefObject, useEffect } from 'react';
import { Linking, Pressable, StyleSheet, Text, View } from 'react-native';
import { useLayout } from '../window-regions';
import { Bar, Button, color, Copy, font } from '../ui';
import { t } from '../words/spoken';
import type { Event, ScanProblem } from './machine';
import { home } from './use-split';
import { scanProblem } from './words';

/** Asks once, the first time somebody opens the camera. */
export function useCamera(isOpen: boolean): PermissionResponse | null {
  const [permission, ask] = useCameraPermissions();
  const mustAsk = isOpen && !!permission && !permission.granted && permission.canAskAgain;
  useEffect(() => {
    if (mustAsk) void ask();
  }, [ask, mustAsk]);
  return permission;
}
export const Viewfinder = ({ camera }: { readonly camera: RefObject<CameraView | null> }) => (
  <CameraView ref={camera} style={StyleSheet.absoluteFill} facing="back" animateShutter={false} />
);

async function choose(send: (event: Event) => void) {
  const { assets } = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'] });
  const uri = assets?.[0]?.uri;
  if (uri) send({ type: 'shoot', from: uri });
}

export function CameraPage(props: {
  readonly permission: PermissionResponse | null;
  readonly problem: ScanProblem | null;
  readonly send: (event: Event) => void;
}) {
  const { permission, problem, send } = props;
  const { form, insets } = useLayout();
  const isBlocked = !!permission && !permission.granted && !permission.canAskAgain;
  const words = problem ? scanProblem(t, problem) : isBlocked ? t.bill.noCamera : null;
  return (
    <View
      style={[styles.page, form, { paddingTop: insets.top, paddingBottom: insets.bottom + 12 }]}
    >
      <Bar title={t.bill.scan} onClose={() => send({ type: 'cancel' })} />
      <View style={styles.frame} pointerEvents="none">
        {CORNERS.map((corner, i) => (
          <View key={i} style={[styles.corner, corner]} />
        ))}
      </View>
      <View style={styles.words} accessibilityLiveRegion="polite">
        {words ? (
          <Copy style={styles.problem}>{words}</Copy>
        ) : (
          <Pressable
            accessibilityRole="button"
            onPress={() => send({ type: 'search' })}
            style={({ pressed }) => [styles.join, pressed && styles.pressed]}
          >
            <Text style={styles.sideLabel} maxFontSizeMultiplier={1.3}>
              {t.bill.joinFriend}
            </Text>
          </Pressable>
        )}
      </View>
      {isBlocked ? (
        <View style={styles.settings}>
          <Button
            kind="quiet"
            label={t.openSettings}
            onPress={() => void Linking.openSettings().catch(() => {})}
          />
        </View>
      ) : null}
      <View style={styles.controls}>
        <Side
          label={t.bill.photos}
          hint={t.bill.choosePhoto}
          onPress={() => void choose(send).catch(() => {})}
        />
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t.bill.takePhoto}
          accessibilityState={{ disabled: !permission?.granted }}
          disabled={!permission?.granted}
          onPress={() => send({ type: 'shoot', from: null })}
          style={({ pressed }) => [
            styles.shutter,
            !permission?.granted && styles.off,
            pressed && styles.pressed,
          ]}
        >
          <View style={styles.button} />
        </Pressable>
        <Side
          label={t.bill.type}
          hint={t.bill.typeTotal}
          onPress={() => send({ type: 'type_total', currency: home.currency })}
        />
      </View>
    </View>
  );
}
/** `hint` is what a screen reader says instead of the short label. */
const Side = ({
  label,
  hint,
  onPress,
}: {
  readonly label: string;
  readonly hint: string;
  readonly onPress: () => void;
}) => (
  <Pressable
    accessibilityRole="button"
    accessibilityLabel={hint}
    hitSlop={8}
    onPress={onPress}
    style={({ pressed }) => [styles.side, pressed && styles.pressed]}
  >
    <Text style={styles.sideLabel} maxFontSizeMultiplier={1.3}>
      {label}
    </Text>
  </Pressable>
);

const EDGE = 3;
const CORNERS = [
  { left: 0, top: 0, borderLeftWidth: EDGE, borderTopWidth: EDGE, borderTopLeftRadius: 18 },
  { right: 0, top: 0, borderRightWidth: EDGE, borderTopWidth: EDGE, borderTopRightRadius: 18 },
  {
    left: 0,
    bottom: 0,
    borderLeftWidth: EDGE,
    borderBottomWidth: EDGE,
    borderBottomLeftRadius: 18,
  },
  {
    right: 0,
    bottom: 0,
    borderRightWidth: EDGE,
    borderBottomWidth: EDGE,
    borderBottomRightRadius: 18,
  },
] as const;
const styles = StyleSheet.create({
  page: { flex: 1 },
  frame: { flex: 1, marginHorizontal: 30, marginTop: 12 },
  corner: { position: 'absolute', width: 34, height: 34, borderColor: '#ffffff' },
  words: { minHeight: 58, paddingHorizontal: 32, justifyContent: 'center' },
  problem: { color: color.cloud },
  join: {
    alignSelf: 'center',
    height: 44,
    paddingHorizontal: 20,
    borderRadius: 22,
    justifyContent: 'center',
    backgroundColor: 'rgba(11, 7, 27, 0.62)',
  },
  settings: { paddingHorizontal: 24, paddingBottom: 12 },
  controls: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 28,
  },
  shutter: {
    width: 78,
    height: 78,
    borderRadius: 39,
    borderWidth: 4,
    borderColor: '#ffffff',
    alignItems: 'center',
    justifyContent: 'center',
  },
  button: { width: 62, height: 62, borderRadius: 31, backgroundColor: '#ffffff' },
  off: { opacity: 0.35 },
  pressed: { transform: [{ scale: 0.94 }] },
  side: {
    width: 92,
    flexShrink: 1,
    height: 48,
    borderRadius: 24,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(11, 7, 27, 0.62)',
  },
  sideLabel: { color: '#ffffff', fontFamily: font.strong, fontSize: 15 },
});
