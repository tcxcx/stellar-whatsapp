import { getLocales } from 'expo-localization';
import { money as write } from '../dots';
import { languageFor, WORDS } from '.';

/** Chosen once, when the app starts. */
export const language = languageFor(getLocales().map(({ languageCode }) => languageCode));
export const t = WORDS[language];
export const money = (cents: number, currency: 'USD' | 'EUR') => write(cents, currency, t.decimal);
