import { LOCALE_CATALOG, normalizeSupportedLanguage } from './locales';

/**
 * One locale for each language, so every screen and message agrees whatever region a customer
 * saved. Arabic pages keep amounts left to right, which is the English order.
 */
export function moneyLocale(localeOrLang: string): string {
  const lang = normalizeSupportedLanguage(localeOrLang) ?? 'en';
  return LOCALE_CATALOG[lang === 'ar' ? 'en' : lang].defaultLocale;
}

const codeOf = (currency: string) => currency.trim().toUpperCase() || 'USD';

/**
 * Stored amounts are hundredths in every currency, so 5,000 yen is 500,000. A fraction is always
 * printed, because rounding it away would show a different amount than the one held or approved.
 */
function moneyParts(amountCents: number, currency: string, localeOrLang: string) {
  const code = codeOf(currency);
  let sign = code + '\u00a0';
  let decimals = 2;
  try {
    const english = new Intl.NumberFormat('en-US', { style: 'currency', currency: code });
    sign = english.format(0).replace(/\d.*$/, '');
    if (amountCents % 100 === 0) decimals = english.resolvedOptions().maximumFractionDigits ?? 2;
  } catch {
    // An asset such as USDC is no currency to Intl. Its own name stands in for the sign.
  }
  const number = new Intl.NumberFormat(moneyLocale(localeOrLang), {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  }).format(Math.abs(amountCents) / 100);
  return { minus: amountCents < 0 ? '-' : '', sign, number };
}

/** For the desk and the phone app, which leave the code out: "$1.234,50", "-€5,00", "MX$20,00". */
export function formatLocaleMoney(
  amountCents: number,
  currency: string,
  localeOrLang = 'en-US'
): string {
  const { minus, sign, number } = moneyParts(amountCents, currency, localeOrLang);
  return minus + sign + number;
}

/** For a screen that prints the code itself: "$1.234,50", or "100,00" for a currency without a sign. */
export function formatMoneyWithoutCode(
  amountCents: number,
  currency: string,
  localeOrLang: string
): string {
  const { minus, sign, number } = moneyParts(amountCents, currency, localeOrLang);
  return minus + (sign.startsWith(codeOf(currency)) ? '' : sign) + number;
}

/** How a customer reads money: "$1,234.50 USD", "€16,98 EUR" in Spanish, "100.00 CHF". */
export function formatMoneyWithCode(
  amountCents: number,
  currency: string,
  localeOrLang: string
): string {
  return `${formatMoneyWithoutCode(amountCents, currency, localeOrLang)} ${codeOf(currency)}`;
}
