import type {
  UiTone,
  UiSpec,
  WalletInsightsCardBlock,
  WalletInsightsCategoryItem,
  WalletInsightsDailyBar,
  WalletInsightsWeekPoint,
} from '@stellar-whatsapp/ui/spec';
import {
  deployedArcAddress,
  type HarnessStore,
  type WalletCashflowCategory,
  type WalletCashflowDirection,
  type WalletCashflowFxSource,
  type WalletCashflowKind,
  type WalletCashflowProvenance,
} from '@stellar-whatsapp/db';
import {
  formatLocaleMoney,
  isolateLtr,
  LOCALE_CATALOG,
  normalizeSupportedLocale,
  resolveLanguageCode,
  type SupportedLanguageCode,
} from '@stellar-whatsapp/i18n';

import { getStellarYieldVault } from '@stellar-whatsapp/wallet-stellar';
import { ProviderNotConfiguredError } from './ramp-core';
import type { LiveCustomerWalletBalances, LiveFxRateLookup } from './tool-executor';

export const WALLET_INSIGHTS_UI_RESOURCE_URI = 'ui://pasillo/wallet-insights' as const;

const MS_PER_MINUTE = 60_000;
const MS_PER_DAY = 86_400_000;
const MIN_TZ_OFFSET_MINUTES = -840;
const MAX_TZ_OFFSET_MINUTES = 840;
const ROLLING_WINDOW_DAYS = 28;
const WEEK_DAYS = 7;
const BPS_SCALE = 10_000;
const FX_MICROS_SCALE = 1_000_000;
const SAVINGS_MATRIX_DOTS = 35;
const SPENDING_BAR_MAX_DOTS = 5;
const MAX_TOP_COUNTERPARTIES = 5;

const STELLAR_ADDRESS_RE = /^[GC][A-Z2-7]{55}$/;
const EVM_ADDRESS_RE = /^0x[a-fA-F0-9]{40}$/;

const OUTFLOW_CATEGORY_BY_PROVENANCE: Readonly<
  Record<WalletCashflowProvenance, WalletCashflowCategory>
> = {
  remittance_settlement: 'remittance',
  merchant_pos: 'merchant_pos',
  anchor_ramp: 'cash_out',
  claimable_link: 'peer_transfer',
  approval_execution: 'peer_transfer',
  yield_vault: 'savings',
  fx_conversion: 'fx_swap',
  treasury_rebalance: 'fx_swap',
  goldsky_webhook: 'peer_transfer',
  stellar_webhook: 'peer_transfer',
  stellar_rpc_poll: 'peer_transfer',
  arc_rpc_poll: 'peer_transfer',
  webhook: 'peer_transfer',
  chain_backfill: 'peer_transfer',
};

const INFLOW_CATEGORY_BY_PROVENANCE: Readonly<
  Record<WalletCashflowProvenance, WalletCashflowCategory>
> = {
  anchor_ramp: 'cash_in',
  merchant_pos: 'merchant_pos',
  remittance_settlement: 'remittance',
  claimable_link: 'peer_transfer',
  approval_execution: 'peer_transfer',
  yield_vault: 'savings',
  fx_conversion: 'fx_swap',
  treasury_rebalance: 'fx_swap',
  goldsky_webhook: 'cash_in',
  stellar_webhook: 'cash_in',
  stellar_rpc_poll: 'cash_in',
  arc_rpc_poll: 'cash_in',
  webhook: 'cash_in',
  chain_backfill: 'cash_in',
};

export interface ClassifyWalletCashflowEventInput {
  readonly ownAddresses: ReadonlySet<string> | readonly string[];
  readonly senderAddress?: string | null;
  readonly recipientAddress?: string | null;
  readonly provenance: WalletCashflowProvenance;
  readonly asset?: string;
  readonly pinnedSavingsVaults?: ReadonlySet<string> | readonly string[];
  readonly isRefund?: boolean;
  readonly matchedMerchantRefundForPayer?: boolean;
  readonly matchedUnclaimedLinkEscrowTx?: boolean;
  readonly isCctpBridge?: boolean;
  readonly isFxSwap?: boolean;
  readonly categoryHint?: WalletCashflowCategory;
}

export type ClassifyWalletCashflowEventResult =
  | {
      readonly action: 'ignore';
      readonly reason: 'unrelated_wallet' | 'pending_claim_escrow';
    }
  | {
      readonly action: 'record';
      readonly direction: WalletCashflowDirection;
      readonly kind: WalletCashflowKind;
      readonly category: WalletCashflowCategory;
      readonly counterpartyAddress: string | null;
    };

export interface WalletCashflowAtom {
  readonly id?: string;
  readonly kind: WalletCashflowKind;
  readonly category: WalletCashflowCategory;
  readonly currency: string;
  readonly amountDisplayCents: number;
  readonly amountUsdCents: number | null;
  readonly fxRateMicros?: number | null;
  readonly fxSource: WalletCashflowFxSource;
  readonly counterpartyAddress?: string | null;
  readonly counterpartyLabel?: string | null;
  readonly occurredAtMs: number;
  readonly reorgedAt?: string | null;
}

export interface WalletInsightsCurrencyBalance {
  readonly currency: string;
  readonly availableCents: number;
}

export type WalletAccountName = 'primary' | 'secondary';

interface AccountBalance extends WalletInsightsCurrencyBalance {
  readonly account: WalletAccountName;
}

export interface WalletInsightsYieldPosition {
  readonly id?: string;
  readonly displayName?: string;
  readonly protocol: string;
  readonly vaultAddress: string;
  readonly assetCode: string;
  readonly usdEquivalentCents: number;
  readonly apyBps: number | null;
}

export interface ReduceWalletInsightsInput {
  readonly walletLinked: boolean;
  readonly unavailableAccounts?: readonly WalletAccountName[];
  readonly unavailableSavings?: readonly string[];
  readonly events: readonly WalletCashflowAtom[];
  readonly anchorAtMs: number;
  readonly tzOffsetMinutes?: number;
  readonly liquidUsdCents: number;
  readonly liquidEurCents: number;
  readonly accounts?: readonly AccountBalance[];
  readonly currencies: readonly WalletInsightsCurrencyBalance[];
  readonly yieldPositions: readonly WalletInsightsYieldPosition[];
  readonly liveFxRatesMicrosByCurrency?: Readonly<Record<string, number>>;
}

export type WalletSavingsStatus =
  | 'positive_savings'
  | 'negative_cashflow'
  | 'no_income_vault_active'
  | 'no_income_spending_only'
  | 'no_activity';

export type WalletSavingsBasis = 'vault_net' | 'cashflow_retention';

export interface WalletInsightsDailySlot {
  readonly index: 0 | 1 | 2 | 3 | 4 | 5 | 6;
  readonly dayIso: string;
  readonly dayOfWeek: number;
  readonly grossSpendingUsdCents: number;
  readonly refundInflowUsdCents: number;
  readonly netSpendingUsdCents: number;
  readonly dotHeight: number;
  readonly heightPct: number;
  readonly isPeak: boolean;
}

export interface WalletInsightsWeekSummary {
  readonly weekIndex: 0 | 1 | 2 | 3;
  readonly startDayIso: string;
  readonly endDayIso: string;
  readonly grossSpendingUsdCents: number;
  readonly refundInflowUsdCents: number;
  readonly netSpendingUsdCents: number;
  readonly dailyAverageSpendingUsdCents: number;
  readonly incomeUsdCents: number;
  readonly savingsDepositedUsdCents: number;
  readonly savingsWithdrawnUsdCents: number;
  readonly netSavedUsdCents: number;
  readonly savingsBasis: WalletSavingsBasis;
  readonly savingsRateBps: number | null;
  readonly cashflowRetentionBps: number | null;
  readonly savingsStatus: WalletSavingsStatus;
}

export type SpendingDotHeightsTuple = readonly [
  number,
  number,
  number,
  number,
  number,
  number,
  number,
];

export interface WalletInsightsCurrentWeek extends WalletInsightsWeekSummary {
  readonly days: readonly WalletInsightsDailySlot[];
  readonly peakDayIso: string | null;
  readonly peakDayUsdCents: number;
  readonly spendingChangeBps: number | null;
  readonly savingsRateDeltaBps: number | null;
  readonly spendingDotHeights: SpendingDotHeightsTuple;
  readonly savingsLitDots: number;
}

export interface WalletInsightsCategoryBreakdown {
  readonly category: WalletCashflowCategory;
  readonly grossSpendingUsdCents: number;
  readonly refundInflowUsdCents: number;
  readonly netSpendingUsdCents: number;
  readonly shareBps: number;
  readonly sharePct: number;
  readonly eventCount: number;
}

export interface WalletInsightsCounterpartySummary {
  readonly key: string;
  readonly counterpartyLabel: string | null;
  readonly counterpartyAddress: string | null;
  readonly netSpendingUsdCents: number;
  readonly eventCount: number;
}

export type WalletBalanceStatus = NonNullable<WalletInsightsCardBlock['balanceStatus']>;

export interface WalletInsightsBalanceContext {
  readonly status: WalletBalanceStatus;
  readonly accounts: readonly AccountBalance[];
  readonly liquidUsdCents: number | null;
  readonly liquidEurCents: number | null;
  readonly liquidValueUsdCents: number | null;
  readonly savingsVaultsUsdCents: number | null;
  /** Accounts that did not answer. The amounts here leave their money out. */
  readonly unavailableAccounts: readonly WalletAccountName[];
  readonly unavailableSavings: readonly string[];
  readonly totalNetWorthUsdCents: number | null;
  readonly totalsByCurrency: readonly { readonly currency: string; readonly totalCents: number }[];
  readonly unquotedCurrencies: readonly string[];
  readonly weightedSavingsApyBps: number | null;
  readonly currencies: readonly WalletInsightsCurrencyBalance[];
  readonly yieldPositions: readonly WalletInsightsYieldPosition[];
}

export type WalletInsightsFxNormalization =
  | { readonly status: 'complete'; readonly unquotedCurrencies: readonly [] }
  | { readonly status: 'partial_unquoted'; readonly unquotedCurrencies: readonly string[] };

export interface WalletInsightsSnapshot {
  readonly walletLinked: boolean;
  readonly anchorAtMs: number;
  readonly tzOffsetMinutes: number;
  readonly anchorDayIso: string;
  readonly current7d: WalletInsightsCurrentWeek;
  readonly previous7d: WalletInsightsWeekSummary;
  readonly weeks28d: readonly [
    WalletInsightsWeekSummary,
    WalletInsightsWeekSummary,
    WalletInsightsWeekSummary,
    WalletInsightsWeekSummary,
  ];
  readonly topCategories7d: readonly WalletInsightsCategoryBreakdown[];
  readonly topCounterparties7d: readonly WalletInsightsCounterpartySummary[];
  readonly balanceContext: WalletInsightsBalanceContext;
  readonly fxNormalization: WalletInsightsFxNormalization;
}

