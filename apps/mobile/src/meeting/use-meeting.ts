import { randomUUID } from 'expo-crypto';
import { beaconToUuid, uuidToBeacon } from '@stellar-whatsapp/nearby';
import * as WebBrowser from 'expo-web-browser';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';
import * as Bluetooth from '../../modules/nearby-beacon';
import { type Api, ApiError, isRefusal } from '../api';
import { radioProblem, type RadioProblem } from './radio-problem';
import { type Effect, type Event, radioFor, START, step, watchedMeeting } from './machine';

const RETURN_URL = 'pasillo://nearby';
const TICK_MS = 500;

export const newKey = () => randomUUID();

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

  const radio = radioFor(state);
  const beacon = radio.mode === 'advertise' ? radio.beacon : null;
  useEffect(() => {
    if (radio.mode === 'off') return;
    let live = true;
    const blocked = (problem: RadioProblem | null) => {
      if (live && problem) send({ type: 'radio', problem });
    };
    const access = Bluetooth.addAccessListener((next) => blocked(next === 'ready' ? null : next));
    const sightings = Bluetooth.addSightingListener(({ uuid, rssi }) => {
      const heard = uuidToBeacon(uuid);
      if (live && heard) send({ type: 'heard', beacon: heard, rssi, now: Date.now() });
    });
    void (async () => {
      try {
        const answer = await Bluetooth.requestAccess();
        if (!live) return;
        if (answer !== 'ready') return blocked(answer);
        await (beacon
          ? Bluetooth.startAdvertising(beaconToUuid(beacon))
          : Bluetooth.startScanning());
      } catch (error) {
        blocked(radioProblem(error, beacon !== null));
      }
    })();
    return () => {
      live = false;
      access.remove();
      sightings.remove();
      void (beacon ? Bluetooth.stopAdvertising() : Bluetooth.stopScanning());
    };
  }, [beacon, radio.mode, send]);

  const timed = 'signals' in state || 'expiresAt' in state;
  useEffect(() => {
    if (!timed) return;
    const timer = setInterval(() => send({ type: 'tick', now: Date.now() }), TICK_MS);
    return () => clearInterval(timer);
  }, [send, timed]);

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
          expiry = setTimeout(
            read,
            Math.max(5_000, Date.parse(meeting.expiresAt) - Date.now() + 500)
          );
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

  return [state, send] as const;
}
