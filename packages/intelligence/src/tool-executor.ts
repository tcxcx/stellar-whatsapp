import { WALLET_SECTIONS } from '@stellar-whatsapp/harness';
import { scrubPii } from './telemetry/posthog';
import { walletActivity } from './activity';
import { paysInDollars } from './pays-in-dollars';
import {
  ownsAnchorSession,
  walletCashPage,
  cashSummary,
  cashTimeline,
  historyTable,
} from './wallet-history';
import type { ReceiptCardDetails, UiSpec } from '@stellar-whatsapp/ui/spec';
import {
  deliveryName,
  paymentLinkView,
  hasPickupReference,
  paymentTimeline,
  resolvePayment,
  currentSettlementStatus,
  settlementStatus,
  walletApprovalState,
  type PaymentStep,
} from './transfer-status';
import {
  type AlertPair,
  cancelFxAlert,
  fxAlertFields,
  fxAlertViews,
  supportsAlertPair,
} from './fx-alerts';
import {
  createPreparationLimit,
  revokePreparationLimit,
  scopeInput,
  draftLimitViews,
} from './permissions';
import {
  merchantChargePage,
  merchantHistoryQuery,
  merchantSummary,
  resolveEffectiveChargeState,
  reportDateBound,
} from './merchant-summary';
import { z } from 'zod';
import {
  type AnchorSessionRecord,
  type ApprovalStatus,
  type BeneficiaryDeliveryRail,
  type BeneficiaryRecord,
  deployedArcAddress,
  type CustomerWalletRecord,
  effectiveTreasuryDailySpentUsdCents,
  effectiveTreasuryWeeklySpentUsdCents,
  canManageTreasury,
  type HarnessStore,
  newMerchantChargeId,
  normalizeOperationCurrency,
  releaseMerchantRefund,
  stageMerchantRefund,
  merchantChargeSnapshot,
  type MerchantChargeMode,
  type MerchantChargeRecord,
  merchantReceiptDelivery,
  type MerchantReportCadence,
  type PendingApprovalRecord,
  type RemittanceSettlementRecord,
  type TreasuryBridgeRailDb,
  type TreasuryPolicyStoreRecord,
  type TreasuryTransferStatusDb,
  type TreasuryTransferStoreRecord,
  type WalletApprovalSessionKind,
} from '@stellar-whatsapp/db';
import {
  CANONICAL_TOOL_CATALOG,
  type HarnessScope,
  type KnownToolset,
  validateCanonicalToolCall,
} from '@stellar-whatsapp/harness';
import {
  formatLocaleMoney,
  formatTemplate,
  getLocaleBundle,
  getMessages,
  resolveLanguageCode,
  type SupportedLanguageCode,
} from '@stellar-whatsapp/i18n';
import { MAX_SEATS, type Bill, type Receipt } from '@stellar-whatsapp/nearby';
import {
  isPolicyLooseningChange,
  selectTreasuryBridgeRail,
  TREASURY_ASSET_SYMBOLS,
  TREASURY_BRIDGE_RAILS,
  TREASURY_CHAIN_IDS,
  TREASURY_TRANSFER_STATUSES,
  type TreasuryAssetSymbol,
  type TreasuryBridgeRail,
  type TreasuryChainId,
  type TreasuryPolicyConfig,
  type TreasuryPolicyDenialCode,
  type TreasuryTransferMode,
  type TreasuryTransferStatus,
} from '@stellar-whatsapp/wallet-core';
import {
  ALLOWED_SAC_ASSETS,
  buildSep7PayUri,
  discoverStellarAnchor,
  anchorDisplayName,
  isMoneyGramAnchorDomain,
  isSep24Recipient,
  isSep24Wallet,
  moneyGramAnchorDomains,
  getStellarNetworkContracts,
  isStellarHandle,
  listVerifiedStellarAnchors,
  normalizeSafeAnchorDomain,
  quoteNativeStellarPath,
  type StellarNetwork,
} from '@stellar-whatsapp/wallet-stellar';
import {
  type DeliveryRail,
  dollarStringToCents,
  isProviderNotConfiguredError,
  isRemittanceCountryCode,
  ProviderNotConfiguredError,
  type RemittanceCountryCode,
  validateEcuadorCedulaOrRuc,
  validateMexicanClabe,
} from './ramp-core';
import { partsOf, type PreparedSplit } from './split-bill';
import {
  createStellarRavenKnowledgeProvider,
  type StellarRavenKnowledgeProvider,
} from './stellar-raven';
import {
  normalizeStellarPathAsset,
  resolveScopedStellarEndpoints,
  resolveStellarNetworkArg,
  screenStellarCounterparty,
} from './stellar-tools';
import {
  buildTreasuryApprovalUiSpec,
  buildTreasuryQuoteUiSpec,
  buildTreasuryStatusUiSpec,
  buildTreasuryTrackUiSpec,
  formatTreasuryWhatsAppCard,
  TREASURY_PLAN_UI_RESOURCE_URI,
  type TreasuryPolicyChangeRow,
  type TreasuryRailReadinessView,
} from './treasury-ui';
import {
  readWalletBalanceContext,
  readWalletInsights,
  WALLET_INSIGHTS_UI_RESOURCE_URI,
  type WalletInsightsFocus,
} from './wallet-insights';
import {
  loadPersonalWalletProfile,
  nameFits,
  normalizeMatchToken,
  type PersonalWalletMemoryStore,
  type PersonalWalletProfile,
} from './wallet-profile';

export type ToolExecutionErrorStatus = 400 | 403 | 404 | 409 | 422 | 502 | 503;

export class ToolExecutionError extends Error {
  readonly status: ToolExecutionErrorStatus;
  readonly code: string;
  readonly details?: Record<string, unknown>;

  constructor(
    message: string,
    status: ToolExecutionErrorStatus,
    code: string,
    details?: Record<string, unknown>
  ) {
    super(message);
    this.name = 'ToolExecutionError';
    this.status = status;
    this.code = code;
    this.details = details;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export function isToolExecutionError(error: unknown): error is ToolExecutionError {
  return error instanceof ToolExecutionError;
}

export interface TurnMemoryEntry {
  readonly id: string;
  readonly scope: HarnessScope;
  readonly workspaceId: string;
  readonly actorId: string;
  readonly content: string;
  readonly category: string;
  readonly tags: readonly string[];
  readonly createdAt: string;
}

export interface TurnMemoryBackend {
  recall(input: { readonly query: string; readonly limit?: number }): Promise<TurnMemoryEntry[]>;
  remember(input: {
    readonly content: string;
    readonly category?: string;
  }): Promise<Pick<TurnMemoryEntry, 'id'>>;
}

export async function withMemoryBackend<T>(
  memory: TurnMemoryBackend | undefined,
  request: (backend: TurnMemoryBackend) => Promise<T>
): Promise<T> {
  if (!memory) {
    throw new ToolExecutionError('Memory is not configured.', 503, 'PROVIDER_NOT_CONFIGURED');
  }
  try {
    return await request(memory);
  } catch {
    throw new ToolExecutionError(
      'Memory could not confirm the request.',
      503,
      'MEMORY_UNAVAILABLE'
    );
  }
}

export type LiveFxRateLookup = (input: {
  readonly fromCurrency: string;
  readonly fromAsset?: string;
  readonly fromAddress?: string;
  readonly toCurrency: string;
  readonly amountMajor: string;
}) => Promise<number | undefined>;

export interface LiveCurrencyBalance {
  readonly currency: string;
  readonly availableCents: number;
  readonly assetCode: string;
  readonly network: string;
}

export interface WalletSavings {
  readonly vaults: { id: string; name: string; currency: 'USD'; balanceCents: number }[];
  readonly unavailableSavings: string[];
}

export interface LiveCustomerWalletBalances {
  readonly savings?: WalletSavings;
  readonly walletLinked: boolean;
  readonly wallet: CustomerWalletRecord | null;
  readonly stellarNetwork: StellarNetwork;
  readonly stellarExplorerUrl?: string;
  readonly arcExplorerUrl?: string;
  readonly usdcContractAddress?: string;
  readonly totalUsdCents: number;
  readonly totalEurCents: number;
  readonly supportedCurrencies?: readonly string[];
  readonly currencies: ReadonlyArray<{
    readonly currency: string;
    readonly availableCents: number;
  }>;
  readonly balances: readonly LiveCurrencyBalance[];
  readonly rpcErrors?: ReadonlyArray<{ readonly network: string; readonly reason: string }>;
  readonly updatedAt: string;
}

export interface ToolApprovalElicitationInput {
  readonly approval: PendingApprovalRecord;
  readonly sessionKind: WalletApprovalSessionKind;
  readonly recipientDisplayName?: string;
  readonly bankDisplayName?: string;
  readonly destinationCity?: string;
  readonly prepared?: Record<string, unknown>;
  readonly simulation?: Record<string, unknown>;
  readonly locale?: string;
}

export interface ToolApprovalElicitationResult {
  readonly mode: 'url';
  readonly url: string;
  readonly ceremony: 'webauthn_passkey';
  readonly expiresAt: string;
  readonly intentId: string;
}

export interface ToolStartKycInput {
  readonly customerId: string;
  readonly countryCode?: string;
  readonly locale?: string;
  readonly callbackUrl?: string;
}

export interface ToolStartKycResult {
  readonly sessionId: string;
  readonly verificationUrl: string;
  readonly status:
    | 'not_started'
    | 'in_progress'
    | 'in_review'
    | 'approved'
    | 'declined'
    | 'expired';
  readonly elicitation?: Record<string, unknown>;
}

export type ToolTransferReceiptStatus = ReturnType<typeof settlementStatus>;
export type ToolTransferTimelineStep = PaymentStep;

export type ToolUiSpecInput =
  | {
      readonly kind: 'quote_card';
      readonly quoteId: string;
      readonly corridor: string;
      readonly deliveryRail: DeliveryRail;
      readonly sendDisplay: string;
      readonly feeDisplay: string;
      readonly fxRateDisplay: string;
      readonly receiveDisplay: string;
      readonly expiresAt: string;
    }
  | {
      readonly kind: 'transfer_timeline';
      readonly transferId: string;
      readonly title: string;
      readonly steps: readonly ToolTransferTimelineStep[];
    }
  | ({ readonly kind: 'receipt_card' } & ReceiptCardDetails);

interface ToolStartRampInput {
  readonly customerId: string;
  readonly workspaceId: string;
  readonly kind: 'deposit' | 'withdraw';
  readonly amount: string;
  readonly network: StellarNetwork;
  readonly lang: string;
}

export interface ToolRemittanceInput {
  readonly sendAmountCents: number;
  readonly sendCurrency: 'USD' | 'EUR';
  readonly destinationCountry: RemittanceCountryCode;
  readonly deliveryRail: 'cash_pickup';
  readonly corridor?: string;
}

export interface ToolRemittanceEstimate extends ToolRemittanceInput {
  readonly mode: 'estimate';
  readonly executable: false;
  readonly provider: 'moneygram_ramps';
  readonly quoteId: string;
  readonly corridor: string;
  readonly countryName: string;
  readonly receiveCurrency: 'USD';
  readonly feeCurrency: 'USD';
  readonly feeCents: number;
  readonly receiveAmountCents: number;
  readonly fxRate: string;
  readonly expiresAt: string;
  readonly requiresStableFx: boolean;
}

export interface CashProvider {
  id: string;
  name: string;
  currency: 'USD' | 'EUR';
  modes: ('deposit' | 'withdraw')[];
  requiresPasskey?: boolean;
  countries?: { deposit: string[]; withdraw: string[] };
}

export interface CashAvailability extends CashProvider {
  terms: {
    deposit: { minimumCents: number | null; maximumCents: number | null } | null;
    withdraw: { minimumCents: number | null; maximumCents: number | null } | null;
    estimates: boolean;
  } | null;
}

export interface ToolExecutorCapabilities {
  readonly cashProviders?: (wallet: CustomerWalletRecord) => CashProvider[];
  readonly cashAvailability?: (wallet: CustomerWalletRecord) => Promise<CashAvailability[]>;
  readonly walletOrigin?: string;
  readonly cashPickupUrl?: string;
  readonly contractLoginUrl?: (
    wallet: CustomerWalletRecord,
    kind: 'deposit' | 'withdraw'
  ) => string | null;
  readonly notifyMerchantChange?: (
    charge: MerchantChargeRecord,
    event: 'charge.cancelled' | 'charge.refund_pending'
  ) => Promise<void>;
  readonly merchantSettings?: (
    wallet: CustomerWalletRecord
  ) => Promise<{ origin: string; active: number; paused: number } | null>;
  readonly resolveMerchantDelivery?: (wallet: CustomerWalletRecord) => Promise<{
    readonly available: boolean;
    readonly manageUrl?: string;
    readonly schedule: {
      active: boolean;
      cadence: MerchantReportCadence;
      nextAt: string | null;
      lastSentAt: string | null;
      lastError: string | null;
    } | null;
  }>;
  readonly resolveSavings?: (wallet: CustomerWalletRecord) => Promise<WalletSavings>;
  readonly walletSettings?: (
    wallet: CustomerWalletRecord
  ) => Promise<{ dailyLimitCents: number; singleTxLimitCents: number }>;
  readonly paymentContacts?: (
    wallet: CustomerWalletRecord
  ) => Promise<readonly { id?: string; name: string; phone: string }[]>;
  readonly savePaymentContact?: (
    wallet: CustomerWalletRecord,
    contact: { name: string; phone: string }
  ) => Promise<void>;
  readonly resolveFxAlerts?: (
    wallet: CustomerWalletRecord
  ) => Promise<{ pairs: AlertPair[]; manageUrl: string } | null>;
  readonly canSubmitStellar?: (wallet: CustomerWalletRecord) => boolean;
  readonly swapPairs?: (
    wallet: CustomerWalletRecord
  ) => Promise<
    readonly { fromCurrency: string; toCurrency: string; toAsset: string; issuer: string }[]
  >;
  readonly receiptLinks?: (
    settlement: RemittanceSettlementRecord
  ) => Promise<{ receiptPngUrl: string; receiptSvgUrl: string }>;
  readonly quoteRemittance?: (input: ToolRemittanceInput) => Promise<ToolRemittanceEstimate>;
  readonly startMoneyGramRamp?: (input: ToolStartRampInput) => Promise<AnchorSessionRecord>;
  readonly startSep24Ramp?: (
    input: ToolStartRampInput & {
      readonly anchorDomain: string;
      readonly assetCode: 'USDC' | 'EURC';
    }
  ) => Promise<AnchorSessionRecord>;
  readonly resolveBalances?: (input: {
    readonly store: HarnessStore;
    readonly workspaceId: string;
    readonly actorId: string;
    readonly customerId: string;
    readonly scope: HarnessScope;
    readonly network?: StellarNetwork;
  }) => Promise<LiveCustomerWalletBalances>;
  readonly fetchLiveFxRate?: LiveFxRateLookup;
  readonly stageWhatsAppMessage?: (input: {
    readonly recipientWaId: string;
    readonly body: string;
    readonly locale?: string;
  }) => Promise<{
    approval: PendingApprovalRecord;
    elicitation: Omit<ToolApprovalElicitationResult, 'ceremony'> & { ceremony: 'whatsapp_message' };
  }>;
  readonly createApprovalElicitation?: (
    input: ToolApprovalElicitationInput
  ) => Promise<ToolApprovalElicitationResult>;
  readonly startKycSession?: (input: ToolStartKycInput) => Promise<ToolStartKycResult>;
  readonly buildUiSpec?: (input: ToolUiSpecInput) => unknown;
  readonly resolveTreasuryRailReadiness?: (input: {
    readonly workspaceId: string;
    readonly environment: 'testnet' | 'mainnet';
  }) => Promise<readonly TreasuryRailReadinessView[]>;
  readonly quoteTreasuryTransfer?: (input: {
    readonly workspaceId: string;
    readonly actorId: string;
    readonly sourceChain: TreasuryChainId;
    readonly destinationChain: TreasuryChainId;
    readonly asset: TreasuryAssetSymbol;
    readonly amountMinor?: string;
    readonly amountUsdCents?: number;
    readonly destinationAddress: string;
    readonly preferredRail?: 'auto' | TreasuryBridgeRail;
    readonly mode?: TreasuryTransferMode;
    readonly itsTokenId?: string;
    readonly finalityPreference?: 'fast' | 'standard';
  }) => Promise<Record<string, unknown>>;
  readonly trackTreasuryTransfer?: (input: {
    readonly workspaceId: string;
    readonly transferId?: string;
    readonly sourceTxHash?: string;
  }) => Promise<Record<string, unknown>>;
  readonly stageTreasuryTransfer?: (input: {
    readonly workspaceId: string;
    readonly actorId: string;
    readonly idempotencyKey: string;
    readonly sourceChain: TreasuryChainId;
    readonly destinationChain: TreasuryChainId;
    readonly asset: TreasuryAssetSymbol;
    readonly amountMinor?: string;
    readonly amountUsdCents?: number;
    readonly destinationAddress: string;
    readonly preferredRail?: 'auto' | TreasuryBridgeRail;
    readonly mode?: TreasuryTransferMode;
    readonly itsTokenId?: string;
    readonly finalityPreference?: 'fast' | 'standard';
    readonly summary?: string;
    readonly locale?: string;
  }) => Promise<Record<string, unknown>>;
  readonly stageTreasuryPolicy?: (input: {
    readonly workspaceId: string;
    readonly actorId: string;
    readonly patch: Record<string, unknown>;
    readonly locale?: string;
  }) => Promise<Record<string, unknown>>;
}

export interface ToolExecutorContext {
  readonly store: HarnessStore;
  readonly workspaceId: string;
  readonly actorId: string;
  readonly customerId?: string;
  readonly scope: HarnessScope;
  readonly channel: string;
  readonly readOnly: boolean;
  readonly locale?: string;
  readonly currency?: string;
  readonly memoryBackend?: TurnMemoryBackend;
  readonly personalWalletStore?: PersonalWalletMemoryStore;
  readonly stellarNetwork?: StellarNetwork;
  readonly sorobanRpcUrl?: string;
  readonly horizonUrl?: string;
  readonly ravenProvider?: StellarRavenKnowledgeProvider | null;
  readonly ravenToken?: string;
  readonly ravenEndpoint?: string;
  readonly approvalPublicUrl?: string;
  readonly publicAppUrl?: string;
  readonly fetchImpl?: typeof fetch;
  /** The bill in the photo that came with this message. */
  readonly scannedBill?: Receipt;
  readonly capabilities?: ToolExecutorCapabilities;
  readonly onApprovalStaged?: (approval: PendingApprovalRecord) => void;
  readonly onToolCall?: (toolName: string) => void;
  readonly now?: () => Date;
}

export type CanonicalToolHandler = (
  ctx: ToolExecutorContext,
  args: Record<string, unknown>
) => Promise<Record<string, unknown>>;

const SIX_DIGIT_PAYMENT_CODE_RE = /^\d{6}$/;

const VALID_MERCHANT_CHARGE_MODES = new Set<string>([
  'dynamic_qr',
  'payment_link',
  'payment_code',
  'static_qr',
]);

const VALID_APPROVAL_STATUSES = new Set<ApprovalStatus>([
  'pending',
  'approved',
  'rejected',
  'expired',
  'cancelled',
]);

const NUMBER_FORMAT_CACHE = new Map<string, Intl.NumberFormat>();

function getCachedDecimalFormatter(locale: string): Intl.NumberFormat {
  let formatter = NUMBER_FORMAT_CACHE.get(locale);
  if (!formatter) {
    formatter = new Intl.NumberFormat(locale, {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });
    NUMBER_FORMAT_CACHE.set(locale, formatter);
  }
  return formatter;
}

function asOptionalString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

function asRequiredString(value: unknown, field: string): string {
  const str = asOptionalString(value);
  if (!str) {
    throw new ToolExecutionError(`Missing required field "${field}".`, 400, 'INVALID_ARGS');
  }
  return str;
}

function asOptionalInteger(value: unknown, fallback: number, min = 0, max = 1_000_000_000): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.round(value)));
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === 'string' && item.trim().length > 0);
}

function isMerchantChargeMode(value: string): value is MerchantChargeMode {
  return VALID_MERCHANT_CHARGE_MODES.has(value);
}

async function merchantWallet(ctx: ToolExecutorContext) {
  const id = getCustomerId(ctx);
  const linked =
    (await ctx.store.getCustomerWallet(id)) ?? (await ctx.store.getCustomerWalletByWhatsApp(id));
  return linked?.workspaceId === ctx.workspaceId ? linked : null;
}

async function canManageMerchantWorkspace(ctx: ToolExecutorContext) {
  if (ctx.scope !== 'workspace') return false;
  const memberships = await ctx.store.listUserWorkspaces(ctx.actorId);
  return memberships.some(
    (entry) =>
      entry.workspaceId === ctx.workspaceId && (entry.role === 'owner' || entry.role === 'admin')
  );
}

async function canReadMerchantCharge(ctx: ToolExecutorContext, charge: MerchantChargeRecord) {
  if (charge.workspaceId !== ctx.workspaceId) return false;
  return (
    (await merchantWallet(ctx))?.customerId === charge.merchantCustomerId ||
    (await canManageMerchantWorkspace(ctx))
  );
}

function merchantPublicUrl(ctx: ToolExecutorContext, path: string) {
  const origin = ctx.approvalPublicUrl?.trim() || ctx.publicAppUrl?.trim();
  return origin ? new URL(path, origin).href : path;
}

function parsePositiveDecimalCents(raw: string): number | undefined {
  const cleaned = raw.trim().replace(/[,$\s€£]/g, '');
  if (!cleaned) return undefined;
  try {
    const cents = dollarStringToCents(cleaned);
    return cents > 0 ? cents : undefined;
  } catch {
    return undefined;
  }
}

function resolveOptionalPositiveCents(rawCents: unknown): number | undefined {
  if (typeof rawCents === 'number' && Number.isSafeInteger(rawCents) && rawCents > 0) {
    return rawCents;
  }
  return undefined;
}

function sanitizeFiatCurrency(raw: string | undefined, fallback = 'USD'): string {
  const upper = (raw?.trim() || fallback).toUpperCase();
  if (upper === 'USDC') return 'USD';
  if (upper === 'EURC') return 'EUR';
  return upper;
}

function formatMoneyAmount(cents: number, currency: string): string {
  const code = sanitizeFiatCurrency(currency);
  const prefix = code === 'EUR' ? '€' : code === 'GBP' ? '£' : code === 'USD' ? '$' : '';
  return `${prefix}${getCachedDecimalFormatter('en-US').format(cents / 100)} ${code}`;
}

function maskAccountLast4(accountNumber: string | null | undefined): string | undefined {
  const cleaned = accountNumber?.replace(/\s+/g, '');
  if (!cleaned) return undefined;
  return cleaned.length <= 4 ? cleaned : cleaned.slice(-4);
}

function getCustomerId(ctx: ToolExecutorContext): string {
  return ctx.customerId ?? ctx.actorId;
}

function getDefaultStellarNetwork(ctx: ToolExecutorContext): StellarNetwork {
  return ctx.stellarNetwork ?? 'stellar-testnet';
}

function resolveDestinationCountry(
  corridor?: string,
  receiveCountry?: string
): RemittanceCountryCode {
  if (receiveCountry) {
    const upper = receiveCountry.trim().toUpperCase();
    if (isRemittanceCountryCode(upper)) {
      return upper;
    }
    throw new ToolExecutionError(
      `Unsupported remittance destination country "${receiveCountry}".`,
      400,
      'INVALID_ARGS'
    );
  }
  if (corridor) {
    const parts = corridor.trim().toUpperCase().split('-');
    const dest = parts[parts.length - 1] ?? '';
    if (isRemittanceCountryCode(dest)) {
      return dest;
    }
    throw new ToolExecutionError(
      `Unsupported remittance corridor "${corridor}".`,
      400,
      'INVALID_ARGS'
    );
  }
  throw new ToolExecutionError(
    'Choose a destination country for the estimate.',
    400,
    'DESTINATION_REQUIRED'
  );
}

function mapPayoutMethodToDeliveryRail(payoutMethod: string | undefined): DeliveryRail {
  if (payoutMethod === 'cash_pickup') return 'cash_pickup';
  if (payoutMethod === 'mobile_wallet' || payoutMethod === 'stellar_wallet') return 'mobile_wallet';
  return 'bank_deposit';
}

function projectFields<T extends Record<string, unknown>>(
  records: readonly T[],
  fields: readonly string[]
): Record<string, unknown>[] {
  if (fields.length === 0) return records.map((r) => ({ ...r }));
  return records.map((record) => {
    const out: Record<string, unknown> = {};
    for (const field of fields) {
      if (field in record) {
        out[field] = record[field];
      }
    }
    return out;
  });
}

function paginate<T>(
  records: readonly T[],
  cursor: string | undefined,
  limit: number
): { readonly items: readonly T[]; readonly nextCursor: string | null } {
  const startIndex = cursor ? Math.max(0, Number.parseInt(cursor, 10) || 0) : 0;
  const items = records.slice(startIndex, startIndex + limit);
  const nextIndex = startIndex + items.length;
  return {
    items,
    nextCursor: nextIndex < records.length ? String(nextIndex) : null,
  };
}

