/** Kept apart from the schemas, so the wallet's page can use these without loading a parser. */
import type { GuestView, HostView, Seat } from './split';

/** Whether a bill still waits for somebody. A guest is done with it once their own part is paid. */
export function isWaiting(
  split:
    | Pick<HostView, 'role' | 'state'>
    | (Pick<GuestView, 'role' | 'state'> & { readonly seat: Pick<Seat, 'state'> | null })
) {
  if (split.state === 'closed') return false;
  if (split.role === 'host' || split.state !== 'requested') return true;
  return split.seat?.state === 'asked' || split.seat?.state === 'submitted';
}

/** What was asked of the others, and how much of it has come back, in cash or through Pasillo. */
export function progressOf({
  seats,
}: {
  readonly seats: readonly Readonly<Pick<Seat, 'via' | 'state' | 'shareCents'>>[];
}) {
  const asked = seats.filter(({ via, shareCents }) => via !== 'host' && shareCents);
  const back = asked.filter(({ state }) => state === 'paid' || state === 'cash');
  const sum = (some: typeof asked) =>
    some.reduce((cents, { shareCents }) => cents + shareCents!, 0);
  return { askedCents: sum(asked), backCents: sum(back), settled: back.length === asked.length };
}
