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
  raw: string | undefined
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
  raw: string | undefined,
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
