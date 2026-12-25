import { type AppMessages, getLocaleBundle } from '@stellar-whatsapp/i18n';
import type {
  AlertBannerBlock,
  QuoteCardBlock,
  ReceiptCardBlock,
  ReceiptCardStatus,
  TransferTimelineBlock,
  TransferTimelineStepStatus,
  UiBlock,
  UiSpec,
  UiTone,
} from './json-render';

export const MCP_APP_HTML_MIME_TYPE = 'text/html;profile=mcp-app' as const;

export interface RenderMcpAppHtmlOptions {
  readonly locale?: string;
  readonly title?: string;
}

export interface QuoteCardUiSpecInput extends Omit<QuoteCardBlock, 'type'> {
  readonly title?: string;
  readonly subtitle?: string;
}

export interface ReceiptCardUiSpecInput extends Omit<ReceiptCardBlock, 'type'> {
  readonly title?: string;
  readonly subtitle?: string;
}

export interface TransferTimelineUiSpecInput extends Omit<TransferTimelineBlock, 'type'> {
  readonly specTitle?: string;
  readonly subtitle?: string;
}

const HTML_ESCAPE_MAP: Readonly<Record<string, string>> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => HTML_ESCAPE_MAP[char] ?? char);
}

function serializeSafeJsonForScript(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

function sanitizeSafeHttpUrl(rawUrl: string | undefined): string | null {
  if (!rawUrl) return null;
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

function toneClass(tone: UiTone | undefined): string {
  switch (tone) {
    case 'positive':
      return 'tone-positive';
    case 'warning':
      return 'tone-warning';
    case 'danger':
      return 'tone-danger';
    default:
      return 'tone-neutral';
  }
}

function alertToneClass(tone: AlertBannerBlock['tone']): string {
  switch (tone) {
    case 'danger':
      return 'alert-danger';
    case 'warning':
      return 'alert-warning';
    case 'success':
      return 'alert-success';
    default:
      return 'alert-info';
  }
}

const RECEIPT_STATUS_TONES: Readonly<Record<ReceiptCardStatus, UiTone>> = {
  paid: 'positive',
  processing: 'warning',
  pending: 'neutral',
  failed: 'danger',
};

const TIMELINE_STEP_META: Readonly<
  Record<TransferTimelineStepStatus, { readonly tone: UiTone; readonly marker: string }>
> = {
  completed: { tone: 'positive', marker: '✓' },
  active: { tone: 'warning', marker: '●' },
  pending: { tone: 'neutral', marker: '○' },
  failed: { tone: 'danger', marker: '!' },
};

const INLINE_STYLES = `
:root {
  color-scheme: light;
  --bg: #F6F5F1;
  --surface: #FFFFFF;
  --surface-muted: #FAFAF8;
  --surface-header: #F7F6F3;
  --border: #E6E4DF;
  --border-subtle: #EAE8E3;
  --divider: #F1EFEA;
  --ink: #141413;
  --ink-secondary: #4B4A46;
  --ink-muted: #6E6C66;
  --positive-bg: #EDF3EC;
  --positive-border: #BDD5BC;
  --positive-ink: #2E5D34;
  --warning-bg: #FBF3DB;
  --warning-border: #E5CA78;
  --warning-ink: #8A5A00;
  --danger-bg: #FDEBEC;
  --danger-border: #E9B9BC;
  --danger-ink: #9F2F2D;
  --neutral-bg: #F2F1ED;
  --neutral-border: #E2E0D9;
  --neutral-ink: #4B4A46;
}
* { box-sizing: border-box; }
body {
  margin: 0;
  padding: 16px;
  background: var(--bg);
  color: var(--ink);
  font-family: ui-sans-serif, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
  line-height: 1.45;
  -webkit-font-smoothing: antialiased;
}
code {
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
}
.pasillo-shell {
  max-width: 680px;
  margin: 0 auto;
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: 10px;
  padding: 16px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.spec-header { display: flex; flex-direction: column; gap: 2px; }
.spec-title { margin: 0; font-size: 14px; font-weight: 600; color: var(--ink); }
.spec-subtitle { margin: 0; font-size: 12px; color: var(--ink-muted); }
.section-label {
  font-size: 11px;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: var(--ink-muted);
  margin: 0 0 8px 0;
}
.pill {
  display: inline-block;
  font-size: 10px;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  padding: 2px 7px;
  border-radius: 9999px;
}
.pill-plain {
  display: inline-block;
  font-size: 10px;
  font-weight: 600;
  padding: 2px 7px;
  border-radius: 9999px;
}
[dir="rtl"] .section-label,
[dir="rtl"] .pill {
  text-transform: none;
  letter-spacing: normal;
}
.tone-positive { background: var(--positive-bg); color: var(--positive-ink); }
.tone-warning { background: var(--warning-bg); color: var(--warning-ink); }
.tone-danger { background: var(--danger-bg); color: var(--danger-ink); }
.tone-neutral { background: var(--neutral-bg); color: var(--neutral-ink); }
.tabular { font-variant-numeric: tabular-nums; }
.metric-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(140px, 1fr));
  gap: 8px;
}
.metric-item {
  border: 1px solid var(--border-subtle);
  border-radius: 6px;
  background: var(--surface-muted);
  padding: 10px 12px;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.metric-label { font-size: 11px; color: var(--ink-muted); }
.metric-value { font-size: 16px; font-weight: 600; color: var(--ink); }
.table-wrap {
  overflow-x: auto;
  border: 1px solid var(--border-subtle);
  border-radius: 6px;
}
table { width: 100%; border-collapse: collapse; font-size: 12px; }
thead tr { background: var(--surface-header); border-bottom: 1px solid var(--border-subtle); }
th { text-align: start; padding: 8px 10px; font-size: 11px; font-weight: 600; color: #57554F; }
th.col-end, td.col-end { text-align: end; }
tbody tr { border-bottom: 1px solid var(--divider); }
tbody tr:last-child { border-bottom: none; }
td { padding: 8px 10px; color: var(--ink-secondary); }
td.col-primary { color: var(--ink); font-weight: 500; }
.alert-banner {
  border-radius: 6px;
  padding: 10px 12px;
  display: flex;
  flex-direction: column;
  gap: 4px;
  border: 1px solid var(--neutral-border);
}
.alert-info { background: var(--bg); border-color: var(--neutral-border); color: #2E2D2A; }
.alert-success { background: var(--positive-bg); border-color: var(--positive-border); color: #26502C; }
.alert-warning { background: var(--warning-bg); border-color: var(--warning-border); color: #7D5100; }
.alert-danger { background: var(--danger-bg); border-color: var(--danger-border); color: #872422; }
.alert-top { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.alert-title { font-size: 12px; font-weight: 600; }
.alert-code { font-size: 10px; opacity: 0.85; }
.alert-body { margin: 0; font-size: 12px; line-height: 1.5; }
.approval-card {
  border: 1px solid var(--warning-border);
  background: #FFFDF5;
  border-radius: 8px;
  padding: 12px 14px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.card-surface {
  border: 1px solid var(--border-subtle);
  border-radius: 8px;
  background: var(--surface-muted);
  padding: 14px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.card-surface-white {
  border: 1px solid var(--border-subtle);
  border-radius: 8px;
  background: var(--surface);
  padding: 14px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.row-between {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}
.row-baseline {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}
.inline-group { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.muted-code { font-size: 10px; color: var(--ink-muted); }
.amount-box {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
  gap: 10px;
  background: var(--surface);
  border: 1px solid var(--border-subtle);
  border-radius: 6px;
  padding: 12px;
}
.receipt-summary {
  background: var(--surface-muted);
  border: 1px solid var(--border-subtle);
  border-radius: 6px;
  padding: 12px;
}
.amount-send { font-size: 16px; font-weight: 600; color: var(--ink); }
.amount-receive { font-size: 18px; font-weight: 700; color: var(--positive-ink); }
.amount-receipt { font-size: 18px; font-weight: 700; color: var(--ink); text-align: end; }
.kv-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
  border-top: 1px solid var(--divider);
  padding-top: 8px;
  font-size: 12px;
}
.kv-row { display: flex; justify-content: space-between; gap: 8px; }
.kv-key { color: var(--ink-muted); text-align: start; }
.kv-val { color: var(--ink); font-weight: 500; text-align: end; }
.kv-val-muted { color: #57554F; text-align: end; }
.savings-note {
  background: var(--positive-bg);
  border: 1px solid var(--positive-border);
  color: #26502C;
  border-radius: 6px;
  padding: 7px 10px;
  font-size: 11px;
  font-weight: 500;
}
.referral-strip {
  background: #FFFDF5;
  border: 1px solid var(--warning-border);
  color: #7D5100;
  border-radius: 6px;
  padding: 8px 10px;
  font-size: 11px;
}
.referral-code {
  font-weight: 700;
  padding: 2px 7px;
  border-radius: 9999px;
  background: var(--warning-bg);
  color: #7D5100;
}
.links-row {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
  border-top: 1px solid var(--divider);
  padding-top: 8px;
  font-size: 11px;
}
.links-row a { color: var(--ink); font-weight: 600; text-decoration: underline; }
.timeline-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.timeline-step {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  background: var(--surface);
  border: 1px solid var(--border-subtle);
  border-inline-start-width: 3px;
  border-radius: 6px;
  padding: 9px 11px;
}
.timeline-step.step-completed { border-inline-start-color: var(--positive-border); }
.timeline-step.step-active { border-inline-start-color: var(--warning-border); }
.timeline-step.step-pending { border-inline-start-color: #DEDCD5; }
.timeline-step.step-failed { border-inline-start-color: var(--danger-border); }
.step-dot {
  width: 20px;
  height: 20px;
  border-radius: 9999px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 11px;
  font-weight: 700;
  flex-shrink: 0;
}
.step-body { flex: 1; display: flex; flex-direction: column; gap: 3px; }
.step-label { font-size: 12px; font-weight: 600; color: var(--ink); }
.step-time { font-size: 11px; color: var(--ink-muted); text-align: end; }
.step-detail { font-size: 12px; color: #57554F; }
`.trim();

function renderBlockHtml(block: UiBlock, messages: AppMessages): string {
  const { web } = messages;
  const { remittance, approvalCards } = messages.whatsapp;

  switch (block.type) {
    case 'MetricGrid': {
      const titleHtml = block.title
        ? `<div class="section-label">${escapeHtml(block.title)}</div>`
        : '';
      const itemsHtml = block.items
        .map((item) => {
          const deltaHtml = item.delta
            ? `<span class="pill-plain ${toneClass(item.tone)}">${escapeHtml(item.delta)}</span>`
            : '';
          return `<div class="metric-item"><span class="metric-label">${escapeHtml(item.label)}</span><span class="metric-value tabular">${escapeHtml(item.value)}</span>${deltaHtml}</div>`;
        })
        .join('');
      return `<section data-block-type="MetricGrid">${titleHtml}<div class="metric-grid">${itemsHtml}</div></section>`;
    }

    case 'StatusTable': {
      const titleHtml = block.title
        ? `<div class="section-label">${escapeHtml(block.title)}</div>`
        : '';
      const headerCols = block.columns.map((col) => `<th>${escapeHtml(col)}</th>`).join('');
      const rowsHtml = block.rows
        .map((row) => {
          const cellsHtml = row.cells
            .map(
              (cell, idx) =>
                `<td${idx === 0 ? ' class="col-primary"' : ''}>${escapeHtml(cell)}</td>`
            )
            .join('');
          const statusHtml = row.status
            ? `<span class="pill ${toneClass(row.tone)}">${escapeHtml(row.status)}</span>`
            : '';
          return `<tr data-row-id="${escapeHtml(row.id)}">${cellsHtml}<td class="col-end">${statusHtml}</td></tr>`;
        })
        .join('');
      return `<section data-block-type="StatusTable">${titleHtml}<div class="table-wrap"><table><thead><tr>${headerCols}<th class="col-end">${escapeHtml(web.uiStatusHeader)}</th></tr></thead><tbody>${rowsHtml}</tbody></table></div></section>`;
    }

    case 'AlertBanner': {
      const codeHtml = block.code
        ? `<code class="alert-code">${escapeHtml(block.code)}</code>`
        : '';
      return `<section data-block-type="AlertBanner" role="status" class="alert-banner ${alertToneClass(block.tone)}"><div class="alert-top"><span class="alert-title">${escapeHtml(block.title)}</span>${codeHtml}</div><p class="alert-body">${escapeHtml(block.body)}</p></section>`;
    }

    case 'ApprovalPreview': {
      const statusTone: UiTone =
        block.status === 'pending'
          ? 'warning'
          : block.status === 'approved'
            ? 'positive'
            : 'danger';
      return `<section data-block-type="ApprovalPreview" class="approval-card"><div class="row-between"><div class="inline-group"><span class="pill tone-warning">${escapeHtml(web.oneTapBadge)}</span><code class="muted-code">${escapeHtml(block.actionType)}</code></div><span class="pill ${toneClass(statusTone)}">${escapeHtml(block.status)}</span></div><div class="row-baseline"><div class="step-label">${escapeHtml(block.summary)}</div><div class="tabular" style="font-size:14px;font-weight:600;">${escapeHtml(block.amountDisplay)}</div></div><div class="muted-code">${escapeHtml(web.uiOriginLabel)}: ${escapeHtml(block.sourceChannel)} · ID: <code>${escapeHtml(block.approvalId)}</code></div></section>`;
    }

    case 'QuoteCard': {
      const recipientRow =
        block.recipientName || block.bankOrPartner
          ? `<div class="row-baseline" style="font-size:12px;">${block.recipientName ? `<strong>${escapeHtml(approvalCards.fieldRecipient)}: ${escapeHtml(block.recipientName)}</strong>` : ''}${block.bankOrPartner ? `<span style="color:#57554F;">${escapeHtml(block.bankOrPartner)}</span>` : ''}</div>`
          : '';
      const savingsHtml = block.savingsNote
        ? `<div class="savings-note">${escapeHtml(block.savingsNote)}</div>`
        : '';
      return `<section data-block-type="QuoteCard" class="card-surface"><div class="row-between"><div class="inline-group"><span class="pill tone-neutral" style="color:#141413;">${escapeHtml(block.corridor)}</span><span class="pill-plain tone-positive">${escapeHtml(block.deliveryRail)}</span></div><code class="muted-code">${escapeHtml(block.quoteId)}</code></div>${recipientRow}<div class="amount-box"><div><div class="metric-label">${escapeHtml(remittance.fieldYouSend)}</div><div class="amount-send tabular">${escapeHtml(block.sendDisplay)}</div></div><div><div class="metric-label">${escapeHtml(remittance.fieldAmountReceived)}</div><div class="amount-receive tabular">${escapeHtml(block.receiveDisplay)}</div></div></div><div class="kv-list"><div class="kv-row"><span class="kv-key">${escapeHtml(remittance.fieldEstimatedFee)}</span><span class="kv-val tabular">${escapeHtml(block.feeDisplay)}</span></div><div class="kv-row"><span class="kv-key">FX</span><span class="kv-val tabular">${escapeHtml(block.fxRateDisplay)}</span></div><div class="kv-row"><span class="kv-key">Valid until</span><span class="kv-val-muted tabular">${escapeHtml(block.expiresAt)}</span></div></div>${savingsHtml}</section>`;
    }

    case 'ReceiptCard': {
      const statusTone = RECEIPT_STATUS_TONES[block.status];
      const safeReceiptUrl = sanitizeSafeHttpUrl(block.receiptImageUrl);
      const safeExplorerUrl = sanitizeSafeHttpUrl(block.explorerUrl);
      const referralHtml =
        block.referralCode || block.referralCta
          ? `<div class="referral-strip row-between"><span>${escapeHtml(block.referralCta ?? 'Share your referral code')}</span>${block.referralCode ? `<code class="referral-code">${escapeHtml(block.referralCode)}</code>` : ''}</div>`
          : '';
      const linksHtml =
        safeReceiptUrl || safeExplorerUrl
          ? `<div class="links-row">${safeReceiptUrl ? `<a href="${escapeHtml(safeReceiptUrl)}" target="_blank" rel="noopener noreferrer">${escapeHtml(remittance.viewReceiptAction)}</a>` : ''}${safeExplorerUrl ? `<a href="${escapeHtml(safeExplorerUrl)}" target="_blank" rel="noopener noreferrer">${escapeHtml(web.proofTitle)}</a>` : ''}</div>`
          : '';
      return `<section data-block-type="ReceiptCard" class="card-surface-white"><div class="row-between"><div><div class="spec-title">${escapeHtml(remittance.receiptTitle)}</div><div class="muted-code">${escapeHtml(remittance.fieldReference)}: <code>${escapeHtml(block.referenceCode)}</code></div></div><span class="pill ${toneClass(statusTone)}">${escapeHtml(block.status)}</span></div><div class="receipt-summary row-baseline"><div><div class="spec-title">${escapeHtml(block.recipientName)}</div><div class="spec-subtitle">${escapeHtml(block.destinationDisplay)}</div></div><div class="amount-receipt tabular">${escapeHtml(block.receiveDisplay)}</div></div><div class="kv-list"><div class="kv-row"><span class="kv-key">${escapeHtml(remittance.fieldYouSend)}</span><span class="kv-val tabular">${escapeHtml(block.sendDisplay)}</span></div><div class="kv-row"><span class="kv-key">${escapeHtml(remittance.fieldEstimatedFee)}</span><span class="kv-val tabular">${escapeHtml(block.feeDisplay)}</span></div><div class="kv-row"><span class="kv-key">FX</span><span class="kv-val tabular">${escapeHtml(block.fxRateDisplay)}</span></div><div class="kv-row"><span class="kv-key">Settled</span><span class="kv-val-muted tabular">${escapeHtml(block.settledAt)}</span></div></div>${referralHtml}${linksHtml}</section>`;
    }

    case 'TransferTimeline': {
      const stepsHtml = block.steps
        .map((step) => {
          const meta = TIMELINE_STEP_META[step.status];
          const timeHtml = step.timestamp
            ? `<span class="step-time tabular">${escapeHtml(step.timestamp)}</span>`
            : '';
          const detailHtml = step.detail
            ? `<div class="step-detail">${escapeHtml(step.detail)}</div>`
            : '';
          return `<li data-step-id="${escapeHtml(step.id)}" class="timeline-step step-${escapeHtml(step.status)}"><span class="step-dot ${toneClass(meta.tone)}" aria-hidden="true">${meta.marker}</span><div class="step-body"><div class="row-between"><span class="step-label">${escapeHtml(step.label)}</span><div class="inline-group">${timeHtml}<span class="pill ${toneClass(meta.tone)}">${escapeHtml(step.status)}</span></div></div>${detailHtml}</div></li>`;
        })
        .join('');
      return `<section data-block-type="TransferTimeline" class="card-surface"><div class="row-between"><div class="spec-title">${escapeHtml(block.title)}</div><code class="muted-code">${escapeHtml(block.transferId)}</code></div><ol class="timeline-list">${stepsHtml}</ol></section>`;
    }

    default: {
      const exhaustive: never = block;
      return exhaustive;
    }
  }
}

export function renderUiSpecToMcpAppHtml(spec: UiSpec, options?: RenderMcpAppHtmlOptions): string {
  const bundle = getLocaleBundle(options?.locale, 'en');
  const documentTitle = options?.title ?? spec.title ?? bundle.messages.web.metaTitle;
  const headerHtml =
    spec.title || spec.subtitle
      ? `<header class="spec-header">${spec.title ? `<h1 class="spec-title">${escapeHtml(spec.title)}</h1>` : ''}${spec.subtitle ? `<p class="spec-subtitle">${escapeHtml(spec.subtitle)}</p>` : ''}</header>`
      : '';
  const blocksHtml = spec.blocks.map((block) => renderBlockHtml(block, bundle.messages)).join('');
  const safeSpecJson = serializeSafeJsonForScript(spec);

  return `<!DOCTYPE html>
<html lang="${escapeHtml(bundle.locale)}" dir="${bundle.dir}">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${escapeHtml(documentTitle)}</title>
<style>${INLINE_STYLES}</style>
</head>
<body>
<main class="pasillo-shell" data-json-render-version="${escapeHtml(spec.version)}" data-locale="${escapeHtml(bundle.locale)}" dir="${bundle.dir}">${headerHtml}${blocksHtml}</main>
<script type="application/json" id="pasillo-ui-spec">${safeSpecJson}</script>
</body>
</html>`;
}

export function buildQuoteCardUiSpec(input: QuoteCardUiSpecInput): UiSpec {
  const block: QuoteCardBlock = {
    type: 'QuoteCard',
    quoteId: input.quoteId,
    corridor: input.corridor,
    deliveryRail: input.deliveryRail,
    sendDisplay: input.sendDisplay,
    feeDisplay: input.feeDisplay,
    fxRateDisplay: input.fxRateDisplay,
    receiveDisplay: input.receiveDisplay,
    expiresAt: input.expiresAt,
    ...(input.recipientName !== undefined ? { recipientName: input.recipientName } : {}),
    ...(input.bankOrPartner !== undefined ? { bankOrPartner: input.bankOrPartner } : {}),
    ...(input.savingsNote !== undefined ? { savingsNote: input.savingsNote } : {}),
  };

  return {
    version: '1.0',
    title: input.title ?? `Transfer Quote · ${input.corridor}`,
    subtitle:
      input.subtitle ??
      (input.recipientName ? `${input.recipientName} · ${input.deliveryRail}` : input.deliveryRail),
    blocks: [block],
  };
}

export function buildReceiptCardUiSpec(input: ReceiptCardUiSpecInput): UiSpec {
  const block: ReceiptCardBlock = {
    type: 'ReceiptCard',
    referenceCode: input.referenceCode,
    status: input.status,
    recipientName: input.recipientName,
    destinationDisplay: input.destinationDisplay,
    sendDisplay: input.sendDisplay,
    feeDisplay: input.feeDisplay,
    fxRateDisplay: input.fxRateDisplay,
    receiveDisplay: input.receiveDisplay,
    settledAt: input.settledAt,
    ...(input.referralCode !== undefined ? { referralCode: input.referralCode } : {}),
    ...(input.referralCta !== undefined ? { referralCta: input.referralCta } : {}),
    ...(input.explorerUrl !== undefined ? { explorerUrl: input.explorerUrl } : {}),
    ...(input.receiptImageUrl !== undefined ? { receiptImageUrl: input.receiptImageUrl } : {}),
  };

  return {
    version: '1.0',
    title: input.title ?? `Transfer Receipt · ${input.referenceCode}`,
    subtitle: input.subtitle ?? `${input.recipientName} · ${input.destinationDisplay}`,
    blocks: [block],
  };
}

export function buildTransferTimelineUiSpec(input: TransferTimelineUiSpecInput): UiSpec {
  const block: TransferTimelineBlock = {
    type: 'TransferTimeline',
    transferId: input.transferId,
    title: input.title,
    steps: input.steps,
  };

  return {
    version: '1.0',
    title: input.specTitle ?? input.title,
    subtitle: input.subtitle ?? `Transfer ${input.transferId}`,
    blocks: [block],
  };
}
