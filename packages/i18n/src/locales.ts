export const SUPPORTED_LANGUAGE_CODES = ['en', 'es', 'pt', 'ar'] as const;

export type SupportedLanguageCode = (typeof SUPPORTED_LANGUAGE_CODES)[number];

export interface LocaleCatalogEntry {
  readonly language: SupportedLanguageCode;
  readonly defaultLocale: string;
  readonly nativeName: string;
  readonly englishName: string;
  readonly rtl: boolean;
  readonly aliases: readonly string[];
  readonly elevenLabsVoiceId: string;
  readonly elevenLabsModelId: 'eleven_turbo_v2_5';
  readonly workersAiFallback: {
    readonly model: '@cf/deepgram/aura-2-es' | '@cf/deepgram/aura-2-en';
    readonly speaker: 'celeste' | 'luna';
  };
}

export interface ResolvedVoiceLocaleSpec {
  readonly language: SupportedLanguageCode;
  readonly locale: string;
  readonly elevenLabsVoiceId: string;
  readonly elevenLabsModelId: 'eleven_turbo_v2_5';
  readonly workersAiModel: '@cf/deepgram/aura-2-es' | '@cf/deepgram/aura-2-en';
  readonly workersAiSpeaker: 'celeste' | 'luna';
}

const VOICE_SARAH_EN_MULTILINGUAL = 'EXAVITQu4vr4xnSDxMaL';
const VOICE_ALICE_EN_GB = 'Xb7hH8MSUJpSbSDYk0k2';
const VOICE_CHARLIE_EN_AU = 'IKne3meq5aSn9XLyUdCD';
const VOICE_ARI_ES_LATAM = 'VmejBeYhbrcTPwDniox7';
const VOICE_BETO_ES_EC = 'qoHnXuIkkICzacInt72I';
const VOICE_LUCIA_ES_AR = 'arMlPrYpUo1XH5F2zM6R';
const VOICE_MARTINA_PT_BR = '8EY2gK6oUxZCDZAlvUpZ';
const VOICE_ALEXANDER_GLOBAL = 'mZ8K1MPRiT5wDQaasg3i';

export const LOCALE_CATALOG: Readonly<Record<SupportedLanguageCode, LocaleCatalogEntry>> = {
  en: {
    language: 'en',
    defaultLocale: 'en-US',
    nativeName: 'English',
    englishName: 'English',
    rtl: false,
    aliases: ['english', 'ingles', 'inglés', 'inglês'],
    elevenLabsVoiceId: VOICE_SARAH_EN_MULTILINGUAL,
    elevenLabsModelId: 'eleven_turbo_v2_5',
    workersAiFallback: { model: '@cf/deepgram/aura-2-en', speaker: 'luna' },
  },
  es: {
    language: 'es',
    defaultLocale: 'es-EC',
    nativeName: 'Español',
    englishName: 'Spanish',
    rtl: false,
    aliases: ['spanish', 'espanol', 'español', 'espanhol', 'castellano'],
    elevenLabsVoiceId: VOICE_ARI_ES_LATAM,
    elevenLabsModelId: 'eleven_turbo_v2_5',
    workersAiFallback: { model: '@cf/deepgram/aura-2-es', speaker: 'celeste' },
  },
  pt: {
    language: 'pt',
    defaultLocale: 'pt-BR',
    nativeName: 'Português',
    englishName: 'Portuguese',
    rtl: false,
    aliases: ['portuguese', 'portugues', 'português', 'portugues brasileiro', 'brasileiro'],
    elevenLabsVoiceId: VOICE_MARTINA_PT_BR,
    elevenLabsModelId: 'eleven_turbo_v2_5',
    workersAiFallback: { model: '@cf/deepgram/aura-2-es', speaker: 'celeste' },
  },
  ar: {
    language: 'ar',
    defaultLocale: 'ar-SA',
    nativeName: 'العربية',
    englishName: 'Arabic',
    rtl: true,
    aliases: ['arabic', 'arabe', 'árabe', 'العربية'],
    elevenLabsVoiceId: VOICE_ALEXANDER_GLOBAL,
    elevenLabsModelId: 'eleven_turbo_v2_5',
    workersAiFallback: { model: '@cf/deepgram/aura-2-en', speaker: 'luna' },
  },
};

