export function formatQuoteAmount(amount: string, locale: string, currency?: string) {
  if (!/^\d{1,80}(?:\.\d{1,18})?$/.test(amount)) return amount;
  const [units, raw = ''] = amount.split('.');
  const fraction = raw.replace(/0+$/, '').padEnd(2, '0');
  const formatter = new Intl.NumberFormat(locale, {
    numberingSystem: 'latn',
    ...(currency && /^[A-Z]{3}$/.test(currency)
      ? { style: 'currency', currency, currencyDisplay: 'narrowSymbol' }
      : {}),
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  return formatter
    .formatToParts(BigInt(units!))
    .map((part) => (part.type === 'fraction' ? fraction : part.value))
    .join('');
}
