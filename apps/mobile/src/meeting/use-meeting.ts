import { randomUUID } from 'expo-crypto';
import * as WebBrowser from 'expo-web-browser';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { useSharedValue } from 'react-native-reanimated';
import { type Api, ApiError, isRefusal } from '../api';
import { useRadio } from '../radio';
import { forget, hear, nearest, pullOf, type Signals, strongest } from './closeness';
import {
  type Effect,
  type Event,
  radioFor,
  START,
  type State,
  step,
  watchedMeeting,
} from './machine';

const RETURN_URL = 'pasillo://nearby';
const TICK_MS = 500;

export const newKey = () => randomUUID();
const beaconOf = (state: State) => ('beacon' in state ? state.beacon : null);

/** Runs the machine's effects. Every rule about what may happen next lives in machine.ts. */
export function useMeeting(api: Api, onSignedOut: () => void) {
  const current = useRef(START);
  const [state, show] = useState(START);

  const send = useCallback(
    (first: Event) => {
      const failed = (error: unknown, event: Event) => {
        if (error instanceof ApiError && error.status === 401) onSignedOut();
        dispatch(event);
      };
      const follow = (run: number, id: string) =>
        void api.readMeeting(id).then(
          (meeting) => dispatch({ type: 'view', run, meeting }),
          () => {}
        );
      function perform(effect: Effect) {
        switch (effect.do) {
          case 'command': {
            const { run, command } = effect;
            api.meeting(command).then(
              (meeting) => dispatch({ type: 'view', run, meeting }),
              (error: unknown) => {
                const code = error instanceof ApiError ? error.code : 'UNAVAILABLE';
                if (code === 'MEETING_IN_PAYMENT' && command.op === 'leave')
                  return follow(run, command.meetingId);
                failed(error, { type: 'call_failed', run, code });
              }
            );
            return;
          }
          case 'prepare': {
            const { run, meetingId, amount, key } = effect;
            api.prepare(meetingId, amount, key).then(
              ({ intentId, approvalUrl }) =>
                dispatch({ type: 'prepared', run, intentId, approvalUrl }),
              (error: unknown) =>
                failed(error, { type: 'prepare_failed', run, refused: isRefusal(error) })
            );
            return;
          }
          case 'open_sheet': {
            const url = new URL(effect.url);
            url.searchParams.set('return', 'app');
            const closed = () => dispatch({ type: 'sheet_closed', run: effect.run });
            WebBrowser.openAuthSessionAsync(url.toString(), RETURN_URL).then(closed, closed);
            return;
          }
          case 'cancel_approval':
            // Success and failure both arrive as the meeting's payment state.
            api.cancelApproval(effect.intentId, newKey()).catch(() => {});
        }
      }
      function dispatch(event: Event) {
        const [next, effects] = step(current.current, event);
        if (next !== current.current) {
          current.current = next;
          show(next);
        }
        effects.forEach(perform);
      }
      dispatch(first);
    },
    [api, onSignedOut]
  );

  // Sightings come many times a second, so they move the lava without drawing the screen again.
  const signals = useRef<Signals>({});
  const closeness = useSharedValue(0);
  const [toward, setToward] = useState<string | null>(null);
  const sense = useCallback(
    (heard: Signals, now: number) => {
      signals.current = heard;
      const beacon = beaconOf(current.current) ?? strongest(heard);
      closeness.value = pullOf(heard, beacon);
      setToward(beacon);
      send({ type: 'near', nearest: nearest(heard, now) });
    },
    [closeness, send]
  );
  const radio = radioFor(state, toward);
  useRadio(radio, {
    onHeard(beacon, rssi) {
      if (radio?.hear === 'echo' && beacon !== radio.say?.beacon) return;
      const now = Date.now();
      sense(hear(signals.current, beacon, rssi, now), now);
    },
    onBlocked: (problem) => send({ type: 'radio', problem }),
  });

  const timed = radio !== null || 'expiresAt' in state;
  useEffect(() => {
    if (!timed) {
      sense({}, Date.now());
      return;
    }
    const timer = setInterval(() => {
      const now = Date.now();
      sense(forget(signals.current, now), now);
      send({ type: 'tick', now });
    }, TICK_MS);
    return () => clearInterval(timer);
  }, [send, sense, timed]);

  const meetingId = watchedMeeting(state);
  const { run } = state;
  useEffect(() => {
    if (!meetingId) return;
    let live = true;
    let expiry: ReturnType<typeof setTimeout> | undefined;
    const read = () => {
      api.readMeeting(meetingId).then(
        (meeting) => {
          if (!live) return;
          // Nothing announces an approval that ran out of time, so read once more when it does.
          clearTimeout(expiry);
          expiry = setTimeout(read, Math.max(5_000, meeting.expiresAt - Date.now() + 500));
          send({ type: 'view', run, meeting });
        },
        (error: unknown) => {
          if (live && error instanceof ApiError && error.status === 401) onSignedOut();
        }
      );
    };
    const hangUp = api.listen(read);
    const foreground = AppState.addEventListener('change', (next) => next === 'active' && read());
    return () => {
      live = false;
      clearTimeout(expiry);
      hangUp();
      foreground.remove();
    };
  }, [api, meetingId, onSignedOut, run, send]);

  return { state, send, closeness } as const;
}