function normalizeKycStatus(
  raw: string | undefined
): 'not_started' | 'in_progress' | 'in_review' | 'approved' | 'declined' | 'expired' {
  switch ((raw ?? '').trim().toLowerCase()) {
    case 'in_progress':
      return 'in_progress';
    case 'in_review':
      return 'in_review';
    case 'approved':
      return 'approved';
    case 'declined':
      return 'declined';
    case 'expired':
      return 'expired';
    default:
      return 'not_started';
  }
}

function resolveContextRavenProvider(
  ctx: ToolExecutorContext
): StellarRavenKnowledgeProvider | null | undefined {
  if (ctx.ravenProvider !== undefined) {
    return ctx.ravenProvider;
  }
  const token = ctx.ravenToken?.trim();
  if (!token) {
    return undefined;
  }
  return createStellarRavenKnowledgeProvider({
    bearerToken: token,
    ...(ctx.ravenEndpoint ? { endpoint: ctx.ravenEndpoint } : {}),
    ...(ctx.fetchImpl ? { fetchImpl: ctx.fetchImpl } : {}),
  });
}

async function resolveProfileAndLang(
  ctx: ToolExecutorContext,
  explicitLocale?: string
): Promise<{
  readonly profile: PersonalWalletProfile | null;
  readonly activeLang: SupportedLanguageCode;
}> {
  const profile = ctx.personalWalletStore
    ? await loadPersonalWalletProfile(ctx.personalWalletStore).catch(() => null)
    : null;
  const activeLang = resolveLanguageCode(
    explicitLocale ?? profile?.language ?? profile?.locale ?? ctx.locale,
    'en'
  );
  return { profile, activeLang };
}

export async function lookupCustomerWalletForContext(
  ctx: Pick<ToolExecutorContext, 'store' | 'workspaceId' | 'actorId' | 'customerId'>
): Promise<CustomerWalletRecord | null> {
  const identity = ctx.customerId ?? ctx.actorId;
  const wallet =
    (await ctx.store.getCustomerWallet(identity)) ??
    (await ctx.store.getCustomerWalletByWhatsApp(identity));
  return wallet?.workspaceId === ctx.workspaceId ? wallet : null;
}

export function ownsApproval(
  ctx: Pick<ToolExecutorContext, 'workspaceId' | 'actorId' | 'customerId'>,
  customerId: string,
  item: PendingApprovalRecord
) {
  return (
    item.workspaceId === ctx.workspaceId &&
    (item.createdByUserId === customerId ||
      item.createdByUserId === (ctx.customerId ?? ctx.actorId))
  );
}

async function resolveBalancesForContext(
  ctx: ToolExecutorContext,
  overrideNetwork?: StellarNetwork
): Promise<LiveCustomerWalletBalances> {
  if (ctx.capabilities?.resolveBalances) {
    return ctx.capabilities.resolveBalances({
      store: ctx.store,
      workspaceId: ctx.workspaceId,
      actorId: ctx.actorId,
      customerId: getCustomerId(ctx),
      scope: ctx.scope,
      ...(overrideNetwork ? { network: overrideNetwork } : {}),
    });
  }

  const updatedAt = (ctx.now ? ctx.now() : new Date()).toISOString();
  const defaultNetwork = overrideNetwork ?? getDefaultStellarNetwork(ctx);
  const wallet = await lookupCustomerWalletForContext(ctx);
  if (!wallet) {
    return {
      walletLinked: false,
      wallet: null,
      stellarNetwork: defaultNetwork,
      totalUsdCents: 0,
      totalEurCents: 0,
      currencies: [],
      balances: [],
      updatedAt,
    };
  }

  const stellarNetwork: StellarNetwork =
    wallet.stellarNetwork === 'stellar-mainnet' ? 'stellar-mainnet' : 'stellar-testnet';
  return {
    walletLinked: true,
    wallet,
    stellarNetwork,
    totalUsdCents: 0,
    totalEurCents: 0,
    currencies: [],
    balances: [],
    rpcErrors: [{ network: stellarNetwork, reason: 'No live balance provider' }],
    updatedAt,
  };
}

export function requireAvailableBalances(live: LiveCustomerWalletBalances) {
  if (live.walletLinked && live.rpcErrors?.length)
    throw new ProviderNotConfiguredError(
      'WALLET_BALANCES',
      [],
      'Live balances are unavailable. Try again later.'
    );
}

function projectBeneficiary(record: BeneficiaryRecord): Record<string, unknown> {
  const alias = asOptionalString(record.metadata['alias']);
  const last4 = maskAccountLast4(record.accountNumber);
  return {
    id: record.id,
    fullName: record.fullName,
    ...(alias ? { alias } : {}),
    countryCode: record.countryCode,
    payoutMethod: asOptionalString(record.metadata['payoutMethod']) ?? record.deliveryRail,
    deliveryRail: record.deliveryRail,
    ...(record.bankName ? { bankName: record.bankName } : {}),
    ...(last4 ? { accountLast4: last4 } : {}),
    ...(record.city ? { city: record.city } : {}),
    ...(record.lastUsedAt ? { lastUsedAt: record.lastUsedAt } : {}),
  };
}

const TREASURY_CHAIN_ID_SET: ReadonlySet<string> = new Set(TREASURY_CHAIN_IDS);
const TREASURY_ASSET_SYMBOL_SET: ReadonlySet<string> = new Set(TREASURY_ASSET_SYMBOLS);
const TREASURY_BRIDGE_RAIL_SET: ReadonlySet<string> = new Set(TREASURY_BRIDGE_RAILS);
const TREASURY_TRANSFER_STATUS_SET: ReadonlySet<string> = new Set(TREASURY_TRANSFER_STATUSES);
const TREASURY_TRANSFER_MODE_SET: ReadonlySet<string> = new Set([
  'token_transfer',
  'its_transfer',
  'gmp_contract_call',
]);
const TREASURY_POSITIVE_UINT_RE = /^[1-9]\d*$/;
const TREASURY_UNSIGNED_INT_RE = /^\d+$/;

const TREASURY_FORBIDDEN_DENIAL_CODES: ReadonlySet<TreasuryPolicyDenialCode> = new Set([
  'DENY_POLICY_UNCONFIGURED',
  'DENY_POLICY_DISABLED',
  'DENY_KILL_SWITCH_ENGAGED',
  'DENY_PHONE_ONLY_AUTH',
  'DENY_STRONG_AUTH_REQUIRED',
  'DENY_RAIL_NOT_ALLOWED',
  'DENY_CHAIN_NOT_ALLOWED',
  'DENY_ASSET_NOT_ALLOWED',
  'DENY_DESTINATION_NOT_ALLOWLISTED',
  'DENY_EXTERNAL_DESTINATION_FORBIDDEN',
]);

function isTreasuryChainId(value: string): value is TreasuryChainId {
  return TREASURY_CHAIN_ID_SET.has(value);
}

function isTreasuryAssetSymbol(value: string): value is TreasuryAssetSymbol {
  return TREASURY_ASSET_SYMBOL_SET.has(value);
}

function isTreasuryBridgeRail(value: string): value is TreasuryBridgeRail {
  return TREASURY_BRIDGE_RAIL_SET.has(value);
}

function isTreasuryTransferStatus(value: string): value is TreasuryTransferStatus {
  return TREASURY_TRANSFER_STATUS_SET.has(value);
}

function isTreasuryTransferMode(value: string): value is TreasuryTransferMode {
  return TREASURY_TRANSFER_MODE_SET.has(value);
}

function statusForTreasuryDenialCode(code: TreasuryPolicyDenialCode): 400 | 403 {
  return TREASURY_FORBIDDEN_DENIAL_CODES.has(code) ? 403 : 400;
}

function isPendingApprovalCandidate(value: unknown): value is PendingApprovalRecord {
  if (typeof value !== 'object' || value === null) return false;
  const rec = value as Record<string, unknown>;
  return (
    typeof rec['id'] === 'string' &&
    typeof rec['actionType'] === 'string' &&
    typeof rec['summary'] === 'string' &&
    typeof rec['status'] === 'string'
  );
}

function storePolicyToCorePolicy(record: TreasuryPolicyStoreRecord): TreasuryPolicyConfig {
  return {
    workspaceId: record.workspaceId,
    environment: record.environment,
    enabled: record.enabled,
    killSwitchEngaged: record.killSwitchEngaged,
    allowedRails: record.allowedRails.filter(isTreasuryBridgeRail),
    allowedChains: record.allowedChains.filter(isTreasuryChainId),
    allowedAssets: record.allowedAssets.filter(isTreasuryAssetSymbol),
    allowedDestinationAddresses: [...record.allowedDestinations],
    requireOwnTreasuryDestination: record.requireOwnTreasuryDestination,
    maxSingleTransferUsdCents: record.maxSingleTransferUsdCents,
    maxDailyVolumeUsdCents: record.maxDailyVolumeUsdCents,
    maxWeeklyVolumeUsdCents: record.maxWeeklyVolumeUsdCents,
    maxSlippageBps: record.maxSlippageBps,
    maxBridgeFeeUsdCents: record.maxBridgeFeeUsdCents,
    maxNativeGasStroops: record.maxNativeGasStroops,
    cooldownSeconds: record.cooldownSeconds,
    minLayerZeroDvnCount: record.minLayerzeroDvnCount,
    requiredLayerZeroDvns: [...record.requiredLayerzeroDvns],
    allowedAxelarItsTokenIds: [...record.allowedAxelarItsTokenIds],
  };
}

function formatTreasuryPolicyResponse(record: TreasuryPolicyStoreRecord) {
  return {
    workspaceId: record.workspaceId,
    policyVersion: record.policyVersion,
    environment: record.environment,
    enabled: record.enabled,
    killSwitchEngaged: record.killSwitchEngaged,
    allowedRails: [...record.allowedRails],
    allowedChains: [...record.allowedChains],
    allowedAssets: [...record.allowedAssets],
    allowedDestinationAddresses: [...record.allowedDestinations],
    requireOwnTreasuryDestination: record.requireOwnTreasuryDestination,
    maxSingleTransferUsdCents: record.maxSingleTransferUsdCents,
    maxDailyVolumeUsdCents: record.maxDailyVolumeUsdCents,
    maxWeeklyVolumeUsdCents: record.maxWeeklyVolumeUsdCents,
    maxSlippageBps: record.maxSlippageBps,
    maxBridgeFeeUsdCents: record.maxBridgeFeeUsdCents,
    maxNativeGasStroops: record.maxNativeGasStroops,
    minLayerZeroDvnCount: record.minLayerzeroDvnCount,
    requiredLayerZeroDvns: [...record.requiredLayerzeroDvns],
    allowedAxelarItsTokenIds: [...record.allowedAxelarItsTokenIds],
    cooldownSeconds: record.cooldownSeconds,
    lastExecutedAt: record.lastExecutedAt,
    updatedAt: record.updatedAt,
  };
}

function formatTreasuryTransferSummary(record: TreasuryTransferStoreRecord) {
  return {
    id: record.transferId,
    transferId: record.transferId,
    rail: record.rail,
    status: record.status,
    sourceChain: record.sourceChain,
    destinationChain: record.destinationChain,
    asset: record.asset,
    amountMinor: record.amountSourceMinor,
    amountUsdCents: record.amountUsdCents,
    sourceTxHash: record.sourceTxHash,
    destinationTxHash: record.destinationTxHash,
    externalMessageId: record.externalMessageId,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
}

function resolveDefaultTreasuryRailReadiness(
  ctx: ToolExecutorContext,
  environment: 'testnet' | 'mainnet'
): readonly TreasuryRailReadinessView[] {
  const liveBridgesWired = Boolean(
    ctx.capabilities?.quoteTreasuryTransfer && ctx.capabilities?.stageTreasuryTransfer
  );
  return [
    {
      rail: 'cctp',
      ready: liveBridgesWired,
      reason: liveBridgesWired
        ? `CCTP V2 native USDC burn-and-mint ready on ${environment}.`
        : `CCTP V2 (${environment}) bridge capability not wired (configure STELLAR_SOROBAN_RPC_URL and IRIS_API_BASE_URL).`,
    },
    {
      rail: 'layerzero',
      ready: environment === 'mainnet' && liveBridgesWired,
      reason:
        environment === 'testnet'
          ? 'LayerZero V2 USDT0 OFT is undeployed on Stellar Testnet; mainnet only.'
          : liveBridgesWired
            ? 'LayerZero V2 USDT0 OFT ready on Stellar Mainnet.'
            : 'LayerZero V2 (mainnet) bridge capability not wired (configure STELLAR_SOROBAN_RPC_URL and EVM RPCs).',
    },
    {
      rail: 'axelar',
      ready: liveBridgesWired,
      reason: liveBridgesWired
        ? `Axelar ITS and GMP ready on ${environment} (${environment === 'mainnet' ? 'stellar' : 'stellar-2026-q1-2'}).`
        : `Axelar ITS/GMP (${environment}) bridge capability not wired (configure STELLAR_SOROBAN_RPC_URL and Axelar gas service).`,
    },
  ];
}

function parseTreasuryRouteArgs(
  args: Record<string, unknown>,
  requireAll: boolean
): {
  readonly sourceChain?: TreasuryChainId;
  readonly destinationChain?: TreasuryChainId;
  readonly asset?: TreasuryAssetSymbol;
  readonly amountMinor?: string;
  readonly amountUsdCents?: number;
  readonly destinationAddress?: string;
  readonly preferredRail?: 'auto' | TreasuryBridgeRail;
  readonly mode?: TreasuryTransferMode;
  readonly itsTokenId?: string;
  readonly finalityPreference?: 'fast' | 'standard';
} {
  const rawSourceChain = requireAll
    ? asRequiredString(args['sourceChain'], 'sourceChain')
    : asOptionalString(args['sourceChain']);
  let sourceChain: TreasuryChainId | undefined;
  if (rawSourceChain !== undefined) {
    if (!isTreasuryChainId(rawSourceChain)) {
      throw new ToolExecutionError(
        `Unsupported sourceChain "${rawSourceChain}".`,
        400,
        'INVALID_ARGS'
      );
    }
    sourceChain = rawSourceChain;
  }

  const rawDestChain = requireAll
    ? asRequiredString(args['destinationChain'], 'destinationChain')
    : asOptionalString(args['destinationChain']);
  let destinationChain: TreasuryChainId | undefined;
  if (rawDestChain !== undefined) {
    if (!isTreasuryChainId(rawDestChain)) {
      throw new ToolExecutionError(
        `Unsupported destinationChain "${rawDestChain}".`,
        400,
        'INVALID_ARGS'
      );
    }
    destinationChain = rawDestChain;
  }

  const rawAsset = requireAll
    ? asRequiredString(args['asset'], 'asset')
    : asOptionalString(args['asset']);
  let asset: TreasuryAssetSymbol | undefined;
  if (rawAsset !== undefined) {
    if (!isTreasuryAssetSymbol(rawAsset)) {
      throw new ToolExecutionError(
        `Unsupported treasury asset "${rawAsset}".`,
        400,
        'INVALID_ARGS'
      );
    }
    asset = rawAsset;
  }

  const destinationAddress = requireAll
    ? asRequiredString(args['destinationAddress'], 'destinationAddress')
    : asOptionalString(args['destinationAddress']);

  const rawAmountMinor = args['amountMinor'];
  let amountMinor: string | undefined;
  if (rawAmountMinor !== undefined) {
    if (
      typeof rawAmountMinor !== 'string' ||
      !TREASURY_POSITIVE_UINT_RE.test(rawAmountMinor.trim())
    ) {
      throw new ToolExecutionError(
        'amountMinor must be a positive unsigned integer string.',
        400,
        'INVALID_AMOUNT'
      );
    }
    amountMinor = rawAmountMinor.trim();
  }

  const rawAmountUsdCents = args['amountUsdCents'];
  let amountUsdCents: number | undefined;
  if (rawAmountUsdCents !== undefined) {
    if (
      typeof rawAmountUsdCents !== 'number' ||
      !Number.isSafeInteger(rawAmountUsdCents) ||
      rawAmountUsdCents <= 0
    ) {
      throw new ToolExecutionError(
        'amountUsdCents must be a positive safe integer.',
        400,
        'INVALID_AMOUNT'
      );
    }
    amountUsdCents = rawAmountUsdCents;
  }

  const rawPreferredRail = asOptionalString(args['preferredRail']);
  let preferredRail: 'auto' | TreasuryBridgeRail | undefined;
  if (rawPreferredRail !== undefined) {
    if (rawPreferredRail !== 'auto' && !isTreasuryBridgeRail(rawPreferredRail)) {
      throw new ToolExecutionError(
        `Unsupported preferredRail "${rawPreferredRail}".`,
        400,
        'INVALID_ARGS'
      );
    }
    preferredRail = rawPreferredRail;
  }

  const rawMode = asOptionalString(args['mode']);
  let mode: TreasuryTransferMode | undefined;
  if (rawMode !== undefined) {
    if (!isTreasuryTransferMode(rawMode)) {
      throw new ToolExecutionError(`Unsupported treasury mode "${rawMode}".`, 400, 'INVALID_ARGS');
    }
    mode = rawMode;
  }

  const rawFinality = asOptionalString(args['finalityPreference']);
  let finalityPreference: 'fast' | 'standard' | undefined;
  if (rawFinality !== undefined) {
    if (rawFinality !== 'fast' && rawFinality !== 'standard') {
      throw new ToolExecutionError(
        `Unsupported finalityPreference "${rawFinality}". Expected "fast" or "standard".`,
        400,
        'INVALID_ARGS'
      );
    }
    finalityPreference = rawFinality;
  }

  const itsTokenId = asOptionalString(args['itsTokenId']);

  return {
    ...(sourceChain !== undefined ? { sourceChain } : {}),
    ...(destinationChain !== undefined ? { destinationChain } : {}),
    ...(asset !== undefined ? { asset } : {}),
    ...(amountMinor !== undefined ? { amountMinor } : {}),
    ...(amountUsdCents !== undefined ? { amountUsdCents } : {}),
    ...(destinationAddress !== undefined ? { destinationAddress } : {}),
    ...(preferredRail !== undefined ? { preferredRail } : {}),
    ...(mode !== undefined ? { mode } : {}),
    ...(itsTokenId !== undefined ? { itsTokenId } : {}),
    ...(finalityPreference !== undefined ? { finalityPreference } : {}),
  };
}

interface ParsedTreasuryPolicyPatch {
  readonly environment?: 'testnet' | 'mainnet';
  readonly enabled?: boolean;
  readonly killSwitchEngaged?: boolean;
  readonly allowedRails?: readonly TreasuryBridgeRail[];
  readonly allowedChains?: readonly TreasuryChainId[];
  readonly allowedAssets?: readonly TreasuryAssetSymbol[];
  readonly allowedDestinationAddresses?: readonly string[];
  readonly requireOwnTreasuryDestination?: boolean;
  readonly maxSingleTransferUsdCents?: number;
  readonly maxDailyVolumeUsdCents?: number;
  readonly maxWeeklyVolumeUsdCents?: number;
  readonly maxSlippageBps?: number;
  readonly maxBridgeFeeUsdCents?: number;
  readonly maxNativeGasStroops?: string;
  readonly minLayerZeroDvnCount?: number;
  readonly requiredLayerZeroDvns?: readonly string[];
  readonly allowedAxelarItsTokenIds?: readonly string[];
  readonly cooldownSeconds?: number;
}

function parseNonNegativeSafeIntArg(value: unknown, field: string, max?: number): number {
  if (
    typeof value !== 'number' ||
    !Number.isSafeInteger(value) ||
    value < 0 ||
    (max !== undefined && value > max)
  ) {
    throw new ToolExecutionError(
      `${field} must be a non-negative integer${max !== undefined ? ` <= ${max}` : ''}.`,
      400,
      'INVALID_ARGS'
    );
  }
  return value;
}

function parseStrictStringArrayArg(value: unknown, field: string): readonly string[] {
  if (!Array.isArray(value)) {
    throw new ToolExecutionError(`${field} must be an array of strings.`, 400, 'INVALID_ARGS');
  }
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string' || item.trim().length === 0) {
      throw new ToolExecutionError(
        `${field} entries must be non-empty strings.`,
        400,
        'INVALID_ARGS'
      );
    }
    out.push(item.trim());
  }
  return out;
}

function parseTreasuryPolicyPatch(args: Record<string, unknown>): ParsedTreasuryPolicyPatch {
  const patch: Record<string, unknown> = {};

  if (args['environment'] !== undefined) {
    const env = asOptionalString(args['environment']);
    if (env !== 'testnet' && env !== 'mainnet') {
      throw new ToolExecutionError(
        'environment must be "testnet" or "mainnet".',
        400,
        'INVALID_ARGS'
      );
    }
    patch['environment'] = env;
  }

  for (const boolField of [
    'enabled',
    'killSwitchEngaged',
    'requireOwnTreasuryDestination',
  ] as const) {
    if (args[boolField] !== undefined) {
      if (typeof args[boolField] !== 'boolean') {
        throw new ToolExecutionError(`${boolField} must be a boolean.`, 400, 'INVALID_ARGS');
      }
      patch[boolField] = args[boolField];
    }
  }

  if (args['allowedRails'] !== undefined) {
    const rails = parseStrictStringArrayArg(args['allowedRails'], 'allowedRails');
    for (const rail of rails) {
      if (!isTreasuryBridgeRail(rail)) {
        throw new ToolExecutionError(`Unsupported treasury rail "${rail}".`, 400, 'INVALID_ARGS');
      }
    }
    patch['allowedRails'] = rails;
  }

  if (args['allowedChains'] !== undefined) {
    const chains = parseStrictStringArrayArg(args['allowedChains'], 'allowedChains');
    for (const chain of chains) {
      if (!isTreasuryChainId(chain)) {
        throw new ToolExecutionError(`Unsupported treasury chain "${chain}".`, 400, 'INVALID_ARGS');
      }
    }
    patch['allowedChains'] = chains;
  }

  if (args['allowedAssets'] !== undefined) {
    const assets = parseStrictStringArrayArg(args['allowedAssets'], 'allowedAssets');
    for (const asset of assets) {
      if (!isTreasuryAssetSymbol(asset)) {
        throw new ToolExecutionError(`Unsupported treasury asset "${asset}".`, 400, 'INVALID_ARGS');
      }
    }
    patch['allowedAssets'] = assets;
  }

  if (args['allowedDestinationAddresses'] !== undefined) {
    patch['allowedDestinationAddresses'] = parseStrictStringArrayArg(
      args['allowedDestinationAddresses'],
      'allowedDestinationAddresses'
    );
  }

  if (args['maxSingleTransferUsdCents'] !== undefined) {
    patch['maxSingleTransferUsdCents'] = parseNonNegativeSafeIntArg(
      args['maxSingleTransferUsdCents'],
      'maxSingleTransferUsdCents'
    );
  }
  if (args['maxDailyVolumeUsdCents'] !== undefined) {
    patch['maxDailyVolumeUsdCents'] = parseNonNegativeSafeIntArg(
      args['maxDailyVolumeUsdCents'],
      'maxDailyVolumeUsdCents'
    );
  }
  if (args['maxWeeklyVolumeUsdCents'] !== undefined) {
    patch['maxWeeklyVolumeUsdCents'] = parseNonNegativeSafeIntArg(
      args['maxWeeklyVolumeUsdCents'],
      'maxWeeklyVolumeUsdCents'
    );
  }
  if (args['maxSlippageBps'] !== undefined) {
    patch['maxSlippageBps'] = parseNonNegativeSafeIntArg(
      args['maxSlippageBps'],
      'maxSlippageBps',
      1000
    );
  }
  if (args['maxBridgeFeeUsdCents'] !== undefined) {
    patch['maxBridgeFeeUsdCents'] = parseNonNegativeSafeIntArg(
      args['maxBridgeFeeUsdCents'],
      'maxBridgeFeeUsdCents'
    );
  }
  if (args['cooldownSeconds'] !== undefined) {
    patch['cooldownSeconds'] = parseNonNegativeSafeIntArg(
      args['cooldownSeconds'],
      'cooldownSeconds'
    );
  }
  if (args['minLayerZeroDvnCount'] !== undefined) {
    const dvn = parseNonNegativeSafeIntArg(
      args['minLayerZeroDvnCount'],
      'minLayerZeroDvnCount',
      10
    );
    if (dvn < 1) {
      throw new ToolExecutionError(
        'minLayerZeroDvnCount must be an integer between 1 and 10.',
        400,
        'INVALID_ARGS'
      );
    }
    patch['minLayerZeroDvnCount'] = dvn;
  }
  if (args['maxNativeGasStroops'] !== undefined) {
    const rawGas = args['maxNativeGasStroops'];
    if (typeof rawGas !== 'string' || !TREASURY_UNSIGNED_INT_RE.test(rawGas.trim())) {
      throw new ToolExecutionError(
        'maxNativeGasStroops must be an unsigned integer string.',
        400,
        'INVALID_ARGS'
      );
    }
    patch['maxNativeGasStroops'] = rawGas.trim();
  }
  if (args['requiredLayerZeroDvns'] !== undefined) {
    patch['requiredLayerZeroDvns'] = parseStrictStringArrayArg(
      args['requiredLayerZeroDvns'],
      'requiredLayerZeroDvns'
    );
  }
  if (args['allowedAxelarItsTokenIds'] !== undefined) {
    patch['allowedAxelarItsTokenIds'] = parseStrictStringArrayArg(
      args['allowedAxelarItsTokenIds'],
      'allowedAxelarItsTokenIds'
    );
  }

  return patch as ParsedTreasuryPolicyPatch;
}

