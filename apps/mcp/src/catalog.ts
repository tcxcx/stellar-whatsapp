import {
  type BeneficiaryDeliveryRail,
  type HarnessStore,
  hashSecretToken,
  type OpsItemRecord,
  type PendingApprovalRecord,
  type RemittanceSettlementRecord,
  type SessionDelegationScopeKind,
  type WalletApprovalSessionKind,
} from '@stellar-whatsapp/db';
import { createDiditKycClient } from '@stellar-whatsapp/didit';
import {
  CANONICAL_TOOL_CATALOG,
  type CanonicalToolDescriptor,
  type HarnessScope,
  KNOWN_TOOLSETS,
  type KnownToolset,
  type StrictFlatObjectSchema,
  type StrictJsonSchemaProperty,
} from '@stellar-whatsapp/harness';
import {
  formatLocaleMoney,
  formatTemplate,
  getMessages,
  LOCALE_CATALOG,
  resolveLanguageCode,
} from '@stellar-whatsapp/i18n';
import {
  createInMemoryPersonalWalletStore,
  createScopedInMemoryBackend,
  formatExplainedTransactionReply,
  loadPersonalWalletProfile,
  normalizeResponseMode,
  normalizeResponseStyle,
  normalizeStellarPathAsset,
  normalizeWalletLanguage,
  type PersonalWalletMemoryStore,
  resolveContactFromProfile,
  resolveScopedStellarEndpoints,
  resolveStellarNetworkArg,
  saveWalletContactAlias,
  screenStellarCounterparty,
  type TurnMemoryBackend,
  type TurnMemoryEntry,
  updatePersonalWalletPreferences,
  type WalletEntityTrust,
} from '@stellar-whatsapp/intelligence';
import {
  CORRIDOR_CATALOG,
  createCardOnrampClient,
  createReloadlyBillPayClient,
  createReloadlyTopupClient,
  type DeliveryRail,
  isRemittanceCountryCode,
  listCorridors,
  ProviderNotConfiguredError,
  quoteEcuadorOfframp,
  quoteRemittanceCorridor,
  type RemittanceCountryCode,
  validateEcuadorCedulaOrRuc,
  validateMexicanClabe,
} from '@stellar-whatsapp/ramp-core';
import {
  createStellarRavenKnowledgeProvider,
  type StellarRavenKnowledgeProvider,
} from '@stellar-whatsapp/stellar-raven';
import {
  buildQuoteCardUiSpec,
  buildReceiptCardUiSpec,
  buildTransferTimelineUiSpec,
} from '@stellar-whatsapp/ui/mcp-app-html';
import type { ReceiptCardStatus, TransferTimelineStep } from '@stellar-whatsapp/ui/json-render';
import type { CanonicalTransferIntent } from '@stellar-whatsapp/wallet-core';
import { evaluateWalletPolicy, type WalletPolicyConfig } from '@stellar-whatsapp/wallet-policy';
import {
  detectHandleAddressChange,
  discoverStellarAnchor,
  explainStellarTransaction,
  getStellarNetworkContracts,
  getStellarYieldVault,
  listStellarYieldVaults,
  listVerifiedStellarAnchors,
  normalizeSafeAnchorDomain,
  quoteNativeStellarPath,
  resolveStellarHandle,
  type StellarNetwork,
} from '@stellar-whatsapp/wallet-stellar';
import { resolveLiveCustomerBalances } from './balances';

export {
  KNOWN_TOOLSETS,
  type KnownToolset,
  type StrictFlatObjectSchema,
  type StrictJsonSchemaProperty,
};

export interface CatalogServiceFetcher {
  fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response>;
}

export interface CatalogAudioTranscriber {
  (input: { readonly mediaId: string; readonly languageHint?: string }): Promise<{
    readonly mediaId: string;
    readonly transcript: string;
    readonly provider: string;
    readonly mimeType: string;
    readonly sizeBytes: number;
  }>;
}

export interface CatalogMediaDocumentParser {
  (input: {
    readonly mediaId: string;
    readonly documentHint?: 'bank_slip' | 'utility_bill' | 'id_document' | 'receipt' | 'general';
    readonly languageHint?: string;
  }): Promise<{
    readonly mediaId: string;
    readonly mimeType: string;
    readonly documentType: string;
    readonly extractedFields: Record<string, string>;
    readonly summary: string;
  }>;
}

export interface CatalogProviderConfig {
  readonly diditApiKey?: string;
  readonly diditWorkflowId?: string;
  readonly diditCallbackUrl?: string;
  readonly reloadlyClientId?: string;
  readonly reloadlyClientSecret?: string;
  readonly reloadlySandbox?: boolean;
  readonly stripeSecretKey?: string;
  readonly coinbaseOnrampAppId?: string;
  readonly coinbaseOnrampApiKey?: string;
  readonly approvalPublicUrl?: string;
  readonly publicAppUrl?: string;
  readonly arcRpcUrl?: string;
  readonly goldskyEdgeApiKey?: string;
}

export interface CatalogExecutionContext {
  readonly store: HarnessStore;
  readonly memoryBackend: TurnMemoryBackend;
  readonly personalWalletStore: PersonalWalletMemoryStore;
  readonly workspaceId: string;
  readonly actorId: string;
  readonly scope: HarnessScope;
  readonly channel: string;
  readonly readOnly: boolean;
  readonly httpBackend?: CatalogHttpBackend;
  readonly rampService?: CatalogServiceFetcher;
  readonly fxService?: CatalogServiceFetcher;
  readonly approvalService?: CatalogServiceFetcher;
  readonly transcribeAudio?: CatalogAudioTranscriber;
  readonly parseMediaDocument?: CatalogMediaDocumentParser;
  readonly providers?: CatalogProviderConfig;
  readonly onBackendCall?: (toolName: string) => void;
  readonly stellarNetwork?: StellarNetwork;
  readonly sorobanRpcUrl?: string;
  readonly horizonUrl?: string;
  readonly ravenProvider?: StellarRavenKnowledgeProvider | null;
  readonly ravenToken?: string;
  readonly ravenEndpoint?: string;
  readonly fetchImpl?: typeof fetch;
}

export interface CatalogHttpBackend {
  execute(input: {
    readonly tool: string;
    readonly args: Record<string, unknown>;
    readonly workspaceId: string;
    readonly actorId: string;
    readonly scope: HarnessScope;
    readonly readOnly: boolean;
  }): Promise<unknown>;
}

export type CatalogToolHandler = (
  ctx: CatalogExecutionContext,
  args: Record<string, unknown>
) => Promise<Record<string, unknown>>;

export interface CatalogToolDefinition extends CanonicalToolDescriptor {
  readonly handler: CatalogToolHandler;
}

const DEFAULT_APPROVAL_PUBLIC_URL = 'https://approve.pasillo.app';
const DEFAULT_PUBLIC_APP_URL = 'https://pasillo.app';

const DEFAULT_WALLET_POLICY: WalletPolicyConfig = {
  maxSingleTransferCents: 250_000,
  maxDailyVolumeCents: 500_000,
  dailySpentCents: 0,
  requirePasskeyAboveCents: 10_000,
  allowedNetworks: ['stellar-testnet', 'stellar-mainnet', 'arc-testnet', 'arc-mainnet'],
};

const PHONE_PREFIX_COUNTRY_MAP: ReadonlyArray<readonly [string, string]> = [
  ['593', 'EC'],
  ['502', 'GT'],
  ['503', 'SV'],
  ['504', 'HN'],
  ['505', 'NI'],
  ['506', 'CR'],
  ['1809', 'DO'],
  ['1829', 'DO'],
  ['1849', 'DO'],
  ['52', 'MX'],
  ['57', 'CO'],
  ['55', 'BR'],
  ['51', 'PE'],
  ['1', 'US'],
];

function asOptionalString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

function asRequiredString(value: unknown, field: string): string {
  const str = asOptionalString(value);
  if (!str) {
    throw new Error(`Missing required string field "${field}".`);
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

function resolveOptionalPositiveCents(rawCents: unknown, rawAmount: unknown): number | undefined {
  if (typeof rawCents === 'number' && Number.isFinite(rawCents) && rawCents > 0) {
    return Math.max(1, Math.round(rawCents));
  }
  if (typeof rawAmount === 'number' && Number.isFinite(rawAmount) && rawAmount > 0) {
    return Math.max(1, Math.round(rawAmount * 100));
  }
  if (typeof rawAmount === 'string') {
    const parsed = Number.parseFloat(rawAmount.replace(/[,$\s€£]/g, ''));
    if (Number.isFinite(parsed) && parsed > 0) {
      return Math.max(1, Math.round(parsed * 100));
    }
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
  const code = currency.trim().toUpperCase();
  const prefix = code === 'EUR' ? '€' : code === 'GBP' ? '£' : '$';
  return `${prefix}${(cents / 100).toFixed(2)} ${code}`;
}

function inferCountryCodeFromPhone(phoneNumber: string, explicit?: string): string {
  const trimmedExplicit = explicit?.trim().toUpperCase();
  if (trimmedExplicit && /^[A-Z]{2}$/.test(trimmedExplicit)) {
    return trimmedExplicit;
  }
  const digits = phoneNumber.replace(/[^\d]/g, '');
  for (const [prefix, country] of PHONE_PREFIX_COUNTRY_MAP) {
    if (digits.startsWith(prefix)) {
      return country;
    }
  }
  throw new Error(
    'VALIDATION_ERROR: Could not infer ISO-3166 alpha-2 countryCode from phoneNumber; pass countryCode explicitly.'
  );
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
    throw new Error(
      `VALIDATION_ERROR: Unsupported remittance destination country "${receiveCountry}".`
    );
  }
  if (corridor) {
    const parts = corridor.trim().toUpperCase().split('-');
    const dest = parts[parts.length - 1] ?? '';
    if (isRemittanceCountryCode(dest)) {
      return dest;
    }
    throw new Error(`VALIDATION_ERROR: Unsupported remittance corridor "${corridor}".`);
  }
  return 'EC';
}

function mapPayoutMethodToDeliveryRail(payoutMethod: string | undefined): DeliveryRail {
  if (payoutMethod === 'cash_pickup') return 'cash_pickup';
  if (payoutMethod === 'mobile_wallet' || payoutMethod === 'stellar_wallet') return 'mobile_wallet';
  return 'bank_deposit';
}

function resolveApprovalBaseUrl(ctx: CatalogExecutionContext): string {
  return (ctx.providers?.approvalPublicUrl?.trim() || DEFAULT_APPROVAL_PUBLIC_URL).replace(
    /\/+$/,
    ''
  );
}

function resolvePublicAppUrl(ctx: CatalogExecutionContext): string {
  return (ctx.providers?.publicAppUrl?.trim() || DEFAULT_PUBLIC_APP_URL).replace(/\/+$/, '');
}

async function fetchLiveFxRateIfAvailable(
  ctx: CatalogExecutionContext,
  fromCurrency: string,
  toCurrency: string
): Promise<number | undefined> {
  if (fromCurrency === toCurrency) return 1.0;
  if (!ctx.fxService) return undefined;
  try {
    const res = await ctx.fxService.fetch('https://fx.internal/v1/fx/quote', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        fromCurrency,
        toCurrency,
        amount: '100.00',
      }),
    });
    if (!res.ok) return undefined;
    const json = (await res.json()) as {
      rate?: unknown;
      fxRate?: unknown;
      quote?: { rate?: unknown; fxRate?: unknown };
    };
    const candidate = json.rate ?? json.fxRate ?? json.quote?.rate ?? json.quote?.fxRate;
    const parsed =
      typeof candidate === 'number'
        ? candidate
        : typeof candidate === 'string'
          ? Number.parseFloat(candidate)
          : Number.NaN;
    return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
  } catch {
    return undefined;
  }
}

async function quoteRemittanceForCountry(
  ctx: CatalogExecutionContext,
  input: {
    readonly sendAmountCents: number;
    readonly sendCurrency: 'USD' | 'EUR';
    readonly destinationCountry: RemittanceCountryCode;
    readonly deliveryRail: DeliveryRail;
  }
): Promise<{
  readonly quoteId: string;
  readonly corridor: string;
  readonly destinationCountry: RemittanceCountryCode;
  readonly countryName: string;
  readonly deliveryRail: DeliveryRail;
  readonly sendCurrency: 'USD' | 'EUR';
  readonly receiveCurrency: string;
  readonly sendAmountCents: number;
  readonly feeCents: number;
  readonly feeBps: number;
  readonly fxRate: string;
  readonly receiveAmountCents: number;
  readonly expiresAt: string;
}> {
  if (input.destinationCountry === 'EC') {
    const quote = quoteEcuadorOfframp({
      sendAmountCents: input.sendAmountCents,
      sendCurrency: input.sendCurrency,
    });
    return {
      quoteId: quote.quoteId,
      corridor: quote.corridor,
      destinationCountry: 'EC',
      countryName: CORRIDOR_CATALOG.EC.countryName,
      deliveryRail: input.deliveryRail,
      sendCurrency: quote.sendCurrency,
      receiveCurrency: quote.receiveCurrency,
      sendAmountCents: quote.sendAmountCents,
      feeCents: quote.feeCents,
      feeBps: quote.feeBps,
      fxRate: quote.fxRate,
      receiveAmountCents: quote.receiveAmountCents,
      expiresAt: quote.expiresAt,
    };
  }

  const spec = CORRIDOR_CATALOG[input.destinationCountry];
  const needsFx = input.sendCurrency !== spec.receiveCurrency;
  const liveFxRate = needsFx
    ? await fetchLiveFxRateIfAvailable(ctx, input.sendCurrency, spec.receiveCurrency)
    : 1.0;

  if (needsFx && liveFxRate === undefined) {
    throw new ProviderNotConfiguredError(
      'FX_QUOTE_SERVICE',
      ['FX'],
      `Live FX rate service is required for ${input.sendCurrency}->${spec.receiveCurrency} (${spec.countryCode}) corridor quotes.`
    );
  }

  const quote = quoteRemittanceCorridor({
    sendAmountCents: input.sendAmountCents,
    sendCurrency: input.sendCurrency,
    destinationCountry: input.destinationCountry,
    deliveryRail: input.deliveryRail,
    ...(liveFxRate !== undefined ? { liveFxRate } : {}),
  });

  return {
    quoteId: quote.quoteId,
    corridor: quote.corridor,
    destinationCountry: quote.destinationCountry,
    countryName: quote.countryName,
    deliveryRail: quote.deliveryRail,
    sendCurrency: quote.sendCurrency,
    receiveCurrency: quote.receiveCurrency,
    sendAmountCents: quote.sendAmountCents,
    feeCents: quote.feeCents,
    feeBps: quote.feeBps,
    fxRate: quote.fxRate,
    receiveAmountCents: quote.receiveAmountCents,
    expiresAt: quote.expiresAt,
  };
}

interface ElicitationSessionResult {
  readonly intentId: string;
  readonly url: string;
  readonly expiresAt: string;
  readonly mode: 'url';
  readonly ceremony: 'webauthn_passkey';
}

