import { LimitFailure } from './approval/limits';
import { permissionHash } from '@stellar-whatsapp/intelligence';
import { accountRuleNonce } from './approval/account-rule';
import { savingsTerms } from './savings';
import { matchesSavingsApproval } from './approval/savings';
import { parseStoredApprovalSession } from './approval/routes';
import { walletOnNetwork } from './chain-config';
import { quotedCurrency, swapNonce, walletSwapTerms, type WalletSwapTerms } from './fx/quote';
import { readApprovalToken, approvalCardCopy } from './approval/finality';
import { walletIdentity } from './wallet/identity';
import { readAnchorWithdrawal } from './ramp/settlement';
import { resolveWalletPayment, findWalletByPhone } from './wallet/payment';
import { splitCard } from './wallet/split-copy';
import {
  type CustomerWalletRecord,
  type HarnessStore,
  type PendingApprovalRecord,
} from '@stellar-whatsapp/db';
import {
  detectMessageLocale,
  formatLocaleMoney,
  formatQuoteAmount,
  formatTemplate,
  getMessages,
  isolateLtr,
  LOCALE_CATALOG,
  resolveLanguageCode,
} from '@stellar-whatsapp/i18n';
import {
  readWalletBalanceContext,
  requireAvailableBalances,
  splitIn,
  type WalletPortfolioSummary,
} from '@stellar-whatsapp/intelligence';
import { buildStellarAccountRecord, resolveLiveCustomerBalances } from './balances';
import {
  type CanonicalTransferIntent,
  computeIntentHash,
  type PreparedTransaction,
} from '@stellar-whatsapp/wallet-core';
import {
  anchorDisplayName,
  getStellarYieldVault,
  type PreparedSorobanStep,
  STELLAR_LEDGERS_PER_DAY,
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
  readonly stellarNetwork?: StellarNetwork;
  readonly savingsVaults?: string;
  readonly sorobanRpcUrl?: string;
  readonly store: HarnessStore;
  readonly approvalService: PasilloServiceFetcher;
  readonly resolveSwapQuote?: (input: {
    wallet: CustomerWalletRecord;
    approval: PendingApprovalRecord;
  }) => Promise<WalletSwapTerms>;
  readonly approvalPublicUrl?: string;
  readonly stellarAdapter: StellarWalletAdapter;
  readonly arcRpcUrl?: string;
  readonly goldskyEdgeApiKey?: string;
  readonly liveRpc?: boolean;
  readonly claimEscrowAddress?: string;
  readonly secret?: string;
  /** What to say, and in which language, to someone who already has a seat at a table. */
  readonly tableGreeting?: (message: {
    phone: string;
    text: string;
    locale?: string;
  }) => Promise<{ words: string; locale: string } | null | undefined>;
  readonly fetchImpl?: typeof fetch;
  readonly now: () => Date;
}

const STELLAR_STRKEY_RE = /^[GC][A-Z2-7]{55}$/;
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

type PasilloApprovalKind =
  | 'fx_convert'
  | 'transfer'
  | 'payment_request'
  | 'claimable_link'
  | 'session_delegation'
  | 'policy_update'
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

