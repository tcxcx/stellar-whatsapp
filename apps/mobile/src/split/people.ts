import type { HostSplit } from '../api';

export type HostSeat = HostSplit['seats'][number];
/** Everyone but the person who paid. */
export const othersOf = ({ seats }: HostSplit) => seats.filter(({ via }) => via !== 'host');

/** One letter for each person, and a second or a number only where two would look the same. */
export function initialsOf(names: readonly string[]): string[] {
  const cut = (length: number) => names.map((name) => [...name].slice(0, length).join(''));
  const one = cut(1).map((letter) => letter.toUpperCase());
  const two = cut(2).map((pair, i) => one[i] + pair.slice(one[i]!.length));
  const isAlone = (all: readonly string[], i: number) =>
    all.indexOf(all[i]!) === all.lastIndexOf(all[i]!);
  const seen = new Map<string, number>();
  return names.map((_, i) => {
    if (isAlone(one, i)) return one[i]!;
    if (isAlone(two, i)) return two[i]!;
    const count = (seen.get(one[i]!) ?? 0) + 1;
    seen.set(one[i]!, count);
    return `${one[i]}${count}`;
  });
}

/** What a person typed, as "+15125550100". Null while it is not a full international number. */
export function phoneFrom(text: string): string | null {
  const clean = text.replace(/[\s().-]/g, '').replace(/^00/, '+');
  return /^\+[1-9]\d{6,14}$/.test(clean) ? clean : null;
}