export type WalletInsightsFocus = 'overview' | 'spending' | 'savings';

export type WalletInsightsUiTone = UiTone;
export type WalletInsightsDailyBarSpec = WalletInsightsDailyBar;
export type WalletInsightsCategorySpec = WalletInsightsCategoryItem;
export type WalletInsightsWeekPointSpec = WalletInsightsWeekPoint;
export type WalletInsightsCardSpecBlock = WalletInsightsCardBlock &
  Required<Pick<WalletInsightsCardBlock, 'balanceStatus' | 'labels'>>;
export type WalletInsightsUiSpec = UiSpec<readonly [WalletInsightsCardSpecBlock]>;

export interface BuildWalletInsightsSpecOptions {
  readonly locale?: string;
  readonly focus?: WalletInsightsFocus;
}

function normalizeAddressForMatch(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('0x') || trimmed.startsWith('0X')) {
    return trimmed.toLowerCase();
  }
  return trimmed.toUpperCase();
}

function buildNormalizedAddressSet(
  addresses: ReadonlySet<string> | readonly string[] | undefined
): ReadonlySet<string> {
  const out = new Set<string>();
  if (!addresses) return out;
  for (const addr of addresses) {
    const normalized = normalizeAddressForMatch(addr);
    if (normalized) out.add(normalized);
  }
  return out;
}

function normalizeCurrencyCode(raw: string | undefined | null): string {
  const cleaned = (raw ?? '').trim().toUpperCase();
  return cleaned || 'USD';
}

function sanitizeFiatCurrencyLabel(code: string): string {
  const upper = code.trim().toUpperCase();
  if (upper === 'USDC') return 'USD';
  if (upper === 'EURC') return 'EUR';
  if (upper === 'XLM' || upper === 'ETH') return 'other currencies';
  return upper;
}

function clampInt(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, Math.round(value)));
}

export function clampTzOffsetMinutes(raw: number | undefined): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return 0;
  return Math.min(MAX_TZ_OFFSET_MINUTES, Math.max(MIN_TZ_OFFSET_MINUTES, Math.trunc(raw)));
}

export function toLocalDayIndex(epochMs: number, tzOffsetMinutes: number): number {
  return Math.floor((epochMs + tzOffsetMinutes * MS_PER_MINUTE) / MS_PER_DAY);
}

export function localDayIndexToIsoDate(dayIndex: number): string {
  return new Date(dayIndex * MS_PER_DAY).toISOString().slice(0, 10);
}

export function classifyWalletCashflowEvent(
  input: ClassifyWalletCashflowEventInput
): ClassifyWalletCashflowEventResult {
  const ownSet = buildNormalizedAddressSet(input.ownAddresses);
  const senderRaw = input.senderAddress?.trim() || null;
  const recipientRaw = input.recipientAddress?.trim() || null;
  const senderNorm = normalizeAddressForMatch(senderRaw);
  const recipientNorm = normalizeAddressForMatch(recipientRaw);

  const senderIsOwn = senderNorm !== null && ownSet.has(senderNorm);
  const recipientIsOwn = recipientNorm !== null && ownSet.has(recipientNorm);

  if (!senderIsOwn && !recipientIsOwn) {
    return { action: 'ignore', reason: 'unrelated_wallet' };
  }

  if (input.matchedUnclaimedLinkEscrowTx === true) {
    return { action: 'ignore', reason: 'pending_claim_escrow' };
  }

  const direction: WalletCashflowDirection =
    senderIsOwn && recipientIsOwn ? 'self' : senderIsOwn ? 'outflow' : 'inflow';
  const counterpartyAddress: string | null =
    direction === 'outflow' ? recipientRaw : direction === 'inflow' ? senderRaw : null;
  const counterpartyNorm = normalizeAddressForMatch(counterpartyAddress);

  if (
    direction === 'self' ||
    input.isCctpBridge === true ||
    input.isFxSwap === true ||
    input.provenance === 'fx_conversion' ||
    input.provenance === 'treasury_rebalance'
  ) {
    return {
      action: 'record',
      direction,
      kind: 'swap_neutral',
      category: 'fx_swap',
      counterpartyAddress,
    };
  }

  const vaultSet = buildNormalizedAddressSet(input.pinnedSavingsVaults);
  const isVaultInteraction =
    input.provenance === 'yield_vault' ||
    (counterpartyNorm !== null && vaultSet.has(counterpartyNorm));

  if (isVaultInteraction) {
    return {
      action: 'record',
      direction,
      kind: direction === 'outflow' ? 'savings_deposit' : 'savings_withdraw',
      category: 'savings',
      counterpartyAddress,
    };
  }

  if (
    direction === 'inflow' &&
    (input.isRefund === true || input.matchedMerchantRefundForPayer === true)
  ) {
    return {
      action: 'record',
      direction: 'inflow',
      kind: 'refund_inflow',
      category: 'merchant_pos',
      counterpartyAddress,
    };
  }

  if (direction === 'outflow') {
    return {
      action: 'record',
      direction: 'outflow',
      kind: 'spending_outflow',
      category: input.categoryHint ?? OUTFLOW_CATEGORY_BY_PROVENANCE[input.provenance],
      counterpartyAddress,
    };
  }

  return {
    action: 'record',
    direction: 'inflow',
    kind: 'income_inflow',
    category: input.categoryHint ?? INFLOW_CATEGORY_BY_PROVENANCE[input.provenance],
    counterpartyAddress,
  };
}

interface MutableDayAccumulator {
  grossSpendingUsdCents: number;
  refundInflowUsdCents: number;
  incomeUsdCents: number;
  savingsDepositedUsdCents: number;
  savingsWithdrawnUsdCents: number;
}

interface MutableCategoryAccumulator {
  grossSpendingUsdCents: number;
  refundInflowUsdCents: number;
  eventCount: number;
}

interface MutableCounterpartyAccumulator {
  readonly key: string;
  counterpartyLabel: string | null;
  counterpartyAddress: string | null;
  grossSpendingUsdCents: number;
  refundInflowUsdCents: number;
  eventCount: number;
}

function createEmptyDayAccumulator(): MutableDayAccumulator {
  return {
    grossSpendingUsdCents: 0,
    refundInflowUsdCents: 0,
    incomeUsdCents: 0,
    savingsDepositedUsdCents: 0,
    savingsWithdrawnUsdCents: 0,
  };
}

function resolveEventUsdCents(
  event: WalletCashflowAtom,
  liveRatesByCurrency: ReadonlyMap<string, number>
):
  | { readonly ok: true; readonly usdCents: number }
  | { readonly ok: false; readonly currency: string } {
  if (
    typeof event.amountUsdCents === 'number' &&
    Number.isFinite(event.amountUsdCents) &&
    event.amountUsdCents >= 0
  ) {
    return { ok: true, usdCents: Math.round(event.amountUsdCents) };
  }

  const currency = normalizeCurrencyCode(event.currency);
  const liveRateMicros = liveRatesByCurrency.get(currency);
  if (typeof liveRateMicros === 'number' && Number.isFinite(liveRateMicros) && liveRateMicros > 0) {
    const safeDisplayCents =
      typeof event.amountDisplayCents === 'number' && Number.isFinite(event.amountDisplayCents)
        ? Math.max(0, event.amountDisplayCents)
        : 0;
    return {
      ok: true,
      usdCents: Math.round((safeDisplayCents * liveRateMicros) / FX_MICROS_SCALE),
    };
  }

  return { ok: false, currency };
}

function computeSavingsStatus(input: {
  readonly incomeUsdCents: number;
  readonly netSpendingUsdCents: number;
  readonly savingsDepositedUsdCents: number;
  readonly savingsWithdrawnUsdCents: number;
  readonly netSavedUsdCents: number;
}): WalletSavingsStatus {
  const hasVaultActivity = input.savingsDepositedUsdCents > 0 || input.savingsWithdrawnUsdCents > 0;

  if (input.incomeUsdCents === 0) {
    if (hasVaultActivity) return 'no_income_vault_active';
    if (input.netSpendingUsdCents > 0) return 'no_income_spending_only';
    return 'no_activity';
  }

  return input.netSavedUsdCents < 0 ? 'negative_cashflow' : 'positive_savings';
}

function buildWeekSummary(
  weekIndex: 0 | 1 | 2 | 3,
  startDayIndex: number,
  days: readonly MutableDayAccumulator[]
): WalletInsightsWeekSummary {
  let grossSpendingUsdCents = 0;
  let refundInflowUsdCents = 0;
  let incomeUsdCents = 0;
  let savingsDepositedUsdCents = 0;
  let savingsWithdrawnUsdCents = 0;

  for (const day of days) {
    grossSpendingUsdCents += day.grossSpendingUsdCents;
    refundInflowUsdCents += day.refundInflowUsdCents;
    incomeUsdCents += day.incomeUsdCents;
    savingsDepositedUsdCents += day.savingsDepositedUsdCents;
    savingsWithdrawnUsdCents += day.savingsWithdrawnUsdCents;
  }

  const netSpendingUsdCents = Math.max(0, grossSpendingUsdCents - refundInflowUsdCents);
  const dailyAverageSpendingUsdCents = Math.round(netSpendingUsdCents / WEEK_DAYS);
  const hasVaultActivity = savingsDepositedUsdCents > 0 || savingsWithdrawnUsdCents > 0;
  const savingsBasis: WalletSavingsBasis = hasVaultActivity ? 'vault_net' : 'cashflow_retention';
  const cashflowRetainedUsdCents = incomeUsdCents - netSpendingUsdCents;
  const netSavedUsdCents = hasVaultActivity
    ? savingsDepositedUsdCents - savingsWithdrawnUsdCents
    : cashflowRetainedUsdCents;

  const savingsRateBps =
    incomeUsdCents === 0
      ? null
      : clampInt(
          Math.round((netSavedUsdCents * BPS_SCALE) / incomeUsdCents),
          -BPS_SCALE,
          BPS_SCALE
        );

  const cashflowRetentionBps =
    incomeUsdCents === 0
      ? null
      : clampInt(
          Math.round((cashflowRetainedUsdCents * BPS_SCALE) / incomeUsdCents),
          -BPS_SCALE,
          BPS_SCALE
        );

  const savingsStatus = computeSavingsStatus({
    incomeUsdCents,
    netSpendingUsdCents,
    savingsDepositedUsdCents,
    savingsWithdrawnUsdCents,
    netSavedUsdCents,
  });

  return {
    weekIndex,
    startDayIso: localDayIndexToIsoDate(startDayIndex),
    endDayIso: localDayIndexToIsoDate(startDayIndex + WEEK_DAYS - 1),
    grossSpendingUsdCents,
    refundInflowUsdCents,
    netSpendingUsdCents,
    dailyAverageSpendingUsdCents,
    incomeUsdCents,
    savingsDepositedUsdCents,
    savingsWithdrawnUsdCents,
    netSavedUsdCents,
    savingsBasis,
    savingsRateBps,
    cashflowRetentionBps,
    savingsStatus,
  };
}