const REFERRAL_CODE_RE = /\b((?:INV|FLX|PAS|REF)-[A-Z0-9]{4,16})\b/i;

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
    approval.actionType === 'wallet.pay_request' ||
    approval.actionType === 'wallet.pay_charge' ||
    approval.actionType === 'wallet.merchant_refund' ||
    payloadKind === 'remittance_send_usd' ||
    payloadKind === 'whatsapp_stellar_transfer'
  ) {
    return 'transfer';
  }
  if (
    approval.actionType === 'wallet.claimable_payment_link' ||
    approval.actionType === 'wallet.payment_request' ||
    approval.actionType === 'wallet.split_bill'
  ) {
    return 'claimable_link';
  }
  if (approval.actionType === 'wallet.session_delegation') return 'session_delegation';
  if (approval.actionType === 'wallet.update_spending_policy') {
    return 'policy_update';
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
  if (!wallet.passkeyCredentialId || !wallet.passkeyPublicKeySpki || !wallet.passkeyRpId) {
    return;
  }
  try {
    await stellarAdapter.hydratePasskey(wallet.stellarAddress, {
      credentialId: wallet.passkeyCredentialId,
      publicKeySpkiBase64Url: wallet.passkeyPublicKeySpki,
      rpId: wallet.passkeyRpId,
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
}): Promise<{
  readonly prepared: PreparedTransaction;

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
  return { prepared, steps: boundSteps };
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
      const response = await transport(
        new Request(targetUrl, {
          method,
          headers: req.headers,
          redirect: 'manual',
          ...(body !== undefined ? { body } : {}),
        })
      );
      if (response.status >= 300 && response.status < 400)
        return Response.json({ ok: false, code: 'SERVICE_REDIRECT_REFUSED' }, { status: 502 });
      return response;
    },
  };
}

