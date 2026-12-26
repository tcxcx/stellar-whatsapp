import {
  type CustomerWalletRecord,
  DEMO_WORKSPACE_ID,
  type HarnessStore,
  type PendingApprovalRecord,
} from '@stellar-whatsapp/db';
import {
  detectMessageLocale,
  formatLocaleMoney,
  formatTemplate,
  getMessages,
  isolateLtr,
  LOCALE_CATALOG,
  resolveLanguageCode,
} from '@stellar-whatsapp/i18n';
import type { WalletPortfolioSummary } from '@stellar-whatsapp/intelligence';
import {
  type ArcChainId,
  CURRENCY_USD_REFERENCE_RATES,
  getCanonicalArcRegistry,
} from '@stellar-whatsapp/stablefx-client';
import {
  type CanonicalTransferIntent,
  computeIntentHash,
  type CustomerDisplayCurrency,
  type FinancialActionKind,
  type ForeignCurrencyHolding,
  type MulticurrencyWalletNetwork,
  type PreparedTransaction,
  summarizeUnifiedMulticurrencyPortfolio,
  type TransactionSimulationResult,
  type WalletAccountRecord,
} from '@stellar-whatsapp/wallet-core';
import { type ArcNetwork, readArcMulticurrencyBalances } from '@stellar-whatsapp/wallet-evm';
import {
  getStellarYieldVault,
  listStellarYieldVaults,
  type PreparedSorobanStep,
  STELLAR_LEDGERS_PER_DAY,
  STELLAR_PINNED_CONTRACTS,
  STELLAR_USDC_DECIMALS,
  type StellarNetwork,
  type StellarWalletAdapter,
} from '@stellar-whatsapp/wallet-stellar';
import {
  assertFiatCustomerCopy,
  type ChannelCard,
  type ChannelCardField,
  type MintedApprovalIntent,
  type OutboundChannelReply,
  type PasilloChannelHooks,
} from '@stellar-whatsapp/whatsapp';

export interface PasilloServiceFetcher {
  fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response>;
}

export interface CreatePasilloWiringInput {
  readonly store: HarnessStore;
  readonly approvalService: PasilloServiceFetcher;
  readonly approvalPublicUrl?: string;
  readonly stellarAdapter: StellarWalletAdapter;
  readonly liveRpc: boolean;
  readonly arcRpcUrl?: string;
  readonly goldskyEdgeApiKey?: string;
  readonly defaultTreasuryAddress?: string;
  readonly fetchImpl?: typeof fetch;
  readonly now: () => Date;
}

export const DEFAULT_STELLAR_TREASURY_ADDRESS =
  'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN';

const DEFAULT_DETERMINISTIC_USD_CENTS = 50_000;
const DEFAULT_DETERMINISTIC_USD_MINOR = '5000000000';
const STELLAR_STRKEY_RE = /^[GC][A-Z2-7]{55}$/;
const EVM_ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;

const CURRENCY_TO_ARC_ASSET: Readonly<Record<string, string>> = {
  USD: 'USDC',
  EUR: 'EURC',
  MXN: 'MXNB',
  BRL: 'BRLA',
  GBP: 'GBPA',
  JPY: 'JPYC',
  CAD: 'QCAD',
  AUD: 'AUDD',
  CHF: 'CHFAU',
  SEK: 'SEKAU',
  KRW: 'KRW1',
  ZAR: 'ZARU',
  PHP: 'PHPC',
};

const CURRENCY_SYMBOL_PREFIX: Readonly<Record<string, string>> = {
  USD: '$',
  EUR: '€',
  GBP: '£',
  JPY: '¥',
  MXN: '$',
  BRL: 'R$',
  CAD: 'CA$',
  AUD: 'A$',
  CHF: 'CHF ',
  SEK: 'kr ',
  KRW: '₩',
  ZAR: 'R',
  PHP: '₱',
};

const ALLOWED_HOLDING_NETWORKS: ReadonlySet<string> = new Set([
  'stellar-testnet',
  'stellar-mainnet',
  'arc-testnet',
  'arc-mainnet',
]);

type PasilloApprovalKind =
  | 'fx_convert'
  | 'transfer'
  | 'claimable_link'
  | 'policy_update'
  | 'guardian_update'
  | 'yield_deposit'
  | 'yield_withdraw'
  | 'anchor_cashout'
  | 'other';

type RiskLevel = 'low' | 'medium' | 'high';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function readNonEmptyString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function readPositiveNumber(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    return Math.round(value);
  }
  return undefined;
}

function formatCentsWithCode(amountCents: number, currency: string): string {
  const code = currency.trim().toUpperCase();
  const symbol = code === 'EUR' ? '€' : code === 'GBP' ? '£' : '$';
  return `${symbol}${(amountCents / 100).toFixed(2)} ${code}`;
}

function formatCurrencyDisplayAmount(currencyCode: string, displayAmount: string): string {
  const code = currencyCode.trim().toUpperCase();
  const prefix = CURRENCY_SYMBOL_PREFIX[code] ?? '';
  return `${prefix}${displayAmount}`;
}

function rewritePublicOrigin(rawUrl: string, publicOrigin: string | undefined): string {
  if (!publicOrigin) return rawUrl;
  try {
    const parsed = new URL(rawUrl);
    const base = publicOrigin.replace(/\/+$/, '');
    return `${base}${parsed.pathname}${parsed.search}`;
  } catch {
    return rawUrl;
  }
}

function sanitizeFiatSafeCopy(value: string): string {
  return value
    .replace(/\b[GC][A-Z2-7]{55}\b/g, (addr) => `account ...${addr.slice(-4)}`)
    .replace(/\b0x[a-fA-F0-9]{16,}\b/g, (addr) => `account ...${addr.slice(-4)}`)
    .replace(/\bUSDC\b/gi, 'USD')
    .replace(/\bEURC\b/gi, 'EUR')
    .replace(/\bXLM\b/gi, 'Stellar')
    .replace(/\bSoroban\b/gi, 'network')
    .replace(/\bCCTP\b/gi, 'bridge')
    .replace(/\bEVM\b/gi, 'network')
    .replace(/\bgas\b/gi, 'fee')
    .replace(/\b(?:gwei|wei)\b/gi, 'units')
    .replace(/\bpasskey_hash\b/gi, 'key')
    .replace(/\s+/g, ' ')
    .trim();
}

function toSafeCustomerLabel(value: string | undefined, fallback: string): string {
  const candidate = value?.trim();
  if (!candidate) return fallback;
  const sanitized = sanitizeFiatSafeCopy(candidate);
  if (!sanitized) return fallback;
  try {
    assertFiatCustomerCopy(sanitized);
    return sanitized;
  } catch {
    return fallback;
  }
}

function extractSanitizedRiskSignals(
  payload: Record<string, unknown>,
  fallbackWarning: string
): { readonly riskWarnings: readonly string[]; readonly riskLevel: RiskLevel } {
  const rawList = payload['securityWarnings'] ?? payload['riskWarnings'];
  const sanitized: string[] = [];
  if (Array.isArray(rawList)) {
    for (const entry of rawList) {
      if (typeof entry !== 'string') continue;
      const cleaned = sanitizeFiatSafeCopy(entry);
      if (!cleaned) continue;
      try {
        assertFiatCustomerCopy(cleaned);
        if (!sanitized.includes(cleaned)) {
          sanitized.push(cleaned);
        }
      } catch {
        if (!sanitized.includes(fallbackWarning)) {
          sanitized.push(fallbackWarning);
        }
      }
    }
  }
  const rawLevel = readNonEmptyString(payload['riskLevel'])?.toLowerCase();
  const riskLevel: RiskLevel =
    rawLevel === 'high' || rawLevel === 'medium' || rawLevel === 'low'
      ? rawLevel
      : sanitized.length > 0
        ? 'medium'
        : 'low';
  return { riskWarnings: sanitized, riskLevel };
}

