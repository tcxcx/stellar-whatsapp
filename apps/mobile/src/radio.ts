import { type Signal, signalToUuid, uuidToSignal } from '@stellar-whatsapp/nearby';
import { useEffect, useRef, useState } from 'react';
import { bluetooth } from '../modules/nearby-beacon';
import { radioProblem, type RadioProblem } from './radio-problem';

export type { RadioProblem };
/** What a phone listens for and what it says at the same time. */
export type Radio = { readonly hear: Signal['kind']; readonly say: Signal | null };

type Listener = {
  readonly onHeard: (beacon: string, rssi: number) => void;
  readonly onRadio: (problem: RadioProblem | null) => void;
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
    let started = false;
    const blocked = (problem: RadioProblem | null) => {
      if (live && problem) latest.current.onRadio(problem);
    };
    const start = async () => {
      if (started) return;
      started = true;
      const answer = await bluetooth.requestAccess().catch(() => 'failed' as const);
      if (!live) return;
      if (answer !== 'ready') {
        started = false;
        return blocked(answer);
      }
      latest.current.onRadio(null);
      setReady(true);
      await bluetooth.startScanning().catch((error: unknown) => {
        if (!waiting) blocked(radioProblem(error, false));
      });
    };
    // Someone who turns Bluetooth on while the screen waits does not have to start again.
    const access = bluetooth.onAccess((next) => {
      if (next === 'ready') return void start();
      started = false;
      blocked(next);
    });
    const failed = bluetooth.onScanFailed(() => blocked(waiting ? null : 'failed'));
    const sightings = bluetooth.onSighting(({ uuid, rssi }) => {
      const signal = uuidToSignal(uuid);
      if (live && signal?.kind === hearing) latest.current.onHeard(signal.beacon, rssi);
    });
    void start();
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
      if (live && waiting && problem) latest.current.onRadio(problem);
    });
    return () => {
      live = false;
      void bluetooth.stopAdvertising();
    };
  }, [ready, saying, waiting]);
}
