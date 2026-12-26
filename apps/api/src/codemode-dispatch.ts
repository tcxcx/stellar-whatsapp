import {
  type ApprovalStatus,
  type BeneficiaryDeliveryRail,
  type CustomerWalletRecord,
  type HarnessStore,
  hashSecretToken,
  type OpsItemStatus,
  type RemittanceSettlementRecord,
  type SessionDelegationScopeKind,
} from '@stellar-whatsapp/db';
import { createDiditKycClient } from '@stellar-whatsapp/didit';
import {
  CANONICAL_TOOL_BY_NAME,
  CANONICAL_TOOL_CATALOG,
  FORBIDDEN_ARBITRARY_CALL_NAMES,
  type HarnessScope,
  isKnownToolset,
  isWriteOrStagingToolName,
  type KnownToolset,
  searchCanonicalCatalog,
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
  updatePersonalWalletPreferences,
  type WalletEntityTrust,
} from '@stellar-whatsapp/intelligence';
import {
  CORRIDOR_CATALOG,
  type DeliveryRail,
  isProviderNotConfiguredError,
  isRemittanceCountryCode,
  listCorridors,
  ProviderNotConfiguredError,
  quoteEcuadorOfframp,
  quoteRemittanceCorridor,
  type RemittanceCountryCode,
  validateEcuadorCedulaOrRuc,
  validateMexicanClabe,
} from '@stellar-whatsapp/ramp-core';
import type { StellarRavenKnowledgeProvider } from '@stellar-whatsapp/stellar-raven';
import type { CanonicalTransferIntent, WalletAccountRecord } from '@stellar-whatsapp/wallet-core';
import {
  type ArcBalanceAssetDescriptor,
  type ArcNetwork,
  EVM_PINNED_CONTRACTS,
  readArcMulticurrencyBalances,
} from '@stellar-whatsapp/wallet-evm';
import { evaluateWalletPolicy, type WalletPolicyConfig } from '@stellar-whatsapp/wallet-policy';
import {
  createStellarWalletAdapter,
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
  STELLAR_PINNED_CONTRACTS,
  type StellarNetwork,
} from '@stellar-whatsapp/wallet-stellar';
import {
  type ChannelAdapterConfig,
  downloadWhatsAppMedia,
  extractWhatsAppMediaVision,
  transcribeWhatsAppAudio,
  type WhatsAppAudioConfig,
  type WhatsAppVisionConfig,
} from '@stellar-whatsapp/whatsapp';
import { mapSettlementReceiptStatus } from './receipts';

export interface CodeModeServiceFetcher {
  fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response>;
}

export interface CodeModeProviderConfig {
  readonly diditApiKey?: string;
  readonly diditWorkflowId?: string;
  readonly diditCallbackUrl?: string;
}

export interface CodeModeDispatchContext {
  readonly store: HarnessStore;
  readonly workspaceId: string;
  readonly actorId: string;
  readonly scope: HarnessScope;
  readonly channel: string;
  readonly readOnly: boolean;
  readonly adapterConfig?: ChannelAdapterConfig;
  readonly audioConfig?: WhatsAppAudioConfig;
  readonly visionConfig?: WhatsAppVisionConfig;
  readonly memoryBackend?: TurnMemoryBackend;
  readonly personalWalletStore?: PersonalWalletMemoryStore;
  readonly stellarNetwork?: StellarNetwork;
  readonly sorobanRpcUrl?: string;
  readonly horizonUrl?: string;
  readonly arcRpcUrl?: string;
  readonly goldskyEdgeApiKey?: string;
  readonly liveRpc?: boolean;
  readonly ravenProvider?: StellarRavenKnowledgeProvider | null;
  readonly ravenToken?: string;
  readonly rampService?: CodeModeServiceFetcher;
  readonly fxService?: CodeModeServiceFetcher;
  readonly approvalService?: CodeModeServiceFetcher;
  readonly approvalPublicUrl?: string;
  readonly publicAppUrl?: string;
  readonly providers?: CodeModeProviderConfig;
  readonly fetchImpl?: typeof fetch;
}

export interface CodeModeCatalogDescriptor {
  readonly name: string;
  readonly toolset: KnownToolset;
  readonly readOnly: boolean;
  readonly description: string;
  readonly score?: number;
}

export const API_CODEMODE_CATALOG: readonly CodeModeCatalogDescriptor[] =
  CANONICAL_TOOL_CATALOG.map((entry) => ({
    name: entry.name,
    toolset: entry.toolset,
    readOnly: entry.readOnly,
    description: entry.description,
  }));

export class CodeModeDispatchError extends Error {
  readonly status: 400 | 403 | 404 | 409 | 502 | 503;
  readonly code: string;
  readonly details?: Record<string, unknown>;