export function createPasilloChannelHooks(input: CreatePasilloWiringInput): PasilloChannelHooks {
  const { store, approvalService, approvalPublicUrl, stellarAdapter, now } = input;

  return {
    async ensureCustomerOnboarded({ externalUserId, displayName, messageText, locale }) {
      const wallet = await findWalletByPhone(store, externalUserId);
      if (wallet) {
        if (!walletOnNetwork(wallet, input.stellarNetwork))
          throw new Error('WALLET_NETWORK_MISMATCH');
        return {
          kind: 'ready',
          workspaceId: wallet.workspaceId,
          userId: wallet.customerId,
          customerId: wallet.customerId,
          ...(wallet.locale ? { locale: wallet.locale } : {}),
        };
      }

      const table = await input.tableGreeting?.({
        phone: externalUserId,
        text: messageText,
        locale,
      });
      const resolvedLocale = resolveLanguageCode(
        table?.locale ?? locale ?? detectMessageLocale(messageText, 'es'),
        'es'
      );
      const waMsgs = {
        ...getMessages(resolvedLocale, 'es').whatsapp,
        ...(table && { onboardingText: table.words, onboardingCardBody: table.words }),
      };
      const { customerId, workspaceId } = await walletIdentity(externalUserId);
      const referralCode = extractReferralCodeFromMessage(messageText);
      if (referralCode) {
        const claimed = await store.claimReferral(referralCode, customerId).catch(() => null);
        if (claimed) {
          await store
            .recordAuditEvent({
              workspaceId,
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

      async function invite(): Promise<OutboundChannelReply> {
        const res = await postApprovalJson(approvalService, '/v1/onboarding/sessions', {
          customerId,
          workspaceId,
          whatsappUserId: externalUserId,
          displayName: safeName,
          locale: resolvedLocale,
        });

        const rawOnboardingUrl = res.ok
          ? readNonEmptyString(res.data?.['onboardingUrl'])
          : undefined;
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

        return {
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
      }

      return { kind: 'needs_onboarding', invite };
    },

    async mintPasskeyApprovalCard({
      approval,
      customerId,
      threadId,
      locale,
    }): Promise<MintedApprovalIntent | null> {
      if (approval.actionType === 'wallet.add_guardian') return null;
      const kind = classifyApprovalKind(approval);
      if (approval.status !== 'pending' || approval.expiresAt <= now().toISOString()) return null;

      const wallet = await store.getCustomerWallet(customerId);
      if (
        !wallet ||
        !walletOnNetwork(wallet, input.stellarNetwork) ||
        wallet.workspaceId !== approval.workspaceId ||
        wallet.customerId !== approval.createdByUserId ||
        !wallet.stellarDeployed ||
        !STELLAR_STRKEY_RE.test(wallet.stellarAddress)
      ) {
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

      function fxCardDetails(terms: WalletSwapTerms) {
        const { toCurrency } = terms;
        const amountCents = approval.amountCents;
        const sendFormatted = isolateLtr(formatCentsWithCode(amountCents, 'USD'), resolvedLocale);
        const targetCurrencyIsolated = isolateLtr(
          formatQuoteAmount(terms.toAmount, resolvedLocale) + ' ' + quotedCurrency(terms),
          resolvedLocale
        );
        const minimum = isolateLtr(
          formatQuoteAmount(terms.minReceiveAmount, resolvedLocale) + ' ' + toCurrency,
          resolvedLocale
        );
        const fee = isolateLtr(
          formatQuoteAmount(terms.feeAmount, resolvedLocale) + ' USD',
          resolvedLocale
        );
        const text = {
          es: 'Mínimo ' + minimum + ' · Comisión ' + fee,
          en: 'Minimum ' + minimum + ' · Fee ' + fee,
          pt: 'Mínimo ' + minimum + ' · Tarifa ' + fee,
          ar: 'الحد الأدنى ' + minimum + ' · الرسوم ' + fee,
        };
        const baseCardBody =
          sendFormatted +
          ' → ' +
          targetCurrencyIsolated +
          '\n' +
          text[resolvedLocale] +
          '\n' +
          cardMsgs.fallbackCardBody;

        return {
          cardTitle: cardMsgs.confirmFxHeader,
          baseCardBody,
          fields: [
            { label: cardMsgs.fieldSend, value: sendFormatted },
            { label: cardMsgs.fieldReceiveIn, value: targetCurrencyIsolated },
          ],
        };
      }

      function savingsCardDetails(vault: string, amountCents: number) {
        const deposit = kind === 'yield_deposit';
        const amount = isolateLtr(
          formatLocaleMoney(amountCents, 'USD', intlLocale),
          resolvedLocale
        );
        const summary = formatTemplate(
          deposit ? stellarMsgs.savingsSummary : stellarMsgs.savingsWithdrawalSummary,
          { vault, amount }
        );
        return {
          cardTitle: deposit ? approvalMsgs.yieldHeading : approvalMsgs.yieldWithdrawHeading,
          baseCardBody: summary + ' ' + cardMsgs.fallbackCardBody,
          fields: [
            { label: cardMsgs.fieldAmount, value: amount },
            { label: cardMsgs.fieldBank, value: vault },
          ],
        };
      }

      const existing = await store.getWalletApprovalForRequest(customerId, approval.id);
      if (existing) {
        const token = await readApprovalToken(input.secret, existing, now());
        if (!token || existing.workspaceId !== approval.workspaceId || !approvalPublicUrl)
          return null;
        const approvalUrl =
          approvalPublicUrl.replace(/\/+$/, '') +
          '/approve/' +
          encodeURIComponent(existing.intentId) +
          '?token=' +
          encodeURIComponent(token);
        if (kind === 'fx_convert') {
          const saved = walletSwapTerms.safeParse(existing.prepared['conversionMetadata']);
          if (
            !saved.success ||
            existing.sessionKind !== 'cctp_convert' ||
            Date.parse(saved.data.expiresAt) <= now().getTime()
          )
            return null;
        }
        let copy = existing.prepared['cardCopy'];
        if (kind === 'yield_deposit' || kind === 'yield_withdraw') {
          const parsed = parseStoredApprovalSession(existing);
          if (
            !parsed ||
            existing.sessionKind !== kind ||
            parsed.prepared.intent.displayAmountCents !== approval.amountCents ||
            !(await matchesSavingsApproval(wallet, parsed.prepared, parsed.steps, input))
          )
            return null;
          const vault = getStellarYieldVault(
            wallet.stellarNetwork,
            parsed.prepared.intent.recipientAddress
          );
          if (!vault || vault.name !== existing.recipientDisplayName) return null;
          const details = savingsCardDetails(vault.name, approval.amountCents);
          copy = {
            title: details.cardTitle,
            body: appendWarningsToCardBody(
              details.baseCardBody,
              approvalMsgs.riskWarningTitle,
              riskWarnings
            ),
            fields: details.fields,
          };
        }
        const savedCopy = approvalCardCopy.safeParse(copy);
        if (savedCopy.success) {
          return {
            intentId: existing.intentId,
            approvalUrl,
            token,
            expiresAt: existing.expiresAt,
            card: {
              locale: resolvedLocale,
              ...savedCopy.data,
              severity: riskLevel === 'high' ? 'danger' : 'warning',
              actions: [{ kind: 'url', label: cardMsgs.confirmButton, url: approvalUrl }],
            },
          };
        }
        const name = toSafeCustomerLabel(
          existing.recipientDisplayName,
          cardMsgs.confirmActionHeader
        );
        const amount =
          approval.amountCents > 0
            ? ' · ' + formatLocaleMoney(approval.amountCents, approval.currency, intlLocale)
            : '';
        return {
          intentId: existing.intentId,
          approvalUrl,
          token,
          expiresAt: existing.expiresAt,
          card: {
            locale: resolvedLocale,
            title: cardMsgs.confirmActionHeader,
            severity: 'warning',
            fields: [],
            body: name + amount + '. ' + cardMsgs.fallbackCardBody,
            actions: [{ kind: 'url', label: cardMsgs.confirmButton, url: approvalUrl }],
          },
        };
      }
      if (kind === 'other') return null;
      const stellarNetwork = wallet.stellarNetwork;
      const account = buildStellarAccountRecord(wallet, stellarNetwork);
      const nowDate = now();
      const nowIso = nowDate.toISOString();
      const expiresAt = new Date(
        Math.min(Date.parse(approval.expiresAt), nowDate.getTime() + 300_000)
      ).toISOString();

      async function stageIntentAndBuildCard(stageInput: {
        readonly sessionKind: Exclude<PasilloApprovalKind, 'fx_convert' | 'other'> | 'cctp_convert';
        readonly recipientDisplayName: string;
        readonly bankDisplayName: string;
        readonly destinationCity: string;
        readonly prepared: PreparedTransaction;

        readonly steps?: readonly PreparedSorobanStep[];
        readonly conversionMetadata?: Record<string, unknown>;
        readonly actionMetadata?: Record<string, unknown>;
        readonly cardTitle: string;
        readonly baseCardBody: string;
        readonly fields: readonly ChannelCardField[];
      }): Promise<MintedApprovalIntent> {
        const cardBody = appendWarningsToCardBody(
          stageInput.baseCardBody,
          approvalMsgs.riskWarningTitle,
          riskWarnings
        );
        const actionLabel = cardMsgs.confirmButton;
        const fieldText = stageInput.fields.map((f) => `${f.label} ${f.value}`).join(' ');
        assertFiatCustomerCopy(`${stageInput.cardTitle} ${cardBody} ${fieldText} ${actionLabel}`);

        const stageRes = await postApprovalJson(approvalService, '/v1/approvals/intents', {
          cardCopy: { title: stageInput.cardTitle, body: cardBody, fields: stageInput.fields },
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
          LimitFailure.check(stageRes.data?.['code']);
          if (stageRes.data?.['code'] === 'DELEGATION_UNAVAILABLE')
            throw new Error('DELEGATION_UNAVAILABLE');
          if (stageRes.data?.['code'] === 'SIMULATION_FAILED')
            throw new Error('PAYMENT_SIMULATION_FAILED');
          throw new Error('APPROVAL_UNAVAILABLE');
        }

        const approvalUrl = rewritePublicOrigin(rawApprovalUrl, approvalPublicUrl);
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
        if (!input.resolveSwapQuote) throw new Error('CONVERSION_NOT_CONFIGURED');
        const terms = await input.resolveSwapQuote({ wallet, approval });
        const { toCurrency } = terms;
        const amountCents = approval.amountCents;
        const deadline = Math.min(Date.parse(expiresAt), Date.parse(terms.expiresAt));
        if (!(deadline > now().getTime())) throw new Error('QUOTE_EXPIRED');
        const amountMinor = (BigInt(amountCents) * 100_000n).toString();
        const intentId = `wint_fx_${crypto.randomUUID().replace(/-/g, '').slice(0, 14)}`;
        const nonce = await swapNonce(intentId, terms);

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
          expiresAt: new Date(deadline).toISOString(),
          createdAt: nowIso,
        };

        const prepared = await stellarAdapter.prepareCctpBurnSteps({
          account,
          intent,
          arcRecipientAddress: wallet.arcAddress,
        });

        const recipientDisplayName = toSafeCustomerLabel(
          resolvedLocale === 'es' ? `Tu cuenta en ${toCurrency}` : `${toCurrency} account`,
          resolvedLocale === 'es' ? 'Tu cuenta multimoneda' : 'Multicurrency account'
        );
        return stageIntentAndBuildCard({
          sessionKind: 'cctp_convert',
          recipientDisplayName,
          bankDisplayName: 'Pasillo',
          destinationCity: approvalMsgs.fxHeading,
          prepared,
          steps: prepared.steps,
          conversionMetadata: terms,
          ...fxCardDetails(terms),
        });
      }

      if (kind === 'transfer' || kind === 'claimable_link') {
        const payment = await resolveWalletPayment({
          store,
          wallet,
          approval,
          now: nowDate,
          claimEscrowAddress: input.claimEscrowAddress,
        });
        const {
          sessionKind,
          actionMetadata,
          actionKind,
          recipientAddress,
          asset,
          beneficiaryId,
          amountMinor,
          displayCurrency,
        } = payment;
        const amountCents = approval.amountCents;
        const intent: CanonicalTransferIntent = {
          intentId: 'wint_tx_' + crypto.randomUUID().replace(/-/g, ''),
          customerId: wallet.customerId,
          lane: 'customer_self_custody',
          actionKind,
          family: 'stellar',
          network: stellarNetwork,
          walletAddress: wallet.stellarAddress,
          asset,
          assetDecimals: STELLAR_USDC_DECIMALS,
          recipientAddress,
          beneficiaryId,
          amountMinor,
          feeMinor: '0',
          displayCurrency,
          displayAmountCents: amountCents,
          displayFeeCents: 0,
          nonce: 'payment_' + approval.id,
          expiresAt,
          createdAt: nowIso,
        };
        const localRequest = sessionKind === 'payment_request' && actionMetadata.mode === 'create';
        const intentHash = await computeIntentHash(intent);
        const prepared: PreparedTransaction = localRequest
          ? {
              intent,
              intentHash,
              payloadEncoding: 'local-action-json',
              sponsorMode: 'none',
              unsignedPayload: JSON.stringify({ action: 'request', intentHash }),
            }
          : await stellarAdapter.prepareTransaction({ account, intent });
        const recipientDisplayName = toSafeCustomerLabel(
          payment.label,
          approvalMsgs.claimLinkHeading
        );
        const amountFormatted = isolateLtr(
          formatLocaleMoney(amountCents, displayCurrency, intlLocale),
          resolvedLocale
        );
        const title = localRequest
          ? ({
              es: 'Solicitar pago',
              en: 'Request payment',
              pt: 'Solicitar pagamento',
              ar: 'طلب دفعة',
            }[resolvedLocale] ?? approvalMsgs.claimLinkHeading)
          : sessionKind === 'claimable_link'
            ? approvalMsgs.claimLinkHeading
            : cardMsgs.confirmTransferHeader;
        const split = splitIn(actionMetadata);
        const card = split
          ? splitCard(split, resolvedLocale)
          : {
              cardTitle: title,
              baseCardBody:
                title +
                ' · ' +
                amountFormatted +
                ' · ' +
                recipientDisplayName +
                '. ' +
                cardMsgs.fallbackCardBody,
              fields: [
                { label: cardMsgs.fieldRecipient, value: recipientDisplayName },
                { label: cardMsgs.fieldAmount, value: amountFormatted },
              ],
            };
        return stageIntentAndBuildCard({
          sessionKind,
          recipientDisplayName,
          bankDisplayName: 'Pasillo',
          destinationCity: card.cardTitle,
          prepared,
          actionMetadata,
          ...card,
        });
      }

      if (kind === 'session_delegation') {
        const id = readNonEmptyString(approval.payload['delegationId']);
        const row = id ? await store.getSessionDelegation(id) : null;
        const currency = approval.currency;
        if (
          !row ||
          row.workspaceId !== wallet.workspaceId ||
          row.customerId !== wallet.customerId ||
          row.status !== 'staged' ||
          row.expiresAt <= nowIso ||
          row.maxDailyCents !== approval.amountCents ||
          !['USD', 'EUR'].includes(currency)
        )
          return null;
        const displayCurrency = currency === 'EUR' ? 'EUR' : 'USD';
        const intent: CanonicalTransferIntent = {
          intentId: 'wint_del_' + crypto.randomUUID().replace(/-/g, ''),
          customerId,
          network: stellarNetwork,
          lane: 'customer_self_custody',
          family: 'stellar',
          actionKind: 'delegate_session_key',
          walletAddress: wallet.stellarAddress,
          asset: displayCurrency === 'USD' ? 'USDC' : 'EURC',
          assetDecimals: 7,
          recipientAddress: wallet.stellarAddress,
          beneficiaryId: row.id,
          amountMinor: (BigInt(row.maxDailyCents) * 100000n).toString(),
          feeMinor: '0',
          displayCurrency,
          displayAmountCents: row.maxDailyCents,
          displayFeeCents: 0,
          nonce: await permissionHash(wallet, row),
          expiresAt,
          createdAt: nowIso,
        };
        const intentHash = await computeIntentHash(intent);
        const label = toSafeCustomerLabel(row.delegateLabel, cardMsgs.confirmActionHeader);
        return stageIntentAndBuildCard({
          sessionKind: kind,
          recipientDisplayName: label,
          bankDisplayName: 'Pasillo',
          destinationCity: cardMsgs.confirmActionHeader,
          prepared: {
            intent,
            intentHash,
            payloadEncoding: 'local-action-json',
            sponsorMode: 'none',
            unsignedPayload: JSON.stringify({ intentHash, delegationId: row.id }),
          },

          actionMetadata: approval.payload,
          cardTitle: cardMsgs.confirmActionHeader,
          baseCardBody: label + '. ' + cardMsgs.fallbackCardBody,
          fields: [
            {
              label: cardMsgs.fieldAmount,
              value: formatLocaleMoney(row.maxDailyCents, currency, intlLocale),
            },
          ],
        });
      }

      if (kind === 'policy_update') {
        const dailyLimitCents = readPositiveNumber(approval.payload['dailyLimitCents']);
        const singleTxLimitCents = readPositiveNumber(approval.payload['singleTxLimitCents']);
        if (
          !dailyLimitCents ||
          !singleTxLimitCents ||
          singleTxLimitCents > dailyLimitCents ||
          approval.currency !== 'USD'
        )
          return null;
        const policyCurrency = 'USD';
        const rule = { dailyLimitCents, singleTxLimitCents, currency: policyCurrency } as const;
        const spendingLimitStroops = (BigInt(dailyLimitCents) * 100_000n).toString();
        const intentId = `wint_pol_${crypto.randomUUID().replace(/-/g, '').slice(0, 14)}`;
        const nonce = await accountRuleNonce(intentId, rule);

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

        const { prepared, steps } = await buildStepBasedPreparedEnvelope({
          intent,
          steps: [step],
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
          steps,
          actionMetadata: rule,
          cardTitle: approvalMsgs.policyHeading,
          baseCardBody: `${summaryLine} ${cardMsgs.fallbackCardBody}`,
          fields: [{ label: cardMsgs.fieldAmount, value: limitFormatted }],
        });
      }

      if (kind === 'yield_deposit' || kind === 'yield_withdraw') {
        const isDeposit = kind === 'yield_deposit';
        const vaultId = readNonEmptyString(approval.payload['vaultId']);
        const vaultAddress = readNonEmptyString(approval.payload['vaultAddress']);
        const vault = getStellarYieldVault(stellarNetwork, vaultId ?? vaultAddress ?? '');
        if (
          !vault ||
          (vaultId && vaultId !== vault.id) ||
          (vaultAddress && vaultAddress !== vault.contractId)
        ) {
          throw new Error(`No pinned Stellar savings vault available for ${stellarNetwork}.`);
        }

        const amountCents = approval.amountCents;
        if (
          !Number.isSafeInteger(amountCents) ||
          amountCents <= 0 ||
          approval.currency !== 'USD' ||
          vault.asset !== 'USDC' ||
          (approval.payload['amountCents'] !== undefined &&
            approval.payload['amountCents'] !== amountCents)
        )
          throw new Error('INVALID_AMOUNT');
        const amountStroops = (BigInt(amountCents) * 100_000n).toString();
        const intentId = `wint_yld_${crypto.randomUUID().replace(/-/g, '').slice(0, 14)}`;
        const nonce = `yld_${approval.id}_${crypto.randomUUID().replace(/-/g, '').slice(0, 8)}`;

        const vaultStep = await stellarAdapter.prepareYieldVaultStep({
          account,
          ...(await savingsTerms(
            wallet,
            vault,
            isDeposit ? 'deposit' : 'withdraw',
            amountCents,
            input
          )),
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

        const { prepared, steps } = await buildStepBasedPreparedEnvelope({
          intent,
          steps: [vaultStep],
        });

        const vaultDisplayName = toSafeCustomerLabel(vault.name, 'Savings Vault');
        return stageIntentAndBuildCard({
          sessionKind: kind,
          recipientDisplayName: vaultDisplayName,
          bankDisplayName: vaultDisplayName,
          destinationCity: cardMsgs.fallbackCity,
          prepared,
          steps,
          ...savingsCardDetails(vaultDisplayName, amountCents),
        });
      }

      const anchorSessionId = readNonEmptyString(approval.payload['anchorSessionId']);
      if (!anchorSessionId) throw new Error('WITHDRAWAL_NOT_READY');
      const withdrawal = await readAnchorWithdrawal(store, customerId, anchorSessionId, nowDate);
      const { amountCents, currency } = approval;
      if (
        !withdrawal ||
        withdrawal.network !== stellarNetwork ||
        withdrawal.amountCents !== amountCents ||
        currency !== (withdrawal.asset === 'USDC' ? 'USD' : 'EUR')
      )
        throw new Error('WITHDRAWAL_NOT_READY');
      const anchor = toSafeCustomerLabel(
        anchorDisplayName(stellarNetwork, withdrawal.session.anchorDomain),
        cardMsgs.fallbackBank
      );
      const intent: CanonicalTransferIntent = {
        intentId: 'wint_anc_' + crypto.randomUUID().replace(/-/g, ''),
        customerId,
        lane: 'customer_self_custody',
        actionKind: 'anchor_cashout',
        family: 'stellar',
        network: stellarNetwork,
        walletAddress: wallet.stellarAddress,
        asset: withdrawal.asset,
        assetDecimals: STELLAR_USDC_DECIMALS,
        recipientAddress: withdrawal.recipientAddress,
        ...(withdrawal.recipientMemo ? { recipientMemo: withdrawal.recipientMemo } : {}),
        beneficiaryId: anchorSessionId,
        amountMinor: withdrawal.amountMinor,
        feeMinor: '0',
        displayCurrency: withdrawal.asset === 'USDC' ? 'USD' : 'EUR',
        displayAmountCents: amountCents,
        displayFeeCents: 0,
        nonce: 'cashout_' + approval.id,
        expiresAt,
        createdAt: nowIso,
      };
      const prepared = await stellarAdapter.prepareTransaction({ account, intent });
      return stageIntentAndBuildCard({
        sessionKind: 'anchor_cashout',
        recipientDisplayName: anchor,
        bankDisplayName: anchor,
        destinationCity: approvalMsgs.anchorHeading,
        prepared,
        actionMetadata: { anchorSessionId },
        cardTitle: approvalMsgs.anchorHeading,
        baseCardBody:
          formatTemplate(stellarMsgs.anchorReadySummary, { anchor }) +
          ' ' +
          cardMsgs.fallbackCardBody,
        fields: [
          {
            label: cardMsgs.fieldAmount,
            value: isolateLtr(formatLocaleMoney(amountCents, currency, intlLocale), resolvedLocale),
          },
          { label: cardMsgs.fieldBank, value: anchor },
        ],
      });
    },
  };
}

export function createPasilloWalletPortfolioProvider(
  input: Pick<
    CreatePasilloWiringInput,
    | 'store'
    | 'stellarNetwork'
    | 'savingsVaults'
    | 'sorobanRpcUrl'
    | 'stellarAdapter'
    | 'arcRpcUrl'
    | 'goldskyEdgeApiKey'
    | 'liveRpc'
    | 'fetchImpl'
    | 'now'
  >
): (query: {
  readonly workspaceId: string;
  readonly actorId: string;
  readonly customerId?: string;
}) => Promise<WalletPortfolioSummary | null> {
  return async ({ workspaceId, actorId, customerId }) => {
    const live = await resolveLiveCustomerBalances({
      ...input,
      savingsVaults: input.savingsVaults ?? '',
      workspaceId,
      actorId,
      customerId,
      scope: 'personal',
    });
    const wallet = live.wallet;
    if (!wallet) return null;
    requireAvailableBalances(live);
    const value = await readWalletBalanceContext(live);
    const balances = live.currencies
      .filter((entry) => entry.availableCents > 0)
      .map(({ currency, availableCents }) => ({
        currency,
        formattedAmount: formatCurrencyDisplayAmount(currency, (availableCents / 100).toFixed(2)),
      }));
    if (value.savingsVaultsUsdCents) {
      balances.push({
        currency: 'USD (Savings)',
        formattedAmount: formatCurrencyDisplayAmount(
          'USD',
          (value.savingsVaultsUsdCents / 100).toFixed(2)
        ),
      });
    }

    return {
      totalDisplayUsdCents: value.totalNetWorthUsdCents,
      savingsUnavailable: value.savingsVaultsUsdCents === null,
      balances,
      liquid: {
        savings: live.savings,
        totalUsdCents: live.totalUsdCents,
        totalEurCents: live.totalEurCents,
        currencies: live.currencies,
        supportedCurrencies: live.supportedCurrencies,
        balances: live.balances,
        updatedAt: live.updatedAt,
      },
      wallet: {
        customerId: wallet.customerId,
        displayName: wallet.displayName,
        stellarAddress: wallet.stellarAddress,
        stellarNetwork: wallet.stellarNetwork,
        stellarDeployed: wallet.stellarDeployed,
        stellarExplorerUrl: live.stellarExplorerUrl ?? '',
        arcAddress: wallet.arcAddress,
        arcNetwork: wallet.arcNetwork,
        arcDeployed: wallet.arcDeployed,
        arcExplorerUrl: live.arcExplorerUrl ?? '',
        usdcContractAddress: live.usdcContractAddress ?? '',
      },
    };
  };
}