function buildTreasuryPolicyChangeRows(
  current: TreasuryPolicyConfig | null,
  proposed: TreasuryPolicyConfig
): readonly TreasuryPolicyChangeRow[] {
  const rows: TreasuryPolicyChangeRow[] = [];
  const pushIfChanged = (
    field: string,
    prevVal: string,
    nextVal: string,
    loosening: boolean
  ): void => {
    if (prevVal !== nextVal) {
      rows.push({ field, previous: prevVal, next: nextVal, loosening });
    }
  };

  pushIfChanged(
    'environment',
    current?.environment ?? 'unconfigured',
    proposed.environment,
    !current || current.environment !== proposed.environment
  );
  pushIfChanged(
    'enabled',
    current ? String(current.enabled) : 'unconfigured',
    String(proposed.enabled),
    !current || (!current.enabled && proposed.enabled)
  );
  pushIfChanged(
    'killSwitchEngaged',
    current ? String(current.killSwitchEngaged) : 'unconfigured',
    String(proposed.killSwitchEngaged),
    !current || (current.killSwitchEngaged && !proposed.killSwitchEngaged)
  );
  pushIfChanged(
    'allowedRails',
    current ? current.allowedRails.join(', ') || 'none' : 'unconfigured',
    proposed.allowedRails.join(', ') || 'none',
    !current || proposed.allowedRails.some((r) => !current.allowedRails.includes(r))
  );
  pushIfChanged(
    'maxSingleTransferUsdCents',
    current ? formatMoneyAmount(current.maxSingleTransferUsdCents, 'USD') : 'unconfigured',
    formatMoneyAmount(proposed.maxSingleTransferUsdCents, 'USD'),
    !current || proposed.maxSingleTransferUsdCents > current.maxSingleTransferUsdCents
  );
  pushIfChanged(
    'maxDailyVolumeUsdCents',
    current ? formatMoneyAmount(current.maxDailyVolumeUsdCents, 'USD') : 'unconfigured',
    formatMoneyAmount(proposed.maxDailyVolumeUsdCents, 'USD'),
    !current || proposed.maxDailyVolumeUsdCents > current.maxDailyVolumeUsdCents
  );
  pushIfChanged(
    'maxWeeklyVolumeUsdCents',
    current ? formatMoneyAmount(current.maxWeeklyVolumeUsdCents, 'USD') : 'unconfigured',
    formatMoneyAmount(proposed.maxWeeklyVolumeUsdCents, 'USD'),
    !current || proposed.maxWeeklyVolumeUsdCents > current.maxWeeklyVolumeUsdCents
  );
  pushIfChanged(
    'minLayerZeroDvnCount',
    current ? String(current.minLayerZeroDvnCount) : 'unconfigured',
    String(proposed.minLayerZeroDvnCount),
    !current || proposed.minLayerZeroDvnCount < current.minLayerZeroDvnCount
  );

  return rows;
}

async function requireTreasuryOperator(ctx: ToolExecutorContext): Promise<void> {
  if (ctx.scope !== 'workspace') {
    throw new ToolExecutionError(
      'Cross-chain treasury tools require workspace scope.',
      403,
      'FORBIDDEN'
    );
  }
  if (!(await canManageTreasury(ctx.store, ctx.workspaceId, ctx.actorId))) {
    throw new ToolExecutionError(
      'Treasury access requires a workspace owner or administrator.',
      403,
      'FORBIDDEN'
    );
  }
}

const fiatAmount = {
  amountCents: z.number().int().positive().safe(),
  currency: z.enum(['USD', 'EUR']).optional(),
};
const walletNote = z.string().trim().min(1).max(140).optional();
const walletPhone = z
  .string()
  .trim()
  .regex(/^\+?[1-9]\d{6,14}$/)
  .optional();
const walletId = z
  .string()
  .trim()
  .min(1)
  .max(160)
  .regex(/^[A-Za-z0-9_.:-]+$/);
const walletPair = {
  fromCurrency: z
    .string()
    .regex(/^[A-Z]{3}$/)
    .default('USD'),
  toCurrency: z.string().regex(/^[A-Z]{3}$/),
};
const swapRequest = z.strictObject({
  delegationId: walletId.optional(),
  action: z.literal('swap').optional(),
  toAsset: z
    .string()
    .regex(/^[A-Z0-9]{2,16}$/)
    .optional(),
  ...walletPair,
  amountCents: fiatAmount.amountCents,
});
const rateAlert = z.strictObject({
  action: z.literal('alert'),
  ...fxAlertFields,
});
const walletLabel = z.string().trim().min(1).max(120);
const sendInput = z.strictObject({
  contactId: z.uuid().optional(),
  delegationId: walletId.optional(),
  action: z.literal('send').optional(),
  ...fiatAmount,
  counterparty: walletLabel.optional(),
  recipientWaId: walletPhone,
  recipientDisplayName: walletLabel.optional(),
  destinationAddress: walletLabel.optional(),
  handle: walletLabel.optional(),
  network: z.enum(['stellar-testnet', 'stellar-mainnet']).optional(),
  asset: z.enum(['USDC', 'EURC']).optional(),
  kind: z.literal('whatsapp_stellar_transfer').optional(),
  memo: walletNote,
});
function normalizePaymentPhone(value: string | undefined) {
  if (!value) return undefined;
  const phone = value.startsWith('+') ? value.replace(/[\s().-]/g, '') : value;
  return walletPhone.safeParse(phone).success ? phone.replace(/^\+/, '') : undefined;
}

function selectedCurrency(ctx: ToolExecutorContext, currency: string | undefined) {
  const value = currency ?? ctx.currency ?? 'USD';
  if (value !== 'USD' && value !== 'EUR')
    throw new ToolExecutionError(
      'Select a supported payment currency.',
      400,
      'UNSUPPORTED_CURRENCY'
    );
  return value;
}
const checkoutInput = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('pay_request'), requestId: walletId }),
  z
    .strictObject({
      action: z.literal('pay_charge'),
      chargeId: walletId.optional(),
      paymentCode: z
        .string()
        .regex(/^\d{6}$/)
        .optional(),
      amountCents: fiatAmount.amountCents.optional(),
    })
    .refine((input) => Boolean(input.chargeId) !== Boolean(input.paymentCode)),
]);
const requestInput = z
  .strictObject({
    delegationId: walletId.optional(),
    action: z.enum(['request', 'link']),
    contactId: z.uuid().optional(),
    ...fiatAmount,
    memo: walletNote,
    recipientWaId: walletPhone,
  })
  .refine((data) => data.action === 'link' || data.delegationId === undefined);

const splitInput = z.strictObject({
  action: z.literal('split'),
  people: z
    .array(walletLabel)
    .max(MAX_SEATS - 1)
    .default([]),
  amountCents: fiatAmount.amountCents.max(10_000_000).optional(),
  currency: fiatAmount.currency,
  memo: walletNote,
});

function parseWalletArgs<T>(schema: z.ZodType<T>, args: Record<string, unknown>) {
  const result = schema.safeParse(args);
  if (!result.success)
    throw new ToolExecutionError(
      'Invalid wallet details. Check the action, amount and destination.',
      400,
      'INVALID_ARGS'
    );
  return result.data;
}

async function reportDelivery(ctx: ToolExecutorContext) {
  if (ctx.scope !== 'personal')
    throw new ToolExecutionError(
      'Open your personal wallet to manage sales reports.',
      403,
      'FORBIDDEN'
    );
  const wallet = await connectedOwner(ctx);
  if (wallet.workspaceId !== ctx.workspaceId)
    throw new ToolExecutionError('Open your merchant wallet to manage reports.', 403, 'FORBIDDEN');
  const delivery = await ctx.capabilities?.resolveMerchantDelivery?.(wallet);
  if (!delivery)
    throw new ToolExecutionError(
      'Report settings are unavailable.',
      503,
      'PROVIDER_NOT_CONFIGURED'
    );
  const { available, schedule, manageUrl } = delivery;
  return {
    action: 'report_status',
    section: 'reports',
    available,
    schedule,
    ...(manageUrl ? { walletUrl: manageUrl } : {}),
  };
}

async function connectedOwner(ctx: ToolExecutorContext) {
  const wallet = await lookupCustomerWalletForContext(ctx);
  if (
    !wallet?.stellarDeployed ||
    wallet.customerId !== ctx.actorId ||
    !wallet.passkeyCredentialId ||
    !wallet.passkeyPublicKeySpki
  )
    throw new ToolExecutionError('Connect your wallet to continue.', 403, 'WALLET_NOT_LINKED');
  return wallet;
}

async function paymentContacts(ctx: ToolExecutorContext) {
  if (ctx.scope !== 'personal')
    throw new ToolExecutionError(
      'Open your personal wallet to use saved contacts.',
      403,
      'FORBIDDEN'
    );
  const wallet = await connectedOwner(ctx);
  if (!ctx.capabilities?.paymentContacts)
    throw new ToolExecutionError('Contacts are unavailable.', 503, 'CONTACTS_UNAVAILABLE');
  return ctx.capabilities.paymentContacts(wallet);
}

async function savePaymentContact(ctx: ToolExecutorContext, name: string, written: string) {
  const phone = normalizePaymentPhone(written);
  if (!phone)
    throw new ToolExecutionError(
      'Ask for the WhatsApp number with country code.',
      400,
      'INVALID_PHONE'
    );
  const wallet = await connectedOwner(ctx);
  if (phone === normalizePaymentPhone(wallet.whatsappUserId ?? undefined))
    throw new ToolExecutionError('This is the number of the owner.', 400, 'SELF_PAYMENT');
  if (!ctx.capabilities?.savePaymentContact)
    throw new ToolExecutionError('Contacts are unavailable.', 503, 'CONTACTS_UNAVAILABLE');
  await ctx.capabilities.savePaymentContact(wallet, { name, phone });
  return { name: scrubPii(name), last4: phone.slice(-4) };
}

export type PaymentContactChoice = {
  readonly contactId: string;
  readonly name: string;
  readonly last4: string;
};

export async function paymentContactChoices(ctx: ToolExecutorContext, query?: string) {
  const filter = normalizeMatchToken(query ?? '');
  const found: PaymentContactChoice[] = [];
  for (const item of await paymentContacts(ctx)) {
    const phone = normalizePaymentPhone(item.phone);
    if (!item.id || !phone || !z.uuid().safeParse(item.id).success) continue;
    const last4 = phone.slice(-4);
    if (filter && last4 !== filter && !normalizeMatchToken(item.name).includes(filter)) continue;
    found.push({ contactId: item.id, name: scrubPii(item.name), last4 });
    if (found.length > 10) break;
  }
  return { view: 'contacts' as const, contacts: found.slice(0, 10), more: found.length > 10 };
}

export interface RecentTransferAmount {
  readonly currency: 'USD' | 'EUR';
  readonly amountCents: number;
}

export async function recentTransferAmounts(ctx: ToolExecutorContext, contactId: string) {
  const wallet = await connectedOwner(ctx);
  const contact = await savedContactById(ctx, contactId, false);
  const recipient = await ctx.store.getCustomerWalletByWhatsApp(contact.phone);
  if (
    wallet.workspaceId !== ctx.workspaceId ||
    !recipient?.stellarDeployed ||
    !recipient.stellarAddress ||
    recipient.stellarNetwork !== wallet.stellarNetwork ||
    recipient.customerId === wallet.customerId
  )
    return [];
  const entries = await ctx.store.listWalletCashflowEvents({
    workspaceId: wallet.workspaceId,
    customerId: wallet.customerId,
    fromMs: 0,
    toMs: ctx.now?.().getTime() ?? Date.now(),
    displayDirection: 'outflow',
    order: 'desc',
    limit: 100,
  });
  const recent = entries.filter(
    (row) =>
      row.network === wallet.stellarNetwork &&
      row.provenance === 'approval_execution' &&
      row.kind === 'spending_outflow' &&
      row.category === 'peer_transfer' &&
      row.counterpartyAddress === recipient.stellarAddress &&
      !row.reorgedAt
  );
  if (!recent.length) return [];
  const live = await resolveBalancesForContext(ctx);
  if (!live.walletLinked || live.stellarNetwork !== wallet.stellarNetwork) return [];
  const amounts: RecentTransferAmount[] = [];
  for (const { currency, asset, amountMinor, amountDisplayCents: amountCents } of recent) {
    if (
      (currency !== 'USD' && currency !== 'EUR') ||
      !Number.isSafeInteger(amountCents) ||
      amountCents <= 0
    )
      continue;
    const token = ALLOWED_SAC_ASSETS[live.stellarNetwork][currency === 'USD' ? 'USDC' : 'EURC'];
    if (
      asset !== token.asset ||
      String(BigInt(amountCents) * 10n ** BigInt(token.decimals - 2)) !== amountMinor ||
      !live.balances.some(
        (b) =>
          b.network === wallet.stellarNetwork &&
          b.assetCode === asset &&
          b.currency === currency &&
          b.availableCents >= amountCents
      ) ||
      amounts.some((a) => a.amountCents === amountCents && a.currency === currency)
    )
      continue;
    amounts.push({ currency, amountCents });
    if (amounts.length === 3) break;
  }
  return amounts;
}

async function savedContactById(ctx: ToolExecutorContext, id: string, ambiguous: boolean) {
  if (ambiguous)
    throw new ToolExecutionError(
      'Choose a saved contact or an explicit destination.',
      400,
      'RECIPIENT_AMBIGUOUS'
    );
  const [saved, other] = (await paymentContacts(ctx)).filter((row) => row.id === id);
  const phone = normalizePaymentPhone(saved?.phone);
  if (!saved || other || !phone)
    throw new ToolExecutionError(
      'Choose a current contact from your wallet.',
      404,
      'CONTACT_NOT_FOUND'
    );
  return { phone, name: saved.name };
}

interface SavedPerson {
  readonly name: string;
  readonly phone?: string;
  readonly address?: string;
}

async function savedPeople(
  ctx: ToolExecutorContext,
  profile: PersonalWalletProfile | null,
  asked: string
): Promise<SavedPerson[]> {
  const contacts = ctx.capabilities?.paymentContacts
    ? await ctx.capabilities.paymentContacts(await connectedOwner(ctx))
    : [];
  return [
    ...contacts.flatMap((item) => {
      const phone = normalizePaymentPhone(item.phone);
      return phone && nameFits(asked, item.name) ? [{ name: item.name, phone }] : [];
    }),
    ...(profile?.contacts ?? []).flatMap((item) =>
      item.stellarAddress && nameFits(asked, item.alias + ' ' + item.displayName)
        ? [{ name: item.displayName, address: item.stellarAddress }]
        : []
    ),
  ];
}

function whichPerson(people: readonly SavedPerson[]) {
  const names = people
    .slice(0, 10)
    .map(
      ({ name, phone, address }) => `${scrubPii(name)} (ending ${(phone ?? address)?.slice(-4)})`
    );
  return new ToolExecutionError(
    `Several saved people have this name: ${names.join(', ')}${people.length > 10 ? ' and more' : ''}. Ask which one. Then use the full name, or the contactId from contacts.`,
    400,
    'RECIPIENT_AMBIGUOUS'
  );
}

async function paymentOwner(ctx: ToolExecutorContext, signsTransfer = true) {
  const wallet = await connectedOwner(ctx);
  if (
    signsTransfer &&
    ctx.capabilities?.canSubmitStellar &&
    !ctx.capabilities.canSubmitStellar(wallet)
  )
    throw new ToolExecutionError(
      'Transfers are unavailable for this wallet.',
      503,
      'PROVIDER_NOT_CONFIGURED'
    );
  if (!ctx.capabilities?.createApprovalElicitation)
    throw new ToolExecutionError(
      'The approval service is unavailable.',
      503,
      'APPROVAL_UNAVAILABLE'
    );
  return wallet;
}

async function presentApproval(
  ctx: ToolExecutorContext,
  approval: PendingApprovalRecord,
  sessionKind: WalletApprovalSessionKind
) {
  try {
    const elicitation = await ctx.capabilities?.createApprovalElicitation?.({
      approval,
      sessionKind,
      locale: ctx.locale,
    });
    if (!elicitation)
      throw new ToolExecutionError(
        'The authorization could not be prepared.',
        503,
        'APPROVAL_UNAVAILABLE'
      );
    ctx.onApprovalStaged?.(approval);
    return { approval, elicitation };
  } catch (error) {
    await ctx.store.decideApproval({
      approvalId: approval.id,
      workspaceId: ctx.workspaceId,
      actorUserId: ctx.actorId,
      decision: 'cancelled',
    });
    if (approval.actionType === 'wallet.merchant_refund')
      await releaseMerchantRefund(ctx.store, approval, ctx.now?.() ?? new Date());
    if (isToolExecutionError(error)) throw error;
    throw new ToolExecutionError(
      'The approval service is unavailable.',
      503,
      'APPROVAL_UNAVAILABLE'
    );
  }
}

async function stageWalletAction(
  ctx: ToolExecutorContext,
  sessionKind: WalletApprovalSessionKind,
  action: Pick<
    PendingApprovalRecord,
    'actionType' | 'summary' | 'amountCents' | 'currency' | 'payload'
  >
) {
  const approval = await ctx.store.stageApproval({
    ...action,
    workspaceId: ctx.workspaceId,
    createdByUserId: ctx.actorId,
    sourceChannel: ctx.channel,
    now: ctx.now?.(),
  });
  return presentApproval(ctx, approval, sessionKind);
}

/** A model never gives a photographed bill its total. It can only repeat what the photo says. */
function billToSplit(
  ctx: ToolExecutorContext,
  { amountCents, currency, memo }: z.infer<typeof splitInput>,
  ownPhone: string
): Bill {
  const title = memo?.slice(0, 80).trim() || null;
  const spoken = amountCents && {
    title,
    currency: currency ?? null,
    items: [{ id: 'all', name: title ?? 'Total', quantity: 1, cents: amountCents }],
    taxCents: 0,
    tipCents: 0,
    feesCents: 0,
    discountCents: 0,
    totalCents: amountCents,
    balanced: true,
  };
  const read = ctx.scannedBill ?? spoken;
  if (!read) throw new ToolExecutionError('Ask for the total of the bill.', 400, 'AMOUNT_REQUIRED');
  const { balanced, ...lines } = read;
  const total = (lines.totalCents / 100).toFixed(2) + (lines.currency ? ' ' + lines.currency : '');
  if (!balanced)
    throw new ToolExecutionError(
      `The photo was misread, because its lines do not add up to ${total}. Ask what the total is.`,
      422,
      'BILL_UNCLEAR'
    );
  if (
    (amountCents && amountCents !== lines.totalCents) ||
    (currency && lines.currency && currency !== lines.currency)
  )
    throw new ToolExecutionError(
      `The bill in the photo says ${total}. Ask which total to split.`,
      409,
      'AMOUNT_MISMATCH'
    );
  const named = lines.currency ?? currency ?? (paysInDollars(ownPhone) ? 'USD' : null);
  if (!named)
    throw new ToolExecutionError(
      'Ask whether the bill is in US dollars or euros.',
      400,
      'CURRENCY_REQUIRED'
    );
  if (named !== 'USD' && named !== 'EUR')
    throw new ToolExecutionError(
      'Only bills in US dollars or euros can be split.',
      400,
      'UNSUPPORTED_CURRENCY'
    );
  return { ...lines, title: lines.title ?? title, currency: named };
}

/** Everyone has to be one saved person or a number. Nobody is asked for money because of a guess. */
async function guestsToAsk(ctx: ToolExecutorContext, asked: readonly string[], ownPhone: string) {
  const contacts = await paymentContacts(ctx);
  const unknown: string[] = [];
  const guests = asked.flatMap((who) => {
    const number = normalizePaymentPhone(who);
    const saved = contacts.flatMap(({ id, name, phone: written }) => {
      const phone = normalizePaymentPhone(written);
      const isMeant = id === who || (number ? phone === number : nameFits(who, name));
      return phone && isMeant ? [{ name: name.slice(0, 80).trim(), phone }] : [];
    });
    if (saved.length > 1) throw whichPerson(saved);
    if (saved.length) return saved;
    if (number) return [{ name: '•• ' + number.slice(-2), phone: number }];
    unknown.push(who);
    return [];
  });
  if (unknown.length)
    throw new ToolExecutionError(
      `Nobody is saved as ${unknown.join(' or ')}. Ask for the WhatsApp number with country code.`,
      400,
      'RECIPIENT_REQUIRED'
    );
  const phones = new Set(guests.map(({ phone }) => phone));
  if (phones.has(ownPhone))
    throw new ToolExecutionError(
      'The owner already has a part. Name only the other people.',
      400,
      'SELF_PAYMENT'
    );
  if (phones.size < guests.length)
    throw new ToolExecutionError(
      'One person was named twice. Ask who shares the bill.',
      400,
      'RECIPIENT_AMBIGUOUS'
    );
  return guests;
}

async function prepareSplit(ctx: ToolExecutorContext, details: z.infer<typeof splitInput>) {
  const wallet = await paymentOwner(ctx, false);
  const phone = normalizePaymentPhone(wallet.whatsappUserId ?? undefined);
  if (!phone)
    throw new ToolExecutionError('Connect your wallet to continue.', 403, 'WALLET_NOT_LINKED');
  if (!details.people.length)
    throw new ToolExecutionError('Ask who else shares the bill.', 400, 'RECIPIENT_REQUIRED');
  const bill = billToSplit(ctx, details, phone);
  const guests = await guestsToAsk(ctx, details.people, phone);
  const split: PreparedSplit = {
    id: 'sp_' + crypto.randomUUID(),
    hostSeatId: 'st_' + crypto.randomUUID(),
    bill,
    guests: guests.map((guest) => ({ seatId: 'st_' + crypto.randomUUID(), ...guest })),
  };
  const parts = partsOf(split);
  if (parts.guests.some(({ cents }) => cents === 0))
    throw new ToolExecutionError(
      'The total is too small for this many people.',
      422,
      'INVALID_AMOUNT'
    );
  return stageWalletAction(ctx, 'payment_request', {
    actionType: 'wallet.split_bill',
    summary: `Split ${formatMoneyAmount(bill.totalCents, bill.currency)} · ${guests.map(({ name }) => name).join(', ')}`,
    amountCents: parts.askedCents,
    currency: bill.currency,
    payload: { split },
  });
}

async function savingsVaults(
  ctx: ToolExecutorContext,
  wallet: CustomerWalletRecord
): Promise<WalletSavings> {
  if (!ctx.capabilities?.resolveSavings) return { vaults: [], unavailableSavings: [] };
  const savings = await ctx.capabilities.resolveSavings(wallet);
  if (!ctx.capabilities.createApprovalElicitation || !ctx.capabilities.canSubmitStellar?.(wallet))
    return { ...savings, vaults: [] };
  return savings;
}

async function walletTools(ctx: ToolExecutorContext, network?: StellarNetwork) {
  const wallet = await connectedOwner(ctx);
  if (network && network !== wallet.stellarNetwork)
    throw new ToolExecutionError('Select your wallet network.', 409, 'WALLET_NETWORK_MISMATCH');
  const now = (ctx.now?.() ?? new Date()).toISOString();
  const [swapPairs, savings, limits, rows, links, config] = await Promise.all([
    ctx.capabilities?.createApprovalElicitation && ctx.capabilities.canSubmitStellar?.(wallet)
      ? ctx.capabilities.swapPairs?.(wallet)
      : undefined,
    savingsVaults(ctx, wallet),
    ctx.capabilities?.walletSettings?.(wallet),
    ctx.store.listFxRateAlerts({ customerId: wallet.customerId }),
    ctx.store.listClaimablePaymentLinks(wallet.customerId, undefined, now),
    ctx.capabilities?.resolveFxAlerts?.(wallet),
  ]);
  const alertPairs = config?.pairs ?? [];
  const alerts = await fxAlertViews(wallet, rows, alertPairs);
  const ownLinks = links.filter(
    (link) => link.senderCustomerId === wallet.customerId && link.workspaceId === wallet.workspaceId
  );
  const paymentLinks = ownLinks
    .filter((row) => row.kind === 'claimable_link')
    .map((row) => paymentLinkView(row, now));
  const requests = ownLinks
    .filter(
      (row) =>
        row.workspaceId === wallet.workspaceId &&
        row.kind === 'payment_request' &&
        row.status === 'open' &&
        row.expiresAt > now
    )
    .map(({ id, amountCents, currency, expiresAt }) => ({ id, amountCents, currency, expiresAt }));
  return {
    swapPairs: swapPairs ?? [],
    ...savings,
    alertPairs,
    alerts,
    paymentLinks,
    requests,
    ...(limits ? { limits } : {}),
  };
}