  constructor(
    message: string,
    status: 400 | 403 | 404 | 409 | 502 | 503,
    code: string,
    details?: Record<string, unknown>
  ) {
    super(message);
    this.name = 'CodeModeDispatchError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

const STELLAR_STRKEY_RE = /^[GC][A-Z2-7]{55}$/;
const EVM_ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;
const DEFAULT_APPROVAL_PUBLIC_URL =
  'https://stellar-whatsapp-approval.tomas-cordero-esp.workers.dev';
const DEFAULT_PUBLIC_APP_URL = 'https://pasillo.app';

const DEFAULT_WALLET_POLICY: WalletPolicyConfig = {
  maxSingleTransferCents: 250_000,
  maxDailyVolumeCents: 500_000,
  dailySpentCents: 0,
  requirePasskeyAboveCents: 100,
  allowedNetworks: ['stellar-testnet', 'stellar-mainnet', 'arc-testnet', 'arc-mainnet'],
};

const VALID_OPS_STATUSES = new Set<OpsItemStatus>([
  'draft',
  'open',
  'approved',
  'executed',
  'rejected',
]);

const VALID_APPROVAL_STATUSES = new Set<ApprovalStatus>([
  'pending',
  'approved',
  'rejected',
  'expired',
  'cancelled',
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function asOptionalString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

function asRequiredString(value: unknown, field: string): string {
  const str = asOptionalString(value);
  if (!str) {
    throw new CodeModeDispatchError(`Missing required field "${field}".`, 400, 'INVALID_ARGS');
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

function maskAccountLast4(accountNumber: string | null | undefined): string | undefined {
  const cleaned = accountNumber?.replace(/\s+/g, '');
  if (!cleaned) return undefined;
  return cleaned.length <= 4 ? cleaned : cleaned.slice(-4);
}

function minorToCents(rawAmount: string, decimals: number): number {
  if (!/^\d+$/.test(rawAmount)) return 0;
  const raw = BigInt(rawAmount);
  if (raw <= 0n) return 0;
  if (decimals >= 2) {
    const cents = raw / 10n ** BigInt(decimals - 2);
    return Number.isSafeInteger(Number(cents)) ? Number(cents) : 0;
  }
  const scaled = raw * 10n ** BigInt(2 - decimals);
  return Number.isSafeInteger(Number(scaled)) ? Number(scaled) : 0;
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
    throw new CodeModeDispatchError(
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
    throw new CodeModeDispatchError(
      `Unsupported remittance corridor "${corridor}".`,
      400,
      'INVALID_ARGS'
    );
  }
  return 'EC';
}

function mapPayoutMethodToDeliveryRail(payoutMethod: string | undefined): DeliveryRail {
  if (payoutMethod === 'cash_pickup') return 'cash_pickup';
  if (payoutMethod === 'mobile_wallet' || payoutMethod === 'stellar_wallet') return 'mobile_wallet';
  return 'bank_deposit';
}

function resolveScopeKind(allowedActions: readonly string[]): SessionDelegationScopeKind {
  if (allowedActions.length === 0) return 'all_bounded';
  const joined = allowedActions.join(',').toLowerCase();
  if (allowedActions.length === 1 && (joined.includes('remit') || joined.includes('transfer'))) {
    return 'remittance';
  }
  if (allowedActions.length === 1 && (joined.includes('fx') || joined.includes('convert'))) {
    return 'fx_convert';
  }
  return 'all_bounded';
}

function resolveApprovalBaseUrl(ctx: CodeModeDispatchContext): string {
  return (ctx.approvalPublicUrl?.trim() || DEFAULT_APPROVAL_PUBLIC_URL).replace(/\/+$/, '');
}

function resolvePublicAppUrl(ctx: CodeModeDispatchContext): string {
  return (ctx.publicAppUrl?.trim() || DEFAULT_PUBLIC_APP_URL).replace(/\/+$/, '');
}

function buildStellarAccountRecord(
  wallet: CustomerWalletRecord,
  network: StellarNetwork
): WalletAccountRecord {
  return {
    accountId: `swa_${wallet.customerId}`,
    customerId: wallet.customerId,
    lane: 'customer_self_custody',
    family: 'stellar',
    network,
    address: wallet.stellarAddress,
    contractVersion: `oz-stellar-accounts@${STELLAR_PINNED_CONTRACTS.ozAccountsVersion}`,
    codeHashOrWasmHash: STELLAR_PINNED_CONTRACTS.accountWasmHashV080,
    primaryPasskeyId: wallet.passkeyCredentialId,
    recoveryGuardianIds: [],
    deployed: wallet.stellarDeployed,
    createdAt: wallet.createdAt,
  };
}

interface LiveCurrencyBalance {
  readonly currency: string;
  readonly availableCents: number;
  readonly assetCode: string;
  readonly network: string;
}

interface LiveCustomerBalancesResult {
  readonly walletLinked: boolean;
  readonly wallet: CustomerWalletRecord | null;
  readonly stellarNetwork: StellarNetwork;
  readonly stellarExplorerUrl?: string;
  readonly totalUsdCents: number;
  readonly totalEurCents: number;
  readonly currencies: ReadonlyArray<{
    readonly currency: 'USD' | 'EUR';
    readonly availableCents: number;
  }>;
  readonly balances: readonly LiveCurrencyBalance[];
  readonly rpcErrors?: ReadonlyArray<{ readonly network: string; readonly reason: string }>;
  readonly updatedAt: string;
}

async function lookupCustomerWalletForCaller(
  ctx: CodeModeDispatchContext
): Promise<CustomerWalletRecord | null> {
  const byId = await ctx.store.getCustomerWallet(ctx.actorId);
  if (byId && byId.workspaceId === ctx.workspaceId) {
    return byId;
  }

  const byWa = await ctx.store.getCustomerWalletByWhatsApp(ctx.actorId);
  if (byWa && byWa.workspaceId === ctx.workspaceId) {
    return byWa;
  }

  if (ctx.scope === 'workspace') {
    const workspaceWallets = (await ctx.store.listCustomerWallets()).filter(
      (wallet) => wallet.workspaceId === ctx.workspaceId
    );
    const directMatch = workspaceWallets.find(
      (wallet) => wallet.customerId === ctx.actorId || wallet.whatsappUserId === ctx.actorId
    );
    if (directMatch) return directMatch;
    if (workspaceWallets.length === 1) {
      return workspaceWallets[0] ?? null;
    }
  }

  return null;
}

async function resolveRealCustomerBalances(
  ctx: CodeModeDispatchContext,
  overrideNetwork?: StellarNetwork
): Promise<LiveCustomerBalancesResult> {
  const updatedAt = new Date().toISOString();
  const defaultNetwork = overrideNetwork ?? ctx.stellarNetwork ?? 'stellar-testnet';
  const wallet = await lookupCustomerWalletForCaller(ctx);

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
    overrideNetwork ??
    (wallet.stellarNetwork === 'stellar-mainnet' ? 'stellar-mainnet' : 'stellar-testnet');
  const netContracts = getStellarNetworkContracts(stellarNetwork);
  const explorerBase = netContracts.explorerTxBaseUrl.replace(/\/tx\/?$/, '/account/');
  const stellarExplorerUrl = STELLAR_STRKEY_RE.test(wallet.stellarAddress)
    ? `${explorerBase}${wallet.stellarAddress}`
    : undefined;

  const rpcErrors: Array<{ readonly network: string; readonly reason: string }> = [];
  const balancesByKey = new Map<string, LiveCurrencyBalance>();
  const shouldQueryLiveStellar =
    STELLAR_STRKEY_RE.test(wallet.stellarAddress) &&
    ctx.liveRpc !== false &&
    (ctx.liveRpc === true || Boolean(ctx.sorobanRpcUrl) || Boolean(ctx.horizonUrl));

  if (shouldQueryLiveStellar) {
    const stellarAdapter = createStellarWalletAdapter({
      mode: 'rpc',
      ...(stellarNetwork === 'stellar-testnet' && ctx.sorobanRpcUrl
        ? { testnetRpcUrl: ctx.sorobanRpcUrl }
        : {}),
      ...(stellarNetwork === 'stellar-mainnet' && ctx.sorobanRpcUrl
        ? { mainnetRpcUrl: ctx.sorobanRpcUrl }
        : {}),
      ...(stellarNetwork === 'stellar-testnet' && ctx.horizonUrl
        ? { testnetHorizonUrl: ctx.horizonUrl }
        : {}),
      ...(stellarNetwork === 'stellar-mainnet' && ctx.horizonUrl
        ? { mainnetHorizonUrl: ctx.horizonUrl }
        : {}),
      ...(ctx.fetchImpl ? { fetchImpl: ctx.fetchImpl } : {}),
    });

    try {
      const stellarBalances = await stellarAdapter.getBalances({
        account: buildStellarAccountRecord(wallet, stellarNetwork),
      });
      for (const bal of stellarBalances) {
        const cents = Math.max(0, Math.round(bal.displayAmountCents));
        balancesByKey.set(`${stellarNetwork}:${bal.asset}`, {
          currency: bal.displayCurrency,
          availableCents: cents,
          assetCode: bal.asset,
          network: stellarNetwork,
        });
      }
    } catch (error) {
      rpcErrors.push({
        network: stellarNetwork,
        reason: error instanceof Error ? error.message : 'stellar_rpc_unavailable',
      });
    }
  }

  const shouldQueryLiveArc =
    EVM_ADDRESS_RE.test(wallet.arcAddress) &&
    ctx.liveRpc !== false &&
    (ctx.liveRpc === true || Boolean(ctx.arcRpcUrl) || Boolean(ctx.goldskyEdgeApiKey));

  if (shouldQueryLiveArc) {
    const arcNetwork: ArcNetwork =
      wallet.arcNetwork === 'arc-mainnet' ? 'arc-mainnet' : 'arc-testnet';
    const arcConfig = EVM_PINNED_CONTRACTS.networks[arcNetwork];
    const arcAssets: ArcBalanceAssetDescriptor[] = [
      { symbol: 'USDC', address: arcConfig.usdcAddress, decimals: 6 },
      { symbol: 'EURC', address: arcConfig.eurcAddress, decimals: 6 },
    ];
    try {
      const liveArc = await readArcMulticurrencyBalances({
        network: arcNetwork,
        ownerAddress: `0x${wallet.arcAddress.slice(2)}`,
        assets: arcAssets,
        ...(ctx.arcRpcUrl ? { rpcUrl: ctx.arcRpcUrl } : {}),
        ...(ctx.goldskyEdgeApiKey ? { goldskyEdgeApiKey: ctx.goldskyEdgeApiKey } : {}),
        ...(ctx.fetchImpl ? { fetchImpl: ctx.fetchImpl } : {}),
      });
      for (const entry of liveArc) {
        const cents = minorToCents(entry.rawAmount, entry.decimals);
        const currency = entry.symbol === 'EURC' ? 'EUR' : 'USD';
        balancesByKey.set(`${arcNetwork}:${entry.symbol}`, {
          currency,
          availableCents: cents,
          assetCode: entry.symbol,
          network: arcNetwork,
        });
      }
    } catch (error) {
      rpcErrors.push({
        network: arcNetwork,
        reason: error instanceof Error ? error.message : 'arc_rpc_unavailable',
      });
    }
  }

  for (const rawHolding of wallet.holdings) {
    if (rawHolding['synthetic'] !== false) continue;
    const currencyCode = asOptionalString(rawHolding['currencyCode'])?.toUpperCase() ?? '';
    const tokenSymbol = asOptionalString(rawHolding['tokenSymbol'])?.toUpperCase() ?? '';
    const network = asOptionalString(rawHolding['network']) ?? '';
    const rawAmount = asOptionalString(rawHolding['rawAmount']) ?? '';
    const decimals = typeof rawHolding['decimals'] === 'number' ? rawHolding['decimals'] : -1;
    if (!currencyCode || !tokenSymbol || !network || decimals < 0) continue;
    const key = `${network}:${tokenSymbol}`;
    if (balancesByKey.has(key)) continue;
    const cents = minorToCents(rawAmount, decimals);
    if (cents > 0) {
      balancesByKey.set(key, {
        currency: currencyCode,
        availableCents: cents,
        assetCode: tokenSymbol,
        network,
      });
    }
  }

  const balances = [...balancesByKey.values()];
  let totalUsdCents = 0;
  let totalEurCents = 0;
  for (const entry of balances) {
    if (entry.currency === 'USD') totalUsdCents += entry.availableCents;
    else if (entry.currency === 'EUR') totalEurCents += entry.availableCents;
  }

  return {
    walletLinked: true,
    wallet,
    stellarNetwork,
    ...(stellarExplorerUrl ? { stellarExplorerUrl } : {}),
    totalUsdCents,
    totalEurCents,
    currencies: [
      { currency: 'USD', availableCents: totalUsdCents },
      { currency: 'EUR', availableCents: totalEurCents },
    ],
    balances,
    ...(rpcErrors.length > 0 ? { rpcErrors } : {}),
    updatedAt,
  };
}

function mapProviderErrorToDispatchError(err: unknown): CodeModeDispatchError | null {
  if (err instanceof CodeModeDispatchError) return err;
  if (isProviderNotConfiguredError(err)) {
    return new CodeModeDispatchError(err.message, 503, 'PROVIDER_NOT_CONFIGURED', {
      provider: err.provider,
      missingEnvVars: err.missingEnvVars,
    });
  }
  return null;
}

async function fetchRampJson(
  rampService: CodeModeServiceFetcher,
  path: string,
  init?: RequestInit
): Promise<{
  readonly ok: boolean;
  readonly status: number;
  readonly body: Record<string, unknown> | null;
}> {
  const response = await rampService.fetch(
    new Request(`https://ramp.internal${path}`, {
      ...init,
      headers: {
        ...(init?.body ? { 'content-type': 'application/json' } : {}),
        ...init?.headers,
      },
    })
  );
  const parsed: unknown = await response.json().catch(() => null);
  const body = isRecord(parsed) ? parsed : null;
  if (!response.ok && body?.['code'] === 'PROVIDER_NOT_CONFIGURED') {
    throw new CodeModeDispatchError(
      asOptionalString(body['error']) ?? 'External provider is not configured on RAMP.',
      503,
      'PROVIDER_NOT_CONFIGURED',
      {
        ...(typeof body['provider'] === 'string' ? { provider: body['provider'] } : {}),
        ...(Array.isArray(body['missingEnvVars'])
          ? { missingEnvVars: body['missingEnvVars'] }
          : {}),
      }
    );
  }
  return { ok: response.ok, status: response.status, body };
}

async function fetchFxServiceRate(
  fxService: NonNullable<CodeModeDispatchContext['fxService']>,
  from: string,
  to: string,
  amountMajor: string
): Promise<number | undefined> {
  const fromAsset = from === 'USD' ? 'USDC' : from === 'EUR' ? 'EURC' : from;
  const toAsset = to === 'USD' ? 'USDC' : to === 'EUR' ? 'EURC' : to;
  try {
    const res = await fxService.fetch('https://fx.internal/v1/fx/quote', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        fromCurrency: from,
        toCurrency: to,
        fromAsset,
        toAsset,
        fromAmount: amountMajor,
        amount: amountMajor,
      }),
    });
    if (!res.ok) return undefined;
    const json: unknown = await res.json().catch(() => null);
    if (!isRecord(json)) return undefined;
    const nested = isRecord(json['quote']) ? json['quote'] : null;
    const candidate = json['rate'] ?? json['fxRate'] ?? nested?.['rate'] ?? nested?.['fxRate'];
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

async function fetchLiveFxRateIfAvailable(
  ctx: CodeModeDispatchContext,
  fromCurrency: string,
  toCurrency: string,
  amountMajor = '100.00'
): Promise<number | undefined> {
  const from = fromCurrency.trim().toUpperCase();
  const to = toCurrency.trim().toUpperCase();
  if (from === to) return 1.0;

  if (ctx.fxService) {
    const serviceRate = await fetchFxServiceRate(ctx.fxService, from, to, amountMajor);
    if (serviceRate !== undefined) {
      return serviceRate;
    }
  }

  const srcPath = normalizeStellarPathAsset(from);
  const dstPath = normalizeStellarPathAsset(to);
  if (srcPath && dstPath && srcPath !== dstPath && (ctx.horizonUrl || ctx.liveRpc === true)) {
    try {
      const network = ctx.stellarNetwork ?? 'stellar-testnet';
      const endpoints = resolveScopedStellarEndpoints({
        network,
        defaultNetwork: network,
        horizonUrl: ctx.horizonUrl,
      });
      const pathQuote = await quoteNativeStellarPath({
        network,
        sourceAsset: srcPath,
        destinationAsset: dstPath,
        sourceAmount: amountMajor,
        ...(endpoints.horizonUrl ? { horizonUrl: endpoints.horizonUrl } : {}),
        ...(ctx.fetchImpl ? { fetchImpl: ctx.fetchImpl } : {}),
      });
      const parsed = pathQuote.ok ? Number.parseFloat(pathQuote.effectiveRate) : Number.NaN;
      if (Number.isFinite(parsed) && parsed > 0) {
        return parsed;
      }
    } catch {
      return undefined;
    }
  }

  return undefined;
}

async function quoteRemittanceForCountry(
  ctx: CodeModeDispatchContext,
  input: {
    readonly sendAmountCents: number;
    readonly sendCurrency: 'USD' | 'EUR';
    readonly destinationCountry: RemittanceCountryCode;
    readonly deliveryRail: DeliveryRail;
  }
) {
  const spec = CORRIDOR_CATALOG[input.destinationCountry];
  const needsFx = input.sendCurrency !== spec.receiveCurrency;
  const liveFxRate = needsFx
    ? await fetchLiveFxRateIfAvailable(
        ctx,
        input.sendCurrency,
        spec.receiveCurrency,
        (input.sendAmountCents / 100).toFixed(2)
      )
    : 1.0;

  if (needsFx && liveFxRate === undefined && ctx.rampService) {
    const res = await fetchRampJson(ctx.rampService, '/v1/ramp/quote', {
      method: 'POST',
      body: JSON.stringify({
        sendAmountCents: input.sendAmountCents,
        sendCurrency: input.sendCurrency,
        destinationCountry: input.destinationCountry,
        deliveryRail: input.deliveryRail,
      }),
    });
    const remoteQuote = isRecord(res.body?.['quote']) ? res.body['quote'] : null;
    if (res.ok && remoteQuote) {
      return {
        quoteId:
          asOptionalString(remoteQuote['quoteId']) ?? `q_${crypto.randomUUID().slice(0, 12)}`,
        corridor:
          asOptionalString(remoteQuote['corridor']) ??
          `${input.sendCurrency === 'EUR' ? 'EU' : 'US'}-${input.destinationCountry}`,
        destinationCountry: input.destinationCountry,
        countryName: spec.countryName,
        deliveryRail: input.deliveryRail,
        sendCurrency: input.sendCurrency,
        receiveCurrency: asOptionalString(remoteQuote['receiveCurrency']) ?? spec.receiveCurrency,
        sendAmountCents: input.sendAmountCents,
        feeCents:
          typeof remoteQuote['feeCents'] === 'number'
            ? remoteQuote['feeCents']
            : Math.max(25, Math.round((input.sendAmountCents * spec.feeBps) / 10_000)),
        feeBps: typeof remoteQuote['feeBps'] === 'number' ? remoteQuote['feeBps'] : spec.feeBps,
        fxRate: asOptionalString(remoteQuote['fxRate']) ?? '1.000000',
        receiveAmountCents:
          typeof remoteQuote['receiveAmountCents'] === 'number'
            ? remoteQuote['receiveAmountCents']
            : input.sendAmountCents,
        expiresAt:
          asOptionalString(remoteQuote['expiresAt']) ??
          new Date(Date.now() + 300_000).toISOString(),
      };
    }
  }

  if (needsFx && liveFxRate === undefined) {
    throw new CodeModeDispatchError(
      `Live FX rate service is required for ${input.sendCurrency}->${spec.receiveCurrency} (${spec.countryCode}) corridor quotes.`,
      503,
      'PROVIDER_NOT_CONFIGURED',
      { provider: 'FX_SERVICE', missingEnvVars: ['FX'] }
    );
  }

  if (input.destinationCountry === 'EC') {
    const quote = quoteEcuadorOfframp({
      sendAmountCents: input.sendAmountCents,
      sendCurrency: input.sendCurrency,
      ...(liveFxRate !== undefined ? { eurToUsdRate: liveFxRate } : {}),
    });
    return {
      quoteId: quote.quoteId,
      corridor: quote.corridor,
      destinationCountry: 'EC' as const,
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

export function searchCodeModeCatalog(input: {
  readonly query: string;
  readonly toolsets?: readonly string[];
  readonly limit?: number;
  readonly readOnly?: boolean;
}): readonly CodeModeCatalogDescriptor[] {
  let validatedToolsets: readonly KnownToolset[] | undefined;
  if (input.toolsets && input.toolsets.length > 0) {
    const valid = input.toolsets.filter((item): item is KnownToolset => isKnownToolset(item));
    if (valid.length === 0) {
      return [];
    }
    validatedToolsets = valid;
  }

  const limit = Math.min(CANONICAL_TOOL_CATALOG.length, Math.max(1, input.limit ?? 10));
  const matches = searchCanonicalCatalog(CANONICAL_TOOL_CATALOG, {
    query: input.query,
    toolsets: validatedToolsets,
    readOnly: input.readOnly,
    limit,
  });

  return matches.map((entry) => ({
    name: entry.name,
    toolset: entry.toolset,
    readOnly: entry.readOnly,
    description: entry.description,
    score: entry.score,
  }));
}

export async function dispatchCodeModeTool(
  ctx: CodeModeDispatchContext,
  tool: string,
  args: Record<string, unknown>
): Promise<Record<string, unknown>> {
  const normalizedTool = tool.trim();
  if (!normalizedTool) {
    throw new CodeModeDispatchError('Tool name is required.', 400, 'MISSING_TOOL');
  }
  if (FORBIDDEN_ARBITRARY_CALL_NAMES.has(normalizedTool.toLowerCase())) {
    throw new CodeModeDispatchError(
      `Tool "${normalizedTool}" is forbidden in Code Mode execution.`,
      403,
      'SECURITY_BLOCK'
    );
  }
  const descriptor = CANONICAL_TOOL_BY_NAME.get(normalizedTool);
  if (
    ctx.readOnly &&
    (isWriteOrStagingToolName(normalizedTool) || (descriptor && !descriptor.readOnly))
  ) {
    throw new CodeModeDispatchError(
      `Tool "${normalizedTool}" is a write operation and is blocked in read-only mode.`,
      403,
      'READ_ONLY_BLOCKED'
    );
  }

  const defaultStellarNetwork: StellarNetwork = ctx.stellarNetwork ?? 'stellar-testnet';

  async function loadWalletLocaleAndProfile() {
    const walletStore = ctx.personalWalletStore ?? createInMemoryPersonalWalletStore(ctx.actorId);
    const [profile, wallet] = await Promise.all([
      loadPersonalWalletProfile(walletStore),
      ctx.store.getCustomerWallet(ctx.actorId),
    ]);
    const activeLang = resolveLanguageCode(
      asOptionalString(args.locale) ?? profile?.language ?? profile?.locale ?? wallet?.locale,
      'en'
    );
    return { walletStore, profile, wallet, activeLang };
  }

  function resolveMemoryBackend(): TurnMemoryBackend {
    return (
      ctx.memoryBackend ?? createScopedInMemoryBackend(ctx.workspaceId, ctx.scope, ctx.actorId)
    );
  }

  try {
    switch (normalizedTool) {
      case 'whatsapp.list_threads': {
        const threads = await ctx.store.listChannelIdentities(ctx.workspaceId);
        return { threads, count: threads.length };
      }

      case 'whatsapp.list_items': {
        const rawStatus = asOptionalString(args.status);
        const status =
          rawStatus && VALID_OPS_STATUSES.has(rawStatus as OpsItemStatus)
            ? (rawStatus as OpsItemStatus)
            : undefined;
        const items = await ctx.store.listOpsItems(ctx.workspaceId, status);
        return { items, count: items.length };
      }

      case 'whatsapp.get_summary': {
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
          openCount: items.filter((item) => item.status === 'open').length,
          draftCount: items.filter((item) => item.status === 'draft').length,
          pendingApprovalsCount: pending.length,
          totalAmountCents,
        };
      }

      case 'whatsapp.get_wallet': {
        const requestedNetwork = asOptionalString(args.network)
          ? resolveStellarNetworkArg(args.network, defaultStellarNetwork)
          : undefined;
        const live = await resolveRealCustomerBalances(ctx, requestedNetwork);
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
          balances: live.currencies.map((entry) => ({
            currency: entry.currency,
            availableCents: entry.availableCents,
          })),
          totalDisplayUsdCents: live.totalUsdCents,
        };
      }

      case 'whatsapp.get_balance': {
        const preferredCurrency = asOptionalString(args.currency)?.toUpperCase() ?? 'USD';
        const live = await resolveRealCustomerBalances(ctx);
        return {
          available: live.walletLinked,
          preferredCurrency,
          totalDisplayUsdCents: live.totalUsdCents,
          balances: live.balances.map((entry) => ({
            currency: entry.currency,
            availableCents: entry.availableCents,
            assetCode: entry.assetCode,
          })),
        };
      }

      case 'whatsapp.parse_media_document': {
        const mediaId = asRequiredString(args.mediaId, 'mediaId');
        const accessToken = ctx.adapterConfig?.whatsappAccessToken?.trim();
        const hasVisionKey = Boolean(
          ctx.visionConfig?.googleApiKey?.trim() || ctx.visionConfig?.openaiApiKey?.trim()
        );
        if (!accessToken || !hasVisionKey) {
          const missingEnvVars: string[] = [];
          if (!accessToken) missingEnvVars.push('WHATSAPP_ACCESS_TOKEN');
          if (!hasVisionKey) {
            missingEnvVars.push('GOOGLE_GENERATIVE_AI_API_KEY', 'OPENAI_API_KEY');
          }
          throw new CodeModeDispatchError(
            `WHATSAPP_VISION is not configured. Missing required environment variables: ${missingEnvVars.join(', ')}.`,
            503,
            'PROVIDER_NOT_CONFIGURED',
            { provider: 'WHATSAPP_VISION', missingEnvVars }
          );
        }
        const result = await extractWhatsAppMediaVision({
          mediaId,
          accessToken,
          config: ctx.visionConfig,
        });
        if (!result.ok) {
          if (
            result.reason === 'vision_not_configured' ||
            result.reason === 'missing_credentials'
          ) {
            throw new CodeModeDispatchError(result.error, 503, 'PROVIDER_NOT_CONFIGURED', {
              provider: 'WHATSAPP_VISION',
            });
          }
          throw new CodeModeDispatchError(result.error, 400, result.reason.toUpperCase());
        }
        const extractedFields: Record<string, string> = {};
        const ext = result.extraction;
        if (ext.bankName) extractedFields['bankName'] = ext.bankName;
        if (ext.accountNumber) extractedFields['accountNumber'] = ext.accountNumber;
        if (ext.holderName) extractedFields['holderName'] = ext.holderName;
        if (ext.documentId) extractedFields['documentId'] = ext.documentId;
        if (ext.billerName) extractedFields['billerName'] = ext.billerName;
        if (ext.referenceNumber) extractedFields['referenceNumber'] = ext.referenceNumber;
        if (ext.amount) extractedFields['amount'] = ext.amount;
        if (ext.currency) extractedFields['currency'] = ext.currency;
        return {
          mediaId,
          provider: result.provider,
          documentType: ext.kind,
          extractedFields,
          summary: ext.summary,
          extraction: ext,
        };
      }

      case 'whatsapp.draft_message': {
        const title = asRequiredString(args.title, 'title');
        const recipientWaId = asOptionalString(args.recipientWaId);
        const body = asOptionalString(args.body);
        const counterparty = asOptionalString(args.counterparty) ?? recipientWaId ?? null;
        const amountCents = asOptionalInteger(args.amountCents, 0, 0);
        const currency = asOptionalString(args.currency) ?? 'USD';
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
      }

      case 'whatsapp.stage_transfer': {
        const counterparty = asRequiredString(args.counterparty, 'counterparty');
        const amountCents = asOptionalInteger(args.amountCents, 0, 0);
        if (amountCents < 1) {
          throw new CodeModeDispatchError(
            'amountCents must be a positive integer.',
            400,
            'INVALID_AMOUNT'
          );
        }
        const currency = asOptionalString(args.currency) ?? 'USD';
        const asset = (asOptionalString(args.asset) ?? 'USDC').toUpperCase();
        const network = asOptionalString(args.network) ?? 'stellar-testnet';
        const recipientWaId = asOptionalString(args.recipientWaId);
        const destinationAddress = asOptionalString(args.destinationAddress);
        const recipientDisplayName = asOptionalString(args.recipientDisplayName);
        const bankDisplayName = asOptionalString(args.bankDisplayName);
        const destinationCity = asOptionalString(args.destinationCity);
        const handle = asOptionalString(args.handle);
        const kind = asOptionalString(args.kind);
        const memo = asOptionalString(args.memo);
        const reference = asOptionalString(args.reference);
        const summary =
          asOptionalString(args.summary) ??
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
            ...(recipientWaId ? { recipientWaId } : {}),
            ...(destinationAddress ? { destinationAddress } : {}),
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
      }

      case 'whatsapp.stage_outbound': {
        const recipientWaId = asRequiredString(args.recipientWaId, 'recipientWaId');
        const body = asRequiredString(args.body, 'body');
        const summary =
          asOptionalString(args.summary) ??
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
      }

      case 'whatsapp.stage_fx_convert': {
        const amountCents = asOptionalInteger(args.amountCents, 0, 0);
        if (amountCents < 1) {
          throw new CodeModeDispatchError(
            'amountCents must be a positive integer.',
            400,
            'INVALID_AMOUNT'
          );
        }
        const fromCurrency = (asOptionalString(args.fromCurrency) ?? 'USD').toUpperCase();
        const toCurrency = (
          asOptionalString(args.toCurrency) ?? (fromCurrency === 'USD' ? 'EUR' : 'USD')
        ).toUpperCase();
        const direction: 'stellar_to_arc_fx' | 'arc_fx_to_stellar' =
          fromCurrency === 'USD' ? 'stellar_to_arc_fx' : 'arc_fx_to_stellar';
        const summary =
          asOptionalString(args.summary) ??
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
      }

      case 'whatsapp.transcribe_audio': {
        const mediaId = asRequiredString(args.mediaId, 'mediaId');
        const languageHint = asOptionalString(args.languageHint);
        const accessToken = ctx.adapterConfig?.whatsappAccessToken?.trim();
        if (!accessToken) {
          throw new CodeModeDispatchError(
            'WHATSAPP_ACCESS_TOKEN is not configured for media transcription.',
            503,
            'PROVIDER_NOT_CONFIGURED',
            { provider: 'WHATSAPP_AUDIO', missingEnvVars: ['WHATSAPP_ACCESS_TOKEN'] }
          );
        }
        const downloaded = await downloadWhatsAppMedia({
          mediaId,
          accessToken,
          fetchImpl: ctx.audioConfig?.fetchImpl,
        });
        if (!downloaded.ok) {
          throw new CodeModeDispatchError(downloaded.error, 400, downloaded.reason.toUpperCase());
        }
        const transcribed = await transcribeWhatsAppAudio({
          bytes: downloaded.bytes,
          mimeType: downloaded.mimeType,
          languageHint,
          config: ctx.audioConfig,
        });
        if (!transcribed.ok) {
          if (transcribed.reason === 'unconfigured') {
            throw new CodeModeDispatchError(transcribed.error, 503, 'PROVIDER_NOT_CONFIGURED', {
              provider: 'WHATSAPP_AUDIO',
            });
          }
          throw new CodeModeDispatchError(transcribed.error, 400, transcribed.reason.toUpperCase());
        }
        return {
          mediaId,
          transcript: transcribed.transcript,
          provider: transcribed.provider,
          mimeType: downloaded.mimeType,
          sizeBytes: downloaded.sizeBytes,
        };
      }

      case 'whatsapp.stage_voice_reply': {
        const recipientWaId = asRequiredString(args.recipientWaId, 'recipientWaId');
        const text = asRequiredString(args.text, 'text');
        const locale = asOptionalString(args.locale) ?? 'es';
        const summary =
          asOptionalString(args.summary) ??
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
      }

      case 'memory.recall': {
        const query = asRequiredString(args.query, 'query');
        const limit = asOptionalInteger(args.limit, 5, 1, 20);
        const entries = await resolveMemoryBackend().recall({ query, limit });
        return { scope: ctx.scope, entries, count: entries.length };
      }

      case 'memory.remember': {
        const content = asRequiredString(args.content, 'content');
        const category = asOptionalString(args.category) ?? 'general';
        const tags = asStringArray(args.tags);
        const entry = await resolveMemoryBackend().remember({ content, category, tags });
        return { scope: ctx.scope, entry };
      }

      case 'wallet.get_fiat_balance': {
        const primaryCurrency: 'USD' | 'EUR' = args.primaryCurrency === 'EUR' ? 'EUR' : 'USD';
        const live = await resolveRealCustomerBalances(ctx);
        if (!live.walletLinked) {
          return {
            walletLinked: false,
            primaryCurrency,
            totalAvailableCents: 0,
            currencies: [],
            updatedAt: live.updatedAt,
          };
        }
        const totalAvailableCents =
          primaryCurrency === 'EUR' ? live.totalEurCents : live.totalUsdCents;
        return {
          walletLinked: true,
          primaryCurrency,
          totalAvailableCents,
          currencies: live.currencies,
          updatedAt: live.updatedAt,
        };
      }

      case 'wallet.list_corridors': {
        const sourceCountry = asOptionalString(args.sourceCountry)?.toUpperCase();
        const destinationCountry = asOptionalString(args.destinationCountry)?.toUpperCase();
        const payoutMethod = asOptionalString(args.payoutMethod);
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
      }

      case 'wallet.quote_remittance': {
        const sendAmountCents = asOptionalInteger(args.sendAmountCents, 0, 0, 500_000);
        if (sendAmountCents < 100) {
          throw new CodeModeDispatchError(
            'sendAmountCents must be at least 100 ($1.00).',
            400,
            'INVALID_AMOUNT'
          );
        }
        const sendCurrency: 'USD' | 'EUR' = args.sendCurrency === 'EUR' ? 'EUR' : 'USD';
        const destinationCountry = resolveDestinationCountry(
          asOptionalString(args.corridor),
          asOptionalString(args.receiveCountry)
        );
        const deliveryRail = mapPayoutMethodToDeliveryRail(asOptionalString(args.payoutMethod));
        const quote = await quoteRemittanceForCountry(ctx, {
          sendAmountCents,
          sendCurrency,
          destinationCountry,
          deliveryRail,
        });
        return { ...quote };
      }

      case 'wallet.simulate_remittance': {
        const sendAmountCents = asOptionalInteger(args.sendAmountCents, 0, 0, 500_000);
        if (sendAmountCents < 100) {
          throw new CodeModeDispatchError(
            'sendAmountCents must be at least 100 ($1.00).',
            400,
            'INVALID_AMOUNT'
          );
        }
        const sendCurrency: 'USD' | 'EUR' =
          sanitizeFiatCurrency(asOptionalString(args.sendCurrency), 'USD') === 'EUR'
            ? 'EUR'
            : 'USD';
        const beneficiaryIdArg = asOptionalString(args.beneficiaryId);
        const beneficiary = beneficiaryIdArg
          ? await ctx.store.getBeneficiary(beneficiaryIdArg)
          : null;
        if (
          beneficiaryIdArg &&
          (!beneficiary ||
            beneficiary.workspaceId !== ctx.workspaceId ||
            beneficiary.customerId !== ctx.actorId)
        ) {
          throw new CodeModeDispatchError(
            `Beneficiary "${beneficiaryIdArg}" not found.`,
            404,
            'BENEFICIARY_NOT_FOUND'
          );
        }

        const destinationCountry = resolveDestinationCountry(
          asOptionalString(args.corridor),
          asOptionalString(args.receiveCountry) ?? beneficiary?.countryCode
        );
        const deliveryRail =
          beneficiary?.deliveryRail ??
          mapPayoutMethodToDeliveryRail(asOptionalString(args.payoutMethod));
        const quote = await quoteRemittanceForCountry(ctx, {
          sendAmountCents,
          sendCurrency,
          destinationCountry,
          deliveryRail,
        });

        const [compliance, liveBalances, recentSettlements, walletLocale] = await Promise.all([
          ctx.store.getCustomerCompliance(ctx.actorId),
          resolveRealCustomerBalances(ctx),
          ctx.store.listRemittanceSettlements(ctx.actorId, 100),
          loadWalletLocaleAndProfile(),
        ]);

        const todayPrefix = new Date().toISOString().slice(0, 10);
        const dailySpentCents = recentSettlements
          .filter((item) => item.createdAt.startsWith(todayPrefix) && item.status !== 'failed')
          .reduce((sum, item) => sum + item.sendAmountCents, 0);

        const onchainPolicy = liveBalances.wallet?.onchainPolicy ?? {};
        const customDaily =
          typeof onchainPolicy['dailyLimitCents'] === 'number' &&
          onchainPolicy['dailyLimitCents'] > 0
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
            asOptionalString(args.bankName) ?? beneficiary?.bankName ?? destinationCountry,
          beneficiaryId: beneficiary?.id ?? asOptionalString(args.recipientName) ?? 'ad_hoc',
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
        let counterpartyBlocked = false;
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

        const recipientName = asOptionalString(args.recipientName) ?? beneficiary?.fullName;
        if (walletLocale.profile && recipientName) {
          const screened = await screenStellarCounterparty({
            profile: walletLocale.profile,
            counterparty: recipientName,
            amountCents: sendAmountCents,
            currency: sendCurrency,
            locale: walletLocale.activeLang,
            network: defaultStellarNetwork,
            runRavenWhenNoAddress: false,
            ravenProvider: ctx.ravenProvider,
            ravenToken: ctx.ravenToken,
            fetchImpl: ctx.fetchImpl,
          });
          if (screened.blocked) {
            counterpartyBlocked = true;
          }
          for (const warning of screened.securityWarnings) {
            if (!warnings.includes(warning)) {
              warnings.push(warning);
            }
          }
        }

        const policyAllowed = policyDecision.allowed && !counterpartyBlocked;
        const allowed = policyAllowed && kycStatus !== 'declined';

        return {
          ok: allowed,
          allowed,
          policyAllowed,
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
      }

      case 'wallet.prepare_remittance': {
        const sendAmountCents = asOptionalInteger(args.sendAmountCents, 0, 0, 500_000);
        if (sendAmountCents < 100) {
          throw new CodeModeDispatchError(
            'sendAmountCents must be at least 100 ($1.00).',
            400,
            'INVALID_AMOUNT'
          );
        }
        const sendCurrency: 'USD' | 'EUR' = args.sendCurrency === 'EUR' ? 'EUR' : 'USD';
        const beneficiaryId = asOptionalString(args.beneficiaryId);
        let beneficiary = null;
        if (beneficiaryId) {
          const loaded = await ctx.store.getBeneficiary(beneficiaryId);
          if (
            !loaded ||
            loaded.workspaceId !== ctx.workspaceId ||
            loaded.customerId !== ctx.actorId
          ) {
            throw new CodeModeDispatchError(
              `Beneficiary "${beneficiaryId}" not found.`,
              404,
              'BENEFICIARY_NOT_FOUND'
            );
          }
          beneficiary = loaded;
        }

        const recipientName =
          beneficiary?.fullName ?? asRequiredString(args.recipientName, 'recipientName');
        const bankName =
          beneficiary?.bankName ??
          beneficiary?.walletProvider ??
          beneficiary?.pickupPartner ??
          asRequiredString(args.bankName, 'bankName');
        const destinationCountry = resolveDestinationCountry(
          asOptionalString(args.corridor),
          beneficiary?.countryCode
        );
        const destinationCity =
          asOptionalString(args.destinationCity) ??
          beneficiary?.city ??
          (destinationCountry === 'EC'
            ? 'Quito, Ecuador'
            : CORRIDOR_CATALOG[destinationCountry].countryName);
        const deliveryRail =
          beneficiary?.deliveryRail ??
          mapPayoutMethodToDeliveryRail(asOptionalString(args.payoutMethod));
        const { profile, activeLang } = await loadWalletLocaleAndProfile();

        const screening = await screenStellarCounterparty({
          profile,
          counterparty: recipientName,
          amountCents: sendAmountCents,
          currency: sendCurrency,
          locale: activeLang,
          network: defaultStellarNetwork,
          runRavenWhenNoAddress: false,
          ravenProvider: ctx.ravenProvider,
          ravenToken: ctx.ravenToken,
          fetchImpl: ctx.fetchImpl,
        });
        if (screening.blocked) {
          throw new CodeModeDispatchError(
            'Recipient is blocked by personal security policy.',
            403,
            'SECURITY_BLOCK',
            { warnings: screening.securityWarnings }
          );
        }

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
            recipientDisplayName: recipientName,
            bankName,
            bankDisplayName: bankName,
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
            ...(screening.securityWarnings.length > 0
              ? { securityWarnings: screening.securityWarnings }
              : {}),
          },
          sourceChannel: ctx.channel,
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
            ...(beneficiary ? { beneficiaryId: beneficiary.id } : {}),
            channel: ctx.channel,
          },
        });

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
        };
      }

      case 'wallet.get_transfer_status': {
        const transferId = asOptionalString(args.transferId);
        const txHash = asOptionalString(args.txHash);
        const approvalId = asOptionalString(args.approvalId);
        const railRaw = asOptionalString(args.rail);
        const network: StellarNetwork =
          railRaw === 'stellar-mainnet' ? 'stellar-mainnet' : defaultStellarNetwork;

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

        if (settlement) {
          const normalizedStatus = mapSettlementReceiptStatus(settlement.status);
          const stageLabel =
            normalizedStatus === 'paid'
              ? 'Paid to recipient'
              : normalizedStatus === 'failed'
                ? 'Transfer failed'
                : normalizedStatus === 'processing'
                  ? 'Settlement in progress'
                  : 'Awaiting authorization';
          return {
            found: true,
            transferId: settlement.settlementId,
            referenceCode: settlement.referenceCode,
            ...(settlement.walletTxHash ? { txHash: settlement.walletTxHash } : {}),
            status: normalizedStatus,
            rawStatus: settlement.status,
            stageLabel,
            ...(normalizedStatus === 'paid' ? { confirmedAt: settlement.updatedAt } : {}),
            ...(settlement.errorMessage ? { failureReason: settlement.errorMessage } : {}),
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
              stageLabel: approval.summary,
              ...(approval.decidedAt ? { confirmedAt: approval.decidedAt } : {}),
            };
          }
        }

        if (txHash && /^[0-9a-fA-F]{64}$/.test(txHash)) {
          const endpoints = resolveScopedStellarEndpoints({
            network,
            defaultNetwork: defaultStellarNetwork,
            sorobanRpcUrl: ctx.sorobanRpcUrl,
            horizonUrl: ctx.horizonUrl,
          });
          const explained = await explainStellarTransaction({
            txHash,
            network,
            ...endpoints,
            ...(ctx.fetchImpl ? { fetchImpl: ctx.fetchImpl } : {}),
          });
          if (explained.found) {
            return {
              found: true,
              txHash: explained.txHash,
              status:
                explained.status === 'failed'
                  ? 'failed'
                  : explained.status === 'confirmed'
                    ? 'confirmed'
                    : 'pending',
              stageLabel: explained.status,
              ...(explained.createdAt ? { confirmedAt: explained.createdAt } : {}),
            };
          }
        }

        return {
          found: false,
          ...(transferId ? { transferId } : {}),
          ...(txHash ? { txHash } : {}),
          status: 'pending',
          stageLabel: 'Transfer record not found',
        };
      }

      case 'wallet.list_beneficiaries': {
        const countryFilter = asOptionalString(args.countryCode)?.toUpperCase();
        const queryFilter = asOptionalString(args.query)?.toLowerCase();
        const limit = asOptionalInteger(args.limit, 25, 1, 100);

        const all = await ctx.store.listBeneficiaries(ctx.actorId, ctx.workspaceId);
        const beneficiaries = all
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
            const last4 = maskAccountLast4(b.accountNumber);
            const alias = asOptionalString(b.metadata['alias']);
            const entry: Record<string, unknown> = {
              id: b.id,
              fullName: b.fullName,
              countryCode: b.countryCode,
              payoutMethod: asOptionalString(b.metadata['payoutMethod']) ?? b.deliveryRail,
              deliveryRail: b.deliveryRail,
            };
            if (alias) entry['alias'] = alias;
            if (b.bankName) entry['bankName'] = b.bankName;
            if (last4) entry['accountLast4'] = last4;
            if (b.city) entry['city'] = b.city;
            if (b.lastUsedAt) entry['lastUsedAt'] = b.lastUsedAt;
            return entry;
          });
        return { beneficiaries, count: beneficiaries.length };
      }

      case 'wallet.save_beneficiary': {
        const fullName = asRequiredString(args.fullName, 'fullName');
        const countryCode = asRequiredString(args.countryCode, 'countryCode').toUpperCase();
        if (!/^[A-Z]{2}$/.test(countryCode)) {
          throw new CodeModeDispatchError(
            `Invalid ISO-3166 alpha-2 countryCode "${countryCode}".`,
            400,
            'INVALID_ARGS'
          );
        }
        const payoutMethod = asRequiredString(args.payoutMethod, 'payoutMethod');
        const deliveryRail: BeneficiaryDeliveryRail = mapPayoutMethodToDeliveryRail(payoutMethod);
        const beneficiaryId = asOptionalString(args.beneficiaryId);
        const alias = asOptionalString(args.alias);
        const bankName = asOptionalString(args.bankName);
        const accountType = asOptionalString(args.accountType);
        const accountNumber = asOptionalString(args.accountNumber);
        const documentId = asOptionalString(args.documentId);
        const phoneNumber = asOptionalString(args.phoneNumber);
        const city = asOptionalString(args.city);
        const stellarAddress = asOptionalString(args.stellarAddress);

        let normalizedDocumentId = documentId ?? null;
        if (countryCode === 'EC' && documentId) {
          const check = validateEcuadorCedulaOrRuc(documentId);
          if (!check.ok) {
            throw new CodeModeDispatchError(check.reason, 400, 'INVALID_ECUADOR_DOCUMENT');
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
            throw new CodeModeDispatchError(clabe.reason, 400, 'INVALID_MEXICAN_CLABE');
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
            throw new CodeModeDispatchError(
              `Beneficiary "${beneficiaryId}" belongs to another actor or workspace.`,
              403,
              'FORBIDDEN'
            );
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

        const last4 = maskAccountLast4(saved.accountNumber);
        return {
          beneficiary: {
            id: saved.id,
            fullName: saved.fullName,
            ...(alias ? { alias } : {}),
            countryCode: saved.countryCode,
            payoutMethod,
            deliveryRail: saved.deliveryRail,
            ...(saved.bankName ? { bankName: saved.bankName } : {}),
            ...(last4 ? { accountLast4: last4 } : {}),
            ...(saved.city ? { city: saved.city } : {}),
          },
        };
      }

      case 'wallet.delete_beneficiary': {
        const beneficiaryId = asRequiredString(args.beneficiaryId, 'beneficiaryId');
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
            metadata: { channel: ctx.channel },
          });
        }
        return { deleted, beneficiaryId };
      }

