import {
  getLocaleBundle,
  normalizeSupportedLanguage,
  parseAcceptLanguageHeader,
  type SupportedLanguageCode,
} from '@stellar-whatsapp/i18n';

export const PASILLO_LOCALE_COOKIE = 'pasillo_lang';

export interface ServerWebLocaleInput {
  readonly searchParamLang?: string | readonly string[] | null;
  readonly cookieLang?: string | null;
  readonly acceptLanguage?: string | null;
}

export type WebLocaleBundle = ReturnType<typeof getLocaleBundle>;

function pickFirstString(value: string | readonly string[] | null | undefined): string | undefined {
  if (typeof value === 'string') return value;
  if (Array.isArray(value) && typeof value[0] === 'string') return value[0];
  return undefined;
}

export function extractCookieValue(
  cookieHeader: string | undefined | null,
  cookieName: string
): string | undefined {
  if (!cookieHeader) return undefined;
  for (const part of cookieHeader.split(';')) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const eqIndex = trimmed.indexOf('=');
    if (eqIndex === -1) continue;
    const name = trimmed.slice(0, eqIndex).trim();
    if (name !== cookieName) continue;
    const rawValue = trimmed.slice(eqIndex + 1).trim();
    try {
      return decodeURIComponent(rawValue);
    } catch {
      return rawValue;
    }
  }
  return undefined;
}

export function resolveServerWebLocale(input: ServerWebLocaleInput): WebLocaleBundle {
  const fromQuery = normalizeSupportedLanguage(pickFirstString(input.searchParamLang));
  const fromCookie = normalizeSupportedLanguage(input.cookieLang);
  const fromHeader = parseAcceptLanguageHeader(input.acceptLanguage);
  const resolved: SupportedLanguageCode = fromQuery ?? fromCookie ?? fromHeader ?? 'en';
  return getLocaleBundle(resolved, 'en');
}

export function resolveRequestLocale(
  request: Request,
  explicitLocale?: string | null
): WebLocaleBundle {
  const explicit = normalizeSupportedLanguage(explicitLocale);
  if (explicit) {
    return getLocaleBundle(explicit, 'en');
  }
  const url = new URL(request.url);
  return resolveServerWebLocale({
    searchParamLang: url.searchParams.get('lang'),
    cookieLang: extractCookieValue(request.headers.get('cookie'), PASILLO_LOCALE_COOKIE),
    acceptLanguage: request.headers.get('accept-language'),
  });
}

export function buildLocaleCookieHeader(language: SupportedLanguageCode): string {
  return `${PASILLO_LOCALE_COOKIE}=${encodeURIComponent(language)}; path=/; max-age=31536000; samesite=lax`;
}
