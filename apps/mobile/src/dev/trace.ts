/** What a tuning trace may hold. Samples are rebuilt field by field, so nothing else gets in. */
export type Sample =
  | {
      readonly t: number;
      readonly kind: 'bluetooth';
      readonly raw: number;
      readonly smooth: number;
    }
  | { readonly t: number; readonly kind: 'gesture'; readonly name: string; readonly speed: number }
  | ({ readonly t: number; readonly kind: 'magnet' } & Readonly<Record<string, unknown>>);

const MAGNET_FIELDS = [
  'pull',
  'presence',
  'toward',
  'pos',
  'spread',
  'approachSpeed',
  'strength',
  'delta',
  'tooClose',
  'calibrating',
] as const;
const LIMIT = 12_000;

export function createTrace() {
  let samples: Sample[] = [];
  let start: number | null = null;
  const add = (now: number, make: (t: number) => Sample) => {
    start ??= now;
    if (samples.length < LIMIT) samples.push(make(Math.round(now - start)));
  };
  return {
    magnet: (now: number, frame: Readonly<Record<string, unknown>>) =>
      add(now, (t) => ({
        ...Object.fromEntries(MAGNET_FIELDS.map((field) => [field, frame[field] ?? null])),
        t,
        kind: 'magnet',
      })),
    bluetooth: (now: number, raw: number, smooth: number) =>
      add(now, (t) => ({ t, kind: 'bluetooth', raw, smooth })),
    gesture: (now: number, name: string, speed: number) =>
      add(now, (t) => ({ t, kind: 'gesture', name, speed })),
    clear() {
      samples = [];
      start = null;
    },
    size: () => samples.length,
    json: (settings: unknown) => JSON.stringify({ version: 1, settings, samples }),
  };
}
