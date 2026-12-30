import { useEffect, useRef } from 'react';
import { AppState } from 'react-native';
import { type Api, ApiError } from './api';

type Watched<T> = {
  readonly api: Api;
  /** Null watches nothing, and a new key starts over. */
  readonly key: string | null;
  readonly read: () => Promise<T>;
  readonly onRead: (value: T) => void;
  readonly onFailed?: () => void;
  /** When it changes by itself, on this phone's clock. Nothing announces that something ran out. */
  readonly until: (value: T) => number;
  readonly onSignedOut: () => void;
};
/** Reads now, whenever the server says that something changed, and when the app comes back. */
export function useWatch<T>(watched: Watched<T>) {
  const latest = useRef(watched);
  latest.current = watched;
  const { api, key } = watched;
  useEffect(() => {
    if (key === null) return;
    let live = true;
    let expiry: ReturnType<typeof setTimeout> | undefined;
    const read = () => {
      latest.current.read().then(
        (value) => {
          if (!live) return;
          const { onRead, until } = latest.current;
          clearTimeout(expiry);
          expiry = setTimeout(read, Math.max(5_000, until(value) - Date.now() + 500));
          onRead(value);
        },
        (error: unknown) => {
          if (!live) return;
          if (error instanceof ApiError && error.status === 401) latest.current.onSignedOut();
          else latest.current.onFailed?.();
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
  }, [api, key]);
}
