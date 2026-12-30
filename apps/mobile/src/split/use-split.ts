import type { CameraView } from 'expo-camera';
import { getLocales } from 'expo-localization';
import { useCallback, useRef, useState } from 'react';
import { type Api, ApiError, isRefusal } from '../api';
import { newKey, openApproval } from '../approval';
import type { Signals } from '../meeting/closeness';
import type { RadioProblem } from '../radio';
import { useMachine } from '../run-machine';
import { useSense } from '../sense';
import { useWatch } from '../watch';
import { homeOf, judge } from './bill';
import { type Effect, type Event, radioFor, START, step, watchedSplit } from './machine';
import { photoFrom, readBill } from './read';

const POLL_MS = 60_000;
export const home = homeOf(getLocales()[0]?.regionCode);

export function useSplit(api: Api, onSignedOut: () => void) {
  const camera = useRef<CameraView>(null);
  const [radioProblem, setRadioProblem] = useState<RadioProblem | null>(null);

  function perform(effect: Effect, send: (event: Event) => void) {
    const failed = (error: unknown, event: Event) => {
      if (error instanceof ApiError && error.status === 401) onSignedOut();
      send(event);
    };
    switch (effect.do) {
      case 'take': {
        const { run, from } = effect;
        void (async () => {
          const uri = from ?? (await camera.current?.takePictureAsync())?.uri;
          if (!uri) throw new Error('The camera is closed');
          send({ type: 'photo', run, photo: await photoFrom(uri) });
        })().catch(() => send({ type: 'read_failed', run }));
        return;
      }
      case 'read': {
        const { run, photo } = effect;
        readBill(photo, api).then(
          (receipt) => send({ type: 'read', run, reading: judge(receipt, home) }),
          (error: unknown) => failed(error, { type: 'read_failed', run })
        );
        return;
      }
      case 'command':
      case 'load': {
        const { run } = effect;
        const reply =
          effect.do === 'load' ? api.readSplit(effect.splitId) : api.split(effect.command);
        reply.then(
          (split) => send({ type: 'view', run, split }),
          (error: unknown) => {
            const code = error instanceof ApiError ? error.code : 'UNAVAILABLE';
            failed(error, { type: 'call_failed', run, code });
          }
        );
        return;
      }
      case 'prepare': {
        const { run, requestId, key } = effect;
        api.review({ kind: 'pay', id: requestId }, key).then(
          ({ intentId, approvalUrl }) => send({ type: 'prepared', run, intentId, approvalUrl }),
          (error: unknown) =>
            failed(error, { type: 'prepare_failed', run, refused: isRefusal(error) })
        );
        return;
      }
      case 'open_sheet':
        void openApproval(effect.url).then(() => send({ type: 'sheet_closed', run: effect.run }));
        return;
      case 'cancel_approval':
        // Success and failure both arrive as the state of this person's seat.
        api.cancelApproval(effect.intentId, newKey()).catch(() => {});
    }
  }
  const [state, send] = useMachine(START, step, perform);

  const sense = useCallback(
    (heard: Signals, now: number) => send({ type: 'sense', heard, now }),
    [send]
  );
  const { closeness } = useSense({
    radioFor: (toward) => radioFor(state, toward),
    partner:
      state.at === 'joining' || state.at === 'guest'
        ? state.beacon
        : state.at === 'hosting'
          ? (state.split.table?.beacon ?? null)
          : null,
    seated: state.at === 'hosting' ? state.split.seats.length : 0,
    onSense: state.at === 'searching' ? sense : undefined,
    // The code and the link still work, so this is a note on the screen and never a dead end.
    onRadio: setRadioProblem,
  });

  const splitId = watchedSplit(state);
  const { run } = state;
  useWatch({
    api,
    key: splitId && `${run} ${splitId}`,
    read: () => api.readSplit(splitId!),
    onRead: (split) => send({ type: 'view', run, split }),
    until: (split) =>
      Math.min(
        Date.now() + POLL_MS,
        (split.role === 'host' && split.table?.expiresAt) || Number.POSITIVE_INFINITY
      ),
    onSignedOut,
  });

  return { state, send, sense, closeness, camera, radioProblem } as const;
}
export type SplitFlow = ReturnType<typeof useSplit>;
