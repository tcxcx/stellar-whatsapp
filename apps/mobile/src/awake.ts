import { activateKeepAwakeAsync, deactivateKeepAwake } from 'expo-keep-awake';
import { useEffect, useId } from 'react';

/** Keeps the screen lit while two people are lining up their phones. */
export function useAwake(active: boolean) {
  const tag = useId();
  useEffect(() => {
    if (!active) return;
    void activateKeepAwakeAsync(tag).catch(() => {});
    return () => void deactivateKeepAwake(tag).catch(() => {});
  }, [active, tag]);
}
