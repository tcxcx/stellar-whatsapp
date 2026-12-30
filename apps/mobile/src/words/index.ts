import { en, type Words } from './en';
import { es } from './es';
import { pt } from './pt';

export type { Pair, Words } from './en';
export const WORDS = { en, es, pt } satisfies Record<string, Words>;
export type Language = keyof typeof WORDS;

/** The first of this phone's languages that Pasillo speaks here. */
export const languageFor = (codes: readonly (string | null)[]): Language =>
  codes.find((code): code is Language => code !== null && Object.hasOwn(WORDS, code)) ?? 'en';