async function prepareCheckout(ctx: ToolExecutorContext, details: z.infer<typeof checkoutInput>) {
  const wallet = await paymentOwner(ctx);
  const now = (ctx.now?.() ?? new Date()).toISOString();
  if (details.action === 'pay_request') {
    const link = await ctx.store.getClaimablePaymentLink(details.requestId);
    if (
      !link ||
      link.kind !== 'payment_request' ||
      link.status !== 'open' ||
      link.expiresAt <= now ||
      link.senderCustomerId === wallet.customerId ||
      (link.recipientHint &&
        (!normalizePaymentPhone(link.recipientHint) ||
          normalizePaymentPhone(link.recipientHint) !==
            normalizePaymentPhone(wallet.whatsappUserId ?? undefined)))
    ) {
      throw new ToolExecutionError(
        'This payment request is unavailable.',
        409,
        'REQUEST_UNAVAILABLE'
      );
    }
    return stageWalletAction(ctx, 'payment_request', {
      actionType: 'wallet.pay_request',
      summary: 'Pay request · ' + formatMoneyAmount(link.amountCents, link.currency),
      amountCents: link.amountCents,
      currency: link.currency,
      payload: { requestId: link.id },
    });
  }
  const charge = details.paymentCode
    ? await ctx.store.getActiveMerchantChargeByCode(details.paymentCode, now)
    : details.chargeId
      ? await ctx.store.getMerchantCharge(details.chargeId)
      : null;
  if (
    !charge ||
    charge.metadata['network'] !== wallet.stellarNetwork ||
    charge.merchantCustomerId === wallet.customerId ||
    resolveEffectiveChargeState(charge, new Date(now)).effectiveStatus !== 'open'
  ) {
    throw new ToolExecutionError('This checkout is unavailable.', 409, 'CHARGE_UNAVAILABLE');
  }
  const amountCents = charge.fixedAmount ? charge.amountCents : details.amountCents;
  if (!amountCents) throw new ToolExecutionError('Enter a payment amount.', 400, 'INVALID_AMOUNT');
  if (details.amountCents && details.amountCents !== amountCents)
    throw new ToolExecutionError('The amount differs from the checkout.', 409, 'AMOUNT_MISMATCH');
  return stageWalletAction(ctx, 'transfer', {
    actionType: 'wallet.pay_charge',
    summary: 'Pay merchant · ' + formatMoneyAmount(amountCents, charge.currency),
    amountCents,
    currency: charge.currency,
    payload: { chargeId: charge.id },
  });
}

async function linkedRampWallet(ctx: ToolExecutorContext) {
  const wallet = await lookupCustomerWalletForContext(ctx);
  if (!wallet?.stellarDeployed || !isSep24Wallet(wallet.stellarAddress))
    throw new ToolExecutionError('Connect your wallet to continue.', 400, 'WALLET_NOT_LINKED');
  const network = wallet.stellarNetwork;
  if (
    (network !== 'stellar-mainnet' && network !== 'stellar-testnet') ||
    (ctx.stellarNetwork && ctx.stellarNetwork !== network)
  )
    throw new ToolExecutionError(
      'This wallet network is unavailable.',
      409,
      'ANCHOR_NETWORK_MISMATCH'
    );
  return {
    customerId: wallet.customerId,
    workspaceId: wallet.workspaceId,
    network: network as StellarNetwork,
    walletAddress: wallet.stellarAddress,
    wallet,
  };
}

function rampView(session: AnchorSessionRecord, now: Date) {
  const { id, anchorDomain, kind, status, amountCents, assetCode, externalTxId, expiresAt } =
    session;
  const interactiveUrl =
    Date.parse(expiresAt) > now.getTime() && status === 'interactive_ready'
      ? session.interactiveUrl
      : null;
  return {
    id,
    anchorDomain,
    providerName: session.network ? anchorDisplayName(session.network, anchorDomain) : anchorDomain,
    kind,
    status,
    assetCode,
    amountCents,
    externalTxId,
    interactiveUrl,
    expiresAt,
  };
}

async function launchRamp(
  ctx: ToolExecutorContext,
  owner: Awaited<ReturnType<typeof linkedRampWallet>>,
  request: {
    kind: 'deposit' | 'withdraw';
    amount: string;
    anchorDomain?: string;
    assetCode: 'USDC' | 'EURC';
  }
) {
  const { customerId, workspaceId, network } = owner;
  const { activeLang: lang } = await resolveProfileAndLang(ctx);
  const { anchorDomain, assetCode, kind, amount } = request;
  const input = { customerId, workspaceId, network, lang, kind, amount };
  const moneyGram = !anchorDomain || isMoneyGramAnchorDomain(network, anchorDomain);
  let session: AnchorSessionRecord;
  if (moneyGram) {
    if (assetCode !== 'USDC')
      throw new ToolExecutionError('MoneyGram requires USD.', 400, 'INVALID_AMOUNT');
    if (ctx.capabilities?.contractLoginUrl) {
      const base = ctx.capabilities.contractLoginUrl(owner.wallet, kind);
      const cents = parsePositiveDecimalCents(amount);
      if (!base || !cents)
        throw new ProviderNotConfiguredError('MONEYGRAM', ['MONEYGRAM_CLIENT_DOMAIN_SECRET']);
      const url = new URL(base);
      url.hash = 'moneygram?' + new URLSearchParams({ kind, amountCents: String(cents) });
      return {
        ok: true as const,
        mode: 'login' as const,
        status: 'authentication_required' as const,
        kind,
        network,
        assetCode,
        amountCents: cents,
        interactiveUrl: url.href,
      };
    }
    if (!ctx.capabilities?.startMoneyGramRamp)
      throw new ProviderNotConfiguredError('MONEYGRAM', ['RAMP_AUTH_URL']);
    session = await ctx.capabilities.startMoneyGramRamp(input);
  } else {
    if (!ctx.capabilities?.startSep24Ramp)
      throw new ProviderNotConfiguredError('SEP24', ['RAMP_AUTH_URL']);
    session = await ctx.capabilities.startSep24Ramp({ ...input, anchorDomain, assetCode });
  }
  if (
    !ownsAnchorSession(owner, session) ||
    session.kind !== kind ||
    session.assetCode !== assetCode ||
    session.amountCents !== parsePositiveDecimalCents(amount) ||
    (moneyGram
      ? !isMoneyGramAnchorDomain(network, session.anchorDomain)
      : session.anchorDomain !== anchorDomain)
  ) {
    throw new ToolExecutionError(
      'The payment provider did not confirm this request.',
      502,
      'ANCHOR_BINDING_MISMATCH'
    );
  }
  await ctx.store.recordAuditEvent({
    workspaceId,
    actorUserId: ctx.actorId,
    category: 'wallet',
    action: moneyGram ? 'wallet.start_moneygram_ramp' : 'wallet.stage_anchor_cashout',
    targetType: 'anchor_session',
    targetId: session.id,
    metadata: {
      network,
      kind,
      anchorDomain: session.anchorDomain,
      amountCents: session.amountCents,
      status: session.status,
      channel: ctx.channel,
    },
  });
  return session;
}