      case 'wallet.get_kyc_status': {
        const [compliance, wallet] = await Promise.all([
          ctx.store.getCustomerCompliance(ctx.actorId),
          ctx.store.getCustomerWallet(ctx.actorId),
        ]);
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
        const policyDaily =
          typeof wallet?.onchainPolicy?.['dailyLimitCents'] === 'number'
            ? wallet.onchainPolicy['dailyLimitCents']
            : undefined;
        return {
          customerId: ctx.actorId,
          kycStatus,
          tier: approved ? 'verified_tier_2' : 'basic_tier_1',
          dailyLimitCents: policyDaily ?? (approved ? 500_000 : 50_000),
          ...(compliance?.diditSessionId ? { diditSessionId: compliance.diditSessionId } : {}),
          ...(compliance?.countryCode ? { countryCode: compliance.countryCode } : {}),
          ...(compliance?.updatedAt ? { updatedAt: compliance.updatedAt } : {}),
        };
      }

      case 'wallet.start_kyc': {
        const countryCode = asOptionalString(args.countryCode)?.toUpperCase();
        const callbackUrl = asOptionalString(args.callbackUrl) ?? ctx.providers?.diditCallbackUrl;
        const apiKey = ctx.providers?.diditApiKey?.trim();
        const workflowId = ctx.providers?.diditWorkflowId?.trim();

        if (apiKey && workflowId) {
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
          };
        }

