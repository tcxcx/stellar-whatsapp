import type { AppMessage, PageMessage } from '../../../packages/nearby/src/wallet-page';

declare global {
  interface Window {
    ReactNativeWebView?: { postMessage(message: string): void };
    pasilloPage?: (message: AppMessage) => void;
  }
}

export interface PhoneApp {
  tell(message: PageMessage): void;
  /** Returns how to stop listening. */
  listen(hear: (message: AppMessage) => void): () => void;
}

export function phoneApp(): PhoneApp | null {
  const bridge = window.ReactNativeWebView;
  if (!bridge) return null;
  const listeners = new Set<(message: AppMessage) => void>();
  window.pasilloPage = (message) => {
    for (const hear of [...listeners]) hear(message);
  };
  return {
    tell(message) {
      // The keyboard would stay up over the screen that the app is about to show.
      if (message.type !== 'state') (document.activeElement as HTMLElement | null)?.blur();
      bridge.postMessage(JSON.stringify(message));
    },
    listen(hear) {
      listeners.add(hear);
      return () => void listeners.delete(hear);
    },
  };
}