function allocateHamiltonShareBps(
  items: ReadonlyArray<{
    readonly category: WalletCashflowCategory;
    readonly grossSpendingUsdCents: number;
    readonly refundInflowUsdCents: number;
    readonly netSpendingUsdCents: number;
    readonly eventCount: number;
  }>
): readonly WalletInsightsCategoryBreakdown[] {
  if (items.length === 0) return [];
  const total = items.reduce((sum, item) => sum + item.netSpendingUsdCents, 0);
  if (total <= 0) return [];

  const provisional = items.map((item, idx) => {
    const scaled = item.netSpendingUsdCents * BPS_SCALE;
    return {
      idx,
      item,
      floorBps: Math.floor(scaled / total),
      remainder: scaled % total,
    };
  });

  const floorSum = provisional.reduce((sum, entry) => sum + entry.floorBps, 0);
  const deficit = BPS_SCALE - floorSum;

  const rankedForRemainder = [...provisional].sort(
    (a, b) =>
      b.remainder - a.remainder ||
      b.item.netSpendingUsdCents - a.item.netSpendingUsdCents ||
      a.item.category.localeCompare(b.item.category)
  );

  const bonusByIdx = new Map<number, number>();
  for (let i = 0; i < deficit && i < rankedForRemainder.length; i += 1) {
    const entry = rankedForRemainder[i]!;
    bonusByIdx.set(entry.idx, 1);
  }

  return provisional.map((entry) => {
    const shareBps = entry.floorBps + (bonusByIdx.get(entry.idx) ?? 0);
    return {
      category: entry.item.category,
      grossSpendingUsdCents: entry.item.grossSpendingUsdCents,
      refundInflowUsdCents: entry.item.refundInflowUsdCents,
      netSpendingUsdCents: entry.item.netSpendingUsdCents,
      shareBps,
      sharePct: Math.round(shareBps / 100),
      eventCount: entry.item.eventCount,
    };
  });
}

type BalanceInput = Omit<
  ReduceWalletInsightsInput,
  'events' | 'anchorAtMs' | 'tzOffsetMinutes' | 'liveFxRatesMicrosByCurrency'
>;

function computeBalanceContext(
  input: BalanceInput,
  rates: ReadonlyMap<string, number>
): WalletInsightsBalanceContext {
  const liquidUsdCents = Math.max(0, Math.round(input.liquidUsdCents));
  const liquidEurCents = Math.max(0, Math.round(input.liquidEurCents));

  let savingsVaultsUsdCents = 0;
  let weightedApyNumerator: number | null = 0;

  const normalizedPositions: WalletInsightsYieldPosition[] = [];
  for (const pos of input.yieldPositions) {
    const usdEquivalentCents = Math.max(0, Math.round(pos.usdEquivalentCents));
    const apyBps = pos.apyBps === null ? null : Math.max(0, Math.round(pos.apyBps));
    savingsVaultsUsdCents += usdEquivalentCents;
    if (usdEquivalentCents && apyBps === null) weightedApyNumerator = null;
    else if (weightedApyNumerator !== null && apyBps !== null)
      weightedApyNumerator += usdEquivalentCents * apyBps;
    normalizedPositions.push({
      ...(pos.id !== undefined ? { id: pos.id } : {}),
      ...(pos.displayName ? { displayName: pos.displayName } : {}),
      protocol: pos.protocol,
      vaultAddress: pos.vaultAddress,
      assetCode: pos.assetCode,
      usdEquivalentCents,
      apyBps,
    });
  }

  const unavailableAccounts = input.unavailableAccounts ?? [];
  const partial = unavailableAccounts.length > 0;
  const unavailableSavings = input.unavailableSavings ?? [];
  const savingsUnknown =
    unavailableSavings.length > 0 || !Number.isSafeInteger(savingsVaultsUsdCents);
  const weightedSavingsApyBps =
    !savingsUnknown && savingsVaultsUsdCents > 0 && weightedApyNumerator !== null
      ? Math.round(weightedApyNumerator / savingsVaultsUsdCents)
      : null;
  const totals = new Map<string, number>();
  if (input.walletLinked) {
    for (const entry of input.currencies)
      totals.set(
        normalizeCurrencyCode(entry.currency),
        Math.max(0, Math.round(entry.availableCents))
      );
    if (liquidUsdCents) totals.set('USD', liquidUsdCents);
    if (liquidEurCents) totals.set('EUR', liquidEurCents);
  }
  const currencies = Array.from(totals, ([currency, availableCents]) => ({
    currency,
    availableCents,
  }));
  if (savingsVaultsUsdCents) totals.set('USD', liquidUsdCents + savingsVaultsUsdCents);
  const totalsByCurrency = [...totals]
    .filter(([, cents]) => cents > 0)
    .map(([currency, totalCents]) => ({ currency, totalCents }));
  const unquotedCurrencies: string[] = [];
  let liquidValue = liquidUsdCents;
  const scale = BigInt(FX_MICROS_SCALE);
  for (const { currency, totalCents } of totalsByCurrency) {
    if (currency === 'USD') continue;
    const micros = rates.get(currency);
    if (!micros || !Number.isSafeInteger(totalCents)) {
      unquotedCurrencies.push(currency);
      continue;
    }
    liquidValue += Number((BigInt(totalCents) * BigInt(micros) + scale / 2n) / scale);
  }
  const total = liquidValue + savingsVaultsUsdCents;
  const status: WalletBalanceStatus = !input.walletLinked
    ? 'unlinked'
    : partial || savingsUnknown || !Number.isSafeInteger(total)
      ? 'unavailable'
      : 'live';
  return {
    status,
    accounts: input.walletLinked ? (input.accounts ?? []) : [],
    liquidUsdCents: partial ? null : liquidUsdCents,
    liquidEurCents: partial ? null : liquidEurCents,
    liquidValueUsdCents:
      partial || unquotedCurrencies.length || !Number.isSafeInteger(liquidValue)
        ? null
        : liquidValue,
    savingsVaultsUsdCents: savingsUnknown ? null : savingsVaultsUsdCents,
    unavailableAccounts,
    unavailableSavings,
    totalNetWorthUsdCents: status === 'unavailable' || unquotedCurrencies.length ? null : total,
    totalsByCurrency: input.walletLinked ? totalsByCurrency : [],
    unquotedCurrencies,
    weightedSavingsApyBps,
    currencies,
    yieldPositions: normalizedPositions,
  };
}