function appendWarningsToCardBody(
  baseBody: string,
  warningHeading: string,
  riskWarnings: readonly string[]
): string {
  if (riskWarnings.length === 0) return baseBody;
  const bullets = riskWarnings.map((warning) => `• ${warning}`).join('\n');
  return `${baseBody}\n\n⚠️ ${warningHeading}:\n${bullets}`;
}

function toBeneficiaryId(value: string | undefined, fallbackName: string): string {
  const raw = (value?.trim() || fallbackName)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return `ben_${raw || 'recipient'}`.slice(0, 64);
}

function resolveStellarNetwork(network: string): StellarNetwork {
  return network === 'stellar-mainnet' ? 'stellar-mainnet' : 'stellar-testnet';
}

function resolveArcNetwork(network: string): ArcNetwork {
  return network === 'arc-mainnet' ? 'arc-mainnet' : 'arc-testnet';
}

function buildStellarAccountRecord(wallet: CustomerWalletRecord): WalletAccountRecord {
  return {
    accountId: `swa_${wallet.customerId}`,
    customerId: wallet.customerId,
    lane: 'customer_self_custody',
    family: 'stellar',
    network: resolveStellarNetwork(wallet.stellarNetwork),
    address: wallet.stellarAddress,
    contractVersion: `oz-stellar-accounts@${STELLAR_PINNED_CONTRACTS.ozAccountsVersion}`,
    codeHashOrWasmHash: STELLAR_PINNED_CONTRACTS.accountWasmHashV080,
    primaryPasskeyId: wallet.passkeyCredentialId,
    recoveryGuardianIds: [],
    deployed: wallet.stellarDeployed,
    createdAt: wallet.createdAt,
  };
}

function parsePersistedHolding(entry: Record<string, unknown>): ForeignCurrencyHolding | null {
  if (entry['synthetic'] !== false) return null;
  const currencyCode = readNonEmptyString(entry['currencyCode'])?.toUpperCase();
  const tokenSymbol = readNonEmptyString(entry['tokenSymbol'])?.toUpperCase();
  const network = readNonEmptyString(entry['network']);
  const rawAmount = readNonEmptyString(entry['rawAmount']);
  const displayAmount = readNonEmptyString(entry['displayAmount']);
  const decimals = entry['decimals'];
  const usdEquivalentCents = entry['usdEquivalentCents'];

  if (
    !currencyCode ||
    !tokenSymbol ||
    !network ||
    !ALLOWED_HOLDING_NETWORKS.has(network) ||
    !rawAmount ||
    !/^\d+$/.test(rawAmount) ||
    !displayAmount ||
    typeof decimals !== 'number' ||
    !Number.isInteger(decimals) ||
    decimals < 0 ||
    decimals > 18 ||
    typeof usdEquivalentCents !== 'number' ||
    !Number.isSafeInteger(usdEquivalentCents) ||
    usdEquivalentCents < 0
  ) {
    return null;
  }

  return {
    currencyCode,
    tokenSymbol,
    network: network as MulticurrencyWalletNetwork,
    decimals,
    rawAmount,
    displayAmount,
    usdEquivalentCents,
    synthetic: false,
  };
}

function mapCurrencyToArcAsset(currency: string): string {
  const normalized = currency.trim().toUpperCase();
  return CURRENCY_TO_ARC_ASSET[normalized] ?? 'EURC';
}

const REFERRAL_CODE_RE = /\b((?:FLX|PAS|REF)-[A-Z0-9]{4,16})\b/i;

export function extractReferralCodeFromMessage(text: string | undefined): string | null {
  if (!text) return null;
  const match = REFERRAL_CODE_RE.exec(text);
  return match?.[1] ? match[1].toUpperCase() : null;
}

function classifyApprovalKind(approval: PendingApprovalRecord): PasilloApprovalKind {
  const payloadKind = readNonEmptyString(approval.payload['kind']);
  if (
    approval.actionType === 'multicurrency_fx_convert' ||
    payloadKind === 'multicurrency_fx_convert'
  ) {
    return 'fx_convert';
  }
  if (
    approval.actionType === 'whatsapp.execute_transfer' ||
    approval.actionType === 'whatsapp_stellar_transfer' ||
    approval.actionType === 'remittance_send_usd' ||
    approval.actionType === 'wallet.passkey_remittance' ||
    payloadKind === 'remittance_send_usd' ||
    payloadKind === 'whatsapp_stellar_transfer'
  ) {
    return 'transfer';
  }
  if (
    approval.actionType === 'wallet.claimable_payment_link' ||
    approval.actionType === 'wallet.payment_request'
  ) {
    return 'claimable_link';
  }
  if (approval.actionType === 'wallet.update_spending_policy') {
    return 'policy_update';
  }
  if (
    approval.actionType === 'wallet.add_guardian' ||
    approval.actionType === 'wallet.initiate_recovery'
  ) {
    return 'guardian_update';
  }
  if (approval.actionType === 'wallet.yield_deposit') {
    return 'yield_deposit';
  }
  if (approval.actionType === 'wallet.yield_withdraw') {
    return 'yield_withdraw';
  }
  if (approval.actionType === 'wallet.anchor_cashout') {
    return 'anchor_cashout';
  }
  return 'other';
}

async function hydrateAdapterPasskeyIfPresent(
  stellarAdapter: StellarWalletAdapter,
  wallet: CustomerWalletRecord
): Promise<void> {
  if (stellarAdapter.getRegisteredPasskey(wallet.stellarAddress)) {
    return;
  }
  if (!wallet.passkeyCredentialId || !wallet.passkeyPublicKeySpki) {
    return;
  }
  try {
    await stellarAdapter.hydratePasskey(wallet.stellarAddress, {
      credentialId: wallet.passkeyCredentialId,
      publicKeySpkiBase64Url: wallet.passkeyPublicKeySpki,
      rpId: wallet.passkeyRpId || 'approve.pasillo.app',
      counter: wallet.passkeyCounter,
      createdAt: wallet.createdAt,
    });
  } catch {
    return;
  }
}

async function buildStepBasedPreparedEnvelope(input: {
  readonly intent: CanonicalTransferIntent;
  readonly steps: readonly PreparedSorobanStep[];
  readonly warnings: readonly string[];
  readonly simulatedAt: string;
}): Promise<{
  readonly prepared: PreparedTransaction;
  readonly simulation: TransactionSimulationResult;
  readonly steps: readonly PreparedSorobanStep[];
}> {
  const intentHash = await computeIntentHash(input.intent);
  const boundSteps = input.steps.map((step) => ({ ...step, intentHash }));
  const prepared: PreparedTransaction = {
    intent: input.intent,
    intentHash,
    unsignedPayload: JSON.stringify({
      scheme: 'soroban-action-bundle',
      actionKind: input.intent.actionKind,
      steps: boundSteps,
    }),
    payloadEncoding: 'soroban-auth-xdr',
    sponsorMode: 'oz-channels',
  };
  const simulation: TransactionSimulationResult = {
    ok: true,
    intentHash,
    estimatedFeeStroopsOrWei: '250000',
    sponsorAbsorbsGas: true,
    expectedBalanceDeltaMinor: input.intent.amountMinor,
    warnings: [...input.warnings],
    simulatedAt: input.simulatedAt,
  };
  return { prepared, simulation, steps: boundSteps };
}