async function createPasskeyApprovalElicitation(
  ctx: CatalogExecutionContext,
  input: {
    readonly approval: PendingApprovalRecord;
    readonly sessionKind: WalletApprovalSessionKind;
    readonly recipientDisplayName: string;
    readonly bankDisplayName: string;
    readonly destinationCity: string;
    readonly prepared: Record<string, unknown>;
    readonly simulation?: Record<string, unknown>;
    readonly locale?: string;
  }
): Promise<ElicitationSessionResult> {
  const baseUrl = resolveApprovalBaseUrl(ctx);
  const expiresAt = input.approval.expiresAt;

  if (ctx.approvalService) {
    try {
      const res = await ctx.approvalService.fetch(
        'https://approval.internal/v1/approvals/intents',
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            customerId: ctx.actorId,
            approvalId: input.approval.id,
            workspaceId: ctx.workspaceId,
            sessionKind: input.sessionKind,
            recipientDisplayName: input.recipientDisplayName,
            bankDisplayName: input.bankDisplayName,
            destinationCity: input.destinationCity,
            prepared: input.prepared,
            simulation: input.simulation ?? { ok: true },
            locale: input.locale ?? 'es',
          }),
        }
      );
      if (res.ok) {
        const data = (await res.json()) as {
          intentId?: string;
          approvalUrl?: string;
          expiresAt?: string;
        };
        if (data.intentId && data.approvalUrl) {
          let finalUrl = data.approvalUrl;
          try {
            const parsed = new URL(data.approvalUrl);
            finalUrl = `${baseUrl}${parsed.pathname}${parsed.search}`;
          } catch {
            finalUrl = data.approvalUrl;
          }
          return {
            mode: 'url',
            url: finalUrl,
            ceremony: 'webauthn_passkey',
            expiresAt: data.expiresAt ?? expiresAt,
            intentId: data.intentId,
          };
        }
      }
    } catch {
      // Fall back to direct D1 approval session persistence.
    }
  }

  const intentId = `int_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
  const rawToken = crypto.randomUUID().replace(/-/g, '');
  const tokenHash = await hashSecretToken(rawToken, 'wallet-approval:v1');

  await Promise.all([
    ctx.store.createApprovalIntent({
      approvalId: input.approval.id,
      workspaceId: ctx.workspaceId,
      userId: ctx.actorId,
      tokenHash,
      channel: ctx.channel,
      ttlSeconds: 900,
    }),
    ctx.store.saveWalletApprovalSession({
      intentId,
      approvalId: input.approval.id,
      workspaceId: ctx.workspaceId,
      customerId: ctx.actorId,
      sessionKind: input.sessionKind,
      tokenHash,
      channelThreadId: null,
      recipientDisplayName: input.recipientDisplayName,
      bankDisplayName: input.bankDisplayName,
      destinationCity: input.destinationCity,
      prepared: input.prepared,
      simulation: input.simulation ?? { ok: true },
      steps: [],
      executionResult: null,
      locale: input.locale ?? 'es',
      expiresAt,
      consumedAt: null,
    }),
  ]);

  return {
    mode: 'url',
    url: `${baseUrl}/approve/${intentId}?token=${rawToken}`,
    ceremony: 'webauthn_passkey',
    expiresAt,
    intentId,
  };
}

function buildSettlementTimelineSteps(
  settlement: RemittanceSettlementRecord
): TransferTimelineStep[] {
  const status = settlement.status.toLowerCase();
  const isPaid = status === 'paid' || status === 'confirmed' || status === 'completed';
  const isFailed = status === 'failed' || status === 'cancelled' || status === 'rejected';
  const hasOnchain =
    Boolean(settlement.walletTxHash) ||
    isPaid ||
    status === 'bank_payout_pending' ||
    status === 'circle_mint_redeemed' ||
    status === 'fx_converted' ||
    status === 'wallet_submitted';
  const isProcessingPayout =
    status === 'bank_payout_pending' ||
    status === 'circle_mint_redeemed' ||
    status === 'fx_converted' ||
    status === 'processing';

  return [
    {
      id: 'quoted',
      label: 'Quote locked & staged',
      status: 'completed',
      timestamp: settlement.createdAt,
      detail: `${formatMoneyAmount(settlement.sendAmountCents, settlement.sendCurrency)} via ${settlement.corridor}`,
    },
    {
      id: 'authorized',
      label: 'Passkey authorization & on-chain settlement',
      status: hasOnchain ? 'completed' : isFailed ? 'failed' : 'active',
      ...(settlement.walletTxHash
        ? { detail: `Tx ${settlement.walletTxHash.slice(0, 12)}...` }
        : {}),
    },
    {
      id: 'payout',
      label: 'Local bank / partner payout',
      status: isPaid
        ? 'completed'
        : isFailed
          ? 'failed'
          : isProcessingPayout
            ? 'active'
            : 'pending',
      ...(settlement.providerReference ? { detail: `Ref ${settlement.providerReference}` } : {}),
    },
    {
      id: 'delivered',
      label: 'Delivered to recipient',
      status: isPaid ? 'completed' : isFailed ? 'failed' : 'pending',
      timestamp: isPaid ? settlement.updatedAt : undefined,
      ...(settlement.errorMessage ? { detail: settlement.errorMessage } : {}),
    },
  ];
}

function mapSettlementStatusToReceiptStatus(status: string): ReceiptCardStatus {
  const lower = status.toLowerCase();
  if (lower === 'paid' || lower === 'confirmed' || lower === 'completed') return 'paid';
  if (lower === 'failed' || lower === 'rejected' || lower === 'cancelled') return 'failed';
  if (
    lower === 'processing' ||
    lower === 'wallet_submitted' ||
    lower === 'fx_converted' ||
    lower === 'circle_mint_redeemed' ||
    lower === 'bank_payout_pending'
  ) {
    return 'processing';
  }
  return 'pending';
}

function resolveContextRavenProvider(
  ctx: CatalogExecutionContext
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

async function resolveActorProfileAndLang(ctx: CatalogExecutionContext, explicitLocale?: string) {
  const [profile, wallet] = await Promise.all([
    loadPersonalWalletProfile(ctx.personalWalletStore),
    ctx.store.getCustomerWallet(ctx.actorId),
  ]);
  const activeLang = resolveLanguageCode(
    explicitLocale ?? profile?.language ?? profile?.locale ?? wallet?.locale,
    'en'
  );
  return { profile, wallet, activeLang };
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

function maskAccountLast4(accountNumber: string | null | undefined): string | undefined {
  const cleaned = accountNumber?.replace(/\s+/g, '');
  if (!cleaned) return undefined;
  return cleaned.length <= 4 ? cleaned : cleaned.slice(-4);
}

function resolveScopeKind(allowedActions: readonly string[]): SessionDelegationScopeKind {
  if (allowedActions.length === 0) return 'all_bounded';
  const joined = allowedActions.join(',').toLowerCase();
  if (allowedActions.length === 1 && joined.includes('topup')) return 'topup';
  if (allowedActions.length === 1 && joined.includes('remit')) return 'remittance';
  if (allowedActions.length === 1 && (joined.includes('fx') || joined.includes('convert'))) {
    return 'fx_convert';
  }
  return 'all_bounded';
}

const TOOL_HANDLERS: Readonly<Record<string, CatalogToolHandler>> = {
  async 'whatsapp.list_threads'(ctx, args) {
    const fields = asStringArray(args['fields']);
    const limit = asOptionalInteger(args['limit'], 25, 1, 100);
    const cursor = asOptionalString(args['cursor']);
    const all = await ctx.store.listChannelIdentities(ctx.workspaceId);
    const page = paginate(all, cursor, limit);
    return {
      threads: projectFields(page.items as unknown as Record<string, unknown>[], fields),
      count: page.items.length,
      total: all.length,
      nextCursor: page.nextCursor,
    };
  },

  async 'whatsapp.list_items'(ctx, args) {
    const status = asOptionalString(args['status']) as OpsItemRecord['status'] | undefined;
    const fields = asStringArray(args['fields']);
    const limit = asOptionalInteger(args['limit'], 25, 1, 100);
    const cursor = asOptionalString(args['cursor']);
    const all = await ctx.store.listOpsItems(ctx.workspaceId, status);
    const page = paginate(all, cursor, limit);
    return {
      items: projectFields(page.items as unknown as Record<string, unknown>[], fields),
      count: page.items.length,
      total: all.length,
      nextCursor: page.nextCursor,
    };
  },

  async 'whatsapp.get_summary'(ctx) {
    const [workspace, threads, items, pending] = await Promise.all([
      ctx.store.getWorkspace(ctx.workspaceId),
      ctx.store.listChannelIdentities(ctx.workspaceId),
      ctx.store.listOpsItems(ctx.workspaceId),
      ctx.store.listPendingApprovals(ctx.workspaceId, 'pending'),
    ]);
    const totalAmountCents = items.reduce((sum, item) => sum + item.amountCents, 0);
    return {
      workspaceId: ctx.workspaceId,
      workspaceName: workspace?.name ?? ctx.workspaceId,
      currency: workspace?.currency ?? 'USD',
      linkedWhatsAppCount: threads.length,
      itemCount: items.length,
      openCount: items.filter((i) => i.status === 'open').length,
      draftCount: items.filter((i) => i.status === 'draft').length,
      pendingApprovalsCount: pending.length,
      totalAmountCents,
    };
  },

  async 'whatsapp.get_wallet'(ctx, args) {
    const requestedNetwork = asOptionalString(args['network'])
      ? resolveStellarNetworkArg(args['network'], ctx.stellarNetwork ?? 'stellar-testnet')
      : ctx.stellarNetwork;
    const live = await resolveLiveCustomerBalances({
      store: ctx.store,
      workspaceId: ctx.workspaceId,
      actorId: ctx.actorId,
      scope: ctx.scope,
      stellarNetwork: requestedNetwork,
      sorobanRpcUrl: ctx.sorobanRpcUrl,
      horizonUrl: ctx.horizonUrl,
      arcRpcUrl: ctx.providers?.arcRpcUrl,
      goldskyEdgeApiKey: ctx.providers?.goldskyEdgeApiKey,
      fetchImpl: ctx.fetchImpl,
    });
    if (!live.walletLinked || !live.wallet) {
      return {
        available: false,
        wallet: null,
        balances: [],
        totalDisplayUsdCents: 0,
      };
    }
    return {
      available: true,
      wallet: {
        customerId: live.wallet.customerId,
        stellarAddress: live.wallet.stellarAddress,
        ...(live.wallet.arcAddress ? { arcAddress: live.wallet.arcAddress } : {}),
        deployed: live.wallet.stellarDeployed,
        network: live.stellarNetwork,
        ...(live.stellarExplorerUrl ? { explorerUrl: live.stellarExplorerUrl } : {}),
      },
      balances: live.currencies.map((c) => ({
        currency: c.currency,
        availableCents: c.availableCents,
      })),
      totalDisplayUsdCents: live.totalUsdCents,
    };
  },

  async 'whatsapp.get_balance'(ctx, args) {
    const preferredCurrency = asOptionalString(args['currency'])?.toUpperCase() ?? 'USD';
    const live = await resolveLiveCustomerBalances({
      store: ctx.store,
      workspaceId: ctx.workspaceId,
      actorId: ctx.actorId,
      scope: ctx.scope,
      stellarNetwork: ctx.stellarNetwork,
      sorobanRpcUrl: ctx.sorobanRpcUrl,
      horizonUrl: ctx.horizonUrl,
      arcRpcUrl: ctx.providers?.arcRpcUrl,
      goldskyEdgeApiKey: ctx.providers?.goldskyEdgeApiKey,
      fetchImpl: ctx.fetchImpl,
    });
    return {
      available: live.walletLinked,
      preferredCurrency,
      totalDisplayUsdCents: live.totalUsdCents,
      balances: live.balances.map((b) => ({
        currency: b.currency,
        availableCents: b.availableCents,
        assetCode: b.assetCode,
      })),
    };
  },

  async 'whatsapp.parse_media_document'(ctx, args) {
    const mediaId = asRequiredString(args['mediaId'], 'mediaId');
    const hintRaw = asOptionalString(args['documentHint']);
    const documentHint =
      hintRaw === 'bank_slip' ||
      hintRaw === 'utility_bill' ||
      hintRaw === 'id_document' ||
      hintRaw === 'receipt' ||
      hintRaw === 'general'
        ? hintRaw
        : undefined;
    const languageHint = asOptionalString(args['languageHint']);
    if (!ctx.parseMediaDocument) {
      throw new Error(
        'VISION_NOT_CONFIGURED: Media document vision parser is not configured. Provide WHATSAPP_ACCESS_TOKEN and GOOGLE_API_KEY (or OPENAI_API_KEY).'
      );
    }
    return ctx.parseMediaDocument({
      mediaId,
      ...(documentHint ? { documentHint } : {}),
      ...(languageHint ? { languageHint } : {}),
    });
  },

  async 'whatsapp.draft_message'(ctx, args) {
    const title = asRequiredString(args['title'], 'title');
    const recipientWaId = asOptionalString(args['recipientWaId']);
    const body = asOptionalString(args['body']);
    const counterparty = asOptionalString(args['counterparty']) ?? recipientWaId ?? null;
    const amountCents = asOptionalInteger(args['amountCents'], 0, 0);
    const currency = asOptionalString(args['currency']) ?? 'USD';

    const item = await ctx.store.createOpsItem({
      workspaceId: ctx.workspaceId,
      createdByUserId: ctx.actorId,
      kind: 'whatsapp_draft',
      title,
      counterparty,
      amountCents,
      currency,
      status: 'draft',
      metadata: {
        channel: 'whatsapp',
        ...(recipientWaId ? { recipientWaId } : {}),
        ...(body ? { body } : {}),
      },
    });
    await ctx.store.recordAuditEvent({
      workspaceId: ctx.workspaceId,
      actorUserId: ctx.actorId,
      category: 'whatsapp',
      action: 'whatsapp.draft_message',
      targetType: 'ops_item',
      targetId: item.id,
      metadata: { channel: ctx.channel, ...(recipientWaId ? { recipientWaId } : {}) },
    });
    return { item };
  },

  async 'whatsapp.stage_transfer'(ctx, args) {
    const counterparty = asRequiredString(args['counterparty'], 'counterparty');
    const amountCents = asOptionalInteger(args['amountCents'], 0, 1);
    if (amountCents < 1) {
      throw new Error('amountCents must be a positive integer.');
    }
    const currency = asOptionalString(args['currency']) ?? 'USD';
    const asset = (asOptionalString(args['asset']) ?? 'USDC').toUpperCase();
    const network = asOptionalString(args['network']) ?? 'stellar-testnet';
    const destinationAddress = asOptionalString(args['destinationAddress']);
    const recipientWaId = asOptionalString(args['recipientWaId']);
    const recipientDisplayName = asOptionalString(args['recipientDisplayName']);
    const bankDisplayName = asOptionalString(args['bankDisplayName']);
    const destinationCity = asOptionalString(args['destinationCity']);
    const handle = asOptionalString(args['handle']);
    const kind = asOptionalString(args['kind']);
    const memo = asOptionalString(args['memo']);
    const reference = asOptionalString(args['reference']);
    const summary =
      asOptionalString(args['summary']) ??
      `Send $${(amountCents / 100).toFixed(2)} ${currency} (${asset} on ${network}) to ${counterparty} via WhatsApp`;

    const approval = await ctx.store.stageApproval({
      workspaceId: ctx.workspaceId,
      createdByUserId: ctx.actorId,
      actionType: 'whatsapp.execute_transfer',
      summary,
      amountCents,
      currency,
      payload: {
        counterparty,
        asset,
        network,
        ...(destinationAddress ? { destinationAddress } : {}),
        ...(recipientWaId ? { recipientWaId } : {}),
        ...(recipientDisplayName ? { recipientDisplayName } : {}),
        ...(bankDisplayName ? { bankDisplayName } : {}),
        ...(destinationCity ? { destinationCity } : {}),
        ...(handle ? { handle } : {}),
        ...(kind ? { kind } : {}),
        ...(memo ? { memo } : {}),
        ...(reference ? { reference } : {}),
      },
      sourceChannel: ctx.channel,
    });
    await ctx.store.recordAuditEvent({
      workspaceId: ctx.workspaceId,
      actorUserId: ctx.actorId,
      category: 'approval',
      action: 'whatsapp.stage_transfer',
      targetType: 'pending_approval',
      targetId: approval.id,
      metadata: { amountCents, counterparty, asset, network, channel: ctx.channel },
    });
    return { approval };
  },

  async 'whatsapp.stage_outbound'(ctx, args) {
    const recipientWaId = asRequiredString(args['recipientWaId'], 'recipientWaId');
    const body = asRequiredString(args['body'], 'body');
    const summary =
      asOptionalString(args['summary']) ??
      `Send WhatsApp message to ${recipientWaId}: "${body.slice(0, 80)}"`;

    const approval = await ctx.store.stageApproval({
      workspaceId: ctx.workspaceId,
      createdByUserId: ctx.actorId,
      actionType: 'whatsapp.send_message',
      summary,
      amountCents: 0,
      currency: 'USD',
      payload: { recipientWaId, body, channel: 'whatsapp' },
      sourceChannel: ctx.channel,
    });
    await ctx.store.recordAuditEvent({
      workspaceId: ctx.workspaceId,
      actorUserId: ctx.actorId,
      category: 'approval',
      action: 'whatsapp.stage_outbound',
      targetType: 'pending_approval',
      targetId: approval.id,
      metadata: { recipientWaId, channel: ctx.channel },
    });
    return { approval };
  },

  async 'whatsapp.stage_fx_convert'(ctx, args) {
    const amountCents = asOptionalInteger(args['amountCents'], 0, 1);
    if (amountCents < 1) {
      throw new Error('amountCents must be a positive integer.');
    }
    const fromCurrency = (asOptionalString(args['fromCurrency']) ?? 'USD').toUpperCase();
    const toCurrency = asRequiredString(args['toCurrency'], 'toCurrency').toUpperCase();
    const direction = fromCurrency === 'USD' ? 'stellar_to_arc_fx' : 'arc_fx_to_stellar';
    const summary =
      asOptionalString(args['summary']) ??
      `Convert $${(amountCents / 100).toFixed(2)} ${fromCurrency} (${fromCurrency} -> ${toCurrency})`;

    const approval = await ctx.store.stageApproval({
      workspaceId: ctx.workspaceId,
      createdByUserId: ctx.actorId,
      actionType: 'multicurrency_fx_convert',
      summary,
      amountCents,
      currency: fromCurrency,
      payload: {
        kind: 'multicurrency_fx_convert',
        fromCurrency,
        toCurrency,
        amountCents,
        direction,
      },
      sourceChannel: ctx.channel,
    });
    await ctx.store.recordAuditEvent({
      workspaceId: ctx.workspaceId,
      actorUserId: ctx.actorId,
      category: 'approval',
      action: 'whatsapp.stage_fx_convert',
      targetType: 'pending_approval',
      targetId: approval.id,
      metadata: { amountCents, fromCurrency, toCurrency, direction, channel: ctx.channel },
    });
    return { approval };
  },

  async 'whatsapp.transcribe_audio'(ctx, args) {
    const mediaId = asRequiredString(args['mediaId'], 'mediaId');
    const languageHint = asOptionalString(args['languageHint']);
    if (!ctx.transcribeAudio) {
      throw new Error(
        'AUDIO_NOT_CONFIGURED: Audio transcription backend is not configured. Provide WHATSAPP_ACCESS_TOKEN and GOOGLE_API_KEY, OPENAI_API_KEY, or Workers AI binding.'
      );
    }
    return ctx.transcribeAudio({ mediaId, ...(languageHint ? { languageHint } : {}) });
  },

  async 'whatsapp.stage_voice_reply'(ctx, args) {
    const recipientWaId = asRequiredString(args['recipientWaId'], 'recipientWaId');
    const text = asRequiredString(args['text'], 'text');
    const locale = asOptionalString(args['locale']) ?? 'es';
    const summary =
      asOptionalString(args['summary']) ??
      `Send WhatsApp voice note (${locale}) to ${recipientWaId}: "${text.slice(0, 80)}"`;

    const approval = await ctx.store.stageApproval({
      workspaceId: ctx.workspaceId,
      createdByUserId: ctx.actorId,
      actionType: 'whatsapp.send_voice_note',
      summary,
      amountCents: 0,
      currency: 'USD',
      payload: {
        recipientWaId,
        text,
        locale,
        channel: 'whatsapp',
        mediaFormat: 'audio/ogg; codecs=opus',
      },
      sourceChannel: ctx.channel,
    });
    await ctx.store.recordAuditEvent({
      workspaceId: ctx.workspaceId,
      actorUserId: ctx.actorId,
      category: 'approval',
      action: 'whatsapp.stage_voice_reply',
      targetType: 'pending_approval',
      targetId: approval.id,
      metadata: { recipientWaId, locale, channel: ctx.channel },
    });
    return { approval };
  },

  async 'wallet.get_preferences'(ctx) {
    const profile = await loadPersonalWalletProfile(ctx.personalWalletStore);
    return { profile };
  },

  async 'wallet.set_preference'(ctx, args) {
    const language = normalizeWalletLanguage(asOptionalString(args['language']));
    const locale = asOptionalString(args['locale']);
    const voiceId = asOptionalString(args['voiceId']);
    const responseMode = normalizeResponseMode(asOptionalString(args['responseMode']));
    const responseStyle = normalizeResponseStyle(asOptionalString(args['responseStyle']));
    const displayCurrency = asOptionalString(args['displayCurrency'])?.toUpperCase();
    const warnOnUnfamiliarAddress =
      typeof args['warnOnUnfamiliarAddress'] === 'boolean'
        ? args['warnOnUnfamiliarAddress']
        : undefined;
    const requireExplicitConfirmAboveCents =
      typeof args['requireExplicitConfirmAboveCents'] === 'number' &&
      Number.isFinite(args['requireExplicitConfirmAboveCents'])
        ? Math.round(args['requireExplicitConfirmAboveCents'])
        : undefined;
    const communicationNote = asOptionalString(args['communicationNote']);
    const guardrailLabel = asOptionalString(args['guardrailLabel']);
    const guardrailRule = asOptionalString(args['guardrailRule']);
    const blockTermOrAddress = asOptionalString(args['blockTermOrAddress']);
    const unblockTermOrAddress = asOptionalString(args['unblockTermOrAddress']);
    const removeSlotKey = asOptionalString(args['removeSlotKey']);

    const updated = await updatePersonalWalletPreferences(ctx.personalWalletStore, {
      ...(language ? { language } : {}),
      ...(locale ? { locale } : {}),
      ...(voiceId ? { voiceId } : {}),
      ...(responseMode ? { responseMode } : {}),
      ...(responseStyle ? { responseStyle } : {}),
      ...(displayCurrency ? { displayCurrency } : {}),
      ...(warnOnUnfamiliarAddress !== undefined ? { warnOnUnfamiliarAddress } : {}),
      ...(requireExplicitConfirmAboveCents !== undefined
        ? { requireExplicitConfirmAboveCents }
        : {}),
      ...(communicationNote ? { communicationNote } : {}),
      ...(guardrailLabel ? { guardrailLabel } : {}),
      ...(guardrailRule ? { guardrailRule } : {}),
      ...(blockTermOrAddress ? { blockTermOrAddress } : {}),
      ...(unblockTermOrAddress ? { unblockTermOrAddress } : {}),
      ...(removeSlotKey ? { removeSlotKey } : {}),
    });
    return {
      updatedSlots: updated.updatedSlots,
      supersededIds: updated.supersededIds,
      profile: updated.profile,
    };
  },

  async 'wallet.save_contact'(ctx, args) {
    const alias = asRequiredString(args['alias'], 'alias');
    const trustRaw = asOptionalString(args['trust']);
    const trust: WalletEntityTrust | undefined =
      trustRaw === 'trusted' || trustRaw === 'watch' || trustRaw === 'blocked'
        ? trustRaw
        : undefined;
    const saved = await saveWalletContactAlias(ctx.personalWalletStore, {
      alias,
      ...(asOptionalString(args['displayName'])
        ? { displayName: asOptionalString(args['displayName']) }
        : {}),
      ...(trust ? { trust } : {}),
      ...(asOptionalString(args['bankDisplayName'])
        ? { bankDisplayName: asOptionalString(args['bankDisplayName']) }
        : {}),
      ...(asOptionalString(args['destinationCity'])
        ? { destinationCity: asOptionalString(args['destinationCity']) }
        : {}),
      ...(asOptionalString(args['stellarAddress'])
        ? { stellarAddress: asOptionalString(args['stellarAddress']) }
        : {}),
      ...(asOptionalString(args['arcAddress'])
        ? { arcAddress: asOptionalString(args['arcAddress']) }
        : {}),
      ...(asOptionalString(args['federationHandle'])
        ? { federationHandle: asOptionalString(args['federationHandle']) }
        : {}),
      ...(asOptionalString(args['sorobanDomain'])
        ? { sorobanDomain: asOptionalString(args['sorobanDomain']) }
        : {}),
      ...(asOptionalString(args['notes']) ? { notes: asOptionalString(args['notes']) } : {}),
    });
    return {
      contact: saved.contact,
      supersededId: saved.supersededId,
    };
  },

  async 'approvals.list_pending'(ctx, args) {
    const status = (asOptionalString(args['status']) ??
      'pending') as PendingApprovalRecord['status'];
    const fields = asStringArray(args['fields']);
    const limit = asOptionalInteger(args['limit'], 25, 1, 100);
    const cursor = asOptionalString(args['cursor']);
    const all = await ctx.store.listPendingApprovals(ctx.workspaceId, status);
    const page = paginate(all, cursor, limit);
    return {
      approvals: projectFields(page.items as unknown as Record<string, unknown>[], fields),
      count: page.items.length,
      total: all.length,
      nextCursor: page.nextCursor,
    };
  },

  async 'approvals.get_status'(ctx, args) {
    const approvalId = asRequiredString(args['approvalId'], 'approvalId');
    const approval = await ctx.store.getPendingApproval(approvalId);
    if (!approval || approval.workspaceId !== ctx.workspaceId) {
      return { found: false, approval: null };
    }
    return { found: true, approval };
  },

  async 'approvals.cancel_own'(ctx, args) {
    const approvalId = asRequiredString(args['approvalId'], 'approvalId');
    const existing = await ctx.store.getPendingApproval(approvalId);
    if (!existing || existing.workspaceId !== ctx.workspaceId) {
      throw new Error(`Approval "${approvalId}" not found.`);
    }
    if (existing.createdByUserId !== ctx.actorId) {
      throw new Error('Creator-only invariant: cannot cancel another actor approval.');
    }
    if (existing.status !== 'pending') {
      throw new Error(`Approval "${approvalId}" is "${existing.status}" and cannot be cancelled.`);
    }
    if (existing.expiresAt < new Date().toISOString()) {
      throw new Error(`Approval "${approvalId}" has already expired.`);
    }
    const updated = await ctx.store.decideApproval({
      approvalId,
      workspaceId: ctx.workspaceId,
      actorUserId: ctx.actorId,
      decision: 'cancelled',
    });
    if (!updated) {
      throw new Error(`Failed to cancel approval "${approvalId}".`);
    }
    await ctx.store.recordAuditEvent({
      workspaceId: ctx.workspaceId,
      actorUserId: ctx.actorId,
      category: 'approval',
      action: 'approvals.cancel_own',
      targetType: 'pending_approval',
      targetId: updated.id,
    });
    return { cancelled: true, approval: updated };
  },

  async 'memory.recall'(ctx, args) {
    const query = asRequiredString(args['query'], 'query');
    const limit = asOptionalInteger(args['limit'], 5, 1, 20);
    const entries: TurnMemoryEntry[] = await ctx.memoryBackend.recall({ query, limit });
    return { scope: ctx.scope, entries, count: entries.length };
  },

  async 'memory.remember'(ctx, args) {
    const content = asRequiredString(args['content'], 'content');
    const category = asOptionalString(args['category']) ?? 'general';
    const tags = asStringArray(args['tags']);
    const entry = await ctx.memoryBackend.remember({ content, category, tags });
    return { scope: ctx.scope, entry };
  },

  async 'session.context'(ctx) {
    const ws = await ctx.store.getWorkspace(ctx.workspaceId);
    return {
      workspaceId: ctx.workspaceId,
      workspaceName: ws?.name ?? ctx.workspaceId,
      actorId: ctx.actorId,
      scope: ctx.scope,
      channel: ctx.channel,
      readOnly: ctx.readOnly,
    };
  },

  async 'session.self_test'(ctx) {
    const ws = await ctx.store.getWorkspace(ctx.workspaceId);
    return {
      ok: true,
      sideEffects: 'none',
      readOnly: ctx.readOnly,
      workspaceReachable: ws !== null,
    };
  },

  async 'wallet.get_fiat_balance'(ctx, args) {
    const primaryCurrency = args['primaryCurrency'] === 'EUR' ? 'EUR' : 'USD';
    const live = await resolveLiveCustomerBalances({
      store: ctx.store,
      workspaceId: ctx.workspaceId,
      actorId: ctx.actorId,
      scope: ctx.scope,
      stellarNetwork: ctx.stellarNetwork,
      sorobanRpcUrl: ctx.sorobanRpcUrl,
      horizonUrl: ctx.horizonUrl,
      arcRpcUrl: ctx.providers?.arcRpcUrl,
      goldskyEdgeApiKey: ctx.providers?.goldskyEdgeApiKey,
      fetchImpl: ctx.fetchImpl,
    });
    if (!live.walletLinked) {
      return {
        walletLinked: false,
        primaryCurrency,
        totalAvailableCents: 0,
        currencies: [],
        updatedAt: live.updatedAt,
      };
    }
    const totalAvailableCents = primaryCurrency === 'EUR' ? live.totalEurCents : live.totalUsdCents;
    return {
      walletLinked: true,
      primaryCurrency,
      totalAvailableCents,
      currencies: live.currencies,
      updatedAt: live.updatedAt,
    };
  },

  async 'wallet.quote_remittance'(ctx, args) {
    const sendAmountCents = asOptionalInteger(args['sendAmountCents'], 0, 100, 500_000);
    if (sendAmountCents < 100) {
      throw new Error('sendAmountCents must be at least 100 ($1.00).');
    }
    const sendCurrency = args['sendCurrency'] === 'EUR' ? 'EUR' : 'USD';
    const destinationCountry = resolveDestinationCountry(
      asOptionalString(args['corridor']),
      asOptionalString(args['receiveCountry'])
    );
    const deliveryRail = mapPayoutMethodToDeliveryRail(asOptionalString(args['payoutMethod']));
    const quote = await quoteRemittanceForCountry(ctx, {
      sendAmountCents,
      sendCurrency,
      destinationCountry,
      deliveryRail,
    });
    const uiSpec = buildQuoteCardUiSpec({
      quoteId: quote.quoteId,
      corridor: quote.corridor,
      deliveryRail: quote.deliveryRail,
      sendDisplay: formatMoneyAmount(quote.sendAmountCents, quote.sendCurrency),
      feeDisplay: formatMoneyAmount(quote.feeCents, quote.sendCurrency),
      fxRateDisplay: `1 ${quote.sendCurrency} = ${quote.fxRate} ${quote.receiveCurrency}`,
      receiveDisplay: formatMoneyAmount(quote.receiveAmountCents, quote.receiveCurrency),
      expiresAt: quote.expiresAt,
    });
    return {
      quoteId: quote.quoteId,
      corridor: quote.corridor,
      destinationCountry: quote.destinationCountry,
      deliveryRail: quote.deliveryRail,
      sendCurrency: quote.sendCurrency,
      receiveCurrency: quote.receiveCurrency,
      sendAmountCents: quote.sendAmountCents,
      feeCents: quote.feeCents,
      feeBps: quote.feeBps,
      fxRate: quote.fxRate,
      receiveAmountCents: quote.receiveAmountCents,
      expiresAt: quote.expiresAt,
      uiSpec,
    };
  },

  async 'wallet.prepare_remittance'(ctx, args) {
    const sendAmountCents = asOptionalInteger(args['sendAmountCents'], 0, 100, 500_000);
    if (sendAmountCents < 100) {
      throw new Error('sendAmountCents must be at least 100 ($1.00).');
    }
    const sendCurrency = args['sendCurrency'] === 'EUR' ? 'EUR' : 'USD';
    const beneficiaryId = asOptionalString(args['beneficiaryId']);
    let beneficiary = null;
    if (beneficiaryId) {
      const loaded = await ctx.store.getBeneficiary(beneficiaryId);
      if (!loaded || loaded.workspaceId !== ctx.workspaceId || loaded.customerId !== ctx.actorId) {
        throw new Error(`Beneficiary "${beneficiaryId}" not found.`);
      }
      beneficiary = loaded;
    }

    const recipientName =
      beneficiary?.fullName ?? asRequiredString(args['recipientName'], 'recipientName');
    const bankName =
      beneficiary?.bankName ??
      beneficiary?.walletProvider ??
      beneficiary?.pickupPartner ??
      asRequiredString(args['bankName'], 'bankName');
    const destinationCountry = resolveDestinationCountry(
      asOptionalString(args['corridor']),
      beneficiary?.countryCode
    );
    const destinationCity =
      asOptionalString(args['destinationCity']) ??
      beneficiary?.city ??
      (destinationCountry === 'EC'
        ? 'Quito, Ecuador'
        : CORRIDOR_CATALOG[destinationCountry].countryName);
    const deliveryRail =
      beneficiary?.deliveryRail ??
      mapPayoutMethodToDeliveryRail(asOptionalString(args['payoutMethod']));
    const locale = asOptionalString(args['locale']) ?? 'es';

    const quote = await quoteRemittanceForCountry(ctx, {
      sendAmountCents,
      sendCurrency,
      destinationCountry,
      deliveryRail,
    });

    const summary = `Enviar ${formatMoneyAmount(quote.sendAmountCents, sendCurrency)} a ${recipientName} (${bankName}, ${destinationCity}) · recibe ${formatMoneyAmount(quote.receiveAmountCents, quote.receiveCurrency)}`;

    const approval = await ctx.store.stageApproval({
      workspaceId: ctx.workspaceId,
      createdByUserId: ctx.actorId,
      actionType: 'wallet.passkey_remittance',
      summary,
      amountCents: quote.sendAmountCents,
      currency: sendCurrency,
      payload: {
        recipientName,
        bankName,
        destinationCity,
        destinationCountry,
        deliveryRail,
        ...(beneficiary ? { beneficiaryId: beneficiary.id } : {}),
        quoteId: quote.quoteId,
        corridor: quote.corridor,
        fxRate: quote.fxRate,
        feeCents: quote.feeCents,
        receiveAmountCents: quote.receiveAmountCents,
        receiveCurrency: quote.receiveCurrency,
        requiresPasskey: true,
      },
      sourceChannel: ctx.channel,
    });

    const elicitation = await createPasskeyApprovalElicitation(ctx, {
      approval,
      sessionKind: 'transfer',
      recipientDisplayName: recipientName,
      bankDisplayName: bankName,
      destinationCity,
      prepared: {
        quoteId: quote.quoteId,
        corridor: quote.corridor,
        sendAmountCents: quote.sendAmountCents,
        sendCurrency,
        feeCents: quote.feeCents,
        receiveAmountCents: quote.receiveAmountCents,
        receiveCurrency: quote.receiveCurrency,
        ...(beneficiary ? { beneficiaryId: beneficiary.id } : {}),
      },
      locale,
    });

    if (beneficiary) {
      await ctx.store.touchBeneficiaryUsed(beneficiary.id);
    }

    await ctx.store.recordAuditEvent({
      workspaceId: ctx.workspaceId,
      actorUserId: ctx.actorId,
      category: 'wallet',
      action: 'wallet.prepare_remittance',
      targetType: 'pending_approval',
      targetId: approval.id,
      metadata: {
        quoteId: quote.quoteId,
        corridor: quote.corridor,
        bankName,
        sendCurrency,
        sendAmountCents,
        intentId: elicitation.intentId,
        ...(beneficiary ? { beneficiaryId: beneficiary.id } : {}),
      },
    });

    const whatsappCard = {
      title: `Confirmar envío · ${quote.corridor}`,
      body: summary,
      locale,
      severity: 'warning',
      fields: [
        { label: 'Beneficiario', value: recipientName },
        { label: 'Destino', value: `${bankName} · ${destinationCity}` },
        { label: 'Envías', value: formatMoneyAmount(quote.sendAmountCents, sendCurrency) },
        { label: 'Comisión', value: formatMoneyAmount(quote.feeCents, sendCurrency) },
        {
          label: 'Recibe',
          value: formatMoneyAmount(quote.receiveAmountCents, quote.receiveCurrency),
        },
      ],
      actions: [
        {
          kind: 'url',
          label: 'Confirmar con Face ID / Passkey',
          url: elicitation.url,
        },
      ],
    };

    return {
      approval,
      quote: {
        quoteId: quote.quoteId,
        corridor: quote.corridor,
        feeCents: quote.feeCents,
        receiveAmountCents: quote.receiveAmountCents,
        receiveCurrency: quote.receiveCurrency,
        fxRate: quote.fxRate,
        expiresAt: quote.expiresAt,
      },
      ...(beneficiary ? { beneficiaryId: beneficiary.id } : {}),
      requiresPasskey: true,
      elicitation,
      whatsappCard,
    };
  },

  async 'wallet.simulate_remittance'(ctx, args) {
    const sendAmountCents = asOptionalInteger(args['sendAmountCents'], 0, 100, 500_000);
    if (sendAmountCents < 100) {
      throw new Error('sendAmountCents must be at least 100 ($1.00).');
    }
    const sendCurrency =
      sanitizeFiatCurrency(asOptionalString(args['sendCurrency']), 'USD') === 'EUR' ? 'EUR' : 'USD';
    const beneficiaryIdArg = asOptionalString(args['beneficiaryId']);
    const beneficiary = beneficiaryIdArg ? await ctx.store.getBeneficiary(beneficiaryIdArg) : null;
    if (
      beneficiaryIdArg &&
      (!beneficiary ||
        beneficiary.workspaceId !== ctx.workspaceId ||
        beneficiary.customerId !== ctx.actorId)
    ) {
      throw new Error(`Beneficiary "${beneficiaryIdArg}" not found.`);
    }

    const destinationCountry = resolveDestinationCountry(
      asOptionalString(args['corridor']),
      asOptionalString(args['receiveCountry']) ?? beneficiary?.countryCode
    );
    const deliveryRail =
      beneficiary?.deliveryRail ??
      mapPayoutMethodToDeliveryRail(asOptionalString(args['payoutMethod']));
    const quote = await quoteRemittanceForCountry(ctx, {
      sendAmountCents,
      sendCurrency,
      destinationCountry,
      deliveryRail,
    });

    const [compliance, liveBalances, recentSettlements] = await Promise.all([
      ctx.store.getCustomerCompliance(ctx.actorId),
      resolveLiveCustomerBalances({
        store: ctx.store,
        workspaceId: ctx.workspaceId,
        actorId: ctx.actorId,
        scope: ctx.scope,
        stellarNetwork: ctx.stellarNetwork,
        sorobanRpcUrl: ctx.sorobanRpcUrl,
        horizonUrl: ctx.horizonUrl,
        arcRpcUrl: ctx.providers?.arcRpcUrl,
        goldskyEdgeApiKey: ctx.providers?.goldskyEdgeApiKey,
        fetchImpl: ctx.fetchImpl,
      }),
      ctx.store.listRemittanceSettlements(ctx.actorId, 100),
    ]);

    const todayPrefix = new Date().toISOString().slice(0, 10);
    const dailySpentCents = recentSettlements
      .filter((s) => s.createdAt.startsWith(todayPrefix) && s.status !== 'failed')
      .reduce((sum, s) => sum + s.sendAmountCents, 0);

    const onchainPolicy = liveBalances.wallet?.onchainPolicy ?? {};
    const customDaily =
      typeof onchainPolicy['dailyLimitCents'] === 'number' && onchainPolicy['dailyLimitCents'] > 0
        ? Math.round(onchainPolicy['dailyLimitCents'])
        : DEFAULT_WALLET_POLICY.maxDailyVolumeCents;
    const customSingle =
      typeof onchainPolicy['singleTxLimitCents'] === 'number' &&
      onchainPolicy['singleTxLimitCents'] > 0
        ? Math.round(onchainPolicy['singleTxLimitCents'])
        : DEFAULT_WALLET_POLICY.maxSingleTransferCents;

    const policy: WalletPolicyConfig = {
      ...DEFAULT_WALLET_POLICY,
      maxSingleTransferCents: customSingle,
      maxDailyVolumeCents: customDaily,
      dailySpentCents,
    };

    const now = new Date();
    const intent: CanonicalTransferIntent = {
      intentId: `sim_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`,
      customerId: ctx.actorId,
      lane: 'customer_self_custody',
      actionKind: 'fiat_remittance_payout',
      family: 'stellar',
      network: liveBalances.stellarNetwork,
      walletAddress: liveBalances.wallet?.stellarAddress ?? 'unlinked',
      asset: sendCurrency === 'EUR' ? 'EURC' : 'USDC',
      assetDecimals: 7,
      recipientAddress:
        asOptionalString(args['bankName']) ?? beneficiary?.bankName ?? destinationCountry,
      beneficiaryId: beneficiary?.id ?? asOptionalString(args['recipientName']) ?? 'ad_hoc',
      amountMinor: String(BigInt(quote.sendAmountCents) * 100_000n),
      feeMinor: String(BigInt(quote.feeCents) * 100_000n),
      displayCurrency: sendCurrency,
      displayAmountCents: quote.sendAmountCents,
      displayFeeCents: quote.feeCents,
      nonce: crypto.randomUUID(),
      expiresAt: quote.expiresAt,
      createdAt: now.toISOString(),
    };

    const policyDecision = evaluateWalletPolicy({
      intent,
      authMethod: 'passkey_webauthn',
      policy,
      now,
    });

    const kycStatus = compliance?.kycStatus ?? 'not_started';
    const kycRequired =
      kycStatus === 'declined' || (sendAmountCents >= 100_000 && kycStatus !== 'approved');
    const availableCents =
      sendCurrency === 'EUR' ? liveBalances.totalEurCents : liveBalances.totalUsdCents;
    const balanceSufficient = liveBalances.walletLinked && availableCents >= sendAmountCents;

    const warnings: string[] = [];
    if (!policyDecision.allowed) {
      warnings.push(policyDecision.reason);
    }
    if (kycStatus === 'declined') {
      warnings.push('Customer KYC verification was declined.');
    } else if (kycRequired) {
      warnings.push('Identity verification (Didit KYC) is required before sending $1,000+.');
    }
    if (!liveBalances.walletLinked) {
      warnings.push('Customer wallet is not yet onboarded.');
    } else if (!balanceSufficient) {
      warnings.push(
        `Insufficient ${sendCurrency} balance (${formatMoneyAmount(availableCents, sendCurrency)} available vs ${formatMoneyAmount(sendAmountCents, sendCurrency)} required).`
      );
    }

    const allowed = policyDecision.allowed && kycStatus !== 'declined';

    return {
      ok: allowed,
      allowed,
      policyAllowed: policyDecision.allowed,
      policyCode: policyDecision.allowed ? 'ALLOW' : policyDecision.code,
      policyReason: policyDecision.allowed ? 'Policy checks passed.' : policyDecision.reason,
      ...(policyDecision.allowed ? { requiredAuth: policyDecision.requiredAuth } : {}),
      kycStatus,
      kycRequired,
      walletLinked: liveBalances.walletLinked,
      availableCents,
      balanceSufficient,
      corridor: quote.corridor,
      sendAmountCents: quote.sendAmountCents,
      feeCents: quote.feeCents,
      receiveAmountCents: quote.receiveAmountCents,
      receiveCurrency: quote.receiveCurrency,
      estimatedEtaMinutes: deliveryRail === 'cash_pickup' ? 15 : 5,
      warnings,
      quote,
    };
  },

  async 'wallet.get_transfer_status'(ctx, args) {
    const transferId = asOptionalString(args['transferId']);
    const txHash = asOptionalString(args['txHash']);
    const approvalId = asOptionalString(args['approvalId']);
    const railRaw = asOptionalString(args['rail']);
    const network: StellarNetwork =
      railRaw === 'stellar-mainnet' ? 'stellar-mainnet' : (ctx.stellarNetwork ?? 'stellar-testnet');

    let settlement: RemittanceSettlementRecord | null = null;
    if (transferId) {
      const byId = await ctx.store.getRemittanceSettlement(transferId);
      const byRef = byId ?? (await ctx.store.getRemittanceSettlementByReference(transferId));
      if (byRef && byRef.workspaceId === ctx.workspaceId) {
        settlement = byRef;
      }
    }

    if (!settlement && txHash) {
      const all = await ctx.store.listRemittanceSettlements(ctx.actorId, 50);
      settlement =
        all.find(
          (item) =>
            item.workspaceId === ctx.workspaceId &&
            item.walletTxHash?.toLowerCase() === txHash.toLowerCase()
        ) ?? null;
    }

    let onchainLookup: Awaited<ReturnType<typeof explainStellarTransaction>> | null = null;
    const effectiveTxHash = txHash ?? settlement?.walletTxHash ?? undefined;
    if (effectiveTxHash && /^[0-9a-fA-F]{64}$/.test(effectiveTxHash)) {
      const defaultNetwork = ctx.stellarNetwork ?? 'stellar-testnet';
      const endpoints = resolveScopedStellarEndpoints({
        network,
        defaultNetwork,
        sorobanRpcUrl: ctx.sorobanRpcUrl,
        horizonUrl: ctx.horizonUrl,
      });
      onchainLookup = await explainStellarTransaction({
        txHash: effectiveTxHash,
        network,
        ...endpoints,
        ...(ctx.fetchImpl ? { fetchImpl: ctx.fetchImpl } : {}),
      });
    }

    if (settlement) {
      const steps = buildSettlementTimelineSteps(settlement);
      const normalizedStatus = mapSettlementStatusToReceiptStatus(settlement.status);
      const stageLabel =
        normalizedStatus === 'paid'
          ? 'Paid to recipient'
          : normalizedStatus === 'failed'
            ? 'Transfer failed'
            : normalizedStatus === 'processing'
              ? 'Settlement in progress'
              : 'Awaiting authorization';
      const uiSpec = buildTransferTimelineUiSpec({
        transferId: settlement.settlementId,
        title: `Transfer ${settlement.referenceCode} · ${settlement.corridor}`,
        steps,
      });
      return {
        found: true,
        transferId: settlement.settlementId,
        referenceCode: settlement.referenceCode,
        ...(effectiveTxHash ? { txHash: effectiveTxHash } : {}),
        status: normalizedStatus,
        rawStatus: settlement.status,
        stageLabel,
        confirmedAt: normalizedStatus === 'paid' ? settlement.updatedAt : undefined,
        ...(settlement.errorMessage ? { failureReason: settlement.errorMessage } : {}),
        steps,
        ...(onchainLookup ? { onchain: onchainLookup } : {}),
        uiSpec,
      };
    }

    if (approvalId) {
      const approval = await ctx.store.getPendingApproval(approvalId);
      if (approval && approval.workspaceId === ctx.workspaceId) {
        const status =
          approval.status === 'pending'
            ? 'staged'
            : approval.status === 'approved'
              ? 'processing'
              : 'failed';
        return {
          found: true,
          transferId: approval.id,
          status,
          stageLabel:
            status === 'staged'
              ? 'Awaiting passkey / human approval'
              : status === 'processing'
                ? 'Approved and queued for settlement'
                : `Approval ${approval.status}`,
          steps: [
            {
              id: 'staged',
              label: 'Approval staged',
              status: 'completed',
              timestamp: approval.createdAt,
              detail: approval.summary,
            },
            {
              id: 'decision',
              label: 'Human sign-off',
              status:
                approval.status === 'approved'
                  ? 'completed'
                  : approval.status === 'pending'
                    ? 'active'
                    : 'failed',
              ...(approval.decidedAt ? { timestamp: approval.decidedAt } : {}),
            },
          ],
        };
      }
    }

    if (onchainLookup?.found) {
      return {
        found: true,
        txHash: onchainLookup.txHash,
        status:
          onchainLookup.status === 'confirmed'
            ? 'confirmed'
            : onchainLookup.status === 'failed'
              ? 'failed'
              : 'pending',
        stageLabel:
          onchainLookup.status === 'confirmed'
            ? 'Confirmed on Stellar ledger'
            : onchainLookup.status === 'failed'
              ? 'Failed on Stellar ledger'
              : 'Pending on Stellar ledger',
        ...(onchainLookup.createdAt ? { confirmedAt: onchainLookup.createdAt } : {}),
        onchain: onchainLookup,
      };
    }

    return {
      found: false,
      ...(transferId ? { transferId } : {}),
      ...(txHash ? { txHash } : {}),
      status: 'pending',
      stageLabel: 'Transfer record not found',
    };
  },

  async 'wallet.list_corridors'(_ctx, args) {
    const sourceCountry = asOptionalString(args['sourceCountry'])?.toUpperCase();
    const destinationCountry = asOptionalString(args['destinationCountry'])?.toUpperCase();
    const payoutMethod = asOptionalString(args['payoutMethod']);
    const sendCurrency = sourceCountry === 'ES' || sourceCountry === 'EU' ? 'EUR' : 'USD';
    const originCode = sourceCountry || 'US';

    const corridors = listCorridors()
      .filter((entry) => {
        if (destinationCountry && entry.countryCode !== destinationCountry) return false;
        if (payoutMethod) {
          const rail = mapPayoutMethodToDeliveryRail(payoutMethod);
          if (!entry.deliveryRails.includes(rail)) return false;
        }
        return true;
      })
      .map((entry) => ({
        code: `${originCode}-${entry.countryCode}`,
        sourceCountry: originCode,
        destinationCountry: entry.countryCode,
        countryName: entry.countryName,
        sendCurrency,
        receiveCurrency: entry.receiveCurrency,
        feeBps: entry.feeBps,
        minAmountCents: 100,
        maxAmountCents: 500_000,
        payoutMethods: [...entry.deliveryRails],
        supportedBanksOrWallets: [...entry.supportedBanksOrWallets],
        settlementMode: entry.settlementMode,
      }));

    return { corridors, count: corridors.length };
  },

  async 'wallet.list_beneficiaries'(ctx, args) {
    const countryFilter = asOptionalString(args['countryCode'])?.toUpperCase();
    const queryFilter = asOptionalString(args['query'])?.toLowerCase();
    const limit = asOptionalInteger(args['limit'], 25, 1, 100);

    const all = await ctx.store.listBeneficiaries(ctx.actorId, ctx.workspaceId);
    const filtered = all
      .filter((b) => {
        if (countryFilter && b.countryCode.toUpperCase() !== countryFilter) return false;
        if (queryFilter) {
          const alias = typeof b.metadata['alias'] === 'string' ? b.metadata['alias'] : '';
          const haystack = [b.fullName, alias, b.bankName ?? '', b.city ?? '', b.countryCode]
            .join(' ')
            .toLowerCase();
          if (!haystack.includes(queryFilter)) return false;
        }
        return true;
      })
      .slice(0, limit)
      .map((b) => {
        const entry: Record<string, unknown> = {
          id: b.id,
          fullName: b.fullName,
          countryCode: b.countryCode,
          payoutMethod:
            typeof b.metadata['payoutMethod'] === 'string'
              ? b.metadata['payoutMethod']
              : b.deliveryRail,
          deliveryRail: b.deliveryRail,
        };
        if (typeof b.metadata['alias'] === 'string') entry['alias'] = b.metadata['alias'];
        if (b.bankName) entry['bankName'] = b.bankName;
        const last4 = maskAccountLast4(b.accountNumber);
        if (last4) entry['accountLast4'] = last4;
        if (b.city) entry['city'] = b.city;
        if (b.lastUsedAt) entry['lastUsedAt'] = b.lastUsedAt;
        return entry;
      });

    return { beneficiaries: filtered, count: filtered.length };
  },

  async 'wallet.save_beneficiary'(ctx, args) {
    const fullName = asRequiredString(args['fullName'], 'fullName');
    const countryCode = asRequiredString(args['countryCode'], 'countryCode').toUpperCase();
    if (!/^[A-Z]{2}$/.test(countryCode)) {
      throw new Error(`VALIDATION_ERROR: Invalid ISO-3166 alpha-2 countryCode "${countryCode}".`);
    }
    const payoutMethod = asRequiredString(args['payoutMethod'], 'payoutMethod');
    const deliveryRail: BeneficiaryDeliveryRail = mapPayoutMethodToDeliveryRail(payoutMethod);
    const beneficiaryId = asOptionalString(args['beneficiaryId']);
    const alias = asOptionalString(args['alias']);
    const bankName = asOptionalString(args['bankName']);
    const accountType = asOptionalString(args['accountType']);
    const accountNumber = asOptionalString(args['accountNumber']);
    const documentId = asOptionalString(args['documentId']);
    const phoneNumber = asOptionalString(args['phoneNumber']);
    const city = asOptionalString(args['city']);
    const stellarAddress = asOptionalString(args['stellarAddress']);

    let normalizedDocumentId = documentId ?? null;
    if (countryCode === 'EC' && documentId) {
      const check = validateEcuadorCedulaOrRuc(documentId);
      if (!check.ok) {
        throw new Error(`VALIDATION_ERROR: ${check.reason}`);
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
        throw new Error(`VALIDATION_ERROR: ${clabe.reason}`);
      }
      normalizedAccountNumber = clabe.normalized;
      derivedBankCode = clabe.bankCode;
    }

    if (beneficiaryId) {
      const existing = await ctx.store.getBeneficiary(beneficiaryId);
      if (
        existing &&
        (existing.workspaceId !== ctx.workspaceId || existing.customerId !== ctx.actorId)
      ) {
        throw new Error(`Beneficiary "${beneficiaryId}" belongs to another actor or workspace.`);
      }
    }

    const saved = await ctx.store.upsertBeneficiary({
      ...(beneficiaryId ? { id: beneficiaryId } : {}),
      workspaceId: ctx.workspaceId,
      customerId: ctx.actorId,
      fullName,
      countryCode,
      city: city ?? null,
      deliveryRail,
      bankCode: derivedBankCode,
      bankName: bankName ?? null,
      accountType: accountType ?? null,
      accountNumber: normalizedAccountNumber,
      documentId: normalizedDocumentId,
      walletProvider: payoutMethod === 'mobile_wallet' ? (bankName ?? null) : null,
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

    return {
      beneficiary: {
        id: saved.id,
        fullName: saved.fullName,
        ...(alias ? { alias } : {}),
        countryCode: saved.countryCode,
        payoutMethod,
        deliveryRail: saved.deliveryRail,
        ...(saved.bankName ? { bankName: saved.bankName } : {}),
        ...(maskAccountLast4(saved.accountNumber)
          ? { accountLast4: maskAccountLast4(saved.accountNumber) }
          : {}),
        ...(saved.city ? { city: saved.city } : {}),
      },
    };
  },

  async 'wallet.delete_beneficiary'(ctx, args) {
    const beneficiaryId = asRequiredString(args['beneficiaryId'], 'beneficiaryId');
    const existing = await ctx.store.getBeneficiary(beneficiaryId);
    if (
      !existing ||
      existing.workspaceId !== ctx.workspaceId ||
      existing.customerId !== ctx.actorId
    ) {
      return { deleted: false, beneficiaryId };
    }
    const deleted = await ctx.store.deleteBeneficiary(beneficiaryId, ctx.actorId);
    if (deleted) {
      await ctx.store.recordAuditEvent({
        workspaceId: ctx.workspaceId,
        actorUserId: ctx.actorId,
        category: 'wallet',
        action: 'wallet.delete_beneficiary',
        targetType: 'beneficiary',
        targetId: beneficiaryId,
      });
    }
    return { deleted, beneficiaryId };
  },

  async 'wallet.get_kyc_status'(ctx) {
    const compliance = await ctx.store.getCustomerCompliance(ctx.actorId);
    const rawStatus = compliance?.kycStatus ?? 'not_started';
    const kycStatus =
      rawStatus === 'approved' ||
      rawStatus === 'declined' ||
      rawStatus === 'in_progress' ||
      rawStatus === 'in_review' ||
      rawStatus === 'expired'
        ? rawStatus
        : 'not_started';
    const approved = kycStatus === 'approved';
    return {
      customerId: ctx.actorId,
      kycStatus,
      tier: approved ? 'verified_tier_2' : 'basic_tier_1',
      dailyLimitCents: approved ? 500_000 : 50_000,
      ...(compliance?.diditSessionId ? { diditSessionId: compliance.diditSessionId } : {}),
      ...(compliance?.countryCode ? { countryCode: compliance.countryCode } : {}),
      ...(compliance?.updatedAt ? { updatedAt: compliance.updatedAt } : {}),
    };
  },

  async 'wallet.start_kyc'(ctx, args) {
    const apiKey = ctx.providers?.diditApiKey?.trim();
    const workflowId = ctx.providers?.diditWorkflowId?.trim();
    if (!apiKey || !workflowId) {
      const missing: string[] = [];
      if (!apiKey) missing.push('DIDIT_API_KEY');
      if (!workflowId) missing.push('DIDIT_WORKFLOW_ID');
      throw new ProviderNotConfiguredError('DIDIT_KYC', missing);
    }

    const countryCode = asOptionalString(args['countryCode'])?.toUpperCase();
    const callbackUrl = asOptionalString(args['callbackUrl']) ?? ctx.providers?.diditCallbackUrl;
    const client = createDiditKycClient({
      apiKey,
      workflowId,
      ...(callbackUrl ? { callbackUrl } : {}),
      mock: false,
      ...(ctx.fetchImpl ? { fetchImpl: ctx.fetchImpl } : {}),
    });

    const session = await client.createSession({
      customerId: ctx.actorId,
      ...(callbackUrl ? { callbackUrl } : {}),
    });

    await ctx.store.upsertCustomerCompliance({
      customerId: ctx.actorId,
      diditSessionId: session.sessionId,
      kycStatus: session.status,
      ...(countryCode ? { countryCode } : {}),
    });
    await ctx.store.recordAuditEvent({
      workspaceId: ctx.workspaceId,
      actorUserId: ctx.actorId,
      category: 'compliance',
      action: 'wallet.start_kyc',
      targetType: 'didit_session',
      targetId: session.sessionId,
      metadata: { status: session.status, ...(countryCode ? { countryCode } : {}) },
    });

    return {
      sessionId: session.sessionId,
      verificationUrl: session.verificationUrl,
      status: session.status,
      elicitation: {
        mode: 'url',
        url: session.verificationUrl,
        ceremony: 'didit_kyc',
        sessionId: session.sessionId,
      },
    };
  },

  async 'wallet.stage_payment_request'(ctx, args) {
    const { profile, activeLang } = await resolveActorProfileAndLang(ctx);
    const amountCents = asOptionalInteger(args['amountCents'], 0, 1);
    if (amountCents < 1) {
      throw new Error('amountCents must be a positive integer.');
    }
    const currency = sanitizeFiatCurrency(
      asOptionalString(args['currency']) ?? profile?.displayCurrency,
      'USD'
    );
    const payerName = asOptionalString(args['payerName']);
    const payerWaId = asOptionalString(args['payerWaId']);
    const memo = asOptionalString(args['memo']);
    const expiresInHours = asOptionalInteger(args['expiresInHours'], 72, 1, 720);
    const expiresAt = new Date(Date.now() + expiresInHours * 3_600_000).toISOString();
    const rawCode = crypto.randomUUID().replace(/-/g, '');
    const claimCodeHash = await hashSecretToken(rawCode, 'pasillo:payment-request:v1');

    const paymentLink = await ctx.store.saveClaimablePaymentLink({
      workspaceId: ctx.workspaceId,
      senderCustomerId: ctx.actorId,
      kind: 'payment_request',
      claimCodeHash,
      recipientHint: payerName ?? payerWaId ?? null,
      assetCode: currency === 'EUR' ? 'EURC' : 'USDC',
      amountCents,
      currency,
      status: 'staged',
      expiresAt,
    });

    const payUrl = `${resolveApprovalBaseUrl(ctx)}/pay/${paymentLink.id}`;
    const formatted = formatLocaleMoney(
      amountCents,
      currency,
      LOCALE_CATALOG[activeLang].defaultLocale
    );
    const summary = payerName
      ? `Payment request: ${formatted} from ${payerName}${memo ? ` (${memo})` : ''}`
      : `Payment request: ${formatted}${memo ? ` (${memo})` : ''}`;

    const approval = await ctx.store.stageApproval({
      workspaceId: ctx.workspaceId,
      createdByUserId: ctx.actorId,
      actionType: 'wallet.payment_request',
      summary,
      amountCents,
      currency,
      payload: {
        kind: 'payment_request',
        requestId: paymentLink.id,
        payUrl,
        amountCents,
        currency,
        ...(payerName ? { payerName } : {}),
        ...(payerWaId ? { payerWaId } : {}),
        ...(memo ? { memo } : {}),
        expiresAt,
      },
      sourceChannel: ctx.channel,
    });

    const elicitation = await createPasskeyApprovalElicitation(ctx, {
      approval,
      sessionKind: 'payment_request',
      recipientDisplayName: payerName ?? payerWaId ?? 'Contact',
      bankDisplayName: 'Pasillo Payment Request',
      destinationCity: 'WhatsApp',
      prepared: {
        requestId: paymentLink.id,
        payUrl,
        amountCents,
        currency,
      },
      locale: activeLang,
    });

    await ctx.store.recordAuditEvent({
      workspaceId: ctx.workspaceId,
      actorUserId: ctx.actorId,
      category: 'approval',
      action: 'wallet.stage_payment_request',
      targetType: 'pending_approval',
      targetId: approval.id,
      metadata: { requestId: paymentLink.id, amountCents, currency },
    });

    return {
      approval,
      requestId: paymentLink.id,
      payUrl,
      paymentLink,
      elicitation,
    };
  },

  async 'wallet.detect_topup_operator'(ctx, args) {
    const phoneNumber = asRequiredString(args['phoneNumber'], 'phoneNumber');
    const countryCode = inferCountryCodeFromPhone(
      phoneNumber,
      asOptionalString(args['countryCode'])
    );
    const client = createReloadlyTopupClient({
      clientId: ctx.providers?.reloadlyClientId,
      clientSecret: ctx.providers?.reloadlyClientSecret,
      sandbox: ctx.providers?.reloadlySandbox,
      fetchImpl: ctx.fetchImpl,
    });
    const op = await client.detectOperator({ phone: phoneNumber, countryCode });
    const currency = op.senderCurrencyCode ?? op.destinationCurrencyCode ?? 'USD';
    const minAmountCents =
      typeof op.minAmount === 'number' ? Math.max(100, Math.round(op.minAmount * 100)) : 100;
    const maxAmountCents =
      typeof op.maxAmount === 'number'
        ? Math.max(minAmountCents, Math.round(op.maxAmount * 100))
        : 10_000;
    const suggestedAmountsCents =
      op.fixedAmounts && op.fixedAmounts.length > 0
        ? op.fixedAmounts.map((v) => Math.round(v * 100))
        : [500, 1000, 2000].filter((v) => v >= minAmountCents && v <= maxAmountCents);

    return {
      phoneNumber,
      countryCode: op.countryCode,
      operatorId: String(op.operatorId),
      operatorName: op.name,
      currency,
      suggestedAmountsCents,
      minAmountCents,
      maxAmountCents,
    };
  },

  async 'wallet.stage_topup'(ctx, args) {
    const phoneNumber = asRequiredString(args['phoneNumber'], 'phoneNumber');
    const amountCents = asOptionalInteger(args['amountCents'], 0, 100);
    if (amountCents < 100) {
      throw new Error('amountCents must be at least 100 ($1.00).');
    }
    const currency = sanitizeFiatCurrency(asOptionalString(args['currency']), 'USD');
    const countryCode = inferCountryCodeFromPhone(
      phoneNumber,
      asOptionalString(args['countryCode'])
    );
    const recipientName = asOptionalString(args['recipientName']);

    const clientId = ctx.providers?.reloadlyClientId?.trim();
    const clientSecret = ctx.providers?.reloadlyClientSecret?.trim();
    if (!clientId || !clientSecret) {
      const missing: string[] = [];
      if (!clientId) missing.push('RELOADLY_CLIENT_ID');
      if (!clientSecret) missing.push('RELOADLY_CLIENT_SECRET');
      throw new ProviderNotConfiguredError('RELOADLY_TOPUPS', missing);
    }

    let operatorId = asOptionalString(args['operatorId']);
    let operatorName = operatorId ? `Operator #${operatorId}` : 'Mobile Carrier';
    if (!operatorId) {
      const client = createReloadlyTopupClient({
        clientId,
        clientSecret,
        sandbox: ctx.providers?.reloadlySandbox,
        fetchImpl: ctx.fetchImpl,
      });
      const detected = await client.detectOperator({ phone: phoneNumber, countryCode });
      operatorId = String(detected.operatorId);
      operatorName = detected.name;
    }

    const summary = `Mobile top-up ${formatMoneyAmount(amountCents, currency)} (${operatorName}) to ${phoneNumber}`;
    const approval = await ctx.store.stageApproval({
      workspaceId: ctx.workspaceId,
      createdByUserId: ctx.actorId,
      actionType: 'wallet.mobile_topup',
      summary,
      amountCents,
      currency,
      payload: {
        kind: 'topup',
        phoneNumber,
        countryCode,
        operatorId,
        operatorName,
        amountCents,
        currency,
        ...(recipientName ? { recipientName } : {}),
      },
      sourceChannel: ctx.channel,
    });

    const serviceOrder = await ctx.store.saveServiceOrder({
      workspaceId: ctx.workspaceId,
      customerId: ctx.actorId,
      kind: 'topup',
      countryCode,
      providerName: 'reloadly',
      operatorOrBillerId: operatorId,
      operatorOrBillerName: operatorName,
      targetReference: phoneNumber,
      amountCents,
      currency,
      feeCents: 0,
      idempotencyKey: `topup_${approval.id}`,
      approvalId: approval.id,
      status: 'staged',
      metadata: recipientName ? { recipientName } : {},
    });

    const elicitation = await createPasskeyApprovalElicitation(ctx, {
      approval,
      sessionKind: 'topup',
      recipientDisplayName: recipientName ?? phoneNumber,
      bankDisplayName: operatorName,
      destinationCity: countryCode,
      prepared: {
        serviceOrderId: serviceOrder.id,
        operatorId,
        operatorName,
        phoneNumber,
        amountCents,
        currency,
      },
    });

    await ctx.store.recordAuditEvent({
      workspaceId: ctx.workspaceId,
      actorUserId: ctx.actorId,
      category: 'approval',
      action: 'wallet.stage_topup',
      targetType: 'service_order',
      targetId: serviceOrder.id,
      metadata: { approvalId: approval.id, operatorId, countryCode, amountCents },
    });

    return {
      approval,
      serviceOrder,
      operatorName,
      elicitation,
    };
  },

  async 'wallet.list_billers'(ctx, args) {
    const countryCode = (asOptionalString(args['countryCode']) ?? 'EC').toUpperCase();
    const categoryFilter = asOptionalString(args['category'])?.toLowerCase();
    const queryFilter = asOptionalString(args['query'])?.toLowerCase();
    const limit = asOptionalInteger(args['limit'], 20, 1, 50);

    const client = createReloadlyBillPayClient({
      clientId: ctx.providers?.reloadlyClientId,
      clientSecret: ctx.providers?.reloadlyClientSecret,
      sandbox: ctx.providers?.reloadlySandbox,
      fetchImpl: ctx.fetchImpl,
    });

    const rawBillers = await client.listBillers({ countryCode });
    const filtered = rawBillers
      .filter((b) => {
        if (categoryFilter) {
          const typeText = `${b.type ?? ''} ${b.serviceType ?? ''}`.toLowerCase();
          if (!typeText.includes(categoryFilter)) return false;
        }
        if (queryFilter && !b.name.toLowerCase().includes(queryFilter)) {
          return false;
        }
        return true;
      })
      .slice(0, limit)
      .map((b) => ({
        id: String(b.billerId),
        name: b.name,
        countryCode: b.countryCode,
        category: b.type?.toLowerCase() ?? b.serviceType?.toLowerCase() ?? 'other',
        currency: b.internationalCurrencyCode ?? b.localCurrencyCode ?? 'USD',
        accountReferenceLabel: 'Subscriber Account Number',
      }));

    return { billers: filtered, count: filtered.length };
  },

  async 'wallet.stage_bill_payment'(ctx, args) {
    const billerId = asRequiredString(args['billerId'], 'billerId');
    const accountReference = asRequiredString(args['accountReference'], 'accountReference');
    const amountCents = asOptionalInteger(args['amountCents'], 0, 100);
    if (amountCents < 100) {
      throw new Error('amountCents must be at least 100 ($1.00).');
    }
    const currency = sanitizeFiatCurrency(asOptionalString(args['currency']), 'USD');
    const countryCode = (asOptionalString(args['countryCode']) ?? 'EC').toUpperCase();
    const billerName = asOptionalString(args['billerName']) ?? `Biller #${billerId}`;

    const clientId = ctx.providers?.reloadlyClientId?.trim();
    const clientSecret = ctx.providers?.reloadlyClientSecret?.trim();
    if (!clientId || !clientSecret) {
      const missing: string[] = [];
      if (!clientId) missing.push('RELOADLY_CLIENT_ID');
      if (!clientSecret) missing.push('RELOADLY_CLIENT_SECRET');
      throw new ProviderNotConfiguredError('RELOADLY_UTILITIES', missing);
    }

    const summary = `Pay bill ${formatMoneyAmount(amountCents, currency)} to ${billerName} (ref ${accountReference})`;
    const approval = await ctx.store.stageApproval({
      workspaceId: ctx.workspaceId,
      createdByUserId: ctx.actorId,
      actionType: 'wallet.bill_payment',
      summary,
      amountCents,
      currency,
      payload: {
        kind: 'bill_pay',
        billerId,
        billerName,
        accountReference,
        countryCode,
        amountCents,
        currency,
      },
      sourceChannel: ctx.channel,
    });

    const serviceOrder = await ctx.store.saveServiceOrder({
      workspaceId: ctx.workspaceId,
      customerId: ctx.actorId,
      kind: 'bill_pay',
      countryCode,
      providerName: 'reloadly',
      operatorOrBillerId: billerId,
      operatorOrBillerName: billerName,
      targetReference: accountReference,
      amountCents,
      currency,
      feeCents: 0,
      idempotencyKey: `bill_${approval.id}`,
      approvalId: approval.id,
      status: 'staged',
    });

    const elicitation = await createPasskeyApprovalElicitation(ctx, {
      approval,
      sessionKind: 'bill_pay',
      recipientDisplayName: billerName,
      bankDisplayName: `Utility Bill · ${countryCode}`,
      destinationCity: countryCode,
      prepared: {
        serviceOrderId: serviceOrder.id,
        billerId,
        billerName,
        accountReference,
        amountCents,
        currency,
      },
    });

    await ctx.store.recordAuditEvent({
      workspaceId: ctx.workspaceId,
      actorUserId: ctx.actorId,
      category: 'approval',
      action: 'wallet.stage_bill_payment',
      targetType: 'service_order',
      targetId: serviceOrder.id,
      metadata: { approvalId: approval.id, billerId, countryCode, amountCents },
    });

    return {
      approval,
      serviceOrder,
      billerId,
      elicitation,
    };
  },

  async 'wallet.stage_card_onramp'(ctx, args) {
    const amountCents = asOptionalInteger(args['amountCents'], 0, 500);
    if (amountCents < 500) {
      throw new Error('amountCents must be at least 500 ($5.00).');
    }
    const currency = args['currency'] === 'EUR' ? 'EUR' : 'USD';
    const paymentMethod = asOptionalString(args['paymentMethod']) ?? 'debit_card';
    const countryCode = asOptionalString(args['countryCode'])?.toUpperCase();

    const client = createCardOnrampClient({
      stripeSecretKey: ctx.providers?.stripeSecretKey,
      coinbaseAppId: ctx.providers?.coinbaseOnrampAppId,
      coinbaseApiKey: ctx.providers?.coinbaseOnrampApiKey,
      fetchImpl: ctx.fetchImpl,
    });

    if (client.availableProviders.length === 0) {
      throw new ProviderNotConfiguredError('CARD_ONRAMP', [
        'STRIPE_SECRET_KEY',
        'COINBASE_ONRAMP_APP_ID',
      ]);
    }

    const live = await resolveLiveCustomerBalances({
      store: ctx.store,
      workspaceId: ctx.workspaceId,
      actorId: ctx.actorId,
      scope: ctx.scope,
      stellarNetwork: ctx.stellarNetwork,
      sorobanRpcUrl: ctx.sorobanRpcUrl,
      horizonUrl: ctx.horizonUrl,
      fetchImpl: ctx.fetchImpl,
    });
    if (!live.wallet?.stellarAddress) {
      throw new Error(
        'WALLET_NOT_LINKED: Customer must complete wallet onboarding before starting a card on-ramp.'
      );
    }

    const session = await client.createSession({
      destinationAddress: live.wallet.stellarAddress,
      destinationNetwork: 'stellar',
      destinationAsset: currency === 'EUR' ? 'EURC' : 'USDC',
      fiatCurrency: currency,
      fiatAmountMajor: amountCents / 100,
    });

    const checkoutSessionId =
      session.provider === 'stripe' ? session.sessionId : session.sessionToken;
    const hostedUrl =
      session.hostedUrl ??
      `${resolvePublicAppUrl(ctx)}/onramp/${encodeURIComponent(checkoutSessionId)}`;

    const approval = await ctx.store.stageApproval({
      workspaceId: ctx.workspaceId,
      createdByUserId: ctx.actorId,
      actionType: 'wallet.card_onramp',
      summary: `Fund wallet ${formatMoneyAmount(amountCents, currency)} via ${paymentMethod} (${session.provider})`,
      amountCents,
      currency,
      payload: {
        provider: session.provider,
        checkoutSessionId,
        hostedUrl,
        paymentMethod,
        ...(countryCode ? { countryCode } : {}),
        amountCents,
        currency,
      },
      sourceChannel: ctx.channel,
    });

    await ctx.store.recordAuditEvent({
      workspaceId: ctx.workspaceId,
      actorUserId: ctx.actorId,
      category: 'wallet',
      action: 'wallet.stage_card_onramp',
      targetType: 'pending_approval',
      targetId: approval.id,
      metadata: { provider: session.provider, checkoutSessionId, amountCents, currency },
    });

    return {
      approval,
      checkoutSessionId,
      provider: session.provider,
      hostedUrl,
      elicitation: {
        mode: 'url',
        url: hostedUrl,
        ceremony: 'card_onramp',
        sessionId: checkoutSessionId,
      },
    };
  },

  async 'wallet.get_receipt'(ctx, args) {
    const receiptId = asOptionalString(args['receiptId']);
    const transferId = asOptionalString(args['transferId']);
    const approvalId = asOptionalString(args['approvalId']);
    const txHash = asOptionalString(args['txHash']);

    let settlement: RemittanceSettlementRecord | null = null;
    const lookupKey = receiptId ?? transferId;
    if (lookupKey) {
      const byRef = await ctx.store.getRemittanceSettlementByReference(lookupKey);
      const byId = byRef ?? (await ctx.store.getRemittanceSettlement(lookupKey));
      if (byId && byId.workspaceId === ctx.workspaceId) {
        settlement = byId;
      }
    }

    if (!settlement && txHash) {
      const list = await ctx.store.listRemittanceSettlements(ctx.actorId, 50);
      settlement =
        list.find(
          (item) =>
            item.workspaceId === ctx.workspaceId &&
            item.walletTxHash?.toLowerCase() === txHash.toLowerCase()
        ) ?? null;
    }

    if (!settlement && approvalId) {
      const list = await ctx.store.listRemittanceSettlements(ctx.actorId, 50);
      settlement =
        list.find(
          (item) =>
            item.workspaceId === ctx.workspaceId && item.metadata['approvalId'] === approvalId
        ) ?? null;
    }

    if (!settlement && !lookupKey && !txHash && !approvalId) {
      const list = await ctx.store.listRemittanceSettlements(ctx.actorId, 1);
      if (list[0] && list[0].workspaceId === ctx.workspaceId) {
        settlement = list[0];
      }
    }

    if (!settlement) {
      return { found: false, receipt: null };
    }

    const [beneficiary, referral] = await Promise.all([
      settlement.beneficiaryId
        ? ctx.store.getBeneficiary(settlement.beneficiaryId)
        : Promise.resolve(null),
      ctx.store.getOrCreateReferralCode(ctx.workspaceId, ctx.actorId),
    ]);

    const recipientName =
      beneficiary?.fullName ??
      (typeof settlement.metadata['recipientName'] === 'string'
        ? settlement.metadata['recipientName']
        : 'Recipient');
    const destinationDisplay =
      beneficiary?.bankName ??
      (typeof settlement.metadata['destinationDisplay'] === 'string'
        ? settlement.metadata['destinationDisplay']
        : `${settlement.corridor} · ${settlement.deliveryRail}`);

    const status = mapSettlementStatusToReceiptStatus(settlement.status);
    const publicBase = resolvePublicAppUrl(ctx);
    const pngPath = `/v1/receipts/${encodeURIComponent(settlement.referenceCode)}.png`;
    const svgPath = `/v1/receipts/${encodeURIComponent(settlement.referenceCode)}.svg`;
    const receiptPngUrl = `${publicBase}${pngPath}`;
    const netContracts = getStellarNetworkContracts(ctx.stellarNetwork ?? 'stellar-testnet');
    const explorerUrl = settlement.walletTxHash
      ? `${netContracts.explorerTxBaseUrl}${settlement.walletTxHash}`
      : undefined;

    const uiSpec = buildReceiptCardUiSpec({
      referenceCode: settlement.referenceCode,
      status,
      recipientName,
      destinationDisplay,
      sendDisplay: formatMoneyAmount(settlement.sendAmountCents, settlement.sendCurrency),
      feeDisplay: formatMoneyAmount(settlement.feeCents, settlement.sendCurrency),
      fxRateDisplay: `1 ${settlement.sendCurrency} = ${settlement.fxRate} ${settlement.receiveCurrency}`,
      receiveDisplay: formatMoneyAmount(settlement.receiveAmountCents, settlement.receiveCurrency),
      settledAt: settlement.updatedAt,
      referralCode: referral.referralCode,
      receiptImageUrl: receiptPngUrl,
      ...(explorerUrl ? { explorerUrl } : {}),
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
        referralCode: referral.referralCode,
        pngUrl: pngPath,
        svgUrl: svgPath,
        shareableUrl: receiptPngUrl,
        ...(explorerUrl ? { explorerUrl } : {}),
        createdAt: settlement.createdAt,
        settledAt: settlement.updatedAt,
      },
      uiSpec,
    };
  },

  async 'wallet.get_referral_summary'(ctx) {
    const [primary, referrals] = await Promise.all([
      ctx.store.getOrCreateReferralCode(ctx.workspaceId, ctx.actorId),
      ctx.store.listReferralsByReferrer(ctx.actorId),
    ]);
    const invitedCount = referrals.filter((r) => r.referredCustomerId !== null).length;
    const qualifiedCount = referrals.filter(
      (r) => r.status === 'qualified' || r.status === 'rewarded'
    ).length;
    const rewardCreditCents = referrals.reduce((sum, r) => sum + r.rewardCents, 0);

    return {
      customerId: ctx.actorId,
      referralCode: primary.referralCode,
      shareUrl: `${resolvePublicAppUrl(ctx)}/r/${encodeURIComponent(primary.referralCode)}`,
      invitedCount,
      qualifiedCount,
      rewardCreditCents,
      currency: primary.currency,
      referrals,
    };
  },

  async 'wallet.stage_session_delegation'(ctx, args) {
    const delegateLabel = asRequiredString(args['delegateLabel'], 'delegateLabel');
    const maxPerTxCents = asOptionalInteger(args['maxPerTxCents'], 0, 100);
    const maxDailyCents = asOptionalInteger(args['maxDailyCents'], 0, 100);
    if (maxPerTxCents < 100 || maxDailyCents < 100) {
      throw new Error('VALIDATION_ERROR: maxPerTxCents and maxDailyCents must be at least 100.');
    }
    if (maxPerTxCents > maxDailyCents) {
      throw new Error('VALIDATION_ERROR: maxPerTxCents cannot exceed maxDailyCents.');
    }

    const currency = sanitizeFiatCurrency(asOptionalString(args['currency']), 'USD');
    const expiresInHours = asOptionalInteger(args['expiresInHours'], 168, 1, 720);
    const allowedActions = asStringArray(args['allowedActions']);
    const allowedRecipients = asStringArray(args['allowedRecipients']);
    const recurrence = asOptionalString(args['recurrence']) ?? 'one_time';
    const scopeKind = resolveScopeKind(allowedActions);
    const expiresAt = new Date(Date.now() + expiresInHours * 3_600_000).toISOString();
    const delegatePublicKey = `oz_sess_${crypto.randomUUID().replace(/-/g, '')}`;

    const delegation = await ctx.store.saveSessionDelegation({
      workspaceId: ctx.workspaceId,
      customerId: ctx.actorId,
      delegateLabel,
      delegatePublicKey,
      scopeKind,
      maxPerTxCents,
      maxDailyCents,
      allowedCorridors: allowedRecipients,
      status: 'staged',
      expiresAt,
    });

    const summary = `Delegate bounded session key "${delegateLabel}" (max ${formatMoneyAmount(maxPerTxCents, currency)}/tx, ${formatMoneyAmount(maxDailyCents, currency)}/day, ${recurrence})`;
    const approval = await ctx.store.stageApproval({
      workspaceId: ctx.workspaceId,
      createdByUserId: ctx.actorId,
      actionType: 'wallet.session_delegation',
      summary,
      amountCents: maxDailyCents,
      currency,
      payload: {
        delegationId: delegation.id,
        delegateLabel,
        delegatePublicKey,
        scopeKind,
        maxPerTxCents,
        maxDailyCents,
        allowedActions,
        allowedRecipients,
        recurrence,
        expiresAt,
      },
      sourceChannel: ctx.channel,
    });

    const elicitation = await createPasskeyApprovalElicitation(ctx, {
      approval,
      sessionKind: 'session_delegation',
      recipientDisplayName: delegateLabel,
      bankDisplayName: 'Soroban OZ v0.8.0 Session Key',
      destinationCity: `${expiresInHours}h bounded`,
      prepared: {
        delegationId: delegation.id,
        scopeKind,
        maxPerTxCents,
        maxDailyCents,
        expiresAt,
      },
    });

    await ctx.store.recordAuditEvent({
      workspaceId: ctx.workspaceId,
      actorUserId: ctx.actorId,
      category: 'approval',
      action: 'wallet.stage_session_delegation',
      targetType: 'session_delegation',
      targetId: delegation.id,
      metadata: { approvalId: approval.id, maxPerTxCents, maxDailyCents, scopeKind },
    });

    return {
      approval,
      delegationId: delegation.id,
      delegation,
      expiresAt,
      elicitation,
    };
  },

  async 'wallet.list_session_delegations'(ctx, args) {
    const statusFilter = asOptionalString(args['status']);
    const all = await ctx.store.listSessionDelegations(ctx.actorId);
    const filtered = all
      .filter((item) => {
        if (item.workspaceId !== ctx.workspaceId) return false;
        if (!statusFilter) return true;
        if (statusFilter === 'pending') return item.status === 'staged';
        return item.status === statusFilter;
      })
      .map((item) => ({
        id: item.id,
        delegateLabel: item.delegateLabel,
        scopeKind: item.scopeKind,
        maxPerTxCents: item.maxPerTxCents,
        maxDailyCents: item.maxDailyCents,
        spentTodayCents: item.spentTodayCents,
        currency: 'USD',
        status: item.status === 'staged' ? 'pending' : item.status,
        rawStatus: item.status,
        expiresAt: item.expiresAt,
      }));

    return { delegations: filtered, count: filtered.length };
  },

  async 'wallet.revoke_session_delegation'(ctx, args) {
    const delegationId = asRequiredString(args['delegationId'], 'delegationId');
    const reason = asOptionalString(args['reason']);
    const existing = await ctx.store.getSessionDelegation(delegationId);
    if (
      !existing ||
      existing.workspaceId !== ctx.workspaceId ||
      existing.customerId !== ctx.actorId
    ) {
      throw new Error(`Session delegation "${delegationId}" not found.`);
    }
    const updated = await ctx.store.updateSessionDelegation(delegationId, { status: 'revoked' });
    if (!updated) {
      throw new Error(`Failed to revoke session delegation "${delegationId}".`);
    }
    await ctx.store.recordAuditEvent({
      workspaceId: ctx.workspaceId,
      actorUserId: ctx.actorId,
      category: 'wallet',
      action: 'wallet.revoke_session_delegation',
      targetType: 'session_delegation',
      targetId: delegationId,
      metadata: reason ? { reason } : {},
    });
    return {
      revoked: true,
      delegationId,
      status: 'revoked',
      ...(reason ? { reason } : {}),
    };
  },

  async 'wallet.screen_counterparty'(ctx, args) {
    const { profile, activeLang } = await resolveActorProfileAndLang(
      ctx,
      asOptionalString(args['locale'])
    );
    const defaultNetwork = ctx.stellarNetwork ?? 'stellar-testnet';
    const network = resolveStellarNetworkArg(args['network'], defaultNetwork);
    const endpoints = resolveScopedStellarEndpoints({
      network,
      defaultNetwork,
      sorobanRpcUrl: ctx.sorobanRpcUrl,
      horizonUrl: ctx.horizonUrl,
    });
    const screened = await screenStellarCounterparty({
      profile,
      address: asOptionalString(args['address']),
      handle: asOptionalString(args['handle']),
      counterparty: asOptionalString(args['counterparty']),
      amountCents: asOptionalInteger(args['amountCents'], 0, 0),
      currency: sanitizeFiatCurrency(
        asOptionalString(args['currency']) ?? profile?.displayCurrency,
        'USD'
      ),
      memo: asOptionalString(args['memo']),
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

  async 'wallet.explain_activity'(ctx, args) {
    const txHash = asRequiredString(args['txHash'], 'txHash');
    const { profile, wallet, activeLang } = await resolveActorProfileAndLang(
      ctx,
      asOptionalString(args['locale'])
    );
    const defaultNetwork = ctx.stellarNetwork ?? 'stellar-testnet';
    const network = resolveStellarNetworkArg(args['network'], defaultNetwork);
    const endpoints = resolveScopedStellarEndpoints({
      network,
      defaultNetwork,
      sorobanRpcUrl: ctx.sorobanRpcUrl,
      horizonUrl: ctx.horizonUrl,
    });
    const accountAddress = asOptionalString(args['accountAddress']) ?? wallet?.stellarAddress;
    const explained = await explainStellarTransaction({
      txHash,
      network,
      ...(accountAddress ? { accountAddress } : {}),
      ...endpoints,
      ...(ctx.fetchImpl ? { fetchImpl: ctx.fetchImpl } : {}),
    });
    const formatted = formatExplainedTransactionReply(explained, activeLang, profile);
    return {
      found: explained.found,
      title: formatted.title,
      explanation: formatted.explanation,
      transaction: explained,
    };
  },

  async 'wallet.resolve_handle'(ctx, args) {
    const handle = asRequiredString(args['handle'], 'handle');
    const { profile, activeLang } = await resolveActorProfileAndLang(
      ctx,
      asOptionalString(args['locale'])
    );
    const defaultNetwork = ctx.stellarNetwork ?? 'stellar-testnet';
    const network = resolveStellarNetworkArg(args['network'], defaultNetwork);
    const endpoints = resolveScopedStellarEndpoints({
      network,
      defaultNetwork,
      sorobanRpcUrl: ctx.sorobanRpcUrl,
    });
    const resolved = await resolveStellarHandle({
      handle,
      network,
      ...(endpoints.sorobanRpcUrl ? { sorobanRpcUrl: endpoints.sorobanRpcUrl } : {}),
      ...(ctx.fetchImpl ? { fetchImpl: ctx.fetchImpl } : {}),
    });
    const savedContact = profile ? resolveContactFromProfile(profile, handle) : null;
    const msgs = getMessages(activeLang, 'en');
    if (!resolved.ok) {
      return { ...resolved, savedContact, warnings: [] };
    }
    const addressChange = detectHandleAddressChange({
      handle: resolved.handle,
      previousAddress: savedContact?.stellarAddress,
      resolvedAddress: resolved.accountId,
    });
    const warnings = addressChange.changed
      ? [formatTemplate(msgs.security.handleChangedWarning, { handle: resolved.handle })]
      : [];
    const summary = addressChange.changed
      ? warnings[0]!
      : formatTemplate(msgs.stellar.handleResolvedSummary, { handle: resolved.handle });
    return {
      ...resolved,
      savedContact,
      addressChange,
      ...(addressChange.warningCode ? { warningCode: addressChange.warningCode } : {}),
      warnings,
      summary,
    };
  },

  async 'wallet.discover_anchors'(ctx, args) {
    const requestedNetwork = asOptionalString(args['network'])
      ? resolveStellarNetworkArg(args['network'], ctx.stellarNetwork ?? 'stellar-testnet')
      : undefined;
    const anchors = listVerifiedStellarAnchors(requestedNetwork);
    const domain = asOptionalString(args['domain']);
    const discovered = domain
      ? await discoverStellarAnchor({
          domain,
          ...(ctx.fetchImpl ? { fetchImpl: ctx.fetchImpl } : {}),
        })
      : undefined;
    return {
      network: requestedNetwork ?? ctx.stellarNetwork ?? 'stellar-testnet',
      anchors,
      count: anchors.length,
      ...(discovered ? { discovered } : {}),
    };
  },

  async 'wallet.list_savings_vaults'(ctx, args) {
    const network = resolveStellarNetworkArg(
      args['network'],
      ctx.stellarNetwork ?? 'stellar-testnet'
    );
    const vaults = listStellarYieldVaults(network);
    const positions = await ctx.store.listYieldPositions(ctx.actorId);
    return { network, vaults, positions, count: vaults.length };
  },

  async 'wallet.get_spending_policy'(ctx) {
    const { profile, wallet } = await resolveActorProfileAndLang(ctx);
    return {
      customerId: ctx.actorId,
      walletFound: Boolean(wallet),
      onchainPolicy: wallet?.onchainPolicy ?? {},
      personalSecurity: profile?.security ?? null,
    };
  },

  async 'wallet.list_guardians'(ctx) {
    const guardians = await ctx.store.listWalletGuardians(ctx.actorId);
    return { customerId: ctx.actorId, guardians, count: guardians.length };
  },

  async 'wallet.list_payment_links'(ctx, args) {
    const limit = asOptionalInteger(args['limit'], 20, 1, 50);
    const links = await ctx.store.listClaimablePaymentLinks(ctx.actorId, limit);
    return { customerId: ctx.actorId, links, count: links.length };
  },

  async 'wallet.list_rate_alerts'(ctx, args) {
    const statusRaw = asOptionalString(args['status']);
    const status =
      statusRaw === 'active' ||
      statusRaw === 'triggered' ||
      statusRaw === 'paused' ||
      statusRaw === 'cancelled'
        ? statusRaw
        : undefined;
    const baseCurrency = asOptionalString(args['baseCurrency'])?.toUpperCase();
    const quoteCurrency = asOptionalString(args['quoteCurrency'])?.toUpperCase();
    const alerts = await ctx.store.listFxRateAlerts({
      customerId: ctx.actorId,
      ...(status ? { status } : {}),
      ...(baseCurrency ? { baseCurrency } : {}),
      ...(quoteCurrency ? { quoteCurrency } : {}),
    });
    return { customerId: ctx.actorId, alerts, count: alerts.length };
  },

  async 'wallet.quote_stellar_fx'(ctx, args) {
    const defaultNetwork = ctx.stellarNetwork ?? 'stellar-testnet';
    const network = resolveStellarNetworkArg(args['network'], defaultNetwork);
    const endpoints = resolveScopedStellarEndpoints({
      network,
      defaultNetwork,
      horizonUrl: ctx.horizonUrl,
    });
    const sourceAsset = normalizeStellarPathAsset(args['sourceAsset']) ?? 'USDC';
    const destinationAsset =
      normalizeStellarPathAsset(args['destinationAsset']) ??
      (sourceAsset === 'USDC' ? 'EURC' : 'USDC');
    let sourceAmount = '100.00';
    if (typeof args['sourceAmount'] === 'string' && args['sourceAmount'].trim()) {
      sourceAmount = args['sourceAmount'].trim();
    } else {
      const cents = resolveOptionalPositiveCents(args['amountCents'], args['sourceAmount']);
      if (cents !== undefined) {
        sourceAmount = (cents / 100).toFixed(2);
      }
    }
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

  async 'wallet.stage_payment_link'(ctx, args) {
    const { profile, activeLang } = await resolveActorProfileAndLang(ctx);
    const msgs = getMessages(activeLang, 'en');
    const kind = args['kind'] === 'payment_request' ? 'payment_request' : 'claimable_link';
    const amountCents = asOptionalInteger(args['amountCents'], 0, 1);
    if (amountCents < 1) {
      throw new Error('amountCents must be a positive integer.');
    }
    const linkCurrency = sanitizeFiatCurrency(
      asOptionalString(args['currency']) ?? profile?.displayCurrency,
      'USD'
    );
    const recipientName = asOptionalString(args['recipientName']);
    const expiresInHours = asOptionalInteger(args['expiresInHours'], 72, 1, 720);
    const expiresAt = new Date(Date.now() + expiresInHours * 3_600_000).toISOString();
    const rawClaimCode = crypto.randomUUID().replace(/-/g, '');
    const claimCodeHash = await hashSecretToken(rawClaimCode, 'pasillo:claim-link:v1');

    const paymentLink = await ctx.store.saveClaimablePaymentLink({
      workspaceId: ctx.workspaceId,
      senderCustomerId: ctx.actorId,
      kind,
      claimCodeHash,
      recipientHint: recipientName ?? null,
      assetCode: linkCurrency === 'EUR' ? 'EURC' : 'USDC',
      amountCents,
      currency: linkCurrency,
      status: 'staged',
      expiresAt,
    });

    const formattedAmount = formatLocaleMoney(
      amountCents,
      linkCurrency,
      LOCALE_CATALOG[activeLang].defaultLocale
    );
    const summary = recipientName
      ? `${msgs.approval.claimLinkHeading}: ${formattedAmount} (${recipientName})`
      : `${msgs.approval.claimLinkHeading}: ${formattedAmount}`;

    const approval = await ctx.store.stageApproval({
      workspaceId: ctx.workspaceId,
      createdByUserId: ctx.actorId,
      actionType: 'wallet.claimable_payment_link',
      summary,
      amountCents,
      currency: linkCurrency,
      payload: {
        kind,
        paymentLinkId: paymentLink.id,
        customerId: ctx.actorId,
        amountCents,
        currency: linkCurrency,
        ...(recipientName ? { recipientName } : {}),
        expiresAt,
      },
      sourceChannel: ctx.channel,
    });
    await ctx.store.recordAuditEvent({
      workspaceId: ctx.workspaceId,
      actorUserId: ctx.actorId,
      category: 'approval',
      action: 'wallet.stage_payment_link',
      targetType: 'pending_approval',
      targetId: approval.id,
      metadata: { channel: ctx.channel, paymentLinkId: paymentLink.id, kind, amountCents },
    });
    return { approval, paymentLink };
  },

  async 'wallet.stage_spending_limit'(ctx, args) {
    const { profile, activeLang } = await resolveActorProfileAndLang(ctx);
    const msgs = getMessages(activeLang, 'en');
    const dailyLimitCents = asOptionalInteger(args['dailyLimitCents'], 0, 1);
    if (dailyLimitCents < 1) {
      throw new Error('dailyLimitCents must be a positive integer.');
    }
    const singleTxLimitCents = resolveOptionalPositiveCents(args['singleTxLimitCents'], undefined);
    const policyCurrency = sanitizeFiatCurrency(
      asOptionalString(args['currency']) ?? profile?.displayCurrency,
      'USD'
    );
    const formattedLimit = formatLocaleMoney(
      dailyLimitCents,
      policyCurrency,
      LOCALE_CATALOG[activeLang].defaultLocale
    );
    const summary = formatTemplate(msgs.stellar.spendingLimitSummary, { limit: formattedLimit });

    const approval = await ctx.store.stageApproval({
      workspaceId: ctx.workspaceId,
      createdByUserId: ctx.actorId,
      actionType: 'wallet.update_spending_policy',
      summary,
      amountCents: dailyLimitCents,
      currency: policyCurrency,
      payload: {
        customerId: ctx.actorId,
        dailyLimitCents,
        ...(singleTxLimitCents !== undefined ? { singleTxLimitCents } : {}),
        currency: policyCurrency,
      },
      sourceChannel: ctx.channel,
    });
    await ctx.store.recordAuditEvent({
      workspaceId: ctx.workspaceId,
      actorUserId: ctx.actorId,
      category: 'approval',
      action: 'wallet.stage_spending_limit',
      targetType: 'pending_approval',
      targetId: approval.id,
      metadata: { channel: ctx.channel, dailyLimitCents, currency: policyCurrency },
    });
    return { approval };
  },

  async 'wallet.stage_guardian'(ctx, args) {
    const { activeLang } = await resolveActorProfileAndLang(ctx);
    const msgs = getMessages(activeLang, 'en');
    const guardianLabel = asRequiredString(args['guardianLabel'], 'guardianLabel');
    const signerKey = asRequiredString(args['signerKey'], 'signerKey');
    const guardianWaId = asOptionalString(args['guardianWaId']);
    const threshold = asOptionalInteger(args['threshold'], 1, 1, 15);
    const weight = asOptionalInteger(args['weight'], 1, 1, 100);

    const guardian = await ctx.store.upsertWalletGuardian({
      customerId: ctx.actorId,
      guardianLabel,
      guardianWaId: guardianWaId ?? null,
      signerKey,
      policyType: threshold > 1 ? 'weighted' : 'threshold',
      weight,
      status: 'pending',
    });

    const summary = formatTemplate(msgs.stellar.guardianAddedSummary, { name: guardianLabel });
    const approval = await ctx.store.stageApproval({
      workspaceId: ctx.workspaceId,
      createdByUserId: ctx.actorId,
      actionType: 'wallet.add_guardian',
      summary,
      amountCents: 0,
      currency: 'USD',
      payload: {
        customerId: ctx.actorId,
        guardianId: guardian.id,
        guardianLabel,
        ...(guardianWaId ? { guardianWaId } : {}),
        signerKey,
        threshold,
        weight,
      },
      sourceChannel: ctx.channel,
    });
    await ctx.store.recordAuditEvent({
      workspaceId: ctx.workspaceId,
      actorUserId: ctx.actorId,
      category: 'approval',
      action: 'wallet.stage_guardian',
      targetType: 'pending_approval',
      targetId: approval.id,
      metadata: { channel: ctx.channel, guardianId: guardian.id, guardianLabel, threshold },
    });
    return { approval, guardian };
  },

  async 'wallet.stage_recovery_request'(ctx, args) {
    const { activeLang } = await resolveActorProfileAndLang(ctx);
    const msgs = getMessages(activeLang, 'en');
    const reason = asRequiredString(args['reason'], 'reason');
    const timelockRaw = args['timelockSeconds'];
    const timelockSeconds =
      typeof timelockRaw === 'number' && Number.isFinite(timelockRaw)
        ? Math.round(timelockRaw)
        : 86_400;
    if (timelockSeconds < 86_400) {
      throw new Error(
        'SECURITY_BLOCK: Recovery timelockSeconds must be at least 86400 seconds (24 hours).'
      );
    }
    const guardianApprovals = asStringArray(args['guardianApprovals']);
    const unlockAt = new Date(Date.now() + timelockSeconds * 1_000).toISOString();
    const summary = `${msgs.approval.guardianHeading}: ${reason} (${Math.round(timelockSeconds / 3_600)}h timelock)`;

    const approval = await ctx.store.stageApproval({
      workspaceId: ctx.workspaceId,
      createdByUserId: ctx.actorId,
      actionType: 'wallet.initiate_recovery',
      summary,
      amountCents: 0,
      currency: 'USD',
      payload: {
        customerId: ctx.actorId,
        reason,
        guardianApprovals,
        timelockSeconds,
        unlockAt,
      },
      sourceChannel: ctx.channel,
    });
    await ctx.store.recordAuditEvent({
      workspaceId: ctx.workspaceId,
      actorUserId: ctx.actorId,
      category: 'approval',
      action: 'wallet.stage_recovery_request',
      targetType: 'pending_approval',
      targetId: approval.id,
      metadata: { channel: ctx.channel, timelockSeconds, reason },
    });
    return { approval };
  },

  async 'wallet.stage_anchor_cashout'(ctx, args) {
    const { profile, activeLang } = await resolveActorProfileAndLang(ctx);
    const msgs = getMessages(activeLang, 'en');
    const anchorDomain = normalizeSafeAnchorDomain(
      asRequiredString(args['anchorDomain'], 'anchorDomain')
    );
    const amountCents = asOptionalInteger(args['amountCents'], 0, 1);
    if (amountCents < 1) {
      throw new Error('amountCents must be a positive integer.');
    }
    const cashoutCurrency = sanitizeFiatCurrency(
      asOptionalString(args['currency']) ?? profile?.displayCurrency,
      'USD'
    );
    const destinationCity = asOptionalString(args['destinationCity']);
    const anchorKind = args['kind'] === 'deposit' ? 'deposit' : 'withdraw';
    const expiresAt = new Date(Date.now() + 3_600_000).toISOString();

    const anchorSession = await ctx.store.saveAnchorSession({
      customerId: ctx.actorId,
      workspaceId: ctx.workspaceId,
      anchorDomain,
      kind: anchorKind,
      assetCode: cashoutCurrency,
      amountCents,
      status: 'staged',
      expiresAt,
    });

    const summary = formatTemplate(msgs.stellar.anchorReadySummary, { anchor: anchorDomain });
    const approval = await ctx.store.stageApproval({
      workspaceId: ctx.workspaceId,
      createdByUserId: ctx.actorId,
      actionType: 'wallet.anchor_cashout',
      summary,
      amountCents,
      currency: cashoutCurrency,
      payload: {
        customerId: ctx.actorId,
        anchorSessionId: anchorSession.id,
        anchorDomain,
        kind: anchorKind,
        amountCents,
        currency: cashoutCurrency,
        ...(destinationCity ? { destinationCity } : {}),
      },
      sourceChannel: ctx.channel,
    });
    await ctx.store.recordAuditEvent({
      workspaceId: ctx.workspaceId,
      actorUserId: ctx.actorId,
      category: 'approval',
      action: 'wallet.stage_anchor_cashout',
      targetType: 'pending_approval',
      targetId: approval.id,
      metadata: { channel: ctx.channel, anchorSessionId: anchorSession.id, anchorDomain },
    });
    return { approval, anchorSession };
  },

  async 'wallet.stage_savings_deposit'(ctx, args) {
    const { activeLang } = await resolveActorProfileAndLang(ctx);
    const msgs = getMessages(activeLang, 'en');
    const network = resolveStellarNetworkArg(
      args['network'],
      ctx.stellarNetwork ?? 'stellar-testnet'
    );
    const rawVaultId = asRequiredString(args['vaultId'], 'vaultId');
    const vault = getStellarYieldVault(network, rawVaultId);
    if (!vault) {
      throw new Error(`SECURITY_BLOCK: Unpinned or unknown Stellar savings vault "${rawVaultId}".`);
    }
    const amountCents = asOptionalInteger(args['amountCents'], 0, 1);
    if (amountCents < 1) {
      throw new Error('amountCents must be a positive integer.');
    }
    const savingsCurrency = sanitizeFiatCurrency(asOptionalString(args['currency']) ?? vault.asset);
    const formattedAmount = formatLocaleMoney(
      amountCents,
      savingsCurrency,
      LOCALE_CATALOG[activeLang].defaultLocale
    );
    const apy = `${(vault.apyBpsEstimate / 100).toFixed(2)}%`;
    const summary = formatTemplate(msgs.stellar.savingsSummary, {
      vault: vault.name,
      amount: formattedAmount,
      apy,
    });

    const approval = await ctx.store.stageApproval({
      workspaceId: ctx.workspaceId,
      createdByUserId: ctx.actorId,
      actionType: 'wallet.yield_deposit',
      summary,
      amountCents,
      currency: savingsCurrency,
      payload: {
        customerId: ctx.actorId,
        vaultId: vault.id,
        protocol: vault.protocol,
        vaultAddress: vault.contractId,
        vaultName: vault.name,
        asset: vault.asset,
        apyBpsEstimate: vault.apyBpsEstimate,
        amountCents,
        currency: savingsCurrency,
        network,
        operation: 'deposit',
      },
      sourceChannel: ctx.channel,
    });
    await ctx.store.recordAuditEvent({
      workspaceId: ctx.workspaceId,
      actorUserId: ctx.actorId,
      category: 'approval',
      action: 'wallet.stage_savings_deposit',
      targetType: 'pending_approval',
      targetId: approval.id,
      metadata: { channel: ctx.channel, vaultId: vault.id, amountCents, network },
    });
    return { approval, vault };
  },

  async 'wallet.stage_savings_withdraw'(ctx, args) {
    const { activeLang } = await resolveActorProfileAndLang(ctx);
    const msgs = getMessages(activeLang, 'en');
    const network = resolveStellarNetworkArg(
      args['network'],
      ctx.stellarNetwork ?? 'stellar-testnet'
    );
    const rawVaultId = asRequiredString(args['vaultId'], 'vaultId');
    const vault = getStellarYieldVault(network, rawVaultId);
    if (!vault) {
      throw new Error(`SECURITY_BLOCK: Unpinned or unknown Stellar savings vault "${rawVaultId}".`);
    }
    const amountCents = asOptionalInteger(args['amountCents'], 0, 1);
    if (amountCents < 1) {
      throw new Error('amountCents must be a positive integer.');
    }
    const savingsCurrency = sanitizeFiatCurrency(asOptionalString(args['currency']) ?? vault.asset);
    const formattedAmount = formatLocaleMoney(
      amountCents,
      savingsCurrency,
      LOCALE_CATALOG[activeLang].defaultLocale
    );
    const apy = `${(vault.apyBpsEstimate / 100).toFixed(2)}%`;
    const summary = formatTemplate(msgs.stellar.savingsSummary, {
      vault: vault.name,
      amount: formattedAmount,
      apy,
    });

    const approval = await ctx.store.stageApproval({
      workspaceId: ctx.workspaceId,
      createdByUserId: ctx.actorId,
      actionType: 'wallet.yield_withdraw',
      summary,
      amountCents,
      currency: savingsCurrency,
      payload: {
        customerId: ctx.actorId,
        vaultId: vault.id,
        protocol: vault.protocol,
        vaultAddress: vault.contractId,
        vaultName: vault.name,
        asset: vault.asset,
        apyBpsEstimate: vault.apyBpsEstimate,
        amountCents,
        currency: savingsCurrency,
        network,
        operation: 'withdraw',
      },
      sourceChannel: ctx.channel,
    });
    await ctx.store.recordAuditEvent({
      workspaceId: ctx.workspaceId,
      actorUserId: ctx.actorId,
      category: 'approval',
      action: 'wallet.stage_savings_withdraw',
      targetType: 'pending_approval',
      targetId: approval.id,
      metadata: { channel: ctx.channel, vaultId: vault.id, amountCents, network },
    });
    return { approval, vault };
  },

  async 'wallet.set_rate_alert'(ctx, args) {
    const { wallet, activeLang } = await resolveActorProfileAndLang(ctx);
    const msgs = getMessages(activeLang, 'en');
    const baseCurrency = sanitizeFiatCurrency(
      asRequiredString(args['baseCurrency'], 'baseCurrency')
    );
    const quoteCurrency = sanitizeFiatCurrency(
      asRequiredString(args['quoteCurrency'], 'quoteCurrency')
    );
    const direction: 'above' | 'below' = args['direction'] === 'below' ? 'below' : 'above';

    let targetRateMicros: number | undefined;
    if (
      typeof args['targetRateMicros'] === 'number' &&
      Number.isFinite(args['targetRateMicros']) &&
      args['targetRateMicros'] > 0
    ) {
      targetRateMicros = Math.round(args['targetRateMicros']);
    } else if (
      typeof args['targetRate'] === 'number' &&
      Number.isFinite(args['targetRate']) &&
      args['targetRate'] > 0
    ) {
      targetRateMicros = Math.round(args['targetRate'] * 1_000_000);
    }
    if (!targetRateMicros || targetRateMicros <= 0) {
      throw new Error('targetRate or targetRateMicros must be a positive number.');
    }

    const alert = await ctx.store.createFxRateAlert({
      workspaceId: ctx.workspaceId,
      customerId: ctx.actorId,
      whatsappUserId: wallet?.whatsappUserId ?? (ctx.channel === 'whatsapp' ? ctx.actorId : null),
      baseCurrency,
      quoteCurrency,
      direction,
      targetRateMicros,
      status: 'active',
    });

    const targetDisplay = (targetRateMicros / 1_000_000).toFixed(4);
    const pair = `${baseCurrency}/${quoteCurrency}`;
    const summary = formatTemplate(msgs.stellar.rateAlertSet, {
      pair,
      direction,
      target: targetDisplay,
    });
    await updatePersonalWalletPreferences(ctx.personalWalletStore, {
      communicationNote: `FX rate alert ${pair} ${direction} ${targetDisplay} (${alert.id})`,
    });
    await ctx.store.recordAuditEvent({
      workspaceId: ctx.workspaceId,
      actorUserId: ctx.actorId,
      category: 'wallet',
      action: 'wallet.set_rate_alert',
      targetType: 'fx_rate_alert',
      targetId: alert.id,
      metadata: {
        channel: ctx.channel,
        baseCurrency,
        quoteCurrency,
        direction,
        targetRateMicros,
      },
    });
    return { alert, summary };
  },
};

export const CATALOG_TOOLS: readonly CatalogToolDefinition[] = CANONICAL_TOOL_CATALOG.map(
  (descriptor) => {
    const handler = TOOL_HANDLERS[descriptor.name];
    if (!handler) {
      throw new Error(`Missing MCP catalog handler for canonical tool "${descriptor.name}".`);
    }
    return Object.assign({}, descriptor, { handler });
  }
);

const CATALOG_MAP = new Map<string, CatalogToolDefinition>(
  CATALOG_TOOLS.map((tool) => [tool.name, tool])
);

export function getCatalogToolsForScope(options: {
  readonly readOnly: boolean;
  readonly toolsets?: readonly KnownToolset[];
}): readonly CatalogToolDefinition[] {
  const allowedSets =
    options.toolsets && options.toolsets.length > 0 ? new Set(options.toolsets) : null;
  return CATALOG_TOOLS.filter((tool) => {
    if (options.readOnly && !tool.readOnly) return false;
    if (allowedSets && !allowedSets.has(tool.toolset)) return false;
    return true;
  });
}

export function findCatalogTool(
  name: string,
  options: { readonly readOnly: boolean; readonly toolsets?: readonly KnownToolset[] }
): CatalogToolDefinition | null {
  const tool = CATALOG_MAP.get(name);
  if (!tool) return null;
  if (options.toolsets && options.toolsets.length > 0 && !options.toolsets.includes(tool.toolset)) {
    return null;
  }
  if (options.readOnly && !tool.readOnly) {
    return null;
  }
  return tool;
}

export function getRawCatalogTool(name: string): CatalogToolDefinition | undefined {
  return CATALOG_MAP.get(name);
}

export function createDefaultCatalogContext(options: {
  readonly store: HarnessStore;
  readonly workspaceId: string;
  readonly actorId: string;
  readonly scope: HarnessScope;
  readonly channel: string;
  readonly readOnly: boolean;
  readonly memoryBackend?: TurnMemoryBackend;
  readonly personalWalletStore?: PersonalWalletMemoryStore;
  readonly httpBackend?: CatalogHttpBackend;
  readonly rampService?: CatalogServiceFetcher;
  readonly fxService?: CatalogServiceFetcher;
  readonly approvalService?: CatalogServiceFetcher;
  readonly transcribeAudio?: CatalogAudioTranscriber;
  readonly parseMediaDocument?: CatalogMediaDocumentParser;
  readonly providers?: CatalogProviderConfig;
  readonly onBackendCall?: (toolName: string) => void;
  readonly stellarNetwork?: StellarNetwork;
  readonly sorobanRpcUrl?: string;
  readonly horizonUrl?: string;
  readonly ravenProvider?: StellarRavenKnowledgeProvider | null;
  readonly ravenToken?: string;
  readonly ravenEndpoint?: string;
  readonly fetchImpl?: typeof fetch;
}): CatalogExecutionContext {
  return {
    store: options.store,
    memoryBackend:
      options.memoryBackend ??
      createScopedInMemoryBackend(options.workspaceId, options.scope, options.actorId),
    personalWalletStore:
      options.personalWalletStore ?? createInMemoryPersonalWalletStore(options.actorId),
    workspaceId: options.workspaceId,
    actorId: options.actorId,
    scope: options.scope,
    channel: options.channel,
    readOnly: options.readOnly,
    httpBackend: options.httpBackend,
    rampService: options.rampService,
    fxService: options.fxService,
    approvalService: options.approvalService,
    transcribeAudio: options.transcribeAudio,
    parseMediaDocument: options.parseMediaDocument,
    providers: options.providers,
    onBackendCall: options.onBackendCall,
    stellarNetwork: options.stellarNetwork,
    sorobanRpcUrl: options.sorobanRpcUrl,
    horizonUrl: options.horizonUrl,
    ravenProvider: options.ravenProvider,
    ravenToken: options.ravenToken,
    ravenEndpoint: options.ravenEndpoint,
    fetchImpl: options.fetchImpl,
  };
}

export async function executeCatalogTool(
  tool: CatalogToolDefinition,
  ctx: CatalogExecutionContext,
  args: Record<string, unknown>
): Promise<unknown> {
  if (ctx.readOnly && !tool.readOnly) {
    throw new Error(`Tool "${tool.name}" is a write operation and is blocked in read-only mode.`);
  }
  ctx.onBackendCall?.(tool.name);
  if (ctx.httpBackend && tool.toolset !== 'memory') {
    try {
      return await ctx.httpBackend.execute({
        tool: tool.name,
        args,
        workspaceId: ctx.workspaceId,
        actorId: ctx.actorId,
        scope: ctx.scope,
        readOnly: ctx.readOnly,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (/unknown.*tool|404|not implemented/i.test(msg)) {
        return tool.handler(ctx, args);
      }
      throw err;
    }
  }
  return tool.handler(ctx, args);
}
