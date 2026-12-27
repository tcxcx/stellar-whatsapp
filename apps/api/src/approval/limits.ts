import type { CustomerWalletRecord, HarnessStore } from '@stellar-whatsapp/db';
import type { ToolExecutorCapabilities } from '@stellar-whatsapp/intelligence';
import type { CanonicalTransferIntent, WalletPolicyConfig } from '@stellar-whatsapp/wallet-core';
import { z } from 'zod';
import localLimits from '../../config/local-wallet-limits.json';
import type { ApprovalSessionKind } from './pages';

export const ROLLING_DAILY_WINDOW_MS = 24 * 60 * 60 * 1000;
const amount = z.number().int().positive();
const settings = z
  .strictObject({
    singleUsdCents: amount,
    rolling24hUsdCents: amount,
  })
  .refine((v) => v.singleUsdCents <= v.rolling24hUsdCents);

type LimitEnv = {
  WALLET_LIMITS?: unknown;
  ENVIRONMENT?: string;
  STELLAR_NETWORK?: string;
};

export function walletPolicy(env: LimitEnv | undefined): WalletPolicyConfig {
  const needsSettings =
    env?.ENVIRONMENT === 'production' || env?.STELLAR_NETWORK === 'stellar-mainnet';
  const raw = env?.WALLET_LIMITS === undefined && !needsSettings ? localLimits : env?.WALLET_LIMITS;
  const limits = settings.safeParse(raw).data;
  return {
    maxSingleTransferCents: limits?.singleUsdCents ?? 0,
    maxDailyVolumeCents: limits?.rolling24hUsdCents ?? 0,
    dailySpentCents: 0,
    requirePasskeyAboveCents: 0,
    allowedNetworks: [
      'stellar-testnet',
      'stellar-mainnet',
      'arc-testnet',
      'arc-mainnet',
      'avalanche-fuji',
      'avalanche-mainnet',
    ],
  };
}

export async function resolveEffectiveWalletPolicy(input: {
  store: HarnessStore;
  customerId: string;
  wallet: Pick<CustomerWalletRecord, 'onchainPolicy'> | null;
  basePolicy: WalletPolicyConfig;
  now: Date;
}) {
  const { store, customerId, wallet, basePolicy, now } = input;
  const sinceIso = new Date(now.getTime() - ROLLING_DAILY_WINDOW_MS).toISOString();
  const used = await store.walletSpendSince(customerId, sinceIso);
  const own = wallet?.onchainPolicy;
  const daily = amount.safeParse(own?.['dailyLimitCents']).data ?? basePolicy.maxDailyVolumeCents;
  const single =
    amount.safeParse(own?.['singleTxLimitCents']).data ?? basePolicy.maxSingleTransferCents;
  const maxDailyVolumeCents = Math.min(daily, basePolicy.maxDailyVolumeCents);
  const maxSingleTransferCents = Math.min(
    single,
    basePolicy.maxSingleTransferCents,
    maxDailyVolumeCents
  );
  return {
    ...basePolicy,
    maxDailyVolumeCents,
    maxSingleTransferCents,
    dailySpentCents: used === null ? maxDailyVolumeCents : basePolicy.dailySpentCents + used,
    hasCompleteSpend: used !== null,
    maximumDailyCents: basePolicy.maxDailyVolumeCents,
    maximumSingleCents: basePolicy.maxSingleTransferCents,
    sinceIso,
  };
}

export function limitView(policy: Awaited<ReturnType<typeof resolveEffectiveWalletPolicy>>) {
  return {
    currency: 'USD' as const,
    dailyLimitCents: policy.maxDailyVolumeCents,
    singleTxLimitCents: policy.maxSingleTransferCents,
    maximumSingleCents: policy.maximumSingleCents,
    maximumDailyCents: policy.maximumDailyCents,
    spentLast24hCents: policy.hasCompleteSpend ? policy.dailySpentCents : null,
  };
}

export async function walletCharge(
  input: {
    intent: Pick<CanonicalTransferIntent, 'actionKind' | 'displayCurrency' | 'displayAmountCents'>;
    sessionKind: ApprovalSessionKind;
  },
  price: NonNullable<ToolExecutorCapabilities['fetchLiveFxRate']>
) {
  const { intent, sessionKind } = input;
  switch (sessionKind) {
    case 'payment_request':
      if (intent.actionKind !== 'p2p_fiat_transfer') return 0;
      break;
    case 'transfer':
    case 'claimable_link':
    case 'cctp_convert':
    case 'anchor_cashout':
    case 'yield_deposit':
      break;
    default:
      return 0;
  }
  const cents = intent.displayAmountCents;
  if (intent.displayCurrency === 'USD') return cents;
  const amountMajor = Math.trunc(cents / 100) + '.' + String(cents % 100).padStart(2, '0');
  const rate = await price({
    fromCurrency: intent.displayCurrency,
    toCurrency: 'USD',
    amountMajor,
  }).catch(() => undefined);
  if (!rate || !Number.isFinite(rate) || rate <= 0) return null;
  const micros = Math.round(rate * 1_000_000);
  if (!Number.isSafeInteger(micros) || micros <= 0) return null;
  const usd = Number((BigInt(cents) * BigInt(micros) + 999999n) / 1000000n);
  return Number.isSafeInteger(usd) && usd > 0 ? usd : null;
}
const denials = {
  LIMIT_PRICING_UNAVAILABLE:
    'We cannot verify the dollar value against your spending limit right now. Try again later.',
  LIMIT_ABOVE_CEILING: 'The new limit exceeds the maximum for this wallet.',
  DENY_SINGLE_TX_LIMIT: 'The payment exceeds your per-payment spending limit.',
  DENY_DAILY_LIMIT: 'The payment exceeds your rolling 24-hour spending limit.',
};
export class LimitFailure extends Error {
  readonly status: 403 | 503;
  constructor(readonly code: keyof typeof denials) {
    super(denials[code]);
    this.status = code === 'LIMIT_PRICING_UNAVAILABLE' ? 503 : 403;
  }
  static check(code: unknown) {
    if (typeof code === 'string' && Object.hasOwn(denials, code))
      throw new LimitFailure(code as keyof typeof denials);
  }
}
