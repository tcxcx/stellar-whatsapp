import { type NativeModule, requireOptionalNativeModule } from 'expo';
import { useEffect, useState } from 'react';
import { AppState } from 'react-native';
import { type SharedValue, useSharedValue } from 'react-native-reanimated';
import { type Nudge, readFrame, type Reading } from './feel';

declare class MagnetKit extends NativeModule<{
  onFrame(frame: Readonly<Record<string, unknown>>): void;
  onGesture(gesture: { readonly g: string; readonly speed?: number }): void;
}> {
  isAvailable(): boolean;
  start(): Promise<void>;
  stop(): Promise<void>;
}
/** Null in every build made without the licensed kit. */
const kit = requireOptionalNativeModule<MagnetKit>('MagnetKit');
export const hasMagnetKit = kit !== null;

/** Runs the sensor while the app is in front. Returns a function that stops it. */
export function listenToMagnet(
  onFrame: (frame: Readonly<Record<string, unknown>> | null) => void,
  onNudge: (nudge: Nudge) => void = () => {}
) {
  if (!kit?.isAvailable()) return () => {};
  const frames = kit.addListener('onFrame', onFrame);
  const gestures = kit.addListener('onGesture', ({ g, speed = 0 }) => {
    if (g === 'push' || g === 'pullAway') onNudge({ kind: g, speed });
  });
  const start = () => void kit.start().catch(() => {});
  const stop = () => {
    void kit.stop().catch(() => {});
    onFrame(null);
  };
  if (AppState.currentState === 'active') start();
  const app = AppState.addEventListener('change', (next) => (next === 'active' ? start() : stop()));
  return () => {
    app.remove();
    frames.remove();
    gestures.remove();
    stop();
  };
}

export type Magnet = {
  readonly reading: SharedValue<Reading | null>;
  /** Each nudge is a new object, so the drop can tell one yank from the next. */
  readonly nudge: SharedValue<Nudge | null>;
};
/**
 * A real magnet shapes the drop. Two phones side by side are too weak for the kit to notice, so it
 * cannot find anyone, and nothing here may start, end or approve a payment.
 */
export function useMagnet(active: boolean): Magnet & { readonly tooClose: boolean } {
  const reading = useSharedValue<Reading | null>(null);
  const nudge = useSharedValue<Nudge | null>(null);
  const [tooClose, setTooClose] = useState(false);
  useEffect(() => {
    if (!active) return;
    return listenToMagnet(
      (frame) => {
        const next = frame && readFrame(frame);
        reading.value = next;
        setTooClose(next?.tooClose ?? false);
      },
      (next) => {
        nudge.value = next;
      }
    );
  }, [active, nudge, reading]);
  return { reading, nudge, tooClose };
}