export const REGIONAL_VOICE_OVERRIDES: Readonly<Record<string, string>> = {
  'es-ec': VOICE_BETO_ES_EC,
  'es-co': VOICE_ARI_ES_LATAM,
  'es-ar': VOICE_LUCIA_ES_AR,
  'es-es': VOICE_SARAH_EN_MULTILINGUAL,
  'pt-br': VOICE_MARTINA_PT_BR,
  'pt-pt': VOICE_MARTINA_PT_BR,
  'en-us': VOICE_SARAH_EN_MULTILINGUAL,
  'en-gb': VOICE_ALICE_EN_GB,
  'en-au': VOICE_CHARLIE_EN_AU,
};

const ALIAS_TO_LANGUAGE = new Map<string, SupportedLanguageCode>();
for (const code of SUPPORTED_LANGUAGE_CODES) {
  const entry = LOCALE_CATALOG[code];
  ALIAS_TO_LANGUAGE.set(code, code);
  ALIAS_TO_LANGUAGE.set(entry.defaultLocale.toLowerCase(), code);
  ALIAS_TO_LANGUAGE.set(entry.nativeName.toLowerCase(), code);
  ALIAS_TO_LANGUAGE.set(entry.englishName.toLowerCase(), code);
  for (const alias of entry.aliases) {
    ALIAS_TO_LANGUAGE.set(alias.toLowerCase(), code);
  }
}

export function normalizeSupportedLanguage(
  raw: string | undefined | null
): SupportedLanguageCode | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim().toLowerCase().replace(/_/g, '-');
  if (!trimmed) return undefined;

  const exact = ALIAS_TO_LANGUAGE.get(trimmed);
  if (exact) return exact;

  const primaryTag = trimmed.split('-')[0] ?? '';
  const fromPrimary = ALIAS_TO_LANGUAGE.get(primaryTag);
  if (fromPrimary) return fromPrimary;

  return undefined;
}

export function normalizeSupportedLocale(
  raw: string | undefined | null,
  fallbackLanguage?: SupportedLanguageCode
): string | undefined {
  if (!raw || !raw.trim()) {
    return fallbackLanguage ? LOCALE_CATALOG[fallbackLanguage].defaultLocale : undefined;
  }
  const cleaned = raw.trim().replace(/_/g, '-');
  const bcpMatch = /^([a-zA-Z]{2,3})(?:-([a-zA-Z]{2}|\d{3}))?$/.exec(cleaned);
  if (bcpMatch?.[1]) {
    const lang = normalizeSupportedLanguage(bcpMatch[1]);
    if (lang) {
      if (bcpMatch[2]) {
        return `${lang}-${bcpMatch[2].toUpperCase()}`;
      }
      return LOCALE_CATALOG[lang].defaultLocale;
    }
  }
  const lang = normalizeSupportedLanguage(cleaned);
  return lang ? LOCALE_CATALOG[lang].defaultLocale : undefined;
}

export function isRtlLanguage(raw: string | undefined | null): boolean {
  const lang = normalizeSupportedLanguage(raw);
  return lang ? LOCALE_CATALOG[lang].rtl : false;
}

export function getTextDirection(raw: string | undefined | null): 'rtl' | 'ltr' {
  return isRtlLanguage(raw) ? 'rtl' : 'ltr';
}

export function isolateLtr(value: string, langOrLocale?: string | null): string {
  if (!isRtlLanguage(langOrLocale)) return value;
  return `\u2066${value}\u2069`;
}

export function parseAcceptLanguageHeader(
  header: string | undefined | null
): SupportedLanguageCode | undefined {
  if (!header || !header.trim()) return undefined;
  const ranked = header
    .split(',')
    .map((part) => {
      const [tagRaw = '', ...params] = part.trim().split(';');
      const qParam = params.find((p) => p.trim().toLowerCase().startsWith('q='));
      const q = qParam ? Number.parseFloat(qParam.trim().slice(2)) : 1;
      return { tag: tagRaw.trim(), q: Number.isFinite(q) ? q : 0 };
    })
    .filter((item) => item.tag.length > 0 && item.q > 0)
    .sort((a, b) => b.q - a.q);

  for (const item of ranked) {
    const lang = normalizeSupportedLanguage(item.tag);
    if (lang) return lang;
  }
  return undefined;
}

