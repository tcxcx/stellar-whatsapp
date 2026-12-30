import type { Bluetooth, Sighting } from './index';

/**
 * Bluetooth for simulators, which have none. `bun run local:air` carries what each one says to the
 * others and decides how far apart they are. Development only.
 */
export function throughTheComputer(url: string): Bluetooth {
  const listeners = new Set<(sighting: Sighting) => void>();
  const self: { says: string | null; hears: boolean } = { says: null, hears: false };
  let socket: WebSocket;
  const tell = () => {
    if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(self));
  };
  const connect = () => {
    socket = new WebSocket(url);
    socket.onopen = tell;
    socket.onmessage = ({ data }) => {
      const sighting: Sighting = JSON.parse(String(data));
      for (const listener of listeners) listener(sighting);
    };
    socket.onclose = () => setTimeout(connect, 1_000);
  };
  connect();
  const change = async (next: Partial<typeof self>) => {
    Object.assign(self, next);
    tell();
  };
  return {
    isAllowed: () => true,
    requestAccess: async () => 'ready',
    startAdvertising: (uuid) => change({ says: uuid }),
    stopAdvertising: () => change({ says: null }),
    startScanning: () => change({ hears: true }),
    stopScanning: () => change({ hears: false }),
    onSighting(listener) {
      listeners.add(listener);
      return { remove: () => void listeners.delete(listener) };
    },
    onAccess: () => ({ remove() {} }),
    onScanFailed: () => ({ remove() {} }),
  };
}