export const CANONICAL_TOOL_HANDLERS: Readonly<Record<string, CanonicalToolHandler>> = {
  async 'wallet.treasury_read'(ctx, args) {
    await requireTreasuryOperator(ctx);
    const rawAction = asOptionalString(args['action']) ?? 'status';
    if (rawAction !== 'status' && rawAction !== 'quote' && rawAction !== 'track') {
      throw new ToolExecutionError(
        `Unsupported treasury read action "${rawAction}". Expected "status", "quote", or "track".`,
        400,
        'INVALID_ARGS'
      );
    }

    const nowIso = (ctx.now ? ctx.now() : new Date()).toISOString();

    if (rawAction === 'status') {
      const rawRail = asOptionalString(args['rail']);
      let railFilter: TreasuryBridgeRailDb | undefined;
      if (rawRail !== undefined) {
        if (!isTreasuryBridgeRail(rawRail)) {
          throw new ToolExecutionError(
            `Unsupported rail filter "${rawRail}".`,
            400,
            'INVALID_ARGS'
          );
        }
        railFilter = rawRail;
      }

      const rawStatus = asOptionalString(args['status']);
      let statusFilter: TreasuryTransferStatusDb | undefined;
      if (rawStatus !== undefined) {
        if (!isTreasuryTransferStatus(rawStatus)) {
          throw new ToolExecutionError(
            `Unsupported status filter "${rawStatus}".`,
            400,
            'INVALID_ARGS'
          );
        }
        statusFilter = rawStatus;
      }

      const limit = asOptionalInteger(args['limit'], 10, 1, 50);
      const [policy, transfers] = await Promise.all([
        ctx.store.getTreasuryPolicy(ctx.workspaceId),
        ctx.store.listTreasuryTransfers(ctx.workspaceId, {
          ...(railFilter ? { rail: railFilter } : {}),
          ...(statusFilter ? { status: statusFilter } : {}),
          limit,
        }),
      ]);

      const environment: 'testnet' | 'mainnet' =
        policy?.environment ??
        (getDefaultStellarNetwork(ctx) === 'stellar-mainnet' ? 'mainnet' : 'testnet');

      const dailySpentUsdCents = policy ? effectiveTreasuryDailySpentUsdCents(policy, nowIso) : 0;
      const weeklySpentUsdCents = policy ? effectiveTreasuryWeeklySpentUsdCents(policy, nowIso) : 0;
      const usage = {
        dailySpentUsdCents,
        dailyRemainingUsdCents: policy
          ? Math.max(0, policy.maxDailyVolumeUsdCents - dailySpentUsdCents)
          : 0,
        weeklySpentUsdCents,
        weeklyRemainingUsdCents: policy
          ? Math.max(0, policy.maxWeeklyVolumeUsdCents - weeklySpentUsdCents)
          : 0,
      };

      const railReadiness = ctx.capabilities?.resolveTreasuryRailReadiness
        ? await ctx.capabilities.resolveTreasuryRailReadiness({
            workspaceId: ctx.workspaceId,
            environment,
          })
        : resolveDefaultTreasuryRailReadiness(ctx, environment);

      const policyView = policy ? formatTreasuryPolicyResponse(policy) : null;
      const recentTransfers = transfers.map(formatTreasuryTransferSummary);
      const uiSpec = buildTreasuryStatusUiSpec({
        policy: policyView,
        usage,
        railReadiness,
        recentTransfers,
        environment,
      });
      const whatsappCard = formatTreasuryWhatsAppCard({
        kind: 'status',
        policy: policyView,
        usage,
        railReadiness,
        recentTransfers,
        environment,
      });

      return {
        action: 'status',
        configured: policy !== null,
        environment,
        policy: policyView,
        usage,
        railReadiness,
        recentTransfers,
        uiSpec,
        whatsappCard,
        _meta: {
          ui: {
            resourceUri: TREASURY_PLAN_UI_RESOURCE_URI,
          },
        },
      };
    }

    if (rawAction === 'quote') {
      const route = parseTreasuryRouteArgs(args, true);
      const sourceChain = route.sourceChain!;
      const destinationChain = route.destinationChain!;
      const asset = route.asset!;
      const destinationAddress = route.destinationAddress!;

      const policy = await ctx.store.getTreasuryPolicy(ctx.workspaceId);
      const selection = selectTreasuryBridgeRail({
        sourceChain,
        destinationChain,
        asset,
        ...(route.mode ? { mode: route.mode } : {}),
        ...(route.preferredRail ? { preferredRail: route.preferredRail } : {}),
        ...(policy ? { policy: storePolicyToCorePolicy(policy) } : {}),
      });
      if (!selection.ok) {
        throw new ToolExecutionError(
          selection.reason,
          statusForTreasuryDenialCode(selection.code),
          selection.code
        );
      }

      if (!ctx.capabilities?.quoteTreasuryTransfer) {
        throw new ProviderNotConfiguredError(
          'TREASURY_BRIDGE_RAILS',
          ['STELLAR_SOROBAN_RPC_URL', 'IRIS_API_BASE_URL'],
          'Live cross-chain treasury bridge quoting is not configured in this runtime.'
        );
      }

      const delegated = await ctx.capabilities.quoteTreasuryTransfer({
        workspaceId: ctx.workspaceId,
        actorId: ctx.actorId,
        sourceChain,
        destinationChain,
        asset,
        ...(route.amountMinor !== undefined ? { amountMinor: route.amountMinor } : {}),
        ...(route.amountUsdCents !== undefined ? { amountUsdCents: route.amountUsdCents } : {}),
        destinationAddress,
        ...(route.preferredRail !== undefined ? { preferredRail: route.preferredRail } : {}),
        ...(route.mode !== undefined ? { mode: route.mode } : {}),
        ...(route.itsTokenId !== undefined ? { itsTokenId: route.itsTokenId } : {}),
        ...(route.finalityPreference !== undefined
          ? { finalityPreference: route.finalityPreference }
          : {}),
      });

      const rawQuote =
        typeof delegated['quote'] === 'object' && delegated['quote'] !== null
          ? (delegated['quote'] as Record<string, unknown>)
          : delegated;
      const selectedRailCandidate = asOptionalString(rawQuote['selectedRail']);
      const selectedRail: TreasuryBridgeRail =
        selectedRailCandidate && isTreasuryBridgeRail(selectedRailCandidate)
          ? selectedRailCandidate
          : selection.rail;
      const quoteModeCandidate = asOptionalString(rawQuote['mode']);
      const quoteMode: TreasuryTransferMode =
        quoteModeCandidate && isTreasuryTransferMode(quoteModeCandidate)
          ? quoteModeCandidate
          : selection.mode;
      const rawPolicyDecision =
        typeof rawQuote['policyDecision'] === 'object' && rawQuote['policyDecision'] !== null
          ? (rawQuote['policyDecision'] as {
              readonly allowed?: boolean;
              readonly code?: string;
              readonly reasons?: readonly string[];
            })
          : null;

      const quoteUiInput = {
        executionAvailable: rawQuote['executionAvailable'] === true,
        ...(asOptionalString(rawQuote['quoteId'])
          ? { quoteId: asOptionalString(rawQuote['quoteId']) }
          : {}),
        selectedRail,
        mode: quoteMode,
        sourceChain,
        destinationChain,
        asset,
        ...((asOptionalString(rawQuote['amountMinor']) ?? route.amountMinor)
          ? { amountMinor: asOptionalString(rawQuote['amountMinor']) ?? route.amountMinor }
          : {}),
        amountUsdCents:
          typeof rawQuote['amountUsdCents'] === 'number'
            ? rawQuote['amountUsdCents']
            : (route.amountUsdCents ?? null),
        bridgeFeeUsdCents:
          typeof rawQuote['bridgeFeeUsdCents'] === 'number' ? rawQuote['bridgeFeeUsdCents'] : null,
        nativeGasFeeStroopsOrWei: asOptionalString(rawQuote['nativeGasFeeStroopsOrWei']) ?? null,
        estimatedSeconds:
          typeof rawQuote['estimatedSeconds'] === 'number' ? rawQuote['estimatedSeconds'] : null,
        expiresAt: asOptionalString(rawQuote['expiresAt']) ?? null,
        ...(rawPolicyDecision && typeof rawPolicyDecision.allowed === 'boolean'
          ? {
              policyDecision: {
                allowed: rawPolicyDecision.allowed,
                ...(rawPolicyDecision.code ? { code: rawPolicyDecision.code } : {}),
                ...(Array.isArray(rawPolicyDecision.reasons)
                  ? { reasons: rawPolicyDecision.reasons.map(String) }
                  : {}),
              },
            }
          : {}),
        warnings: Array.isArray(rawQuote['warnings'])
          ? rawQuote['warnings'].map(String)
          : selection.warnings,
      };

      return {
        ...delegated,
        action: 'quote',
        selectedRail,
        warnings: quoteUiInput.warnings,
        uiSpec: delegated['uiSpec'] ?? buildTreasuryQuoteUiSpec(quoteUiInput),
        whatsappCard:
          delegated['whatsappCard'] ??
          formatTreasuryWhatsAppCard({ kind: 'quote', quote: quoteUiInput }),
        _meta: delegated['_meta'] ?? {
          ui: {
            resourceUri: TREASURY_PLAN_UI_RESOURCE_URI,
          },
        },
      };
    }

    const transferId = asOptionalString(args['transferId']);
    const sourceTxHash = asOptionalString(args['sourceTxHash']);
    if (!transferId && !sourceTxHash) {
      throw new ToolExecutionError(
        'Provide either "transferId" or "sourceTxHash" to track a treasury transfer.',
        400,
        'INVALID_ARGS'
      );
    }

    if (ctx.capabilities?.trackTreasuryTransfer) {
      const delegated = await ctx.capabilities.trackTreasuryTransfer({
        workspaceId: ctx.workspaceId,
        ...(transferId ? { transferId } : {}),
        ...(sourceTxHash ? { sourceTxHash } : {}),
      });
      const rawTransfer =
        typeof delegated['transfer'] === 'object' && delegated['transfer'] !== null
          ? (delegated['transfer'] as Record<string, unknown>)
          : null;
      const trackRailCandidate = rawTransfer ? asOptionalString(rawTransfer['rail']) : undefined;
      const trackView =
        rawTransfer && trackRailCandidate && isTreasuryBridgeRail(trackRailCandidate)
          ? {
              id:
                asOptionalString(rawTransfer['id']) ??
                asOptionalString(rawTransfer['transferId']) ??
                transferId ??
                'transfer',
              rail: trackRailCandidate,
              status: asOptionalString(rawTransfer['status']) ?? 'source_submitted',
              sourceChain: asOptionalString(rawTransfer['sourceChain']) ?? 'stellar-testnet',
              destinationChain: asOptionalString(rawTransfer['destinationChain']) ?? 'arc-testnet',
              asset: asOptionalString(rawTransfer['asset']) ?? 'USDC',
              amountMinor: asOptionalString(rawTransfer['amountMinor']) ?? '0',
              sourceTxHash: asOptionalString(rawTransfer['sourceTxHash']) ?? null,
              destinationTxHash: asOptionalString(rawTransfer['destinationTxHash']) ?? null,
              explorerUrl: asOptionalString(rawTransfer['explorerUrl']) ?? null,
            }
          : null;

      return {
        ...delegated,
        action: 'track',
        liveTrackingAvailable: delegated['liveTrackingAvailable'] ?? true,
        ...(delegated['uiSpec']
          ? {}
          : trackView
            ? {
                uiSpec: buildTreasuryTrackUiSpec({
                  transfer: trackView,
                  liveTrackingAvailable: true,
                }),
              }
            : {}),
        ...(delegated['whatsappCard']
          ? {}
          : trackView
            ? {
                whatsappCard: formatTreasuryWhatsAppCard({
                  kind: 'track',
                  transfer: trackView,
                  liveTrackingAvailable: true,
                }),
              }
            : {}),
        _meta: delegated['_meta'] ?? {
          ui: {
            resourceUri: TREASURY_PLAN_UI_RESOURCE_URI,
          },
        },
      };
    }

    let found: TreasuryTransferStoreRecord | null = null;
    if (transferId) {
      const record = await ctx.store.getTreasuryTransfer(transferId);
      if (record && record.workspaceId === ctx.workspaceId) {
        found = record;
      }
    } else if (sourceTxHash) {
      const normalizedNeedle = sourceTxHash.toLowerCase();
      const all = await ctx.store.listTreasuryTransfers(ctx.workspaceId, { limit: 200 });
      found =
        all.find(
          (item) =>
            item.sourceTxHash !== null &&
            (item.sourceTxHash === sourceTxHash ||
              item.sourceTxHash.toLowerCase() === normalizedNeedle)
        ) ?? null;
    }

    if (!found) {
      throw new ToolExecutionError(
        'Treasury transfer not found in workspace ledger.',
        404,
        'TREASURY_TRANSFER_NOT_FOUND'
      );
    }

    const summary = formatTreasuryTransferSummary(found);
    return {
      action: 'track',
      liveTrackingAvailable: false,
      transfer: summary,
      uiSpec: buildTreasuryTrackUiSpec({ transfer: summary, liveTrackingAvailable: false }),
      whatsappCard: formatTreasuryWhatsAppCard({
        kind: 'track',
        transfer: summary,
        liveTrackingAvailable: false,
      }),
      _meta: {
        ui: {
          resourceUri: TREASURY_PLAN_UI_RESOURCE_URI,
        },
      },
    };
  },

  async 'wallet.stage_treasury'(ctx, args) {
    await requireTreasuryOperator(ctx);
    const rawAction = asRequiredString(args['action'], 'action');
    if (rawAction !== 'transfer' && rawAction !== 'policy' && rawAction !== 'kill_switch') {
      throw new ToolExecutionError(
        `Unsupported treasury action "${rawAction}". Expected "transfer", "policy", or "kill_switch".`,
        400,
        'INVALID_ARGS'
      );
    }

    const nowIso = (ctx.now ? ctx.now() : new Date()).toISOString();
    const customerId = getCustomerId(ctx);
    const defaultEnv: 'testnet' | 'mainnet' =
      getDefaultStellarNetwork(ctx) === 'stellar-mainnet' ? 'mainnet' : 'testnet';

    if (rawAction === 'kill_switch') {
      const updated = await ctx.store.engageTreasuryKillSwitch({
        workspaceId: ctx.workspaceId,
        actorId: ctx.actorId,
        environment: defaultEnv,
        nowIso,
      });

      await ctx.store.recordAuditEvent({
        workspaceId: ctx.workspaceId,
        actorUserId: ctx.actorId,
        category: 'treasury',
        action: 'treasury.kill_switch_engaged',
        targetType: 'treasury_policy',
        targetId: ctx.workspaceId,
        metadata: {
          policyVersion: updated.policyVersion,
          environment: updated.environment,
          hadExistingPolicy: updated.policyVersion > 1,
          channel: ctx.channel,
        },
      });

      const policyView = formatTreasuryPolicyResponse(updated);
      const dailySpentUsdCents = effectiveTreasuryDailySpentUsdCents(updated, nowIso);
      const weeklySpentUsdCents = effectiveTreasuryWeeklySpentUsdCents(updated, nowIso);
      const railReadiness = resolveDefaultTreasuryRailReadiness(ctx, updated.environment);

      return {
        action: 'kill_switch',
        mode: 'kill_switch_engaged',
        killSwitchEngaged: true,
        policy: policyView,
        uiSpec: buildTreasuryStatusUiSpec({
          policy: policyView,
          usage: {
            dailySpentUsdCents,
            dailyRemainingUsdCents: Math.max(
              0,
              updated.maxDailyVolumeUsdCents - dailySpentUsdCents
            ),
            weeklySpentUsdCents,
            weeklyRemainingUsdCents: Math.max(
              0,
              updated.maxWeeklyVolumeUsdCents - weeklySpentUsdCents
            ),
          },
          railReadiness,
          recentTransfers: [],
        }),
        whatsappCard: formatTreasuryWhatsAppCard({ kind: 'kill_switch', policy: policyView }),
      };
    }

    if (rawAction === 'policy') {
      const patch = parseTreasuryPolicyPatch(args);
      if (Object.keys(patch).length === 0) {
        throw new ToolExecutionError(
          'Provide at least one treasury policy field to update.',
          400,
          'INVALID_ARGS'
        );
      }

      const locale = asOptionalString(args['locale']);
      if (ctx.capabilities?.stageTreasuryPolicy) {
        const delegated = await ctx.capabilities.stageTreasuryPolicy({
          workspaceId: ctx.workspaceId,
          actorId: ctx.actorId,
          patch: patch as Record<string, unknown>,
          ...(locale ? { locale } : {}),
        });
        if (isPendingApprovalCandidate(delegated['approval'])) {
          ctx.onApprovalStaged?.(delegated['approval']);
        }
        return {
          ...delegated,
          action: 'policy',
        };
      }

      const current = await ctx.store.getTreasuryPolicy(ctx.workspaceId);
      const mergedEnv = patch.environment ?? current?.environment ?? defaultEnv;
      const mergedEnabled = patch.enabled ?? current?.enabled ?? true;
      const mergedKillSwitch = patch.killSwitchEngaged ?? current?.killSwitchEngaged ?? false;
      const mergedRails: readonly TreasuryBridgeRail[] =
        patch.allowedRails ??
        (current ? current.allowedRails.filter(isTreasuryBridgeRail) : ['cctp']);
      const mergedChains: readonly TreasuryChainId[] =
        patch.allowedChains ?? (current ? current.allowedChains.filter(isTreasuryChainId) : []);
      const mergedAssets: readonly TreasuryAssetSymbol[] =
        patch.allowedAssets ??
        (current ? current.allowedAssets.filter(isTreasuryAssetSymbol) : ['USDC']);
      const mergedDestinations: readonly string[] =
        patch.allowedDestinationAddresses ?? (current ? [...current.allowedDestinations] : []);
      const mergedOwnOnly =
        patch.requireOwnTreasuryDestination ?? current?.requireOwnTreasuryDestination ?? true;
      const mergedSingle =
        patch.maxSingleTransferUsdCents ?? current?.maxSingleTransferUsdCents ?? 0;
      const mergedDaily = patch.maxDailyVolumeUsdCents ?? current?.maxDailyVolumeUsdCents ?? 0;
      const mergedWeekly = patch.maxWeeklyVolumeUsdCents ?? current?.maxWeeklyVolumeUsdCents ?? 0;
      const mergedSlippage = patch.maxSlippageBps ?? current?.maxSlippageBps ?? 50;
      const mergedBridgeFee = patch.maxBridgeFeeUsdCents ?? current?.maxBridgeFeeUsdCents ?? 500;
      const mergedGas = patch.maxNativeGasStroops ?? current?.maxNativeGasStroops ?? '50000000';
      const mergedCooldown = patch.cooldownSeconds ?? current?.cooldownSeconds ?? 0;
      const mergedMinDvns = patch.minLayerZeroDvnCount ?? current?.minLayerzeroDvnCount ?? 2;
      const mergedRequiredDvns =
        patch.requiredLayerZeroDvns ?? (current ? [...current.requiredLayerzeroDvns] : []);
      const mergedItsTokenIds =
        patch.allowedAxelarItsTokenIds ?? (current ? [...current.allowedAxelarItsTokenIds] : []);

      const currentAsCore = current ? storePolicyToCorePolicy(current) : null;
      const proposedAsCore: TreasuryPolicyConfig = {
        workspaceId: ctx.workspaceId,
        environment: mergedEnv,
        enabled: mergedEnabled,
        killSwitchEngaged: mergedKillSwitch,
        allowedRails: mergedRails,
        allowedChains: mergedChains,
        allowedAssets: mergedAssets,
        allowedDestinationAddresses: mergedDestinations,
        requireOwnTreasuryDestination: mergedOwnOnly,
        maxSingleTransferUsdCents: mergedSingle,
        maxDailyVolumeUsdCents: mergedDaily,
        maxWeeklyVolumeUsdCents: mergedWeekly,
        maxSlippageBps: mergedSlippage,
        maxBridgeFeeUsdCents: mergedBridgeFee,
        maxNativeGasStroops: mergedGas,
        cooldownSeconds: mergedCooldown,
        minLayerZeroDvnCount: mergedMinDvns,
        requiredLayerZeroDvns: mergedRequiredDvns,
        allowedAxelarItsTokenIds: mergedItsTokenIds,
      };

      const loosening = isPolicyLooseningChange(currentAsCore, proposedAsCore);
      const explicitFreeze = patch.killSwitchEngaged === true || patch.enabled === false;

      if (!loosening && explicitFreeze) {
        const updated = await ctx.store.upsertTreasuryPolicy({
          workspaceId: ctx.workspaceId,
          expectedPolicyVersion: current?.policyVersion ?? 0,
          customerId: current?.customerId ?? customerId,
          enabled: mergedEnabled,
          killSwitchEngaged: mergedKillSwitch,
          environment: mergedEnv,
          allowedRails: mergedRails,
          allowedChains: mergedChains,
          allowedAssets: mergedAssets,
          allowedDestinations: mergedDestinations,
          requireOwnTreasuryDestination: mergedOwnOnly,
          maxSingleTransferUsdCents: mergedSingle,
          maxDailyVolumeUsdCents: mergedDaily,
          maxWeeklyVolumeUsdCents: mergedWeekly,
          maxSlippageBps: mergedSlippage,
          maxBridgeFeeUsdCents: mergedBridgeFee,
          maxNativeGasStroops: mergedGas,
          minLayerzeroDvnCount: mergedMinDvns,
          requiredLayerzeroDvns: mergedRequiredDvns,
          allowedAxelarItsTokenIds: mergedItsTokenIds,
          cooldownSeconds: mergedCooldown,
          updatedByUserId: ctx.actorId,
          updatedByApprovalId: null,
          updatedAt: nowIso,
        });
        if (!updated) {
          throw new ToolExecutionError(
            'The treasury policy changed. Review it before trying again.',
            409,
            'TREASURY_POLICY_CHANGED'
          );
        }

        await ctx.store.recordAuditEvent({
          workspaceId: ctx.workspaceId,
          actorUserId: ctx.actorId,
          category: 'treasury',
          action: mergedKillSwitch ? 'treasury.kill_switch_engaged' : 'treasury.policy_frozen',
          targetType: 'treasury_policy',
          targetId: ctx.workspaceId,
          metadata: {
            policyVersion: updated.policyVersion,
            enabled: updated.enabled,
            killSwitchEngaged: updated.killSwitchEngaged,
            channel: ctx.channel,
          },
        });

        const policyView = formatTreasuryPolicyResponse(updated);
        const dailySpentUsdCents = effectiveTreasuryDailySpentUsdCents(updated, nowIso);
        const weeklySpentUsdCents = effectiveTreasuryWeeklySpentUsdCents(updated, nowIso);

        return {
          action: 'policy',
          mode: 'kill_switch_engaged',
          killSwitchEngaged: updated.killSwitchEngaged,
          enabled: updated.enabled,
          policy: policyView,
          uiSpec: buildTreasuryStatusUiSpec({
            policy: policyView,
            usage: {
              dailySpentUsdCents,
              dailyRemainingUsdCents: Math.max(
                0,
                updated.maxDailyVolumeUsdCents - dailySpentUsdCents
              ),
              weeklySpentUsdCents,
              weeklyRemainingUsdCents: Math.max(
                0,
                updated.maxWeeklyVolumeUsdCents - weeklySpentUsdCents
              ),
            },
            railReadiness: resolveDefaultTreasuryRailReadiness(ctx, updated.environment),
            recentTransfers: [],
          }),
          whatsappCard: formatTreasuryWhatsAppCard({
            kind: updated.killSwitchEngaged ? 'kill_switch' : 'policy_frozen',
            policy: policyView,
          }),
        };
      }

      const summary =
        asOptionalString(args['summary']) ??
        `Update cross-chain treasury policy (${mergedEnv}, daily cap ${formatMoneyAmount(mergedDaily, 'USD')}, single cap ${formatMoneyAmount(mergedSingle, 'USD')})`;

      const approval = await ctx.store.stageApproval({
        now: ctx.now?.(),
        workspaceId: ctx.workspaceId,
        createdByUserId: ctx.actorId,
        actionType: 'wallet.update_treasury_policy',
        summary,
        amountCents: mergedDaily,
        currency: 'USD',
        payload: {
          workspaceId: ctx.workspaceId,
          customerId: current?.customerId ?? customerId,
          currentPolicyVersion: current?.policyVersion ?? 0,
          isLooseningChange: loosening,
          proposedPolicy: proposedAsCore,
        },
        sourceChannel: ctx.channel,
      });
      ctx.onApprovalStaged?.(approval);

      const elicitation = ctx.capabilities?.createApprovalElicitation
        ? await ctx.capabilities.createApprovalElicitation({
            approval,
            sessionKind: 'policy_update',
            recipientDisplayName: 'Workspace Treasury Policy',
            bankDisplayName: `${mergedEnv.toUpperCase()} Spending Guardrails`,
            destinationCity: mergedRails.join(', ') || 'none',
            prepared: {
              workspaceId: ctx.workspaceId,
              isLooseningChange: loosening,
              proposedPolicy: proposedAsCore,
            },
            ...(locale ? { locale } : {}),
          })
        : undefined;

      await ctx.store.recordAuditEvent({
        workspaceId: ctx.workspaceId,
        actorUserId: ctx.actorId,
        category: 'treasury',
        action: 'treasury.policy_update_staged',
        targetType: 'pending_approval',
        targetId: approval.id,
        metadata: {
          isLooseningChange: loosening,
          environment: mergedEnv,
          maxDailyVolumeUsdCents: mergedDaily,
          channel: ctx.channel,
        },
      });

      const policyChanges = buildTreasuryPolicyChangeRows(currentAsCore, proposedAsCore);
      const amountDisplay = formatMoneyAmount(mergedDaily, 'USD');
      const uiSpec = buildTreasuryApprovalUiSpec({
        approvalId: approval.id,
        actionType: approval.actionType,
        summary: approval.summary,
        amountDisplay,
        sourceChannel: approval.sourceChannel,
        status: approval.status,
        killSwitchEngaged: mergedKillSwitch,
        policyChanges,
      });
      const whatsappCard = formatTreasuryWhatsAppCard({
        kind: 'approval',
        approvalId: approval.id,
        actionType: approval.actionType,
        summary: approval.summary,
        amountDisplay,
      });

      return {
        action: 'policy',
        mode: 'approval_staged',
        killSwitchEngaged: Boolean(mergedKillSwitch),
        isLooseningChange: loosening,
        proposedPolicy: proposedAsCore,
        approval,
        requiresPasskey: true,
        ...(elicitation ? { elicitation } : {}),
        uiSpec,
        whatsappCard,
        _meta: {
          ui: {
            resourceUri: 'ui://pasillo/approval-preview',
          },
        },
      };
    }

    const currentPolicy = await ctx.store.getTreasuryPolicy(ctx.workspaceId);
    if (currentPolicy?.killSwitchEngaged) {
      throw new ToolExecutionError(
        'Cross-chain treasury kill switch is engaged; all transfers are frozen.',
        403,
        'DENY_KILL_SWITCH_ENGAGED'
      );
    }
    if (currentPolicy && !currentPolicy.enabled) {
      throw new ToolExecutionError(
        'Cross-chain treasury policy is disabled.',
        403,
        'DENY_POLICY_DISABLED'
      );
    }

    const hasPartialRouteArgs =
      args['sourceChain'] !== undefined ||
      args['destinationChain'] !== undefined ||
      args['asset'] !== undefined;

    let preselectedRail: TreasuryBridgeRail | undefined;
    let preselectedWarnings: readonly string[] = [];

    if (hasPartialRouteArgs) {
      const partialRoute = parseTreasuryRouteArgs(args, false);
      if (partialRoute.sourceChain && partialRoute.destinationChain && partialRoute.asset) {
        const selection = selectTreasuryBridgeRail({
          sourceChain: partialRoute.sourceChain,
          destinationChain: partialRoute.destinationChain,
          asset: partialRoute.asset,
          ...(partialRoute.mode ? { mode: partialRoute.mode } : {}),
          ...(partialRoute.preferredRail ? { preferredRail: partialRoute.preferredRail } : {}),
          ...(currentPolicy ? { policy: storePolicyToCorePolicy(currentPolicy) } : {}),
        });
        if (!selection.ok) {
          throw new ToolExecutionError(
            selection.reason,
            statusForTreasuryDenialCode(selection.code),
            selection.code
          );
        }
        preselectedRail = selection.rail;
        preselectedWarnings = selection.warnings;
      }
    }

    if (!ctx.capabilities?.stageTreasuryTransfer) {
      throw new ProviderNotConfiguredError(
        'TREASURY_BRIDGE_RAILS',
        ['STELLAR_SOROBAN_RPC_URL', 'IRIS_API_BASE_URL'],
        'Live cross-chain treasury bridge staging is not configured in this runtime.'
      );
    }

    const idempotencyKey = asRequiredString(args['idempotencyKey'], 'idempotencyKey');
    const route = parseTreasuryRouteArgs(args, true);
    const sourceChain = route.sourceChain!;
    const destinationChain = route.destinationChain!;
    const asset = route.asset!;
    const destinationAddress = route.destinationAddress!;
    const summary = asOptionalString(args['summary']);
    const locale = asOptionalString(args['locale']);

    if (!preselectedRail) {
      const selection = selectTreasuryBridgeRail({
        sourceChain,
        destinationChain,
        asset,
        ...(route.mode ? { mode: route.mode } : {}),
        ...(route.preferredRail ? { preferredRail: route.preferredRail } : {}),
        ...(currentPolicy ? { policy: storePolicyToCorePolicy(currentPolicy) } : {}),
      });
      if (!selection.ok) {
        throw new ToolExecutionError(
          selection.reason,
          statusForTreasuryDenialCode(selection.code),
          selection.code
        );
      }
      preselectedRail = selection.rail;
      preselectedWarnings = selection.warnings;
    }

    const delegated = await ctx.capabilities.stageTreasuryTransfer({
      workspaceId: ctx.workspaceId,
      actorId: ctx.actorId,
      idempotencyKey,
      sourceChain,
      destinationChain,
      asset,
      ...(route.amountMinor !== undefined ? { amountMinor: route.amountMinor } : {}),
      ...(route.amountUsdCents !== undefined ? { amountUsdCents: route.amountUsdCents } : {}),
      destinationAddress,
      ...(route.preferredRail !== undefined ? { preferredRail: route.preferredRail } : {}),
      ...(route.mode !== undefined ? { mode: route.mode } : {}),
      ...(route.itsTokenId !== undefined ? { itsTokenId: route.itsTokenId } : {}),
      ...(route.finalityPreference !== undefined
        ? { finalityPreference: route.finalityPreference }
        : {}),
      ...(summary !== undefined ? { summary } : {}),
      ...(locale !== undefined ? { locale } : {}),
    });

    const stagedApproval = isPendingApprovalCandidate(delegated['approval'])
      ? delegated['approval']
      : null;
    if (stagedApproval) {
      ctx.onApprovalStaged?.(stagedApproval);
    }

    const railCandidate = asOptionalString(delegated['rail']);
    const finalRail: TreasuryBridgeRail =
      railCandidate && isTreasuryBridgeRail(railCandidate) ? railCandidate : preselectedRail;
    const amountDisplay = stagedApproval
      ? formatMoneyAmount(stagedApproval.amountCents, stagedApproval.currency)
      : route.amountUsdCents !== undefined
        ? formatMoneyAmount(route.amountUsdCents, 'USD')
        : `${route.amountMinor ?? '0'} ${asset}`;

    return {
      ...delegated,
      action: 'transfer',
      rail: finalRail,
      requiresPasskey: true,
      uiSpec:
        delegated['uiSpec'] ??
        (stagedApproval
          ? buildTreasuryApprovalUiSpec({
              approvalId: stagedApproval.id,
              actionType: stagedApproval.actionType,
              summary: stagedApproval.summary,
              amountDisplay,
              sourceChannel: stagedApproval.sourceChannel,
              status: stagedApproval.status,
              rail: finalRail,
              sourceChain,
              destinationChain,
              asset,
              ...(asOptionalString(delegated['transferId'])
                ? { transferId: asOptionalString(delegated['transferId']) }
                : {}),
              warnings: preselectedWarnings,
            })
          : undefined),
      whatsappCard:
        delegated['whatsappCard'] ??
        (stagedApproval
          ? formatTreasuryWhatsAppCard({
              kind: 'approval',
              approvalId: stagedApproval.id,
              actionType: stagedApproval.actionType,
              summary: stagedApproval.summary,
              amountDisplay,
              rail: finalRail,
              sourceChain,
              destinationChain,
              asset,
              warnings: preselectedWarnings,
            })
          : undefined),
      _meta: delegated['_meta'] ?? {
        ui: {
          resourceUri: 'ui://pasillo/approval-preview',
        },
      },
    };
  },

  async 'whatsapp.get_summary'(ctx, args) {
    const personal = ctx.scope === 'personal';
    const [workspace, threads, allItems, pending, wallet] = await Promise.all([
      ctx.store.getWorkspace(ctx.workspaceId),
      ctx.store.listChannelIdentities(ctx.workspaceId),
      ctx.store.listOpsItems(ctx.workspaceId),
      ctx.store.listPendingApprovals(ctx.workspaceId, 'pending'),
      personal ? lookupCustomerWalletForContext(ctx) : undefined,
    ]);
    if (!workspace)
      throw new ToolExecutionError('Workspace not found.', 404, 'WORKSPACE_NOT_FOUND');
    const visible = (owner: string) =>
      !personal || owner === getCustomerId(ctx) || owner === wallet?.customerId;
    const items = allItems.filter((item) => visible(item.createdByUserId));
    const pendingApprovalsCount = pending.filter((item) => visible(item.createdByUserId)).length;
    const linkedWhatsAppCount = threads.filter(
      (thread) => visible(thread.userId) || thread.externalUserId === wallet?.whatsappUserId
    ).length;
    const invalid = () =>
      new ToolExecutionError(
        'Unable to total the recorded amounts.',
        422,
        'INVALID_OPERATION_TOTAL'
      );
    const workspaceCurrency = normalizeOperationCurrency(workspace.currency);
    if (!workspaceCurrency) throw invalid();
    const totals = new Map<string, { currency: string; count: number; totalAmountCents: number }>();
    for (const item of items) {
      const code = normalizeOperationCurrency(item.currency);
      if (!code || !Number.isSafeInteger(item.amountCents)) throw invalid();
      const row = totals.get(code) ?? { currency: code, count: 0, totalAmountCents: 0 };
      row.count++;
      row.totalAmountCents += item.amountCents;
      if (!Number.isSafeInteger(row.totalAmountCents)) throw invalid();
      totals.set(code, row);
    }
    const byCurrency = [...totals.values()];
    byCurrency.sort((a, b) => a.currency.localeCompare(b.currency));
    const mixedCurrencies = byCurrency.length > 1;
    const currency = mixedCurrencies ? null : (byCurrency[0]?.currency ?? workspaceCurrency);
    const totalAmountCents = mixedCurrencies ? null : (byCurrency[0]?.totalAmountCents ?? 0);
    const { messages, locale } = getLocaleBundle(
      ctx.locale ?? asOptionalString(args['locale']),
      'en'
    );
    const amounts = byCurrency.length
      ? byCurrency
      : [{ currency: workspaceCurrency, totalAmountCents: 0 }];
    const uiSpec = {
      version: '1.0',
      blocks: [
        {
          type: 'MetricGrid',
          title: messages.web.ledgerTitle,
          items: [
            ...amounts.map((row) => {
              const rendered = getCachedDecimalFormatter('en-US').format(
                row.totalAmountCents / 100
              );
              if (Number(rendered.replace(/[,.]/g, '')) !== row.totalAmountCents) throw invalid();
              return {
                label: row.currency,
                value: formatLocaleMoney(row.totalAmountCents, row.currency, locale),
              };
            }),
            { label: messages.web.pendingQueue, value: String(pendingApprovalsCount) },
          ],
        },
      ],
    } satisfies UiSpec;
    return {
      workspaceId: ctx.workspaceId,
      workspaceName: workspace.name,
      workspaceCurrency,
      mixedCurrencies,
      byCurrency,
      locale,
      uiSpec,
      currency,
      linkedWhatsAppCount,
      itemCount: items.length,
      openCount: items.filter((item) => item.status === 'open').length,
      draftCount: items.filter((item) => item.status === 'draft').length,
      pendingApprovalsCount,
      totalAmountCents,
      formattedTotal:
        currency && totalAmountCents !== null
          ? formatMoneyAmount(totalAmountCents, currency)
          : null,
    };
  },

  async 'whatsapp.get_wallet'(ctx, args) {
    if (args['view'] === 'open') {
      const { section } = parseWalletArgs(
        z.strictObject({ view: z.literal('open'), section: z.enum(WALLET_SECTIONS) }),
        args
      );
      if (ctx.scope !== 'personal' && ctx.channel !== 'web')
        throw new ToolExecutionError('Use your personal wallet.', 403, 'FORBIDDEN');
      await connectedOwner(ctx);
      const origin = ctx.capabilities?.walletOrigin;
      if (!origin)
        throw new ToolExecutionError('The wallet is unavailable.', 503, 'WALLET_UNAVAILABLE');
      return { view: 'open', section, walletUrl: new URL('/wallet/?view=' + section, origin).href };
    }
    if (args['view'] === 'contacts') {
      const { query } = parseWalletArgs(
        z.strictObject({
          view: z.literal('contacts'),
          query: z.string().trim().min(1).max(100).optional(),
        }),
        args
      );
      return paymentContactChoices(ctx, query);
    }
    const { view, network: requestedNetwork } = parseWalletArgs(
      z.strictObject({
        view: z.enum(['overview', 'tools']).optional(),
        network: z.enum(['stellar-testnet', 'stellar-mainnet']).optional(),
      }),
      args
    );
    if (view === 'tools') return walletTools(ctx, requestedNetwork);
    const live = await resolveBalancesForContext(ctx, requestedNetwork);
    requireAvailableBalances(live);
    if (!live.walletLinked || !live.wallet) {
      return {
        available: false,
        wallet: null,
        balances: [],
        accounts: [],
        savingsBalanceCents: 0,
        unquotedCurrencies: [],
        totalDisplayUsdCents: 0,
      };
    }
    const value = await readWalletBalanceContext(live, ctx.capabilities?.fetchLiveFxRate);
    const arcAddress = deployedArcAddress(live.wallet);
    return {
      available: true,
      wallet: {
        customerId: live.wallet.customerId,
        stellarAddress: live.wallet.stellarAddress,
        ...(arcAddress ? { arcAddress, arcDeployed: true } : {}),
        deployed: live.wallet.stellarDeployed,
        network: live.stellarNetwork,
        ...(live.stellarExplorerUrl ? { explorerUrl: live.stellarExplorerUrl } : {}),
        ...(arcAddress && live.arcExplorerUrl ? { arcExplorerUrl: live.arcExplorerUrl } : {}),
      },
      balances: live.currencies.map((entry) => ({
        currency: entry.currency,
        availableCents: entry.availableCents,
      })),
      accounts: value.accounts,
      savingsBalanceCents: value.savingsVaultsUsdCents,
      unquotedCurrencies: value.unquotedCurrencies,
      totalDisplayUsdCents: value.totalNetWorthUsdCents,
    };
  },

  async 'whatsapp.stage_transfer'(ctx, args) {
    if (args['action'] === 'deposit' || args['action'] === 'withdraw') {
      const { action, vaultId, amountCents } = parseWalletArgs(
        z.strictObject({
          action: z.enum(['deposit', 'withdraw']),
          vaultId: walletId,
          amountCents: fiatAmount.amountCents,
        }),
        args
      );
      const wallet = await paymentOwner(ctx);
      const vault = (await savingsVaults(ctx, wallet)).vaults.find((item) => item.id === vaultId);
      if (!vault)
        throw new ToolExecutionError(
          'This savings vault is unavailable.',
          503,
          'PROVIDER_NOT_CONFIGURED'
        );
      if (action === 'withdraw' && amountCents > vault.balanceCents)
        throw new ToolExecutionError(
          'The amount exceeds your savings balance.',
          422,
          'INSUFFICIENT_BALANCE'
        );
      return stageWalletAction(ctx, action === 'deposit' ? 'yield_deposit' : 'yield_withdraw', {
        actionType: 'wallet.yield_' + action,
        summary: vault.name,
        currency: vault.currency,
        amountCents,
        payload: { vaultId, amountCents },
      });
    }
    if (args['action'] === 'cancel_request') {
      const { requestId } = parseWalletArgs(
        z.strictObject({ action: z.literal('cancel_request'), requestId: walletId }),
        args
      );
      const owner = await connectedOwner(ctx);
      const row = await ctx.store.getClaimablePaymentLink(requestId);
      if (
        !row ||
        row.workspaceId !== owner.workspaceId ||
        row.senderCustomerId !== owner.customerId ||
        row.kind !== 'payment_request' ||
        row.status !== 'open' ||
        row.expiresAt <= (ctx.now?.() ?? new Date()).toISOString() ||
        !(await ctx.store.updateClaimablePaymentLinkStatus(requestId, {
          expectedStatus: 'open',
          status: 'cancelled',
        }))
      ) {
        throw new ToolExecutionError(
          'This payment request is unavailable.',
          409,
          'REQUEST_UNAVAILABLE'
        );
      }
      return { request: { id: requestId, status: 'cancelled' } };
    }
    if (args['action'] === 'pay_charge' || args['action'] === 'pay_request')
      return prepareCheckout(ctx, parseWalletArgs(checkoutInput, args));
    if (args['action'] === 'split') return prepareSplit(ctx, parseWalletArgs(splitInput, args));
    if (args['action'] === 'request' || args['action'] === 'link') {
      const data = parseWalletArgs(requestInput, args);
      const request = data.action === 'request';
      const selected = data.contactId
        ? await savedContactById(ctx, data.contactId, !!data.recipientWaId)
        : undefined;
      const recipient = selected?.phone ?? data.recipientWaId;
      const payer = await paymentOwner(ctx, !request);
      if (
        recipient &&
        normalizePaymentPhone(payer.whatsappUserId ?? undefined) ===
          normalizePaymentPhone(recipient)
      )
        throw new ToolExecutionError('Choose a different recipient.', 400, 'SELF_PAYMENT');
      const currency = selectedCurrency(ctx, data.currency);
      const summary =
        (request ? 'Request ' : 'Send by link ') + formatMoneyAmount(data.amountCents, currency);
      return stageWalletAction(ctx, request ? 'payment_request' : 'claimable_link', {
        actionType: request ? 'wallet.payment_request' : 'wallet.claimable_payment_link',
        summary,
        currency,
        amountCents: data.amountCents,
        payload: {
          ...(data.delegationId ? { preparationId: data.delegationId } : {}),
          ...(recipient ? { [request ? 'payerWaId' : 'recipientPhone']: recipient } : {}),
          ...(data.memo ? { note: data.memo } : {}),
        },
      });
    }
    const data = parseWalletArgs(sendInput, args);
    const { amountCents, memo } = data;
    const selected = data.contactId
      ? await savedContactById(
          ctx,
          data.contactId,
          !!(
            data.recipientWaId ||
            data.counterparty ||
            data.destinationAddress ||
            data.handle ||
            data.recipientDisplayName
          )
        )
      : undefined;
    const rawCounterparty =
      selected?.phone ??
      data.counterparty ??
      data.recipientWaId ??
      data.destinationAddress ??
      data.handle ??
      data.recipientDisplayName;
    if (!rawCounterparty)
      throw new ToolExecutionError('Choose a recipient.', 400, 'RECIPIENT_REQUIRED');
    const { profile, activeLang } = await resolveProfileAndLang(ctx);
    const transferCurrency = selectedCurrency(ctx, data.currency);
    const asset = transferCurrency === 'EUR' ? 'EURC' : 'USDC';
    if (data.asset && asset !== data.asset)
      throw new ToolExecutionError(
        'The currency does not match the selected asset.',
        400,
        'UNSUPPORTED_CURRENCY'
      );
    const asPhone = normalizePaymentPhone(rawCounterparty);
    let phone = normalizePaymentPhone(data.recipientWaId) ?? asPhone;
    const asAddress = isSep24Recipient(rawCounterparty) ? rawCounterparty : undefined;
    const rawRecipientAddress = data.destinationAddress ?? asAddress;
    const asHandle = isStellarHandle(rawCounterparty) ? rawCounterparty : undefined;
    const rawHandle = data.handle ?? asHandle;
    if (
      (phone && phone !== asPhone && asPhone) ||
      (asAddress && asAddress !== rawRecipientAddress) ||
      (asHandle && asHandle !== rawHandle) ||
      (rawRecipientAddress && !isSep24Recipient(rawRecipientAddress)) ||
      (rawHandle && !isStellarHandle(rawHandle)) ||
      [phone, rawRecipientAddress, rawHandle].filter(Boolean).length > 1
    ) {
      throw new ToolExecutionError('Choose one recipient.', 400, 'RECIPIENT_AMBIGUOUS');
    }
    const named = !asPhone && !asAddress && !asHandle;
    const label = data.recipientDisplayName;
    const names = named && label ? [rawCounterparty, label] : [label ?? rawCounterparty];
    const asked = names.find((name) => names.every((other) => nameFits(other, name)));
    if (!asked) throw new ToolExecutionError('Choose one recipient.', 400, 'RECIPIENT_AMBIGUOUS');
    let person: SavedPerson | undefined = selected;
    if (named || label) {
      const people = await savedPeople(ctx, profile, asked);
      if (phone || rawRecipientAddress || rawHandle) {
        const sameName = normalizeMatchToken(asked);
        person = people.find((item) => item.phone && item.phone === phone);
        if (
          !person &&
          people.some((item) => item.phone && normalizeMatchToken(item.name) === sameName)
        )
          throw new ToolExecutionError(
            'The saved contact does not match this destination.',
            409,
            'CONTACT_MISMATCH'
          );
      } else {
        if (people.length > 1) throw whichPerson(people);
        person = people[0];
        phone = person?.phone;
      }
    }
    const defaultNetwork = getDefaultStellarNetwork(ctx);
    const network = data.network ?? defaultNetwork;
    const transferEndpoints = resolveScopedStellarEndpoints({
      network,
      defaultNetwork,
      sorobanRpcUrl: ctx.sorobanRpcUrl,
      horizonUrl: ctx.horizonUrl,
    });
    const screening = await screenStellarCounterparty({
      profile,
      address: rawRecipientAddress,
      handle: rawHandle,
      counterparty: person?.name ?? asked,
      amountCents,
      currency: transferCurrency,
      memo: [memo, rawCounterparty, label].filter(Boolean).join(' '),
      locale: activeLang,
      network,
      runRavenWhenNoAddress: false,
      ...transferEndpoints,
      ravenProvider: resolveContextRavenProvider(ctx),
      ravenToken: ctx.ravenToken,
      fetchImpl: ctx.fetchImpl,
    });

    const matchedContact = screening.matchedContact;
    if (screening.blocked) {
      await ctx.store.recordAuditEvent({
        workspaceId: ctx.workspaceId,
        actorUserId: ctx.actorId,
        category: 'security',
        action: 'whatsapp.stage_transfer.blocked_by_personal_policy',
        targetType: 'personal_policy',
        targetId: ctx.personalWalletStore?.userId ?? getCustomerId(ctx),
        metadata: {
          channel: ctx.channel,
          amountCents,
          warningCount: screening.securityWarnings.length,
        },
      });
      return {
        blocked: true,
        reason: 'personal_security_policy',
        warnings: screening.securityWarnings,
      };
    }

    const savedAddress = person ? undefined : matchedContact?.stellarAddress;
    if (
      savedAddress &&
      (phone || (screening.resolvedAddress && savedAddress !== screening.resolvedAddress))
    ) {
      throw new ToolExecutionError(
        'The saved contact does not match this destination.',
        409,
        'CONTACT_MISMATCH'
      );
    }
    const recipientAddress = screening.resolvedAddress ?? person?.address;
    if (!phone && (!recipientAddress || !isSep24Recipient(recipientAddress))) {
      throw new ToolExecutionError(
        'Look for this name in contacts, or ask for the recipient’s WhatsApp number with country code or wallet.',
        400,
        'RECIPIENT_REQUIRED'
      );
    }
    const wallet = await paymentOwner(ctx);
    if (
      (data.network && wallet.stellarNetwork !== network) ||
      (ctx.stellarNetwork && wallet.stellarNetwork !== ctx.stellarNetwork)
    ) {
      throw new ToolExecutionError(
        'The recipient is on another network.',
        409,
        'WALLET_NETWORK_MISMATCH'
      );
    }
    if (
      recipientAddress === wallet.stellarAddress ||
      (phone && phone === normalizePaymentPhone(wallet.whatsappUserId ?? undefined))
    ) {
      throw new ToolExecutionError('Choose a different recipient.', 400, 'SELF_PAYMENT');
    }
    const recipientDisplayName =
      person?.name ?? (phone ? '••••' + phone.slice(-4) : matchedContact?.displayName);
    const staged = await stageWalletAction(ctx, 'transfer', {
      actionType: 'whatsapp.execute_transfer',
      amountCents,
      currency: transferCurrency,
      summary:
        'Send ' +
        formatMoneyAmount(amountCents, transferCurrency) +
        (recipientDisplayName ? ' · ' + recipientDisplayName : ''),
      payload: {
        kind: 'whatsapp_stellar_transfer',
        ...(data.delegationId ? { preparationId: data.delegationId } : {}),
        asset,
        network: wallet.stellarNetwork,
        ...(phone ? { recipientPhone: phone } : { recipientAddress }),
        ...(recipientDisplayName ? { recipientDisplayName } : {}),
        ...(memo ? { note: memo } : {}),
        ...(screening.handle ? { handle: screening.handle } : {}),
        ...(screening.securityWarnings.length
          ? { securityWarnings: screening.securityWarnings }
          : {}),
        riskLevel: screening.riskLevel,
      },
    });

    await ctx.store.recordAuditEvent({
      workspaceId: ctx.workspaceId,
      actorUserId: ctx.actorId,
      category: 'approval',
      action: 'whatsapp.stage_transfer',
      targetType: 'pending_approval',
      targetId: staged.approval.id,
      metadata: {
        channel: ctx.channel,
        amountCents,
        currency: transferCurrency,
        riskLevel: screening.riskLevel,
        warningCount: screening.securityWarnings.length,
      },
    });

    return {
      ...staged,
      ...(matchedContact
        ? {
            familiarContact: {
              displayName: matchedContact.displayName,
              trust: matchedContact.trust,
            },
          }
        : {}),
      ...(screening.handleChange ? { handleChange: screening.handleChange } : {}),
      ...(screening.securityWarnings.length
        ? {
            unfamiliarRecipient: screening.personalSecurity?.unfamiliarRecipient ?? false,
            securityWarnings: screening.securityWarnings,
          }
        : {}),
    };
  },

  async 'whatsapp.stage_fx_convert'(ctx, args) {
    if (args['action'] === 'cancel_alert') {
      const { id } = parseWalletArgs(
        z.strictObject({ action: z.literal('cancel_alert'), id: walletId }),
        args
      );
      const wallet = await connectedOwner(ctx);
      const saved = await cancelFxAlert(ctx.store, wallet, id, ctx.now?.() ?? new Date());
      if (!saved)
        throw new ToolExecutionError('This alert is unavailable.', 409, 'ALERT_UNAVAILABLE');
      return { alert: { id, status: saved.status } };
    }
    if (args['action'] === 'alert') {
      const { fromCurrency, toCurrency, rateMicros, direction } = parseWalletArgs(rateAlert, args);
      const wallet = await connectedOwner(ctx);
      const config = await ctx.capabilities?.resolveFxAlerts?.(wallet);
      if (!config || !config.pairs.length || !wallet.whatsappUserId)
        throw new ToolExecutionError(
          'Rate alerts are unavailable.',
          503,
          'PROVIDER_NOT_CONFIGURED'
        );
      if (!supportsAlertPair(config.pairs, { fromCurrency, toCurrency }))
        throw new ToolExecutionError('Choose a supported alert pair.', 400, 'UNSUPPORTED_PAIR');
      const url = new URL(config.manageUrl);
      url.hash =
        'alert?' +
        new URLSearchParams({
          fromCurrency,
          toCurrency,
          direction,
          rateMicros: String(rateMicros),
        });
      return {
        alert: {
          status: 'confirmation_required',
          reviewUrl: url.href,
          fromCurrency,
          toCurrency,
          direction,
          rateMicros,
        },
      };
    }
    const { fromCurrency, toCurrency, toAsset, amountCents, delegationId } = parseWalletArgs(
      swapRequest,
      args
    );
    if (fromCurrency !== 'USD' || fromCurrency === toCurrency)
      throw new ToolExecutionError('Choose a supported conversion pair.', 400, 'UNSUPPORTED_PAIR');
    const wallet = await paymentOwner(ctx);
    const pairs = await ctx.capabilities?.swapPairs?.(wallet);
    const selected = pairs?.find(
      (pair) =>
        pair.fromCurrency === fromCurrency &&
        pair.toCurrency === toCurrency &&
        (toAsset === undefined || pair.toAsset === toAsset)
    );
    if (!selected) {
      throw new ToolExecutionError(
        'This currency pair is unavailable.',
        503,
        'PROVIDER_NOT_CONFIGURED'
      );
    }
    const staged = await stageWalletAction(ctx, 'cctp_convert', {
      actionType: 'multicurrency_fx_convert',
      summary:
        'Convert ' +
        formatMoneyAmount(amountCents, fromCurrency) +
        ' to ' +
        toCurrency +
        ' · ' +
        selected.issuer,
      amountCents,
      currency: fromCurrency,
      payload: {
        kind: 'multicurrency_fx_convert',
        fromCurrency,
        toCurrency,
        toAsset: selected.toAsset,
        amountCents,
        ...(delegationId ? { preparationId: delegationId } : {}),
      },
    });
    await ctx.store.recordAuditEvent({
      workspaceId: ctx.workspaceId,
      actorUserId: ctx.actorId,
      category: 'approval',
      action: 'whatsapp.stage_fx_convert',
      targetType: 'pending_approval',
      targetId: staged.approval.id,
      metadata: { channel: ctx.channel, amountCents, fromCurrency, toCurrency },
    });
    return staged;
  },

  async 'whatsapp.stage_outbound'(ctx, args) {
    const recipientWaId = asRequiredString(args['recipientWaId'], 'recipientWaId');
    const body = asRequiredString(args['body'], 'body');
    if (!ctx.capabilities?.stageWhatsAppMessage) {
      throw new ToolExecutionError(
        'WhatsApp delivery is unavailable.',
        503,
        'PROVIDER_NOT_CONFIGURED'
      );
    }
    const result = await ctx.capabilities.stageWhatsAppMessage({
      recipientWaId,
      body,
      locale: ctx.locale,
    });
    ctx.onApprovalStaged?.(result.approval);
    return result;
  },

  async 'wallet.get_fiat_balance'(ctx, args) {
    const requested = args['primaryCurrency'];
    if (
      requested !== undefined &&
      (typeof requested !== 'string' || !/^[A-Z]{3}$/.test(requested))
    ) {
      throw new ToolExecutionError('Expected a three-letter currency code.', 400, 'INVALID_ARGS');
    }
    const live = await resolveBalancesForContext(ctx);
    requireAvailableBalances(live);
    const primaryCurrency =
      requested ?? live.currencies.find((row) => row.availableCents > 0)?.currency ?? 'USD';
    if (!live.walletLinked) {
      return {
        walletLinked: false,
        primaryCurrency,
        totalAvailableCents: 0,
        mainAccountAvailableCents: 0,
        accounts: [],
        savingsBalanceCents: 0,
        currencies: [],
        updatedAt: live.updatedAt,
      };
    }
    const selected = live.currencies.find((entry) => entry.currency === primaryCurrency);
    if (!selected && !live.supportedCurrencies?.includes(primaryCurrency)) {
      throw new ToolExecutionError(
        'Currency is not supported by this wallet.',
        400,
        'INVALID_ARGS'
      );
    }
    const totalAvailableCents = selected?.availableCents ?? 0;
    const value = await readWalletBalanceContext(live);
    return {
      walletLinked: true,
      primaryCurrency,
      totalAvailableCents,
      accounts: value.accounts,
      mainAccountAvailableCents:
        value.accounts.find((row) => row.account === 'primary' && row.currency === primaryCurrency)
          ?.availableCents ?? 0,
      savingsBalanceCents: value.savingsVaultsUsdCents,
      currencies: live.currencies,
      updatedAt: live.updatedAt,
    };
  },

  async 'wallet.quote_remittance'(ctx, args) {
    const sendAmountCents = args['sendAmountCents'];
    const sendCurrency = args['sendCurrency'] ?? 'USD';
    if (
      typeof sendAmountCents !== 'number' ||
      !Number.isSafeInteger(sendAmountCents) ||
      sendAmountCents < 100 ||
      sendAmountCents > 500_000
    ) {
      throw new ToolExecutionError('Expected 100 to 500000 whole cents.', 400, 'INVALID_AMOUNT');
    }
    if (
      (sendCurrency !== 'USD' && sendCurrency !== 'EUR') ||
      Object.keys(args).some(
        (key) =>
          ![
            'sendAmountCents',
            'sendCurrency',
            'payoutMethod',
            'corridor',
            'receiveCountry',
          ].includes(key)
      )
    ) {
      throw new ToolExecutionError('Invalid cash estimate request.', 400, 'INVALID_ARGS');
    }
    const corridor = asOptionalString(args['corridor'])?.toUpperCase();
    const destinationCountry = resolveDestinationCountry(
      corridor,
      asOptionalString(args['receiveCountry'])
    );
    if (
      (args['corridor'] !== undefined && !corridor) ||
      (args['receiveCountry'] !== undefined && !asOptionalString(args['receiveCountry'])) ||
      (corridor &&
        (corridor.slice(3) !== destinationCountry ||
          !(sendCurrency === 'EUR' ? /^EU-[A-Z]{2}$/ : /^(US-[A-Z]{2}|EC-EC)$/).test(corridor)))
    ) {
      throw new ToolExecutionError('Invalid funding currency or destination.', 400, 'INVALID_ARGS');
    }
    if (
      (args['payoutMethod'] !== undefined && args['payoutMethod'] !== 'cash_pickup') ||
      !ctx.capabilities?.quoteRemittance
    ) {
      throw new ProviderNotConfiguredError('MONEYGRAM', ['MONEYGRAM_CASH_COUNTRIES']);
    }
    const quote = await ctx.capabilities.quoteRemittance({
      sendAmountCents,
      sendCurrency,
      destinationCountry,
      deliveryRail: 'cash_pickup',
      ...(corridor ? { corridor } : {}),
    });
    const uiSpec = ctx.capabilities?.buildUiSpec?.({
      kind: 'quote_card',
      quoteId: quote.quoteId,
      corridor: quote.corridor,
      deliveryRail: quote.deliveryRail,
      sendDisplay: formatMoneyAmount(quote.sendAmountCents, quote.sendCurrency),
      feeDisplay: formatMoneyAmount(quote.feeCents, quote.feeCurrency),
      fxRateDisplay: `1 ${quote.sendCurrency} = ${quote.fxRate} ${quote.receiveCurrency}`,
      receiveDisplay: formatMoneyAmount(quote.receiveAmountCents, quote.receiveCurrency),
      expiresAt: quote.expiresAt,
    });

    return {
      ...quote,
      ...(uiSpec !== undefined ? { uiSpec } : {}),
    };
  },

  async 'wallet.prepare_remittance'(ctx, args) {
    const anchorSessionId = asOptionalString(args['anchorSessionId']);
    if (
      !anchorSessionId ||
      Object.keys(args).some(
        (key) => !['anchorSessionId', 'sendAmountCents', 'sendCurrency'].includes(key)
      )
    ) {
      throw new ProviderNotConfiguredError(
        'EXTERNAL_PAYOUT',
        [],
        'A transfer to a bank or third party is unavailable. A cash withdrawal requires a confirmed provider session for your own wallet.'
      );
    }
    const result = await CANONICAL_TOOL_HANDLERS['wallet.stage_anchor_cashout']!(ctx, {
      anchorSessionId,
      amountCents: args['sendAmountCents'],
      currency: args['sendCurrency'],
      kind: 'withdraw',
    });
    return { ...result, requiresPasskey: true };
  },

  async 'wallet.get_transfer_status'(ctx, args) {
    const view = args['view'] ?? (args['anchorSessionId'] !== undefined ? 'cash' : 'transfer');
    if (view === 'activity' || view === 'cash') {
      const id = args['anchorSessionId'];
      const cursor = args['cursor'];
      const direction = args['direction'];
      if (
        Object.keys(args).some(
          (k) => !['view', 'anchorSessionId', 'cursor', 'direction'].includes(k)
        ) ||
        (direction !== undefined &&
          (view !== 'activity' || (direction !== 'outflow' && direction !== 'inflow'))) ||
        (cursor !== undefined && typeof cursor !== 'string') ||
        (id !== undefined &&
          (view !== 'cash' ||
            cursor !== undefined ||
            typeof id !== 'string' ||
            !/^[a-zA-Z0-9_:-]{1,128}$/.test(id)))
      )
        throw new ToolExecutionError(
          'Choose one history page or a cash session.',
          400,
          'INVALID_ARGS'
        );
      const owner = await linkedRampWallet(ctx);
      const { store } = ctx;
      const now = ctx.now?.() ?? new Date();
      const lang = resolveLanguageCode(ctx.locale ?? owner.wallet.locale, 'en');
      if (view === 'activity') {
        const page = await walletActivity(
          { store, wallet: owner.wallet, now },
          { cursor, flow: direction && (direction === 'inflow' ? 'in' : 'out') }
        );
        if (!page) throw new ToolExecutionError('Invalid activity cursor.', 400, 'INVALID_CURSOR');
        // Names, titles and notes are written by other people, so the model never reads them here.
        const activity = page.activity.map(
          ({
            kind,
            status,
            state,
            flow,
            amountCents,
            currency,
            received,
            at,
            nearby,
            reference,
            receiptUrl,
            receiptDelivery,
          }) => ({
            kind,
            status,
            state,
            direction: flow === 'in' ? 'inflow' : flow === 'out' ? 'outflow' : flow,
            amountCents: amountCents && Math.abs(amountCents),
            currency,
            received,
            at,
            nearby,
            referenceCode: receiptUrl && reference,
            receiptDelivery,
          })
        );
        return {
          view,
          found: true,
          lookup: args,
          activity,
          nextCursor: page.nextCursor,
          uiSpec: historyTable(lang, view, page.activity),
        };
      }
      if (id !== undefined) {
        const session = await store.getAnchorSession(id);
        if (!ownsAnchorSession(owner, session)) return { found: false, view };
        const summary = cashSummary(session, owner.network, now);
        const cashPickupUrl = summary.pickupAvailable ? ctx.capabilities?.cashPickupUrl : undefined;
        return {
          view,
          found: true,
          ...summary,
          lookup: { view, anchorSessionId: id },
          ...(cashPickupUrl ? { cashPickupUrl } : {}),
          uiSpec: cashTimeline(lang, summary, session),
        };
      }
      const page = await walletCashPage(store, owner, cursor);
      if (!page)
        throw new ToolExecutionError('Invalid cash history cursor.', 400, 'INVALID_CURSOR');
      const cash = page.cash.map((row) => cashSummary(row, owner.network, now));
      return {
        view,
        found: true,
        lookup: args,
        cash,
        nextCursor: page.nextCursor,
        uiSpec: historyTable(lang, view, cash),
      };
    }
    if (
      view !== 'transfer' ||
      args['direction'] !== undefined ||
      args['cursor'] !== undefined ||
      args['anchorSessionId'] !== undefined
    )
      throw new ToolExecutionError('Choose one transfer or history query.', 400, 'INVALID_ARGS');
    const wallet = await lookupCustomerWalletForContext(ctx);
    const customerId = wallet?.customerId ?? getCustomerId(ctx);
    const { workspaceId, store } = ctx;
    const now = ctx.now?.() ?? new Date();
    const transferId = asOptionalString(args['transferId']);
    const approvalId = asOptionalString(args['approvalId']);
    const txHash = asOptionalString(args['txHash']);
    const rail = asOptionalString(args['rail']);
    const unknown = { found: false, status: 'pending', stageLabel: 'Transfer record not found' };
    if (!transferId && !approvalId && !txHash) return unknown;
    const network = wallet?.stellarNetwork ?? getDefaultStellarNetwork(ctx);
    if (rail?.startsWith('stellar-') && rail !== network) return unknown;
    const { settlement, session, link } = await resolvePayment(store, {
      workspaceId,
      customerId,
      referenceOrId: transferId,
      approvalId,
      txHash,
    });
    const timeline = (input: Parameters<typeof paymentTimeline>[0]) => {
      const result = paymentTimeline(input);
      const lookup = {
        ...(transferId ? { transferId } : {}),
        ...(approvalId ? { approvalId } : {}),
        ...(txHash ? { txHash } : {}),
        ...(rail ? { rail } : {}),
      };
      const uiSpec = ctx.capabilities?.buildUiSpec?.({
        kind: 'transfer_timeline',
        transferId: input.transferId,
        title: input.title,
        steps: result.steps,
      });
      return { ...result, lookup, ...(uiSpec ? { uiSpec } : {}) };
    };
    if (settlement) {
      if (
        rail &&
        settlement.sourceChain !==
          (rail.startsWith('arc-') ? 'ARC' : rail.startsWith('avalanche-') ? 'AVAX' : 'XLM')
      )
        return unknown;
      const { referenceCode, sendAmountCents, sendCurrency, createdAt, updatedAt } = settlement;
      const rawStatus = await currentSettlementStatus(store, settlement, wallet);
      return {
        ...timeline({
          transferId: settlement.settlementId,
          createdAt,
          updatedAt,
          status: settlementStatus(rawStatus),
          rawStatus,
          title: deliveryName(settlement) + ' · ' + referenceCode,
          detail: formatMoneyAmount(sendAmountCents, sendCurrency),
        }),
        referenceCode,
        ...(settlement.walletTxHash ? { txHash: settlement.walletTxHash } : {}),
      };
    }
    if (rail && rail !== network && (session || link)) return unknown;
    if (link) {
      const view = paymentLinkView(link, now.toISOString());
      return {
        ...view,
        ...timeline({
          transferId: link.id,
          status: view.status,
          rawStatus: link.status,
          title: link.kind === 'payment_request' ? 'Payment request' : 'Payment link',
          createdAt: link.createdAt,
          updatedAt: view.status === 'expired' ? view.expiresAt : link.updatedAt,
          detail: formatMoneyAmount(link.amountCents, link.currency),
        }),
      };
    }
    if (approvalId && !transferId && !txHash) {
      if (session) {
        const status = walletApprovalState(session, now);
        const raw = session.executionResult?.['status'];
        return timeline({
          transferId: approvalId,
          status: status === 'pending' ? 'staged' : status,
          rawStatus: typeof raw === 'string' ? raw : status,
          title: 'Wallet authorization',
          createdAt: session.createdAt,
          updatedAt: session.consumedAt,
          ...(status === 'expired' ? { stage: 'Authorization expired' } : {}),
        });
      }
      const approval = await store.getPendingApproval(approvalId);
      if (approval && ownsApproval(ctx, customerId, approval)) {
        const status =
          approval.status === 'pending'
            ? approval.expiresAt <= now.toISOString()
              ? 'expired'
              : 'staged'
            : approval.status === 'approved'
              ? 'processing'
              : approval.status;
        return timeline({
          transferId: approval.id,
          status,
          rawStatus: approval.status,
          title: 'Approval requested',
          createdAt: approval.createdAt,
          updatedAt: approval.decidedAt,
          ...(status === 'expired' ? { stage: 'Authorization expired' } : {}),
        });
      }
    }
    if (txHash && !approvalId && !transferId && wallet && wallet.workspaceId === workspaceId) {
      const source = rail ?? network;
      if (
        source !== 'stellar-mainnet' &&
        source !== 'stellar-testnet' &&
        source !== 'arc-testnet' &&
        source !== 'arc-mainnet'
      )
        return unknown;
      const rows = await store.listWalletCashflowByTransaction({
        network: source,
        txHash: txHash.toLowerCase(),
        workspaceId,
        customerId,
        includeReorged: true,
      });
      const event = rows.find((row) => !row.reorgedAt) ?? rows[0];
      if (event) {
        const status = event.reorgedAt ? 'reversed' : 'confirmed';
        return {
          txHash: event.txHash,
          ...timeline({
            transferId: event.id,
            status,
            rawStatus: status,
            title: 'Wallet activity',
            createdAt: new Date(event.occurredAtMs).toISOString(),
            updatedAt: event.reorgedAt ?? event.createdAt,
          }),
        };
      }
    }
    return unknown;
  },

  async 'wallet.get_receipt'(ctx, args) {
    const wallet = await lookupCustomerWalletForContext(ctx);
    const customerId = wallet?.customerId ?? getCustomerId(ctx);
    const receiptId = asOptionalString(args['receiptId']);
    const transferId = asOptionalString(args['transferId']);
    const approvalId = asOptionalString(args['approvalId']);
    const txHash = asOptionalString(args['txHash']);
    const { settlement } = await resolvePayment(ctx.store, {
      workspaceId: ctx.workspaceId,
      customerId,
      referenceOrId: receiptId ?? transferId,
      txHash,
      approvalId,
    });
    if (
      settlement &&
      transferId &&
      transferId !== settlement.settlementId &&
      transferId !== settlement.referenceCode
    )
      return { found: false, receipt: null };
    if (settlement) {
      const [record, referrals] = await Promise.all([
        settlement.beneficiaryId ? ctx.store.getBeneficiary(settlement.beneficiaryId) : null,
        ctx.store.listReferralsByReferrer(customerId),
      ]);
      const beneficiary =
        record?.workspaceId === ctx.workspaceId && record.customerId === customerId ? record : null;
      const referral = referrals.find(
        (item) =>
          item.workspaceId === ctx.workspaceId &&
          item.status === 'issued' &&
          item.referredCustomerId === null
      );
      const recipientName =
        beneficiary?.fullName ??
        asOptionalString(settlement.metadata['recipientName']) ??
        'Recipient';
      const destinationDisplay =
        beneficiary?.bankName ??
        asOptionalString(settlement.metadata['destinationDisplay']) ??
        asOptionalString(settlement.metadata['bankDisplayName']) ??
        deliveryName(settlement);
      const status = settlementStatus(await currentSettlementStatus(ctx.store, settlement, wallet));
      const links =
        status === 'paid' &&
        settlement.customerId === customerId &&
        settlement.workspaceId === ctx.workspaceId
          ? await ctx.capabilities?.receiptLinks?.(settlement)
          : undefined;
      const uiSpec = ctx.capabilities?.buildUiSpec?.({
        kind: 'receipt_card',
        referenceCode: settlement.referenceCode,
        recipientName,
        destinationDisplay,
        sendDisplay: formatMoneyAmount(settlement.sendAmountCents, settlement.sendCurrency),
        feeDisplay: formatMoneyAmount(settlement.feeCents, settlement.sendCurrency),
        fxRateDisplay: `1 ${settlement.sendCurrency} = ${settlement.fxRate} ${settlement.receiveCurrency}`,
        receiveDisplay: formatMoneyAmount(
          settlement.receiveAmountCents,
          settlement.receiveCurrency
        ),
        ...(status === 'paid'
          ? {
              status,
              settledAt: settlement.updatedAt,
              ...(referral ? { referralCode: referral.referralCode } : {}),
              ...(links ? { receiptImageUrl: links.receiptPngUrl } : {}),
            }
          : { status, updatedAt: settlement.updatedAt }),
      });

      return {
        found: true,
        receipt: {
          receiptId: settlement.settlementId,
          settlementId: settlement.settlementId,
          referenceCode: settlement.referenceCode,
          status,
          recipientName,
          destinationDisplay,
          sendAmountCents: settlement.sendAmountCents,
          sendCurrency: settlement.sendCurrency,
          feeCents: settlement.feeCents,
          receiveAmountCents: settlement.receiveAmountCents,
          receiveCurrency: settlement.receiveCurrency,
          fxRate: settlement.fxRate,
          ...(referral ? { referralCode: referral.referralCode } : {}),
          ...(links
            ? {
                pngUrl: links.receiptPngUrl,
                svgUrl: links.receiptSvgUrl,
                shareableUrl: links.receiptPngUrl,
              }
            : {}),
          createdAt: settlement.createdAt,
          updatedAt: settlement.updatedAt,
          ...(status === 'paid' ? { settledAt: settlement.updatedAt } : {}),
        },
        ...(uiSpec !== undefined ? { uiSpec } : {}),
      };
    }

    return { found: false, receipt: null };
  },

  async 'wallet.list_beneficiaries'(ctx, args) {
    const customerId = getCustomerId(ctx);
    const countryFilter = asOptionalString(args['countryCode'])?.toUpperCase();
    const queryFilter = asOptionalString(args['query'])?.toLowerCase();
    const limit = asOptionalInteger(args['limit'], 25, 1, 100);

    const all = await ctx.store.listBeneficiaries(customerId, ctx.workspaceId);
    const beneficiaries = all
      .filter((item) => {
        if (countryFilter && item.countryCode.toUpperCase() !== countryFilter) return false;
        if (queryFilter) {
          const alias = asOptionalString(item.metadata['alias']) ?? '';
          const haystack = [
            item.fullName,
            alias,
            item.bankName ?? '',
            item.city ?? '',
            item.countryCode,
          ]
            .join(' ')
            .toLowerCase();
          if (!haystack.includes(queryFilter)) return false;
        }
        return true;
      })
      .slice(0, limit)
      .map(projectBeneficiary);

    return { beneficiaries, count: beneficiaries.length };
  },

  async 'wallet.save_beneficiary'(ctx, args) {
    const customerId = getCustomerId(ctx);
    const fullName = asRequiredString(args['fullName'], 'fullName');
    const alias = asOptionalString(args['alias']);
    const phoneNumber = asOptionalString(args['phoneNumber']);
    const contact =
      ctx.scope === 'personal' && phoneNumber
        ? await savePaymentContact(ctx, (alias ?? fullName).slice(0, 80).trim(), phoneNumber)
        : undefined;
    if (contact && !asOptionalString(args['payoutMethod'])) return { contact };
    const countryCode = asRequiredString(args['countryCode'], 'countryCode').toUpperCase();
    if (!/^[A-Z]{2}$/.test(countryCode)) {
      throw new ToolExecutionError(
        `Invalid ISO-3166 alpha-2 countryCode "${countryCode}".`,
        400,
        'INVALID_ARGS'
      );
    }
    const payoutMethod = asRequiredString(args['payoutMethod'], 'payoutMethod');
    const deliveryRail: BeneficiaryDeliveryRail = mapPayoutMethodToDeliveryRail(payoutMethod);
    const beneficiaryId = asOptionalString(args['beneficiaryId']);
    const bankName = asOptionalString(args['bankName']);
    const accountType = asOptionalString(args['accountType']);
    const accountNumber = asOptionalString(args['accountNumber']);
    const documentId = asOptionalString(args['documentId']);
    const city = asOptionalString(args['city']);
    const stellarAddress = asOptionalString(args['stellarAddress']);

    let normalizedDocumentId = documentId ?? null;
    if (countryCode === 'EC' && documentId) {
      const check = validateEcuadorCedulaOrRuc(documentId);
      if (!check.ok) {
        throw new ToolExecutionError(check.reason, 400, 'INVALID_ECUADOR_DOCUMENT');
      }
      normalizedDocumentId = check.normalized;
    }

    let normalizedAccountNumber = accountNumber ?? null;
    let derivedBankCode: string | null = null;
    if (
      countryCode === 'MX' &&
      accountNumber &&
      (accountType === 'clabe' || payoutMethod === 'bank_deposit')
    ) {
      const clabe = validateMexicanClabe(accountNumber);
      if (!clabe.ok) {
        throw new ToolExecutionError(clabe.reason, 400, 'INVALID_MEXICAN_CLABE');
      }
      normalizedAccountNumber = clabe.normalized;
      derivedBankCode = clabe.bankCode;
    }

    if (beneficiaryId) {
      const existing = await ctx.store.getBeneficiary(beneficiaryId);
      if (
        existing &&
        (existing.workspaceId !== ctx.workspaceId || existing.customerId !== customerId)
      ) {
        throw new ToolExecutionError(
          `Beneficiary "${beneficiaryId}" belongs to another actor or workspace.`,
          403,
          'FORBIDDEN'
        );
      }
    }

    const saved = await ctx.store.upsertBeneficiary({
      ...(beneficiaryId ? { id: beneficiaryId } : {}),
      workspaceId: ctx.workspaceId,
      customerId,
      fullName,
      countryCode,
      city: city ?? null,
      deliveryRail,
      bankCode: derivedBankCode,
      bankName: bankName ?? null,
      accountType: accountType ?? null,
      accountNumber: normalizedAccountNumber,
      documentId: normalizedDocumentId,
      walletProvider:
        payoutMethod === 'stellar_wallet'
          ? 'stellar'
          : payoutMethod === 'mobile_wallet'
            ? (bankName ?? null)
            : null,
      phoneNumber: phoneNumber ?? null,
      pickupPartner: payoutMethod === 'cash_pickup' ? (bankName ?? null) : null,
      metadata: {
        payoutMethod,
        ...(alias ? { alias } : {}),
        ...(stellarAddress ? { stellarAddress } : {}),
      },
    });

    await ctx.store.recordAuditEvent({
      workspaceId: ctx.workspaceId,
      actorUserId: ctx.actorId,
      category: 'wallet',
      action: 'wallet.save_beneficiary',
      targetType: 'beneficiary',
      targetId: saved.id,
      metadata: { countryCode, deliveryRail, channel: ctx.channel },
    });

    return { beneficiary: projectBeneficiary(saved), ...(contact ? { contact } : {}) };
  },

  async 'wallet.get_kyc_status'(ctx) {
    const customerId = getCustomerId(ctx);
    const [compliance, wallet] = await Promise.all([
      ctx.store.getCustomerCompliance(customerId),
      ctx.store.getCustomerWallet(customerId),
    ]);
    const kycStatus = normalizeKycStatus(compliance?.kycStatus);
    if (customerId !== ctx.actorId || (wallet && wallet.workspaceId !== ctx.workspaceId))
      throw new ToolExecutionError(
        'Connect your wallet to view verification status.',
        403,
        'WALLET_NOT_LINKED'
      );
    const policy = wallet ? await ctx.capabilities?.walletSettings?.(wallet) : undefined;
    const dailyLimitCents = policy?.dailyLimitCents ?? wallet?.onchainPolicy?.['dailyLimitCents'];
    return {
      customerId,
      kycStatus,
      ...(typeof dailyLimitCents === 'number' &&
      Number.isSafeInteger(dailyLimitCents) &&
      dailyLimitCents >= 0
        ? { dailyLimitCents }
        : {}),
      ...(compliance?.countryCode ? { countryCode: compliance.countryCode } : {}),
      ...(compliance?.updatedAt ? { updatedAt: compliance.updatedAt } : {}),
    };
  },

  async 'wallet.start_kyc'(ctx, args) {
    if (!ctx.capabilities?.startKycSession) {
      throw new ProviderNotConfiguredError('DIDIT_KYC', ['DIDIT_API_KEY', 'DIDIT_WORKFLOW_ID']);
    }
    const customerId = getCustomerId(ctx);
    const countryCode = asOptionalString(args['countryCode'])?.toUpperCase();
    const locale = asOptionalString(args['locale']) ?? ctx.locale;
    const callbackUrl = asOptionalString(args['callbackUrl']);
    const session = await ctx.capabilities.startKycSession({
      customerId,
      ...(countryCode ? { countryCode } : {}),
      ...(locale ? { locale } : {}),
      ...(callbackUrl ? { callbackUrl } : {}),
    });

    await ctx.store.recordAuditEvent({
      workspaceId: ctx.workspaceId,
      actorUserId: ctx.actorId,
      category: 'compliance',
      action: 'wallet.start_kyc',
      targetType: 'didit_session',
      targetId: session.sessionId,
      metadata: {
        status: session.status,
        ...(countryCode ? { countryCode } : {}),
        channel: ctx.channel,
      },
    });

    return {
      sessionId: session.sessionId,
      verificationUrl: session.verificationUrl,
      status: session.status,
      ...(session.elicitation ? { elicitation: session.elicitation } : {}),
    };
  },

  async 'wallet.quote_stellar_fx'(ctx, args) {
    const defaultNetwork = getDefaultStellarNetwork(ctx);
    const network = resolveStellarNetworkArg(args['network'], defaultNetwork);
    const sourceAsset = normalizeStellarPathAsset(args['sourceAsset']);
    const destinationAsset = normalizeStellarPathAsset(args['destinationAsset']);
    if (!sourceAsset || !destinationAsset || sourceAsset === destinationAsset)
      throw new ToolExecutionError('Choose a supported quote pair.', 400, 'INVALID_CURRENCIES');
    const amount = args['sourceAmount'];
    const cents = args['amountCents'];
    const sourceAmount =
      typeof amount === 'string' && cents === undefined
        ? amount.trim()
        : typeof cents === 'number' &&
            Number.isSafeInteger(cents) &&
            cents > 0 &&
            amount === undefined
          ? (BigInt(cents) / 100n).toString() + '.' + String(cents % 100).padStart(2, '0')
          : undefined;
    if (
      !sourceAmount ||
      !/^\d{1,13}(?:\.\d{1,7})?$/.test(sourceAmount) ||
      Number(sourceAmount) <= 0
    ) {
      throw new ToolExecutionError('Enter one positive amount to quote.', 400, 'INVALID_AMOUNT');
    }
    const endpoints = resolveScopedStellarEndpoints({
      network,
      defaultNetwork,
      horizonUrl: ctx.horizonUrl,
    });
    const quote = await quoteNativeStellarPath({
      network,
      sourceAsset,
      destinationAsset,
      sourceAmount,
      ...(endpoints.horizonUrl ? { horizonUrl: endpoints.horizonUrl } : {}),
      ...(ctx.fetchImpl ? { fetchImpl: ctx.fetchImpl } : {}),
    });
    return { quote };
  },

  async 'wallet.discover_anchors'(ctx, args) {
    const view = args['view'] ?? 'directory';
    if (view === 'configured') {
      if (Object.keys(args).some((k) => k !== 'view'))
        throw new ToolExecutionError(
          'Configured services use the connected wallet network.',
          400,
          'INVALID_ARGS'
        );
      const { wallet, network } = await linkedRampWallet(ctx);
      const providers = (await ctx.capabilities?.cashAvailability?.(wallet)) ?? [];
      return { view, network, providers, count: providers.length };
    }
    if (
      view !== 'directory' ||
      (args['network'] !== undefined &&
        args['network'] !== 'stellar-mainnet' &&
        args['network'] !== 'stellar-testnet')
    )
      throw new ToolExecutionError('Choose a directory network.', 400, 'INVALID_ARGS');
    const network = resolveStellarNetworkArg(args['network'], getDefaultStellarNetwork(ctx));
    const anchors = listVerifiedStellarAnchors(network);
    const domain = asOptionalString(args['domain'])?.toLowerCase();
    if (args['domain'] !== undefined && (!domain || !anchors.some((row) => row.domain === domain)))
      throw new ToolExecutionError(
        'Choose an anchor in this network directory.',
        400,
        'UNKNOWN_ANCHOR'
      );
    const discovered = domain
      ? await discoverStellarAnchor({ domain, fetchImpl: ctx.fetchImpl })
      : undefined;
    return {
      view,
      referenceOnly: true,
      network,
      anchors,
      count: anchors.length,
      ...(discovered ? { discovered } : {}),
    };
  },

  async 'wallet.stage_anchor_cashout'(ctx, args) {
    const owner = await linkedRampWallet(ctx);
    const { customerId, network: defaultNetwork } = owner;
    const anchorSessionId = asOptionalString(args['anchorSessionId']);
    const now = ctx.now?.() ?? new Date();
    if (!anchorSessionId) {
      if (args['anchorSessionId'] !== undefined || args['destinationCity'] !== undefined)
        throw new ToolExecutionError('Invalid session.', 400, 'INVALID_ARGS');
      const domain = asRequiredString(args['anchorDomain'], 'anchorDomain');
      let anchorDomain: string;
      try {
        anchorDomain = normalizeSafeAnchorDomain(domain);
      } catch {
        throw new ToolExecutionError('Invalid anchor domain.', 400, 'SECURITY_BLOCK');
      }
      const amountCents = resolveOptionalPositiveCents(args['amountCents']);
      const currency = sanitizeFiatCurrency(asOptionalString(args['currency']), 'USD');
      const kind = args['kind'] ?? 'withdraw';
      if (
        !amountCents ||
        (currency !== 'USD' && currency !== 'EUR') ||
        (kind !== 'deposit' && kind !== 'withdraw')
      )
        throw new ToolExecutionError(
          'Choose a supported currency and a positive amount in cents.',
          400,
          'INVALID_ARGS'
        );
      const digits = String(amountCents).padStart(3, '0');
      const session = await launchRamp(ctx, owner, {
        anchorDomain,
        kind,
        amount: digits.slice(0, -2) + '.' + digits.slice(-2),
        assetCode: currency === 'EUR' ? 'EURC' : 'USDC',
      });
      if ('mode' in session) return session;
      return { anchorSession: rampView(session, now) };
    }
    const anchorSession = await ctx.store.getAnchorSession(anchorSessionId);
    if (!ownsAnchorSession(owner, anchorSession))
      throw new ToolExecutionError('Session not found.', 404, 'ANCHOR_SESSION_NOT_FOUND');
    const { anchorDomain, amountCents, kind: anchorKind, assetCode } = anchorSession;
    const cashoutCurrency = assetCode === 'EURC' ? 'EUR' : 'USD';
    if (
      anchorKind !== 'withdraw' ||
      !['USDC', 'EURC'].includes(assetCode) ||
      !Number.isSafeInteger(amountCents) ||
      amountCents < 1 ||
      anchorSession.status !== 'pending_user_transfer_start' ||
      anchorSession.settlement.providerStatus !== anchorSession.status ||
      !isSep24Recipient(anchorSession.settlement.counterparty ?? '') ||
      anchorSession.settlement.counterparty === owner.walletAddress ||
      anchorSession.memo ||
      anchorSession.stellarTxHash ||
      anchorSession.settlement.intentId ||
      !(Date.parse(anchorSession.expiresAt) > now.getTime()) ||
      (args['anchorDomain'] !== undefined && args['anchorDomain'] !== anchorDomain) ||
      (args['amountCents'] !== undefined && args['amountCents'] !== amountCents) ||
      (args['currency'] !== undefined && args['currency'] !== cashoutCurrency) ||
      (args['kind'] !== undefined && args['kind'] !== anchorKind)
    ) {
      throw new ToolExecutionError(
        'The provider has not confirmed these withdrawal instructions.',
        409,
        'ANCHOR_NOT_READY'
      );
    }
    const { activeLang } = await resolveProfileAndLang(ctx);
    const msgs = getMessages(activeLang, 'en');
    const destinationCity = asOptionalString(args['destinationCity']);
    await paymentOwner(ctx);
    const summary = formatTemplate(msgs.stellar.anchorReadySummary, {
      anchor: anchorDisplayName(owner.network, anchorDomain),
    });
    const approval = await ctx.store.stageApproval({
      now: ctx.now?.(),
      workspaceId: ctx.workspaceId,
      createdByUserId: ctx.actorId,
      actionType: 'wallet.anchor_cashout',
      summary,
      amountCents,
      currency: cashoutCurrency,
      payload: {
        customerId,
        anchorSessionId: anchorSession.id,
        anchorDomain,
        kind: anchorKind,
        amountCents,
        currency: cashoutCurrency,
        network: defaultNetwork,
        ...(destinationCity ? { destinationCity } : {}),
      },
      sourceChannel: ctx.channel,
    });
    const staged = await presentApproval(ctx, approval, 'anchor_cashout');

    await ctx.store.recordAuditEvent({
      workspaceId: ctx.workspaceId,
      actorUserId: ctx.actorId,
      category: 'approval',
      action: 'wallet.stage_anchor_cashout',
      targetType: 'pending_approval',
      targetId: approval.id,
      metadata: {
        channel: ctx.channel,
        anchorSessionId: anchorSession.id,
        anchorDomain,
        amountCents,
        currency: cashoutCurrency,
      },
    });
    return { ...staged, anchorSession: rampView(anchorSession, now) };
  },

  async 'wallet.list_session_delegations'(ctx, args) {
    const customerId = getCustomerId(ctx);
    const nowIso = (ctx.now ? ctx.now() : new Date()).toISOString();
    const statusFilter = asOptionalString(args['status'])?.toLowerCase();
    if (customerId !== ctx.actorId) return { delegations: [], count: 0 };
    const [rows, wallet, sessions] = await Promise.all([
      ctx.store.listSessionDelegations(customerId, nowIso),
      ctx.store.getCustomerWallet(customerId),
      ctx.store.listWalletApprovalSessions(customerId, undefined, nowIso),
    ]);
    const views = await draftLimitViews({
      rows,
      wallet,
      sessions,
      nowIso,
      customerId,
      workspaceId: ctx.workspaceId,
    });
    const delegations = views
      .filter((item) => !statusFilter || item.status === statusFilter)
      .map((item) => ({ ...item, currency: 'USD', preparationOnly: true }));
    return { delegations, count: delegations.length };
  },

  async 'wallet.stage_session_delegation'(ctx, args) {
    const now = ctx.now?.() ?? new Date();
    const nowIso = now.toISOString();
    if (args['action'] === 'revoke') {
      const { id } = parseWalletArgs(
        z.strictObject({ action: z.literal('revoke'), id: walletId }),
        args
      );
      const wallet = await connectedOwner(ctx);
      if (!(await revokePreparationLimit(ctx.store, wallet, id, nowIso))) {
        throw new ToolExecutionError(
          'This permission is unavailable.',
          409,
          'DELEGATION_UNAVAILABLE'
        );
      }
      return { delegationId: id, status: 'revoked' };
    }
    if (args['action'] === 'policy') {
      const { dailyLimitCents, singleTxLimitCents } = parseWalletArgs(
        z
          .strictObject({
            action: z.literal('policy'),
            dailyLimitCents: fiatAmount.amountCents,
            singleTxLimitCents: fiatAmount.amountCents,
          })
          .refine((data) => data.singleTxLimitCents <= data.dailyLimitCents),
        args
      );
      await paymentOwner(ctx);
      return stageWalletAction(ctx, 'policy_update', {
        actionType: 'wallet.update_spending_policy',
        summary: 'Update limits',
        amountCents: 0,
        currency: 'USD',
        payload: { dailyLimitCents, singleTxLimitCents },
      });
    }
    const input = parseWalletArgs(scopeInput, args);
    const wallet = await paymentOwner(ctx, false);
    const { row, approval: staged } = await createPreparationLimit(
      ctx.store,
      wallet,
      now,
      input,
      (action) => stageWalletAction(ctx, 'session_delegation', action)
    );
    const {
      id: delegationId,
      maxPerTxCents,
      maxDailyCents,
      scopeKind,
      delegateLabel,
      expiresAt,
    } = row;
    await ctx.store.recordAuditEvent({
      workspaceId: wallet.workspaceId,
      actorUserId: ctx.actorId,
      category: 'approval',
      action: 'wallet.stage_session_delegation',
      targetType: 'session_delegation',
      targetId: delegationId,
      metadata: {
        approvalId: staged.approval.id,
        maxPerTxCents,
        maxDailyCents,
        scopeKind,
        channel: ctx.channel,
      },
    });
    return {
      ...staged,
      delegationId,
      expiresAt,
      delegation: {
        id: delegationId,
        delegateLabel,
        scopeKind,
        maxDailyCents,
        maxPerTxCents,
        expiresAt,
        status: 'pending',
        preparationOnly: true,
      },
    };
  },

  async 'wallet.screen_counterparty'(ctx, args) {
    const defaultNetwork = getDefaultStellarNetwork(ctx);
    const { profile, activeLang } = await resolveProfileAndLang(
      ctx,
      asOptionalString(args['locale'])
    );
    const network = resolveStellarNetworkArg(args['network'], defaultNetwork);
    const address = asOptionalString(args['address']);
    const handle = asOptionalString(args['handle']);
    const counterparty = asOptionalString(args['counterparty']);
    const amountCents = resolveOptionalPositiveCents(args['amountCents']) ?? 0;
    const currency = sanitizeFiatCurrency(
      asOptionalString(args['currency']) ?? profile?.displayCurrency,
      ctx.currency ?? 'USD'
    );
    const memo = asOptionalString(args['memo']);
    const endpoints = resolveScopedStellarEndpoints({
      network,
      defaultNetwork,
      sorobanRpcUrl: ctx.sorobanRpcUrl,
      horizonUrl: ctx.horizonUrl,
    });
    const screened = await screenStellarCounterparty({
      profile,
      address,
      handle,
      counterparty,
      amountCents,
      currency,
      memo,
      locale: activeLang,
      network,
      runRavenWhenNoAddress: true,
      ...endpoints,
      ravenProvider: resolveContextRavenProvider(ctx),
      ravenToken: ctx.ravenToken,
      fetchImpl: ctx.fetchImpl,
    });
    return { ...screened };
  },

  async 'wallet.create_merchant_charge'(ctx, args) {
    const rawMode = asRequiredString(args['mode'], 'mode');
    if (!isMerchantChargeMode(rawMode)) {
      throw new ToolExecutionError(
        `Unsupported merchant charge mode "${rawMode}". Expected dynamic_qr, payment_link, payment_code, or static_qr.`,
        400,
        'INVALID_ARGS'
      );
    }
    const mode: MerchantChargeMode = rawMode;
    const concept = asRequiredString(args['concept'], 'concept');
    const detail = asOptionalString(args['detail']) ?? null;
    const branchId = asOptionalString(args['branchId']) ?? null;
    const registerId = asOptionalString(args['registerId']) ?? null;

    const rawCurrency = asOptionalString(args['currency'])?.toUpperCase() ?? 'USD';
    if (rawCurrency !== 'USD' && rawCurrency !== 'EUR') {
      throw new ToolExecutionError(
        `Unsupported merchant charge currency "${rawCurrency}". Expected USD or EUR.`,
        400,
        'INVALID_ARGS'
      );
    }
    const currency: 'USD' | 'EUR' = rawCurrency;

    const rawAmount = args['amountCents'];
    let amountCents: number | null;
    if (mode === 'static_qr') {
      if (rawAmount !== undefined && rawAmount !== null) {
        throw new ToolExecutionError(
          'static_qr charges are open-amount and must omit amountCents or pass null.',
          400,
          'INVALID_AMOUNT'
        );
      }
      amountCents = null;
    } else {
      if (typeof rawAmount !== 'number' || !Number.isSafeInteger(rawAmount) || rawAmount <= 0) {
        throw new ToolExecutionError(
          `amountCents must be a positive integer for mode "${mode}".`,
          400,
          'INVALID_AMOUNT'
        );
      }
      amountCents = rawAmount;
    }

    const wallet = await merchantWallet(ctx);
    if (
      !wallet?.stellarAddress.trim() ||
      !wallet.stellarDeployed ||
      (ctx.stellarNetwork && ctx.stellarNetwork !== wallet.stellarNetwork) ||
      (wallet.stellarNetwork !== 'stellar-testnet' && wallet.stellarNetwork !== 'stellar-mainnet')
    ) {
      throw new ToolExecutionError(
        'Link a payment wallet before creating merchant charges.',
        400,
        'WALLET_NOT_LINKED'
      );
    }
    const network = wallet.stellarNetwork;
    const netContracts = getStellarNetworkContracts(network);
    const assetCode = currency === 'EUR' ? 'EURC' : 'USDC';
    const assetIssuer =
      currency === 'EUR' ? netContracts.eurcClassicIssuer : netContracts.usdcClassicIssuer;

    const now = ctx.now ? ctx.now() : new Date();
    const nowIso = now.toISOString();
    const chargeId = newMerchantChargeId();
    const payUrl = merchantPublicUrl(ctx, '/pay/m/' + chargeId);
    const qrSvgUrl = merchantPublicUrl(ctx, '/v1/merchant/charges/' + chargeId + '/qr.svg');

    let stellarUri: string;
    try {
      stellarUri = buildSep7PayUri({
        destination: wallet.stellarAddress,
        ...(amountCents !== null ? { amount: (amountCents / 100).toFixed(2) } : {}),
        assetCode,
        assetIssuer,
        memo: chargeId,
      });
    } catch (err) {
      throw new ToolExecutionError(
        err instanceof Error ? err.message : 'Invalid merchant Stellar destination address.',
        400,
        'INVALID_STELLAR_ADDRESS'
      );
    }

    const charge = await ctx.store.createMerchantCharge({
      id: chargeId,
      workspaceId: ctx.workspaceId,
      merchantCustomerId: wallet.customerId,
      mode,
      branchId,
      registerId,
      concept,
      detail,
      currency,
      amountCents,
      fixedAmount: mode !== 'static_qr',
      stellarUri,
      payUrl,
      metadata: {
        network,
        assetCode,
        assetIssuer,
        destination: wallet.stellarAddress,
      },
      createdAt: nowIso,
      updatedAt: nowIso,
    });

    await ctx.store.recordAuditEvent({
      workspaceId: ctx.workspaceId,
      actorUserId: ctx.actorId,
      category: 'merchant',
      action: 'wallet.create_merchant_charge',
      targetType: 'merchant_charge',
      targetId: charge.id,
      metadata: {
        mode: charge.mode,
        amountCents: charge.amountCents,
        currency: charge.currency,
        network,
        channel: ctx.channel,
      },
    });

    return {
      charge: merchantChargeSnapshot(charge),
      paymentCode: charge.paymentCode,
      paymentCodeExpiresAt: charge.paymentCodeExpiresAt,
      stellarUri: charge.stellarUri,
      payUrl: charge.payUrl,
      qrSvgUrl,
    };
  },

  async 'wallet.get_merchant_charge'(ctx, args) {
    const now = ctx.now ? ctx.now() : new Date();
    const options = parseWalletArgs(
      z.union([
        merchantHistoryQuery,
        z.strictObject({ chargeId: z.string().trim().min(1).max(160) }),
        z.strictObject({ paymentCode: z.string().trim().regex(SIX_DIGIT_PAYMENT_CODE_RE) }),
      ]),
      args
    );
    if (!('chargeId' in options) && !('paymentCode' in options)) {
      const owner = await merchantWallet(ctx);
      if (!owner) return { found: false, charges: [], nextCursor: null };
      const page = await merchantChargePage(ctx.store, owner, options);
      if (!page) throw new ToolExecutionError('Invalid charge cursor.', 400, 'INVALID_CURSOR');
      return {
        found: page.charges.length > 0,
        charges: page.charges.map((row) => ({
          chargeId: row.id,
          mode: row.mode,
          concept: row.concept,
          status: resolveEffectiveChargeState(row, now).effectiveStatus,
          receiptDelivery: merchantReceiptDelivery(row),
          currency: row.currency,
          amountCents: row.paidAmountCents ?? row.amountCents,
          createdAt: row.createdAt,
        })),
        nextCursor: page.nextCursor,
      };
    }
    const charge =
      'chargeId' in options
        ? await ctx.store.getMerchantCharge(options.chargeId)
        : ((await ctx.store.getActiveMerchantChargeByCode(
            options.paymentCode,
            now.toISOString()
          )) ?? (await ctx.store.getLatestMerchantChargeByCode(options.paymentCode)));

    if (!charge || !(await canReadMerchantCharge(ctx, charge))) {
      return { found: false, ...options };
    }

    const { effectiveStatus, remainingSeconds: remainingTtlSeconds } = resolveEffectiveChargeState(
      charge,
      now
    );
    return {
      found: true,
      chargeId: charge.id,
      mode: charge.mode,
      status: effectiveStatus,
      rawStatus: charge.status,
      receiptDelivery: merchantReceiptDelivery(charge),
      branchId: charge.branchId,
      registerId: charge.registerId,
      concept: charge.concept,
      detail: charge.detail,
      currency: charge.currency,
      amountCents: charge.amountCents,
      paidAmountCents: charge.paidAmountCents,
      fixedAmount: charge.fixedAmount,
      paymentCode: charge.paymentCode,
      paymentCodeExpiresAt: charge.paymentCodeExpiresAt,
      remainingTtlSeconds,
      txHash: charge.txHash,
      stellarUri: charge.stellarUri,
      payUrl: charge.payUrl,
      qrSvgUrl: merchantPublicUrl(ctx, '/v1/merchant/charges/' + charge.id + '/qr.svg'),
      settlementDayIso: charge.settlementDayIso,
      refundApprovalId: charge.refundApprovalId,
      refundTxHash: charge.refundTxHash,
      createdAt: charge.createdAt,
      paidAt: charge.paidAt,
      cancelledAt: charge.cancelledAt,
      refundedAt: charge.refundedAt,
      charge: { ...merchantChargeSnapshot(charge), status: effectiveStatus },
    };
  },

  async 'wallet.cancel_or_refund_charge'(ctx, args) {
    const action = asRequiredString(args['action'], 'action');
    if (action !== 'cancel' && action !== 'refund') {
      throw new ToolExecutionError(
        `Unsupported action "${action}". Expected "cancel" or "refund".`,
        400,
        'INVALID_ARGS'
      );
    }
    const chargeId = asRequiredString(args['chargeId'], 'chargeId');
    const reason = asOptionalString(args['reason']);

    const existing = await ctx.store.getMerchantCharge(chargeId);
    if (!existing || !(await canReadMerchantCharge(ctx, existing))) {
      throw new ToolExecutionError(
        `Merchant charge "${chargeId}" not found.`,
        404,
        'CHARGE_NOT_FOUND'
      );
    }

    const nowIso = (ctx.now ? ctx.now() : new Date()).toISOString();

    if (action === 'cancel') {
      const cancelled = await ctx.store.cancelMerchantChargeAtomic(existing.id, nowIso);
      if (!cancelled) {
        throw new ToolExecutionError(
          `Merchant charge "${chargeId}" cannot be cancelled from status "${existing.status}".`,
          409,
          'INVALID_CHARGE_STATE'
        );
      }

      await ctx.store.recordAuditEvent({
        workspaceId: ctx.workspaceId,
        actorUserId: ctx.actorId,
        category: 'merchant',
        action: 'wallet.cancel_merchant_charge',
        targetType: 'merchant_charge',
        targetId: cancelled.id,
        metadata: {
          previousStatus: existing.status,
          channel: ctx.channel,
        },
      });

      await ctx.capabilities?.notifyMerchantChange?.(cancelled, 'charge.cancelled');
      return {
        action: 'cancel',
        charge: merchantChargeSnapshot(cancelled),
      };
    }

    if (existing.status !== 'paid' && existing.status !== 'refund_pending') {
      throw new ToolExecutionError(
        `Merchant charge "${chargeId}" cannot be refunded from status "${existing.status}"; only paid charges can be refunded.`,
        409,
        'INVALID_CHARGE_STATE'
      );
    }

    const wallet = await merchantWallet(ctx);
    if (
      !wallet ||
      wallet.customerId !== existing.merchantCustomerId ||
      wallet.stellarAddress !== existing.metadata['destination'] ||
      wallet.stellarNetwork !== existing.metadata['network']
    )
      throw new ToolExecutionError(
        'The merchant wallet must authorize this refund.',
        403,
        'FORBIDDEN'
      );
    const staged = await stageMerchantRefund({
      store: ctx.store,
      charge: existing,
      actorId: ctx.actorId,
      channel: ctx.channel,
      reason,
      now: new Date(nowIso),
    });
    if (!staged)
      throw new ToolExecutionError(
        'A confirmed payment with a verified payer is required.',
        409,
        'INVALID_CHARGE_STATE'
      );
    const review = await presentApproval(ctx, staged.approval, 'transfer');
    await ctx.capabilities?.notifyMerchantChange?.(staged.charge, 'charge.refund_pending');
    return {
      action: 'refund',
      charge: {
        ...merchantChargeSnapshot(staged.charge),
        refundApprovalId: staged.charge.refundApprovalId,
      },
      ...review,
      requiresPasskey: true,
    };
  },

  async 'wallet.merchant_sales_report'(ctx, args) {
    if (args['view'] !== undefined) {
      parseWalletArgs(z.strictObject({ view: z.literal('delivery') }), args);
      return reportDelivery(ctx);
    }
    const {
      branchId,
      registerId,
      fromIso: from,
      toIso: to,
    } = parseWalletArgs(
      z.strictObject({
        branchId: z.string().trim().min(1).max(120).optional(),
        registerId: z.string().trim().min(1).max(120).optional(),
        fromIso: z.string().optional(),
        toIso: z.string().optional(),
      }),
      args
    );
    const fromIso = reportDateBound(from, 'from');
    const toIso = reportDateBound(to, 'to');
    if (fromIso === 'invalid' || toIso === 'invalid' || (fromIso && toIso && fromIso > toIso))
      throw new ToolExecutionError('Invalid merchant report date range.', 400, 'INVALID_ARGS');
    const operator = await canManageMerchantWorkspace(ctx);
    const owner = operator ? null : await merchantWallet(ctx);
    const charges =
      !operator && !owner
        ? []
        : await ctx.store.listMerchantCharges(ctx.workspaceId, {
            includeSettlementDates: true,
            ...(owner ? { merchantCustomerId: owner.customerId } : {}),
            ...(branchId ? { branchId } : {}),
            ...(registerId ? { registerId } : {}),
            ...(fromIso ? { fromIso } : {}),
            ...(toIso ? { toIso } : {}),
          });

    const aggregated = merchantSummary(charges, { fromIso, toIso }, ctx.now?.() ?? new Date());
    return {
      ...(owner && ctx.scope === 'personal' && ctx.capabilities?.resolveMerchantDelivery
        ? { delivery: await ctx.capabilities.resolveMerchantDelivery(owner) }
        : {}),
      filters: {
        branchId: branchId ?? null,
        registerId: registerId ?? null,
        fromIso: fromIso ?? null,
        toIso: toIso ?? null,
      },
      totals: aggregated.totals,
      statusCounts: aggregated.statusCounts,
      sales: aggregated.sales,
      payouts: aggregated.payouts,
    };
  },

  async 'wallet.manage_merchant_automation'(ctx, args) {
    const { action } = parseWalletArgs(
      z.strictObject({ action: z.enum(['open_settings', 'report_status']) }),
      args
    );
    if (action === 'report_status') return reportDelivery(ctx);
    const wallet = await connectedOwner(ctx);
    if (
      wallet.workspaceId !== ctx.workspaceId ||
      (ctx.scope === 'workspace' && !(await canManageMerchantWorkspace(ctx)))
    )
      throw new ToolExecutionError(
        'Only the linked merchant may manage webhooks.',
        403,
        'FORBIDDEN'
      );
    const settings = await ctx.capabilities?.merchantSettings?.(wallet);
    if (!settings)
      throw new ToolExecutionError(
        'Open your merchant wallet to manage webhooks.',
        503,
        'WALLET_UNAVAILABLE'
      );
    return {
      action,
      section: 'webhooks',
      active: settings.active,
      paused: settings.paused,
      walletUrl: new URL('/wallet/?view=webhooks', settings.origin).href,
    };
  },

  async 'wallet.start_moneygram_ramp'(ctx, args) {
    const kind = asRequiredString(args['kind'], 'kind');
    if (
      (kind !== 'deposit' && kind !== 'withdraw') ||
      Object.keys(args).some((key) => !['kind', 'transactionId', 'amount', 'network'].includes(key))
    )
      throw new ToolExecutionError('Invalid MoneyGram request.', 400, 'INVALID_ARGS');
    const transactionId = asOptionalString(args['transactionId']);
    const amount = asOptionalString(args['amount']);
    if (
      transactionId
        ? args['amount'] !== undefined
        : args['transactionId'] !== undefined ||
          !amount ||
          !/^(?:0|[1-9]\d{0,13})(?:\.\d{1,2})?$/.test(amount) ||
          !parsePositiveDecimalCents(amount)
    ) {
      throw new ToolExecutionError(
        'Provide either a transaction ID or a positive amount in whole cents.',
        400,
        'INVALID_AMOUNT'
      );
    }
    const owner = await linkedRampWallet(ctx);
    const { network } = owner;
    if (args['network'] !== undefined && args['network'] !== network)
      throw new ToolExecutionError(
        'The network must match your wallet.',
        409,
        'ANCHOR_NETWORK_MISMATCH'
      );
    let session: AnchorSessionRecord;
    if (transactionId) {
      const found = await Promise.all(
        moneyGramAnchorDomains(network).map((anchorDomain) =>
          ctx.store.getAnchorSessionByExternal({
            network,
            anchorDomain,
            externalTxId: transactionId,
          })
        )
      );
      const matches = found.filter((row) => ownsAnchorSession(owner, row) && row.kind === kind);
      if (matches.length !== 1)
        throw new ToolExecutionError('Transaction not found.', 404, 'ANCHOR_SESSION_NOT_FOUND');
      session = matches[0]!;
    } else {
      const launched = await launchRamp(ctx, owner, { kind, amount: amount!, assetCode: 'USDC' });
      if ('mode' in launched) return launched;
      session = launched;
    }
    const now = ctx.now?.() ?? new Date();
    const anchorSession = rampView(session, now);
    const summary = cashSummary(session, network, now);
    return {
      lookup: { view: 'cash', anchorSessionId: session.id },
      uiSpec: cashTimeline(
        resolveLanguageCode(ctx.locale ?? owner.wallet.locale, 'en'),
        summary,
        session
      ),
      ...(hasPickupReference(session) && ctx.capabilities?.cashPickupUrl
        ? { cashPickupUrl: ctx.capabilities.cashPickupUrl }
        : {}),
      mode: transactionId ? 'status' : 'session',
      network,
      kind,
      ok: true,
      status: summary.status,
      anchorDomain: session.anchorDomain,
      assetCode: session.assetCode,
      transactionId: session.externalTxId,
      interactiveUrl: anchorSession.interactiveUrl,
      anchorSession,
    };
  },

  async 'wallet.get_spending_and_savings'(ctx, args) {
    const rawTzOffset = args['tzOffsetMinutes'];
    if (
      rawTzOffset !== undefined &&
      (typeof rawTzOffset !== 'number' ||
        !Number.isInteger(rawTzOffset) ||
        Math.abs(rawTzOffset) > 840)
    ) {
      throw new ToolExecutionError(
        'tzOffsetMinutes must be a finite integer between -840 and 840.',
        400,
        'INVALID_ARGS'
      );
    }

    const rawFocus = asOptionalString(args['focus']) ?? 'overview';
    if (rawFocus !== 'overview' && rawFocus !== 'spending' && rawFocus !== 'savings') {
      throw new ToolExecutionError(
        `Unsupported focus "${rawFocus}". Expected "overview", "spending", or "savings".`,
        400,
        'INVALID_ARGS'
      );
    }
    const focus: WalletInsightsFocus = rawFocus;

    const rawStrictUsd = args['strictUsd'];
    if (rawStrictUsd !== undefined && typeof rawStrictUsd !== 'boolean') {
      throw new ToolExecutionError('strictUsd must be a boolean.', 400, 'INVALID_ARGS');
    }
    const strictUsd = rawStrictUsd === true;

    const requestedLocale = asOptionalString(args['locale']);
    const { profile, activeLang } = await resolveProfileAndLang(ctx, requestedLocale);
    const liveBalances = await resolveBalancesForContext(ctx);
    const { insights, uiSpec, whatsappCard } = await readWalletInsights({
      store: ctx.store,
      workspaceId: ctx.workspaceId,
      liveBalances,
      locale:
        requestedLocale ??
        profile?.locale ??
        liveBalances.wallet?.locale ??
        ctx.locale ??
        activeLang,
      focus,
      strictUsd,
      tzOffsetMinutes: rawTzOffset,
      now: ctx.now,
      fetchLiveFxRate: ctx.capabilities?.fetchLiveFxRate,
    });
    const cardBlock = uiSpec.blocks[0];

    return {
      walletLinked: insights.walletLinked,
      balanceStatus: insights.balanceContext.status,
      focus,
      periodLabel: cardBlock.periodLabel,
      netWorthCents: insights.balanceContext.totalNetWorthUsdCents,
      liquidBalanceCents: insights.balanceContext.liquidValueUsdCents,
      currencies: insights.balanceContext.currencies,
      accounts: insights.balanceContext.accounts,
      savingsBalanceCents: insights.balanceContext.savingsVaultsUsdCents,
      weeklySpendingCents: insights.current7d.netSpendingUsdCents,
      spendingDeltaPct:
        insights.current7d.spendingChangeBps === null
          ? null
          : Math.round(insights.current7d.spendingChangeBps / 100),
      savingsRatePct:
        insights.current7d.savingsRateBps === null
          ? null
          : Math.round(insights.current7d.savingsRateBps / 100),
      savingsDeltaPct:
        insights.current7d.savingsRateDeltaBps === null
          ? null
          : Math.round(insights.current7d.savingsRateDeltaBps / 100),
      dailySpending: insights.current7d.days.map((day) => ({
        day: day.dayIso,
        spentCents: day.netSpendingUsdCents,
        dotHeight: day.dotHeight,
        isPeak: day.isPeak,
      })),
      categories: insights.topCategories7d.map((cat) => ({
        category: cat.category,
        spentCents: cat.netSpendingUsdCents,
        sharePct: cat.sharePct,
      })),
      weeklyTrend: insights.weeks28d.map((week, idx) => ({
        label: idx === 3 ? 'current' : `W-${3 - idx}`,
        spentCents: week.netSpendingUsdCents,
        savingsRatePct: week.savingsRateBps === null ? null : Math.round(week.savingsRateBps / 100),
      })),
      insights,
      uiSpec,
      whatsappCard,
      _meta: {
        ui: {
          resourceUri: WALLET_INSIGHTS_UI_RESOURCE_URI,
        },
      },
    };
  },

  async 'approvals.list_pending'(ctx, args) {
    const rawStatus = asOptionalString(args['status']) ?? 'pending';
    const requestedStatus: ApprovalStatus = VALID_APPROVAL_STATUSES.has(rawStatus as ApprovalStatus)
      ? (rawStatus as ApprovalStatus)
      : 'pending';
    const fields = asStringArray(args['fields']);
    const limit = asOptionalInteger(args['limit'], 25, 1, 100);
    const cursor = asOptionalString(args['cursor']);
    const customerId =
      (await lookupCustomerWalletForContext(ctx))?.customerId ?? getCustomerId(ctx);
    const all = (await ctx.store.listPendingApprovals(ctx.workspaceId, requestedStatus))
      .filter((item) => ownsApproval(ctx, customerId, item))
      .map(
        ({
          id,
          actionType,
          summary,
          amountCents,
          currency,
          status,
          createdAt,
          expiresAt,
          decidedAt,
        }) => ({
          id,
          actionType,
          summary,
          amountCents,
          currency,
          status,
          createdAt,
          expiresAt,
          decidedAt,
        })
      );
    const page = paginate(all, cursor, limit);
    return {
      approvals: projectFields(page.items as unknown as Record<string, unknown>[], fields),
      count: page.items.length,
      total: all.length,
      nextCursor: page.nextCursor,
    };
  },

  async 'memory.recall'(ctx, args) {
    const query = asRequiredString(args['query'], 'query');
    const limit = asOptionalInteger(args['limit'], 5, 1, 20);
    const entries = await withMemoryBackend(ctx.memoryBackend, async (memory) => {
      const results = await memory.recall({ query, limit });
      return results.slice(0, limit).map((entry) => {
        if (
          entry.workspaceId !== ctx.workspaceId ||
          entry.scope !== ctx.scope ||
          (ctx.scope === 'personal' && entry.actorId !== getCustomerId(ctx))
        ) {
          throw new Error('Memory scope mismatch.');
        }
        const { id, content, category, tags, createdAt } = entry;
        return { id, content, category, tags, createdAt };
      });
    });
    return { scope: ctx.scope, entries, count: entries.length };
  },

  async 'session.context'(ctx) {
    const workspace = await ctx.store.getWorkspace(ctx.workspaceId);
    return {
      workspaceId: ctx.workspaceId,
      workspaceName: workspace?.name ?? ctx.workspaceId,
      actorId: ctx.actorId,
      scope: ctx.scope,
      channel: ctx.channel,
      readOnly: ctx.readOnly,
    };
  },

  async 'session.self_test'(ctx) {
    const workspace = await ctx.store.getWorkspace(ctx.workspaceId);
    return {
      ok: true,
      sideEffects: 'none',
      readOnly: ctx.readOnly,
      workspaceReachable: workspace !== null,
    };
  },
};

