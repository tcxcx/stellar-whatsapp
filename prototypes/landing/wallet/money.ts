import { formatMoneyWithCode } from '../../../packages/i18n/src/money';

export const money = (lang: string, cents: number, currency = 'USD') =>
  formatMoneyWithCode(cents, currency, lang);
