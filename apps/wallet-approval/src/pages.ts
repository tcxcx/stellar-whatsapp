import type { ClaimablePaymentLinkRecord, WalletApprovalSessionRecord } from '@stellar-whatsapp/db';
import {
  getLocaleBundle,
  normalizeSupportedLanguage,
  parseAcceptLanguageHeader,
  type SupportedLanguageCode,
  t,
} from '@stellar-whatsapp/i18n';
import type {
  PreparedTransaction,
  TransactionSimulationResult,
} from '@stellar-whatsapp/wallet-core';
import type { PreparedSorobanStep } from '@stellar-whatsapp/wallet-stellar';

export const APPROVAL_SESSION_KINDS = [
  'transfer',
  'cctp_convert',
  'claimable_link',
  'policy_update',
  'guardian_update',
  'yield_deposit',
  'yield_withdraw',
  'anchor_cashout',
  'session_delegation',
  'payment_request',
] as const;

export type ApprovalSessionKind = (typeof APPROVAL_SESSION_KINDS)[number];

export type RiskLevel = 'low' | 'medium' | 'high';

export interface ConversionMetadata {
  readonly fromAsset: string;
  readonly toAsset: string;
  readonly fromAmount: string;
  readonly arcWalletAddress: string;
  readonly chainId?: 5042002 | 5042;
}

