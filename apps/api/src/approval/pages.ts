import { claimDays } from './claim-expiry';
import { currencyArt } from '../wallet/currency-art';
import { ceremonyStyles, ceremonyCopy, ceremonyEvents } from './ceremony';
import { exchangeCents, type ExchangeTerms } from '../fx/exchange';
import type { ClaimablePaymentLinkRecord, WalletApprovalSessionRecord } from '@stellar-whatsapp/db';
import {
  formatMoneyWithCode,
  moneyLocale,
  formatQuoteAmount,
  getLocaleBundle,
  normalizeSupportedLanguage,
  parseAcceptLanguageHeader,
  isolateLtr,
  type SupportedLanguageCode,
  t,
} from '@stellar-whatsapp/i18n';
import { labelOf, partsOf, splitIn } from '@stellar-whatsapp/intelligence';
import {
  getTreasuryChainSpec,
  type PreparedTransaction,
  type TransactionSimulationResult,
  TREASURY_CHAIN_IDS,
  treasuryPlace,
  type TreasuryPolicyConfig,
} from '@stellar-whatsapp/wallet-core';
import type { PreparedSorobanStep } from '@stellar-whatsapp/wallet-stellar';

export const APPROVAL_SESSION_KINDS = [
  'transfer',
  // An exchange between the customer's own currencies. Stored rows and Activity use this name.
  'cctp_convert',
  'claimable_link',
  'policy_update',
  'guardian_update',
  'yield_deposit',
  'yield_withdraw',
  'anchor_cashout',
  'session_delegation',
  'payment_request',
  'treasury_transfer',
  'account_deletion',
] as const;

export type ApprovalSessionKind = (typeof APPROVAL_SESSION_KINDS)[number];

export type RiskLevel = 'low' | 'medium' | 'high';

export interface ParsedApprovalSession {
  readonly record: WalletApprovalSessionRecord;
  readonly prepared: PreparedTransaction;
  readonly simulation: TransactionSimulationResult | null;
  readonly steps: readonly PreparedSorobanStep[];
  readonly conversionMetadata?: ExchangeTerms;
  readonly treasuryPolicy?: Awaited<ReturnType<typeof treasuryPolicyPreview>>;
  readonly actionMetadata?: Record<string, unknown>;
  readonly riskWarnings: readonly string[];
  readonly riskLevel: RiskLevel;
}

export type LocaleBundle = ReturnType<typeof getLocaleBundle>;

interface SessionKindDisplaySpec {
  readonly headingKey:
    | 'transferHeading'
    | 'fxHeading'
    | 'claimLinkHeading'
    | 'policyHeading'
    | 'guardianHeading'
    | 'yieldHeading'
    | 'yieldWithdrawHeading'
    | 'anchorHeading';

  readonly auditAction: string;
  readonly receiptTemplateKey:
    | 'receiptConfirmedTransfer'
    | 'receiptConfirmedFx'
    | 'receiptConfirmedAction';
}

export const SESSION_KIND_CONFIG: Readonly<Record<ApprovalSessionKind, SessionKindDisplaySpec>> = {
  transfer: {
    headingKey: 'transferHeading',
    auditAction: 'approval.transfer.approved',
    receiptTemplateKey: 'receiptConfirmedTransfer',
  },
  cctp_convert: {
    headingKey: 'fxHeading',
    auditAction: 'approval.cctp_convert.approved',
    receiptTemplateKey: 'receiptConfirmedFx',
  },
  claimable_link: {
    headingKey: 'claimLinkHeading',
    auditAction: 'approval.claimable_link.approved',
    receiptTemplateKey: 'receiptConfirmedAction',
  },
  policy_update: {
    headingKey: 'policyHeading',
    auditAction: 'approval.policy_update.approved',
    receiptTemplateKey: 'receiptConfirmedAction',
  },
  guardian_update: {
    headingKey: 'guardianHeading',
    auditAction: 'approval.guardian_update.approved',
    receiptTemplateKey: 'receiptConfirmedAction',
  },
  yield_deposit: {
    headingKey: 'yieldHeading',
    auditAction: 'approval.yield_deposit.approved',
    receiptTemplateKey: 'receiptConfirmedAction',
  },
  yield_withdraw: {
    headingKey: 'yieldWithdrawHeading',
    auditAction: 'approval.yield_withdraw.approved',
    receiptTemplateKey: 'receiptConfirmedAction',
  },
  anchor_cashout: {
    headingKey: 'anchorHeading',
    auditAction: 'approval.anchor_cashout.approved',
    receiptTemplateKey: 'receiptConfirmedAction',
  },
  session_delegation: {
    headingKey: 'policyHeading',

    auditAction: 'approval.session_delegation.approved',
    receiptTemplateKey: 'receiptConfirmedAction',
  },
  payment_request: {
    headingKey: 'claimLinkHeading',

    auditAction: 'approval.payment_request.approved',
    receiptTemplateKey: 'receiptConfirmedAction',
  },
  treasury_transfer: {
    headingKey: 'transferHeading',

    auditAction: 'approval.treasury_transfer.approved',
    receiptTemplateKey: 'receiptConfirmedAction',
  },
  account_deletion: {
    headingKey: 'policyHeading',

    auditAction: 'approval.account_deletion.approved',
    receiptTemplateKey: 'receiptConfirmedAction',
  },
};

export const CRYPTO_JARGON_RE =
  /\b(usdc|eurc|xlm|soroban|evm|gas|wei|gwei|cctp|passkey_hash|0x[a-f0-9]{16,}|G[A-Z2-7]{55}|C[A-Z2-7]{55})\b/i;

export function assertFiatCustomerCopy(text: string): void {
  if (CRYPTO_JARGON_RE.test(text)) {
    throw new Error(
      `Customer-facing approval copy leaked blockchain jargon or raw address: "${text.slice(0, 120)}"`
    );
  }
}

export function sanitizeCustomerWarningText(raw: string): string {
  return raw
    .replace(/\b[GC][A-Z2-7]{55}\b/gi, (addr) => `${addr.slice(0, 4)}…${addr.slice(-4)}`)
    .replace(/\b0x[a-f0-9]{16,}\b/gi, (addr) => `${addr.slice(0, 6)}…${addr.slice(-4)}`)
    .replace(/\bUSDC\b/gi, 'USD')
    .replace(/\bEURC\b/gi, 'EUR')
    .replace(/\bXLM\b/gi, 'Stellar')
    .replace(/\bSoroban\b/gi, 'Stellar')
    .replace(/\bEVM\b/gi, 'network')
    .replace(/\bCCTP\b/gi, 'cross-network')
    .replace(/\bgas\b/gi, 'network fee')
    .replace(/\b(?:wei|gwei|passkey_hash)\b/gi, 'unit')
    .replace(/[ \t]+/g, ' ')
    .trim();
}

export function resolveActiveLocale(input: {
  readonly queryLang?: string | null;
  readonly sessionLocale?: string | null;
  readonly walletLocale?: string | null;
  readonly acceptLanguageHeader?: string | null;
  readonly fallback?: SupportedLanguageCode;
}): LocaleBundle {
  const fallback = input.fallback ?? 'es';
  const fromQuery = normalizeSupportedLanguage(input.queryLang);
  if (fromQuery) return getLocaleBundle(fromQuery, fallback);
  const fromSession = normalizeSupportedLanguage(input.sessionLocale);
  if (fromSession) return getLocaleBundle(fromSession, fallback);
  const fromWallet = normalizeSupportedLanguage(input.walletLocale);
  if (fromWallet) return getLocaleBundle(fromWallet, fallback);
  const fromHeader = parseAcceptLanguageHeader(input.acceptLanguageHeader);
  if (fromHeader) return getLocaleBundle(fromHeader, fallback);
  return getLocaleBundle(fallback, fallback);
}

export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function ltrSpan(value: string): string {
  return `<span dir="ltr">${escapeHtml(value)}</span>`;
}

