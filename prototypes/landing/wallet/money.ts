import { formatLocaleMoney } from '../../../packages/i18n/src/money';

export function money(lang: string, cents: number, currency = 'USD', plus = false) {
  const sign = plus && cents > 0 ? '+' : '';
  return sign + formatLocaleMoney(cents, currency, lang, 'narrowSymbol');
}