        if (ctx.rampService) {
          const res = await fetchRampJson(ctx.rampService, '/v1/kyc/didit/session', {
            method: 'POST',
            body: JSON.stringify({
              customerId: ctx.actorId,
              ...(callbackUrl ? { callbackUrl } : {}),
            }),
          });
          const session = isRecord(res.body?.['session']) ? res.body['session'] : null;
          if (!res.ok || !session) {
            throw new CodeModeDispatchError(
              asOptionalString(res.body?.['error']) ?? `RAMP KYC failed (${res.status}).`,
              502,
              'DIDIT_UPSTREAM_ERROR'
            );
          }
          const sessionId = asOptionalString(session['sessionId']) ?? '';
          const verificationUrl = asOptionalString(session['verificationUrl']) ?? '';
          const status = asOptionalString(session['status']) ?? 'in_progress';
          await ctx.store.upsertCustomerCompliance({
            customerId: ctx.actorId,
            diditSessionId: sessionId,
            kycStatus: status,
            ...(countryCode ? { countryCode } : {}),
          });
          return { sessionId, verificationUrl, status };
        }

        const missing: string[] = [];
        if (!apiKey) missing.push('DIDIT_API_KEY');
        if (!workflowId) missing.push('DIDIT_WORKFLOW_ID');
        throw new ProviderNotConfiguredError('DIDIT_KYC', missing);
      }

      case 'wallet.stage_payment_request': {
        const { profile, activeLang } = await loadWalletLocaleAndProfile();
        const amountCents = asOptionalInteger(args.amountCents, 0, 0);
        if (amountCents < 1) {
          throw new CodeModeDispatchError(
            'amountCents must be a positive integer.',
            400,
            'INVALID_AMOUNT'
          );
        }
        const currency = sanitizeFiatCurrency(
          asOptionalString(args.currency) ?? profile?.displayCurrency,
          'USD'
        );
        const payerName = asOptionalString(args.payerName);
        const payerWaId = asOptionalString(args.payerWaId);
        const memo = asOptionalString(args.memo);
        const expiresInHours = asOptionalInteger(args.expiresInHours, 72, 1, 720);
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
            paymentLinkId: paymentLink.id,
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

        await ctx.store.recordAuditEvent({
          workspaceId: ctx.workspaceId,
          actorUserId: ctx.actorId,
          category: 'approval',
          action: 'wallet.stage_payment_request',
          targetType: 'pending_approval',
          targetId: approval.id,
          metadata: { requestId: paymentLink.id, amountCents, currency, channel: ctx.channel },
        });

        return {
          approval,
          requestId: paymentLink.id,
          payUrl,
          paymentLink,
        };
      }

      case 'wallet.get_receipt': {
        const receiptId = asOptionalString(args.receiptId);
        const transferId = asOptionalString(args.transferId);
        const approvalId = asOptionalString(args.approvalId);
        const txHash = asOptionalString(args.txHash);
        const lookupKey = receiptId ?? transferId;

        let settlement: RemittanceSettlementRecord | null = null;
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

        if (settlement) {
          const [beneficiary, referral] = await Promise.all([
            settlement.beneficiaryId
              ? ctx.store.getBeneficiary(settlement.beneficiaryId)
              : Promise.resolve(null),
            ctx.store.getOrCreateReferralCode(ctx.workspaceId, ctx.actorId),
          ]);
          const recipientName =
            beneficiary?.fullName ??
            asOptionalString(settlement.metadata['recipientName']) ??
            'Recipient';
          const destinationDisplay =
            beneficiary?.bankName ??
            asOptionalString(settlement.metadata['destinationDisplay']) ??
            `${settlement.corridor} · ${settlement.deliveryRail}`;
          const status = mapSettlementReceiptStatus(settlement.status);
          const publicBase = resolvePublicAppUrl(ctx);
          const pngPath = `/v1/receipts/${encodeURIComponent(settlement.referenceCode)}.png`;
          const svgPath = `/v1/receipts/${encodeURIComponent(settlement.referenceCode)}.svg`;
          const shareableUrl = `${publicBase}${pngPath}`;
          const netContracts = getStellarNetworkContracts(defaultStellarNetwork);
          const explorerUrl = settlement.walletTxHash
            ? `${netContracts.explorerTxBaseUrl}${settlement.walletTxHash}`
            : undefined;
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
              shareableUrl,
              ...(explorerUrl ? { explorerUrl } : {}),
              createdAt: settlement.createdAt,
              settledAt: settlement.updatedAt,
            },
          };
        }

        return { found: false, receipt: null };
      }

      case 'wallet.get_referral_summary': {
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
      }

      case 'wallet.stage_session_delegation': {
        const delegateLabel = asRequiredString(args.delegateLabel, 'delegateLabel');
        const maxPerTxCents = asOptionalInteger(args.maxPerTxCents, 0, 0);
        const maxDailyCents = asOptionalInteger(args.maxDailyCents, 0, 0);
        if (maxPerTxCents < 100 || maxDailyCents < 100) {
          throw new CodeModeDispatchError(
            'maxPerTxCents and maxDailyCents must each be at least 100 ($1.00).',
            400,
            'INVALID_ARGS'
          );
        }
        if (maxPerTxCents > maxDailyCents) {
          throw new CodeModeDispatchError(
            'maxPerTxCents cannot exceed maxDailyCents.',
            400,
            'INVALID_ARGS'
          );
        }
        const currency = sanitizeFiatCurrency(asOptionalString(args.currency), 'USD');
        const expiresInHours = asOptionalInteger(args.expiresInHours, 168, 1, 720);
        const allowedActions = asStringArray(args.allowedActions);
        const allowedRecipients = asStringArray(args.allowedRecipients);
        const recurrence = asOptionalString(args.recurrence) ?? 'one_time';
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

        await ctx.store.recordAuditEvent({
          workspaceId: ctx.workspaceId,
          actorUserId: ctx.actorId,
          category: 'approval',
          action: 'wallet.stage_session_delegation',
          targetType: 'session_delegation',
          targetId: delegation.id,
          metadata: {
            approvalId: approval.id,
            maxPerTxCents,
            maxDailyCents,
            scopeKind,
            channel: ctx.channel,
          },
        });

        return {
          approval,
          delegationId: delegation.id,
          delegation,
          expiresAt,
        };
      }

      case 'wallet.list_session_delegations': {
        const statusFilter = asOptionalString(args.status)?.toLowerCase();
        const all = await ctx.store.listSessionDelegations(ctx.actorId);
        const delegations = all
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
        return { delegations, count: delegations.length };
      }

      case 'wallet.revoke_session_delegation': {
        const delegationId = asRequiredString(args.delegationId, 'delegationId');
        const reason = asOptionalString(args.reason);
        const existing = await ctx.store.getSessionDelegation(delegationId);
        if (
          !existing ||
          existing.workspaceId !== ctx.workspaceId ||
          existing.customerId !== ctx.actorId
        ) {
          throw new CodeModeDispatchError(
            `Session delegation "${delegationId}" not found.`,
            404,
            'DELEGATION_NOT_FOUND'
          );
        }
        const updated = await ctx.store.updateSessionDelegation(delegationId, {
          status: 'revoked',
        });
        if (!updated) {
          throw new CodeModeDispatchError(
            `Failed to revoke session delegation "${delegationId}".`,
            409,
            'REVOKE_FAILED'
          );
        }
        await ctx.store.recordAuditEvent({
          workspaceId: ctx.workspaceId,
          actorUserId: ctx.actorId,
          category: 'wallet',
          action: 'wallet.revoke_session_delegation',
          targetType: 'session_delegation',
          targetId: delegationId,
          metadata: { channel: ctx.channel, ...(reason ? { reason } : {}) },
        });
        return {
          revoked: true,
          delegationId,
          status: 'revoked',
          ...(reason ? { reason } : {}),
        };
      }

      case 'wallet.screen_counterparty': {
        const { profile, activeLang } = await loadWalletLocaleAndProfile();
        const network = resolveStellarNetworkArg(args.network, defaultStellarNetwork);
        const address =
          asOptionalString(args.address) ??
          asOptionalString(args.recipientAddress) ??
          asOptionalString(args.destinationAddress);
        const handle = asOptionalString(args.handle);
        const counterparty =
          asOptionalString(args.counterparty) ??
          asOptionalString(args.recipientDisplayName) ??
          asOptionalString(args.recipientName);
        const amountCents = resolveOptionalPositiveCents(args.amountCents, args.amount) ?? 0;
        const currency = sanitizeFiatCurrency(
          asOptionalString(args.currency) ?? profile?.displayCurrency,
          'USD'
        );
        const memo = asOptionalString(args.memo);

        const endpoints = resolveScopedStellarEndpoints({
          network,
          defaultNetwork: defaultStellarNetwork,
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
          ravenProvider: ctx.ravenProvider,
          ravenToken: ctx.ravenToken,
          fetchImpl: ctx.fetchImpl,
        });
        return { ...screened };
      }

      case 'wallet.explain_activity': {
        const txHash = asRequiredString(args.txHash, 'txHash');
        const { profile, wallet, activeLang } = await loadWalletLocaleAndProfile();
        const network = resolveStellarNetworkArg(args.network, defaultStellarNetwork);
        const accountAddress = asOptionalString(args.accountAddress) ?? wallet?.stellarAddress;

        const endpoints = resolveScopedStellarEndpoints({
          network,
          defaultNetwork: defaultStellarNetwork,
          sorobanRpcUrl: ctx.sorobanRpcUrl,
          horizonUrl: ctx.horizonUrl,
        });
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
      }

      case 'wallet.resolve_handle': {
        const handle = asRequiredString(args.handle, 'handle');
        const { profile, activeLang } = await loadWalletLocaleAndProfile();
        const network = resolveStellarNetworkArg(args.network, defaultStellarNetwork);
        const endpoints = resolveScopedStellarEndpoints({
          network,
          defaultNetwork: defaultStellarNetwork,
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
          return {
            ...resolved,
            savedContact,
            warnings: [],
          };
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
      }

      case 'wallet.discover_anchors': {
        const requestedNetwork = asOptionalString(args.network)
          ? resolveStellarNetworkArg(args.network, defaultStellarNetwork)
          : undefined;
        const anchors = listVerifiedStellarAnchors(requestedNetwork);
        const domain = asOptionalString(args.domain);
        const discovered = domain
          ? await discoverStellarAnchor({
              domain,
              ...(ctx.fetchImpl ? { fetchImpl: ctx.fetchImpl } : {}),
            })
          : undefined;
        return {
          network: requestedNetwork ?? defaultStellarNetwork,
          anchors,
          count: anchors.length,
          ...(discovered ? { discovered } : {}),
        };
      }

      case 'wallet.list_savings_vaults': {
        const network = resolveStellarNetworkArg(args.network, defaultStellarNetwork);
        const vaults = listStellarYieldVaults(network);
        const positions = await ctx.store.listYieldPositions(ctx.actorId);
        return {
          network,
          vaults,
          positions,
          count: vaults.length,
        };
      }

      case 'wallet.get_spending_policy': {
        const { profile, wallet } = await loadWalletLocaleAndProfile();
        return {
          customerId: ctx.actorId,
          walletFound: Boolean(wallet),
          onchainPolicy: wallet?.onchainPolicy ?? {},
          personalSecurity: profile?.security ?? null,
        };
      }

      case 'wallet.list_guardians': {
        const guardians = await ctx.store.listWalletGuardians(ctx.actorId);
        return {
          customerId: ctx.actorId,
          guardians,
          count: guardians.length,
        };
      }

      case 'wallet.list_payment_links': {
        const limit = Math.min(50, asOptionalInteger(args.limit, 20, 1));
        const links = await ctx.store.listClaimablePaymentLinks(ctx.actorId, limit);
        return {
          customerId: ctx.actorId,
          links,
          count: links.length,
        };
      }

      case 'wallet.list_rate_alerts': {
        const statusRaw = asOptionalString(args.status);
        const status =
          statusRaw === 'active' ||
          statusRaw === 'triggered' ||
          statusRaw === 'paused' ||
          statusRaw === 'cancelled'
            ? statusRaw
            : undefined;
        const baseCurrency = asOptionalString(args.baseCurrency)?.toUpperCase();
        const quoteCurrency = asOptionalString(args.quoteCurrency)?.toUpperCase();
        const alerts = await ctx.store.listFxRateAlerts({
          customerId: ctx.actorId,
          ...(status ? { status } : {}),
          ...(baseCurrency ? { baseCurrency } : {}),
          ...(quoteCurrency ? { quoteCurrency } : {}),
        });
        return {
          customerId: ctx.actorId,
          alerts,
          count: alerts.length,
        };
      }

      case 'wallet.quote_stellar_fx': {
        const network = resolveStellarNetworkArg(args.network, defaultStellarNetwork);
        const sourceAsset = normalizeStellarPathAsset(args.sourceAsset) ?? 'USDC';
        const destinationAsset =
          normalizeStellarPathAsset(args.destinationAsset) ??
          (sourceAsset === 'USDC' ? 'EURC' : 'USDC');
        let sourceAmount = '100.00';
        if (typeof args.sourceAmount === 'string' && args.sourceAmount.trim()) {
          sourceAmount = args.sourceAmount.trim();
        } else if (
          typeof args.sourceAmount === 'number' &&
          Number.isFinite(args.sourceAmount) &&
          args.sourceAmount > 0
        ) {
          sourceAmount = args.sourceAmount.toFixed(2);
        } else {
          const amountCents = resolveOptionalPositiveCents(args.amountCents, args.amount);
          if (amountCents !== undefined) {
            sourceAmount = (amountCents / 100).toFixed(2);
          }
        }
        const endpoints = resolveScopedStellarEndpoints({
          network,
          defaultNetwork: defaultStellarNetwork,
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
      }

      case 'wallet.stage_payment_link': {
        const { profile, activeLang } = await loadWalletLocaleAndProfile();
        const msgs = getMessages(activeLang, 'en');
        const kind = args.kind === 'payment_request' ? 'payment_request' : 'claimable_link';
        const amountCents = resolveOptionalPositiveCents(args.amountCents, args.amount) ?? 2_500;
        const linkCurrency = sanitizeFiatCurrency(
          asOptionalString(args.currency) ?? profile?.displayCurrency,
          'USD'
        );
        const recipientName =
          asOptionalString(args.recipientName) ?? asOptionalString(args.recipientDisplayName);
        const expiresInHours = Math.min(720, asOptionalInteger(args.expiresInHours, 72, 1));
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
          metadata: {
            channel: ctx.channel,
            paymentLinkId: paymentLink.id,
            kind,
            amountCents,
            currency: linkCurrency,
          },
        });
        return { approval, paymentLink };
      }

      case 'wallet.stage_spending_limit': {
        const { profile, activeLang } = await loadWalletLocaleAndProfile();
        const msgs = getMessages(activeLang, 'en');
        const dailyLimitCents = resolveOptionalPositiveCents(args.dailyLimitCents, args.dailyLimit);
        const singleTxLimitCents = resolveOptionalPositiveCents(
          args.singleTxLimitCents,
          args.singleTxLimit
        );
        if (dailyLimitCents === undefined && singleTxLimitCents === undefined) {
          throw new CodeModeDispatchError(
            'dailyLimitCents or singleTxLimitCents must be a positive amount.',
            400,
            'INVALID_ARGS'
          );
        }
        const resolvedDaily = dailyLimitCents ?? singleTxLimitCents!;
        const policyCurrency = sanitizeFiatCurrency(
          asOptionalString(args.currency) ?? profile?.displayCurrency,
          'USD'
        );
        const formattedLimit = formatLocaleMoney(
          resolvedDaily,
          policyCurrency,
          LOCALE_CATALOG[activeLang].defaultLocale
        );
        const summary = formatTemplate(msgs.stellar.spendingLimitSummary, {
          limit: formattedLimit,
        });

        const approval = await ctx.store.stageApproval({
          workspaceId: ctx.workspaceId,
          createdByUserId: ctx.actorId,
          actionType: 'wallet.update_spending_policy',
          summary,
          amountCents: resolvedDaily,
          currency: policyCurrency,
          payload: {
            customerId: ctx.actorId,
            dailyLimitCents: resolvedDaily,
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
          metadata: {
            channel: ctx.channel,
            dailyLimitCents: resolvedDaily,
            ...(singleTxLimitCents !== undefined ? { singleTxLimitCents } : {}),
            currency: policyCurrency,
          },
        });
        return { approval };
      }

      case 'wallet.stage_guardian': {
        const { profile, activeLang } = await loadWalletLocaleAndProfile();
        const msgs = getMessages(activeLang, 'en');
        const guardianLabel =
          asOptionalString(args.guardianLabel) ??
          asOptionalString(args.name) ??
          asOptionalString(args.label);
        if (!guardianLabel) {
          throw new CodeModeDispatchError(
            'guardianLabel is required to stage a recovery guardian.',
            400,
            'INVALID_ARGS'
          );
        }
        const guardianWaId = asOptionalString(args.guardianWaId);
        const contactMatch = profile ? resolveContactFromProfile(profile, guardianLabel) : null;
        const signerKey = asOptionalString(args.signerKey) ?? contactMatch?.stellarAddress;
        if (!signerKey) {
          throw new CodeModeDispatchError(
            'signerKey is required to stage a recovery guardian.',
            400,
            'INVALID_ARGS'
          );
        }
        const threshold = asOptionalInteger(args.threshold, 1, 1);
        const weight = asOptionalInteger(args.weight, 1, 1);

        const guardian = await ctx.store.upsertWalletGuardian({
          customerId: ctx.actorId,
          guardianLabel,
          guardianWaId: guardianWaId ?? null,
          signerKey,
          policyType: threshold > 1 ? 'weighted' : 'threshold',
          weight,
          status: 'pending',
        });

        const summary = formatTemplate(msgs.stellar.guardianAddedSummary, {
          name: guardianLabel,
        });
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
          metadata: {
            channel: ctx.channel,
            guardianId: guardian.id,
            guardianLabel,
            threshold,
          },
        });
        return { approval, guardian };
      }

      case 'wallet.stage_recovery_request': {
        const { activeLang } = await loadWalletLocaleAndProfile();
        const msgs = getMessages(activeLang, 'en');
        const reason = asOptionalString(args.reason) ?? 'Passkey wallet recovery requested';
        const timelockSeconds =
          typeof args.timelockSeconds === 'number' && Number.isFinite(args.timelockSeconds)
            ? Math.round(args.timelockSeconds)
            : 86_400;
        if (timelockSeconds < 86_400) {
          throw new CodeModeDispatchError(
            'SECURITY_BLOCK: Recovery timelockSeconds must be at least 86400 seconds (24 hours).',
            400,
            'SECURITY_BLOCK'
          );
        }
        const guardianApprovals = Array.isArray(args.guardianApprovals)
          ? args.guardianApprovals.filter((entry): entry is string => typeof entry === 'string')
          : [];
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
      }

      case 'wallet.stage_anchor_cashout': {
        const { profile, activeLang } = await loadWalletLocaleAndProfile();
        const msgs = getMessages(activeLang, 'en');
        const defaultDomain =
          defaultStellarNetwork === 'stellar-mainnet' ? 'mykobo.co' : 'testanchor.stellar.org';
        const rawDomain =
          asOptionalString(args.anchorDomain) ?? asOptionalString(args.domain) ?? defaultDomain;
        let anchorDomain: string;
        try {
          anchorDomain = normalizeSafeAnchorDomain(rawDomain);
        } catch (err) {
          throw new CodeModeDispatchError(
            err instanceof Error ? err.message : 'Invalid anchor domain.',
            400,
            'SECURITY_BLOCK'
          );
        }
        const amountCents = resolveOptionalPositiveCents(args.amountCents, args.amount) ?? 5_000;
        const cashoutCurrency = sanitizeFiatCurrency(
          asOptionalString(args.currency) ?? profile?.displayCurrency,
          'USD'
        );
        const destinationCity = asOptionalString(args.destinationCity);
        const anchorKind = args.kind === 'deposit' ? 'deposit' : 'withdraw';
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
          metadata: {
            channel: ctx.channel,
            anchorSessionId: anchorSession.id,
            anchorDomain,
            amountCents,
            currency: cashoutCurrency,
          },
        });
        return { approval, anchorSession };
      }

      case 'wallet.stage_savings_deposit':
      case 'wallet.stage_savings_withdraw': {
        const isDeposit = normalizedTool === 'wallet.stage_savings_deposit';
        const { activeLang } = await loadWalletLocaleAndProfile();
        const msgs = getMessages(activeLang, 'en');
        const network = resolveStellarNetworkArg(args.network, defaultStellarNetwork);
        const rawVaultId =
          asOptionalString(args.vaultId) ??
          asOptionalString(args.protocol) ??
          asOptionalString(args.vaultAddress) ??
          '';
        const vault = rawVaultId
          ? getStellarYieldVault(network, rawVaultId)
          : listStellarYieldVaults(network)[0];
        if (!vault) {
          throw new CodeModeDispatchError(
            `SECURITY_BLOCK: Unpinned or unknown Stellar savings vault "${rawVaultId}".`,
            400,
            'SECURITY_BLOCK'
          );
        }
        const amountCents = resolveOptionalPositiveCents(args.amountCents, args.amount) ?? 5_000;
        const savingsCurrency = sanitizeFiatCurrency(
          asOptionalString(args.currency) ?? vault.asset
        );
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
          actionType: isDeposit ? 'wallet.yield_deposit' : 'wallet.yield_withdraw',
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
            operation: isDeposit ? 'deposit' : 'withdraw',
          },
          sourceChannel: ctx.channel,
        });
        await ctx.store.recordAuditEvent({
          workspaceId: ctx.workspaceId,
          actorUserId: ctx.actorId,
          category: 'approval',
          action: normalizedTool,
          targetType: 'pending_approval',
          targetId: approval.id,
          metadata: {
            channel: ctx.channel,
            vaultId: vault.id,
            amountCents,
            currency: savingsCurrency,
            network,
          },
        });
        return { approval, vault };
      }

      case 'wallet.set_rate_alert': {
        const { walletStore, wallet, activeLang } = await loadWalletLocaleAndProfile();
        const msgs = getMessages(activeLang, 'en');
        const baseCurrency = sanitizeFiatCurrency(asOptionalString(args.baseCurrency), 'USD');
        const quoteCurrency = sanitizeFiatCurrency(
          asOptionalString(args.quoteCurrency),
          baseCurrency === 'USD' ? 'EUR' : 'USD'
        );
        const rawDir = asOptionalString(args.direction)?.toLowerCase() ?? '';
        const direction: 'above' | 'below' =
          rawDir === 'below' || rawDir === 'under' || rawDir === 'lower' || rawDir === 'down'
            ? 'below'
            : 'above';

        let targetRateMicros: number | undefined;
        if (
          typeof args.targetRateMicros === 'number' &&
          Number.isFinite(args.targetRateMicros) &&
          args.targetRateMicros > 0
        ) {
          targetRateMicros = Math.round(args.targetRateMicros);
        } else if (
          typeof args.targetRate === 'number' &&
          Number.isFinite(args.targetRate) &&
          args.targetRate > 0
        ) {
          targetRateMicros = Math.round(args.targetRate * 1_000_000);
        } else if (typeof args.targetRate === 'string') {
          const parsedRate = Number.parseFloat(args.targetRate.trim());
          if (Number.isFinite(parsedRate) && parsedRate > 0) {
            targetRateMicros = Math.round(parsedRate * 1_000_000);
          }
        }
        if (!targetRateMicros || targetRateMicros <= 0) {
          throw new CodeModeDispatchError(
            'targetRate or targetRateMicros must be a positive number.',
            400,
            'INVALID_ARGS'
          );
        }

        const alert = await ctx.store.createFxRateAlert({
          workspaceId: ctx.workspaceId,
          customerId: ctx.actorId,
          whatsappUserId:
            wallet?.whatsappUserId ?? (ctx.channel === 'whatsapp' ? ctx.actorId : null),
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
        const noteUpdate = await updatePersonalWalletPreferences(walletStore, {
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
        return {
          alert,
          summary,
          profile: noteUpdate.profile,
        };
      }

      case 'wallet.get_preferences': {
        const walletStore =
          ctx.personalWalletStore ?? createInMemoryPersonalWalletStore(ctx.actorId);
        const profile = await loadPersonalWalletProfile(walletStore);
        return { profile };
      }

      case 'wallet.set_preference': {
        const walletStore =
          ctx.personalWalletStore ?? createInMemoryPersonalWalletStore(ctx.actorId);
        const language = normalizeWalletLanguage(asOptionalString(args.language));
        const locale = asOptionalString(args.locale);
        const voiceId = args.voiceId === null ? null : asOptionalString(args.voiceId);
        const responseMode = normalizeResponseMode(asOptionalString(args.responseMode));
        const responseStyle = normalizeResponseStyle(asOptionalString(args.responseStyle));
        const displayCurrency = asOptionalString(args.displayCurrency)?.toUpperCase();
        const warnOnUnfamiliarAddress =
          typeof args.warnOnUnfamiliarAddress === 'boolean'
            ? args.warnOnUnfamiliarAddress
            : undefined;
        const requireExplicitConfirmAboveCents =
          args.requireExplicitConfirmAboveCents === null
            ? null
            : typeof args.requireExplicitConfirmAboveCents === 'number' &&
                Number.isFinite(args.requireExplicitConfirmAboveCents)
              ? Math.round(args.requireExplicitConfirmAboveCents)
              : undefined;
        const communicationNote = asOptionalString(args.communicationNote);
        const guardrailLabel = asOptionalString(args.guardrailLabel);
        const guardrailRule = asOptionalString(args.guardrailRule);
        const blockTermOrAddress = asOptionalString(args.blockTermOrAddress);
        const unblockTermOrAddress = asOptionalString(args.unblockTermOrAddress);
        const removeSlotKey = asOptionalString(args.removeSlotKey);

        const updated = await updatePersonalWalletPreferences(walletStore, {
          ...(language ? { language } : {}),
          ...(locale ? { locale } : {}),
          ...(voiceId !== undefined ? { voiceId } : {}),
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
        await ctx.store.recordAuditEvent({
          workspaceId: ctx.workspaceId,
          actorUserId: ctx.actorId,
          category: 'wallet',
          action: 'wallet.set_preference',
          targetType: 'personal_wallet_profile',
          targetId: walletStore.userId,
          metadata: { updatedSlots: updated.updatedSlots, channel: ctx.channel },
        });
        return {
          updatedSlots: updated.updatedSlots,
          supersededIds: updated.supersededIds,
          profile: updated.profile,
        };
      }

      case 'wallet.save_contact': {
        const alias = asRequiredString(args.alias, 'alias');
        const walletStore =
          ctx.personalWalletStore ?? createInMemoryPersonalWalletStore(ctx.actorId);
        const trustRaw = asOptionalString(args.trust);
        const trust: WalletEntityTrust | undefined =
          trustRaw === 'trusted' || trustRaw === 'watch' || trustRaw === 'blocked'
            ? trustRaw
            : undefined;
        const saved = await saveWalletContactAlias(walletStore, {
          alias,
          ...(asOptionalString(args.displayName)
            ? { displayName: asOptionalString(args.displayName) }
            : {}),
          ...(trust ? { trust } : {}),
          ...(asOptionalString(args.bankDisplayName)
            ? { bankDisplayName: asOptionalString(args.bankDisplayName) }
            : {}),
          ...(asOptionalString(args.destinationCity)
            ? { destinationCity: asOptionalString(args.destinationCity) }
            : {}),
          ...(asOptionalString(args.stellarAddress)
            ? { stellarAddress: asOptionalString(args.stellarAddress) }
            : {}),
          ...(asOptionalString(args.arcAddress)
            ? { arcAddress: asOptionalString(args.arcAddress) }
            : {}),
          ...(asOptionalString(args.federationHandle)
            ? { federationHandle: asOptionalString(args.federationHandle) }
            : {}),
          ...(asOptionalString(args.sorobanDomain)
            ? { sorobanDomain: asOptionalString(args.sorobanDomain) }
            : {}),
          ...(asOptionalString(args.notes) ? { notes: asOptionalString(args.notes) } : {}),
        });
        await ctx.store.recordAuditEvent({
          workspaceId: ctx.workspaceId,
          actorUserId: ctx.actorId,
          category: 'wallet',
          action: 'wallet.save_contact',
          targetType: 'wallet_contact',
          targetId: saved.contact.slug,
          metadata: { trust: saved.contact.trust, channel: ctx.channel },
        });
        return {
          contact: saved.contact,
          supersededId: saved.supersededId,
          profile: saved.profile,
        };
      }

      case 'approvals.list_pending': {
        const rawStatus = asOptionalString(args.status) ?? 'pending';
        const status = VALID_APPROVAL_STATUSES.has(rawStatus as ApprovalStatus)
          ? (rawStatus as ApprovalStatus)
          : 'pending';
        const approvals = await ctx.store.listPendingApprovals(ctx.workspaceId, status);
        return { approvals, count: approvals.length };
      }

      case 'approvals.get_status': {
        const approvalId = asRequiredString(args.approvalId, 'approvalId');
        const approval = await ctx.store.getPendingApproval(approvalId);
        if (!approval || approval.workspaceId !== ctx.workspaceId) {
          return { found: false, approval: null };
        }
        return { found: true, approval };
      }

      case 'approvals.cancel_own': {
        const approvalId = asRequiredString(args.approvalId, 'approvalId');
        const existing = await ctx.store.getPendingApproval(approvalId);
        if (!existing || existing.workspaceId !== ctx.workspaceId) {
          throw new CodeModeDispatchError(
            `Approval "${approvalId}" not found.`,
            404,
            'APPROVAL_NOT_FOUND'
          );
        }
        if (existing.createdByUserId !== ctx.actorId) {
          throw new CodeModeDispatchError(
            'Only the creator can cancel a pending approval.',
            403,
            'CREATOR_ONLY'
          );
        }
        if (existing.status !== 'pending') {
          throw new CodeModeDispatchError(
            `Approval "${approvalId}" is already ${existing.status}.`,
            409,
            'ALREADY_DECIDED'
          );
        }
        if (existing.expiresAt < new Date().toISOString()) {
          throw new CodeModeDispatchError(
            `Approval "${approvalId}" has already expired.`,
            409,
            'APPROVAL_EXPIRED'
          );
        }
        const cancelled = await ctx.store.decideApproval({
          approvalId,
          workspaceId: ctx.workspaceId,
          actorUserId: ctx.actorId,
          decision: 'cancelled',
        });
        if (!cancelled) {
          throw new CodeModeDispatchError(
            `Approval "${approvalId}" could not be cancelled.`,
            409,
            'CANCEL_FAILED'
          );
        }
        await ctx.store.recordAuditEvent({
          workspaceId: ctx.workspaceId,
          actorUserId: ctx.actorId,
          category: 'approval',
          action: 'approvals.cancel_own',
          targetType: 'pending_approval',
          targetId: cancelled.id,
        });
        return { cancelled: true, approval: cancelled };
      }

      case 'session.context': {
        const workspace = await ctx.store.getWorkspace(ctx.workspaceId);
        return {
          workspaceId: ctx.workspaceId,
          workspaceName: workspace?.name ?? ctx.workspaceId,
          actorId: ctx.actorId,
          scope: ctx.scope,
          channel: ctx.channel,
          readOnly: ctx.readOnly,
        };
      }

      case 'session.self_test': {
        const workspace = await ctx.store.getWorkspace(ctx.workspaceId);
        return {
          ok: true,
          sideEffects: 'none',
          readOnly: ctx.readOnly,
          workspaceReachable: workspace !== null,
        };
      }

      default:
        throw new CodeModeDispatchError(
          `Unknown Code Mode tool "${normalizedTool}".`,
          404,
          'UNKNOWN_TOOL'
        );
    }
  } catch (err) {
    const mapped = mapProviderErrorToDispatchError(err);
    if (mapped) throw mapped;
    throw err;
  }
}
