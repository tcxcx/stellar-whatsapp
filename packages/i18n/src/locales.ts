export const SUPPORTED_LANGUAGE_CODES = [
  'en',
  'es',
  'pt',
  'ko',
  'ja',
  'zh',
  'fr',
  'de',
  'it',
  'nl',
  'ru',
  'ar',
  'hi',
  'tr',
  'pl',
  'sv',
  'no',
  'da',
  'fi',
  'cs',
  'sk',
  'hu',
  'ro',
  'bg',
  'hr',
  'el',
  'uk',
  'id',
  'ms',
  'fil',
  'vi',
  'ta',
] as const;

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
const VOICE_KENJI_KO_MULTI = '2Jg786yPJ6zSdiI0EAAH';
const VOICE_AKI_JA = 'ngvNHfiCrXLPAHcTrZK1';
const VOICE_HANA_ZH_MULTI = 'zmcVlqmyk3Jpn5AVYcAL';
const VOICE_MATILDA_DE_MULTI = 'XrExE9yKIg1WjnnlVkGX';
const VOICE_RIVER_IT_MULTI = 'SAz9YHcvj6GT2YYXdXww';
const VOICE_ROGER_NL_MULTI = 'CwhRBWXzGAHq8TQ4Fs17';
const VOICE_ALEXANDER_GLOBAL = 'mZ8K1MPRiT5wDQaasg3i';
const VOICE_LIAM_PL_TR = 'TX3LPaxmHKxFdv7VOQHJ';
const VOICE_WILL_SV_SK_FIL = 'bIHbv24MWmeRgasZH58o';
const VOICE_MATEO_ID_RU = 'dlGxemPxFMTY7iXagmOj';

