import { LOCALE_CATALOG, normalizeSupportedLanguage, normalizeSupportedLocale } from './locales';

/**
 * Stored amounts are hundredths in every currency, so 5,000 yen is 500,000. A fraction is always
 * printed, because rounding it away would show a different amount than the one held or approved.
 */
function moneyFormat(
  locale: string,
  currency: string,
  amountCents: number,
  currencyDisplay: 'symbol' | 'narrowSymbol' | 'code'
) {
  return new Intl.NumberFormat(locale, {
    style: 'currency',
    currency,
    currencyDisplay,
    ...(amountCents % 100 === 0 ? {} : { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
  });
}

export function formatLocaleMoney(
  amountCents: number,
  currency: string,
  localeOrLang = 'en-US',
  currencyDisplay: 'symbol' | 'narrowSymbol' | 'code' = 'symbol'
): string {
  const lang = normalizeSupportedLanguage(localeOrLang) ?? 'en';
  const baseLocale =
    normalizeSupportedLocale(localeOrLang, lang) ?? LOCALE_CATALOG[lang].defaultLocale;
  const intlLocale = lang === 'ar' ? `${baseLocale}-u-nu-latn` : baseLocale;
  const code = currency.trim().toUpperCase() || 'USD';
  try {
    return moneyFormat(intlLocale, code, amountCents, currencyDisplay).format(amountCents / 100);
  } catch {
    return `${(amountCents / 100).toFixed(2)} ${code}`;
  }
}

/** The same text in every language, for example "$1,234.50 USD", "¥5,000 JPY" or "100.00 CHF". */
export function formatMoneyWithCode(amountCents: number, currency: string): string {
  const code = currency.trim().toUpperCase() || 'USD';
  try {
    const parts = moneyFormat('en-US', code, amountCents, 'narrowSymbol').formatToParts(
      amountCents / 100
    );
    const named = parts.some((part) => part.type === 'currency' && part.value === code);
    const amount = parts
      .filter((part) => !named || (part.type !== 'currency' && part.type !== 'literal'))
      .map((part) => part.value)
      .join('');
    return `${amount} ${code}`;
  } catch {
    return `${(amountCents / 100).toFixed(2)} ${code}`;
  }
}
