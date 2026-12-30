import { useCallback, useEffect, useRef, useState } from 'react';
import { useSharedValue } from 'react-native-reanimated';
import { forget, hear, pullOf, type Signals, strongest } from './meeting/closeness';
import { type Radio, type RadioProblem, useRadio } from './radio';

const TICK_MS = 500;

type Sense = {
  /** `toward` is the phone that feels nearest, for whoever has to answer it. */
  readonly radioFor: (toward: string | null) => Radio | null;
  /** The phone this one already deals with. Without it, the lava leans toward the strongest. */
  readonly partner: string | null;
  /** How many are already here. The phone that just sat down is no longer one to reach for. */
  readonly seated?: number;
  /** Keeps time without a radio, for a state that runs out. */
  readonly timed?: boolean;
  readonly onSense?: (heard: Signals, now: number) => void;
  /** Null once the radio works again. */
  readonly onRadio: (problem: RadioProblem | null) => void;
};
/**
 * Feels the phones around. Sightings come many times a second, so `closeness` moves the lava without
 * drawing the screen again.
 */
export function useSense(options: Sense) {
  const latest = useRef(options);
  latest.current = options;
  const signals = useRef<Signals>({});
  const closeness = useSharedValue(0);
  const [toward, setToward] = useState<string | null>(null);
  const sense = useCallback(
    (heard: Signals, now: number) => {
      signals.current = heard;
      const beacon = latest.current.partner ?? strongest(heard);
      closeness.value = pullOf(heard, beacon);
      setToward(beacon);
      latest.current.onSense?.(heard, now);
    },
    [closeness]
  );
  const radio = options.radioFor(toward);
  useRadio(radio, {
    onHeard(beacon, rssi) {
      if (radio?.hear === 'echo' && beacon !== radio.say?.beacon) return;
      const now = Date.now();
      sense(hear(signals.current, beacon, rssi, now), now);
    },
    onRadio: options.onRadio,
  });
  // People and tables are felt one kind at a time, so what was near before says nothing now.
  const hears = radio?.hear ?? null;
  useEffect(() => () => void (signals.current = {}), [hears]);
  // Whoever sits down has an arm of their own from that moment, so the lava stops reaching at once.
  const { seated } = options;
  useEffect(
    () => () => {
      signals.current = {};
      closeness.value = 0;
    },
    [closeness, seated]
  );
  const active = radio !== null || !!options.timed;
  useEffect(() => {
    if (!active) {
      sense({}, Date.now());
      return;
    }
    const timer = setInterval(() => {
      const now = Date.now();
      sense(forget(signals.current, now), now);
    }, TICK_MS);
    return () => clearInterval(timer);
  }, [active, sense]);
  return { closeness, toward } as const;
}