export function resolveVoiceLocaleSpec(input: {
  readonly language?: string;
  readonly locale?: string;
  readonly explicitVoiceId?: string;
}): ResolvedVoiceLocaleSpec {
  const lang =
    normalizeSupportedLanguage(input.language) ?? normalizeSupportedLanguage(input.locale) ?? 'es';
  const entry = LOCALE_CATALOG[lang];
  const locale = normalizeSupportedLocale(input.locale, lang) ?? entry.defaultLocale;
  const regionalVoice = REGIONAL_VOICE_OVERRIDES[locale.toLowerCase()];
  const elevenLabsVoiceId =
    input.explicitVoiceId?.trim() || regionalVoice || entry.elevenLabsVoiceId;

  return {
    language: lang,
    locale,
    elevenLabsVoiceId,
    elevenLabsModelId: entry.elevenLabsModelId,
    workersAiModel: entry.workersAiFallback.model,
    workersAiSpeaker: entry.workersAiFallback.speaker,
  };
}

export function formatLocaleMoney(
  amountCents: number,
  currency: string,
  localeOrLang = 'en-US'
): string {
  const lang = normalizeSupportedLanguage(localeOrLang) ?? 'en';
  const baseLocale =
    normalizeSupportedLocale(localeOrLang, lang) ?? LOCALE_CATALOG[lang].defaultLocale;
  const intlLocale = lang === 'ar' ? `${baseLocale}-u-nu-latn` : baseLocale;
  const code = currency.trim().toUpperCase() || 'USD';
  try {
    return new Intl.NumberFormat(intlLocale, {
      style: 'currency',
      currency: code,
      minimumFractionDigits: (code === 'JPY' || code === 'KRW') && amountCents % 100 === 0 ? 0 : 2,
      maximumFractionDigits: 2,
    }).format(amountCents / 100);
  } catch {
    return `${(amountCents / 100).toFixed(2)} ${code}`;
  }
}

export function formatLocaleTime(isoOrDate: string | Date, localeOrLang = 'en-US'): string {
  const date = typeof isoOrDate === 'string' ? new Date(isoOrDate) : isoOrDate;
  const lang = normalizeSupportedLanguage(localeOrLang) ?? 'en';
  const baseLocale =
    normalizeSupportedLocale(localeOrLang, lang) ?? LOCALE_CATALOG[lang].defaultLocale;
  const intlLocale = lang === 'ar' ? `${baseLocale}-u-nu-latn` : baseLocale;
  try {
    return date.toLocaleTimeString(intlLocale);
  } catch {
    return date.toISOString();
  }
}

const SCRIPT_DETECTORS: ReadonlyArray<{
  readonly lang: SupportedLanguageCode;
  readonly pattern: RegExp;
}> = [{ lang: 'ar', pattern: /[\u0600-\u06ff]/ }];

const KEYWORD_DETECTORS: ReadonlyArray<{
  readonly lang: SupportedLanguageCode;
  readonly pattern: RegExp;
}> = [
  {
    lang: 'pt',
    pattern:
      /[ãõç]|(?:^|[\s¿¡.,!?])ol[aá](?=$|[\s.,!?])|\b(?:voc[eê]|obrigad[oa]|meu\s+saldo|minha\s+conta|enviar\s+dinheiro|dinheiro|converter|reais|ajuda|preciso\s+de|fazer|quero)\b/iu,
  },
  {
    lang: 'es',
    pattern:
      /[¿¡ñ]|\b(?:hola|ayuda|men[uú]|dime|quiero|necesito|enviar|env[ií]a|cambia|cambiar|d[oó]lares|en\s+audio|nota\s+de\s+voz|gracias|cu[aá]nto|mi\s+saldo|mi\s+cuenta)\b/iu,
  },
  {
    lang: 'en',
    pattern:
      /\b(?:hello|hi|the|what|how|my|balance|send|convert|exchange|swap|dollars|euros|voice|audio|reply|please|help|start|menu|check|transfer|wallet|deposit|money|summary)\b/i,
  },
];

export function detectMessageLocale(
  text: string | undefined | null,
  fallback: SupportedLanguageCode = 'es'
): SupportedLanguageCode {
  if (!text || !text.trim()) return fallback;
  for (const detector of SCRIPT_DETECTORS) {
    if (detector.pattern.test(text)) return detector.lang;
  }
  for (const detector of KEYWORD_DETECTORS) {
    if (detector.pattern.test(text)) return detector.lang;
  }
  return fallback;
}
