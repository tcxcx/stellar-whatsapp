export * from './locales';
export type { AppMessages } from './messages/types';
export { formatTemplate } from './template';

import { LOCALE_CATALOG, normalizeSupportedLanguage, type SupportedLanguageCode } from './locales';
import { MESSAGES_EN } from './messages/en';
import { MESSAGES_ES } from './messages/es';
import { EAST_SE_ASIA_MESSAGES } from './messages/packs/east-se-asia';
import { EASTERN_EUROPE_MESSAGES } from './messages/packs/eastern-europe';
import { MENA_SOUTH_ASIA_MESSAGES } from './messages/packs/mena-south-asia';
import { NORDIC_CENTRAL_MESSAGES } from './messages/packs/nordic-central';
import { WESTERN_EUROPE_MESSAGES } from './messages/packs/western-europe';
import type { AppMessages } from './messages/types';
import { formatTemplate } from './template';

export const MESSAGES_BY_LANGUAGE: Readonly<Record<SupportedLanguageCode, AppMessages>> = {
  en: MESSAGES_EN,
  es: MESSAGES_ES,
  ...WESTERN_EUROPE_MESSAGES,
  ...NORDIC_CENTRAL_MESSAGES,
  ...EASTERN_EUROPE_MESSAGES,
  ...EAST_SE_ASIA_MESSAGES,
  ...MENA_SOUTH_ASIA_MESSAGES,
};

export function resolveLanguageCode(
  localeOrLang: string | undefined | null,
  fallback: SupportedLanguageCode = 'es'
): SupportedLanguageCode {
  return normalizeSupportedLanguage(localeOrLang) ?? fallback;
}

export function getMessages(
  localeOrLang?: string | null,
  fallback: SupportedLanguageCode = 'es'
): AppMessages {
  const code = resolveLanguageCode(localeOrLang, fallback);
  return MESSAGES_BY_LANGUAGE[code];
}

export function getLocaleBundle(
  localeOrLang?: string | null,
  fallback: SupportedLanguageCode = 'es'
) {
  const language = resolveLanguageCode(localeOrLang, fallback);
  const catalog = LOCALE_CATALOG[language];
  const messages = MESSAGES_BY_LANGUAGE[language];
  return {
    language,
    locale: catalog.defaultLocale,
    dir: catalog.rtl ? ('rtl' as const) : ('ltr' as const),
    rtl: catalog.rtl,
    nativeName: catalog.nativeName,
    englishName: catalog.englishName,
    messages,
  };
}

export function t(template: string, params?: Readonly<Record<string, string | number>>): string {
  return formatTemplate(template, params);
}
