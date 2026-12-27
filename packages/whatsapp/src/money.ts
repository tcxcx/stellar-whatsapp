import {
  LOCALE_CATALOG,
  normalizeSupportedLanguage,
  normalizeSupportedLocale,
} from '@stellar-whatsapp/i18n';

declare const canonicalDecimalBrand: unique symbol;
declare const minorUnitsBrand: unique symbol;

export type CanonicalDecimalString = string & {
  readonly [canonicalDecimalBrand]: 'CanonicalDecimalString';
};

export type MinorUnits = bigint & {
  readonly [minorUnitsBrand]: 'MinorUnits';
};

export const CUSTOMER_FIAT_CURRENCIES = ['USD', 'EUR', 'MXN', 'BRL', 'COP', 'ARS'] as const;
export type CustomerFiatCurrency = (typeof CUSTOMER_FIAT_CURRENCIES)[number];

export const FIAT_CURRENCY_SCALE: Readonly<Record<CustomerFiatCurrency, number>> = {
  USD: 2,
  EUR: 2,
  MXN: 2,
  BRL: 2,
  COP: 2,
  ARS: 2,
};

const MAX_INTEGER_DIGITS = 12;
const NEGATIVE_RE = /^-\s*\d+(?:[.,]\d+)*$/;
const DIGITS_AND_SEPARATORS_RE = /^\d+(?:[.,]\d+)*$/;
const SUPPORTED_FIAT_SET: ReadonlySet<string> = new Set<string>(CUSTOMER_FIAT_CURRENCIES);

export type FiatParseErrorCode =
  | 'EMPTY_OR_NON_STRING'
  | 'UNSUPPORTED_CURRENCY'
  | 'INVALID_CHARACTERS'
  | 'AMBIGUOUS_SEPARATOR'
  | 'SCALE_EXCEEDED'
  | 'NON_POSITIVE_AMOUNT'
  | 'INTEGER_OVERFLOW';

export type FiatParseResult =
  | {
      readonly ok: true;
      readonly currency: CustomerFiatCurrency;
      readonly decimal: CanonicalDecimalString;
      readonly minorUnits: MinorUnits;
      readonly scale: number;
    }
  | {
      readonly ok: false;
      readonly code: FiatParseErrorCode;
      readonly message: string;
    };

export function isCustomerFiatCurrency(value: unknown): value is CustomerFiatCurrency {
  return typeof value === 'string' && SUPPORTED_FIAT_SET.has(value.toUpperCase());
}

