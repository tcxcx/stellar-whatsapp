import { paymentQrPath, type ReceiptCardDetails } from './spec';
import { connectMcpView } from './mcp-app-bridge';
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
  WalletInsightsCardBlock,
} from './json-render';

export const MCP_APP_HTML_MIME_TYPE = 'text/html;profile=mcp-app' as const;

export interface RenderMcpAppHtmlOptions {
  readonly resourceUri?: string;
  readonly whatsappNumber?: string;
  readonly locale?: string;
  readonly title?: string;
}

export interface QuoteCardUiSpecInput extends Omit<QuoteCardBlock, 'type'> {
  readonly title?: string;
  readonly subtitle?: string;
}

export type ReceiptCardUiSpecInput = ReceiptCardDetails & {
  readonly title?: string;
  readonly subtitle?: string;
};

export interface TransferTimelineUiSpecInput extends Omit<TransferTimelineBlock, 'type'> {
  readonly specTitle?: string;
  readonly subtitle?: string;
}

export interface WalletInsightsCardUiSpecInput extends Omit<WalletInsightsCardBlock, 'type'> {
  readonly title?: string;
  readonly subtitle?: string;
}

function serializeSafeJsonForScript(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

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
.insights-card {
  background: radial-gradient(ellipse 90% 48% at 50% 0%, rgba(114, 39, 255, 0.24), transparent 65%), #0B0819;
  border: 1px solid rgba(176, 138, 255, 0.28);
  border-radius: 14px;
  padding: 16px;
  color: #F4F1FA;
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.insights-kicker {
  font-size: 11px;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: #E7DEFC;
}
.insights-badge {
  display: inline-block;
  font-size: 10px;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  padding: 2px 8px;
  border-radius: 9999px;
}
.insights-badge-live {
  background: rgba(114, 39, 255, 0.28);
  border: 1px solid rgba(176, 138, 255, 0.42);
  color: #E7DEFC;
}
.insights-badge-unlinked {
  background: rgba(251, 191, 36, 0.16);
  border: 1px solid rgba(253, 230, 138, 0.3);
  color: #FDE68A;
}
[dir="rtl"] .insights-kicker,
[dir="rtl"] .insights-badge {
  text-transform: none;
  letter-spacing: normal;
}
.insights-panel {
  background: rgba(255, 255, 255, 0.04);
  border: 1px solid rgba(231, 222, 252, 0.12);
  border-radius: 10px;
  padding: 12px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.insights-label { font-size: 11px; color: #E7DEFC; opacity: 0.8; }
.insights-hero { font-size: 24px; font-weight: 700; color: #F4F1FA; }
.insights-stat { font-size: 22px; font-weight: 700; color: #F4F1FA; }
.insights-substat { font-size: 15px; font-weight: 600; color: #F4F1FA; }
.insights-balance-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(130px, 1fr));
  gap: 8px;
  border-top: 1px solid rgba(231, 222, 252, 0.1);
  padding-top: 10px;
}
.insights-apy {
  display: inline-block;
  font-size: 10px;
  font-weight: 600;
  padding: 1px 6px;
  border-radius: 9999px;
  background: rgba(176, 138, 255, 0.2);
  color: #B08AFF;
}
.insights-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
  gap: 10px;
}
.insights-pill {
  display: inline-block;
  font-size: 10px;
  font-weight: 600;
  padding: 2px 7px;
  border-radius: 9999px;
}
.insights-tone-positive {
  background: rgba(52, 211, 153, 0.16);
  border: 1px solid rgba(134, 239, 172, 0.3);
  color: #86EFAC;
}
.insights-tone-warning {
  background: rgba(251, 191, 36, 0.16);
  border: 1px solid rgba(253, 230, 138, 0.3);
  color: #FDE68A;
}
.insights-tone-danger {
  background: rgba(248, 113, 113, 0.18);
  border: 1px solid rgba(252, 165, 165, 0.3);
  color: #FCA5A5;
}
.insights-tone-neutral {
  background: rgba(176, 138, 255, 0.16);
  border: 1px solid rgba(176, 138, 255, 0.28);
  color: #E7DEFC;
}
.insights-bars {
  display: grid;
  gap: 6px;
  align-items: end;
  padding-top: 4px;
}
.insights-bar-col {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 4px;
}
.insights-dot-stack {
  display: flex;
  flex-direction: column;
  gap: 3px;
  align-items: center;
}
.insights-dot {
  width: 8px;
  height: 8px;
  border-radius: 9999px;
  background: rgba(231, 222, 252, 0.14);
}
.insights-dot-lit { background: #7227FF; }
.insights-dot-peak {
  background: #B08AFF;
  box-shadow: 0 0 8px rgba(176, 138, 255, 0.7);
}
.insights-bar-track {
  width: 100%;
  height: 3px;
  border-radius: 9999px;
  background: rgba(231, 222, 252, 0.12);
  overflow: hidden;
}
.insights-bar-fill { height: 100%; background: #7227FF; }
.insights-bar-fill-peak { height: 100%; background: #B08AFF; }
.insights-day-label { font-size: 10px; font-weight: 500; color: #E7DEFC; }
.insights-day-peak { font-size: 10px; font-weight: 700; color: #B08AFF; }
.insights-matrix {
  display: grid;
  grid-template-columns: repeat(7, minmax(0, 1fr));
  gap: 6px;
  padding-top: 2px;
}
.insights-matrix-dot {
  width: 10px;
  height: 10px;
  border-radius: 9999px;
  justify-self: center;
  background: rgba(231, 222, 252, 0.14);
}
.insights-matrix-lit { background: #7227FF; }
.insights-matrix-lead {
  background: #B08AFF;
  box-shadow: 0 0 8px rgba(176, 138, 255, 0.75);
}
.insights-cat-list { display: flex; flex-direction: column; gap: 8px; }
.insights-cat-row { display: flex; flex-direction: column; gap: 4px; }
.insights-cat-head {
  display: flex;
  justify-content: space-between;
  gap: 8px;
  font-size: 12px;
}
.insights-cat-name { color: #E7DEFC; text-align: start; }
.insights-cat-val { color: #F4F1FA; font-weight: 600; text-align: end; }
.insights-cat-track {
  width: 100%;
  height: 4px;
  border-radius: 9999px;
  background: rgba(231, 222, 252, 0.12);
  overflow: hidden;
}
.insights-cat-fill {
  height: 100%;
  border-radius: 9999px;
  background: linear-gradient(90deg, #7227FF, #B08AFF);
}
.insights-trend-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(110px, 1fr));
  gap: 8px;
}
.insights-trend-item {
  background: rgba(11, 8, 25, 0.55);
  border: 1px solid rgba(231, 222, 252, 0.1);
  border-radius: 8px;
  padding: 8px 10px;
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.insights-trend-rate { font-size: 11px; font-weight: 600; color: #B08AFF; }
.insights-note {
  background: rgba(176, 138, 255, 0.1);
  border: 1px solid rgba(176, 138, 255, 0.22);
  border-radius: 8px;
  padding: 8px 10px;
  font-size: 11px;
  color: #E7DEFC;
  line-height: 1.45;
}
.pay-qr{margin:8px auto;text-align:center}
.pay-qr svg{display:block;width:min(246px,100%);margin:0 auto;border-radius:14px;box-shadow:0 8px 24px #2619600c}
.pay-qr figcaption{margin:14px 0 0;color:var(--ink-secondary);font-size:13px}
.row-action, .row-ref {
 display:block; margin:3px 0 0; margin-inline-start:auto;
 color:var(--ink-secondary);font-size:12px;font-weight:600;
 background:none;border:0;padding:6px 0;white-space:nowrap;
}
.row-action {cursor:pointer;min-height:32px;color:#5822cd}
.row-action:hover {text-decoration:underline;text-underline-offset:3px}
.row-action:focus-visible {outline:2px solid #9262f1;outline-offset:2px}
.pasillo-controls{max-width:680px;margin:10px auto 0;display:flex;align-items:center;gap:12px;font-size:12px;color:var(--ink-secondary)}
.pasillo-controls span{flex:1}
.pasillo-controls button{font:inherit;font-weight:600;cursor:pointer;color:#fff;background:#5822cd;border:0;border-radius:22px;padding:10px 16px;min-height:40px}
.pasillo-controls button:disabled{opacity:.6;cursor:wait}
.pasillo-controls button:focus-visible{outline:3px solid #ac86fe;outline-offset:2px}
#pasillo-connect{background:#14392d;color:#dbffec}
#pasillo-connect svg{height:17px;width:17px;margin-inline-end:6px;vertical-align:-4px}
#pasillo-refresh{color:var(--ink);border:1px solid var(--border);background:var(--surface)}
.pasillo-shell{overflow-wrap:anywhere;border-radius:20px}
.insights-card{border-radius:17px}
.insights-intro{min-height:120px;justify-content:center;padding:20px}
.insights-intro p{font-size:14px;line-height:1.55;margin:0;color:#e7defc}
.insights-intro .insights-badge{align-self:flex-start}
@media (prefers-color-scheme:dark){
 :root{color-scheme:dark;--bg:#080610;--surface:#120e20;--surface-muted:#1a1528;--surface-header:#211935;--border:#382a57;--border-subtle:#2c2143;--divider:#251d36;--ink:#f4f1fa;--ink-secondary:#d2c7e2;--ink-muted:#b9aed0}
 .alert-info,.approval-card{color:var(--ink);background:var(--surface-muted);border-color:var(--border)}
 .approval-card code,.links-row a{color:#c7affe}
}
@media(max-width:440px){
 body{padding:6px}.pasillo-shell{padding:12px}.insights-grid{grid-template-columns:1fr}.pasillo-controls{flex-wrap:wrap;gap:6px}
}
`.trim();

function createRenderer(qrPath: typeof paymentQrPath) {
  const HTML_ESCAPE_MAP: Readonly<Record<string, string>> = {
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  };

  const RECEIPT_STATUS_TONES: Readonly<Record<ReceiptCardStatus, UiTone>> = {
    paid: 'positive',
    processing: 'warning',
    pending: 'neutral',
    failed: 'danger',
    reversed: 'danger',
  };

  const TIMELINE_STEP_META: Readonly<
    Record<TransferTimelineStepStatus, { readonly tone: UiTone; readonly marker: string }>
  > = {
    completed: { tone: 'positive', marker: '✓' },
    active: { tone: 'warning', marker: '●' },
    pending: { tone: 'neutral', marker: '○' },
    failed: { tone: 'danger', marker: '!' },
  };

  const {
    escapeHtml,
    sanitizeSafeHttpUrl,
    toneClass,
    darkToneClass,
    clampMetric,
    alertToneClass,
    renderBlockHtml,
    render,
  } = {
    escapeHtml(value: string): string {
      return value.replace(/[&<>"']/g, (char) => HTML_ESCAPE_MAP[char] ?? char);
    },
    sanitizeSafeHttpUrl(rawUrl: string | undefined): string | null {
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
    },
    toneClass(tone: UiTone | undefined): string {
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
    },
    darkToneClass(tone: UiTone): string {
      switch (tone) {
        case 'positive':
          return 'insights-tone-positive';
        case 'warning':
          return 'insights-tone-warning';
        case 'danger':
          return 'insights-tone-danger';
        default:
          return 'insights-tone-neutral';
      }
    },
    clampMetric(value: number, min: number, max: number): number {
      if (!Number.isFinite(value)) return min;
      return Math.min(max, Math.max(min, value));
    },
    alertToneClass(tone: AlertBannerBlock['tone']): string {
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
    },
    renderBlockHtml(
      block: UiBlock,
      messages: AppMessages,
      details?: Readonly<Record<string, string>>
    ): string {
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

        case 'PaymentQr': {
          const matrix = qrPath(block.rows);
          if (!matrix) throw new Error('Invalid payment QR.');
          const label = escapeHtml(block.label);
          return `<figure class="pay-qr" data-block-type="PaymentQr"><svg role="img" aria-label="${label}" viewBox="0 0 ${matrix.side} ${matrix.side}" shape-rendering="crispEdges"><rect width="100%" height="100%" fill="#fff"/><path d="${matrix.path}" fill="#0b0819"/></svg><figcaption>${label}</figcaption></figure>`;
        }
        case 'StatusTable': {
          const titleHtml = block.title
            ? `<div class="section-label">${escapeHtml(block.title)}</div>`
            : '';
          const withStatus = block.rows.some((row) => row.status || row.detail);
          const statusHead = withStatus
            ? '<th class="col-end">' + escapeHtml(web.uiStatusHeader) + '</th>'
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
              const target = row.detail;
              let detail = '';
              if (
                target &&
                ['receipt', 'charge', 'cash'].includes(target.kind) &&
                typeof target.id === 'string' &&
                /^[a-zA-Z0-9_:-]{1,128}$/.test(target.id)
              ) {
                const label = details?.[target.kind];
                if (label)
                  detail =
                    '<button type="button" class="row-action" data-detail="' +
                    escapeHtml(target.kind + ':' + target.id) +
                    '">' +
                    escapeHtml(label) +
                    '</button>';
                else if (target.kind === 'receipt')
                  detail = '<bdi class="row-ref">' + escapeHtml(target.id) + '</bdi>';
              }
              return `<tr data-row-id="${escapeHtml(row.id)}">${cellsHtml}${withStatus ? '<td class="col-end">' + statusHtml + detail + '</td>' : ''}</tr>`;
            })
            .join('');
          return `<section data-block-type="StatusTable">${titleHtml}<div class="table-wrap"><table><thead><tr>${headerCols}${statusHead}</tr></thead><tbody>${rowsHtml}</tbody></table></div></section>`;
        }

        case 'AlertBanner': {
          const codeHtml = block.code
            ? `<code class="alert-code">${escapeHtml(block.code)}</code>`
            : '';
          return `<section data-block-type="AlertBanner" role="status" class="alert-banner ${alertToneClass(block.tone)}"><div class="alert-top"><span class="alert-title">${escapeHtml(block.title)}</span>${codeHtml}</div><p class="alert-body">${escapeHtml(block.body)}</p></section>`;
        }

        case 'ApprovalPreview': {
          const statusTone: UiTone =
            block.status === 'pending' ||
            block.status === 'submitted' ||
            block.status === 'unconfirmed'
              ? 'warning'
              : block.status === 'approved' || block.status === 'completed'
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
          return `<section data-block-type="ReceiptCard" class="card-surface-white"><div class="row-between"><div><div class="spec-title">${escapeHtml(block.status === 'paid' ? remittance.receiptTitle : remittance.receiptHeadings[block.status])}</div><div class="muted-code">${escapeHtml(remittance.fieldReference)}: <code>${escapeHtml(block.referenceCode)}</code></div></div><span class="pill ${toneClass(statusTone)}">${escapeHtml(remittance.receiptStates[block.status])}</span></div><div class="receipt-summary row-baseline"><div><div class="spec-title">${escapeHtml(block.recipientName)}</div><div class="spec-subtitle">${escapeHtml(block.destinationDisplay)}</div></div><div class="amount-receipt tabular">${escapeHtml(block.receiveDisplay)}</div></div><div class="kv-list"><div class="kv-row"><span class="kv-key">${escapeHtml(remittance.fieldYouSend)}</span><span class="kv-val tabular">${escapeHtml(block.sendDisplay)}</span></div><div class="kv-row"><span class="kv-key">${escapeHtml(remittance.fieldEstimatedFee)}</span><span class="kv-val tabular">${escapeHtml(block.feeDisplay)}</span></div><div class="kv-row"><span class="kv-key">FX</span><span class="kv-val tabular">${escapeHtml(block.fxRateDisplay)}</span></div><div class="kv-row"><span class="kv-key">${block.status === 'paid' ? remittance.fieldSettled : remittance.fieldUpdated}</span><span class="kv-val-muted tabular">${escapeHtml(block.status === 'paid' ? block.settledAt : block.updatedAt)}</span></div></div>${referralHtml}${linksHtml}</section>`;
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

        case 'WalletInsightsCard': {
          if (!block.walletLinked)
            return `<section data-block-type="WalletInsightsCard" data-wallet-linked="false" class="insights-card insights-intro"><span class="insights-badge insights-badge-unlinked">${escapeHtml(block.labels?.status ?? 'Wallet not linked')}</span><p>${escapeHtml(block.labels?.unlinked ?? 'Connect your WhatsApp number to track spending and savings.')}</p></section>`;
          const live = block.balanceStatus !== 'unavailable';
          const litDots = Math.round(clampMetric(block.savingsLitDots, 0, 35));
          const apyHtml = block.yieldApyDisplay
            ? `<span class="insights-apy tabular">${escapeHtml(block.yieldApyDisplay)}</span>`
            : '';
          const spendingMetaHtml =
            block.dailyAverageDisplay || block.refundsDisplay
              ? `<div class="row-between insights-label tabular">${block.dailyAverageDisplay ? `<span>${escapeHtml(block.dailyAverageDisplay)}</span>` : ''}${block.refundsDisplay ? `<span>${escapeHtml(block.refundsDisplay)}</span>` : ''}</div>`
              : '';
          const barsHtml =
            block.dailyBars.length > 0
              ? `<div class="insights-bars" style="grid-template-columns:repeat(${block.dailyBars.length},minmax(0,1fr));">${block.dailyBars
                  .map((bar) => {
                    const activeDots = Math.round(clampMetric(bar.dotHeight, 0, 5));
                    const clampedPct = Math.round(clampMetric(bar.heightPct, 0, 100));
                    const dotsHtml = [5, 4, 3, 2, 1]
                      .map((row) => {
                        const cls =
                          row <= activeDots
                            ? bar.isPeak
                              ? 'insights-dot insights-dot-peak'
                              : 'insights-dot insights-dot-lit'
                            : 'insights-dot';
                        return `<span class="${cls}" aria-hidden="true"></span>`;
                      })
                      .join('');
                    const fillClass = bar.isPeak ? 'insights-bar-fill-peak' : 'insights-bar-fill';
                    const dayClass = bar.isPeak ? 'insights-day-peak' : 'insights-day-label';
                    return `<div class="insights-bar-col" title="${escapeHtml(`${bar.label}: ${bar.amountDisplay}`)}"><div class="insights-dot-stack">${dotsHtml}</div><div class="insights-bar-track"><div class="${fillClass}" style="width:${clampedPct}%"></div></div><span class="${dayClass}">${escapeHtml(bar.label)}</span></div>`;
                  })
                  .join('')}</div>`
              : '';
          const matrixDotsHtml = Array.from({ length: 35 }, (_, idx) => {
            const cls =
              idx < litDots
                ? idx === litDots - 1
                  ? 'insights-matrix-dot insights-matrix-lead'
                  : 'insights-matrix-dot insights-matrix-lit'
                : 'insights-matrix-dot';
            return `<span class="${cls}" aria-hidden="true"></span>`;
          }).join('');
          const categoriesHtml =
            block.categories.length > 0
              ? `<div class="insights-panel"><div class="insights-kicker">${escapeHtml(block.labels?.breakdown ?? 'Spending breakdown')}</div><div class="insights-cat-list">${block.categories
                  .map((cat) => {
                    const clampedShare = Math.round(clampMetric(cat.sharePct, 0, 100));
                    return `<div class="insights-cat-row"><div class="insights-cat-head"><span class="insights-cat-name">${escapeHtml(cat.label)}</span><span class="insights-cat-val tabular">${escapeHtml(cat.amountDisplay)} · ${escapeHtml(cat.shareDisplay)}</span></div><div class="insights-cat-track"><div class="insights-cat-fill" style="width:${clampedShare}%"></div></div></div>`;
                  })
                  .join('')}</div></div>`
              : '';
          const trendHtml =
            block.weeklyTrend.length > 0
              ? `<div class="insights-panel"><div class="insights-kicker">${escapeHtml(block.labels?.trend ?? 'Weekly trend')}</div><div class="insights-trend-grid">${block.weeklyTrend
                  .map(
                    (point) =>
                      `<div class="insights-trend-item"><span class="insights-label">${escapeHtml(point.label)}</span><span class="tabular" style="font-size:13px;font-weight:600;color:#F4F1FA;">${escapeHtml(point.spendingDisplay)}</span><span class="insights-trend-rate tabular">${escapeHtml(point.savingsRateDisplay)}</span></div>`
                  )
                  .join('')}</div></div>`
              : '';
          const noteHtml = block.unquotedNote
            ? `<div class="insights-note">${escapeHtml(block.unquotedNote)}</div>`
            : '';

          return `<section data-block-type="WalletInsightsCard" data-wallet-linked="${block.walletLinked ? 'true' : 'false'}" class="insights-card"><div class="row-between"><span class="insights-kicker">${escapeHtml(block.periodLabel)}</span><span class="insights-badge ${live ? 'insights-badge-live' : 'insights-badge-unlinked'}">${escapeHtml(block.labels?.status ?? (live ? 'Live summary' : block.walletLinked ? 'Unavailable' : 'Wallet not linked'))}</span></div><div class="insights-panel"><div><div class="insights-label">${escapeHtml(block.labels?.total ?? 'Total balance')}</div><div class="insights-hero tabular">${escapeHtml(block.netWorthDisplay)}</div></div><div class="insights-balance-grid"><div><div class="insights-label">${escapeHtml(block.labels?.available ?? 'Available')}</div><div class="insights-substat tabular">${escapeHtml(block.liquidBalanceDisplay)}</div></div><div><div class="inline-group"><span class="insights-label">${escapeHtml(block.labels?.savings ?? 'Savings')}</span>${apyHtml}</div><div class="insights-substat tabular">${escapeHtml(block.savingsBalanceDisplay)}</div></div></div></div><div class="insights-grid"><div class="insights-panel"><div class="row-between"><span class="insights-label" style="font-weight:600;opacity:1;">${escapeHtml(block.labels?.spending ?? 'Weekly spending')}</span><span class="insights-pill tabular ${darkToneClass(block.spendingDeltaTone)}">${escapeHtml(block.spendingDeltaDisplay)}</span></div><div class="insights-stat tabular">${escapeHtml(block.weeklySpendingDisplay)}</div>${spendingMetaHtml}${barsHtml}</div><div class="insights-panel"><div class="row-between"><span class="insights-label" style="font-weight:600;opacity:1;">${escapeHtml(block.labels?.rate ?? 'Savings rate')}</span><span class="insights-pill tabular ${darkToneClass(block.savingsDeltaTone)}">${escapeHtml(block.savingsDeltaDisplay)}</span></div><div class="insights-stat tabular">${escapeHtml(block.savingsRateDisplay)}</div><div class="insights-label">${escapeHtml(block.savingsSummaryDisplay)}</div><div class="insights-matrix" role="img" aria-label="Savings rate ${escapeHtml(block.savingsRateDisplay)}">${matrixDotsHtml}</div></div></div>${categoriesHtml}${trendHtml}${noteHtml}</section>`;
        }

        default: {
          throw new Error('Unknown UI block.');
        }
      }
    },
    render(spec: UiSpec, messages: AppMessages, details?: Readonly<Record<string, string>>) {
      const headerHtml =
        spec.title || spec.subtitle
          ? `<header class="spec-header">${spec.title ? `<h1 class="spec-title">${escapeHtml(spec.title)}</h1>` : ''}${spec.subtitle && !(spec.blocks[0]?.type === 'WalletInsightsCard' && !spec.blocks[0].walletLinked) ? `<p class="spec-subtitle">${escapeHtml(spec.subtitle)}</p>` : ''}</header>`
          : '';
      const blocksHtml = spec.blocks
        .map((block) => renderBlockHtml(block, messages, details))
        .join('');
      return headerHtml + blocksHtml;
    },
  };
  return { render, escapeHtml };
}

const { render, escapeHtml } = createRenderer(paymentQrPath);

export function renderUiSpecToMcpAppHtml(spec: UiSpec, options?: RenderMcpAppHtmlOptions): string {
  const bundle = getLocaleBundle(options?.locale, 'en');
  const documentTitle = options?.title ?? spec.title ?? bundle.messages.web.metaTitle;
  const uri = options?.resourceUri;
  const { web, whatsapp } = bundle.messages;
  const labels = serializeSafeJsonForScript({
    web: {
      oneTapBadge: web.oneTapBadge,
      proofTitle: web.proofTitle,
      uiOriginLabel: web.uiOriginLabel,
      uiStatusHeader: web.uiStatusHeader,
    },
    whatsapp: {
      remittance: whatsapp.remittance,
      approvalCards: { fieldRecipient: whatsapp.approvalCards.fieldRecipient },
    },
  });
  const bridge = uri
    ? `<footer class="pasillo-controls"><span id="pasillo-status" role="status"></span><button type="button" id="pasillo-back" hidden>Back</button><button type="button" id="pasillo-next" hidden>Next</button><button type="button" id="pasillo-refresh" hidden>Refresh</button><button type="button" id="pasillo-review" hidden>Review with passkey</button><button type="button" id="pasillo-connect" hidden><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M4 17a9.6 9.6 0 1 1 3 3l-5 1.5Z"/><path d="M8 7.5c-1 3 4 9 8 8l1-2-2-1-1.5 1-3.5-3.5 1-1.5-1-2Z" stroke-width="1.3" stroke-linejoin="round"/></svg>WhatsApp</button></footer>
<script>(${connectMcpView.toString()})((${createRenderer.toString()})(${paymentQrPath.toString()}),${labels},${serializeSafeJsonForScript(uri.split('?')[0] === 'ui://pasillo/app' ? '' : uri)},${serializeSafeJsonForScript(options?.whatsappNumber ?? null)});</script>`
    : '';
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
<main class="pasillo-shell" data-json-render-version="${escapeHtml(spec.version)}" data-locale="${escapeHtml(bundle.locale)}" dir="${bundle.dir}">${render(spec, bundle.messages)}</main>
<script type="application/json" id="pasillo-ui-spec">${safeSpecJson}</script>
${bridge}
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
    recipientName: input.recipientName,
    destinationDisplay: input.destinationDisplay,
    sendDisplay: input.sendDisplay,
    feeDisplay: input.feeDisplay,
    fxRateDisplay: input.fxRateDisplay,
    receiveDisplay: input.receiveDisplay,
    ...(input.status === 'paid'
      ? {
          status: input.status,
          settledAt: input.settledAt,
          ...(input.explorerUrl !== undefined ? { explorerUrl: input.explorerUrl } : {}),
          ...(input.receiptImageUrl !== undefined
            ? { receiptImageUrl: input.receiptImageUrl }
            : {}),
        }
      : { status: input.status, updatedAt: input.updatedAt }),
    ...(input.referralCode !== undefined ? { referralCode: input.referralCode } : {}),
    ...(input.referralCta !== undefined ? { referralCta: input.referralCta } : {}),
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

export function buildWalletInsightsUiSpec(input: WalletInsightsCardUiSpecInput): UiSpec {
  const block: WalletInsightsCardBlock = {
    type: 'WalletInsightsCard',
    periodLabel: input.periodLabel,
    walletLinked: input.walletLinked,
    ...(input.balanceStatus ? { balanceStatus: input.balanceStatus } : {}),
    ...(input.labels ? { labels: input.labels } : {}),
    netWorthDisplay: input.netWorthDisplay,
    liquidBalanceDisplay: input.liquidBalanceDisplay,
    savingsBalanceDisplay: input.savingsBalanceDisplay,
    weeklySpendingDisplay: input.weeklySpendingDisplay,
    spendingDeltaDisplay: input.spendingDeltaDisplay,
    spendingDeltaTone: input.spendingDeltaTone,
    dailyBars: input.dailyBars,
    savingsRateDisplay: input.savingsRateDisplay,
    savingsDeltaDisplay: input.savingsDeltaDisplay,
    savingsDeltaTone: input.savingsDeltaTone,
    savingsSummaryDisplay: input.savingsSummaryDisplay,
    savingsLitDots: input.savingsLitDots,
    categories: input.categories,
    weeklyTrend: input.weeklyTrend,
    ...(input.yieldApyDisplay !== undefined ? { yieldApyDisplay: input.yieldApyDisplay } : {}),
    ...(input.refundsDisplay !== undefined ? { refundsDisplay: input.refundsDisplay } : {}),
    ...(input.dailyAverageDisplay !== undefined
      ? { dailyAverageDisplay: input.dailyAverageDisplay }
      : {}),
    ...(input.unquotedNote !== undefined ? { unquotedNote: input.unquotedNote } : {}),
  };

  return {
    version: '1.0',
    title: input.title ?? `Spending & Savings · ${input.periodLabel}`,
    subtitle:
      input.subtitle ??
      (input.walletLinked
        ? `Total balance ${input.netWorthDisplay} · Savings rate ${input.savingsRateDisplay}`
        : 'Link your wallet to track weekly spending and savings'),
    blocks: [block],
  };
}