export function reduceWalletInsights(input: ReduceWalletInsightsInput): WalletInsightsSnapshot {
  const tzOffsetMinutes = clampTzOffsetMinutes(input.tzOffsetMinutes);
  const anchorDayIndex = toLocalDayIndex(input.anchorAtMs, tzOffsetMinutes);
  const windowStartDayIndex = anchorDayIndex - (ROLLING_WINDOW_DAYS - 1);
  const currentWeekStartDayIndex = anchorDayIndex - (WEEK_DAYS - 1);

  const liveRatesByCurrency = new Map<string, number>();
  if (input.liveFxRatesMicrosByCurrency) {
    for (const [rawCode, rateMicros] of Object.entries(input.liveFxRatesMicrosByCurrency)) {
      if (Number.isSafeInteger(rateMicros) && rateMicros > 0) {
        liveRatesByCurrency.set(normalizeCurrencyCode(rawCode), rateMicros);
      }
    }
  }

  const dayBuckets: MutableDayAccumulator[] = Array.from({ length: ROLLING_WINDOW_DAYS }, () =>
    createEmptyDayAccumulator()
  );
  const categoryBuckets = new Map<WalletCashflowCategory, MutableCategoryAccumulator>();
  const counterpartyBuckets = new Map<string, MutableCounterpartyAccumulator>();
  const balanceContext = computeBalanceContext(input, liveRatesByCurrency);
  const unquotedCurrencySet = new Set(balanceContext.unquotedCurrencies);

  for (const event of input.events) {
    if (event.reorgedAt !== null && event.reorgedAt !== undefined) continue;
    if (event.kind === 'swap_neutral') continue;

    const dayIndex = toLocalDayIndex(event.occurredAtMs, tzOffsetMinutes);
    if (dayIndex < windowStartDayIndex || dayIndex > anchorDayIndex) continue;

    const resolved = resolveEventUsdCents(event, liveRatesByCurrency);
    if (!resolved.ok) {
      unquotedCurrencySet.add(resolved.currency);
      continue;
    }

    const usdCents = resolved.usdCents;
    const slot = dayBuckets[dayIndex - windowStartDayIndex]!;
    const inCurrentWeek = dayIndex >= currentWeekStartDayIndex;

    switch (event.kind) {
      case 'spending_outflow': {
        slot.grossSpendingUsdCents += usdCents;
        if (inCurrentWeek) {
          const cat = categoryBuckets.get(event.category) ?? {
            grossSpendingUsdCents: 0,
            refundInflowUsdCents: 0,
            eventCount: 0,
          };
          cat.grossSpendingUsdCents += usdCents;
          cat.eventCount += 1;
          categoryBuckets.set(event.category, cat);

          const addrRaw = event.counterpartyAddress?.trim() || null;
          const labelRaw = event.counterpartyLabel?.trim() || null;
          const addrNorm = normalizeAddressForMatch(addrRaw);
          const cpKey = addrNorm
            ? `addr:${addrNorm}`
            : labelRaw
              ? `label:${labelRaw.toLowerCase()}`
              : null;
          if (cpKey) {
            const cp = counterpartyBuckets.get(cpKey) ?? {
              key: cpKey,
              counterpartyLabel: labelRaw,
              counterpartyAddress: addrRaw,
              grossSpendingUsdCents: 0,
              refundInflowUsdCents: 0,
              eventCount: 0,
            };
            if (!cp.counterpartyLabel && labelRaw) cp.counterpartyLabel = labelRaw;
            if (!cp.counterpartyAddress && addrRaw) cp.counterpartyAddress = addrRaw;
            cp.grossSpendingUsdCents += usdCents;
            cp.eventCount += 1;
            counterpartyBuckets.set(cpKey, cp);
          }
        }
        break;
      }

      case 'refund_inflow': {
        slot.refundInflowUsdCents += usdCents;
        if (inCurrentWeek) {
          const cat = categoryBuckets.get(event.category) ?? {
            grossSpendingUsdCents: 0,
            refundInflowUsdCents: 0,
            eventCount: 0,
          };
          cat.refundInflowUsdCents += usdCents;
          categoryBuckets.set(event.category, cat);

          const addrRaw = event.counterpartyAddress?.trim() || null;
          const labelRaw = event.counterpartyLabel?.trim() || null;
          const addrNorm = normalizeAddressForMatch(addrRaw);
          const cpKey = addrNorm
            ? `addr:${addrNorm}`
            : labelRaw
              ? `label:${labelRaw.toLowerCase()}`
              : null;
          if (cpKey) {
            const cp = counterpartyBuckets.get(cpKey);
            if (cp) {
              cp.refundInflowUsdCents += usdCents;
            }
          }
        }
        break;
      }

      case 'income_inflow':
        slot.incomeUsdCents += usdCents;
        break;

      case 'savings_deposit':
        slot.savingsDepositedUsdCents += usdCents;
        break;

      case 'savings_withdraw':
        slot.savingsWithdrawnUsdCents += usdCents;
        break;
    }
  }

  const week0 = buildWeekSummary(0, windowStartDayIndex, dayBuckets.slice(0, 7));
  const week1 = buildWeekSummary(1, windowStartDayIndex + 7, dayBuckets.slice(7, 14));
  const week2 = buildWeekSummary(2, windowStartDayIndex + 14, dayBuckets.slice(14, 21));
  const week3Base = buildWeekSummary(3, currentWeekStartDayIndex, dayBuckets.slice(21, 28));

  const currentDayBuckets = dayBuckets.slice(21, 28);
  const dailyNetAmounts = currentDayBuckets.map((day) =>
    Math.max(0, day.grossSpendingUsdCents - day.refundInflowUsdCents)
  );

  let peakDayOffset = -1;
  let peakDayUsdCents = 0;
  for (let i = 0; i < WEEK_DAYS; i += 1) {
    const amount = dailyNetAmounts[i]!;
    if (amount > peakDayUsdCents) {
      peakDayUsdCents = amount;
      peakDayOffset = i;
    }
  }

  const peakDayIso =
    peakDayOffset >= 0 ? localDayIndexToIsoDate(currentWeekStartDayIndex + peakDayOffset) : null;

  const dotHeightsArr: number[] = [];
  const currentDays: WalletInsightsDailySlot[] = [];

  for (let i = 0; i < WEEK_DAYS; i += 1) {
    const bucket = currentDayBuckets[i]!;
    const dayIndex = currentWeekStartDayIndex + i;
    const netSpendingUsdCents = dailyNetAmounts[i]!;
    const heightPct =
      peakDayUsdCents > 0
        ? clampInt(Math.round((netSpendingUsdCents / peakDayUsdCents) * 100), 0, 100)
        : 0;
    const dotHeight =
      peakDayUsdCents > 0 && netSpendingUsdCents > 0
        ? clampInt(
            Math.round((netSpendingUsdCents / peakDayUsdCents) * SPENDING_BAR_MAX_DOTS),
            1,
            SPENDING_BAR_MAX_DOTS
          )
        : 0;
    dotHeightsArr.push(dotHeight);
    currentDays.push({
      index: i as 0 | 1 | 2 | 3 | 4 | 5 | 6,
      dayIso: localDayIndexToIsoDate(dayIndex),
      dayOfWeek: new Date(dayIndex * MS_PER_DAY).getUTCDay(),
      grossSpendingUsdCents: bucket.grossSpendingUsdCents,
      refundInflowUsdCents: bucket.refundInflowUsdCents,
      netSpendingUsdCents,
      dotHeight,
      heightPct,
      isPeak: peakDayOffset === i,
    });
  }

  const spendingDotHeights: SpendingDotHeightsTuple = [
    dotHeightsArr[0]!,
    dotHeightsArr[1]!,
    dotHeightsArr[2]!,
    dotHeightsArr[3]!,
    dotHeightsArr[4]!,
    dotHeightsArr[5]!,
    dotHeightsArr[6]!,
  ];

  const spendingChangeBps =
    week2.netSpendingUsdCents === 0
      ? null
      : Math.round(
          ((week3Base.netSpendingUsdCents - week2.netSpendingUsdCents) * BPS_SCALE) /
            week2.netSpendingUsdCents
        );

  const savingsRateDeltaBps =
    week3Base.savingsRateBps === null || week2.savingsRateBps === null
      ? null
      : week3Base.savingsRateBps - week2.savingsRateBps;

  const savingsLitDots =
    week3Base.savingsRateBps === null || week3Base.savingsRateBps <= 0
      ? 0
      : clampInt(
          Math.round((week3Base.savingsRateBps / BPS_SCALE) * SAVINGS_MATRIX_DOTS),
          0,
          SAVINGS_MATRIX_DOTS
        );

  const current7d: WalletInsightsCurrentWeek = {
    ...week3Base,
    days: currentDays,
    peakDayIso,
    peakDayUsdCents,
    spendingChangeBps,
    savingsRateDeltaBps,
    spendingDotHeights,
    savingsLitDots,
  };

  const positiveCategories = [...categoryBuckets.entries()]
    .map(([category, acc]) => ({
      category,
      grossSpendingUsdCents: acc.grossSpendingUsdCents,
      refundInflowUsdCents: acc.refundInflowUsdCents,
      netSpendingUsdCents: Math.max(0, acc.grossSpendingUsdCents - acc.refundInflowUsdCents),
      eventCount: acc.eventCount,
    }))
    .filter((item) => item.netSpendingUsdCents > 0)
    .sort(
      (a, b) =>
        b.netSpendingUsdCents - a.netSpendingUsdCents || a.category.localeCompare(b.category)
    );

  const topCategories7d = allocateHamiltonShareBps(positiveCategories);

  const topCounterparties7d: WalletInsightsCounterpartySummary[] = [...counterpartyBuckets.values()]
    .map((acc) => ({
      key: acc.key,
      counterpartyLabel: acc.counterpartyLabel,
      counterpartyAddress: acc.counterpartyAddress,
      netSpendingUsdCents: Math.max(0, acc.grossSpendingUsdCents - acc.refundInflowUsdCents),
      eventCount: acc.eventCount,
    }))
    .filter((item) => item.netSpendingUsdCents > 0)
    .sort(
      (a, b) =>
        b.netSpendingUsdCents - a.netSpendingUsdCents ||
        b.eventCount - a.eventCount ||
        a.key.localeCompare(b.key)
    )
    .slice(0, MAX_TOP_COUNTERPARTIES);

  const unquotedCurrencies = [...unquotedCurrencySet].sort();
  const fxNormalization: WalletInsightsFxNormalization =
    unquotedCurrencies.length === 0
      ? { status: 'complete', unquotedCurrencies: [] }
      : { status: 'partial_unquoted', unquotedCurrencies };

  return {
    walletLinked: input.walletLinked,
    anchorAtMs: input.anchorAtMs,
    tzOffsetMinutes,
    anchorDayIso: localDayIndexToIsoDate(anchorDayIndex),
    current7d,
    previous7d: week2,
    weeks28d: [week0, week1, week2, week3Base],
    topCategories7d,
    topCounterparties7d,
    balanceContext,
    fxNormalization,
  };
}

interface InsightsCopy {
  readonly titleOverview: string;
  readonly titleSpending: string;
  readonly titleSavings: string;
  readonly unlinkedSubtitle: string;
  readonly linkedSubtitle: (netWorth: string, savingsRate: string) => string;
  readonly apySuffix: string;
  readonly vsLastWeek: string;
  readonly firstActiveWeek: string;
  readonly noPriorBaseline: string;
  readonly noActivityYet: string;
  readonly refundedSuffix: (amount: string) => string;
  readonly dailyAvgSuffix: (amount: string) => string;
  readonly ptsLabel: string;
  readonly thisWeekShort: string;
  readonly weekShortPrefix: string;
  readonly weekdays: readonly [string, string, string, string, string, string, string];
  readonly months: readonly [
    string,
    string,
    string,
    string,
    string,
    string,
    string,
    string,
    string,
    string,
    string,
    string,
  ];
  readonly categories: Readonly<Record<WalletCashflowCategory, string>>;
  readonly savingsSummaryPositiveCashflow: (saved: string, income: string) => string;
  readonly savingsSummaryPositiveVault: (saved: string, income: string) => string;
  readonly savingsSummaryNegativeCashflow: (overspent: string, income: string) => string;
  readonly savingsSummaryNegativeVault: (withdrawn: string) => string;
  readonly savingsSummaryNoIncomeVaultDeposited: (amount: string) => string;
  readonly savingsSummaryNoIncomeVaultWithdrawn: (amount: string) => string;
  readonly savingsSummaryNoIncomeSpendingOnly: (spent: string) => string;
  readonly savingsSummaryNoActivity: string;
  readonly unquotedNote: (currencies: string) => string;
  readonly dashboard: {
    readonly live: string;
    readonly unlinked: string;
    readonly breakdown: string;
    readonly trend: string;
  };
  readonly unavailable: string;
  readonly waTitle: string;
  readonly waUnlinkedBody: string;
  readonly waTotalBalance: string;
  readonly waAvailable: string;
  readonly primary: string;
  readonly secondary: string;
  readonly waSavings: string;
  readonly waWeeklySpending: string;
  readonly waPeak: string;
  readonly waSavingsRate: string;
  readonly waTopCategory: string;
  readonly waNoIncomeHint: string;
  readonly waNoActivityLine: string;
}

export function categoryLabel(lang: SupportedLanguageCode, category: WalletCashflowCategory) {
  return INSIGHTS_COPY[lang].categories[category];
}