export function parseFiatAmountInput(params: {
  readonly raw: unknown;
  readonly currency: string;
}): FiatParseResult {
  const normalizedCurrency = params.currency.trim().toUpperCase();
  if (!isCustomerFiatCurrency(normalizedCurrency)) {
    return {
      ok: false,
      code: 'UNSUPPORTED_CURRENCY',
      message: `Unsupported customer currency "${params.currency}".`,
    };
  }

  if (typeof params.raw !== 'string') {
    return {
      ok: false,
      code: 'EMPTY_OR_NON_STRING',
      message: 'Amount must be a non-empty string.',
    };
  }

  const trimmed = params.raw.trim().replace(/^[$€£]\s*/, '');
  if (!trimmed) {
    return {
      ok: false,
      code: 'EMPTY_OR_NON_STRING',
      message: 'Amount cannot be empty.',
    };
  }

  if (NEGATIVE_RE.test(trimmed)) {
    return {
      ok: false,
      code: 'NON_POSITIVE_AMOUNT',
      message: 'Amount must be greater than zero.',
    };
  }

  if (!DIGITS_AND_SEPARATORS_RE.test(trimmed)) {
    return {
      ok: false,
      code: 'INVALID_CHARACTERS',
      message: 'Amount contains invalid characters.',
    };
  }

  const scale = FIAT_CURRENCY_SCALE[normalizedCurrency];
  const dotCount = (trimmed.match(/\./g) ?? []).length;
  const commaCount = (trimmed.match(/,/g) ?? []).length;

  let integerPart = trimmed;
  let fractionalPart = '';

  if (dotCount > 0 && commaCount > 0) {
    const lastDot = trimmed.lastIndexOf('.');
    const lastComma = trimmed.lastIndexOf(',');
    const decimalSep = lastDot > lastComma ? '.' : ',';
    const thousandsSep = decimalSep === '.' ? ',' : '.';
    const pieces = trimmed.split(decimalSep);
    if (pieces.length !== 2) {
      return {
        ok: false,
        code: 'AMBIGUOUS_SEPARATOR',
        message: 'Amount has ambiguous decimal separators.',
      };
    }
    integerPart = (pieces[0] ?? '').split(thousandsSep).join('');
    fractionalPart = pieces[1] ?? '';
  } else if (dotCount === 1 || commaCount === 1) {
    const sep = dotCount === 1 ? '.' : ',';
    const [left = '', right = ''] = trimmed.split(sep);
    if (right.length === 3 && left.length >= 1 && left.length <= 3) {
      return {
        ok: false,
        code: 'AMBIGUOUS_SEPARATOR',
        message: 'Ambiguous thousands or decimal separator; use plain decimals like 200.00.',
      };
    }
    integerPart = left;
    fractionalPart = right;
  } else if (dotCount > 1 || commaCount > 1) {
    return {
      ok: false,
      code: 'AMBIGUOUS_SEPARATOR',
      message: 'Multiple separators without an unambiguous decimal point.',
    };
  }

  if (fractionalPart.length > scale) {
    return {
      ok: false,
      code: 'SCALE_EXCEEDED',
      message: `${normalizedCurrency} accepts at most ${scale} decimal places.`,
    };
  }

  const cleanInt = integerPart.replace(/^0+(?=\d)/, '') || '0';
  if (cleanInt.length > MAX_INTEGER_DIGITS) {
    return {
      ok: false,
      code: 'INTEGER_OVERFLOW',
      message: 'Amount exceeds maximum allowed magnitude.',
    };
  }

  const paddedFrac = fractionalPart.padEnd(scale, '0');
  const minorBigInt = BigInt(`${cleanInt}${paddedFrac}`);
  if (minorBigInt <= 0n) {
    return {
      ok: false,
      code: 'NON_POSITIVE_AMOUNT',
      message: 'Amount must be greater than zero.',
    };
  }

  return {
    ok: true,
    currency: normalizedCurrency,
    decimal: `${cleanInt}.${paddedFrac}` as CanonicalDecimalString,
    minorUnits: minorBigInt as MinorUnits,
    scale,
  };
}

function resolveFiatIntlLocale(locale?: string): string {
  const trimmed = locale?.trim();
  if (!trimmed) return 'es-EC';
  const lang = normalizeSupportedLanguage(trimmed);
  if (lang) {
    const baseLocale =
      normalizeSupportedLocale(trimmed, lang) ?? LOCALE_CATALOG[lang].defaultLocale;
    return lang === 'ar' ? `${baseLocale}-u-nu-latn` : baseLocale;
  }
  return trimmed.replace(/_/g, '-');
}

export function formatFiatMinorUnits(
  minorUnits: bigint | number,
  currency: CustomerFiatCurrency,
  locale?: string,
  currencyDisplay: 'symbol' | 'code' = 'symbol'
): string {
  const scale = FIAT_CURRENCY_SCALE[currency];
  const value = typeof minorUnits === 'bigint' ? minorUnits : BigInt(Math.round(minorUnits));
  const negative = value < 0n;
  const abs = negative ? -value : value;
  const factor = 10n ** BigInt(scale);
  const whole = abs / factor;
  const frac = (abs % factor).toString().padStart(scale, '0');
  const numeric = Number(`${negative ? '-' : ''}${whole.toString()}.${frac}`);
  const intlLocale = resolveFiatIntlLocale(locale);

  try {
    return new Intl.NumberFormat(intlLocale, {
      style: 'currency',
      currency,
      currencyDisplay,
      minimumFractionDigits: scale,
      maximumFractionDigits: scale,
    }).format(numeric);
  } catch {
    const sign = negative ? '-' : '';
    return `${sign}${whole.toString()}.${frac} ${currency}`;
  }
}