async function postApprovalJson(
  approvalService: PasilloServiceFetcher,
  path: string,
  body: Record<string, unknown>
): Promise<{
  readonly ok: boolean;
  readonly status: number;
  readonly data: Record<string, unknown> | null;
}> {
  const response = await approvalService.fetch(
    new Request(`http://approval.internal${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
  );
  const parsed: unknown = await response.json().catch(() => null);
  return {
    ok: response.ok,
    status: response.status,
    data: isRecord(parsed) ? parsed : null,
  };
}

export function createUrlServiceFetcher(
  baseUrl: string,
  fetchImpl?: typeof fetch
): PasilloServiceFetcher {
  const origin = baseUrl.replace(/\/+$/, '');
  const transport: typeof fetch =
    fetchImpl ?? (((u, init) => globalThis.fetch(u, init)) as typeof fetch);
  return {
    async fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
      const req = input instanceof Request ? input : new Request(input, init);
      const parsed = new URL(req.url);
      const targetUrl = `${origin}${parsed.pathname}${parsed.search}`;
      const method = req.method.toUpperCase();
      const body = method === 'GET' || method === 'HEAD' ? undefined : await req.arrayBuffer();
      return transport(
        new Request(targetUrl, {
          method,
          headers: req.headers,
          ...(body !== undefined ? { body } : {}),
        })
      );
    },
  };
}

export function createPasilloChannelHooks(input: CreatePasilloWiringInput): PasilloChannelHooks {
  const { store, approvalService, approvalPublicUrl, stellarAdapter, defaultTreasuryAddress, now } =
    input;

  return {
    async ensureCustomerOnboarded({ externalUserId, displayName, messageText, locale }) {
      const wallet = await store.getCustomerWalletByWhatsApp(externalUserId);
      if (wallet) {
        return {
          kind: 'ready',
          workspaceId: wallet.workspaceId,
          userId: wallet.customerId,
          customerId: wallet.customerId,
          ...(wallet.locale ? { locale: wallet.locale } : {}),
        };
      }

      const resolvedLocale = resolveLanguageCode(
        locale ?? detectMessageLocale(messageText, 'es'),
        'es'
      );
      const waMsgs = getMessages(resolvedLocale, 'es').whatsapp;
      const customerId = `wa_${externalUserId.replace(/[^a-zA-Z0-9]/g, '')}`;
      const referralCode = extractReferralCodeFromMessage(messageText);
      if (referralCode) {
        const claimed = await store.claimReferral(referralCode, customerId).catch(() => null);
        if (claimed) {
          await store
            .recordAuditEvent({
              workspaceId: DEMO_WORKSPACE_ID,
              actorUserId: customerId,
              category: 'referral',
              action: 'referral.claimed',
              targetType: 'referral',
              targetId: claimed.id,
              metadata: {
                referralCode: claimed.referralCode,
                referrerCustomerId: claimed.referrerCustomerId,
                channel: 'whatsapp',
              },
            })
            .catch(() => undefined);
        }
      }
      const safeName = toSafeCustomerLabel(displayName, waMsgs.defaultCustomerName);
      const res = await postApprovalJson(approvalService, '/v1/onboarding/sessions', {
        customerId,
        workspaceId: DEMO_WORKSPACE_ID,
        whatsappUserId: externalUserId,
        displayName: safeName,
        locale: resolvedLocale,
      });

      const rawOnboardingUrl = res.ok ? readNonEmptyString(res.data?.['onboardingUrl']) : undefined;
      if (!res.ok || !res.data?.['ok'] || !rawOnboardingUrl) {
        const errorDetail = readNonEmptyString(res.data?.['error']) ?? `HTTP ${res.status}`;
        throw new Error(`Failed to create onboarding session: ${errorDetail}`);
      }

      const onboardingUrl = rewritePublicOrigin(rawOnboardingUrl, approvalPublicUrl);
      const text = waMsgs.onboardingText;
      const cardTitle = waMsgs.onboardingCardTitle;
      const cardBody = waMsgs.onboardingCardBody;
      const actionLabel = waMsgs.onboardingActionLabel;
      assertFiatCustomerCopy(`${text} ${cardTitle} ${cardBody} ${actionLabel}`);

      const reply: OutboundChannelReply = {
        channel: 'whatsapp',
        threadId: externalUserId,
        text,
        locale: resolvedLocale,
        outcomeReaction: 'clarify',
        approvalUrls: [onboardingUrl],
        card: {
          title: cardTitle,
          body: cardBody,
          locale: resolvedLocale,
          severity: 'info',
          actions: [
            {
              kind: 'url',
              label: actionLabel,
              url: onboardingUrl,
            },
          ],
        },
      };

      return { kind: 'needs_onboarding', reply };
    },

    async mintPasskeyApprovalCard({
      approval,
      customerId,
      threadId,
      locale,
    }): Promise<MintedApprovalIntent | null> {
      const kind = classifyApprovalKind(approval);
      if (kind === 'other') return null;

      const wallet = await store.getCustomerWallet(customerId);
      if (!wallet || !STELLAR_STRKEY_RE.test(wallet.stellarAddress)) {
        return null;
      }

      const resolvedLocale = resolveLanguageCode(locale ?? wallet.locale ?? 'es', 'es');
      const msgs = getMessages(resolvedLocale, 'es');
      const cardMsgs = msgs.whatsapp.approvalCards;
      const approvalMsgs = msgs.approval;
      const stellarMsgs = msgs.stellar;
      const intlLocale = LOCALE_CATALOG[resolvedLocale].defaultLocale;
      const { riskWarnings, riskLevel } = extractSanitizedRiskSignals(
        approval.payload,
        approvalMsgs.riskWarningBody
      );

      const account = buildStellarAccountRecord(wallet);
      const stellarNetwork = resolveStellarNetwork(wallet.stellarNetwork);
      const nowDate = now();
      const nowIso = nowDate.toISOString();
      const expiresAt = new Date(nowDate.getTime() + 300_000).toISOString();
      const treasuryAddress =
        defaultTreasuryAddress && STELLAR_STRKEY_RE.test(defaultTreasuryAddress)
          ? defaultTreasuryAddress
          : DEFAULT_STELLAR_TREASURY_ADDRESS;

      async function stageIntentAndBuildCard(stageInput: {
        readonly sessionKind: Exclude<PasilloApprovalKind, 'fx_convert' | 'other'> | 'cctp_convert';
        readonly recipientDisplayName: string;
        readonly bankDisplayName: string;
        readonly destinationCity: string;
        readonly prepared: PreparedTransaction;
        readonly simulation: TransactionSimulationResult;
        readonly steps?: readonly PreparedSorobanStep[];
        readonly conversionMetadata?: Record<string, unknown>;
        readonly actionMetadata?: Record<string, unknown>;
        readonly cardTitle: string;
        readonly baseCardBody: string;
        readonly fields: readonly ChannelCardField[];
      }): Promise<MintedApprovalIntent> {
        const stageRes = await postApprovalJson(approvalService, '/v1/approvals/intents', {
          customerId: wallet!.customerId,
          approvalId: approval.id,
          workspaceId: approval.workspaceId,
          channelThreadId: threadId,
          locale: resolvedLocale,
          sessionKind: stageInput.sessionKind,
          recipientDisplayName: stageInput.recipientDisplayName,
          bankDisplayName: stageInput.bankDisplayName,
          destinationCity: stageInput.destinationCity,
          prepared: {
            intent: stageInput.prepared.intent,
            intentHash: stageInput.prepared.intentHash,
            unsignedPayload: stageInput.prepared.unsignedPayload,
            payloadEncoding: stageInput.prepared.payloadEncoding,
            sponsorMode: stageInput.prepared.sponsorMode,
          },
          simulation: stageInput.simulation,
          ...(stageInput.steps && stageInput.steps.length > 0 ? { steps: stageInput.steps } : {}),
          ...(stageInput.conversionMetadata
            ? { conversionMetadata: stageInput.conversionMetadata }
            : {}),
          ...(stageInput.actionMetadata ? { actionMetadata: stageInput.actionMetadata } : {}),
          ...(riskWarnings.length > 0 ? { riskWarnings } : {}),
          riskLevel,
        });

        const rawApprovalUrl = stageRes.ok
          ? readNonEmptyString(stageRes.data?.['approvalUrl'])
          : undefined;
        const token = stageRes.ok ? readNonEmptyString(stageRes.data?.['token']) : undefined;
        const stagedIntentId = stageRes.ok
          ? readNonEmptyString(stageRes.data?.['intentId'])
          : undefined;
        const stagedExpiresAt = stageRes.ok
          ? (readNonEmptyString(stageRes.data?.['expiresAt']) ?? expiresAt)
          : expiresAt;

        if (
          !stageRes.ok ||
          !stageRes.data?.['ok'] ||
          !rawApprovalUrl ||
          !token ||
          !stagedIntentId
        ) {
          const detail = readNonEmptyString(stageRes.data?.['error']) ?? `HTTP ${stageRes.status}`;
          throw new Error(`Failed to mint passkey ${stageInput.sessionKind} intent: ${detail}`);
        }

        const approvalUrl = rewritePublicOrigin(rawApprovalUrl, approvalPublicUrl);
        const cardBody = appendWarningsToCardBody(
          stageInput.baseCardBody,
          approvalMsgs.riskWarningTitle,
          riskWarnings
        );
        const actionLabel = cardMsgs.confirmButton;
        const fieldText = stageInput.fields.map((f) => `${f.label} ${f.value}`).join(' ');
        assertFiatCustomerCopy(`${stageInput.cardTitle} ${cardBody} ${fieldText} ${actionLabel}`);

        const card: ChannelCard = {
          title: stageInput.cardTitle,
          body: cardBody,
          locale: resolvedLocale,
          severity: riskLevel === 'high' ? 'danger' : 'warning',
          fields: stageInput.fields,
          actions: [
            {
              kind: 'url',
              label: actionLabel,
              url: approvalUrl,
            },
          ],
        };

        return {
          intentId: stagedIntentId,
          token,
          approvalUrl,
          expiresAt: stagedExpiresAt,
          card,
        };
      }

      if (kind === 'fx_convert') {
        if (!EVM_ADDRESS_RE.test(wallet.arcAddress)) {
          return null;
        }
        const fromCurrency = (
          readNonEmptyString(approval.payload['fromCurrency']) ??
          approval.currency ??
          'USD'
        ).toUpperCase();
        const toCurrency = (
          readNonEmptyString(approval.payload['toCurrency']) ??
          (fromCurrency === 'USD' ? 'EUR' : 'USD')
        ).toUpperCase();
        const amountCents =
          readPositiveNumber(approval.payload['amountCents']) ?? Math.max(1, approval.amountCents);
        const toAsset = mapCurrencyToArcAsset(toCurrency);
        const amountMinor = (BigInt(amountCents) * 100_000n).toString();
        const intentId = `wint_fx_${crypto.randomUUID().replace(/-/g, '').slice(0, 14)}`;
        const nonce = `fx_${approval.id}_${crypto.randomUUID().replace(/-/g, '').slice(0, 8)}`;

        const intent: CanonicalTransferIntent = {
          intentId,
          customerId: wallet.customerId,
          lane: 'customer_self_custody',
          actionKind: 'cross_chain_cctp_rebalance',
          family: 'stellar',
          network: stellarNetwork,
          walletAddress: wallet.stellarAddress,
          asset: 'USDC',
          assetDecimals: STELLAR_USDC_DECIMALS,
          recipientAddress: wallet.stellarAddress,
          beneficiaryId: 'self_arc_wallet',
          amountMinor,
          feeMinor: '0',
          displayCurrency: 'USD',
          displayAmountCents: amountCents,
          displayFeeCents: 0,
          nonce,
          expiresAt,
          createdAt: nowIso,
        };

        const prepared = await stellarAdapter.prepareCctpBurnSteps({
          account,
          intent,
          arcRecipientAddress: wallet.arcAddress,
        });
        const simulation = await stellarAdapter.simulateTransaction({ prepared });
        if (!simulation.ok) {
          throw new Error(simulation.error ?? 'Failed to simulate multicurrency conversion.');
        }

        const recipientDisplayName = toSafeCustomerLabel(
          resolvedLocale === 'es' ? `Tu cuenta en ${toCurrency}` : `${toCurrency} account`,
          resolvedLocale === 'es' ? 'Tu cuenta multimoneda' : 'Multicurrency account'
        );
        const sendFormatted = isolateLtr(
          formatCentsWithCode(amountCents, fromCurrency),
          resolvedLocale
        );
        const targetCurrencyIsolated = isolateLtr(toCurrency, resolvedLocale);
        const baseCardBody =
          resolvedLocale === 'es'
            ? `Confirma tu cambio de ${sendFormatted} a ${toCurrency} en tu cuenta Pasillo con tu huella o Face ID.`
            : `${approvalMsgs.fxHeading}: ${sendFormatted} -> ${targetCurrencyIsolated}. ${cardMsgs.fallbackCardBody}`;

        return stageIntentAndBuildCard({
          sessionKind: 'cctp_convert',
          recipientDisplayName,
          bankDisplayName: 'Pasillo',
          destinationCity: approvalMsgs.fxHeading,
          prepared,
          simulation,
          steps: prepared.steps,
          conversionMetadata: {
            fromAsset: 'USDC',
            toAsset,
            fromAmount: (amountCents / 100).toFixed(2),
            arcWalletAddress: wallet.arcAddress,
            chainId: wallet.arcNetwork === 'arc-mainnet' ? 5042 : 5042002,
          },
          cardTitle: cardMsgs.confirmFxHeader,
          baseCardBody,
          fields: [
            { label: cardMsgs.fieldSend, value: sendFormatted },
            { label: cardMsgs.fieldReceiveIn, value: targetCurrencyIsolated },
          ],
        });
      }

      if (kind === 'transfer') {
        const rawRecipientName =
          readNonEmptyString(approval.payload['recipientDisplayName']) ??
          readNonEmptyString(approval.payload['recipientName']) ??
          readNonEmptyString(approval.payload['counterparty']);
        const recipientDisplayName = toSafeCustomerLabel(
          rawRecipientName,
          cardMsgs.fallbackRecipient
        );
        const bankDisplayName = toSafeCustomerLabel(
          readNonEmptyString(approval.payload['bankDisplayName']) ??
            readNonEmptyString(approval.payload['bankName']),
          cardMsgs.fallbackBank
        );
        const destinationCity = toSafeCustomerLabel(
          readNonEmptyString(approval.payload['destinationCity']),
          cardMsgs.fallbackCity
        );
        const rawAddress =
          readNonEmptyString(approval.payload['recipientAddress']) ??
          readNonEmptyString(approval.payload['destinationAddress']);
        const recipientAddress =
          rawAddress && STELLAR_STRKEY_RE.test(rawAddress) ? rawAddress : treasuryAddress;

        const amountCents = Math.max(1, approval.amountCents);
        const displayFeeCents = Math.max(80, Math.round(amountCents * 0.004));
        const amountMinor = (BigInt(amountCents) * 100_000n).toString();
        const feeMinor = (BigInt(displayFeeCents) * 100_000n).toString();
        const displayCurrency: CustomerDisplayCurrency =
          approval.currency.trim().toUpperCase() === 'EUR' ? 'EUR' : 'USD';
        const intentId = `wint_tx_${crypto.randomUUID().replace(/-/g, '').slice(0, 14)}`;
        const nonce = `tx_${approval.id}_${crypto.randomUUID().replace(/-/g, '').slice(0, 8)}`;

        const intent: CanonicalTransferIntent = {
          intentId,
          customerId: wallet.customerId,
          lane: 'customer_self_custody',
          actionKind: 'fiat_remittance_payout',
          family: 'stellar',
          network: stellarNetwork,
          walletAddress: wallet.stellarAddress,
          asset: 'USDC',
          assetDecimals: STELLAR_USDC_DECIMALS,
          recipientAddress,
          beneficiaryId: toBeneficiaryId(
            readNonEmptyString(approval.payload['beneficiaryId']),
            recipientDisplayName
          ),
          amountMinor,
          feeMinor,
          displayCurrency,
          displayAmountCents: amountCents,
          displayFeeCents,
          nonce,
          expiresAt,
          createdAt: nowIso,
        };

        const prepared = await stellarAdapter.prepareTransaction({ account, intent });
        const simulation = await stellarAdapter.simulateTransaction({ prepared });
        if (!simulation.ok) {
          throw new Error(simulation.error ?? 'Failed to simulate transfer transaction.');
        }

        const amountFormatted = isolateLtr(
          formatCentsWithCode(amountCents, displayCurrency),
          resolvedLocale
        );
        const baseCardBody =
          resolvedLocale === 'es'
            ? `Confirma tu envío de ${amountFormatted} para ${recipientDisplayName} en ${bankDisplayName} con tu huella o Face ID.`
            : `${approvalMsgs.transferHeading}: ${amountFormatted} · ${recipientDisplayName} (${bankDisplayName}). ${cardMsgs.fallbackCardBody}`;

        return stageIntentAndBuildCard({
          sessionKind: 'transfer',
          recipientDisplayName,
          bankDisplayName,
          destinationCity,
          prepared,
          simulation,
          cardTitle: cardMsgs.confirmTransferHeader,
          baseCardBody,
          fields: [
            { label: cardMsgs.fieldRecipient, value: recipientDisplayName },
            { label: cardMsgs.fieldAmount, value: amountFormatted },
            { label: cardMsgs.fieldBank, value: bankDisplayName },
          ],
        });
      }

      if (kind === 'policy_update') {
        const dailyLimitCents =
          readPositiveNumber(approval.payload['dailyLimitCents']) ??
          Math.max(100, approval.amountCents);
        const singleTxLimitCents = readPositiveNumber(approval.payload['singleTxLimitCents']);
        const policyCurrency: CustomerDisplayCurrency =
          (readNonEmptyString(approval.payload['currency']) ?? approval.currency)
            .trim()
            .toUpperCase() === 'EUR'
            ? 'EUR'
            : 'USD';
        const spendingLimitStroops = (BigInt(dailyLimitCents) * 100_000n).toString();
        const intentId = `wint_pol_${crypto.randomUUID().replace(/-/g, '').slice(0, 14)}`;
        const nonce = `pol_${approval.id}_${crypto.randomUUID().replace(/-/g, '').slice(0, 8)}`;

        await hydrateAdapterPasskeyIfPresent(stellarAdapter, wallet);
        const step = await stellarAdapter.prepareSpendingLimitRule({
          account,
          spendingLimitStroops,
          periodLedgers: STELLAR_LEDGERS_PER_DAY,
          nonce,
          expiresAt,
          remainingDefaultAdminRules: 1,
          remainingActiveAdminSigners: 1,
        });

        const intent: CanonicalTransferIntent = {
          intentId,
          customerId: wallet.customerId,
          lane: 'customer_self_custody',
          actionKind: 'update_spending_policy',
          family: 'stellar',
          network: stellarNetwork,
          walletAddress: wallet.stellarAddress,
          asset: 'USDC',
          assetDecimals: STELLAR_USDC_DECIMALS,
          recipientAddress: wallet.stellarAddress,
          beneficiaryId: 'self_spending_policy',
          amountMinor: spendingLimitStroops,
          feeMinor: '0',
          displayCurrency: policyCurrency,
          displayAmountCents: dailyLimitCents,
          displayFeeCents: 0,
          nonce,
          expiresAt,
          createdAt: nowIso,
        };

        const { prepared, simulation, steps } = await buildStepBasedPreparedEnvelope({
          intent,
          steps: [step],
          warnings: riskWarnings,
          simulatedAt: nowIso,
        });

        const limitFormatted = isolateLtr(
          formatLocaleMoney(dailyLimitCents, policyCurrency, intlLocale),
          resolvedLocale
        );
        const summaryLine = formatTemplate(stellarMsgs.spendingLimitSummary, {
          limit: limitFormatted,
        });

        return stageIntentAndBuildCard({
          sessionKind: 'policy_update',
          recipientDisplayName: toSafeCustomerLabel(approvalMsgs.policyHeading, 'Spending limit'),
          bankDisplayName: 'Pasillo',
          destinationCity: cardMsgs.fallbackCity,
          prepared,
          simulation,
          steps,
          actionMetadata: {
            dailyLimitCents,
            ...(singleTxLimitCents !== undefined ? { singleTxLimitCents } : {}),
            spendingLimitStroops,
            periodLedgers: STELLAR_LEDGERS_PER_DAY,
            currency: policyCurrency,
          },
          cardTitle: approvalMsgs.policyHeading,
          baseCardBody: `${summaryLine} ${cardMsgs.fallbackCardBody}`,
          fields: [{ label: cardMsgs.fieldAmount, value: limitFormatted }],
        });
      }

      if (kind === 'guardian_update') {
        const isAddGuardian = approval.actionType === 'wallet.add_guardian';
        const guardianLabel = toSafeCustomerLabel(
          readNonEmptyString(approval.payload['guardianLabel']) ??
            readNonEmptyString(approval.payload['reason']),
          approvalMsgs.guardianHeading
        );
        const guardianId = readNonEmptyString(approval.payload['guardianId']);
        const guardianWaId = readNonEmptyString(approval.payload['guardianWaId']);
        const rawSignerKey = readNonEmptyString(approval.payload['signerKey']);
        const threshold = readPositiveNumber(approval.payload['threshold']) ?? 1;
        const weight = readPositiveNumber(approval.payload['weight']) ?? 1;
        const intentId = `wint_grd_${crypto.randomUUID().replace(/-/g, '').slice(0, 14)}`;
        const nonce = `grd_${approval.id}_${crypto.randomUUID().replace(/-/g, '').slice(0, 8)}`;

        const preparedSteps: PreparedSorobanStep[] = [];
        if (isAddGuardian && rawSignerKey && STELLAR_STRKEY_RE.test(rawSignerKey)) {
          const guardianStep = await stellarAdapter.prepareGuardianRule({
            account,
            guardianSigners: [{ kind: 'delegated', address: rawSignerKey }],
            threshold,
            name: guardianLabel.slice(0, 64),
            nonce,
            expiresAt,
            remainingDefaultAdminRules: 1,
            remainingActiveAdminSigners: 1,
          });
          preparedSteps.push(guardianStep);
        }

        const actionKind: FinancialActionKind = isAddGuardian
          ? 'manage_signers'
          : 'initiate_recovery';
        const intent: CanonicalTransferIntent = {
          intentId,
          customerId: wallet.customerId,
          lane: 'customer_self_custody',
          actionKind,
          family: 'stellar',
          network: stellarNetwork,
          walletAddress: wallet.stellarAddress,
          asset: 'USDC',
          assetDecimals: STELLAR_USDC_DECIMALS,
          recipientAddress:
            rawSignerKey && STELLAR_STRKEY_RE.test(rawSignerKey)
              ? rawSignerKey
              : wallet.stellarAddress,
          beneficiaryId: toBeneficiaryId(guardianId, guardianLabel),
          amountMinor: '0',
          feeMinor: '0',
          displayCurrency: 'USD',
          displayAmountCents: 0,
          displayFeeCents: 0,
          nonce,
          expiresAt,
          createdAt: nowIso,
        };

        const { prepared, simulation, steps } = await buildStepBasedPreparedEnvelope({
          intent,
          steps: preparedSteps,
          warnings: riskWarnings,
          simulatedAt: nowIso,
        });

        const baseCardBody = isAddGuardian
          ? `${formatTemplate(stellarMsgs.guardianAddedSummary, { name: guardianLabel })} ${cardMsgs.fallbackCardBody}`
          : `${approvalMsgs.guardianHeading}: ${guardianLabel}. ${cardMsgs.fallbackCardBody}`;

        return stageIntentAndBuildCard({
          sessionKind: 'guardian_update',
          recipientDisplayName: guardianLabel,
          bankDisplayName: 'Pasillo',
          destinationCity: cardMsgs.fallbackCity,
          prepared,
          simulation,
          steps,
          actionMetadata: {
            ...(guardianId ? { guardianId } : {}),
            guardianLabel,
            ...(guardianWaId ? { guardianWaId } : {}),
            ...(rawSignerKey ? { signerKey: rawSignerKey } : {}),
            policyType: threshold > 1 ? 'weighted' : 'threshold',
            threshold,
            weight,
            status: isAddGuardian ? 'active' : 'recovery_pending',
            ...(readNonEmptyString(approval.payload['reason'])
              ? { reason: readNonEmptyString(approval.payload['reason']) }
              : {}),
            ...(readPositiveNumber(approval.payload['timelockSeconds'])
              ? { timelockSeconds: readPositiveNumber(approval.payload['timelockSeconds']) }
              : {}),
          },
          cardTitle: approvalMsgs.guardianHeading,
          baseCardBody,
          fields: [{ label: cardMsgs.fieldRecipient, value: guardianLabel }],
        });
      }

      if (kind === 'yield_deposit' || kind === 'yield_withdraw') {
        const isDeposit = kind === 'yield_deposit';
        const rawVaultRef =
          readNonEmptyString(approval.payload['vaultAddress']) ??
          readNonEmptyString(approval.payload['vaultId']) ??
          readNonEmptyString(approval.payload['protocol']) ??
          '';
        const vault =
          (rawVaultRef ? getStellarYieldVault(stellarNetwork, rawVaultRef) : undefined) ??
          listStellarYieldVaults(stellarNetwork)[0];
        if (!vault) {
          throw new Error(`No pinned Stellar savings vault available for ${stellarNetwork}.`);
        }

        const amountCents =
          readPositiveNumber(approval.payload['amountCents']) ??
          Math.max(100, approval.amountCents);
        const amountStroops = (BigInt(amountCents) * 100_000n).toString();
        const intentId = `wint_yld_${crypto.randomUUID().replace(/-/g, '').slice(0, 14)}`;
        const nonce = `yld_${approval.id}_${crypto.randomUUID().replace(/-/g, '').slice(0, 8)}`;

        const vaultStep = await stellarAdapter.prepareYieldVaultStep({
          account,
          vaultAddress: vault.contractId,
          action: isDeposit ? 'deposit' : 'withdraw',
          amountStroops,
          nonce,
          expiresAt,
        });

        const intent: CanonicalTransferIntent = {
          intentId,
          customerId: wallet.customerId,
          lane: 'customer_self_custody',
          actionKind: isDeposit ? 'yield_deposit' : 'yield_withdraw',
          family: 'stellar',
          network: stellarNetwork,
          walletAddress: wallet.stellarAddress,
          asset: vault.asset,
          assetDecimals: STELLAR_USDC_DECIMALS,
          recipientAddress: vault.contractId,
          beneficiaryId: toBeneficiaryId(vault.id, vault.name),
          amountMinor: amountStroops,
          feeMinor: '0',
          displayCurrency: 'USD',
          displayAmountCents: amountCents,
          displayFeeCents: 0,
          nonce,
          expiresAt,
          createdAt: nowIso,
        };

        const { prepared, simulation, steps } = await buildStepBasedPreparedEnvelope({
          intent,
          steps: [vaultStep],
          warnings: riskWarnings,
          simulatedAt: nowIso,
        });

        const vaultDisplayName = toSafeCustomerLabel(vault.name, 'Savings Vault');
        const amountFormatted = isolateLtr(
          formatLocaleMoney(amountCents, 'USD', intlLocale),
          resolvedLocale
        );
        const apyLabel = isolateLtr(`${(vault.apyBpsEstimate / 100).toFixed(2)}%`, resolvedLocale);
        const baseCardBody = `${formatTemplate(stellarMsgs.savingsSummary, {
          vault: vaultDisplayName,
          amount: amountFormatted,
          apy: apyLabel,
        })} ${cardMsgs.fallbackCardBody}`;

        return stageIntentAndBuildCard({
          sessionKind: kind,
          recipientDisplayName: vaultDisplayName,
          bankDisplayName: toSafeCustomerLabel(vault.protocol, 'Pasillo Savings'),
          destinationCity: cardMsgs.fallbackCity,
          prepared,
          simulation,
          steps,
          actionMetadata: {
            vaultId: vault.id,
            vaultAddress: vault.contractId,
            protocol: vault.protocol,
            assetCode: vault.asset,
            amountStroops,
            amountCents,
            apyBps: vault.apyBpsEstimate,
          },
          cardTitle: approvalMsgs.yieldHeading,
          baseCardBody,
          fields: [
            { label: cardMsgs.fieldAmount, value: amountFormatted },
            { label: cardMsgs.fieldBank, value: vaultDisplayName },
          ],
        });
      }

      if (kind === 'claimable_link') {
        const amountCents =
          readPositiveNumber(approval.payload['amountCents']) ??
          Math.max(100, approval.amountCents);
        const displayCurrency: CustomerDisplayCurrency =
          (readNonEmptyString(approval.payload['currency']) ?? approval.currency)
            .trim()
            .toUpperCase() === 'EUR'
            ? 'EUR'
            : 'USD';
        const recipientDisplayName = toSafeCustomerLabel(
          readNonEmptyString(approval.payload['recipientName']) ??
            readNonEmptyString(approval.payload['recipientHint']) ??
            readNonEmptyString(approval.payload['payerName']) ??
            readNonEmptyString(approval.payload['payerWaId']),
          cardMsgs.fallbackRecipient
        );
        const paymentLinkId =
          readNonEmptyString(approval.payload['paymentLinkId']) ??
          readNonEmptyString(approval.payload['requestId']);
        const linkKind =
          approval.actionType === 'wallet.payment_request' ||
          readNonEmptyString(approval.payload['kind']) === 'payment_request'
            ? 'payment_request'
            : 'claimable_link';
        const amountMinor = (BigInt(amountCents) * 100_000n).toString();
        const intentId = `wint_lnk_${crypto.randomUUID().replace(/-/g, '').slice(0, 14)}`;
        const nonce = `lnk_${approval.id}_${crypto.randomUUID().replace(/-/g, '').slice(0, 8)}`;

        const linkTargetAddress =
          linkKind === 'payment_request'
            ? wallet.stellarAddress
            : defaultTreasuryAddress?.trim() || wallet.stellarAddress;

        const intent: CanonicalTransferIntent = {
          intentId,
          customerId: wallet.customerId,
          lane: 'customer_self_custody',
          actionKind: 'claimable_payment_link',
          family: 'stellar',
          network: stellarNetwork,
          walletAddress: wallet.stellarAddress,
          asset: 'USDC',
          assetDecimals: STELLAR_USDC_DECIMALS,
          recipientAddress: linkTargetAddress,
          beneficiaryId: toBeneficiaryId(paymentLinkId, recipientDisplayName),
          amountMinor,
          feeMinor: '0',
          displayCurrency,
          displayAmountCents: amountCents,
          displayFeeCents: 0,
          nonce,
          expiresAt,
          createdAt: nowIso,
        };

        const prepared = await stellarAdapter.prepareTransaction({ account, intent });
        const simulation = await stellarAdapter.simulateTransaction({ prepared });
        if (!simulation.ok) {
          throw new Error(simulation.error ?? 'Failed to simulate claimable payment link.');
        }

        const amountFormatted = isolateLtr(
          formatLocaleMoney(amountCents, displayCurrency, intlLocale),
          resolvedLocale
        );

        return stageIntentAndBuildCard({
          sessionKind: 'claimable_link',
          recipientDisplayName,
          bankDisplayName: 'Pasillo',
          destinationCity: cardMsgs.fallbackCity,
          prepared,
          simulation,
          actionMetadata: {
            ...(paymentLinkId ? { claimId: paymentLinkId, linkId: paymentLinkId } : {}),
            kind: linkKind,
            recipientHint: recipientDisplayName,
            assetCode: displayCurrency === 'EUR' ? 'EURC' : 'USDC',
            amountCents,
            currency: displayCurrency,
            ...(readNonEmptyString(approval.payload['expiresAt'])
              ? { expiresAt: readNonEmptyString(approval.payload['expiresAt']) }
              : {}),
          },
          cardTitle: approvalMsgs.claimLinkHeading,
          baseCardBody: `${approvalMsgs.claimLinkHeading}: ${amountFormatted} · ${recipientDisplayName}. ${cardMsgs.fallbackCardBody}`,
          fields: [
            { label: cardMsgs.fieldRecipient, value: recipientDisplayName },
            { label: cardMsgs.fieldAmount, value: amountFormatted },
          ],
        });
      }

      const amountCents =
        readPositiveNumber(approval.payload['amountCents']) ?? Math.max(100, approval.amountCents);
      const displayCurrency: CustomerDisplayCurrency =
        (readNonEmptyString(approval.payload['currency']) ?? approval.currency)
          .trim()
          .toUpperCase() === 'EUR'
          ? 'EUR'
          : 'USD';
      const anchorDomain = readNonEmptyString(approval.payload['anchorDomain']) ?? 'Pasillo';
      const safeAnchorLabel = toSafeCustomerLabel(anchorDomain, cardMsgs.fallbackBank);
      const destinationCity = toSafeCustomerLabel(
        readNonEmptyString(approval.payload['destinationCity']),
        cardMsgs.fallbackCity
      );
      const anchorSessionId = readNonEmptyString(approval.payload['anchorSessionId']);
      const anchorKind = readNonEmptyString(approval.payload['kind']) ?? 'withdraw';
      const amountMinor = (BigInt(amountCents) * 100_000n).toString();
      const intentId = `wint_anc_${crypto.randomUUID().replace(/-/g, '').slice(0, 14)}`;
      const nonce = `anc_${approval.id}_${crypto.randomUUID().replace(/-/g, '').slice(0, 8)}`;

      const intent: CanonicalTransferIntent = {
        intentId,
        customerId: wallet.customerId,
        lane: 'customer_self_custody',
        actionKind: 'anchor_cashout',
        family: 'stellar',
        network: stellarNetwork,
        walletAddress: wallet.stellarAddress,
        asset: 'USDC',
        assetDecimals: STELLAR_USDC_DECIMALS,
        recipientAddress: treasuryAddress,
        beneficiaryId: toBeneficiaryId(anchorSessionId, safeAnchorLabel),
        amountMinor,
        feeMinor: '0',
        displayCurrency,
        displayAmountCents: amountCents,
        displayFeeCents: 0,
        nonce,
        expiresAt,
        createdAt: nowIso,
      };

      const prepared = await stellarAdapter.prepareTransaction({ account, intent });
      const simulation = await stellarAdapter.simulateTransaction({ prepared });
      if (!simulation.ok) {
        throw new Error(simulation.error ?? 'Failed to simulate anchor cash-out.');
      }

      const amountFormatted = isolateLtr(
        formatLocaleMoney(amountCents, displayCurrency, intlLocale),
        resolvedLocale
      );

      return stageIntentAndBuildCard({
        sessionKind: 'anchor_cashout',
        recipientDisplayName: safeAnchorLabel,
        bankDisplayName: safeAnchorLabel,
        destinationCity,
        prepared,
        simulation,
        actionMetadata: {
          ...(anchorSessionId ? { anchorSessionId } : {}),
          anchorDomain,
          kind: anchorKind,
          assetCode: displayCurrency,
          amountCents,
          amount: (amountCents / 100).toFixed(2),
          destinationCity,
        },
        cardTitle: approvalMsgs.anchorHeading,
        baseCardBody: `${formatTemplate(stellarMsgs.anchorReadySummary, { anchor: safeAnchorLabel })} ${cardMsgs.fallbackCardBody}`,
        fields: [
          { label: cardMsgs.fieldAmount, value: amountFormatted },
          { label: cardMsgs.fieldBank, value: safeAnchorLabel },
        ],
      });
    },
  };
}

export function createPasilloWalletPortfolioProvider(
  input: Pick<
    CreatePasilloWiringInput,
    'store' | 'stellarAdapter' | 'liveRpc' | 'arcRpcUrl' | 'goldskyEdgeApiKey' | 'fetchImpl' | 'now'
  >
): (query: {
  readonly workspaceId: string;
  readonly actorId: string;
  readonly customerId?: string;
}) => Promise<WalletPortfolioSummary | null> {
  const { store, stellarAdapter, liveRpc, arcRpcUrl, goldskyEdgeApiKey, fetchImpl, now } = input;

  return async ({ actorId, customerId }) => {
    const primaryKey = customerId ?? actorId;
    const wallet =
      (await store.getCustomerWallet(primaryKey)) ??
      (await store.getCustomerWalletByWhatsApp(primaryKey)) ??
      (customerId && customerId !== actorId
        ? ((await store.getCustomerWallet(actorId)) ??
          (await store.getCustomerWalletByWhatsApp(actorId)))
        : null);

    if (!wallet) return null;

    const stellarNetwork = resolveStellarNetwork(wallet.stellarNetwork);
    let usdRawAmount = liveRpc ? '0' : DEFAULT_DETERMINISTIC_USD_MINOR;
    let usdDisplayCents = liveRpc ? 0 : DEFAULT_DETERMINISTIC_USD_CENTS;

    if (STELLAR_STRKEY_RE.test(wallet.stellarAddress)) {
      try {
        const balances = await stellarAdapter.getBalances({
          account: buildStellarAccountRecord(wallet),
        });
        const usdc = balances.find((item) => item.asset === 'USDC');
        if (usdc) {
          usdRawAmount = usdc.rawAmount;
          usdDisplayCents = Math.max(0, usdc.displayAmountCents);
        }
      } catch {
        if (!liveRpc) {
          usdRawAmount = DEFAULT_DETERMINISTIC_USD_MINOR;
          usdDisplayCents = DEFAULT_DETERMINISTIC_USD_CENTS;
        }
      }
    }

    const holdingsByKey = new Map<string, ForeignCurrencyHolding>();
    holdingsByKey.set(`${stellarNetwork}:USDC`, {
      currencyCode: 'USD',
      tokenSymbol: 'USDC',
      network: stellarNetwork,
      decimals: STELLAR_USDC_DECIMALS,
      rawAmount: usdRawAmount,
      displayAmount: (usdDisplayCents / 100).toFixed(2),
      usdEquivalentCents: usdDisplayCents,
      synthetic: false,
    });

    for (const rawEntry of wallet.holdings) {
      const parsed = parsePersistedHolding(rawEntry);
      if (parsed) {
        holdingsByKey.set(`${parsed.network}:${parsed.tokenSymbol}`, parsed);
      }
    }

    if (liveRpc && (arcRpcUrl || goldskyEdgeApiKey) && EVM_ADDRESS_RE.test(wallet.arcAddress)) {
      const arcNetwork = resolveArcNetwork(wallet.arcNetwork);
      const arcChainId: ArcChainId = arcNetwork === 'arc-mainnet' ? 5042 : 5042002;
      const registry = getCanonicalArcRegistry(arcChainId, now);
      const arcAssets = registry.assetList.filter((asset) => asset.currency !== 'BTC');

      const liveBalances = await readArcMulticurrencyBalances({
        network: arcNetwork,
        ownerAddress: `0x${wallet.arcAddress.slice(2)}`,
        assets: arcAssets.map((asset) => ({
          symbol: asset.symbol,
          address: asset.address,
          decimals: asset.decimals,
        })),
        rpcUrl: arcRpcUrl,
        goldskyEdgeApiKey,
        fetchImpl,
      }).catch(() => []);

      const liveNonZeroSymbols = new Set<string>();
      for (const live of liveBalances) {
        if (BigInt(live.rawAmount) > 0n) {
          liveNonZeroSymbols.add(live.symbol);
        }
      }

      let offchainConvertedArcUsdCents = 0;
      for (const holding of holdingsByKey.values()) {
        if (
          holding.network === arcNetwork &&
          holding.currencyCode !== 'USD' &&
          BigInt(holding.rawAmount) > 0n &&
          !liveNonZeroSymbols.has(holding.tokenSymbol)
        ) {
          offchainConvertedArcUsdCents += holding.usdEquivalentCents;
        }
      }

      for (const live of liveBalances) {
        const rawBig = BigInt(live.rawAmount);
        if (rawBig <= 0n) continue;
        const assetMeta = registry.assets[live.symbol];
        if (!assetMeta) continue;

        let effectiveRaw = rawBig;
        if (live.symbol === 'USDC' && offchainConvertedArcUsdCents > 0) {
          const deductionScale = live.decimals >= 2 ? 10n ** BigInt(live.decimals - 2) : 1n;
          const deductionRaw = BigInt(offchainConvertedArcUsdCents) * deductionScale;
          effectiveRaw = rawBig > deductionRaw ? rawBig - deductionRaw : 0n;
        }
        if (effectiveRaw <= 0n) continue;

        const divisor = 10n ** BigInt(live.decimals);
        const wholePart = effectiveRaw / divisor;
        const fracPart = (effectiveRaw % divisor)
          .toString()
          .padStart(live.decimals, '0')
          .slice(0, 2);
        const effectiveFormatted =
          effectiveRaw === rawBig ? live.formattedAmount : `${wholePart.toString()}.${fracPart}`;

        const usdRate =
          assetMeta.referenceUsdPrice ?? CURRENCY_USD_REFERENCE_RATES[assetMeta.currency] ?? 1;
        const numericAmount = Number.parseFloat(effectiveFormatted);
        const usdEquivalentCents = Number.isFinite(numericAmount)
          ? Math.max(0, Math.round(numericAmount * usdRate * 100))
          : 0;
        holdingsByKey.set(`${arcNetwork}:${live.symbol}`, {
          currencyCode: assetMeta.currency,
          tokenSymbol: live.symbol,
          network: arcNetwork,
          decimals: live.decimals,
          rawAmount: effectiveRaw.toString(),
          displayAmount: effectiveFormatted,
          usdEquivalentCents,
          synthetic: false,
        });
      }
    }

    const portfolio = summarizeUnifiedMulticurrencyPortfolio(
      wallet.customerId,
      Array.from(holdingsByKey.values()),
      now()
    );

    const yieldPositions = await store.listYieldPositions(wallet.customerId).catch(() => []);
    let savingsUsdCents = 0;
    for (const pos of yieldPositions) {
      if (pos.usdEquivalentCents > 0) {
        savingsUsdCents += pos.usdEquivalentCents;
      }
    }

    const balances = portfolio.balances.map((entry) => ({
      currency: entry.currencyCode,
      formattedAmount: formatCurrencyDisplayAmount(entry.currencyCode, entry.displayAmount),
    }));
    if (savingsUsdCents > 0) {
      balances.push({
        currency: 'USD (Savings)',
        formattedAmount: formatCurrencyDisplayAmount('USD', (savingsUsdCents / 100).toFixed(2)),
      });
    }

    const isMainnetStellar = stellarNetwork === 'stellar-mainnet';
    const isMainnetArc = wallet.arcNetwork === 'arc-mainnet';
    const stellarExplorerBase = isMainnetStellar
      ? 'https://stellar.expert/explorer/public/contract/'
      : 'https://stellar.expert/explorer/testnet/contract/';
    const arcExplorerBase = isMainnetArc
      ? 'https://arcscan.app/address/'
      : 'https://testnet.arcscan.app/address/';
    const usdcContractAddress = isMainnetStellar
      ? STELLAR_PINNED_CONTRACTS.mainnet.usdcSac
      : STELLAR_PINNED_CONTRACTS.testnet.usdcSac;

    return {
      totalDisplayUsdCents: portfolio.totalUsdEquivalentCents + savingsUsdCents,
      balances,
      wallet: {
        customerId: wallet.customerId,
        displayName: wallet.displayName,
        stellarAddress: wallet.stellarAddress,
        stellarNetwork: wallet.stellarNetwork,
        stellarDeployed: wallet.stellarDeployed,
        stellarExplorerUrl: `${stellarExplorerBase}${wallet.stellarAddress}`,
        arcAddress: wallet.arcAddress,
        arcNetwork: wallet.arcNetwork,
        arcDeployed: wallet.arcDeployed,
        arcExplorerUrl: `${arcExplorerBase}${wallet.arcAddress}`,
        usdcContractAddress,
      },
    };
  };
}