const INSIGHTS_COPY: Readonly<Record<SupportedLanguageCode, InsightsCopy>> = {
  en: {
    titleOverview: 'Spending & Savings',
    titleSpending: 'Weekly Spending',
    titleSavings: 'Savings Rate',
    unlinkedSubtitle: 'Link your wallet to track weekly spending and savings',
    linkedSubtitle: (netWorth, savingsRate) =>
      `Total balance ${netWorth} · Savings rate ${savingsRate}`,
    apySuffix: 'APY',
    vsLastWeek: 'vs last week',
    firstActiveWeek: 'First active week',
    noPriorBaseline: 'No prior baseline',
    noActivityYet: 'No activity yet',
    refundedSuffix: (amount) => `${amount} refunded`,
    dailyAvgSuffix: (amount) => `${amount} / day`,
    ptsLabel: 'pts',
    thisWeekShort: 'This wk',
    weekShortPrefix: 'W',
    weekdays: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'],
    months: ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'],
    categories: {
      remittance: 'Family transfers',
      merchant_pos: 'Everyday merchants',
      peer_transfer: 'Personal transfers',
      cash_out: 'Cash pickup',
      cash_in: 'Cash deposits',
      savings: 'Savings',
      fx_swap: 'Currency exchange',
      other: 'Other',
    },
    savingsSummaryPositiveCashflow: (saved, income) => `Saved ${saved} of ${income} incoming`,
    savingsSummaryPositiveVault: (saved, income) =>
      `Saved ${saved} in savings of ${income} incoming`,
    savingsSummaryNegativeCashflow: (overspent, income) =>
      `Spent ${overspent} more than ${income} incoming`,
    savingsSummaryNegativeVault: (withdrawn) => `Withdrew ${withdrawn} net from savings`,
    savingsSummaryNoIncomeVaultDeposited: (amount) =>
      `Added ${amount} to savings with no new income this week`,
    savingsSummaryNoIncomeVaultWithdrawn: (amount) =>
      `Withdrew ${amount} from savings with no new income this week`,
    savingsSummaryNoIncomeSpendingOnly: (spent) => `Spent ${spent} with no new income this week`,
    savingsSummaryNoActivity: 'No settled inflows or spending this week',
    unquotedNote: (currencies) =>
      `No live rate for ${currencies}. USD estimates exclude those currencies.`,
    dashboard: {
      live: 'Live summary',
      unlinked: 'Wallet not linked',
      breakdown: 'Spending breakdown',
      trend: 'Weekly trend',
    },
    unavailable: 'Unavailable',
    waTitle: 'Weekly summary',
    waUnlinkedBody:
      'Your wallet is not linked yet. Link your Pasillo account to track weekly spending and savings rate.',
    waTotalBalance: 'Total balance',
    waAvailable: 'Available',
    primary: 'Main account',
    secondary: 'Currency account',
    waSavings: 'Savings',
    waWeeklySpending: 'Weekly spending',
    waPeak: 'Peak',
    waSavingsRate: 'Savings rate',
    waTopCategory: 'Top category',
    waNoIncomeHint: 'no new income this week',
    waNoActivityLine: 'No settled spending or inflows recorded this week.',
  },
  es: {
    titleOverview: 'Gastos y Ahorro',
    titleSpending: 'Gasto Semanal',
    titleSavings: 'Tasa de Ahorro',
    unlinkedSubtitle: 'Vincula tu cuenta para seguir tus gastos semanales y tu ahorro',
    linkedSubtitle: (netWorth, savingsRate) =>
      `Saldo total ${netWorth} · Tasa de ahorro ${savingsRate}`,
    apySuffix: 'anual',
    vsLastWeek: 'vs semana anterior',
    firstActiveWeek: 'Primera semana activa',
    noPriorBaseline: 'Sin base anterior',
    noActivityYet: 'Sin movimientos aún',
    refundedSuffix: (amount) => `${amount} reembolsado`,
    dailyAvgSuffix: (amount) => `${amount} / día`,
    ptsLabel: 'pts',
    thisWeekShort: 'Esta sem',
    weekShortPrefix: 'S',
    weekdays: ['Dom', 'Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb'],
    months: ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'],
    categories: {
      remittance: 'Envíos familiares',
      merchant_pos: 'Comercios',
      peer_transfer: 'Transferencias',
      cash_out: 'Retiro en efectivo',
      cash_in: 'Depósitos en efectivo',
      savings: 'Ahorro',
      fx_swap: 'Cambio de divisa',
      other: 'Otros',
    },
    savingsSummaryPositiveCashflow: (saved, income) => `Ahorraste ${saved} de ${income} recibidos`,
    savingsSummaryPositiveVault: (saved, income) =>
      `Guardaste ${saved} en ahorro de ${income} recibidos`,
    savingsSummaryNegativeCashflow: (overspent, income) =>
      `Gastaste ${overspent} más que los ${income} recibidos`,
    savingsSummaryNegativeVault: (withdrawn) => `Retiraste ${withdrawn} netos de tu ahorro`,
    savingsSummaryNoIncomeVaultDeposited: (amount) =>
      `Guardaste ${amount} en ahorro sin nuevos ingresos esta semana`,
    savingsSummaryNoIncomeVaultWithdrawn: (amount) =>
      `Retiraste ${amount} de tu ahorro sin nuevos ingresos esta semana`,
    savingsSummaryNoIncomeSpendingOnly: (spent) =>
      `Gastaste ${spent} sin nuevos ingresos esta semana`,
    savingsSummaryNoActivity: 'Sin ingresos ni gastos liquidados esta semana',
    unquotedNote: (currencies) =>
      `No hay cotización para ${currencies}. Los cálculos en dólares excluyen esas monedas.`,
    dashboard: {
      live: 'Saldo actual',
      unlinked: 'Cuenta sin vincular',
      breakdown: 'Gastos por categoría',
      trend: 'Tendencia semanal',
    },
    unavailable: 'No disponible',
    waTitle: 'Resumen semanal',
    waUnlinkedBody:
      'Tu cuenta aún no está vinculada. Vincula tu cuenta Pasillo para ver tus gastos semanales y tasa de ahorro.',
    waTotalBalance: 'Saldo total',
    waAvailable: 'Disponible',
    primary: 'Cuenta principal',
    secondary: 'Cuenta de cambio',
    waSavings: 'Ahorro',
    waWeeklySpending: 'Gasto semanal',
    waPeak: 'Pico',
    waSavingsRate: 'Tasa de ahorro',
    waTopCategory: 'Mayor categoría',
    waNoIncomeHint: 'sin nuevos ingresos esta semana',
    waNoActivityLine: 'No hay gastos ni ingresos liquidados esta semana.',
  },
  pt: {
    titleOverview: 'Gastos e Poupança',
    titleSpending: 'Gasto Semanal',
    titleSavings: 'Taxa de Poupança',
    unlinkedSubtitle: 'Vincule sua conta para acompanhar gastos semanais e poupança',
    linkedSubtitle: (netWorth, savingsRate) =>
      `Saldo total ${netWorth} · Taxa de poupança ${savingsRate}`,
    apySuffix: 'ao ano',
    vsLastWeek: 'vs semana anterior',
    firstActiveWeek: 'Primeira semana ativa',
    noPriorBaseline: 'Sem base anterior',
    noActivityYet: 'Sem movimentação ainda',
    refundedSuffix: (amount) => `${amount} reembolsado`,
    dailyAvgSuffix: (amount) => `${amount} / dia`,
    ptsLabel: 'pts',
    thisWeekShort: 'Esta sem',
    weekShortPrefix: 'S',
    weekdays: ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'],
    months: ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'],
    categories: {
      remittance: 'Remessas familiares',
      merchant_pos: 'Comércios',
      peer_transfer: 'Transferências',
      cash_out: 'Saque em dinheiro',
      cash_in: 'Depósitos em dinheiro',
      savings: 'Poupança',
      fx_swap: 'Câmbio',
      other: 'Outros',
    },
    savingsSummaryPositiveCashflow: (saved, income) => `Poupou ${saved} de ${income} recebidos`,
    savingsSummaryPositiveVault: (saved, income) =>
      `Guardou ${saved} na poupança de ${income} recebidos`,
    savingsSummaryNegativeCashflow: (overspent, income) =>
      `Gastou ${overspent} a mais que ${income} recebidos`,
    savingsSummaryNegativeVault: (withdrawn) => `Sacou ${withdrawn} líquidos da poupança`,
    savingsSummaryNoIncomeVaultDeposited: (amount) =>
      `Guardou ${amount} na poupança sem novas entradas esta semana`,
    savingsSummaryNoIncomeVaultWithdrawn: (amount) =>
      `Sacou ${amount} da poupança sem novas entradas esta semana`,
    savingsSummaryNoIncomeSpendingOnly: (spent) => `Gastou ${spent} sem novas entradas esta semana`,
    savingsSummaryNoActivity: 'Sem entradas ou gastos liquidados esta semana',
    unquotedNote: (currencies) =>
      `Sem cotação para ${currencies}. As estimativas em dólares excluem essas moedas.`,
    dashboard: {
      live: 'Saldo atual',
      unlinked: 'Conta não vinculada',
      breakdown: 'Gastos por categoria',
      trend: 'Tendência semanal',
    },
    unavailable: 'Indisponível',
    waTitle: 'Resumo semanal',
    waUnlinkedBody:
      'Sua conta ainda não está vinculada. Vincule sua conta Pasillo para acompanhar seus gastos semanais e taxa de poupança.',
    waTotalBalance: 'Saldo total',
    waAvailable: 'Disponível',
    primary: 'Conta principal',
    secondary: 'Conta de câmbio',
    waSavings: 'Poupança',
    waWeeklySpending: 'Gasto semanal',
    waPeak: 'Pico',
    waSavingsRate: 'Taxa de poupança',
    waTopCategory: 'Principal categoria',
    waNoIncomeHint: 'sem novas entradas esta semana',
    waNoActivityLine: 'Nenhum gasto ou entrada liquidado nesta semana.',
  },
  ar: {
    titleOverview: 'الإنفاق والادخار',
    titleSpending: 'الإنفاق الأسبوعي',
    titleSavings: 'معدل الادخار',
    unlinkedSubtitle: 'اربط حسابك لمتابعة الإنفاق الأسبوعي ومعدل الادخار',
    linkedSubtitle: (netWorth, savingsRate) =>
      `الرصيد الإجمالي ${netWorth} · معدل الادخار ${savingsRate}`,
    apySuffix: 'سنوياً',
    vsLastWeek: 'مقارنة بالأسبوع الماضي',
    firstActiveWeek: 'أول أسبوع نشط',
    noPriorBaseline: 'لا توجد مقارنة سابقة',
    noActivityYet: 'لا يوجد نشاط بعد',
    refundedSuffix: (amount) => `مسترد ${amount}`,
    dailyAvgSuffix: (amount) => `${amount} / يوم`,
    ptsLabel: 'نقطة',
    thisWeekShort: 'هذا الأسبوع',
    weekShortPrefix: 'أ',
    weekdays: ['أحد', 'إثنين', 'ثلاثاء', 'أربعاء', 'خميس', 'جمعة', 'سبت'],
    months: [
      'يناير',
      'فبراير',
      'مارس',
      'أبريل',
      'مايو',
      'يونيو',
      'يوليو',
      'أغسطس',
      'سبتمبر',
      'أكتوبر',
      'نوفمبر',
      'ديسمبر',
    ],
    categories: {
      remittance: 'تحويلات عائلية',
      merchant_pos: 'متاجر يومية',
      peer_transfer: 'تحويلات شخصية',
      cash_out: 'سحب نقدي',
      cash_in: 'إيداع نقدي',
      savings: 'ادخار',
      fx_swap: 'صرف عملات',
      other: 'أخرى',
    },
    savingsSummaryPositiveCashflow: (saved, income) => `ادخرت ${saved} من أصل ${income} واردة`,
    savingsSummaryPositiveVault: (saved, income) =>
      `حفظت ${saved} في الادخار من أصل ${income} واردة`,
    savingsSummaryNegativeCashflow: (overspent, income) =>
      `أنفقت ${overspent} أكثر من ${income} الواردة`,
    savingsSummaryNegativeVault: (withdrawn) => `سحبت ${withdrawn} صافي من الادخار`,
    savingsSummaryNoIncomeVaultDeposited: (amount) =>
      `أضفت ${amount} إلى الادخار دون دخل جديد هذا الأسبوع`,
    savingsSummaryNoIncomeVaultWithdrawn: (amount) =>
      `سحبت ${amount} من الادخار دون دخل جديد هذا الأسبوع`,
    savingsSummaryNoIncomeSpendingOnly: (spent) => `أنفقت ${spent} دون دخل جديد هذا الأسبوع`,
    savingsSummaryNoActivity: 'لا توجد تدفقات واردة أو مصروفات مسوّاة هذا الأسبوع',
    unquotedNote: (currencies) =>
      `لا يوجد سعر صرف حالي لعملات ${currencies}. لا تشملها التقديرات بالدولار.`,
    dashboard: {
      live: 'الرصيد الحالي',
      unlinked: 'المحفظة غير مرتبطة',
      breakdown: 'توزيع الإنفاق',
      trend: 'الاتجاه الأسبوعي',
    },
    unavailable: 'غير متاح',
    waTitle: 'الملخص الأسبوعي',
    waUnlinkedBody: 'حسابك غير مرتبط بعد. اربط حساب باسيو لمتابعة الإنفاق الأسبوعي ومعدل الادخار.',
    waTotalBalance: 'الرصيد الإجمالي',
    waAvailable: 'المتاح',
    primary: 'الحساب الرئيسي',
    secondary: 'حساب العملات',
    waSavings: 'الادخار',
    waWeeklySpending: 'الإنفاق الأسبوعي',
    waPeak: 'الأعلى',
    waSavingsRate: 'معدل الادخار',
    waTopCategory: 'أعلى فئة',
    waNoIncomeHint: 'لا يوجد دخل جديد هذا الأسبوع',
    waNoActivityLine: 'لا توجد مصروفات أو مبالغ واردة مسجلة هذا الأسبوع.',
  },
};