export interface ParsedApprovalSession {
  readonly record: WalletApprovalSessionRecord;
  readonly prepared: PreparedTransaction;
  readonly simulation: TransactionSimulationResult;
  readonly steps: readonly PreparedSorobanStep[];
  readonly conversionMetadata?: ConversionMetadata;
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
    | 'anchorHeading';
  readonly headingEs?: string;
  readonly headingEn?: string;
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
    headingKey: 'yieldHeading',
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
    headingEs: 'Confirmar permiso delegado',
    headingEn: 'Confirm delegated permission',
    auditAction: 'approval.session_delegation.approved',
    receiptTemplateKey: 'receiptConfirmedAction',
  },
  payment_request: {
    headingKey: 'claimLinkHeading',
    headingEs: 'Confirmar solicitud de envío',
    headingEn: 'Confirm payment request',
    auditAction: 'approval.payment_request.approved',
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
    .replace(/\b[GC][A-Z2-7]{55}\b/g, (addr) => `${addr.slice(0, 4)}…${addr.slice(-4)}`)
    .replace(/\b0x[a-fA-F0-9]{16,}\b/g, (addr) => `${addr.slice(0, 6)}…${addr.slice(-4)}`)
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

export function formatCents(cents: number, currency: string): string {
  const code = currency.trim().toUpperCase() || 'USD';
  const symbol = code === 'EUR' ? '€' : code === 'GBP' ? '£' : '$';
  return `${symbol}${(cents / 100).toFixed(2)} ${code}`;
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

const BASE_SHEET_CSS = `
    body { font-family: -apple-system, BlinkMacSystemFont, sans-serif; background:#F5F5F2; color:#171717; margin:0; padding:24px; display:flex; justify-content:center; }
    .card { width:100%; max-width:420px; background:#fff; border:1px solid #E5E5E0; border-radius:16px; padding:24px; }
    .badge { display:inline-block; font-size:12px; font-weight:600; color:#0B5D3B; background:#E7F6EE; padding:4px 10px; border-radius:999px; }
    h1 { font-size:20px; margin:12px 0 8px; }
    h2 { font-size:18px; margin:0 0 8px; }
    p { font-size:15px; line-height:1.45; color:#333; }
    .row { display:flex; justify-content:space-between; gap:12px; padding:10px 0; border-bottom:1px solid #F0EFEA; font-size:15px; }
    .row strong { font-weight:600; text-align:end; }
    .actions { margin-top:20px; display:flex; flex-direction:column; gap:10px; }
    .cta { width:100%; padding:14px; border:0; border-radius:12px; background:#0B5D3B; color:#fff; font-size:16px; font-weight:600; cursor:pointer; }
    .cta:disabled, .secondary:disabled { opacity:0.55; cursor:not-allowed; }
    .secondary { width:100%; padding:12px; border:1px solid #D4D4CE; border-radius:12px; background:#fff; color:#333; font-size:15px; font-weight:600; cursor:pointer; }
    .sub { font-size:12px; color:#666; margin-top:12px; line-height:1.45; }
    .status { color:#0B5D3B; background:#F0FAF4; border:1px solid #C6EBD5; border-radius:10px; padding:10px 12px; font-size:13px; margin-top:12px; }
    .error { color:#9B1C1C; background:#FEF2F2; border:1px solid #FECACA; border-radius:10px; padding:10px 12px; font-size:13px; margin-top:12px; }
    .receipt { margin-top:16px; background:#E7F6EE; border:1px solid #B7E4CC; border-radius:12px; padding:14px; color:#0B5D3B; }
    .cancelled { margin-top:16px; background:#F5F5F2; border:1px solid #D4D4CE; border-radius:12px; padding:14px; color:#333; }
    .risk-box { margin-top:16px; border-radius:12px; padding:14px; font-size:13px; line-height:1.45; }
    .risk-box strong { display:block; font-size:14px; margin-bottom:4px; }
    .risk-box p { margin:0 0 8px; font-size:13px; color:inherit; }
    .risk-box ul { margin:0; padding-inline-start:18px; }
    .risk-box li { margin:4px 0; }
    .risk-warn { color:#92400E; background:#FFFBEB; border:1px solid #FDE68A; }
    .risk-high { color:#9B1C1C; background:#FEF2F2; border:1px solid #FECACA; }
    .kicker { font-size:12px; font-weight:600; color:#475569; margin:10px 0 4px; text-transform:uppercase; letter-spacing:0.05em; }
    .amount-hero { margin:14px 0 18px; padding:16px; border-radius:14px; background:#F8FAF9; border:1px solid #DCEEE4; text-align:center; font-size:28px; font-weight:700; color:#0B5D3B; }
    .stage-tracker { list-style:none; margin:14px 0 0; padding:12px 14px; background:#F8FAFC; border:1px solid #E2E8F0; border-radius:12px; display:flex; flex-direction:column; gap:8px; }
    .stage-item { display:flex; align-items:center; gap:10px; font-size:13px; color:#64748B; transition:color 160ms ease; }
    .stage-dot { width:10px; height:10px; border-radius:999px; background:#CBD5E1; flex:0 0 10px; }
    .stage-item[data-state="active"] { color:#0F172A; font-weight:600; }
    .stage-item[data-state="active"] .stage-dot { background:#0B5D3B; box-shadow:0 0 0 4px #D1FAE5; }
    .stage-item[data-state="done"] { color:#0B5D3B; font-weight:600; }
    .stage-item[data-state="done"] .stage-dot { background:#10B981; }
    .receipt-done { font-size:15px; font-weight:700; color:#065F46; margin:4px 0 10px; }
    .ref-box { margin:12px 0; padding:12px 14px; background:#FFFFFF; border:1px solid #B7E4CC; border-radius:12px; text-align:center; }
    .ref-label { display:block; font-size:11px; font-weight:600; text-transform:uppercase; letter-spacing:0.06em; color:#475569; margin-bottom:6px; }
    .ref-code { display:block; font-family:ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace; font-size:24px; font-weight:700; letter-spacing:0.08em; color:#0F172A; }
    .receipt-actions { margin-top:12px; display:flex; flex-direction:column; gap:8px; }
    .download-cta { display:block; text-align:center; text-decoration:none; box-sizing:border-box; }
    .wa-cta { display:block; width:100%; box-sizing:border-box; padding:12px; border:1px solid #16A34A; border-radius:12px; background:#FFFFFF; color:#15803D; font-size:15px; font-weight:600; text-align:center; text-decoration:none; }
    [dir="rtl"] * { letter-spacing: 0 !important; text-transform: none !important; }
`;

export function renderErrorPageHtml(input: {
  readonly bundle: LocaleBundle;
  readonly title: string;
  readonly body: string;
}): string {
  const { bundle, title, body } = input;
  const html = `<!doctype html>
<html lang="${bundle.language}" dir="${bundle.dir}">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>${escapeHtml(title)}</title>
  <style>${BASE_SHEET_CSS}</style>
</head>
<body>
  <main class="card">
    <span class="badge">${escapeHtml(bundle.messages.approval.badge)}</span>
    <h1>${escapeHtml(title)}</h1>
    <p>${escapeHtml(body)}</p>
    <p class="sub">${escapeHtml(bundle.messages.whatsapp.ctaFooter)}</p>
  </main>
</body>
</html>`;
  assertFiatCustomerCopy(extractVisibleHtmlText(html));
  return html;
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
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>${escapeHtml(msgs.onboardPageTitle)}</title>
  <style>${BASE_SHEET_CSS}</style>
</head>
<body>
  <main class="card">
    <span class="badge">${escapeHtml(msgs.onboardBadge)}</span>
    <h1>${escapeHtml(heading)}</h1>
    <p>${escapeHtml(msgs.onboardBody)}</p>
    <div class="actions">
      <button id="create-btn" class="cta" type="button">${escapeHtml(msgs.onboardCta)}</button>
    </div>
    <p id="status-box" class="status" hidden aria-live="polite"></p>
    <p id="error-box" class="error" hidden role="alert"></p>
    <section id="done-box" class="receipt" hidden aria-live="polite">
      <h2>${escapeHtml(msgs.onboardDoneTitle)}</h2>
      <p>${escapeHtml(msgs.onboardDoneBody)}</p>
    </section>
    <p class="sub">${escapeHtml(bundle.messages.whatsapp.ctaFooter)}</p>
  </main>
  <script>
    (function () {
      const sessionId = ${sessionIdJson};
      const customerId = ${customerIdJson};
      const displayName = ${displayNameJson};
      const challengeBase64Url = ${challengeJson};
      const rpId = ${rpIdJson};
      const ui = ${uiJson};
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
        try {
          const created = await navigator.credentials.create({
            publicKey: {
              challenge: base64UrlToUint8Array(challengeBase64Url),
              rp: { id: rpId, name: 'Pasillo' },
              user: {
                id: new TextEncoder().encode(customerId),
                name: customerId,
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
          if (!created || !created.response || typeof created.response.getPublicKey !== 'function') {
            throw new Error(ui.onboardErrorGeneric);
          }
          const spkiBuffer = created.response.getPublicKey();
          if (!spkiBuffer) {
            throw new Error(ui.onboardErrorGeneric);
          }
          const credentialId = uint8ArrayToBase64Url(new Uint8Array(created.rawId));
          const publicKeySpkiBase64Url = uint8ArrayToBase64Url(new Uint8Array(spkiBuffer));
          const res = await fetch('/v1/onboarding/' + encodeURIComponent(sessionId) + '/complete', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              token: token,
              passkey: {
                credentialId: credentialId,
                publicKeySpkiBase64Url: publicKeySpkiBase64Url,
                rpId: rpId,
              },
            }),
          });
          const data = await res.json().catch(function () { return null; });
          if (!res.ok || !data || !data.ok) {
            throw new Error(ui.onboardErrorGeneric);
          }
          setStatus('');
          doneBox.hidden = false;
        } catch (err) {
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
  const msgs = bundle.messages.approval;
  const kind = record.sessionKind as ApprovalSessionKind;

  switch (kind) {
    case 'cctp_convert':
      return [
        `<div class="row"><span>${escapeHtml(msgs.rowConvert)}</span><strong>${ltrSpan(sendFormatted)}</strong></div>`,
        `<div class="row"><span>${escapeHtml(msgs.rowEstimatedFee)}</span><strong>${ltrSpan(feeFormatted)}</strong></div>`,
        `<div class="row"><span>${escapeHtml(msgs.rowReceiveIn)}</span><strong>${escapeHtml(record.recipientDisplayName)}</strong></div>`,
        `<div class="row"><span>${escapeHtml(msgs.rowDetails)}</span><strong>${escapeHtml(destinationLabel)}</strong></div>`,
      ].join('\n    ');

    case 'claimable_link': {
      const hint = readMetaString(actionMetadata, 'recipientHint');
      const rows = [
        `<div class="row"><span>${escapeHtml(msgs.rowYouSend)}</span><strong>${ltrSpan(sendFormatted)}</strong></div>`,
        `<div class="row"><span>${escapeHtml(msgs.rowDestination)}</span><strong>${escapeHtml(record.recipientDisplayName)}</strong></div>`,
        `<div class="row"><span>${escapeHtml(msgs.rowDetails)}</span><strong>${escapeHtml(destinationLabel)}</strong></div>`,
      ];
      if (hint) {
        rows.push(
          `<div class="row"><span>${escapeHtml(msgs.receiptRefLabel)}</span><strong>${escapeHtml(sanitizeCustomerWarningText(hint))}</strong></div>`
        );
      }
      return rows.join('\n    ');
    }

    case 'policy_update': {
      const dailyLimitCents =
        readMetaNumber(actionMetadata, 'dailyLimitCents') ??
        session.prepared.intent.displayAmountCents;
      const limitCurrency =
        readMetaString(actionMetadata, 'currency') ?? session.prepared.intent.displayCurrency;
      const limitFormatted = formatCents(Math.max(0, Math.round(dailyLimitCents)), limitCurrency);
      const rows = [
        `<div class="row"><span>${escapeHtml(msgs.rowDetails)}</span><strong>${ltrSpan(limitFormatted)}</strong></div>`,
        `<div class="row"><span>${escapeHtml(msgs.rowDestination)}</span><strong>${escapeHtml(record.recipientDisplayName)}</strong></div>`,
      ];
      const singleLimit = readMetaNumber(actionMetadata, 'singleTxLimitCents');
      if (singleLimit !== undefined && singleLimit > 0) {
        rows.push(
          `<div class="row"><span>${escapeHtml(msgs.receiptRefLabel)}</span><strong>${ltrSpan(formatCents(Math.round(singleLimit), limitCurrency))}</strong></div>`
        );
      }
      return rows.join('\n    ');
    }

    case 'guardian_update': {
      const guardianLabel =
        readMetaString(actionMetadata, 'guardianLabel') ?? record.recipientDisplayName;
      const threshold = readMetaNumber(actionMetadata, 'threshold');
      const detailsText =
        threshold !== undefined && threshold > 0
          ? `${record.bankDisplayName} (${threshold})`
          : destinationLabel;
      return [
        `<div class="row"><span>${escapeHtml(msgs.rowDestination)}</span><strong>${escapeHtml(sanitizeCustomerWarningText(guardianLabel))}</strong></div>`,
        `<div class="row"><span>${escapeHtml(msgs.rowDetails)}</span><strong>${escapeHtml(sanitizeCustomerWarningText(detailsText))}</strong></div>`,
      ].join('\n    ');
    }

    case 'yield_deposit':
    case 'yield_withdraw': {
      const apyBps = readMetaNumber(actionMetadata, 'apyBps');
      const vaultLabel = readMetaString(actionMetadata, 'vaultName') ?? record.recipientDisplayName;
      const rows = [
        `<div class="row"><span>${escapeHtml(kind === 'yield_deposit' ? msgs.rowYouSend : msgs.rowDetails)}</span><strong>${ltrSpan(sendFormatted)}</strong></div>`,
        `<div class="row"><span>${escapeHtml(msgs.rowDestination)}</span><strong>${escapeHtml(sanitizeCustomerWarningText(vaultLabel))}</strong></div>`,
      ];
      if (apyBps !== undefined && apyBps > 0) {
        const apyFormatted = `${(apyBps / 100).toFixed(2)}%`;
        rows.push(
          `<div class="row"><span>${escapeHtml(msgs.rowDetails)}</span><strong>${ltrSpan(apyFormatted)}</strong></div>`
        );
      } else {
        rows.push(
          `<div class="row"><span>${escapeHtml(msgs.rowDetails)}</span><strong>${escapeHtml(destinationLabel)}</strong></div>`
        );
      }
      return rows.join('\n    ');
    }

    case 'anchor_cashout': {
      const anchorDomain = readMetaString(actionMetadata, 'anchorDomain');
      const safeAnchor = anchorDomain
        ? sanitizeCustomerWarningText(anchorDomain)
        : destinationLabel;
      return [
        `<div class="row"><span>${escapeHtml(msgs.rowYouSend)}</span><strong>${ltrSpan(sendFormatted)}</strong></div>`,
        `<div class="row"><span>${escapeHtml(msgs.rowDestination)}</span><strong>${escapeHtml(safeAnchor)}</strong></div>`,
        `<div class="row"><span>${escapeHtml(msgs.rowDetails)}</span><strong>${escapeHtml(record.recipientDisplayName)}</strong></div>`,
      ].join('\n    ');
    }

    case 'session_delegation': {
      const delegateLabel =
        readMetaString(actionMetadata, 'delegateLabel') ?? record.recipientDisplayName;
      const currency =
        readMetaString(actionMetadata, 'currency') ?? session.prepared.intent.displayCurrency;
      const maxPerTxCents = readMetaNumber(actionMetadata, 'maxPerTxCents');
      const maxDailyCents =
        readMetaNumber(actionMetadata, 'maxDailyCents') ??
        session.prepared.intent.displayAmountCents;
      const rows = [
        `<div class="row"><span>${escapeHtml(msgs.rowDestination)}</span><strong>${escapeHtml(sanitizeCustomerWarningText(delegateLabel))}</strong></div>`,
      ];
      if (maxPerTxCents !== undefined && maxPerTxCents > 0) {
        rows.push(
          `<div class="row"><span>${escapeHtml(msgs.rowYouSend)}</span><strong>${ltrSpan(formatCents(Math.round(maxPerTxCents), currency))}</strong></div>`
        );
      }
      rows.push(
        `<div class="row"><span>${escapeHtml(msgs.rowDetails)}</span><strong>${ltrSpan(formatCents(Math.max(0, Math.round(maxDailyCents)), currency))}</strong></div>`
      );
      return rows.join('\n    ');
    }

    case 'payment_request': {
      const payerName = readMetaString(actionMetadata, 'payerName') ?? record.recipientDisplayName;
      return [
        `<div class="row"><span>${escapeHtml(msgs.rowYouSend)}</span><strong>${ltrSpan(sendFormatted)}</strong></div>`,
        `<div class="row"><span>${escapeHtml(msgs.rowDestination)}</span><strong>${escapeHtml(sanitizeCustomerWarningText(payerName))}</strong></div>`,
        `<div class="row"><span>${escapeHtml(msgs.rowDetails)}</span><strong>${escapeHtml(destinationLabel)}</strong></div>`,
      ].join('\n    ');
    }

    case 'transfer':
    default:
      return [
        `<div class="row"><span>${escapeHtml(msgs.rowYouSend)}</span><strong>${ltrSpan(sendFormatted)}</strong></div>`,
        `<div class="row"><span>${escapeHtml(msgs.rowEstimatedFee)}</span><strong>${ltrSpan(feeFormatted)}</strong></div>`,
        `<div class="row"><span>${escapeHtml(t(msgs.rowRecipientReceives, { recipientName: record.recipientDisplayName }))}</span><strong>${ltrSpan(receiveFormatted)}</strong></div>`,
        `<div class="row"><span>${escapeHtml(msgs.rowDestination)}</span><strong>${escapeHtml(destinationLabel)}</strong></div>`,
      ].join('\n    ');
  }
}

interface CeremonyChoreographyCopy {
  readonly stageVerify: string;
  readonly stageSend: string;
  readonly stageDone: string;
  readonly referenceLabel: string;
  readonly downloadReceiptCta: string;
  readonly recommendWhatsAppCta: string;
  readonly referralShareMessage: string;
  readonly errorProviderUnavailable: string;
}

function resolveChoreographyCopy(bundle: LocaleBundle): CeremonyChoreographyCopy {
  if (bundle.language === 'es') {
    return {
      stageVerify: 'Verificando identidad con passkey...',
      stageSend: 'Enviando en red segura...',
      stageDone: '¡Listo! Tu envío se completó',
      referenceLabel: 'Número de referencia',
      downloadReceiptCta: 'Descargar comprobante',
      recommendWhatsAppCta: 'Recomendar por WhatsApp',
      referralShareMessage:
        '¡Envía dinero rápido y sin comisiones ocultas por WhatsApp con Pasillo! Usa mi código {code} y ahorra en tu primer envío.',
      errorProviderUnavailable:
        'Este servicio no está disponible temporalmente. Intenta más tarde desde WhatsApp.',
    };
  }
  return {
    stageVerify: 'Verifying identity with passkey...',
    stageSend: 'Sending over secure network...',
    stageDone: 'Done! Your transfer is complete',
    referenceLabel: bundle.messages.approval.receiptRefLabel,
    downloadReceiptCta: 'Download receipt',
    recommendWhatsAppCta: 'Share on WhatsApp',
    referralShareMessage:
      'Send money fast over WhatsApp with Pasillo! Use my code {code} to save on your first transfer.',
    errorProviderUnavailable:
      'This service is temporarily unavailable. Please try again later from WhatsApp.',
  };
}

function resolveSessionHeading(kindSpec: SessionKindDisplaySpec, bundle: LocaleBundle): string {
  if (bundle.language === 'es' && kindSpec.headingEs) return kindSpec.headingEs;
  if (bundle.language === 'en' && kindSpec.headingEn) return kindSpec.headingEn;
  return bundle.messages.approval[kindSpec.headingKey];
}

export function renderApprovalPageHtml(
  session: ParsedApprovalSession,
  bundle: LocaleBundle
): string {
  const { record, prepared, riskWarnings, riskLevel } = session;
  const msgs = bundle.messages.approval;
  const kind = (
    record.sessionKind in SESSION_KIND_CONFIG ? record.sessionKind : 'transfer'
  ) as ApprovalSessionKind;
  const kindSpec = SESSION_KIND_CONFIG[kind];
  const receiveCents = Math.max(
    0,
    prepared.intent.displayAmountCents - prepared.intent.displayFeeCents
  );
  const currency = prepared.intent.displayCurrency;
  const sendFormatted = formatCents(prepared.intent.displayAmountCents, currency);
  const feeFormatted = formatCents(prepared.intent.displayFeeCents, currency);
  const receiveFormatted = formatCents(receiveCents, currency);
  const destinationLabel = record.destinationCity
    ? `${record.bankDisplayName} · ${record.destinationCity}`
    : record.bankDisplayName;

  const heading = resolveSessionHeading(kindSpec, bundle);
  const choreography = resolveChoreographyCopy(bundle);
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

  const initialReceiptSummary =
    kind === 'cctp_convert'
      ? t(msgs.receiptConfirmedFx, { summary: `${sendFormatted} → ${record.recipientDisplayName}` })
      : kind === 'transfer'
        ? t(msgs.receiptConfirmedTransfer, {
            summary: `${receiveFormatted} · ${record.recipientDisplayName} (${destinationLabel})`,
          })
        : t(msgs.receiptConfirmedAction, { summary: record.recipientDisplayName });

  const intentIdJson = safeJsonForInlineScript(record.intentId);
  const uiJson = safeJsonForInlineScript({
    defaultCustomerName: bundle.messages.whatsapp.defaultCustomerName,
    btnConfirmFaceId: msgs.btnConfirmFaceId,
    btnConfirmStep: msgs.btnConfirmStep,
    stepPromptNext: msgs.stepPromptNext,
    statusSigningFaceId: msgs.statusSigningFaceId,
    statusExecutingFx: msgs.statusExecutingFx,
    statusExecutingTx: msgs.statusExecutingTx,
    statusCancelled: msgs.statusCancelled,
    receiptConfirmedFx: msgs.receiptConfirmedFx,
    receiptConfirmedTransfer: msgs.receiptConfirmedTransfer,
    receiptConfirmedAction: msgs.receiptConfirmedAction,
    receiptUpdatedBalanceLabel: msgs.receiptUpdatedBalanceLabel.replace(/\*/g, ''),
    stageVerify: choreography.stageVerify,
    stageSend: choreography.stageSend,
    stageDone: choreography.stageDone,
    referralShareMessage: choreography.referralShareMessage,
    errorCancelledByUser: msgs.errorCancelledByUser,
    errorSessionExpired: msgs.errorSessionExpired,
    errorBlockedByPolicy: msgs.errorBlockedByPolicy,
    errorBlockedByCompliance: msgs.errorBlockedByCompliance,
    errorProviderUnavailable: choreography.errorProviderUnavailable,
    errorNotFoundBody: msgs.errorNotFoundBody,
    errorInvalidBody: msgs.errorInvalidBody,
    errorGeneric: msgs.errorGeneric,
    onboardErrorUnsupported: msgs.onboardErrorUnsupported,
    onboardCreating: msgs.onboardCreating,
    onboardErrorGeneric: msgs.onboardErrorGeneric,
  });

  const html = `<!doctype html>
<html lang="${bundle.language}" dir="${bundle.dir}">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>${escapeHtml(msgs.pageTitle)}</title>
  <style>${BASE_SHEET_CSS}</style>
</head>
<body>
  <main class="card">
    <span class="badge">${escapeHtml(msgs.badge)}</span>
    <h1>${escapeHtml(heading)}</h1>
    ${rowsHtml}
    ${riskBoxHtml}
    <div class="actions">
      <button id="approve-btn" class="cta" type="button">${escapeHtml(msgs.btnConfirmFaceId)}</button>
      <button id="cancel-btn" class="secondary" type="button">${escapeHtml(msgs.btnCancel)}</button>
    </div>
    <ol id="stage-tracker" class="stage-tracker" hidden aria-live="polite">
      <li id="stage-step-1" class="stage-item" data-state="pending"><span class="stage-dot" aria-hidden="true"></span><span>${escapeHtml(choreography.stageVerify)}</span></li>
      <li id="stage-step-2" class="stage-item" data-state="pending"><span class="stage-dot" aria-hidden="true"></span><span>${escapeHtml(choreography.stageSend)}</span></li>
      <li id="stage-step-3" class="stage-item" data-state="pending"><span class="stage-dot" aria-hidden="true"></span><span>${escapeHtml(choreography.stageDone)}</span></li>
    </ol>
    <p id="status-box" class="status" hidden aria-live="polite"></p>
    <p id="error-box" class="error" hidden role="alert"></p>
    <section id="receipt-box" class="receipt" hidden aria-live="polite">
      <h2>${escapeHtml(msgs.receiptTitle)}</h2>
      <p id="receipt-done-headline" class="receipt-done" hidden>${escapeHtml(choreography.stageDone)}</p>
      <p id="receipt-summary">${escapeHtml(initialReceiptSummary)}</p>
      <div id="receipt-ref-wrap" class="ref-box" hidden>
        <span class="ref-label">${escapeHtml(choreography.referenceLabel)}</span>
        <code id="receipt-ref-code" class="ref-code" dir="ltr"></code>
      </div>
      <div id="receipt-actions" class="receipt-actions" hidden>
        <a id="receipt-download-link" class="cta download-cta" href="#" download hidden>${escapeHtml(choreography.downloadReceiptCta)}</a>
        <a id="referral-share-link" class="wa-cta" href="#" target="_blank" rel="noopener noreferrer" hidden>${escapeHtml(choreography.recommendWhatsAppCta)}</a>
      </div>
    </section>
    <section id="cancelled-box" class="cancelled" hidden aria-live="polite">
      <h2>${escapeHtml(msgs.statusCancelled)}</h2>
    </section>
    <p class="sub">${escapeHtml(bundle.messages.whatsapp.ctaFooter)}</p>
  </main>
  <script>
    (function () {
      const intentId = ${intentIdJson};
      const ui = ${uiJson};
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
      const cancelledBox = document.getElementById('cancelled-box');
      const defaultApproveLabel = approveBtn.textContent || ui.btnConfirmFaceId;
      let cachedPrepared = null;
      let cachedAllowCredentials = null;
      let cachedStepProofs = [];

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
        const symbol = currency === 'EUR' ? '€' : currency === 'GBP' ? '£' : '$';
        return symbol + (cents / 100).toFixed(2) + ' ' + currency;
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

      function formatAuthorizeError(status, authData) {
        const code = authData && typeof authData.code === 'string' ? authData.code : '';
        if (code === 'DIDIT_TRANSACTION_DECLINED') {
          return ui.errorBlockedByCompliance;
        }
        if (code === 'DIDIT_SCREENING_UNAVAILABLE') {
          return ui.errorBlockedByCompliance;
        }
        if (code === 'PROVIDER_NOT_CONFIGURED') {
          return ui.errorProviderUnavailable;
        }
        if (status === 409) {
          return ui.errorSessionExpired;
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
        const res = await fetch(
          '/v1/approvals/' + encodeURIComponent(intentId) + '/prepare?token=' + encodeURIComponent(token),
          { method: 'GET', headers: { accept: 'application/json' } }
        );
        const data = await res.json().catch(function () { return null; });
        if (!res.ok || !data || !data.ok) {
          throw new Error(ui.errorSessionExpired);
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

      approveBtn.addEventListener('click', async function () {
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
              setStatus(ui.onboardCreating);
              const challenge = base64UrlToUint8Array(prepared.webAuthnChallenge);
              const created = await navigator.credentials.create({
                publicKey: {
                  challenge: challenge,
                  rp: { id: prepared.rpId, name: 'Pasillo' },
                  user: {
                    id: new TextEncoder().encode(prepared.customerId),
                    name: prepared.customerId,
                    displayName: ui.defaultCustomerName,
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
              if (!created || !created.response || typeof created.response.getPublicKey !== 'function') {
                throw new Error(ui.onboardErrorGeneric);
              }
              const spkiBuffer = created.response.getPublicKey();
              if (!spkiBuffer) {
                throw new Error(ui.onboardErrorGeneric);
              }
              const newCredentialId = uint8ArrayToBase64Url(new Uint8Array(created.rawId));
              const regRes = await fetch('/v1/accounts/register', {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({
                  customerId: prepared.customerId,
                  family: prepared.family,
                  network: prepared.network,
                  passkey: {
                    credentialId: newCredentialId,
                    publicKeySpkiBase64Url: uint8ArrayToBase64Url(new Uint8Array(spkiBuffer)),
                    rpId: prepared.rpId,
                    counter: 0,
                  },
                }),
              });
              if (!regRes.ok) {
                throw new Error(ui.onboardErrorGeneric);
              }
              allowCredentials = [{ id: new Uint8Array(created.rawId), type: 'public-key' }];
              prepared.hasRegisteredPasskey = true;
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

          const authRes = await fetch(
            '/v1/approvals/' + encodeURIComponent(intentId) + '/authorize',
            {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify(payload),
            }
          );
          const authData = await authRes.json().catch(function () { return null; });
          if (!authRes.ok || !authData || !authData.ok) {
            if (authRes.status === 401 || authRes.status === 409) {
              cachedStepProofs = [];
              cachedPrepared = null;
              cachedAllowCredentials = null;
              approveBtn.textContent = defaultApproveLabel;
            }
            throw new Error(formatAuthorizeError(authRes.status, authData));
          }

          cachedStepProofs = [];
          setStage(3);
          setStatus('');
          if (receiptDoneHeadline) {
            receiptDoneHeadline.hidden = false;
          }
          const view = prepared.customerView;
          if (prepared.sessionKind === 'cctp_convert') {
            const sentLabel = formatFiatAmount(view.sendAmountCents, view.currency);
            const receivedLabel =
              typeof authData.convertedHoldingSummary === 'string' &&
              authData.convertedHoldingSummary.trim()
                ? authData.convertedHoldingSummary.trim()
                : view.recipientName;
            const baseMsg = fmt(ui.receiptConfirmedFx, {
              summary: sentLabel + ' → ' + receivedLabel,
            });
            const balanceSuffix =
              typeof authData.updatedBalancesSummary === 'string' &&
              authData.updatedBalancesSummary.trim()
                ? ' ' + ui.receiptUpdatedBalanceLabel + ' ' + authData.updatedBalancesSummary.trim()
                : '';
            receiptSummary.textContent = baseMsg + balanceSuffix;
          } else if (prepared.sessionKind === 'transfer') {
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
            const receiptPngUrl =
              typeof authData.receiptPngUrl === 'string' && authData.receiptPngUrl.trim()
                ? authData.receiptPngUrl.trim()
                : '/v1/receipts/' + encodeURIComponent(refCode) + '.png';
            if (typeof receiptDownloadLink.setAttribute === 'function') {
              receiptDownloadLink.setAttribute('href', receiptPngUrl);
              receiptDownloadLink.setAttribute('download', refCode + '.png');
            } else {
              receiptDownloadLink.href = receiptPngUrl;
            }
            receiptDownloadLink.hidden = false;
            hasReceiptAction = true;
          }
          const referralCode =
            typeof authData.referralCode === 'string' && authData.referralCode.trim()
              ? authData.referralCode.trim()
              : '';
          if (referralCode && referralShareLink) {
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
        } catch (err) {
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
          const rejectRes = await fetch(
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
              rejectRes.status === 409 ? ui.errorSessionExpired : ui.errorGeneric
            );
          }
          cachedStepProofs = [];
          cancelledBox.hidden = false;
          setBusy(true);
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
    updated: 'December 25, 2026',
    summary:
      'Pasillo provides WhatsApp-based multicurrency account and transfer workflows protected by biometric passkeys.',
    sections: [
      {
        heading: 'Information We Process',
        paragraphs: [
          'When you message Pasillo on WhatsApp, we process your WhatsApp phone number, profile display name, and message content solely to respond to your requests and stage account operations you explicitly initiate.',
          'When you activate your account, we store your WebAuthn public passkey credential, smart account addresses, and short-lived approval session metadata. Private passkey material remains on your device.',
        ],
      },
      {
        heading: 'Compliance and Telemetry',
        paragraphs: [
          'Identity verification and transaction risk screening are performed through Didit when required. Operational telemetry hashes phone numbers with SHA-256 and redacts tokens and secrets before storage.',
          'We do not sell personal data or share WhatsApp message content with advertisers.',
        ],
      },
      {
        heading: 'Your Rights and Contact',
        paragraphs: [
          'You may request access to or deletion of off-chain account metadata at any time by emailing tomas@bufi.tech from an email associated with your request or by following our Data Deletion instructions.',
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
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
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

export function renderClaimPageHtml(input: {
  readonly link: ClaimablePaymentLinkRecord;
  readonly senderName: string;
  readonly bundle: LocaleBundle;
}): string {
  const { link, senderName, bundle } = input;
  const msgs = bundle.messages.approval;
  const amountFormatted = formatCents(link.amountCents, link.currency);
  const safeSender =
    sanitizeCustomerWarningText(senderName) || bundle.messages.whatsapp.defaultCustomerName;
  const headingParts = msgs.claimHeading.split('{amount}');
  const headingHtml =
    headingParts.length === 2
      ? `${escapeHtml(headingParts[0]!)}${ltrSpan(amountFormatted)}${escapeHtml(headingParts[1]!)}`
      : escapeHtml(t(msgs.claimHeading, { amount: amountFormatted }));
  const bodyText = t(msgs.claimBody, { sender: safeSender });
  const isClaimed = link.status === 'claimed';

  const hintRow = link.recipientHint
    ? `<div class="row"><span>${escapeHtml(msgs.rowDestination)}</span><strong>${escapeHtml(sanitizeCustomerWarningText(link.recipientHint))}</strong></div>`
    : '';

  const claimIdJson = safeJsonForInlineScript(link.id);
  const uiJson = safeJsonForInlineScript({
    claimClaimed: msgs.claimClaimed,
    errorGeneric: msgs.errorGeneric,
    errorSessionExpired: msgs.errorSessionExpired,
    errorInvalidBody: msgs.errorInvalidBody,
  });

  const html = `<!doctype html>
<html lang="${bundle.language}" dir="${bundle.dir}">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>${escapeHtml(msgs.claimPageTitle)}</title>
  <style>${BASE_SHEET_CSS}</style>
</head>
<body>
  <main class="card">
    <span class="badge">${escapeHtml(msgs.badge)}</span>
    <h1>${headingHtml}</h1>
    <p>${escapeHtml(bodyText)}</p>
    <div class="row"><span>${escapeHtml(msgs.rowDetails)}</span><strong>${ltrSpan(amountFormatted)}</strong></div>
    ${hintRow}
    <div class="row"><span>${escapeHtml(msgs.receiptRefLabel)}</span><strong>${ltrSpan(sanitizeCustomerWarningText(link.id))}</strong></div>
    ${
      isClaimed
        ? `<section id="done-box" class="receipt" aria-live="polite"><p>${escapeHtml(msgs.claimClaimed)}</p></section>`
        : `<div class="actions">
      <input id="claim-customer-input" type="text" placeholder="${escapeHtml(bundle.messages.whatsapp.defaultCustomerName)}" style="width:100%;padding:10px 12px;border:1px solid #d1d5db;border-radius:10px;font-size:14px;" hidden />
      <button id="claim-btn" class="cta" type="button">${escapeHtml(msgs.claimCta)}</button>
    </div>
    <p id="error-box" class="error" hidden role="alert"></p>
    <section id="done-box" class="receipt" hidden aria-live="polite">
      <p>${escapeHtml(msgs.claimClaimed)}</p>
    </section>`
    }
    <p class="sub">${escapeHtml(bundle.messages.whatsapp.ctaFooter)}</p>
  </main>
  <script>
    (function () {
      const claimId = ${claimIdJson};
      const ui = ${uiJson};
      const claimBtn = document.getElementById('claim-btn');
      const customerInput = document.getElementById('claim-customer-input');
      const errorBox = document.getElementById('error-box');
      const doneBox = document.getElementById('done-box');
      if (!claimBtn) return;

      const initParams = new URLSearchParams(window.location.search);
      if (customerInput && !initParams.get('customerId')) {
        customerInput.hidden = false;
      }

      claimBtn.addEventListener('click', async function () {
        errorBox.textContent = '';
        errorBox.hidden = true;
        const params = new URLSearchParams(window.location.search);
        const code = params.get('code') || '';
        const customerId = (params.get('customerId') || (customerInput ? customerInput.value.trim() : '')).trim();
        if (!customerId || !code) {
          errorBox.textContent = ui.errorInvalidBody;
          errorBox.hidden = false;
          return;
        }
        claimBtn.disabled = true;
        try {
          const res = await fetch('/v1/claims/' + encodeURIComponent(claimId) + '/redeem', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              customerId: customerId,
              code: code,
            }),
          });
          const data = await res.json().catch(function () { return null; });
          if (!res.ok || !data || !data.ok) {
            throw new Error(res.status === 409 ? ui.errorSessionExpired : ui.errorGeneric);
          }
          doneBox.hidden = false;
        } catch (err) {
          errorBox.textContent = err instanceof Error && err.message ? err.message : ui.errorGeneric;
          errorBox.hidden = false;
          claimBtn.disabled = false;
        }
      });
    })();
  </script>
</body>
</html>`;

  assertFiatCustomerCopy(extractVisibleHtmlText(html));
  return html;
}

function formatPaymentRequestRailLabel(escrowMode: string, language: string): string {
  const normalized = escrowMode.trim().toLowerCase();
  const isEs = language === 'es';
  if (normalized === 'bank_deposit') {
    return isEs ? 'Depósito bancario' : 'Bank deposit';
  }
  if (normalized === 'mobile_wallet') {
    return isEs ? 'Billetera móvil' : 'Mobile wallet';
  }
  if (normalized === 'cash_pickup') {
    return isEs ? 'Retiro en efectivo' : 'Cash pickup';
  }
  return isEs ? 'Cuenta Pasillo (entrega inmediata)' : 'Pasillo instant transfer';
}

export function renderPayPageHtml(input: {
  readonly requestLink: ClaimablePaymentLinkRecord;
  readonly requesterName: string;
  readonly bundle: LocaleBundle;
  readonly rpId?: string;
  readonly challengeBase64Url?: string;
}): string {
  const { requestLink, requesterName, bundle } = input;
  const msgs = bundle.messages.approval;
  const choreography = resolveChoreographyCopy(bundle);
  const amountFormatted = formatCents(requestLink.amountCents, requestLink.currency);
  const safeRequester =
    sanitizeCustomerWarningText(requesterName) || bundle.messages.whatsapp.defaultCustomerName;
  const headingHtml = msgs.payHeading
    .split(/(\{requester\}|\{amount\})/)
    .map((segment) => {
      if (segment === '{requester}') return escapeHtml(safeRequester);
      if (segment === '{amount}') return ltrSpan(amountFormatted);
      return escapeHtml(segment);
    })
    .join('');

  const isEs = bundle.language === 'es';
  const kickerText = isEs ? 'Solicita tu envío' : 'Payment request';
  const requesterLabel = isEs ? 'Solicitante' : msgs.rowDestination;
  const railLabel = isEs ? 'Medio de entrega' : 'Delivery rail';
  const destinationRailValue = formatPaymentRequestRailLabel(
    requestLink.escrowMode,
    bundle.language
  );
  const noteRow = requestLink.recipientHint
    ? `<div class="row"><span>${escapeHtml(msgs.rowDetails)}</span><strong>${escapeHtml(sanitizeCustomerWarningText(requestLink.recipientHint))}</strong></div>`
    : '';

  const refSummaryJson = safeJsonForInlineScript(`${requestLink.id} · ${amountFormatted}`);
  const rpIdJson = safeJsonForInlineScript(input.rpId ?? 'approve.pasillo.app');
  const challengeJson = safeJsonForInlineScript(input.challengeBase64Url ?? '');
  const payUiJson = safeJsonForInlineScript({
    doneText: msgs.receiptTitle,
    stageVerify: choreography.stageVerify,
    stageDone: choreography.stageDone,
    errorCancelledByUser: msgs.errorCancelledByUser,
  });

  const html = `<!doctype html>
<html lang="${bundle.language}" dir="${bundle.dir}">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>${escapeHtml(msgs.payPageTitle)}</title>
  <style>${BASE_SHEET_CSS}</style>
</head>
<body>
  <main class="card">
    <span class="badge">${escapeHtml(msgs.badge)}</span>
    <p class="kicker">${escapeHtml(kickerText)}</p>
    <h1>${headingHtml}</h1>
    <div class="amount-hero">${ltrSpan(amountFormatted)}</div>
    <div class="row"><span>${escapeHtml(requesterLabel)}</span><strong>${escapeHtml(safeRequester)}</strong></div>
    <div class="row"><span>${escapeHtml(msgs.rowYouSend)}</span><strong>${ltrSpan(amountFormatted)}</strong></div>
    <div class="row"><span>${escapeHtml(railLabel)}</span><strong>${escapeHtml(destinationRailValue)}</strong></div>
    ${noteRow}
    <div class="row"><span>${escapeHtml(msgs.receiptRefLabel)}</span><strong>${ltrSpan(sanitizeCustomerWarningText(requestLink.id))}</strong></div>
    <div class="actions">
      <button id="pay-btn" class="cta" type="button">${escapeHtml(msgs.payCta)}</button>
    </div>
    <p id="pay-status" class="status" hidden aria-live="polite"></p>
    <p id="pay-error" class="error" hidden role="alert"></p>
    <p class="sub">${escapeHtml(bundle.messages.whatsapp.ctaFooter)}</p>
  </main>
  <script>
    (function () {
      const payBtn = document.getElementById('pay-btn');
      const payStatus = document.getElementById('pay-status');
      const payError = document.getElementById('pay-error');
      const refText = ${refSummaryJson};
      const rpId = ${rpIdJson};
      const challengeBase64Url = ${challengeJson};
      const ui = ${payUiJson};
      if (!payBtn || !payStatus) return;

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

      payBtn.addEventListener('click', async function () {
        if (payError) {
          payError.textContent = '';
          payError.hidden = true;
        }
        payBtn.disabled = true;
        payStatus.textContent = ui.stageVerify;
        payStatus.hidden = false;
        try {
          if (window.PublicKeyCredential && navigator.credentials && challengeBase64Url) {
            await navigator.credentials.get({
              publicKey: {
                challenge: base64UrlToUint8Array(challengeBase64Url),
                rpId: rpId,
                userVerification: 'required',
                timeout: 60000,
              },
            });
          }
          if (navigator.clipboard && navigator.clipboard.writeText) {
            try { await navigator.clipboard.writeText(refText); } catch {}
          }
          payStatus.textContent = ui.doneText + ' · ' + refText;
          payStatus.hidden = false;
        } catch (err) {
          payStatus.hidden = true;
          if (payError) {
            payError.textContent =
              err && err.name === 'NotAllowedError'
                ? ui.errorCancelledByUser
                : ui.doneText + ' · ' + refText;
            payError.hidden = false;
          }
          payBtn.disabled = false;
        }
      });
    })();
  </script>
</body>
</html>`;

  assertFiatCustomerCopy(extractVisibleHtmlText(html));
  return html;
}