export const LOCALE_CATALOG: Readonly<Record<SupportedLanguageCode, LocaleCatalogEntry>> = {
  en: {
    language: 'en',
    defaultLocale: 'en-US',
    nativeName: 'English',
    englishName: 'English',
    rtl: false,
    aliases: ['english', 'ingles', 'inglés', 'inglês', '영어', '英語'],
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
    aliases: ['spanish', 'espanol', 'español', 'espanhol', 'castellano', '스페인어', 'スペイン語'],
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
    aliases: [
      'portuguese',
      'portugues',
      'português',
      'portugues brasileiro',
      'brasileiro',
      '포르투갈어',
    ],
    elevenLabsVoiceId: VOICE_MARTINA_PT_BR,
    elevenLabsModelId: 'eleven_turbo_v2_5',
    workersAiFallback: { model: '@cf/deepgram/aura-2-es', speaker: 'celeste' },
  },
  ko: {
    language: 'ko',
    defaultLocale: 'ko-KR',
    nativeName: '한국어',
    englishName: 'Korean',
    rtl: false,
    aliases: ['korean', 'coreano', '한국어', '한글', '韓国語'],
    elevenLabsVoiceId: VOICE_KENJI_KO_MULTI,
    elevenLabsModelId: 'eleven_turbo_v2_5',
    workersAiFallback: { model: '@cf/deepgram/aura-2-en', speaker: 'luna' },
  },
  ja: {
    language: 'ja',
    defaultLocale: 'ja-JP',
    nativeName: '日本語',
    englishName: 'Japanese',
    rtl: false,
    aliases: ['japanese', 'japones', 'japonés', 'japonês', '일본어', '日本語'],
    elevenLabsVoiceId: VOICE_AKI_JA,
    elevenLabsModelId: 'eleven_turbo_v2_5',
    workersAiFallback: { model: '@cf/deepgram/aura-2-en', speaker: 'luna' },
  },
  zh: {
    language: 'zh',
    defaultLocale: 'zh-CN',
    nativeName: '中文',
    englishName: 'Chinese',
    rtl: false,
    aliases: [
      'chinese',
      'mandarin',
      'mandarín',
      'chino',
      'chinês',
      '중국어',
      '中文',
      '普通话',
      'cmn',
    ],
    elevenLabsVoiceId: VOICE_HANA_ZH_MULTI,
    elevenLabsModelId: 'eleven_turbo_v2_5',
    workersAiFallback: { model: '@cf/deepgram/aura-2-en', speaker: 'luna' },
  },
  fr: {
    language: 'fr',
    defaultLocale: 'fr-FR',
    nativeName: 'Français',
    englishName: 'French',
    rtl: false,
    aliases: ['french', 'frances', 'francés', 'francês', 'français', '프랑스어'],
    elevenLabsVoiceId: VOICE_SARAH_EN_MULTILINGUAL,
    elevenLabsModelId: 'eleven_turbo_v2_5',
    workersAiFallback: { model: '@cf/deepgram/aura-2-en', speaker: 'luna' },
  },
  de: {
    language: 'de',
    defaultLocale: 'de-DE',
    nativeName: 'Deutsch',
    englishName: 'German',
    rtl: false,
    aliases: ['german', 'aleman', 'alemán', 'alemão', 'deutsch', '독일어'],
    elevenLabsVoiceId: VOICE_MATILDA_DE_MULTI,
    elevenLabsModelId: 'eleven_turbo_v2_5',
    workersAiFallback: { model: '@cf/deepgram/aura-2-en', speaker: 'luna' },
  },
  it: {
    language: 'it',
    defaultLocale: 'it-IT',
    nativeName: 'Italiano',
    englishName: 'Italian',
    rtl: false,
    aliases: ['italian', 'italiano', '이탈리아어'],
    elevenLabsVoiceId: VOICE_RIVER_IT_MULTI,
    elevenLabsModelId: 'eleven_turbo_v2_5',
    workersAiFallback: { model: '@cf/deepgram/aura-2-es', speaker: 'celeste' },
  },
  nl: {
    language: 'nl',
    defaultLocale: 'nl-NL',
    nativeName: 'Nederlands',
    englishName: 'Dutch',
    rtl: false,
    aliases: ['dutch', 'holandes', 'holandés', 'neerlandés', 'nederlands', '네덜란드어'],
    elevenLabsVoiceId: VOICE_ROGER_NL_MULTI,
    elevenLabsModelId: 'eleven_turbo_v2_5',
    workersAiFallback: { model: '@cf/deepgram/aura-2-en', speaker: 'luna' },
  },
  ru: {
    language: 'ru',
    defaultLocale: 'ru-RU',
    nativeName: 'Русский',
    englishName: 'Russian',
    rtl: false,
    aliases: ['russian', 'ruso', 'russo', 'русский', '러시아어'],
    elevenLabsVoiceId: VOICE_ALEXANDER_GLOBAL,
    elevenLabsModelId: 'eleven_turbo_v2_5',
    workersAiFallback: { model: '@cf/deepgram/aura-2-en', speaker: 'luna' },
  },
  ar: {
    language: 'ar',
    defaultLocale: 'ar-SA',
    nativeName: 'العربية',
    englishName: 'Arabic',
    rtl: true,
    aliases: ['arabic', 'arabe', 'árabe', 'العربية', '아랍어'],
    elevenLabsVoiceId: VOICE_ALEXANDER_GLOBAL,
    elevenLabsModelId: 'eleven_turbo_v2_5',
    workersAiFallback: { model: '@cf/deepgram/aura-2-en', speaker: 'luna' },
  },
  hi: {
    language: 'hi',
    defaultLocale: 'hi-IN',
    nativeName: 'हिन्दी',
    englishName: 'Hindi',
    rtl: false,
    aliases: ['hindi', 'हिन्दी', 'हिंदी', '힌디어'],
    elevenLabsVoiceId: VOICE_ALEXANDER_GLOBAL,
    elevenLabsModelId: 'eleven_turbo_v2_5',
    workersAiFallback: { model: '@cf/deepgram/aura-2-en', speaker: 'luna' },
  },
  tr: {
    language: 'tr',
    defaultLocale: 'tr-TR',
    nativeName: 'Türkçe',
    englishName: 'Turkish',
    rtl: false,
    aliases: ['turkish', 'turco', 'türkçe', '터키어'],
    elevenLabsVoiceId: VOICE_LIAM_PL_TR,
    elevenLabsModelId: 'eleven_turbo_v2_5',
    workersAiFallback: { model: '@cf/deepgram/aura-2-en', speaker: 'luna' },
  },
  pl: {
    language: 'pl',
    defaultLocale: 'pl-PL',
    nativeName: 'Polski',
    englishName: 'Polish',
    rtl: false,
    aliases: ['polish', 'polaco', 'polski', '폴란드어'],
    elevenLabsVoiceId: VOICE_LIAM_PL_TR,
    elevenLabsModelId: 'eleven_turbo_v2_5',
    workersAiFallback: { model: '@cf/deepgram/aura-2-en', speaker: 'luna' },
  },
  sv: {
    language: 'sv',
    defaultLocale: 'sv-SE',
    nativeName: 'Svenska',
    englishName: 'Swedish',
    rtl: false,
    aliases: ['swedish', 'sueco', 'svenska', '스웨덴어'],
    elevenLabsVoiceId: VOICE_WILL_SV_SK_FIL,
    elevenLabsModelId: 'eleven_turbo_v2_5',
    workersAiFallback: { model: '@cf/deepgram/aura-2-en', speaker: 'luna' },
  },
  no: {
    language: 'no',
    defaultLocale: 'nb-NO',
    nativeName: 'Norsk',
    englishName: 'Norwegian',
    rtl: false,
    aliases: ['norwegian', 'noruego', 'norsk', 'nb', 'nn', '노르웨이어'],
    elevenLabsVoiceId: VOICE_ALEXANDER_GLOBAL,
    elevenLabsModelId: 'eleven_turbo_v2_5',
    workersAiFallback: { model: '@cf/deepgram/aura-2-en', speaker: 'luna' },
  },
  da: {
    language: 'da',
    defaultLocale: 'da-DK',
    nativeName: 'Dansk',
    englishName: 'Danish',
    rtl: false,
    aliases: ['danish', 'danes', 'danés', 'dansk', '덴마크어'],
    elevenLabsVoiceId: VOICE_HANA_ZH_MULTI,
    elevenLabsModelId: 'eleven_turbo_v2_5',
    workersAiFallback: { model: '@cf/deepgram/aura-2-en', speaker: 'luna' },
  },
  fi: {
    language: 'fi',
    defaultLocale: 'fi-FI',
    nativeName: 'Suomi',
    englishName: 'Finnish',
    rtl: false,
    aliases: ['finnish', 'finlandes', 'finlandés', 'suomi', '핀란드어'],
    elevenLabsVoiceId: VOICE_ALEXANDER_GLOBAL,
    elevenLabsModelId: 'eleven_turbo_v2_5',
    workersAiFallback: { model: '@cf/deepgram/aura-2-en', speaker: 'luna' },
  },
  cs: {
    language: 'cs',
    defaultLocale: 'cs-CZ',
    nativeName: 'Čeština',
    englishName: 'Czech',
    rtl: false,
    aliases: ['czech', 'checo', 'čeština', '체코어'],
    elevenLabsVoiceId: VOICE_ALEXANDER_GLOBAL,
    elevenLabsModelId: 'eleven_turbo_v2_5',
    workersAiFallback: { model: '@cf/deepgram/aura-2-en', speaker: 'luna' },
  },
  sk: {
    language: 'sk',
    defaultLocale: 'sk-SK',
    nativeName: 'Slovenčina',
    englishName: 'Slovak',
    rtl: false,
    aliases: ['slovak', 'eslovaco', 'slovenčina'],
    elevenLabsVoiceId: VOICE_WILL_SV_SK_FIL,
    elevenLabsModelId: 'eleven_turbo_v2_5',
    workersAiFallback: { model: '@cf/deepgram/aura-2-en', speaker: 'luna' },
  },
  hu: {
    language: 'hu',
    defaultLocale: 'hu-HU',
    nativeName: 'Magyar',
    englishName: 'Hungarian',
    rtl: false,
    aliases: ['hungarian', 'hungaro', 'húngaro', 'magyar', '헝가리어'],
    elevenLabsVoiceId: VOICE_ALEXANDER_GLOBAL,
    elevenLabsModelId: 'eleven_turbo_v2_5',
    workersAiFallback: { model: '@cf/deepgram/aura-2-en', speaker: 'luna' },
  },
  ro: {
    language: 'ro',
    defaultLocale: 'ro-RO',
    nativeName: 'Română',
    englishName: 'Romanian',
    rtl: false,
    aliases: ['romanian', 'rumano', 'română'],
    elevenLabsVoiceId: VOICE_ALEXANDER_GLOBAL,
    elevenLabsModelId: 'eleven_turbo_v2_5',
    workersAiFallback: { model: '@cf/deepgram/aura-2-en', speaker: 'luna' },
  },
  bg: {
    language: 'bg',
    defaultLocale: 'bg-BG',
    nativeName: 'Български',
    englishName: 'Bulgarian',
    rtl: false,
    aliases: ['bulgarian', 'bulgaro', 'búlgaro', 'български'],
    elevenLabsVoiceId: VOICE_ALEXANDER_GLOBAL,
    elevenLabsModelId: 'eleven_turbo_v2_5',
    workersAiFallback: { model: '@cf/deepgram/aura-2-en', speaker: 'luna' },
  },
  hr: {
    language: 'hr',
    defaultLocale: 'hr-HR',
    nativeName: 'Hrvatski',
    englishName: 'Croatian',
    rtl: false,
    aliases: ['croatian', 'croata', 'hrvatski'],
    elevenLabsVoiceId: VOICE_ALEXANDER_GLOBAL,
    elevenLabsModelId: 'eleven_turbo_v2_5',
    workersAiFallback: { model: '@cf/deepgram/aura-2-en', speaker: 'luna' },
  },
  el: {
    language: 'el',
    defaultLocale: 'el-GR',
    nativeName: 'Ελληνικά',
    englishName: 'Greek',
    rtl: false,
    aliases: ['greek', 'griego', 'ελληνικά', '그리스어'],
    elevenLabsVoiceId: VOICE_ALEXANDER_GLOBAL,
    elevenLabsModelId: 'eleven_turbo_v2_5',
    workersAiFallback: { model: '@cf/deepgram/aura-2-en', speaker: 'luna' },
  },
  uk: {
    language: 'uk',
    defaultLocale: 'uk-UA',
    nativeName: 'Українська',
    englishName: 'Ukrainian',
    rtl: false,
    aliases: ['ukrainian', 'ucraniano', 'українська', '우크라이나어'],
    elevenLabsVoiceId: VOICE_ARI_ES_LATAM,
    elevenLabsModelId: 'eleven_turbo_v2_5',
    workersAiFallback: { model: '@cf/deepgram/aura-2-en', speaker: 'luna' },
  },
  id: {
    language: 'id',
    defaultLocale: 'id-ID',
    nativeName: 'Bahasa Indonesia',
    englishName: 'Indonesian',
    rtl: false,
    aliases: ['indonesian', 'indonesio', 'bahasa indonesia', '인도네시아어'],
    elevenLabsVoiceId: VOICE_MATEO_ID_RU,
    elevenLabsModelId: 'eleven_turbo_v2_5',
    workersAiFallback: { model: '@cf/deepgram/aura-2-en', speaker: 'luna' },
  },
  ms: {
    language: 'ms',
    defaultLocale: 'ms-MY',
    nativeName: 'Bahasa Melayu',
    englishName: 'Malay',
    rtl: false,
    aliases: ['malay', 'malayo', 'bahasa melayu', '말레이어'],
    elevenLabsVoiceId: VOICE_KENJI_KO_MULTI,
    elevenLabsModelId: 'eleven_turbo_v2_5',
    workersAiFallback: { model: '@cf/deepgram/aura-2-en', speaker: 'luna' },
  },
  fil: {
    language: 'fil',
    defaultLocale: 'fil-PH',
    nativeName: 'Filipino',
    englishName: 'Filipino',
    rtl: false,
    aliases: ['filipino', 'tagalog', 'tl', '필리핀어'],
    elevenLabsVoiceId: VOICE_WILL_SV_SK_FIL,
    elevenLabsModelId: 'eleven_turbo_v2_5',
    workersAiFallback: { model: '@cf/deepgram/aura-2-en', speaker: 'luna' },
  },
  vi: {
    language: 'vi',
    defaultLocale: 'vi-VN',
    nativeName: 'Tiếng Việt',
    englishName: 'Vietnamese',
    rtl: false,
    aliases: ['vietnamese', 'vietnamita', 'tiếng việt', '베트남어'],
    elevenLabsVoiceId: VOICE_KENJI_KO_MULTI,
    elevenLabsModelId: 'eleven_turbo_v2_5',
    workersAiFallback: { model: '@cf/deepgram/aura-2-en', speaker: 'luna' },
  },
  ta: {
    language: 'ta',
    defaultLocale: 'ta-IN',
    nativeName: 'தமிழ்',
    englishName: 'Tamil',
    rtl: false,
    aliases: ['tamil', 'தமிழ்', '타밀어'],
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
      minimumFractionDigits: code === 'JPY' || code === 'KRW' ? 0 : 2,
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
}> = [
  { lang: 'ko', pattern: /[\uac00-\ud7af\u1100-\u11ff]/ },
  { lang: 'ja', pattern: /[\u3040-\u30ff]/ },
  { lang: 'zh', pattern: /[\u4e00-\u9fff]/ },
  { lang: 'ar', pattern: /[\u0600-\u06ff]/ },
  { lang: 'hi', pattern: /[\u0900-\u097f]/ },
  { lang: 'ta', pattern: /[\u0b80-\u0bff]/ },
  { lang: 'el', pattern: /[\u0370-\u03ff]/ },
  { lang: 'uk', pattern: /[іїєґІЇЄҐ]/ },
  { lang: 'bg', pattern: /\b(?:здравей|баланс|изпрати|помощ|меню|сметка)\b/iu },
  { lang: 'ru', pattern: /[\u0400-\u04ff]/ },
  { lang: 'vi', pattern: /[ăâđêôơưạảấầẩẫậắằẳẵặẹẻẽếềểễệỉịọỏốồổỗộớờởỡợụủứừửữựỳỵỷỹ]/i },
];

const KEYWORD_DETECTORS: ReadonlyArray<{
  readonly lang: SupportedLanguageCode;
  readonly pattern: RegExp;
}> = [
  {
    lang: 'es',
    pattern:
      /[¿¡ñ]|\b(?:hola|ayuda|men[uú]|dime|quiero|necesito|enviar|env[ií]a|cambia|cambiar|d[oó]lares|en\s+audio|nota\s+de\s+voz|gracias|cu[aá]nto|mi\s+saldo|mi\s+cuenta)\b/iu,
  },
  {
    lang: 'pt',
    pattern:
      /[ãõç]|(?:^|[\s¿¡.,!?])ol[aá](?=$|[\s.,!?])|\b(?:voc[eê]|obrigad[oa]|meu\s+saldo|minha\s+conta|enviar\s+dinheiro|converter|reais|ajuda|preciso|fazer)\b/iu,
  },
  {
    lang: 'fr',
    pattern: /\b(?:bonjour|salut|solde|envoyer|convertir|aide|merci|mon\s+compte|devises)\b/iu,
  },
  {
    lang: 'de',
    pattern: /\b(?:hallo|guthaben|senden|umrechnen|hilfe|danke|mein\s+konto|w[aä]hrung)\b/iu,
  },
  {
    lang: 'it',
    pattern: /\b(?:ciao|invia|converti|aiuto|grazie|il\s+mio\s+conto|il\s+mio\s+saldo|valuta)\b/iu,
  },
  {
    lang: 'nl',
    pattern: /\b(?:verstuur|wissel|hulp|dank\s+je|mijn\s+rekening|mijn\s+saldo)\b/iu,
  },
  {
    lang: 'tr',
    pattern: /[ğşçıİ]|\b(?:merhaba|bakiye|g[oö]nder|[cç]evir|yard[iı]m|te[sş]ekk[uü]r)\b/iu,
  },
  {
    lang: 'pl',
    pattern: /[ąćęłńśźż]|\b(?:cze[sś][cć]|wy[sś]lij|przelicz|pomoc|dzi[eę]kuj[eę])\b/iu,
  },
  {
    lang: 'sv',
    pattern: /\b(?:skicka|v[aä]xla|hj[aä]lp|tack|mitt\s+konto|mitt\s+saldo)\b/iu,
  },
  {
    lang: 'no',
    pattern: /\b(?:veksle|hjelp|takk|min\s+konto|min\s+saldo)\b/iu,
  },
  {
    lang: 'da',
    pattern: /\b(?:veksel|hj[aæ]lp|tak|min\s+konto|send\s+penge)\b/iu,
  },
  {
    lang: 'fi',
    pattern: /\b(?:moi|l[aä]het[aä]|vaihda|apu|kiitos|tilini)\b/iu,
  },
  {
    lang: 'cs',
    pattern: /[řěů]|\b(?:ahoj|z[uů]statek|poslat|sm[eě]nit|d[eě]kuji)\b/iu,
  },
  {
    lang: 'sk',
    pattern: /[ľĺŕô]|\b(?:zostatok|posla[tť]|zmeni[tť]|[dď]akujem)\b/iu,
  },
  {
    lang: 'hu',
    pattern:
      /[őű]|\b(?:szia|egyenleg|k[uü]ld[eé]s|v[aá]lt[aá]s|seg[ií]ts[eé]g|k[oö]sz[oö]n[oö]m)\b/iu,
  },
  {
    lang: 'ro',
    pattern: /[ăâîșț]|\b(?:trimite|schimb[aă]|ajutor|mul[tț]umesc|soldul\s+meu)\b/iu,
  },
  {
    lang: 'hr',
    pattern: /\b(?:bok|stanje|po[sš]alji|pretvori|pomo[cć]|hvala)\b/iu,
  },
  {
    lang: 'id',
    pattern: /\b(?:halo|kirim\s+uang|tukar|bantuan|terima\s+kasih|akun\s+saya)\b/iu,
  },
  {
    lang: 'ms',
    pattern: /\b(?:hantar\s+wang|tukar\s+wang|bantuan|akaun\s+saya|baki\s+saya)\b/iu,
  },
  {
    lang: 'fil',
    pattern: /\b(?:kumusta|balanse|magpadala|magpalit|tulong|salamat)\b/iu,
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