function formatUsdDisplay(
  amountCents: number | null,
  lang: SupportedLanguageCode,
  locale?: string
): string {
  if (amountCents === null) return INSIGHTS_COPY[lang].unavailable;
  const effectiveLocale =
    normalizeSupportedLocale(locale, lang) ?? LOCALE_CATALOG[lang].defaultLocale;
  const formatted = formatLocaleMoney(Math.abs(amountCents), 'USD', effectiveLocale);
  const signed = amountCents < 0 ? `-${formatted}` : formatted;
  return isolateLtr(signed, lang);
}

function balanceDisplays(
  balance: WalletInsightsBalanceContext,
  lang: SupportedLanguageCode,
  locale?: string
) {
  const effectiveLocale =
    normalizeSupportedLocale(locale, lang) ?? LOCALE_CATALOG[lang].defaultLocale;
  const native = (cents: number, currency: string) => {
    const amount = formatLocaleMoney(cents, currency, effectiveLocale);
    return isolateLtr(
      currency === 'USD' || currency === 'EUR' || amount.includes(currency)
        ? amount
        : `${amount} ${currency}`,
      lang
    );
  };
  const liquid = balance.currencies.filter((row) => row.availableCents > 0);
  const estimate =
    balance.totalNetWorthUsdCents !== null && liquid.some((row) => row.currency !== 'USD');
  const netWorthDisplay =
    balance.status === 'live' &&
    balance.unquotedCurrencies.length &&
    balance.totalsByCurrency.length
      ? balance.totalsByCurrency.map((row) => native(row.totalCents, row.currency)).join(' · ')
      : (estimate ? '≈ ' : '') + formatUsdDisplay(balance.totalNetWorthUsdCents, lang, locale);
  const amounts = (rows: readonly WalletInsightsCurrencyBalance[]) =>
    rows.map((row) => native(row.availableCents, row.currency)).join(' · ');
  const byAccount =
    balance.unavailableAccounts.length > 0 ||
    balance.accounts.some((row) => row.account === 'secondary');
  const liquidBalanceDisplay = byAccount
    ? (['primary', 'secondary'] as const)
        .flatMap((account) => {
          const copy = INSIGHTS_COPY[lang];
          if (balance.unavailableAccounts.includes(account))
            return [copy[account] + ' ' + copy.unavailable];
          const rows = balance.accounts.filter((row) => row.account === account);
          return rows.length ? [copy[account] + ' ' + amounts(rows)] : [];
        })
        .join(' · ')
    : liquid.length
      ? amounts(liquid)
      : formatUsdDisplay(balance.liquidUsdCents, lang, locale);
  return { netWorthDisplay, liquidBalanceDisplay };
}

function formatIsoShortDate(
  isoDate: string,
  copy: InsightsCopy,
  lang: SupportedLanguageCode
): string {
  const parts = isoDate.split('-');
  const monthIdx = Number.parseInt(parts[1] ?? '1', 10) - 1;
  const dayNum = Number.parseInt(parts[2] ?? '1', 10);
  const monthLabel = copy.months[monthIdx] ?? copy.months[0];
  if (lang === 'en') {
    return `${monthLabel} ${dayNum}`;
  }
  return `${dayNum} ${monthLabel}`;
}

function formatPeriodLabel(
  startDayIso: string,
  endDayIso: string,
  copy: InsightsCopy,
  lang: SupportedLanguageCode
): string {
  return `${formatIsoShortDate(startDayIso, copy, lang)} - ${formatIsoShortDate(endDayIso, copy, lang)}`;
}

function formatPercentFromBps(bps: number, lang: SupportedLanguageCode, withSign = false): string {
  const rounded = Math.round(bps / 100);
  const sign = withSign && rounded > 0 ? '+' : '';
  return isolateLtr(`${sign}${rounded}%`, lang);
}

function formatApyFromBps(apyBps: number, copy: InsightsCopy, lang: SupportedLanguageCode): string {
  const pct = (apyBps / 100).toFixed(1).replace(/\.0$/, '');
  return `${isolateLtr(`${pct}%`, lang)} ${copy.apySuffix}`;
}

function formatSavingsSummary(
  week: WalletInsightsWeekSummary,
  copy: InsightsCopy,
  lang: SupportedLanguageCode,
  locale?: string
): string {
  const fmt = (cents: number) => formatUsdDisplay(cents, lang, locale);
  switch (week.savingsStatus) {
    case 'positive_savings':
      return week.savingsBasis === 'vault_net'
        ? copy.savingsSummaryPositiveVault(fmt(week.netSavedUsdCents), fmt(week.incomeUsdCents))
        : copy.savingsSummaryPositiveCashflow(fmt(week.netSavedUsdCents), fmt(week.incomeUsdCents));
    case 'negative_cashflow':
      return week.savingsBasis === 'vault_net'
        ? copy.savingsSummaryNegativeVault(fmt(Math.abs(week.netSavedUsdCents)))
        : copy.savingsSummaryNegativeCashflow(
            fmt(Math.abs(week.netSavedUsdCents)),
            fmt(week.incomeUsdCents)
          );
    case 'no_income_vault_active':
      return week.netSavedUsdCents >= 0
        ? copy.savingsSummaryNoIncomeVaultDeposited(fmt(week.netSavedUsdCents))
        : copy.savingsSummaryNoIncomeVaultWithdrawn(fmt(Math.abs(week.netSavedUsdCents)));
    case 'no_income_spending_only':
      return copy.savingsSummaryNoIncomeSpendingOnly(fmt(week.netSpendingUsdCents));
    case 'no_activity':
      return copy.savingsSummaryNoActivity;
  }
}

function resolveSpendingDeltaTone(changeBps: number | null): WalletInsightsUiTone {
  if (changeBps === null || changeBps === 0) return 'neutral';
  if (changeBps < 0) return 'positive';
  if (changeBps <= 1_500) return 'warning';
  return 'danger';
}

function resolveSavingsDeltaTone(
  savingsRateBps: number | null,
  deltaBps: number | null
): WalletInsightsUiTone {
  if (savingsRateBps !== null && savingsRateBps < 0) return 'danger';
  if (deltaBps !== null) {
    if (deltaBps > 0) return 'positive';
    if (deltaBps < -500) return 'warning';
  }
  if (savingsRateBps !== null && savingsRateBps >= 2_000) return 'positive';
  return 'neutral';
}

function formatUnquotedCurrenciesList(currencies: readonly string[]): string {
  const sanitized = new Set<string>();
  for (const cur of currencies) {
    sanitized.add(sanitizeFiatCurrencyLabel(cur));
  }
  return [...sanitized].sort().join(', ');
}

function stripOuterAsterisks(value: string): string {
  return value.trim().replace(/^\*+/, '').replace(/\*+$/, '').trim();
}

function waBoldLocal(value: string): string {
  const cleaned = stripOuterAsterisks(value).replace(/\*{2,}/g, '*');
  const bounded = stripOuterAsterisks(cleaned);
  return bounded ? `*${bounded}*` : '';
}

function normalizeWhatsAppText(input: string): string {
  return input
    .replace(/\*\*\*([^*\n]+?)\*\*\*/g, '*$1*')
    .replace(/\*\*([^*\n]+?)\*\*/g, '*$1*')
    .replace(/\|/g, '·')
    .trim();
}

