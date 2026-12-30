import { moneyLocale } from './money';

/** A rate or a price as text, with every decimal it came with. */
export function formatQuoteAmount(amount: string, localeOrLang: string) {
  if (!/^\d{1,80}(?:\.\d{1,18})?$/.test(amount)) return amount;
  const [units, raw = ''] = amount.split('.');
  const fraction = raw.replace(/0+$/, '').padEnd(2, '0');
  return new Intl.NumberFormat(moneyLocale(localeOrLang), {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })
    .formatToParts(BigInt(units!))
    .map((part) => (part.type === 'fraction' ? fraction : part.value))
    .join('');
}
