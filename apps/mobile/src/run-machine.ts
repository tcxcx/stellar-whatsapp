import { useCallback, useRef, useState } from 'react';

type Step<State, Event, Effect> = (
  state: State,
  event: Event
) => readonly [State, readonly Effect[]];

/** Runs a state machine and its effects. Every rule about what may happen next lives in `step`. */
export function useMachine<State, Event, Effect>(
  start: State,
  step: Step<State, Event, Effect>,
  perform: (effect: Effect, send: (event: Event) => void) => void
) {
  const current = useRef(start);
  const [state, show] = useState(start);
  const latest = useRef(perform);
  latest.current = perform;
  const send = useCallback(
    (event: Event) => {
      const [next, effects] = step(current.current, event);
      if (next !== current.current) {
        current.current = next;
        show(next);
      }
      for (const effect of effects) latest.current(effect, send);
    },
    [step]
  );
  return [state, send] as const;
}