export function sanitizeCounterpartyForCustomer(
  summary: Pick<WalletInsightsCounterpartySummary, 'counterpartyLabel' | 'counterpartyAddress'>,
  fallback = 'External recipient'
): string {
  const label = summary.counterpartyLabel?.trim();
  if (label && !STELLAR_ADDRESS_RE.test(label) && !EVM_ADDRESS_RE.test(label)) {
    return label
      .replace(/\bUSDC\b/gi, 'USD')
      .replace(/\bEURC\b/gi, 'EUR')
      .replace(/\bXLM\b/gi, 'funds');
  }
  return fallback;
}

export function buildWalletInsightsSpecFromSnapshot(
  snapshot: WalletInsightsSnapshot,
  options?: BuildWalletInsightsSpecOptions
): WalletInsightsUiSpec {
  const lang = resolveLanguageCode(options?.locale, 'en');
  const copy = INSIGHTS_COPY[lang];
  const focus: WalletInsightsFocus = options?.focus ?? 'overview';
  const locale = options?.locale;

  const periodLabel = formatPeriodLabel(
    snapshot.current7d.startDayIso,
    snapshot.current7d.endDayIso,
    copy,
    lang
  );
  const { netWorthDisplay, liquidBalanceDisplay } = balanceDisplays(
    snapshot.balanceContext,
    lang,
    locale
  );
  const savingsBalanceDisplay = formatUsdDisplay(
    snapshot.balanceContext.savingsVaultsUsdCents,
    lang,
    locale
  );
  const yieldApyDisplay =
    snapshot.balanceContext.weightedSavingsApyBps !== null &&
    snapshot.balanceContext.weightedSavingsApyBps > 0
      ? formatApyFromBps(snapshot.balanceContext.weightedSavingsApyBps, copy, lang)
      : undefined;

  const weeklySpendingDisplay = formatUsdDisplay(
    snapshot.current7d.netSpendingUsdCents,
    lang,
    locale
  );

  const spendingDeltaDisplay =
    snapshot.current7d.spendingChangeBps !== null
      ? `${formatPercentFromBps(snapshot.current7d.spendingChangeBps, lang, true)} ${copy.vsLastWeek}`
      : snapshot.current7d.netSpendingUsdCents > 0
        ? copy.firstActiveWeek
        : copy.noActivityYet;

  const spendingDeltaTone = resolveSpendingDeltaTone(snapshot.current7d.spendingChangeBps);

  const refundsDisplay =
    snapshot.current7d.refundInflowUsdCents > 0
      ? copy.refundedSuffix(formatUsdDisplay(snapshot.current7d.refundInflowUsdCents, lang, locale))
      : undefined;

  const dailyAverageDisplay =
    snapshot.walletLinked && snapshot.current7d.netSpendingUsdCents > 0
      ? copy.dailyAvgSuffix(
          formatUsdDisplay(snapshot.current7d.dailyAverageSpendingUsdCents, lang, locale)
        )
      : undefined;

  const dailyBars: readonly WalletInsightsDailyBarSpec[] = snapshot.walletLinked
    ? snapshot.current7d.days.map((day) => ({
        label: copy.weekdays[day.dayOfWeek] ?? copy.weekdays[0],
        amountDisplay: formatUsdDisplay(day.netSpendingUsdCents, lang, locale),
        heightPct: day.heightPct,
        dotHeight: day.dotHeight,
        ...(day.isPeak ? { isPeak: true } : {}),
      }))
    : [];

  const savingsRateDisplay =
    snapshot.current7d.savingsRateBps === null
      ? '—'
      : formatPercentFromBps(snapshot.current7d.savingsRateBps, lang, false);

  const savingsDeltaDisplay =
    snapshot.current7d.savingsRateDeltaBps !== null
      ? `${isolateLtr(
          `${snapshot.current7d.savingsRateDeltaBps >= 0 ? '+' : ''}${Math.round(snapshot.current7d.savingsRateDeltaBps / 100)}`,
          lang
        )} ${copy.ptsLabel} ${copy.vsLastWeek}`
      : snapshot.current7d.savingsStatus === 'no_activity'
        ? copy.noActivityYet
        : copy.noPriorBaseline;

  const savingsDeltaTone = resolveSavingsDeltaTone(
    snapshot.current7d.savingsRateBps,
    snapshot.current7d.savingsRateDeltaBps
  );

  const savingsSummaryDisplay = formatSavingsSummary(snapshot.current7d, copy, lang, locale);

  const categories: readonly WalletInsightsCategorySpec[] = snapshot.walletLinked
    ? snapshot.topCategories7d.map((item) => ({
        label: copy.categories[item.category],
        amountDisplay: formatUsdDisplay(item.netSpendingUsdCents, lang, locale),
        shareDisplay: formatPercentFromBps(item.shareBps, lang, false),
        sharePct: clampInt(Math.round(item.shareBps / 100), 0, 100),
      }))
    : [];

  const weeklyTrend: readonly WalletInsightsWeekPointSpec[] = snapshot.walletLinked
    ? snapshot.weeks28d.map((week, idx) => ({
        label: idx === 3 ? copy.thisWeekShort : `${copy.weekShortPrefix}${idx + 1}`,
        spendingDisplay: formatUsdDisplay(week.netSpendingUsdCents, lang, locale),
        savingsRateDisplay:
          week.savingsRateBps === null
            ? '—'
            : formatPercentFromBps(week.savingsRateBps, lang, false),
      }))
    : [];

  const unquotedNote =
    snapshot.fxNormalization.status === 'partial_unquoted'
      ? copy.unquotedNote(formatUnquotedCurrenciesList(snapshot.fxNormalization.unquotedCurrencies))
      : undefined;

  const block: WalletInsightsCardSpecBlock = {
    type: 'WalletInsightsCard',
    periodLabel,
    walletLinked: snapshot.walletLinked,
    balanceStatus: snapshot.balanceContext.status,
    labels: {
      status:
        snapshot.balanceContext.status === 'unavailable'
          ? copy.unavailable
          : copy.dashboard[snapshot.balanceContext.status],
      total: copy.waTotalBalance,
      available: copy.waAvailable,
      savings: copy.waSavings,
      spending: copy.waWeeklySpending,
      rate: copy.waSavingsRate,
      breakdown: copy.dashboard.breakdown,
      trend: copy.dashboard.trend,
      unlinked: copy.waUnlinkedBody,
    },
    netWorthDisplay,
    liquidBalanceDisplay,
    savingsBalanceDisplay,
    weeklySpendingDisplay,
    spendingDeltaDisplay,
    spendingDeltaTone,
    dailyBars,
    savingsRateDisplay,
    savingsDeltaDisplay,
    savingsDeltaTone,
    savingsSummaryDisplay,
    savingsLitDots: snapshot.current7d.savingsLitDots,
    categories,
    weeklyTrend,
    ...(yieldApyDisplay !== undefined ? { yieldApyDisplay } : {}),
    ...(refundsDisplay !== undefined ? { refundsDisplay } : {}),
    ...(dailyAverageDisplay !== undefined ? { dailyAverageDisplay } : {}),
    ...(unquotedNote !== undefined ? { unquotedNote } : {}),
  };

  const titlePrefix =
    focus === 'spending'
      ? copy.titleSpending
      : focus === 'savings'
        ? copy.titleSavings
        : copy.titleOverview;

  return {
    version: '1.0',
    title: `${titlePrefix} · ${periodLabel}`,
    subtitle: snapshot.walletLinked
      ? copy.linkedSubtitle(netWorthDisplay, savingsRateDisplay)
      : copy.unlinkedSubtitle,
    blocks: [block],
  };
}

export function formatWalletInsightsWhatsAppCard(
  snapshot: WalletInsightsSnapshot,
  locale?: string
): string {
  const lang = resolveLanguageCode(locale, 'en');
  const copy = INSIGHTS_COPY[lang];
  const periodLabel = formatPeriodLabel(
    snapshot.current7d.startDayIso,
    snapshot.current7d.endDayIso,
    copy,
    lang
  );

  if (!snapshot.walletLinked) {
    const zeroDisplay = formatUsdDisplay(0, lang, locale);
    return normalizeWhatsAppText(
      [
        `${waBoldLocal(copy.waTitle)} (${periodLabel})`,
        `- ${copy.waTotalBalance}: ${waBoldLocal(zeroDisplay)}`,
        `- ${copy.waUnlinkedBody}`,
      ].join('\n')
    );
  }

  const { netWorthDisplay: netWorth, liquidBalanceDisplay: available } = balanceDisplays(
    snapshot.balanceContext,
    lang,
    locale
  );
  const savings = formatUsdDisplay(snapshot.balanceContext.savingsVaultsUsdCents, lang, locale);
  const apySegment =
    snapshot.balanceContext.weightedSavingsApyBps !== null &&
    snapshot.balanceContext.weightedSavingsApyBps > 0
      ? ` · ${waBoldLocal(formatApyFromBps(snapshot.balanceContext.weightedSavingsApyBps, copy, lang))}`
      : '';

  const lines: string[] = [
    `${waBoldLocal(copy.waTitle)} (${periodLabel})`,
    `- ${copy.waTotalBalance}: ${waBoldLocal(netWorth)} (${copy.waAvailable}: ${waBoldLocal(available)} · ${copy.waSavings}: ${waBoldLocal(savings)}${apySegment})`,
  ];

  const hasAnyActivity =
    snapshot.current7d.netSpendingUsdCents > 0 ||
    snapshot.current7d.incomeUsdCents > 0 ||
    snapshot.current7d.savingsDepositedUsdCents > 0 ||
    snapshot.current7d.savingsWithdrawnUsdCents > 0;

  if (!hasAnyActivity) {
    lines.push(`- ${copy.waNoActivityLine}`);
  } else {
    const spent = formatUsdDisplay(snapshot.current7d.netSpendingUsdCents, lang, locale);
    const spendDeltaPart =
      snapshot.current7d.spendingChangeBps !== null
        ? ` (${waBoldLocal(formatPercentFromBps(snapshot.current7d.spendingChangeBps, lang, true))} ${copy.vsLastWeek})`
        : '';

    const peakDay = snapshot.current7d.days.find((day) => day.isPeak);
    const peakPart =
      peakDay && peakDay.netSpendingUsdCents > 0
        ? ` · ${copy.waPeak}: ${waBoldLocal(copy.weekdays[peakDay.dayOfWeek] ?? copy.weekdays[0])} (${waBoldLocal(formatUsdDisplay(peakDay.netSpendingUsdCents, lang, locale))})`
        : '';

    lines.push(`- ${copy.waWeeklySpending}: ${waBoldLocal(spent)}${spendDeltaPart}${peakPart}`);

    if (snapshot.current7d.savingsRateBps !== null) {
      const rateText = formatPercentFromBps(snapshot.current7d.savingsRateBps, lang, false);
      const rateDeltaPart =
        snapshot.current7d.savingsRateDeltaBps !== null
          ? ` (${waBoldLocal(`${isolateLtr(`${snapshot.current7d.savingsRateDeltaBps >= 0 ? '+' : ''}${Math.round(snapshot.current7d.savingsRateDeltaBps / 100)}`, lang)} ${copy.ptsLabel}`)} ${copy.vsLastWeek})`
          : '';
      const summary = formatSavingsSummary(snapshot.current7d, copy, lang, locale);
      lines.push(`- ${copy.waSavingsRate}: ${waBoldLocal(rateText)}${rateDeltaPart} · ${summary}`);
    } else {
      const summary = formatSavingsSummary(snapshot.current7d, copy, lang, locale);
      lines.push(`- ${copy.waSavingsRate}: ${waBoldLocal(copy.waNoIncomeHint)} · ${summary}`);
    }

    const topCategory = snapshot.topCategories7d[0];
    if (topCategory) {
      const catLabel = copy.categories[topCategory.category];
      const catAmount = formatUsdDisplay(topCategory.netSpendingUsdCents, lang, locale);
      const catShare = formatPercentFromBps(topCategory.shareBps, lang, false);
      lines.push(
        `- ${copy.waTopCategory}: ${waBoldLocal(catLabel)} (${waBoldLocal(catAmount)} · ${waBoldLocal(catShare)})`
      );
    }
  }

  if (snapshot.fxNormalization.status === 'partial_unquoted') {
    lines.push(
      `- ${copy.unquotedNote(formatUnquotedCurrenciesList(snapshot.fxNormalization.unquotedCurrencies))}`
    );
  }

  return normalizeWhatsAppText(lines.join('\n'));
}
interface WalletInsightsRead {
  readonly store: HarnessStore;
  readonly workspaceId: string;
  readonly liveBalances: LiveCustomerWalletBalances;
  readonly now?: () => Date;
  readonly locale?: string;
  readonly focus?: WalletInsightsFocus;
  readonly tzOffsetMinutes?: number;
  readonly strictUsd?: boolean;
  readonly fetchLiveFxRate?: LiveFxRateLookup;
}