const CANONICAL_TOOL_NAMES = CANONICAL_TOOL_CATALOG.map((descriptor) => descriptor.name);
const CANONICAL_TOOL_NAME_SET = new Set(CANONICAL_TOOL_NAMES);
const HANDLER_NAMES = Object.keys(CANONICAL_TOOL_HANDLERS);
const HANDLER_NAME_SET = new Set(HANDLER_NAMES);
const MISSING_HANDLERS = CANONICAL_TOOL_NAMES.filter((name) => !HANDLER_NAME_SET.has(name));
const ORPHAN_HANDLERS = HANDLER_NAMES.filter((name) => !CANONICAL_TOOL_NAME_SET.has(name));
if (MISSING_HANDLERS.length > 0 || ORPHAN_HANDLERS.length > 0) {
  throw new Error(
    `CANONICAL_TOOL_HANDLERS bijection failed. Missing: [${MISSING_HANDLERS.join(', ')}]. Orphan: [${ORPHAN_HANDLERS.join(', ')}].`
  );
}

export function requireCanonicalToolCall(
  toolName: string,
  args: unknown,
  access: { readonly readOnly: boolean; readonly toolsets?: readonly KnownToolset[] }
) {
  const call = validateCanonicalToolCall(toolName, args, access);
  if (!call.ok) {
    throw new ToolExecutionError(
      `${call.code}: ${call.message}`,
      call.status,
      call.code,
      call.details
    );
  }
  return call;
}

export async function executeCanonicalTool(
  ctx: ToolExecutorContext,
  toolName: string,
  args: Record<string, unknown> = {}
): Promise<Record<string, unknown>> {
  const { name } = requireCanonicalToolCall(toolName, args, ctx).tool;
  ctx.onToolCall?.(name);

  try {
    return await CANONICAL_TOOL_HANDLERS[name]!(ctx, args);
  } catch (err) {
    if (err instanceof ToolExecutionError) {
      throw err;
    }
    if (isProviderNotConfiguredError(err)) {
      throw new ToolExecutionError(err.message, 503, 'PROVIDER_NOT_CONFIGURED', {
        provider: err.provider,
        missingEnvVars: [...err.missingEnvVars],
      });
    }
    throw err;
  }
}
