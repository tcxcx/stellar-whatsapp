'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { deskSnapshot, type DeskSnapshot } from '@/lib/desk-snapshot';

type DeskAccess = 'connected' | 'signed-out' | 'denied' | 'signing-out' | 'sign-out-failed';

const authChanges = 'pasillo.desk.sessionChanged';

export function notifySessionChange() {
  try {
    localStorage.setItem(authChanges, 'changed');
    localStorage.removeItem(authChanges);
  } catch {
    return;
  }
}

export function useSessionChange(active: boolean) {
  useEffect(() => {
    if (!active) return;
    const refresh = (event: StorageEvent) => {
      if (event.key === authChanges && event.newValue === 'changed') window.location.reload();
    };
    window.addEventListener('storage', refresh);
    return () => window.removeEventListener('storage', refresh);
  }, [active]);
}

export function useDesk(initial: DeskSnapshot) {
  const [snapshot, setSnapshot] = useState(initial);
  const [offline, setOffline] = useState(false);
  const [access, setAccess] = useState<DeskAccess>('connected');
  const locked = access !== 'connected';
  useSessionChange(!locked);
  const pending = useRef<AbortController | null>(null);
  const request = useCallback(async (path: string, options?: RequestInit) => {
    const result = await fetch(path, { ...options, credentials: 'same-origin', cache: 'no-store' });
    if (result.status === 401) setAccess('signed-out');
    if (result.status === 403) {
      const data = await result
        .clone()
        .json()
        .catch(() => null);
      if (data?.code === 'ROLE_REQUIRED' || data?.code === 'NOT_CONNECTED') setAccess('denied');
    }
    return result;
  }, []);
  const refresh = useCallback(async () => {
    if (locked) return;
    pending.current?.abort();
    const controller = new AbortController();
    pending.current = controller;
    try {
      const response = await request('/api/approvals', { signal: controller.signal });
      if (!response.ok) {
        setOffline(true);
        return;
      }
      const next = deskSnapshot.parse(await response.json());
      if (controller.signal.aborted) return;
      if (
        next.actorId !== initial.actorId ||
        next.workspace.id !== initial.workspace.id ||
        next.expiresAt !== initial.expiresAt
      ) {
        window.location.reload();
        return;
      }
      setSnapshot(next);
    } catch {
      if (!controller.signal.aborted) setOffline(true);
    }
  }, [initial.actorId, initial.workspace.id, initial.expiresAt, locked, request]);

  useEffect(() => {
    if (locked) return;
    const expiry = window.setTimeout(
      () => setAccess('signed-out'),
      Math.max(0, Date.parse(initial.expiresAt) - Date.now())
    );
    let events: EventSource | undefined;
    const disconnect = () => {
      events?.close();
      events = undefined;
      pending.current?.abort();
    };
    const connect = () => {
      if (document.hidden || events) return;
      if (!window.EventSource) {
        setOffline(true);
        return;
      }
      const subscription = new EventSource('/api/desk-events');
      events = subscription;
      subscription.addEventListener('open', () => setOffline(false));
      subscription.addEventListener('message', (event) => {
        if (event.data === 'changed' && events === subscription) void refresh();
      });
      subscription.addEventListener('error', () => {
        subscription.close();
        if (events === subscription) {
          events = undefined;
          setOffline(true);
        }
      });
    };
    const visible = () => {
      if (document.hidden) disconnect();
      else if (!events) {
        connect();
        void refresh();
      }
    };
    connect();
    document.addEventListener('visibilitychange', visible);
    window.addEventListener('pagehide', disconnect);
    return () => {
      window.clearTimeout(expiry);
      document.removeEventListener('visibilitychange', visible);
      window.removeEventListener('pagehide', disconnect);
      disconnect();
    };
  }, [initial.expiresAt, locked, refresh]);

  const logout = useCallback(async () => {
    setAccess('signing-out');
    try {
      const response = await fetch('/api/desk-session', {
        method: 'DELETE',
        credentials: 'same-origin',
      });
      if (response.ok) {
        notifySessionChange();
        window.location.reload();
        return;
      }
      setAccess('sign-out-failed');
    } catch {
      setAccess('sign-out-failed');
    }
  }, []);
  return { snapshot, offline, access, request, refresh, logout };
}