async function readConfirmedActivity(
  store: HarnessStore,
  query: { workspaceId: string; customerId: string; fromMs: number; toMs: number }
) {
  const events: WalletCashflowAtom[] = [];
  let after: { occurredAtMs: number; id: string } | undefined;
  const limit = 1000;
  for (;;) {
    const page = await store.listWalletCashflowEvents({ ...query, after, limit });
    events.push(...page);
    if (page.length < limit) return events;
    const { occurredAtMs, id } = page[page.length - 1]!;
    after = { occurredAtMs, id };
  }
}

function balanceInput(liveBalances: LiveCustomerWalletBalances, linked: boolean): BalanceInput {
  const savings = linked ? liveBalances.savings : undefined;
  const unavailableSavings = [...(savings?.unavailableSavings ?? [])];
  const yieldPositions: WalletInsightsYieldPosition[] = [];
  for (const vault of savings?.vaults ?? []) {
    const descriptor = getStellarYieldVault(liveBalances.stellarNetwork, vault.id);
    if (!descriptor) {
      unavailableSavings.push(vault.name);
      continue;
    }
    yieldPositions.push({
      id: vault.id,
      displayName: vault.name,
      protocol: descriptor.protocol,
      vaultAddress: descriptor.contractId,
      assetCode: descriptor.asset,
      usdEquivalentCents: vault.balanceCents,
      apyBps: null,
    });
  }
  return {
    unavailableSavings,
    walletLinked: linked,
    unavailableAccounts: linked ? unavailableAccounts(liveBalances) : [],
    accounts: linked ? accountBalances(liveBalances) : [],
    liquidUsdCents: linked ? liveBalances.totalUsdCents : 0,
    liquidEurCents: linked ? liveBalances.totalEurCents : 0,
    currencies: linked ? liveBalances.currencies : [],
    yieldPositions,
  };
}

/** The accounts that could not be read. Their money is missing from every amount in `live`. */
export function unavailableAccounts(live: LiveCustomerWalletBalances): WalletAccountName[] {
  const failed = live.walletLinked ? (live.rpcErrors ?? []) : [];
  const { wallet } = live;
  return (['primary', 'secondary'] as const).filter(
    (account) =>
      (account === 'primary' || (wallet && deployedArcAddress(wallet))) &&
      failed.some(
        ({ network }) =>
          network === 'wallet' || (network === live.stellarNetwork) === (account === 'primary')
      )
  );
}

function accountBalances(live: LiveCustomerWalletBalances) {
  const accounts = new Map<string, AccountBalance>();
  for (const row of live.balances) {
    const account = row.network === live.stellarNetwork ? 'primary' : 'secondary';
    const key = account + ':' + row.currency;
    const availableCents = (accounts.get(key)?.availableCents ?? 0) + row.availableCents;
    accounts.set(key, { account, currency: row.currency, availableCents });
  }
  return [...accounts.values()];
}

async function requestLiveRates(
  currencies: readonly string[],
  live: LiveCustomerWalletBalances,
  events: readonly WalletCashflowAtom[],
  fetchRate: LiveFxRateLookup
) {
  const rates = new Map<string, number>();
  const wallet = live.wallet;
  const arc = live.stellarNetwork === 'stellar-mainnet' ? 'arc-mainnet' : 'arc-testnet';
  const fromAddress =
    live.walletLinked && wallet?.arcDeployed && wallet.arcNetwork === arc
      ? wallet.arcAddress
      : undefined;
  await Promise.all(
    currencies.map(async (fromCurrency) => {
      const held = live.currencies.find((row) => row.currency === fromCurrency)?.availableCents;
      const cents =
        held ||
        events.reduce(
          (sum, event) =>
            event.currency === fromCurrency &&
            event.amountUsdCents === null &&
            !event.reorgedAt &&
            event.kind !== 'swap_neutral'
              ? sum + event.amountDisplayCents
              : sum,
          0
        );
      if (!Number.isSafeInteger(cents) || cents <= 0) return;
      const holdings = new Map<string | undefined, number>();
      if (held) {
        for (const row of live.balances) {
          if (row.currency !== fromCurrency || !row.availableCents) continue;
          holdings.set(row.assetCode, (holdings.get(row.assetCode) ?? 0) + row.availableCents);
        }
      }
      if (!holdings.size) holdings.set(undefined, cents);
      if ([...holdings.values()].reduce((a, b) => a + b, 0) !== cents) return;
      const values = await Promise.all(
        [...holdings].map(async ([fromAsset, amount]) => {
          if (!Number.isSafeInteger(amount) || amount <= 0) return;
          const units = String(amount).padStart(3, '0');
          const rate = await fetchRate({
            fromCurrency,
            fromAddress,
            ...(fromAsset ? { fromAsset } : {}),
            toCurrency: 'USD',
            amountMajor: units.slice(0, -2) + '.' + units.slice(-2),
          }).catch(() => undefined);
          if (!rate) return;
          const micros = Math.round(rate * FX_MICROS_SCALE);
          if (Number.isSafeInteger(micros) && micros > 0) return BigInt(amount) * BigInt(micros);
        })
      );
      let weighted = 0n;
      for (const value of values) {
        if (value === undefined) return;
        weighted += value;
      }
      const total = BigInt(cents);
      rates.set(fromCurrency, Number((weighted + total / 2n) / total));
    })
  );
  return rates;
}

export async function readWalletBalanceContext(
  live: LiveCustomerWalletBalances,
  fetchLiveFxRate?: WalletInsightsRead['fetchLiveFxRate']
) {
  const input = balanceInput(live, live.walletLinked);
  const native = computeBalanceContext(input, new Map());
  if (!fetchLiveFxRate || !native.unquotedCurrencies.length) return native;
  const rates = await requestLiveRates(native.unquotedCurrencies, live, [], fetchLiveFxRate);
  return computeBalanceContext(input, rates);
}

export async function readWalletInsights(input: WalletInsightsRead) {
  const { store, workspaceId, liveBalances, fetchLiveFxRate } = input;
  const wallet =
    liveBalances.walletLinked && liveBalances.wallet?.workspaceId === workspaceId
      ? liveBalances.wallet
      : null;
  const focus = input.focus ?? 'overview';
  const locale = input.locale ?? wallet?.locale ?? 'en';
  const anchorAtMs = (input.now?.() ?? new Date()).getTime();
  const tzOffsetMinutes = clampTzOffsetMinutes(input.tzOffsetMinutes);
  const firstLocalDay = toLocalDayIndex(anchorAtMs, tzOffsetMinutes) - ROLLING_WINDOW_DAYS + 1;
  const fromMs = firstLocalDay * MS_PER_DAY - tzOffsetMinutes * MS_PER_MINUTE;
  const events = wallet
    ? await readConfirmedActivity(store, {
        workspaceId,
        customerId: wallet.customerId,
        fromMs,
        toMs: anchorAtMs,
      })
    : [];
  const base = {
    ...balanceInput(liveBalances, wallet !== null),
    events,
    anchorAtMs,
    tzOffsetMinutes,
  };
  let insights = reduceWalletInsights(base);
  if (fetchLiveFxRate && insights.fxNormalization.status === 'partial_unquoted') {
    const rates = await requestLiveRates(
      insights.fxNormalization.unquotedCurrencies,
      liveBalances,
      events,
      fetchLiveFxRate
    );
    if (rates.size)
      insights = reduceWalletInsights({
        ...base,
        liveFxRatesMicrosByCurrency: Object.fromEntries(rates),
      });
  }
  if (input.strictUsd && insights.fxNormalization.status === 'partial_unquoted') {
    throw new ProviderNotConfiguredError(
      'FX_QUOTE_SERVICE',
      ['FX'],
      'Live FX rate service is required to normalize unquoted currencies (' +
        insights.fxNormalization.unquotedCurrencies.join(', ') +
        ') to USD.'
    );
  }
  return {
    walletLinked: insights.walletLinked,
    balanceStatus: insights.balanceContext.status,
    focus,
    locale,
    insights,
    uiSpec: buildWalletInsightsSpecFromSnapshot(insights, { locale, focus }),
    whatsappCard: formatWalletInsightsWhatsAppCard(insights, locale),
  };
}
