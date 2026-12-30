/**
 * The air between two simulators, which have no Bluetooth. It carries what each phone says to the
 * ones that listen, as strong as the distance between them, and moves them when asked.
 */
import type { ServerWebSocket } from 'bun';

const PORT = 8445;
const EVERY_MS = 100;
/** The strength at three centimetres. It is a guess, like every distance in `closeness.ts`. */
const BESIDE_DBM = -38;
/** A hand and a body add and take a few decibels all the time. */
const NOISE_DB = 5;

type Phone = { readonly says: string | null; readonly hears: boolean };
const phones = new Map<ServerWebSocket, Phone>();
let path = { from: 150, to: 150, startedAt: 0, lastsMs: 0 };
/** People speed up and slow down when they reach for something, so the distance does too. */
function distance() {
  const { from, to, startedAt, lastsMs } = path;
  const done = lastsMs ? Math.min(1, (Date.now() - startedAt) / lastsMs) : 1;
  return from + (to - from) * done * done * (3 - 2 * done);
}
const strength = (cm: number) =>
  Math.round(BESIDE_DBM - 20 * Math.log10(Math.max(cm, 3) / 3) + (Math.random() - 0.5) * NOISE_DB);

setInterval(() => {
  const cm = distance();
  for (const [ear, { hears }] of phones)
    for (const [mouth, { says: uuid }] of phones)
      if (hears && uuid && ear !== mouth) ear.send(JSON.stringify({ uuid, rssi: strength(cm) }));
}, EVERY_MS);

Bun.serve({
  port: PORT,
  hostname: '127.0.0.1',
  async fetch(request, server) {
    if (server.upgrade(request)) return;
    if (request.method === 'POST') {
      const { cm, seconds } = Object(await request.json().catch(() => null));
      if (!(cm > 0 && seconds >= 0))
        return new Response('Send {"cm": 3, "seconds": 2}\n', { status: 400 });
      path = { from: distance(), to: cm, startedAt: Date.now(), lastsMs: seconds * 1_000 };
    }
    return Response.json({ cm: Math.round(distance()), phones: [...phones.values()] });
  },
  websocket: {
    open: (socket) => void phones.set(socket, { says: null, hears: false }),
    message(socket, text) {
      phones.set(socket, JSON.parse(String(text)));
    },
    close: (socket) => void phones.delete(socket),
  },
});
console.log(`Phones hear each other on ws://127.0.0.1:${PORT}. They are ${distance()} cm apart.
  curl -s 127.0.0.1:${PORT} --json '{"cm":3,"seconds":2}'     brings them together
  curl -s 127.0.0.1:${PORT} --json '{"cm":150,"seconds":2}'   takes them apart`);
