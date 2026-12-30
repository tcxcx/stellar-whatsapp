/**
 * Bluetooth strength as a rough sense of closeness. It starts a meeting and shapes the pull.
 * It never authorizes anything.
 *
 * These numbers are uncalibrated guesses. Strength varies by phone model, case and hand, so
 * measure them on real pairs of phones before a release.
 */
export const GUESS = {
  closeDbm: -48,
  farDbm: -64,
  faintDbm: -82,
  smoothing: 0.35,
  /** Time alone at close range before joining, so a second phone has a chance to show up. */
  settleMs: 600,
  /** Silence after which a phone counts as gone. */
  lostMs: 4_000,
} as const;

export type Signal = {
  readonly dbm: number;
  readonly seenAt: number;
  /** When this phone became close, or null while it is not. */
  readonly closeSince: number | null;
};
/** By beacon. */
export type Signals = Readonly<Record<string, Signal>>;

export function hear(signals: Signals, beacon: string, rssi: number, at: number): Signals {
  // Android and iOS both report 127 when the strength could not be read.
  if (rssi >= 0) return signals;
  const old = signals[beacon];
  const dbm = old ? old.dbm + (rssi - old.dbm) * GUESS.smoothing : rssi;
  const wasClose = old?.closeSince ?? null;
  const closeSince =
    dbm >= GUESS.closeDbm ? (wasClose ?? at) : dbm <= GUESS.farDbm ? null : wasClose;
  return { ...signals, [beacon]: { dbm, seenAt: at, closeSince } };
}

export function forget(signals: Signals, at: number): Signals {
  const kept = Object.entries(signals).filter(([, signal]) => at - signal.seenAt < GUESS.lostMs);
  return kept.length === Object.keys(signals).length ? signals : Object.fromEntries(kept);
}

export type Nearest =
  | { readonly kind: 'none' }
  | { readonly kind: 'crowd' }
  | { readonly kind: 'one'; readonly beacon: string };

export function nearest(signals: Signals, at: number): Nearest {
  const close = Object.entries(signals).filter(([, signal]) => signal.closeSince !== null);
  if (close.length > 1) return { kind: 'crowd' };
  const [only] = close;
  return only && at - only[1].closeSince! >= GUESS.settleMs
    ? { kind: 'one', beacon: only[0] }
    : { kind: 'none' };
}

export function strongest(signals: Signals): string | null {
  const [first] = Object.entries(signals).sort(([, a], [, b]) => b.dbm - a.dbm);
  return first?.[0] ?? null;
}

/** 0 to 1, for how hard the lava leans. */
export function pullOf(signals: Signals, beacon: string | null) {
  const dbm = (beacon && signals[beacon]?.dbm) ?? GUESS.faintDbm;
  return Math.max(
    0,
    Math.min(1, (Number(dbm) - GUESS.faintDbm) / (GUESS.closeDbm - GUESS.faintDbm))
  );
}
