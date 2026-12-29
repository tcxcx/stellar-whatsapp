import { formatLocaleMoney } from '../../../packages/i18n/src/money';

export function money(lang: string, cents: number, currency = 'USD') {
  return formatLocaleMoney(cents, currency, lang, 'narrowSymbol');
}