export function extractVisibleHtmlText(html: string): string {
  return html
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function safeJsonForInlineScript(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

const WALLET_HEAD = `<meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <meta name="application-name" content="Pasillo" />
  <meta name="referrer" content="no-referrer" />
  <meta name="theme-color" content="#05030D" />
  <link rel="icon" href="/favicon.ico" sizes="16x16 32x32 48x48 64x64" />
  <link rel="icon" href="/favicon-48.png" type="image/png" sizes="48x48" />
  <link rel="apple-touch-icon" href="/apple-touch-icon.png" sizes="180x180" />`;

function withBrand(text: string) {
  return escapeHtml(text).replace(/WhatsApp|واتساب/g, '<span class="w-brand">$&</span>');
}

function walletFooter(bundle: LocaleBundle, showLink = true) {
  const label = ceremonyCopy(bundle.language).openWallet;
  return `<p class="sub"><span>${withBrand(bundle.messages.whatsapp.ctaFooter)}</span>
   ${showLink ? `<a href="/wallet/?lang=${bundle.language}&amp;view=home">${label}</a>` : ''}
  </p>`;
}
function detailRow(title: string, value: string, isolated = false) {
  const safe = sanitizeCustomerWarningText(value);
  const network = /\bMoneyGram\b/i.test(safe) ? ' class="moneygram"' : '';
  return `<div class="row"><span>${escapeHtml(title)}</span><strong${network}>${isolated ? ltrSpan(safe) : escapeHtml(safe)}</strong></div>`;
}
function amountHero(title: string, amount: string, currency: string, toCurrency?: string) {
  const art = currencyArt(toCurrency ?? currency);
  const flag = (code: string) => {
    const src = currencyArt(code)?.flag;
    return src ? `<img alt="" class="flag" width="22" height="22" src="${src}">` : '';
  };
  const note = art ? `<img alt="" class="banknote" src="${art.note}">` : '';
  const badge = toCurrency
    ? `<span class="route" dir="ltr">${escapeHtml(currency)} ${flag(currency)} <span aria-hidden="true">→</span> ${escapeHtml(toCurrency)} ${flag(toCurrency)}</span>`
    : flag(currency);
  return `<div class="amount-hero" data-currency="${escapeHtml(currency)}">${note}<span>${escapeHtml(title)}</span><strong>${ltrSpan(amount)}</strong>${badge}</div>`;
}
function deadline(iso: string, locale: string) {
  return (
    new Date(iso).toLocaleString(locale, {
      dateStyle: 'medium',
      timeStyle: 'medium',
      timeZone: 'UTC',
    }) + ' UTC'
  );
}

export function renderErrorPageHtml(input: {
  readonly bundle: LocaleBundle;
  readonly title: string;
  readonly body: string;
}): string {
  const { bundle, title, body } = input;
  const html = `<!doctype html>
<html lang="${bundle.language}" dir="${bundle.dir}">
<head>
  ${WALLET_HEAD}
  <title>${escapeHtml(title)}</title>
  <style>${ceremonyStyles}</style>
</head>
<body>
  <main class="card">
    <span class="badge">${escapeHtml(bundle.messages.approval.badge)}</span>
    <h1>${escapeHtml(title)}</h1>
    <p>${escapeHtml(body)}</p>
    ${walletFooter(bundle)}
  </main>
</body>
</html>`;
  assertFiatCustomerCopy(extractVisibleHtmlText(html));
  return html;
}

/** Only an expired link asks for a new one. Whoever used a link may have paid with it already. */
export function renderClosedLinkHtml(bundle: LocaleBundle, used: boolean) {
  const msgs = bundle.messages.approval;
  const [title, body] = used
    ? [msgs.errorUsedTitle, msgs.errorUsedBody]
    : [msgs.errorExpiredTitle, msgs.errorExpiredBody];
  return renderErrorPageHtml({ bundle, title, body });
}

export function renderOnboardingPageHtml(input: {
  readonly sessionId: string;
  readonly customerId: string;
  readonly displayName: string;
  readonly challengeBase64Url: string;
  readonly rpId: string;
  readonly bundle: LocaleBundle;
}): string {
  const { bundle } = input;
  const msgs = bundle.messages.approval;
  const sessionIdJson = safeJsonForInlineScript(input.sessionId);
  const customerIdJson = safeJsonForInlineScript(input.customerId);
  const displayNameJson = safeJsonForInlineScript(input.displayName);
  const challengeJson = safeJsonForInlineScript(input.challengeBase64Url);
  const rpIdJson = safeJsonForInlineScript(input.rpId);
  const uiJson = safeJsonForInlineScript({
    signals: ceremonyCopy(bundle.language).signals,
    onboardCreating: msgs.onboardCreating,
    onboardErrorGeneric: msgs.onboardErrorGeneric,
    onboardErrorCancelled: msgs.onboardErrorCancelled,
    onboardErrorUnsupported: msgs.onboardErrorUnsupported,
    errorInvalidBody: msgs.errorInvalidBody,
  });

  const heading = t(msgs.onboardHeading, { name: input.displayName });

  const html = `<!doctype html>
<html lang="${bundle.language}" dir="${bundle.dir}">
<head>
  ${WALLET_HEAD}
  <title>${escapeHtml(msgs.onboardPageTitle)}</title>
  <style>${ceremonyStyles}</style>
</head>
<body>
  <main class="card">
    <span class="badge">${escapeHtml(msgs.onboardBadge)}</span>
    <h1>${escapeHtml(heading)}</h1>
    <p class="introduction">${withBrand(msgs.onboardBody)}</p>
    <div class="actions" id="ceremony-actions">
      <button id="create-btn" class="cta" type="button">${escapeHtml(msgs.onboardCta)}</button>
    </div>
    <p id="status-box" class="status" hidden aria-live="polite"></p>
    <p id="error-box" class="error" hidden role="alert"></p>
    <button id="refresh-status" type="button" class="secondary" hidden>${escapeHtml(ceremonyCopy(bundle.language).checkStatus)}</button>
    <section id="done-box" class="receipt" hidden aria-live="polite">
      <h2>${escapeHtml(msgs.onboardDoneTitle)}</h2>
      <p id="welcome-sent">${withBrand(msgs.onboardDoneBody)}</p>
      <p id="welcome-missing" hidden>${escapeHtml(ceremonyCopy(bundle.language).welcomeMissing)}</p>
    </section>
    ${walletFooter(bundle)}
  </main>
  <script>
    (function () {
      const sessionId = ${sessionIdJson};
      const customerId = ${customerIdJson};
      const displayName = ${displayNameJson};
      const challengeBase64Url = ${challengeJson};
      const rpId = ${rpIdJson};
      const ui = ${uiJson};
      ${ceremonyEvents}
      const createBtn = document.getElementById('create-btn');
      const statusBox = document.getElementById('status-box');
      const errorBox = document.getElementById('error-box');
      const doneBox = document.getElementById('done-box');

      function base64UrlToUint8Array(value) {
        const normalized = value.replace(/-/g, '+').replace(/_/g, '/');
        const padLen = (4 - (normalized.length % 4)) % 4;
        const binary = atob(normalized + '='.repeat(padLen));
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i += 1) {
          bytes[i] = binary.charCodeAt(i);
        }
        return bytes;
      }

      function uint8ArrayToBase64Url(bytes) {
        let binary = '';
        for (let i = 0; i < bytes.length; i += 1) {
          binary += String.fromCharCode(bytes[i]);
        }
        return btoa(binary).replace(/\\+/g, '-').replace(/\\//g, '_').replace(/=+$/g, '');
      }

      function setStatus(message) {
        if (!statusBox) return;
        statusBox.textContent = message || '';
        statusBox.hidden = !message;
      }

      function showError(message) {
        errorBox.textContent = message;
        errorBox.hidden = false;
      }

      function clearError() {
        errorBox.textContent = '';
        errorBox.hidden = true;
      }

      function activated(data){
          lockControls();
          clearToken();
          setStatus('');
          if(data.whatsappReceipt?.ok===false){
            document.getElementById('welcome-sent').hidden=true;
            document.getElementById('welcome-missing').hidden=false;
          }
          doneBox.hidden = false;
      }
      createBtn.addEventListener('click', async function () {
        clearError();
        if (!window.PublicKeyCredential || !navigator.credentials) {
          showError(ui.onboardErrorUnsupported);
          return;
        }
        const token = new URLSearchParams(window.location.search).get('token') || '';
        if (!token) {
          showError(ui.errorInvalidBody);
          return;
        }
        createBtn.disabled = true;
        setStatus(ui.onboardCreating);
        let submitting=false;
        try {
          const created = await navigator.credentials.create({
            publicKey: {
              challenge: base64UrlToUint8Array(challengeBase64Url),
              rp: { id: rpId, name: 'Pasillo' },
              user: {
                id: new TextEncoder().encode(customerId),
                name: displayName,
                displayName: displayName,
              },
              pubKeyCredParams: [{ type: 'public-key', alg: -7 }],
              authenticatorSelection: {
                residentKey: 'required',
                requireResidentKey: true,
                userVerification: 'required',
              },
              timeout: 60000,
            },
          });
          if (!created?.response?.attestationObject || !created.response.clientDataJSON) {
            throw new Error(ui.onboardErrorGeneric);
          }
          const encode = bytes => uint8ArrayToBase64Url(new Uint8Array(bytes));
          submitting=true;
          const res = await ceremonyFetch('/v1/onboarding/' + encodeURIComponent(sessionId) + '/complete', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              token: token,
              registration: {
                id: encode(created.rawId),
                clientDataJSON: encode(created.response.clientDataJSON),
                attestationObject:encode(created.response.attestationObject),
              },
            }),
          });
          const data = await res.json().catch(function () { return null; });
          if(res.status===202||data?.status==='deploying'){
            watchCeremony(sessionId,'completed',activated);
            return;
          }
          if(!data||res.status>=500&&data.code!=='DEPLOYMENT_UNAVAILABLE'||res.ok&&data.status!=='completed'){
            watchCeremony(sessionId,'completed',activated,{uncertain:true});
            return;
          }
          submitting=false;
          if(!res.ok||!data.ok)throw new Error(ui.onboardErrorGeneric);
          activated(data);
        } catch (err) {
          if(submitting){
            watchCeremony(sessionId,'completed',activated,{uncertain:true});
            return;
          }
          setStatus('');
          if (err && err.name === 'NotAllowedError') {
            showError(ui.onboardErrorCancelled);
          } else {
            showError(err instanceof Error && err.message ? err.message : ui.onboardErrorGeneric);
          }
          createBtn.disabled = false;
        }
      });
    })();
  </script>
</body>
</html>`;

  assertFiatCustomerCopy(extractVisibleHtmlText(html));
  return html;
}

function readMetaString(
  meta: Record<string, unknown> | undefined,
  key: string
): string | undefined {
  if (!meta) return undefined;
  const val = meta[key];
  return typeof val === 'string' && val.trim().length > 0 ? val.trim() : undefined;
}

function readMetaNumber(
  meta: Record<string, unknown> | undefined,
  key: string
): number | undefined {
  if (!meta) return undefined;
  const val = meta[key];
  return typeof val === 'number' && Number.isFinite(val) ? val : undefined;
}

export async function treasuryPolicyPreview(
  current: TreasuryPolicyConfig | null,
  proposed: TreasuryPolicyConfig,
  currentVersion: number
) {
  const identifiers = new Set<string>();
  for (const policy of [current, proposed]) {
    if (!policy) continue;
    for (const id of [
      ...policy.allowedDestinationAddresses,
      ...policy.requiredLayerZeroDvns,
      ...policy.allowedAxelarItsTokenIds,
    ])
      identifiers.add(id);
  }
  const aliases = new Map<string, string>();
  await Promise.all(
    [...identifiers].map(async (id) => {
      const safe = sanitizeCustomerWarningText(id).replace(/[\p{Cc}\p{Cf}]/gu, '');
      if (safe === id && id.length <= 24) {
        aliases.set(id, id);
        return;
      }
      const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(id));
      const fingerprint = Array.from(new Uint8Array(digest, 0, 8))
        .map((n) => n.toString(16).padStart(2, '0'))
        .join('');
      const label = id.length > 24 ? id.slice(0, 6) + '…' + id.slice(-6) : safe;
      aliases.set(id, label.replace(/[\p{Cc}\p{Cf}]/gu, '') + ' · #' + fingerprint);
    })
  );
  return { current, proposed, currentVersion, aliases };
}

function treasuryPolicyRows(
  review: NonNullable<ParsedApprovalSession['treasuryPolicy']>,
  bundle: LocaleBundle
) {
  const { current, proposed, aliases, currentVersion } = review;
  const words = ceremonyCopy(bundle.language);
  const usd = (cents: number) => formatMoneyWithCode(cents, 'USD', bundle.language);
  const local = (en: string, es: string, pt: string, ar: string) =>
    ({ en, es, pt, ar })[bundle.language];
  const none = local('None', 'Ninguno', 'Nenhum', 'لا يوجد');
  const live = local('Live', 'Real', 'Real', 'فعلي');
  const test = local('Test', 'Prueba', 'Teste', 'تجريبي');
  const on = local('On', 'Activado', 'Ativado', 'مفعّل');
  const off = local('Off', 'Desactivado', 'Desativado', 'متوقف');
  const rails = { cctp: 'Circle', layerzero: 'LayerZero', axelar: 'Axelar' };
  const assets = {
    USDC: 'Circle USD',
    EURC: 'Circle EUR',
    USDT0: 'Tether USD',
    XLM: local('Native balance', 'Saldo nativo', 'Saldo nativo', 'الرصيد الأصلي'),
    ITS_TOKEN: words.axelarDollar,
  };
  const identifier = (id: string) => aliases.get(id)!;
  const axelarAsset = (id: string) =>
    TREASURY_CHAIN_IDS.some((chain) => getTreasuryChainSpec(chain).axelar?.usdc.tokenId === id)
      ? words.axelarDollar
      : identifier(id);
  type Rule = Exclude<
    keyof TreasuryPolicyConfig,
    'workspaceId' | 'policyId' | 'allowedAxelarGmpSources'
  >;
  const fields: Record<Rule, [string, (rule: TreasuryPolicyConfig) => string | string[]]> = {
    enabled: [
      local('Transfers', 'Transferencias', 'Transferências', 'التحويلات'),
      (p) => (p.enabled ? on : off),
    ],
    killSwitchEngaged: [
      local(
        'Emergency freeze',
        'Bloqueo de emergencia',
        'Bloqueio de emergência',
        'التجميد الطارئ'
      ),
      (p) => (p.killSwitchEngaged ? on : off),
    ],
    environment: [
      local('Environment', 'Entorno', 'Ambiente', 'البيئة'),
      (p) => (p.environment === 'mainnet' ? live : test),
    ],
    requireOwnTreasuryDestination: [
      local(
        'Account ownership',
        'Titularidad de la cuenta',
        'Titularidade da conta',
        'ملكية الحساب'
      ),
      (p) =>
        p.requireOwnTreasuryDestination
          ? local(
              'Own accounts only',
              'Solo cuentas propias',
              'Somente contas próprias',
              'حساباتك فقط'
            )
          : local(
              'Other accounts allowed',
              'Se permiten otras cuentas',
              'Outras contas permitidas',
              'يُسمح بحسابات أخرى'
            ),
    ],
    allowedDestinationAddresses: [
      local(
        'Allowed destinations',
        'Destinos permitidos',
        'Destinos permitidos',
        'الوجهات المسموح بها'
      ),
      (p) => p.allowedDestinationAddresses.map(identifier),
    ],
    maxSingleTransferUsdCents: [words.perPayment, (p) => usd(p.maxSingleTransferUsdCents)],
    maxDailyVolumeUsdCents: [words.dailyLimit, (p) => usd(p.maxDailyVolumeUsdCents)],
    maxWeeklyVolumeUsdCents: [
      local('Weekly limit', 'Límite semanal', 'Limite semanal', 'الحد الأسبوعي'),
      (p) => usd(p.maxWeeklyVolumeUsdCents),
    ],
    cooldownSeconds: [
      local(
        'Wait between transfers (seconds)',
        'Espera entre transferencias (segundos)',
        'Espera entre transferências (segundos)',
        'الانتظار بين التحويلات (ثوانٍ)'
      ),
      (p) => String(p.cooldownSeconds),
    ],
    maxSlippageBps: [
      local('Price tolerance', 'Tolerancia de precio', 'Tolerância de preço', 'حد تغيّر السعر'),
      (p) => (p.maxSlippageBps / 100).toFixed(2) + '%',
    ],
    maxBridgeFeeUsdCents: [
      local(
        'Transfer fee limit',
        'Comisión máxima de transferencia',
        'Taxa máxima de transferência',
        'حد رسوم التحويل'
      ),
      (p) => usd(p.maxBridgeFeeUsdCents),
    ],
    maxNativeGasStroops: [
      local(
        'Network fee limit (base units)',
        'Comisión máxima de red (unidades básicas)',
        'Taxa máxima de rede (unidades básicas)',
        'حد رسوم الشبكة (وحدات أساسية)'
      ),
      (p) => p.maxNativeGasStroops,
    ],
    allowedRails: [
      local(
        'Transfer providers',
        'Proveedores de transferencias',
        'Provedores de transferência',
        'مقدمو التحويلات'
      ),
      (p) => p.allowedRails.map((rail) => rails[rail]),
    ],
    allowedChains: [
      local('Allowed networks', 'Redes permitidas', 'Redes permitidas', 'الشبكات المسموح بها'),
      (p) =>
        p.allowedChains.map(
          (id) =>
            treasuryPlace(id) +
            ' · ' +
            (getTreasuryChainSpec(id).environment === 'mainnet' ? live : test)
        ),
    ],
    allowedAssets: [
      local('Allowed balances', 'Saldos permitidos', 'Saldos permitidos', 'الأرصدة المسموح بها'),
      (p) => p.allowedAssets.map((asset) => assets[asset]),
    ],
    minLayerZeroDvnCount: [
      local(
        'Minimum LayerZero verifiers',
        'Mínimo de verificadores de LayerZero',
        'Mínimo de verificadores da LayerZero',
        'الحد الأدنى لمدققي LayerZero'
      ),
      (p) => String(p.minLayerZeroDvnCount),
    ],
    requiredLayerZeroDvns: [
      local(
        'Required verifiers',
        'Verificadores obligatorios',
        'Verificadores obrigatórios',
        'المدققون المطلوبون'
      ),
      (p) => p.requiredLayerZeroDvns.map(identifier),
    ],
    allowedAxelarItsTokenIds: [
      local(
        'Allowed Axelar assets',
        'Activos de Axelar permitidos',
        'Ativos da Axelar permitidos',
        'أصول Axelar المسموح بها'
      ),
      (p) => p.allowedAxelarItsTokenIds.map(axelarAsset),
    ],
  };
  const display = (values: string | string[]) => {
    const items = Array.isArray(values) ? values : [values];
    return items.length
      ? items
          .map((item) => '<bdi>' + escapeHtml(sanitizeCustomerWarningText(item)) + '</bdi>')
          .join('<br>')
      : none;
  };
  const changed: string[] = [];
  const unchanged: string[] = [];
  for (const field of Object.keys(fields) as Rule[]) {
    const [label, format] = fields[field];
    const same = current && JSON.stringify(current[field]) === JSON.stringify(proposed[field]);
    const comparison =
      current && !same
        ? `<small class="policy-old">${local('Previously', 'Antes', 'Antes', 'سابقًا')} · ${display(format(current))}</small>
         <small class="policy-next">${local('Proposed', 'Propuesta', 'Proposta', 'المقترح')}</small>`
        : '';
    const row = `<div class="row"><span>${escapeHtml(label)}</span><strong>${comparison}${display(format(proposed))}</strong></div>`;
    (same ? unchanged : changed).push(row);
  }
  const version = detailRow(
    local(
      'New policy version',
      'Nueva versión de la política',
      'Nova versão da política',
      'إصدار السياسة الجديد'
    ),
    String(currentVersion + 1),
    true
  );
  const summary = local(
    'Unchanged rules',
    'Reglas sin cambios',
    'Regras sem alterações',
    'القواعد التي لم تتغير'
  );
  const other = unchanged.length
    ? `<details><summary>${summary}</summary>${unchanged.join('')}</details>`
    : '';
  return `<section class="policy-review">${version}${changed.join('')}${other}</section>`;
}

function buildApprovalRowsHtml(input: {
  readonly session: ParsedApprovalSession;
  readonly bundle: LocaleBundle;
  readonly sendFormatted: string;
  readonly feeFormatted: string;
  readonly receiveFormatted: string;
  readonly destinationLabel: string;
}): string {
  const { session, bundle, sendFormatted, feeFormatted, receiveFormatted, destinationLabel } =
    input;
  const { record, actionMetadata } = session;
  const kind = record.sessionKind as ApprovalSessionKind;
  const msgs = bundle.messages.approval;
  const words = ceremonyCopy(bundle.language);
  const meta = (field: string) => readMetaString(actionMetadata, field);
  const num = (field: string) => readMetaNumber(actionMetadata, field);
  const { displayCurrency: currency, displayAmountCents } = session.prepared.intent;
  const money = (cents: number, code = currency) =>
    formatMoneyWithCode(cents, code, bundle.language);
  const hint = meta('recipientHint');
  const phoneHint = !!hint && /^\+?[1-9]\d{6,14}$/.test(hint);
  const recipientHint = phoneHint ? '+' + hint.replace(/^\+/, '') : hint;
  const recipient = sanitizeCustomerWarningText(record.recipientDisplayName);
  const hero = (title: string) => amountHero(title, sendFormatted, currency);
  const daily = (field: string) =>
    detailRow(words.dailyLimit, money(num(field) ?? displayAmountCents), true);
  const limit = (field: string) => {
    const value = num(field);
    return value != null && value > 0 ? detailRow(words.perPayment, money(value), true) : '';
  };
  switch (kind) {
    case 'cctp_convert': {
      const terms = session.conversionMetadata;
      if (!terms) return hero(msgs.rowConvert) + detailRow(msgs.rowReceiveIn, recipient);
      const { fromCurrency, toCurrency, rate, expiresAt } = terms;
      const { receiveCents, minimumReceiveCents, feeCents } = exchangeCents(terms);
      return [
        amountHero(msgs.rowConvert, sendFormatted, fromCurrency, toCurrency),
        detailRow(words.expected, money(receiveCents, toCurrency), true),
        detailRow(words.minimum, money(minimumReceiveCents, toCurrency), true),
        detailRow(
          words.rate,
          `1 ${fromCurrency} = ${formatQuoteAmount(rate, bundle.language)} ${toCurrency}`,
          true
        ),
        detailRow(words.fee, money(feeCents, fromCurrency), true),
        detailRow(words.expires, deadline(expiresAt, bundle.language)),
      ].join('');
    }
    case 'claimable_link':
      return (
        hero(msgs.rowYouSend) +
        detailRow(msgs.rowDestination, recipientHint ?? words.anyone, phoneHint) +
        `<p>${words.linkHint.replace('{days}', String(claimDays(num('holdDays'))))}</p>`
      );
    case 'payment_request': {
      if (meta('mode') === 'pay')
        return hero(msgs.rowYouSend) + detailRow(msgs.rowDestination, recipient);
      const split = splitIn(actionMetadata);
      if (split) {
        const { hostCents, guests } = partsOf(split);
        const row = (name: string, cents: number) =>
          detailRow(sanitizeCustomerWarningText(name), money(cents), true);
        return (
          hero(words.requestAmount) +
          row(split.bill.title ?? words.splitBill, split.bill.totalCents) +
          guests
            .map((guest) => row(isolateLtr(labelOf(guest), bundle.language), guest.cents))
            .join('') +
          row(words.splitYours, hostCents) +
          `<p>${words.splitHint}</p>`
        );
      }
      return (
        hero(words.requestAmount) +
        detailRow(words.payer, meta('payerName') ?? recipientHint ?? words.anyone, phoneHint) +
        `<p>${words.requestHint}</p>`
      );
    }
    case 'policy_update':
      if (session.treasuryPolicy) return treasuryPolicyRows(session.treasuryPolicy, bundle);
      return daily('dailyLimitCents') + limit('singleTxLimitCents');
    case 'guardian_update': {
      const threshold = num('threshold');

      const details =
        meta('signerKey') ??
        (threshold && threshold > 0
          ? `${record.bankDisplayName} (${threshold})`
          : destinationLabel);
      return (
        detailRow(msgs.rowDestination, meta('guardianLabel') ?? recipient) +
        detailRow(msgs.rowDetails, details)
      );
    }
    case 'yield_deposit':
    case 'yield_withdraw': {
      return (
        hero(kind === 'yield_deposit' ? msgs.rowYouSend : msgs.rowReceiveIn) +
        detailRow(msgs.rowDestination, recipient)
      );
    }
    case 'anchor_cashout':
      return hero(msgs.rowYouSend) + detailRow(msgs.rowDestination, recipient);
    case 'session_delegation': {
      const period = meta('recurrence');
      const frequency =
        period === 'weekly'
          ? words.draftWeekly
          : period === 'monthly'
            ? words.draftMonthly
            : period === 'daily'
              ? words.draftDaily
              : words.draftOnce;
      const expires = meta('expiresAt');
      const recipients = actionMetadata?.['allowedRecipients'];
      const people = Array.isArray(recipients)
        ? recipients.filter((p): p is string => typeof p === 'string')
        : [];
      const swaps = meta('scopeKind') === 'fx_convert';
      return (
        '<p class="draft-note">' +
        escapeHtml(words.draftNotice) +
        '</p>' +
        detailRow(words.delegate, meta('delegateLabel') ?? recipient) +
        detailRow(words.draftScope, swaps ? words.draftSwaps : words.draftTransfers) +
        (swaps
          ? ''
          : people.length
            ? people
                .map((value) =>
                  detailRow(
                    msgs.rowDestination,
                    value.startsWith('+') ? value : value.slice(0, 8) + '…' + value.slice(-8),
                    true
                  )
                )
                .join('')
            : detailRow(msgs.rowDestination, words.anyone)) +
        limit('maxPerTxCents') +
        daily('maxDailyCents') +
        detailRow(words.draftFrequency, frequency) +
        (expires ? detailRow(words.expires, deadline(expires, bundle.language)) : '')
      );
    }
    case 'treasury_transfer': {
      const { recipientAddress, network } = session.prepared.intent;
      const amount = (field: string) => formatQuoteAmount(meta(field) ?? '', bundle.language);
      const dollars = (field: string) => `$${amount(field)} USD`;
      const cost = (field: string, coin: string | undefined) =>
        coin === 'USDC'
          ? dollars(field)
          : `${amount(field)} ${coin === 'XLM' ? words.lumens : coin}`;
      const deliveryCoin = meta('deliveryFeeCoin');
      return (
        hero(msgs.rowYouSend) +
        detailRow(words.route, record.bankDisplayName, true) +
        detailRow(words.arrives, dollars('minimumReceived'), true) +
        detailRow(words.fee, dollars('maximumTransferFee'), true) +
        detailRow(words.networkFee, cost('maximumNetworkFee', meta('networkFeeCoin')), true) +
        (deliveryCoin
          ? detailRow(words.deliveryFee, cost('maximumDeliveryFee', deliveryCoin), true)
          : '') +
        detailRow(
          msgs.rowDestination,
          words.accountEnding.replace('{end}', recipientAddress.slice(-6))
        ) +
        (meta('rail') === 'axelar'
          ? `<p>${words.axelarArrival.replace('{place}', treasuryPlace(meta('destinationChain') ?? ''))}</p>`
          : '') +
        (network === 'stellar-testnet' ? `<p>${words.testMoney}</p>` : '')
      );
    }
    case 'account_deletion': {
      const retainedCount = num('retainedAccountingRows') ?? 0;
      const retainedCopy =
        retainedCount > 0
          ? words.deleteRetainedCount.replace('{count}', String(retainedCount))
          : words.deleteRetainedValue;
      return (
        `<p class="draft-note">${escapeHtml(words.deletePermanentNote)}</p>` +
        detailRow(words.deleteRemovedLabel, words.deleteRemovedValue) +
        detailRow(words.deleteRetainedLabel, retainedCopy) +
        detailRow(words.deleteExternalLabel, words.deleteExternalValue)
      );
    }
    case 'transfer':
    default: {
      const phone = meta('recipientPhone');
      const concept = meta('concept');
      return (
        hero(msgs.rowYouSend) +
        detailRow(msgs.rowEstimatedFee, feeFormatted, true) +
        detailRow(
          t(msgs.rowRecipientReceives, { recipientName: recipient }),
          receiveFormatted,
          true
        ) +
        detailRow(
          msgs.rowDestination,
          phone ? '+' + phone.replace(/^\+/, '') : (meta('phoneEnding') ?? destinationLabel)
        ) +
        (concept ? detailRow(msgs.rowDetails, concept) : '')
      );
    }
  }
}

function resolveSessionHeading(
  session: ParsedApprovalSession,
  kind: ApprovalSessionKind,
  bundle: LocaleBundle
) {
  const words = ceremonyCopy(bundle.language);
  switch (kind) {
    case 'policy_update':
      if (session.treasuryPolicy) return words.treasuryPolicyTitle;
      break;
    case 'payment_request':
      if (session.actionMetadata?.['split']) return words.splitTitle;
      return session.actionMetadata?.['mode'] === 'pay' ? words.paymentTitle : words.requestTitle;
    case 'yield_withdraw':
      return words.withdrawalTitle;
    case 'session_delegation':
      return words.delegationTitle;
    case 'treasury_transfer':
      return words.treasuryTitle;
    case 'account_deletion':
      return words.deleteAccountTitle;
    case 'transfer':
      if (session.actionMetadata?.['merchantRefundChargeId']) return words.refundTitle;
      if (session.actionMetadata?.['merchantChargeId']) return words.paymentTitle;
  }
  return bundle.messages.approval[SESSION_KIND_CONFIG[kind].headingKey];
}

export function renderApprovalPageHtml(
  session: ParsedApprovalSession,
  bundle: LocaleBundle
): string {
  const { record, prepared, riskWarnings, riskLevel } = session;
  const msgs = bundle.messages.approval;
  const kind = (
    Object.hasOwn(SESSION_KIND_CONFIG, record.sessionKind) ? record.sessionKind : 'transfer'
  ) as ApprovalSessionKind;
  const words = ceremonyCopy(bundle.language);
  const receiveCents = prepared.intent.displayAmountCents;
  const currency = prepared.intent.displayCurrency;

  const money = (cents: number) => formatMoneyWithCode(cents, currency, bundle.language);
  const sendFormatted = money(prepared.intent.displayAmountCents);
  const feeFormatted = money(prepared.intent.displayFeeCents);
  const receiveFormatted = money(receiveCents);
  const destinationLabel = record.destinationCity
    ? `${record.bankDisplayName} · ${record.destinationCity}`
    : record.bankDisplayName;

  const heading = resolveSessionHeading(session, kind, bundle);
  const transfer = kind === 'transfer' && !session.actionMetadata?.['merchantRefundChargeId'];
  const requested = kind === 'payment_request' && session.actionMetadata?.['mode'] !== 'pay';
  const confirmedTitle = session.actionMetadata?.['split']
    ? words.splitDone
    : requested
      ? words.ready
      : kind === 'claimable_link'
        ? words.readyLink
        : transfer
          ? msgs.receiptTitle
          : kind === 'treasury_transfer'
            ? words.treasuryApproved
            : kind === 'account_deletion'
              ? words.deleteAccountDone
              : words.confirmed;
  const stageSend = transfer
    ? words.send
    : kind === 'cctp_convert'
      ? words.processingFx
      : kind === 'account_deletion'
        ? words.deletingAccount
        : words.process;
  const stageDone = transfer
    ? words.done
    : kind === 'treasury_transfer'
      ? words.treasuryApproved
      : kind === 'account_deletion'
        ? words.deleteAccountDone
        : words.confirmed;
  const note = readMetaString(session.actionMetadata, 'note');
  const hint = readMetaString(session.actionMetadata, 'recipientHint')?.replace(/^\+/, '');
  const to = hint && /^[1-9]\d{6,14}$/.test(hint) ? hint : '';
  const rowsHtml = buildApprovalRowsHtml({
    session,
    bundle,
    sendFormatted,
    feeFormatted,
    receiveFormatted,
    destinationLabel,
  });

  const sanitizedWarnings = riskWarnings
    .map((w) => sanitizeCustomerWarningText(w))
    .filter((w) => w.length > 0);
  const riskBoxClass = riskLevel === 'high' ? 'risk-box risk-high' : 'risk-box risk-warn';
  const riskBoxHtml =
    sanitizedWarnings.length > 0
      ? `<section id="risk-warning-box" class="${riskBoxClass}" role="alert">
      <strong>${escapeHtml(msgs.riskWarningTitle)}</strong>
      <p>${escapeHtml(msgs.riskWarningBody)}</p>
      <ul>${sanitizedWarnings.map((w) => `<li>${escapeHtml(w)}</li>`).join('')}</ul>
    </section>`
      : '';

  const intentIdJson = safeJsonForInlineScript(record.intentId);
  const uiJson = safeJsonForInlineScript({
    transfer,
    requested,
    moneyLocale: moneyLocale(bundle.language),
    details: words.details,
    funded: kind === 'claimable_link',
    to,
    expires: session.conversionMetadata?.expiresAt,
    quoteExpired: words.quoteExpired,
    btnConfirmFaceId: msgs.btnConfirmFaceId,
    btnConfirmStep: msgs.btnConfirmStep,
    stepPromptNext: msgs.stepPromptNext,
    statusSigningFaceId: msgs.statusSigningFaceId,
    statusExecutingFx: words.processingFx,
    statusExecutingTx: msgs.statusExecutingTx,
    statusCancelled: msgs.statusCancelled,
    receiptConfirmedFx: msgs.receiptConfirmedFx,
    receiptConfirmedTransfer: msgs.receiptConfirmedTransfer,
    receiptConfirmedAction:
      kind === 'treasury_transfer'
        ? words.treasuryMoving
        : kind === 'account_deletion'
          ? words.deleteAccountReceipt
          : msgs.receiptConfirmedAction,
    deleteBalanceBlocked: words.deleteBalanceBlocked,
    deletePendingBlocked: words.deletePendingBlocked,
    deleteSharedBlocked: words.deleteSharedBlocked,
    deleteUnavailable: words.deleteUnavailable,
    stageVerify: words.verify,
    stageSend,
    stageDone,
    referralShareMessage: words.referral,
    errorCancelledByUser: msgs.errorCancelledByUser,
    errorSessionExpired: msgs.errorSessionExpired,
    errorBlockedByPolicy: msgs.errorBlockedByPolicy,
    errorBlockedByCompliance: msgs.errorBlockedByCompliance,
    errorProviderUnavailable: words.unavailable,
    errorNotFoundBody: msgs.errorNotFoundBody,
    errorInvalidBody: msgs.errorInvalidBody,
    errorGeneric: msgs.errorGeneric,
    onboardErrorUnsupported: msgs.onboardErrorUnsupported,
    signals: ceremonyCopy(bundle.language).signals,
    onboardCreating: msgs.onboardCreating,
    onboardErrorGeneric: msgs.onboardErrorGeneric,
  });

  const html = `<!doctype html>
<html lang="${bundle.language}" dir="${bundle.dir}">
<head>
  ${WALLET_HEAD}
  <title>${escapeHtml(msgs.pageTitle)}</title>
  ${transfer || kind === 'claimable_link' ? '<script defer src="/wallet/flight.js"></script>' : ''}
  <style>${ceremonyStyles}</style>
  ${
    session.treasuryPolicy
      ? `<style>
    .policy-review .row {display:grid;grid-template-columns:minmax(0,43fr) minmax(0,57fr)}
    .policy-review .row strong {max-width:none;text-wrap:pretty}
    .policy-old,.policy-next {display:block;font-size:12px;letter-spacing:0}
    .policy-old {font-weight:500;color:var(--quiet);margin-bottom:6px}
    .policy-next {font-weight:650;color:#dfc4ff}
    .policy-review summary {cursor:pointer;color:#e6d7ff;padding:13px 0;font-size:14px}
  </style>`
      : ''
  }
</head>
<body>
  <main class="card">
    <span class="badge">${escapeHtml(msgs.badge)}</span>
    <h1 id="ceremony-heading">${escapeHtml(heading)}</h1>
    ${rowsHtml}
    ${typeof record.prepared['preparationLabel'] === 'string' ? detailRow(words.draftLimit, record.prepared['preparationLabel']) : ''}
    ${note ? detailRow(words.note, note) : ''}
    ${riskBoxHtml}
    <div class="actions" id="ceremony-actions">
      <button id="approve-btn" class="cta" type="button">${escapeHtml(msgs.btnConfirmFaceId)}</button>
      <button id="cancel-btn" class="secondary" type="button">${escapeHtml(transfer ? msgs.btnCancel : words.cancel)}</button>
    </div>
    <ol id="stage-tracker" class="stage-tracker" hidden aria-live="polite">
      <li id="stage-step-1" class="stage-item" data-state="pending"><span class="stage-dot" aria-hidden="true"></span><span>${escapeHtml(words.verify)}</span></li>
      <li id="stage-step-2" class="stage-item" data-state="pending"><span class="stage-dot" aria-hidden="true"></span><span>${escapeHtml(stageSend)}</span></li>
      <li id="stage-step-3" class="stage-item" data-state="pending"><span class="stage-dot" aria-hidden="true"></span><span>${escapeHtml(stageDone)}</span></li>
    </ol>
    <p id="status-box" class="status" hidden aria-live="polite"></p>
    <p id="error-box" class="error" hidden role="alert"></p>
    <button id="refresh-status" type="button" class="secondary" hidden>${escapeHtml(ceremonyCopy(bundle.language).checkStatus)}</button>
    <section id="receipt-box" class="receipt" hidden aria-live="polite">
      ${transfer || kind === 'claimable_link' ? '<div id="flight" class="flight" hidden aria-hidden="true"></div>' : ''}
      <h2>${escapeHtml(confirmedTitle)}</h2>
      <p id="receipt-done-headline" class="receipt-done" hidden>${escapeHtml(stageDone)}</p>
      <p id="receipt-summary"></p>
      <p id="receipt-delivery" hidden>${withBrand(words.undelivered)}</p>
      <div id="receipt-ref-wrap" class="ref-box" hidden>
        <span class="ref-label">${escapeHtml(words.reference)}</span>
        <code id="receipt-ref-code" class="ref-code" dir="ltr"></code>
      </div>
      <div id="receipt-actions" class="receipt-actions" hidden>
        <a id="receipt-download-link" class="cta download-cta" href="#" download hidden>${escapeHtml(words.download)}</a>
        <a id="payment-share-link" class="wa-cta" target="_blank" rel="noopener noreferrer" hidden>${escapeHtml(words.sharePayment)}</a>
        <a id="referral-share-link" class="wa-cta" href="#" target="_blank" rel="noopener noreferrer" hidden>${escapeHtml(words.recommend)}</a>
      </div>
    </section>
    <section id="cancelled-box" class="cancelled" hidden aria-live="polite">
      <h2>${escapeHtml(msgs.statusCancelled)}</h2>
    </section>
    ${walletFooter(bundle)}
  </main>
  <script>
    (function () {
      const intentId = ${intentIdJson};
      const ui = ${uiJson};
      ${ceremonyEvents}
      const approveBtn = document.getElementById('approve-btn');
      const cancelBtn = document.getElementById('cancel-btn');
      const stageTracker = document.getElementById('stage-tracker');
      const stageStep1 = document.getElementById('stage-step-1');
      const stageStep2 = document.getElementById('stage-step-2');
      const stageStep3 = document.getElementById('stage-step-3');
      const statusBox = document.getElementById('status-box');
      const errorBox = document.getElementById('error-box');
      const receiptBox = document.getElementById('receipt-box');
      const receiptDoneHeadline = document.getElementById('receipt-done-headline');
      const receiptSummary = document.getElementById('receipt-summary');
      const receiptRefWrap = document.getElementById('receipt-ref-wrap');
      const receiptRefCode = document.getElementById('receipt-ref-code');
      const receiptActions = document.getElementById('receipt-actions');
      const receiptDownloadLink = document.getElementById('receipt-download-link');
      const referralShareLink = document.getElementById('referral-share-link');
      const paymentShare=document.getElementById('payment-share-link');
      const cancelledBox = document.getElementById('cancelled-box');
      const defaultApproveLabel = approveBtn.textContent || ui.btnConfirmFaceId;
      let cachedPrepared = null;
      let cachedAllowCredentials = null;
      let cachedStepProofs = [];

      function showFlight(){
        const target=document.getElementById('flight');
        const flight=window.flight;
        if(!target||!flight)return;
        try{
          if(window.sessionStorage.getItem('pasillo.lastApproval')===intentId)window.sessionStorage.setItem('pasillo.shown',intentId);
        }catch{}
        target.innerHTML=flight.mark();
        target.hidden=false;
        const svg=target.querySelector('svg');
        const reduced=window.matchMedia('(prefers-reduced-motion: reduce)');
        if(!svg||reduced.matches)return;
        const start=performance.now();
        function lift(now){
          const t=reduced.matches?1:Math.min(1,(now-start)/1350);
          const beat=Math.sin((t-.45)*Math.PI*12)*flight.ease(t,.3,.5)*(1-flight.ease(t,.7,.97));
          flight.pose(svg,flight.ease(t,.18,.58),beat);
          if(t<1)requestAnimationFrame(lift);
        }
        lift(start);
      }

      function setNodeState(el, state) {
        if (!el) return;
        if (typeof el.setAttribute === 'function') {
          el.setAttribute('data-state', state);
        }
      }

      function setStage(stageIndex) {
        if (!stageTracker) return;
        if (!stageIndex || stageIndex < 1) {
          stageTracker.hidden = true;
          setNodeState(stageStep1, 'pending');
          setNodeState(stageStep2, 'pending');
          setNodeState(stageStep3, 'pending');
          return;
        }
        stageTracker.hidden = false;
        setNodeState(stageStep1, stageIndex === 1 ? 'active' : 'done');
        setNodeState(stageStep2, stageIndex < 2 ? 'pending' : stageIndex === 2 ? 'active' : 'done');
        setNodeState(stageStep3, stageIndex < 3 ? 'pending' : 'done');
      }

      function fmt(tpl, vars) {
        return String(tpl || '').replace(/\\{([a-zA-Z0-9_]+)\\}/g, function (m, k) {
          return vars && vars[k] !== undefined ? String(vars[k]) : m;
        });
      }

      function base64UrlToUint8Array(value) {
        const normalized = value.replace(/-/g, '+').replace(/_/g, '/');
        const padLen = (4 - (normalized.length % 4)) % 4;
        const binary = atob(normalized + '='.repeat(padLen));
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i += 1) {
          bytes[i] = binary.charCodeAt(i);
        }
        return bytes;
      }

      function uint8ArrayToBase64Url(bytes) {
        let binary = '';
        for (let i = 0; i < bytes.length; i += 1) {
          binary += String.fromCharCode(bytes[i]);
        }
        return btoa(binary).replace(/\\+/g, '-').replace(/\\//g, '_').replace(/=+$/g, '');
      }

      function formatFiatAmount(cents, currency) {
        // The form of formatMoneyWithCode, which this script cannot import.
        const english = new Intl.NumberFormat('en-US', { style: 'currency', currency });
        const digits = cents % 100 ? 2 : english.resolvedOptions().maximumFractionDigits;
        const sign = english.format(0).replace(/\\d.*$/, '');
        const amount = (cents / 100).toLocaleString(ui.moneyLocale, { minimumFractionDigits: digits, maximumFractionDigits: digits });
        return (sign.startsWith(currency) ? '' : sign) + amount + ' ' + currency;
      }

      function setBusy(busy) {
        approveBtn.disabled = busy;
        cancelBtn.disabled = busy;
      }

      function setStatus(message) {
        statusBox.textContent = message || '';
        statusBox.hidden = !message;
      }

      function showError(message) {
        errorBox.textContent = message;
        errorBox.hidden = false;
      }

      function clearError() {
        errorBox.textContent = '';
        errorBox.hidden = true;
      }

      function usedMessage(data) {
        return ui.signals[data && data.status] || ui.errorSessionExpired;
      }

      function formatAuthorizeError(status, authData) {
        const code = authData && typeof authData.code === 'string' ? authData.code : '';
        if (code === 'DIDIT_TRANSACTION_DECLINED') {
          return ui.errorBlockedByCompliance;
        }
        if (code === 'PROVIDER_NOT_CONFIGURED') {
          return ui.errorProviderUnavailable;
        }
        if (code === 'BALANCE_REMAINING') {
          return ui.deleteBalanceBlocked;
        }
        if (code === 'PENDING_ACTIVITY') {
          return ui.deletePendingBlocked;
        }
        if (code === 'SHARED_WORKSPACE') {
          return ui.deleteSharedBlocked;
        }
        if (
          code === 'BALANCE_UNAVAILABLE' ||
          code === 'MEMORY_UNAVAILABLE' ||
          code === 'MEMORY_ERASE_FAILED' ||
          code === 'ERASURE_CONFLICT' ||
          code === 'DELETION_UNAVAILABLE'
        ) {
          return ui.deleteUnavailable;
        }
        if (status === 409) {
          return usedMessage(authData);
        }
        if (status === 401) {
          return ui.errorCancelledByUser;
        }
        if (status === 403) {
          return ui.errorBlockedByPolicy;
        }
        if (status === 404) {
          return ui.errorNotFoundBody;
        }
        return ui.errorGeneric;
      }

      function getToken() {
        return new URLSearchParams(window.location.search).get('token') || '';
      }

      async function loadPrepared(token) {
        const res = await ceremonyFetch(
          '/v1/approvals/' + encodeURIComponent(intentId) + '/prepare?token=' + encodeURIComponent(token),
          { method: 'GET', headers: { accept: 'application/json' } }
        );
        const data = await res.json().catch(function () { return null; });
        if (!res.ok || !data || !data.ok) {
          throw new Error(usedMessage(data));
        }
        return data;
      }

      async function signChallenge(challengeBase64Url, rpId, allowCredentials) {
        const assertion = await navigator.credentials.get({
          publicKey: {
            challenge: base64UrlToUint8Array(challengeBase64Url),
            rpId: rpId,
            userVerification: 'required',
            allowCredentials: allowCredentials,
            timeout: 60000,
          },
        });
        if (!assertion || !assertion.response) {
          throw new Error(ui.errorCancelledByUser);
        }
        return {
          credentialId: uint8ArrayToBase64Url(new Uint8Array(assertion.rawId)),
          clientDataJSONBase64Url: uint8ArrayToBase64Url(new Uint8Array(assertion.response.clientDataJSON)),
          authenticatorDataBase64Url: uint8ArrayToBase64Url(new Uint8Array(assertion.response.authenticatorData)),
          signatureBase64Url: uint8ArrayToBase64Url(new Uint8Array(assertion.response.signature)),
        };
      }

      function expired(){
        if(!ui.expires||Date.parse(ui.expires)>Date.now())return false;
        approveBtn.disabled=true;
        showError(ui.quoteExpired);
        return true;
      }
      if(ui.expires&&!expired()){
        const ttl=Date.parse(ui.expires)-Date.now();
        if(ttl<2147483647)setTimeout(function(){
          if(!approveBtn.disabled)expired();
        },ttl+1);
      }

      function returnToApp(){
        if(new URLSearchParams(window.location.search).get('return')==='app')window.location.href='pasillo://nearby';
      }

      function revealReceipt(authData){
          lockControls();
          clearToken();
          const prepared=cachedPrepared;
          setStage(3);
          setStatus('');
          if (ui.transfer && receiptDoneHeadline) {
            receiptDoneHeadline.hidden = false;
          }
          const delivery=document.getElementById('receipt-delivery');
          if(delivery)delivery.hidden=authData.whatsappReceipt?.ok!==false;
          const view = prepared.customerView;
          if (prepared.sessionKind === 'cctp_convert') {
            const sentLabel = formatFiatAmount(view.sendAmountCents, view.currency);
            const received = authData.received;
            const receivedLabel = received
              ? formatFiatAmount(received.amountCents, received.currency)
              : view.recipientName;
            receiptSummary.textContent = fmt(ui.receiptConfirmedFx, {
              summary: sentLabel + ' → ' + receivedLabel,
            });
          } else if (ui.transfer) {
            const netFormatted = formatFiatAmount(view.receiveAmountCents, view.currency);
            receiptSummary.textContent = fmt(ui.receiptConfirmedTransfer, {
              summary:
                netFormatted +
                ' · ' +
                view.recipientName +
                ' (' +
                view.bankName +
                ' · ' +
                view.destinationCity +
                ')',
            });
          } else if(ui.requested||ui.funded){
            receiptSummary.hidden=true;
          } else if (prepared.sessionKind === 'account_deletion') {
            receiptSummary.textContent = ui.receiptConfirmedAction;
          } else {
            receiptSummary.textContent = fmt(ui.receiptConfirmedAction, {
              summary: view.recipientName,
            });
          }

          let hasReceiptAction = false;
          const refCode =
            typeof authData.referenceCode === 'string' && authData.referenceCode.trim()
              ? authData.referenceCode.trim()
              : '';
          if (refCode && receiptRefWrap && receiptRefCode) {
            receiptRefCode.textContent = refCode;
            receiptRefWrap.hidden = false;
          }
          if (refCode && receiptDownloadLink) {
            const receiptFile=encodeURIComponent(refCode)+'.png';
            const signed='/v1/receipts/'+receiptFile+'?grant=';
            const receiptPngUrl=typeof authData.receiptPngUrl==='string'&&authData.receiptPngUrl.startsWith(signed)&&authData.receiptPngUrl.length>signed.length?
              authData.receiptPngUrl:'/v1/wallet/receipts/'+receiptFile;
            if (typeof receiptDownloadLink.setAttribute === 'function') {
              receiptDownloadLink.setAttribute('href', receiptPngUrl);
              receiptDownloadLink.setAttribute('download', refCode + '.png');
            } else {
              receiptDownloadLink.href = receiptPngUrl;
            }
            receiptDownloadLink.hidden = false;
            hasReceiptAction = true;
          }
          if(paymentShare&&typeof authData.claimUrl==='string'){
            let link;
            try{link=new URL(authData.claimUrl)}catch{link=null}
            if(link&&link.protocol==='https:'&&!link.username&&!link.password&&(link.pathname.startsWith('/pay/')||link.pathname.startsWith('/claim/')||link.pathname==='/wallet/'&&link.hash.startsWith('#claim?'))){
              paymentShare.href='https://wa.me/'+ui.to+'?text='+encodeURIComponent(link.href);
              paymentShare.hidden=false;
              hasReceiptAction=true;
            }
          }
          const referralCode =
            typeof authData.referralCode === 'string' && authData.referralCode.trim()
              ? authData.referralCode.trim()
              : '';
          if (ui.transfer && referralCode && referralShareLink) {
            const shareText = fmt(ui.referralShareMessage, { code: referralCode });
            const waUrl = 'https://wa.me/?text=' + encodeURIComponent(shareText);
            if (typeof referralShareLink.setAttribute === 'function') {
              referralShareLink.setAttribute('href', waUrl);
            } else {
              referralShareLink.href = waUrl;
            }
            referralShareLink.hidden = false;
            hasReceiptAction = true;
          }
          if (receiptActions && hasReceiptAction) {
            receiptActions.hidden = false;
          }

          receiptBox.hidden = false;
          setBusy(true);
          if(ui.transfer||ui.funded)showFlight();
          receiptBox.scrollIntoView?.({block:'nearest'});
          returnToApp();
      }

      approveBtn.addEventListener('click', async function () {
        if(expired())return;
        clearError();
        if (!window.PublicKeyCredential || !navigator.credentials) {
          showError(ui.onboardErrorUnsupported);
          return;
        }
        const token = getToken();
        if (!token) {
          showError(ui.errorInvalidBody);
          return;
        }
        setBusy(true);
        setStage(1);
        let submitting=false;
        try {
          let prepared = cachedPrepared;
          let allowCredentials = cachedAllowCredentials;
          if (!prepared) {
            setStatus(ui.statusSigningFaceId);
            prepared = await loadPrepared(token);
            allowCredentials = Array.isArray(prepared.allowCredentials)
              ? prepared.allowCredentials.map(function (cred) {
                  return { id: base64UrlToUint8Array(cred.id), type: 'public-key' };
                })
              : [];

            if (!prepared.hasRegisteredPasskey || allowCredentials.length === 0) {
              throw new Error(ui.errorInvalidBody);
            }
            cachedPrepared = prepared;
            cachedAllowCredentials = allowCredentials;
          }

          let passkeyProof;
          let stepProofs;
          if (Array.isArray(prepared.steps) && prepared.steps.length > 0) {
            const totalSteps = prepared.steps.length;
            for (let i = cachedStepProofs.length; i < totalSteps; i += 1) {
              const step = prepared.steps[i];
              setStatus(
                totalSteps > 1
                  ? fmt(ui.btnConfirmStep, { step: i + 1, total: totalSteps })
                  : ui.statusSigningFaceId
              );
              try {
                const proof = await signChallenge(
                  step.challengeBase64Url,
                  prepared.rpId,
                  allowCredentials
                );
                cachedStepProofs.push(proof);
              } catch (stepErr) {
                if (cachedStepProofs.length > 0 && cachedStepProofs.length < totalSteps) {
                  const completed = cachedStepProofs.length;
                  const nextStep = completed + 1;
                  setStatus(
                    fmt(ui.stepPromptNext, {
                      step: completed,
                      total: totalSteps,
                      next: nextStep,
                    })
                  );
                  approveBtn.textContent = fmt(ui.btnConfirmStep, {
                    step: nextStep,
                    total: totalSteps,
                  });
                  setBusy(false);
                  return;
                }
                if (stepErr && stepErr.name === 'NotAllowedError') {
                  throw new Error(ui.errorCancelledByUser);
                }
                throw stepErr;
              }
            }
            stepProofs = cachedStepProofs.slice();
            passkeyProof = stepProofs[0];
          } else {
            setStatus(ui.statusSigningFaceId);
            passkeyProof = await signChallenge(
              prepared.webAuthnChallenge,
              prepared.rpId,
              allowCredentials
            );
          }

          if(expired()){
            setStage(0);
            setStatus('');
            cancelBtn.disabled=false;
            return;
          }
          setStage(2);
          setStatus(
            prepared.sessionKind === 'cctp_convert'
              ? ui.statusExecutingFx
              : ui.stageSend || ui.statusExecutingTx
          );

          const payload = {
            token: token,
            customerId: prepared.customerId,
            decision: 'approved',
            passkeyProof: passkeyProof,
          };
          if (stepProofs) {
            payload.stepProofs = stepProofs;
          }

          submitting=true;
          const authRes = await ceremonyFetch(
            '/v1/approvals/' + encodeURIComponent(intentId) + '/authorize',
            {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify(payload),
            }
          );
          const authData = await authRes.json().catch(function () { return null; });
          if(!authData||authRes.status>=500&&!authData.code||['UNVERIFIED_SUBMISSION','EVM_SUBMISSION_UNAVAILABLE'].includes(authData.code)){
            watchCeremony(intentId,'approved',revealReceipt,{uncertain:true});
            return;
          }
          submitting=false;
          if (!authRes.ok || !authData.ok) {
            const refused=authData.code==='SIMULATION_FAILED'&&prepared.sessionKind==='cctp_convert';
            if(refused||authData.code==='REAUTHORIZATION_REQUIRED'){
              cachedStepProofs=[];
              cachedPrepared=null;
              cachedAllowCredentials=null;
              lockControls();
              clearToken();
              setStage(0);
              setStatus('');
              showError(refused?ui.signals.exchange_refused:ui.signals.reauthorization_required);
              return;
            }
            const notSent = typeof authData.retry === 'boolean';
            if (notSent || authRes.status === 401 || authRes.status === 409) {
              cachedStepProofs = [];
              cachedPrepared = null;
              cachedAllowCredentials = null;
              approveBtn.textContent = defaultApproveLabel;
            }
            if (notSent && !authData.retry) {
              lockControls();
              clearToken();
              throw new Error(ui.signals.failed);
            }
            if (notSent)
              throw new Error(authRes.status === 422 ? ui.signals.refused : ui.signals.retry);
            throw new Error(formatAuthorizeError(authRes.status, authData));
          }

          cachedStepProofs = [];
          if(authRes.status===202||['submitted','processing','awaiting_settlement'].includes(authData.status)){
            watchCeremony(intentId,'approved',revealReceipt);
            returnToApp();
            return;
          }
          if(authData.status!=='approved'){
            watchCeremony(intentId,'approved',revealReceipt,{uncertain:true});
            return;
          }
          revealReceipt(authData);
          if(ui.transfer||ui.funded||prepared.sessionKind==='cctp_convert'){
            watchCeremony(intentId,'approved',revealReceipt,{confirmed:true});
          }
        } catch (err) {
          if(submitting){
            watchCeremony(intentId,'approved',revealReceipt,{uncertain:true});
            return;
          }
          setStage(0);
          setStatus('');
          showError(err instanceof Error && err.message ? err.message : ui.errorGeneric);
          setBusy(false);
        }
      });

      cancelBtn.addEventListener('click', async function () {
        clearError();
        setStatus('');
        const token = getToken();
        if (!token) {
          showError(ui.errorInvalidBody);
          return;
        }
        setBusy(true);
        try {
          const prepared = cachedPrepared || (await loadPrepared(token));
          const rejectRes = await ceremonyFetch(
            '/v1/approvals/' + encodeURIComponent(intentId) + '/authorize',
            {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({
                token: token,
                customerId: prepared.customerId,
                decision: 'rejected',
              }),
            }
          );
          const rejectData = await rejectRes.json().catch(function () { return null; });
          if (!rejectRes.ok || !rejectData || !rejectData.ok) {
            throw new Error(
              rejectRes.status === 409 ? usedMessage(rejectData) : ui.errorGeneric
            );
          }
          cachedStepProofs = [];
          lockControls();
          clearToken();
          cancelledBox.hidden = false;
          setBusy(true);
          returnToApp();
        } catch (err) {
          showError(err instanceof Error && err.message ? err.message : ui.errorGeneric);
          setBusy(false);
        }
      });
    })();
  </script>
</body>
</html>`;

  assertFiatCustomerCopy(extractVisibleHtmlText(html));
  return html;
}

interface LegalPageSection {
  readonly heading: string;
  readonly paragraphs: readonly string[];
}

interface LegalPageSpec {
  readonly titleKey: 'legalPrivacyTitle' | 'legalTermsTitle' | 'legalDeletionTitle';
  readonly updated: string;
  readonly summary: string;
  readonly sections: readonly LegalPageSection[];
}

const LEGAL_PAGES: Readonly<Record<'privacy' | 'terms' | 'data-deletion', LegalPageSpec>> = {
  privacy: {
    titleKey: 'legalPrivacyTitle',
    updated: 'January 1, 2027',
    summary:
      'Pasillo provides WhatsApp, web wallet, and mobile (iOS and Android) multicurrency account, nearby transfer, and bill-splitting workflows protected by device passkeys.',
    sections: [
      {
        heading: 'Information We Process',
        paragraphs: [
          'When you message Pasillo on WhatsApp, we process your WhatsApp phone number, profile display name, and message content to respond to your requests and stage operations you initiate.',
          'When you activate and sign in to your wallet, we store your WebAuthn public passkey credential, smart account addresses, short-lived sign-in codes, HTTP-only session records, approval sessions, saved contacts, payment links, merchant charges, nearby meeting sessions, and shared bill splits in our database. Private passkey material remains on your device.',
        ],
      },
      {
        heading: 'Mobile Device Permissions and Local Files',
        paragraphs: [
          'When you send or receive money nearby or join a shared table, the mobile app uses Bluetooth to discover a nearby Pasillo phone and match a confirmation number before opening passkey approval. Being nearby never authorizes a transfer by itself.',
          'When you split a bill from a receipt, the mobile app uses your camera or a photo you pick (microphone access is disabled) and reads the bill on your device first. Only when on-device reading cannot balance the totals does the app upload a resized JPEG (up to 2 MB) to Pasillo, which sends the image bytes to the configured third-party AI vision service (Google Gemini or OpenAI) to extract line items without storing the photo in our database. You can enter a bill total manually instead of scanning a photo.',
          'Temporary copies of bill photos and exported history spreadsheets are deleted when you leave the screen and cleared again each time the mobile app starts.',
        ],
      },
      {
        heading: 'Third-Party Services, Compliance, and Telemetry',
        paragraphs: [
          'Pasillo uses Meta WhatsApp Cloud API to deliver WhatsApp messages, configured AI providers (Google Gemini, OpenAI, or Anthropic, plus ElevenLabs when voice replies are enabled) to process assistant requests and fallback receipt scans, and Didit for identity verification and transaction risk screening when required. Optional cash partners (such as MoneyGram) run separate partner sessions only when enabled and started by you. Confirmed transfers settle on public payment networks (Stellar and, where used, Arc).',
          'When operational telemetry (PostHog) is configured, Pasillo hashes phone numbers and emails with SHA-256 and redacts tokens, keys, and secrets before transmission. The mobile app sets NSPrivacyTracking to false and includes no advertising SDKs. We do not sell personal data or share WhatsApp message content with advertisers.',
        ],
      },
      {
        heading: 'Retention, Sign-Out, Deletion, and Contact',
        paragraphs: [
          'Signing out in the mobile app ends your session on that device, and sending "Pasillo logout" in WhatsApp revokes all active sessions, without deleting your account records.',
          'You may request access to or deletion of off-chain account data at any time by emailing tomas@bufi.tech or following our Data Deletion instructions. Within 7 calendar days after ownership verification, we delete your off-chain profile, sessions, contacts, and assistant memory. De-identified accounting fields (amount, date, status, and transaction hash) remain for completed money movements, database history backups expire within 30 days, and already-broadcast on-chain records cannot be altered.',
        ],
      },
    ],
  },
  terms: {
    titleKey: 'legalTermsTitle',
    updated: 'December 25, 2026',
    summary:
      'These terms govern your use of the Pasillo WhatsApp assistant and passkey approval web pages.',
    sections: [
      {
        heading: 'Self-Custody Authorization',
        paragraphs: [
          'Pasillo never executes a transfer or currency conversion without explicit human confirmation through your device passkey (Face ID, Touch ID, or platform authenticator).',
          'You are responsible for maintaining access to your WhatsApp account and device passkeys.',
        ],
      },
      {
        heading: 'Testnet and Compliance Controls',
        paragraphs: [
          'Sandbox and testnet deployments are provided for evaluation and development. Transactions may be blocked or delayed when automated compliance screening flags elevated risk.',
        ],
      },
      {
        heading: 'Contact',
        paragraphs: ['Questions about these terms may be sent to tomas@bufi.tech.'],
      },
    ],
  },
  'data-deletion': {
    titleKey: 'legalDeletionTitle',
    updated: 'December 25, 2026',
    summary: 'Follow these steps to request deletion of your off-chain Pasillo and WhatsApp data.',
    sections: [
      {
        heading: 'How to Request Deletion',
        paragraphs: [
          'Send an email to tomas@bufi.tech with the subject line "Pasillo Data Deletion" and include the WhatsApp phone number used with Pasillo.',
          'Within 7 calendar days we delete your off-chain WhatsApp mapping, pending approval sessions, conversion history, and local compliance cache from our database and confirm completion by email.',
        ],
      },
      {
        heading: 'On-Chain Records',
        paragraphs: [
          'Transactions already broadcast to public networks cannot be altered or erased, but all off-chain links between your WhatsApp identity and those records are removed upon deletion.',
        ],
      },
    ],
  },
};

export function renderLegalPageHtml(
  slug: keyof typeof LEGAL_PAGES,
  bundle: LocaleBundle,
  explicitLangQuery?: string | null
): string {
  const page = LEGAL_PAGES[slug];
  const msgs = bundle.messages.approval;
  const title = msgs[page.titleKey];
  const langSuffix =
    explicitLangQuery && explicitLangQuery.trim().length > 0
      ? `?lang=${encodeURIComponent(bundle.language)}`
      : '';
  const sectionsHtml = page.sections
    .map(
      (section) =>
        `<section><h2>${escapeHtml(section.heading)}</h2>${section.paragraphs
          .map((paragraph) => `<p>${escapeHtml(paragraph)}</p>`)
          .join('')}</section>`
    )
    .join('');

  return `<!doctype html>
<html lang="${bundle.language}" dir="${bundle.dir}">
<head>
  ${WALLET_HEAD}
  <meta name="description" content="${escapeHtml(page.summary)}" />
  <title>${escapeHtml(title)}</title>
  <style>
    body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; background: #f8fafc; color: #0f172a; line-height: 1.6; }
    main { max-width: 720px; margin: 40px auto; padding: 32px 24px; background: #ffffff; border: 1px solid #e2e8f0; border-radius: 16px; }
    h1 { margin: 0 0 8px; font-size: 28px; }
    h2 { margin: 24px 0 8px; font-size: 18px; }
    p { margin: 0 0 12px; color: #334155; }
    .meta { font-size: 14px; color: #64748b; margin-bottom: 20px; }
    nav { margin-top: 28px; padding-top: 16px; border-top: 1px solid #e2e8f0; font-size: 14px; display: flex; gap: 16px; flex-wrap: wrap; }
    nav a { color: #0f766e; text-decoration: none; font-weight: 600; }
    [dir="rtl"] * { letter-spacing: 0 !important; text-transform: none !important; }
  </style>
</head>
<body>
  <main>
    <h1>${escapeHtml(title)}</h1>
    <p class="meta"><span dir="ltr">${escapeHtml(page.updated)}</span> · <span dir="ltr">tomas@bufi.tech</span></p>
    <p>${escapeHtml(page.summary)}</p>
    ${sectionsHtml}
    <nav>
      <a href="/privacy${langSuffix}">${escapeHtml(msgs.legalNavPrivacy)}</a>
      <a href="/terms${langSuffix}">${escapeHtml(msgs.legalNavTerms)}</a>
      <a href="/data-deletion${langSuffix}">${escapeHtml(msgs.legalNavDeletion)}</a>
    </nav>
  </main>
</body>
</html>`;
}

function paymentPage(
  link: ClaimablePaymentLinkRecord,
  name: string,
  bundle: LocaleBundle,
  kind: 'claim' | 'pay'
) {
  const words = ceremonyCopy(bundle.language);
  const msgs = bundle.messages.approval;
  const claim = kind === 'claim';
  const allowed = link.status === (claim ? 'funded' : 'open');
  const heading = claim ? words.receive : words.payment;
  const from = sanitizeCustomerWarningText(name) || bundle.messages.whatsapp.defaultCustomerName;
  const amount = formatMoneyWithCode(link.amountCents, link.currency, bundle.language);
  const href = `/wallet/?lang=${bundle.language}#${kind}?id=${encodeURIComponent(link.id)}`;
  const rail =
    link.escrowMode === 'bank_deposit'
      ? words.bank
      : link.escrowMode === 'mobile_wallet'
        ? words.mobile
        : link.escrowMode === 'cash_pickup'
          ? words.pickup
          : 'Pasillo';

  const unavailable =
    link.status === 'claimed'
      ? words.alreadyClaimed
      : ['redeeming', 'paying'].includes(link.status)
        ? words.waiting
        : words.unavailableLink;
  const html = `<!doctype html>
<html lang="${bundle.language}" dir="${bundle.dir}">
<head>
  ${WALLET_HEAD}
  <title>${escapeHtml(claim ? msgs.claimPageTitle : msgs.payPageTitle)}</title>
  <style>${ceremonyStyles}</style>
</head>
<body>
  <main class="card">
    <h1>${heading}</h1>
    ${amountHero(claim ? words.receive : msgs.rowYouSend, amount, link.currency)}
    ${detailRow(claim ? words.sender : words.requester, from)}
    ${link.note ? detailRow(words.note, link.note) : ''}
    ${claim ? '' : detailRow(words.delivery, rail)}
    ${detailRow(words.expires, deadline(link.expiresAt, bundle.language))}
    ${
      allowed
        ? `<div class="actions">
      <a id="${kind}-btn" class="cta" href="${escapeHtml(href)}"${claim ? ' hidden' : ''}>${claim ? words.claim : words.review}</a>
    </div>`
        : `<p class="status" role="status">${unavailable}</p>`
    }
    ${claim && allowed ? `<p id="missing-code" class="error" hidden role="alert">${words.noCode}</p>` : ''}
    ${walletFooter(bundle, !allowed)}
  </main>
  ${
    claim
      ? `<script>
    (function(){
      const params=new URLSearchParams(window.location.search);
      const code=(params.get('code')||'').trim();
      const button=document.getElementById('claim-btn');
      if(code)window.history.replaceState(null,'',window.location.pathname+'?lang=${bundle.language}');
      if(button&&/^[a-zA-Z0-9_-]{8,256}$/.test(code)&&params.getAll('code').length===1){
       button.href+='&code='+encodeURIComponent(code);
       button.hidden=false;
      }else if(button)document.getElementById('missing-code').hidden=false;
    })();
  </script>`
      : ''
  }
</body>
</html>`;
  assertFiatCustomerCopy(extractVisibleHtmlText(html));
  return html;
}

export function renderClaimPageHtml(input: {
  readonly link: ClaimablePaymentLinkRecord;
  readonly senderName: string;
  readonly bundle: LocaleBundle;
}): string {
  return paymentPage(input.link, input.senderName, input.bundle, 'claim');
}

export function renderPayPageHtml(input: {
  readonly requestLink: ClaimablePaymentLinkRecord;
  readonly requesterName: string;
  readonly bundle: LocaleBundle;
}): string {
  return paymentPage(input.requestLink, input.requesterName, input.bundle, 'pay');
}
