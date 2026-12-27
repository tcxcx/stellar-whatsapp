import type { Sep24AssetInfo } from '@stellar-whatsapp/wallet-stellar';
import { ProviderNotConfiguredError } from './errors';

const scale = 10n ** 18n;

function units(value: number | string) {
  const raw = String(value);
  if (!/^\d{1,12}(?:\.\d{1,18})?$/.test(raw)) return null;
  const [whole, fraction = ''] = raw.split('.');
  return BigInt(whole + fraction.padEnd(18, '0'));
}

export function cashLimits(terms?: Sep24AssetInfo) {
  if (!terms?.enabled) return null;
  const floor = units(terms.minAmount ?? 0);
  const ceiling = units(terms.maxAmount ?? 0);
  if (floor === null || ceiling === null) return null;
  const minimumCents =
    terms.minAmount === undefined ? null : Number((floor * 100n + scale - 1n) / scale);
  const maximumCents = terms.maxAmount === undefined ? null : Number((ceiling * 100n) / scale);
  if (maximumCents !== null && maximumCents < Math.max(1, minimumCents ?? 0)) return null;
  return { minimumCents, maximumCents };
}

export function cashFees(terms?: Sep24AssetInfo) {
  const range = cashLimits(terms);
  if (!terms || !range || (terms.feeFixed === undefined && terms.feePercent === undefined))
    return null;
  const fixed = units(terms.feeFixed ?? 0);
  const percent = units(terms.feePercent ?? 0);
  const minimum = units(terms.feeMinimum ?? 0);
  if (fixed === null || percent === null || minimum === null || percent > 100n * scale) return null;
  return { range, fixed, percent, minimum };
}

type CashPrice =
  | { ok: true; fxRate: string; feeCents: number; receiveAmountCents: number }
  | {
      ok: false;
      reason:
        | 'invalid_amount'
        | 'missing_fees'
        | 'below_fee'
        | 'outside_limits'
        | 'invalid_conversion';
    };

export function priceCashWithdrawal(
  { sendAmountCents, sendCurrency }: { sendAmountCents: number; sendCurrency: 'USD' | 'EUR' },
  terms: Sep24AssetInfo | undefined,
  conversion?: { fromAmount: string; toAmount: string; rate: string }
): CashPrice {
  if (!Number.isSafeInteger(sendAmountCents) || sendAmountCents < 100)
    return { ok: false, reason: 'invalid_amount' };
  const fees = cashFees(terms);
  if (!fees) return { ok: false, reason: 'missing_fees' };
  let usdCents = BigInt(sendAmountCents);
  let fxRate = '1';
  if (sendCurrency === 'EUR') {
    if (!conversion || !units(conversion.rate))
      throw new ProviderNotConfiguredError(
        'FX_RATE_EUR_USD',
        [],
        'A positive live EUR to USD quote is required.'
      );
    const from = units(conversion.fromAmount);
    const to = units(conversion.toAmount);
    if (!from || from * 100n !== usdCents * scale || !to)
      return { ok: false, reason: 'invalid_conversion' };
    usdCents = (to * 100n) / scale;
    if (usdCents < 1n || usdCents > BigInt(Number.MAX_SAFE_INTEGER))
      return { ok: false, reason: 'invalid_conversion' };
    fxRate = conversion.rate;
  }
  const {
    range: { minimumCents, maximumCents },
    fixed,
    percent,
    minimum,
  } = fees;
  if (
    (minimumCents !== null && usdCents < minimumCents) ||
    (maximumCents !== null && usdCents > maximumCents)
  )
    return { ok: false, reason: 'outside_limits' };
  const fee = fixed * 10000n + usdCents * percent;
  const floor = minimum * 10000n;
  const denominator = scale * 100n;
  const feeCents = ((fee > floor ? fee : floor) + denominator - 1n) / denominator;
  if (feeCents >= usdCents) return { ok: false, reason: 'below_fee' };
  return {
    ok: true,
    fxRate,
    feeCents: Number(feeCents),
    receiveAmountCents: Number(usdCents - feeCents),
  };
}
