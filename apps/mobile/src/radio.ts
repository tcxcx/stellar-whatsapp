import { type Signal, signalToUuid, uuidToSignal } from '@stellar-whatsapp/nearby';
import { useEffect, useRef, useState } from 'react';
import { bluetooth } from '../modules/nearby-beacon';
import { radioProblem, type RadioProblem } from './radio-problem';

export type { RadioProblem };
/** What a phone listens for and what it says at the same time. */
export type Radio = { readonly hear: Signal['kind']; readonly say: Signal | null };

type Listener = {
  readonly onHeard: (beacon: string, rssi: number) => void;
  readonly onBlocked: (problem: RadioProblem) => void;
};
/**
 * Whoever waits to be found must be able to speak, and whoever searches must be able to hear. The
 * other half only lets a phone feel the other one coming, so losing it is not a problem to report.
 */
export function useRadio(radio: Radio | null, listener: Listener) {
  const latest = useRef(listener);
  latest.current = listener;
  const [ready, setReady] = useState(false);
  const hearing = radio?.hear ?? null;
  const saying = radio?.say ? signalToUuid(radio.say) : null;
  const waiting = hearing === 'echo';

  useEffect(() => {
    if (!hearing) return;
    let live = true;
    const blocked = (problem: RadioProblem | null) => {
      if (live && problem) latest.current.onBlocked(problem);
    };
    const access = bluetooth.onAccess((next) => blocked(next === 'ready' ? null : next));
    const failed = bluetooth.onScanFailed(() => blocked(waiting ? null : 'failed'));
    const sightings = bluetooth.onSighting(({ uuid, rssi }) => {
      const signal = uuidToSignal(uuid);
      if (live && signal?.kind === hearing) latest.current.onHeard(signal.beacon, rssi);
    });
    void (async () => {
      const answer = await bluetooth.requestAccess().catch(() => 'failed' as const);
      if (!live) return;
      if (answer !== 'ready') return blocked(answer);
      setReady(true);
      await bluetooth.startScanning().catch((error: unknown) => {
        if (!waiting) blocked(radioProblem(error, false));
      });
    })();
    return () => {
      live = false;
      setReady(false);
      access.remove();
      failed.remove();
      sightings.remove();
      void bluetooth.stopScanning();
    };
  }, [hearing, waiting]);

  useEffect(() => {
    if (!ready || !saying) return;
    let live = true;
    bluetooth.startAdvertising(saying).catch((error: unknown) => {
      const problem = radioProblem(error, true);
      if (live && waiting && problem) latest.current.onBlocked(problem);
    });
    return () => {
      live = false;
      void bluetooth.stopAdvertising();
    };
  }, [ready, saying, waiting]);
}
