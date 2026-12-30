import { type ActivityEntry, type ActivityFilter, dayOf } from '@stellar-whatsapp/activity';
import type { Language } from '../words';

export const FILTERS = {
  all: {},
  in: { flow: 'in' },
  out: { flow: 'out' },
  split: { kind: 'split' },
} as const satisfies Record<string, ActivityFilter>;
export type Tab = keyof typeof FILTERS;

/** Newest first. Something that was read again replaces what was known about it. */
export function merge(known: readonly ActivityEntry[], read: readonly ActivityEntry[]) {
  const entries = new Map([...known, ...read].map((entry) => [entry.id, entry]));
  return [...entries.values()].sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
}

export function byDay(language: Language, entries: readonly ActivityEntry[]) {
  const days: { title: string; data: ActivityEntry[] }[] = [];
  for (const entry of entries) {
    const title = dayOf(language, entry.at);
    if (days.at(-1)?.title !== title) days.push({ title, data: [] });
    days.at(-1)!.data.push(entry);
  }
  return days;
}
