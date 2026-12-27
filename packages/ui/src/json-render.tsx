import { type AppMessages, getLocaleBundle } from '@stellar-whatsapp/i18n';

import {
  APPROVAL_STATUSES,
  paymentQrPath,
  type UiTone,
  type AlertBannerBlock,
  type ReceiptCardStatus,
  type TransferTimelineStepStatus,
  type UiBlock,
  type UiSpec,
} from './spec';
export type * from './spec';

export interface UiSpecRendererProps {
  readonly spec: UiSpec;
  readonly locale?: string;
  readonly compactTimeline?: boolean;
  readonly onOpenApproval?: (approvalId: string) => void;
  readonly onDecideApproval?: (approvalId: string, decision: 'approved' | 'rejected') => void;
}

export const VALID_BLOCK_TYPES: ReadonlySet<UiBlock['type']> = new Set<UiBlock['type']>([
  'MetricGrid',
  'StatusTable',
  'PaymentQr',
  'AlertBanner',
  'ApprovalPreview',
  'QuoteCard',
  'ReceiptCard',
  'TransferTimeline',
  'WalletInsightsCard',
]);

const VALID_UI_TONES = new Set<string>(['neutral', 'positive', 'warning', 'danger']);
const VALID_ALERT_TONES = new Set<string>(['info', 'warning', 'danger', 'success']);
const VALID_APPROVAL_STATUSES = new Set<string>(APPROVAL_STATUSES);
const VALID_RECEIPT_STATUSES = new Set<string>([
  'paid',
  'processing',
  'pending',
  'failed',
  'reversed',
]);
const VALID_TIMELINE_STEP_STATUSES = new Set<string>(['completed', 'active', 'pending', 'failed']);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isString(value: unknown): value is string {
  return typeof value === 'string';
}

function isOptionalString(value: unknown): value is string | undefined {
  return value === undefined || typeof value === 'string';
}

function isOptionalBoolean(value: unknown): value is boolean | undefined {
  return value === undefined || typeof value === 'boolean';
}

function isBoundedNumber(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max;
}

function isBoundedInteger(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max;
}

function isUiTone(value: unknown): value is UiTone {
  return typeof value === 'string' && VALID_UI_TONES.has(value);
}

function isOptionalUiTone(value: unknown): value is UiTone | undefined {
  return value === undefined || isUiTone(value);
}

function isStringArray(value: unknown): value is readonly string[] {
  return Array.isArray(value) && value.every(isString);
}

export function isUiBlock(value: unknown): value is UiBlock {
  if (!isRecord(value)) return false;
  const type = value.type;
  if (!isString(type) || !VALID_BLOCK_TYPES.has(type as UiBlock['type'])) return false;

  switch (type as UiBlock['type']) {
    case 'MetricGrid':
      return (
        isOptionalString(value.title) &&
        Array.isArray(value.items) &&
        value.items.every(
          (item) =>
            isRecord(item) &&
            isString(item.label) &&
            isString(item.value) &&
            isOptionalString(item.delta) &&
            isOptionalUiTone(item.tone)
        )
      );

    case 'PaymentQr':
      return isString(value.label) && Boolean(paymentQrPath(value.rows));
    case 'StatusTable':
      return (
        isOptionalString(value.title) &&
        isStringArray(value.columns) &&
        Array.isArray(value.rows) &&
        value.rows.every(
          (row) =>
            isRecord(row) &&
            isString(row.id) &&
            isStringArray(row.cells) &&
            (row.detail === undefined ||
              (isRecord(row.detail) &&
                ['receipt', 'charge', 'cash'].includes(String(row.detail.kind)) &&
                isString(row.detail.id) &&
                /^[a-zA-Z0-9_:-]{1,128}$/.test(row.detail.id))) &&
            isOptionalString(row.status) &&
            isOptionalUiTone(row.tone)
        )
      );

    case 'AlertBanner':
      return (
        isString(value.tone) &&
        VALID_ALERT_TONES.has(value.tone) &&
        isString(value.title) &&
        isString(value.body) &&
        isOptionalString(value.code)
      );

    case 'ApprovalPreview':
      return (
        isString(value.approvalId) &&
        isString(value.actionType) &&
        isString(value.summary) &&
        isString(value.amountDisplay) &&
        isString(value.sourceChannel) &&
        isString(value.status) &&
        VALID_APPROVAL_STATUSES.has(value.status)
      );

    case 'QuoteCard':
      return (
        isString(value.quoteId) &&
        isString(value.corridor) &&
        isOptionalString(value.recipientName) &&
        isOptionalString(value.bankOrPartner) &&
        isString(value.deliveryRail) &&
        isString(value.sendDisplay) &&
        isString(value.feeDisplay) &&
        isString(value.fxRateDisplay) &&
        isString(value.receiveDisplay) &&
        isString(value.expiresAt) &&
        isOptionalString(value.savingsNote)
      );

    case 'ReceiptCard':
      return (
        isString(value.referenceCode) &&
        isString(value.status) &&
        VALID_RECEIPT_STATUSES.has(value.status) &&
        isString(value.recipientName) &&
        isString(value.destinationDisplay) &&
        isString(value.sendDisplay) &&
        isString(value.feeDisplay) &&
        isString(value.fxRateDisplay) &&
        isString(value.receiveDisplay) &&
        (value.status === 'paid'
          ? isString(value.settledAt) && value.updatedAt === undefined
          : isString(value.updatedAt) &&
            value.settledAt === undefined &&
            value.explorerUrl === undefined &&
            value.receiptImageUrl === undefined) &&
        isOptionalString(value.referralCode) &&
        isOptionalString(value.referralCta) &&
        isOptionalString(value.explorerUrl) &&
        isOptionalString(value.receiptImageUrl)
      );

    case 'TransferTimeline':
      return (
        isString(value.transferId) &&
        isString(value.title) &&
        Array.isArray(value.steps) &&
        value.steps.every(
          (step) =>
            isRecord(step) &&
            isString(step.id) &&
            isString(step.label) &&
            isOptionalString(step.detail) &&
            isString(step.status) &&
            VALID_TIMELINE_STEP_STATUSES.has(step.status) &&
            isOptionalString(step.timestamp)
        )
      );

    case 'WalletInsightsCard':
      return (
        isString(value.periodLabel) &&
        typeof value.walletLinked === 'boolean' &&
        (value.balanceStatus === undefined ||
          value.balanceStatus === 'live' ||
          value.balanceStatus === 'unlinked' ||
          value.balanceStatus === 'unavailable') &&
        (value.labels === undefined ||
          (isRecord(value.labels) && Object.values(value.labels).every(isString))) &&
        isString(value.netWorthDisplay) &&
        isString(value.liquidBalanceDisplay) &&
        isString(value.savingsBalanceDisplay) &&
        isOptionalString(value.yieldApyDisplay) &&
        isString(value.weeklySpendingDisplay) &&
        isString(value.spendingDeltaDisplay) &&
        isUiTone(value.spendingDeltaTone) &&
        isOptionalString(value.refundsDisplay) &&
        isOptionalString(value.dailyAverageDisplay) &&
        Array.isArray(value.dailyBars) &&
        value.dailyBars.every(
          (bar) =>
            isRecord(bar) &&
            isString(bar.label) &&
            isString(bar.amountDisplay) &&
            isBoundedNumber(bar.heightPct, 0, 100) &&
            isBoundedInteger(bar.dotHeight, 0, 5) &&
            isOptionalBoolean(bar.isPeak)
        ) &&
        isString(value.savingsRateDisplay) &&
        isString(value.savingsDeltaDisplay) &&
        isUiTone(value.savingsDeltaTone) &&
        isString(value.savingsSummaryDisplay) &&
        isBoundedInteger(value.savingsLitDots, 0, 35) &&
        Array.isArray(value.categories) &&
        value.categories.every(
          (item) =>
            isRecord(item) &&
            isString(item.label) &&
            isString(item.amountDisplay) &&
            isString(item.shareDisplay) &&
            isBoundedNumber(item.sharePct, 0, 100)
        ) &&
        Array.isArray(value.weeklyTrend) &&
        value.weeklyTrend.every(
          (point) =>
            isRecord(point) &&
            isString(point.label) &&
            isString(point.spendingDisplay) &&
            isString(point.savingsRateDisplay)
        ) &&
        isOptionalString(value.unquotedNote)
      );
  }
}

export function isUiSpec(value: unknown): value is UiSpec {
  if (!isRecord(value)) return false;
  if (value.version !== '1.0' || !Array.isArray(value.blocks)) return false;
  if (!isOptionalString(value.title) || !isOptionalString(value.subtitle)) return false;
  return value.blocks.every(isUiBlock);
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

function tonePillStyle(tone: UiTone | undefined): { background: string; color: string } {
  switch (tone) {
    case 'positive':
      return { background: '#EDF3EC', color: '#2E5D34' };
    case 'warning':
      return { background: '#FBF3DB', color: '#8A5A00' };
    case 'danger':
      return { background: '#FDEBEC', color: '#9F2F2D' };
    default:
      return { background: '#F2F1ED', color: '#4B4A46' };
  }
}

function darkTonePillStyle(tone: UiTone): {
  readonly background: string;
  readonly color: string;
  readonly borderColor: string;
} {
  switch (tone) {
    case 'positive':
      return {
        background: 'rgba(52, 211, 153, 0.16)',
        color: '#86EFAC',
        borderColor: 'rgba(134, 239, 172, 0.3)',
      };
    case 'warning':
      return {
        background: 'rgba(251, 191, 36, 0.16)',
        color: '#FDE68A',
        borderColor: 'rgba(253, 230, 138, 0.3)',
      };
    case 'danger':
      return {
        background: 'rgba(248, 113, 113, 0.18)',
        color: '#FCA5A5',
        borderColor: 'rgba(252, 165, 165, 0.3)',
      };
    default:
      return {
        background: 'rgba(176, 138, 255, 0.16)',
        color: '#E7DEFC',
        borderColor: 'rgba(176, 138, 255, 0.28)',
      };
  }
}

function clampUnit(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

function alertStyle(tone: AlertBannerBlock['tone']): {
  background: string;
  borderColor: string;
  color: string;
} {
  switch (tone) {
    case 'danger':
      return { background: '#FDEBEC', borderColor: '#E9B9BC', color: '#872422' };
    case 'warning':
      return { background: '#FBF3DB', borderColor: '#E5CA78', color: '#7D5100' };
    case 'success':
      return { background: '#EDF3EC', borderColor: '#BDD5BC', color: '#26502C' };
    default:
      return { background: '#F6F5F1', borderColor: '#E2E0D9', color: '#2E2D2A' };
  }
}

const RECEIPT_STATUS_TONES: Readonly<Record<ReceiptCardStatus, UiTone>> = {
  paid: 'positive',
  processing: 'warning',
  pending: 'neutral',
  failed: 'danger',
  reversed: 'danger',
};

const TIMELINE_STEP_VISUALS: Readonly<
  Record<
    TransferTimelineStepStatus,
    { readonly tone: UiTone; readonly borderColor: string; readonly marker: string }
  >
> = {
  completed: { tone: 'positive', borderColor: '#BDD5BC', marker: '✓' },
  active: { tone: 'warning', borderColor: '#E5CA78', marker: '●' },
  pending: { tone: 'neutral', borderColor: '#DEDCD5', marker: '○' },
  failed: { tone: 'danger', borderColor: '#E9B9BC', marker: '!' },
};

function labelCaseStyle(
  rtl: boolean,
  tracking: string
): { readonly textTransform?: 'uppercase'; readonly letterSpacing?: string } {
  return rtl ? {} : { textTransform: 'uppercase', letterSpacing: tracking };
}

export function UiSpecRenderer({
  spec,
  locale,
  compactTimeline,
  onOpenApproval,
  onDecideApproval,
}: UiSpecRendererProps) {
  const bundle = getLocaleBundle(locale, 'en');
  const timeline = spec.blocks[0];
  if (compactTimeline && spec.blocks.length === 1 && timeline?.type === 'TransferTimeline') {
    const format = new Intl.DateTimeFormat(bundle.language, {
      dateStyle: 'medium',
      timeStyle: 'short',
    });
    return (
      <ol dir={bundle.dir} data-block-type="TransferTimeline" aria-label={timeline.title}>
        {timeline.steps.map((step) => {
          const date = step.timestamp ? Date.parse(step.timestamp) : NaN;
          return (
            <li
              key={step.id}
              data-step-status={step.status}
              aria-current={step.status === 'active' ? 'step' : undefined}
            >
              <span aria-hidden="true">{TIMELINE_STEP_VISUALS[step.status].marker}</span>
              <div>
                <strong>{step.label}</strong>
                {step.detail && <small>{step.detail}</small>}
                {Number.isFinite(date) ? (
                  <time dateTime={step.timestamp}>{format.format(date)}</time>
                ) : (
                  step.timestamp && <small>{step.timestamp}</small>
                )}
              </div>
            </li>
          );
        })}
      </ol>
    );
  }
  return (
    <div
      dir={bundle.dir}
      data-json-render-version={spec.version}
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: '12px',
        border: '1px solid #E6E4DF',
        borderRadius: '8px',
        background: '#FFFFFF',
        padding: '16px',
      }}
    >
      {spec.title || spec.subtitle ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '2px' }}>
          {spec.title ? (
            <div style={{ fontSize: '13px', fontWeight: 600, color: '#141413' }}>{spec.title}</div>
          ) : null}
          {spec.subtitle ? (
            <div style={{ fontSize: '12px', color: '#6E6C66' }}>{spec.subtitle}</div>
          ) : null}
        </div>
      ) : null}

      {spec.blocks.map((block, index) => (
        <div key={`${block.type}-${index}`}>
          {renderBlock(block, bundle.messages, bundle.rtl, onOpenApproval, onDecideApproval)}
        </div>
      ))}
    </div>
  );
}

function renderBlock(
  block: UiBlock,
  messages: AppMessages,
  rtl: boolean,
  onOpenApproval?: (approvalId: string) => void,
  onDecideApproval?: (approvalId: string, decision: 'approved' | 'rejected') => void
) {
  const { web } = messages;
  const { remittance, approvalCards } = messages.whatsapp;

  switch (block.type) {
    case 'MetricGrid':
      return (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
          {block.title ? (
            <div
              style={{
                fontSize: '11px',
                fontWeight: 600,
                ...labelCaseStyle(rtl, '0.06em'),
                color: '#6E6C66',
              }}
            >
              {block.title}
            </div>
          ) : null}
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))',
              gap: '8px',
            }}
          >
            {block.items.map((item, idx) => {
              const badge = tonePillStyle(item.tone);
              return (
                <div
                  key={`${item.label}-${idx}`}
                  style={{
                    border: '1px solid #EAE8E3',
                    borderRadius: '6px',
                    background: '#FAFAF8',
                    padding: '10px 12px',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '4px',
                  }}
                >
                  <span style={{ fontSize: '11px', color: '#6E6C66' }}>{item.label}</span>
                  <span
                    style={{
                      fontSize: '16px',
                      fontWeight: 600,
                      color: '#141413',
                      fontVariantNumeric: 'tabular-nums',
                    }}
                  >
                    {item.value}
                  </span>
                  {item.delta ? (
                    <span
                      style={{
                        alignSelf: 'flex-start',
                        fontSize: '10px',
                        fontWeight: 600,
                        ...(rtl ? {} : { letterSpacing: '0.04em' }),
                        padding: '2px 6px',
                        borderRadius: '9999px',
                        background: badge.background,
                        color: badge.color,
                      }}
                    >
                      {item.delta}
                    </span>
                  ) : null}
                </div>
              );
            })}
          </div>
        </div>
      );

    case 'PaymentQr': {
      const matrix = paymentQrPath(block.rows);
      return matrix ? (
        <figure style={{ margin: 0, textAlign: 'center' }}>
          <svg
            role="img"
            aria-label={block.label}
            viewBox={`0 0 ${matrix.side} ${matrix.side}`}
            style={{ width: 'min(232px,100%)', background: '#fff' }}
            shapeRendering="crispEdges"
          >
            <path fill="#0b0819" d={matrix.path} />
          </svg>
          <figcaption>{block.label}</figcaption>
        </figure>
      ) : null;
    }
    case 'StatusTable': {
      const withStatus = block.rows.some((row) => row.status);
      return (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
          {block.title ? (
            <div
              style={{
                fontSize: '11px',
                fontWeight: 600,
                ...labelCaseStyle(rtl, '0.06em'),
                color: '#6E6C66',
              }}
            >
              {block.title}
            </div>
          ) : null}
          <div style={{ overflowX: 'auto', border: '1px solid #EAE8E3', borderRadius: '6px' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '12px' }}>
              <thead>
                <tr style={{ background: '#F7F6F3', borderBottom: '1px solid #EAE8E3' }}>
                  {block.columns.map((col) => (
                    <th
                      key={col}
                      style={{
                        textAlign: 'start',
                        padding: '8px 10px',
                        fontSize: '11px',
                        fontWeight: 600,
                        color: '#57554F',
                      }}
                    >
                      {col}
                    </th>
                  ))}
                  {withStatus && (
                    <th
                      style={{
                        textAlign: 'end',
                        padding: '8px 10px',
                        fontSize: '11px',
                        fontWeight: 600,
                        color: '#57554F',
                      }}
                    >
                      {web.uiStatusHeader}
                    </th>
                  )}
                </tr>
              </thead>
              <tbody>
                {block.rows.map((row) => {
                  const pill = tonePillStyle(row.tone);
                  return (
                    <tr key={row.id} style={{ borderBottom: '1px solid #F1EFEA' }}>
                      {row.cells.map((cell, idx) => (
                        <td
                          key={`${row.id}-${idx}`}
                          style={{
                            padding: '8px 10px',
                            color: idx === 0 ? '#141413' : '#4B4A46',
                            fontWeight: idx === 0 ? 500 : 400,
                          }}
                        >
                          {cell}
                          {idx === 0 && row.detail?.kind === 'receipt' ? (
                            <bdi style={{ display: 'block', fontSize: '11px', color: '#6E6C66' }}>
                              {row.detail.id}
                            </bdi>
                          ) : null}
                        </td>
                      ))}
                      {withStatus && (
                        <td style={{ padding: '8px 10px', textAlign: 'end' }}>
                          {row.status ? (
                            <span
                              style={{
                                display: 'inline-block',
                                fontSize: '10px',
                                fontWeight: 600,
                                ...labelCaseStyle(rtl, '0.05em'),
                                padding: '2px 7px',
                                borderRadius: '9999px',
                                background: pill.background,
                                color: pill.color,
                              }}
                            >
                              {row.status}
                            </span>
                          ) : null}
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      );
    }

    case 'AlertBanner': {
      const palette = alertStyle(block.tone);
      return (
        <div
          role="status"
          style={{
            border: `1px solid ${palette.borderColor}`,
            background: palette.background,
            color: palette.color,
            borderRadius: '6px',
            padding: '10px 12px',
            display: 'flex',
            flexDirection: 'column',
            gap: '4px',
          }}
        >
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: '8px',
            }}
          >
            <span style={{ fontSize: '12px', fontWeight: 600 }}>{block.title}</span>
            {block.code ? (
              <code
                style={{
                  fontSize: '10px',
                  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                  opacity: 0.85,
                }}
              >
                {block.code}
              </code>
            ) : null}
          </div>
          <p style={{ margin: 0, fontSize: '12px', lineHeight: 1.5 }}>{block.body}</p>
        </div>
      );
    }

    case 'ApprovalPreview': {
      const statusTone: UiTone =
        block.status === 'pending' || block.status === 'submitted' || block.status === 'unconfirmed'
          ? 'warning'
          : block.status === 'approved' || block.status === 'completed'
            ? 'positive'
            : 'danger';
      const pill = tonePillStyle(statusTone);
      return (
        <div
          style={{
            border: '1px solid #E5CA78',
            background: '#FFFDF5',
            borderRadius: '8px',
            padding: '12px 14px',
            display: 'flex',
            flexDirection: 'column',
            gap: '10px',
          }}
        >
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: '8px',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <span
                style={{
                  fontSize: '10px',
                  fontWeight: 700,
                  ...labelCaseStyle(rtl, '0.06em'),
                  padding: '2px 7px',
                  borderRadius: '9999px',
                  background: '#FBF3DB',
                  color: '#8A5A00',
                }}
              >
                {web.oneTapBadge}
              </span>
              <code style={{ fontSize: '11px', color: '#57554F' }}>{block.actionType}</code>
            </div>
            <span
              style={{
                fontSize: '10px',
                fontWeight: 600,
                ...labelCaseStyle(rtl, '0.05em'),
                padding: '2px 7px',
                borderRadius: '9999px',
                background: pill.background,
                color: pill.color,
              }}
            >
              {block.status}
            </span>
          </div>

          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              gap: '12px',
              alignItems: 'baseline',
            }}
          >
            <div style={{ fontSize: '13px', fontWeight: 500, color: '#141413' }}>
              {block.summary}
            </div>
            <div
              style={{
                fontSize: '14px',
                fontWeight: 600,
                color: '#141413',
                whiteSpace: 'nowrap',
                fontVariantNumeric: 'tabular-nums',
              }}
            >
              {block.amountDisplay}
            </div>
          </div>

          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: '8px',
              flexWrap: 'wrap',
              fontSize: '11px',
              color: '#6E6C66',
            }}
          >
            <span>
              {web.uiOriginLabel}: {block.sourceChannel} · ID: <code>{block.approvalId}</code>
            </span>
            {block.status === 'pending' && (onOpenApproval || onDecideApproval) ? (
              <div style={{ display: 'flex', gap: '6px' }}>
                {onDecideApproval ? (
                  <>
                    <button
                      type="button"
                      onClick={() => onDecideApproval(block.approvalId, 'rejected')}
                      style={{
                        border: '1px solid #E2DFD9',
                        background: '#FFFFFF',
                        color: '#4B4A46',
                        borderRadius: '5px',
                        padding: '4px 10px',
                        fontSize: '11px',
                        fontWeight: 500,
                        cursor: 'pointer',
                      }}
                    >
                      {web.reject}
                    </button>
                    <button
                      type="button"
                      onClick={() => onDecideApproval(block.approvalId, 'approved')}
                      style={{
                        border: '1px solid #141413',
                        background: '#141413',
                        color: '#FFFFFF',
                        borderRadius: '5px',
                        padding: '4px 10px',
                        fontSize: '11px',
                        fontWeight: 500,
                        cursor: 'pointer',
                      }}
                    >
                      {web.approve}
                    </button>
                  </>
                ) : null}
                {onOpenApproval ? (
                  <button
                    type="button"
                    onClick={() => onOpenApproval(block.approvalId)}
                    style={{
                      border: '1px solid #D9B75A',
                      background: '#FBF3DB',
                      color: '#7D5100',
                      borderRadius: '5px',
                      padding: '4px 10px',
                      fontSize: '11px',
                      fontWeight: 600,
                      cursor: 'pointer',
                    }}
                  >
                    {web.uiOpenSheet}
                  </button>
                ) : null}
              </div>
            ) : null}
          </div>
        </div>
      );
    }

    case 'QuoteCard': {
      const railBadge = tonePillStyle('positive');
      return (
        <div
          data-block-type="QuoteCard"
          style={{
            border: '1px solid #EAE8E3',
            borderRadius: '8px',
            background: '#FAFAF8',
            padding: '14px',
            display: 'flex',
            flexDirection: 'column',
            gap: '10px',
          }}
        >
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: '8px',
              flexWrap: 'wrap',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
              <span
                style={{
                  fontSize: '11px',
                  fontWeight: 600,
                  ...labelCaseStyle(rtl, '0.04em'),
                  padding: '2px 8px',
                  borderRadius: '9999px',
                  background: '#F2F1ED',
                  color: '#141413',
                }}
              >
                {block.corridor}
              </span>
              <span
                style={{
                  fontSize: '10px',
                  fontWeight: 600,
                  padding: '2px 7px',
                  borderRadius: '9999px',
                  background: railBadge.background,
                  color: railBadge.color,
                }}
              >
                {block.deliveryRail}
              </span>
            </div>
            <code
              style={{
                fontSize: '10px',
                fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                color: '#6E6C66',
              }}
            >
              {block.quoteId}
            </code>
          </div>

          {block.recipientName || block.bankOrPartner ? (
            <div
              style={{
                display: 'flex',
                alignItems: 'baseline',
                justifyContent: 'space-between',
                gap: '8px',
                flexWrap: 'wrap',
                fontSize: '12px',
              }}
            >
              {block.recipientName ? (
                <span style={{ fontWeight: 600, color: '#141413' }}>
                  {approvalCards.fieldRecipient}: {block.recipientName}
                </span>
              ) : null}
              {block.bankOrPartner ? (
                <span style={{ color: '#57554F' }}>{block.bankOrPartner}</span>
              ) : null}
            </div>
          ) : null}

          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))',
              gap: '10px',
              background: '#FFFFFF',
              border: '1px solid #EAE8E3',
              borderRadius: '6px',
              padding: '12px',
            }}
          >
            <div style={{ display: 'flex', flexDirection: 'column', gap: '3px' }}>
              <span style={{ fontSize: '11px', color: '#6E6C66' }}>{remittance.fieldYouSend}</span>
              <span
                style={{
                  fontSize: '16px',
                  fontWeight: 600,
                  color: '#141413',
                  fontVariantNumeric: 'tabular-nums',
                }}
              >
                {block.sendDisplay}
              </span>
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '3px' }}>
              <span style={{ fontSize: '11px', color: '#6E6C66' }}>
                {remittance.fieldAmountReceived}
              </span>
              <span
                style={{
                  fontSize: '18px',
                  fontWeight: 700,
                  color: '#2E5D34',
                  fontVariantNumeric: 'tabular-nums',
                }}
              >
                {block.receiveDisplay}
              </span>
            </div>
          </div>

          <div
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: '6px',
              borderTop: '1px solid #F1EFEA',
              paddingTop: '8px',
              fontSize: '12px',
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: '8px' }}>
              <span style={{ color: '#6E6C66', textAlign: 'start' }}>
                {remittance.fieldEstimatedFee}
              </span>
              <span
                style={{
                  color: '#141413',
                  fontWeight: 500,
                  textAlign: 'end',
                  fontVariantNumeric: 'tabular-nums',
                }}
              >
                {block.feeDisplay}
              </span>
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: '8px' }}>
              <span style={{ color: '#6E6C66', textAlign: 'start' }}>FX</span>
              <span
                style={{
                  color: '#141413',
                  fontWeight: 500,
                  textAlign: 'end',
                  fontVariantNumeric: 'tabular-nums',
                }}
              >
                {block.fxRateDisplay}
              </span>
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: '8px' }}>
              <span style={{ color: '#6E6C66', textAlign: 'start' }}>Valid until</span>
              <span
                style={{
                  color: '#57554F',
                  textAlign: 'end',
                  fontVariantNumeric: 'tabular-nums',
                }}
              >
                {block.expiresAt}
              </span>
            </div>
          </div>

          {block.savingsNote ? (
            <div
              style={{
                background: '#EDF3EC',
                border: '1px solid #BDD5BC',
                color: '#26502C',
                borderRadius: '6px',
                padding: '7px 10px',
                fontSize: '11px',
                fontWeight: 500,
              }}
            >
              {block.savingsNote}
            </div>
          ) : null}
        </div>
      );
    }

    case 'ReceiptCard': {
      const pill = tonePillStyle(RECEIPT_STATUS_TONES[block.status]);
      const safeReceiptImageUrl = sanitizeSafeHttpUrl(block.receiptImageUrl);
      const safeExplorerUrl = sanitizeSafeHttpUrl(block.explorerUrl);
      return (
        <div
          data-block-type="ReceiptCard"
          style={{
            border: '1px solid #EAE8E3',
            borderRadius: '8px',
            background: '#FFFFFF',
            padding: '14px',
            display: 'flex',
            flexDirection: 'column',
            gap: '10px',
          }}
        >
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: '8px',
              flexWrap: 'wrap',
            }}
          >
            <div style={{ display: 'flex', flexDirection: 'column', gap: '2px' }}>
              <span style={{ fontSize: '13px', fontWeight: 600, color: '#141413' }}>
                {block.status === 'paid'
                  ? remittance.receiptTitle
                  : remittance.receiptHeadings[block.status]}
              </span>
              <span style={{ fontSize: '11px', color: '#6E6C66' }}>
                {remittance.fieldReference}:{' '}
                <code
                  style={{
                    fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                    color: '#4B4A46',
                  }}
                >
                  {block.referenceCode}
                </code>
              </span>
            </div>
            <span
              style={{
                fontSize: '10px',
                fontWeight: 600,
                ...labelCaseStyle(rtl, '0.05em'),
                padding: '3px 8px',
                borderRadius: '9999px',
                background: pill.background,
                color: pill.color,
              }}
            >
              {remittance.receiptStates[block.status]}
            </span>
          </div>

          <div
            style={{
              background: '#FAFAF8',
              border: '1px solid #EAE8E3',
              borderRadius: '6px',
              padding: '12px',
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'baseline',
              gap: '12px',
              flexWrap: 'wrap',
            }}
          >
            <div style={{ display: 'flex', flexDirection: 'column', gap: '2px' }}>
              <span style={{ fontSize: '13px', fontWeight: 600, color: '#141413' }}>
                {block.recipientName}
              </span>
              <span style={{ fontSize: '12px', color: '#57554F' }}>{block.destinationDisplay}</span>
            </div>
            <div
              style={{
                fontSize: '18px',
                fontWeight: 700,
                color: '#141413',
                fontVariantNumeric: 'tabular-nums',
                textAlign: 'end',
              }}
            >
              {block.receiveDisplay}
            </div>
          </div>

          <div
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: '6px',
              fontSize: '12px',
              borderTop: '1px solid #F1EFEA',
              paddingTop: '8px',
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: '8px' }}>
              <span style={{ color: '#6E6C66', textAlign: 'start' }}>
                {remittance.fieldYouSend}
              </span>
              <span
                style={{
                  color: '#141413',
                  fontWeight: 500,
                  textAlign: 'end',
                  fontVariantNumeric: 'tabular-nums',
                }}
              >
                {block.sendDisplay}
              </span>
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: '8px' }}>
              <span style={{ color: '#6E6C66', textAlign: 'start' }}>
                {remittance.fieldEstimatedFee}
              </span>
              <span
                style={{
                  color: '#141413',
                  fontWeight: 500,
                  textAlign: 'end',
                  fontVariantNumeric: 'tabular-nums',
                }}
              >
                {block.feeDisplay}
              </span>
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: '8px' }}>
              <span style={{ color: '#6E6C66', textAlign: 'start' }}>FX</span>
              <span
                style={{
                  color: '#141413',
                  fontWeight: 500,
                  textAlign: 'end',
                  fontVariantNumeric: 'tabular-nums',
                }}
              >
                {block.fxRateDisplay}
              </span>
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: '8px' }}>
              <span style={{ color: '#6E6C66', textAlign: 'start' }}>
                {block.status === 'paid' ? remittance.fieldSettled : remittance.fieldUpdated}
              </span>
              <span
                style={{
                  color: '#57554F',
                  textAlign: 'end',
                  fontVariantNumeric: 'tabular-nums',
                }}
              >
                {block.status === 'paid' ? block.settledAt : block.updatedAt}
              </span>
            </div>
          </div>

          {block.referralCode || block.referralCta ? (
            <div
              style={{
                background: '#FFFDF5',
                border: '1px solid #E5CA78',
                borderRadius: '6px',
                padding: '8px 10px',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: '8px',
                flexWrap: 'wrap',
                fontSize: '11px',
                color: '#7D5100',
              }}
            >
              <span>{block.referralCta ?? 'Share your referral code'}</span>
              {block.referralCode ? (
                <code
                  style={{
                    fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                    fontWeight: 700,
                    padding: '2px 7px',
                    borderRadius: '9999px',
                    background: '#FBF3DB',
                    color: '#7D5100',
                  }}
                >
                  {block.referralCode}
                </code>
              ) : null}
            </div>
          ) : null}

          {safeReceiptImageUrl || safeExplorerUrl ? (
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: '10px',
                flexWrap: 'wrap',
                borderTop: '1px solid #F1EFEA',
                paddingTop: '8px',
                fontSize: '11px',
              }}
            >
              {safeReceiptImageUrl ? (
                <a
                  href={safeReceiptImageUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  style={{ color: '#141413', fontWeight: 600, textDecoration: 'underline' }}
                >
                  {remittance.viewReceiptAction}
                </a>
              ) : null}
              {safeExplorerUrl ? (
                <a
                  href={safeExplorerUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  style={{ color: '#57554F', fontWeight: 500, textDecoration: 'underline' }}
                >
                  {web.proofTitle}
                </a>
              ) : null}
            </div>
          ) : null}
        </div>
      );
    }

    case 'TransferTimeline':
      return (
        <div
          data-block-type="TransferTimeline"
          style={{
            border: '1px solid #EAE8E3',
            borderRadius: '8px',
            background: '#FAFAF8',
            padding: '14px',
            display: 'flex',
            flexDirection: 'column',
            gap: '10px',
          }}
        >
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: '8px',
              flexWrap: 'wrap',
            }}
          >
            <span style={{ fontSize: '13px', fontWeight: 600, color: '#141413' }}>
              {block.title}
            </span>
            <code
              style={{
                fontSize: '10px',
                fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                color: '#6E6C66',
              }}
            >
              {block.transferId}
            </code>
          </div>

          <ol
            style={{
              listStyle: 'none',
              margin: 0,
              padding: 0,
              display: 'flex',
              flexDirection: 'column',
              gap: '8px',
            }}
          >
            {block.steps.map((step) => {
              const visual = TIMELINE_STEP_VISUALS[step.status];
              const pill = tonePillStyle(visual.tone);
              return (
                <li
                  key={step.id}
                  style={{
                    display: 'flex',
                    alignItems: 'flex-start',
                    gap: '10px',
                    background: '#FFFFFF',
                    border: '1px solid #EAE8E3',
                    borderInlineStart: `3px solid ${visual.borderColor}`,
                    borderRadius: '6px',
                    padding: '9px 11px',
                  }}
                >
                  <span
                    aria-hidden="true"
                    style={{
                      width: '20px',
                      height: '20px',
                      borderRadius: '9999px',
                      background: pill.background,
                      color: pill.color,
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      fontSize: '11px',
                      fontWeight: 700,
                      flexShrink: 0,
                    }}
                  >
                    {visual.marker}
                  </span>
                  <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: '3px' }}>
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: '8px',
                        flexWrap: 'wrap',
                      }}
                    >
                      <span style={{ fontSize: '12px', fontWeight: 600, color: '#141413' }}>
                        {step.label}
                      </span>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                        {step.timestamp ? (
                          <span
                            style={{
                              fontSize: '11px',
                              color: '#6E6C66',
                              fontVariantNumeric: 'tabular-nums',
                              textAlign: 'end',
                            }}
                          >
                            {step.timestamp}
                          </span>
                        ) : null}
                        <span
                          style={{
                            fontSize: '10px',
                            fontWeight: 600,
                            ...labelCaseStyle(rtl, '0.04em'),
                            padding: '2px 6px',
                            borderRadius: '9999px',
                            background: pill.background,
                            color: pill.color,
                          }}
                        >
                          {step.status}
                        </span>
                      </div>
                    </div>
                    {step.detail ? (
                      <div style={{ fontSize: '12px', color: '#57554F', lineHeight: 1.45 }}>
                        {step.detail}
                      </div>
                    ) : null}
                  </div>
                </li>
              );
            })}
          </ol>
        </div>
      );

    case 'WalletInsightsCard': {
      if (!block.walletLinked)
        return (
          <section
            data-block-type="WalletInsightsCard"
            data-wallet-linked="false"
            style={{ background: '#120e20', color: '#f4f1fa', padding: 20, borderRadius: 16 }}
          >
            <strong>{block.labels?.status ?? 'Wallet not linked'}</strong>
            <p>
              {block.labels?.unlinked ??
                'Connect your WhatsApp number to track spending and savings.'}
            </p>
          </section>
        );
      const live = block.balanceStatus !== 'unavailable';
      const spendingPill = darkTonePillStyle(block.spendingDeltaTone);
      const savingsPill = darkTonePillStyle(block.savingsDeltaTone);
      const litDots = Math.round(clampUnit(block.savingsLitDots, 0, 35));
      const dotIndices = Array.from({ length: 35 }, (_, idx) => idx);
      const barRows = [5, 4, 3, 2, 1] as const;

      return (
        <div
          data-block-type="WalletInsightsCard"
          data-wallet-linked={block.walletLinked ? 'true' : 'false'}
          style={{
            background:
              'radial-gradient(ellipse 90% 48% at 50% 0%, rgba(114, 39, 255, 0.24), transparent 65%), #0B0819',
            border: '1px solid rgba(176, 138, 255, 0.28)',
            borderRadius: '14px',
            padding: '16px',
            color: '#F4F1FA',
            display: 'flex',
            flexDirection: 'column',
            gap: '14px',
          }}
        >
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: '8px',
              flexWrap: 'wrap',
            }}
          >
            <span
              style={{
                fontSize: '11px',
                fontWeight: 600,
                ...labelCaseStyle(rtl, '0.06em'),
                color: '#E7DEFC',
              }}
            >
              {block.periodLabel}
            </span>
            <span
              style={{
                fontSize: '10px',
                fontWeight: 600,
                ...labelCaseStyle(rtl, '0.05em'),
                padding: '2px 8px',
                borderRadius: '9999px',
                background: live ? 'rgba(114, 39, 255, 0.28)' : 'rgba(251, 191, 36, 0.16)',
                border: live
                  ? '1px solid rgba(176, 138, 255, 0.42)'
                  : '1px solid rgba(253, 230, 138, 0.3)',
                color: live ? '#E7DEFC' : '#FDE68A',
              }}
            >
              {block.labels?.status ??
                (live ? 'Live summary' : block.walletLinked ? 'Unavailable' : 'Wallet not linked')}
            </span>
          </div>

          <div
            style={{
              background: 'rgba(255, 255, 255, 0.04)',
              border: '1px solid rgba(231, 222, 252, 0.12)',
              borderRadius: '10px',
              padding: '12px 14px',
              display: 'flex',
              flexDirection: 'column',
              gap: '10px',
            }}
          >
            <div style={{ display: 'flex', flexDirection: 'column', gap: '2px' }}>
              <span style={{ fontSize: '11px', color: '#E7DEFC', opacity: 0.78 }}>
                {block.labels?.total ?? 'Total balance'}
              </span>
              <span
                style={{
                  fontSize: '24px',
                  fontWeight: 700,
                  color: '#F4F1FA',
                  fontVariantNumeric: 'tabular-nums',
                }}
              >
                {block.netWorthDisplay}
              </span>
            </div>
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))',
                gap: '8px',
                borderTop: '1px solid rgba(231, 222, 252, 0.1)',
                paddingTop: '10px',
              }}
            >
              <div style={{ display: 'flex', flexDirection: 'column', gap: '2px' }}>
                <span style={{ fontSize: '11px', color: '#E7DEFC', opacity: 0.76 }}>
                  {block.labels?.available ?? 'Available'}
                </span>
                <span
                  style={{
                    fontSize: '15px',
                    fontWeight: 600,
                    color: '#F4F1FA',
                    fontVariantNumeric: 'tabular-nums',
                  }}
                >
                  {block.liquidBalanceDisplay}
                </span>
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '2px' }}>
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: '6px',
                    flexWrap: 'wrap',
                  }}
                >
                  <span style={{ fontSize: '11px', color: '#E7DEFC', opacity: 0.76 }}>
                    {block.labels?.savings ?? 'Savings'}
                  </span>
                  {block.yieldApyDisplay ? (
                    <span
                      style={{
                        fontSize: '10px',
                        fontWeight: 600,
                        padding: '1px 6px',
                        borderRadius: '9999px',
                        background: 'rgba(176, 138, 255, 0.2)',
                        color: '#B08AFF',
                        fontVariantNumeric: 'tabular-nums',
                      }}
                    >
                      {block.yieldApyDisplay}
                    </span>
                  ) : null}
                </div>
                <span
                  style={{
                    fontSize: '15px',
                    fontWeight: 600,
                    color: '#F4F1FA',
                    fontVariantNumeric: 'tabular-nums',
                  }}
                >
                  {block.savingsBalanceDisplay}
                </span>
              </div>
            </div>
          </div>

          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
              gap: '10px',
            }}
          >
            <div
              style={{
                background: 'rgba(255, 255, 255, 0.04)',
                border: '1px solid rgba(231, 222, 252, 0.12)',
                borderRadius: '10px',
                padding: '12px',
                display: 'flex',
                flexDirection: 'column',
                gap: '10px',
              }}
            >
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: '8px',
                  flexWrap: 'wrap',
                }}
              >
                <span style={{ fontSize: '11px', fontWeight: 600, color: '#E7DEFC' }}>
                  {block.labels?.spending ?? 'Weekly spending'}
                </span>
                <span
                  style={{
                    fontSize: '10px',
                    fontWeight: 600,
                    padding: '2px 7px',
                    borderRadius: '9999px',
                    background: spendingPill.background,
                    border: `1px solid ${spendingPill.borderColor}`,
                    color: spendingPill.color,
                    fontVariantNumeric: 'tabular-nums',
                  }}
                >
                  {block.spendingDeltaDisplay}
                </span>
              </div>

              <div
                style={{
                  fontSize: '22px',
                  fontWeight: 700,
                  color: '#F4F1FA',
                  fontVariantNumeric: 'tabular-nums',
                }}
              >
                {block.weeklySpendingDisplay}
              </div>

              {block.dailyAverageDisplay || block.refundsDisplay ? (
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: '8px',
                    flexWrap: 'wrap',
                    fontSize: '11px',
                    color: '#E7DEFC',
                    opacity: 0.78,
                    fontVariantNumeric: 'tabular-nums',
                  }}
                >
                  {block.dailyAverageDisplay ? <span>{block.dailyAverageDisplay}</span> : null}
                  {block.refundsDisplay ? <span>{block.refundsDisplay}</span> : null}
                </div>
              ) : null}

              {block.dailyBars.length > 0 ? (
                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: `repeat(${block.dailyBars.length}, minmax(0, 1fr))`,
                    gap: '6px',
                    alignItems: 'end',
                    paddingTop: '4px',
                  }}
                >
                  {block.dailyBars.map((bar, idx) => {
                    const activeDots = Math.round(clampUnit(bar.dotHeight, 0, 5));
                    const clampedPct = Math.round(clampUnit(bar.heightPct, 0, 100));
                    return (
                      <div
                        key={`${bar.label}-${idx}`}
                        title={`${bar.label}: ${bar.amountDisplay}`}
                        style={{
                          display: 'flex',
                          flexDirection: 'column',
                          alignItems: 'center',
                          gap: '4px',
                        }}
                      >
                        <div
                          style={{
                            display: 'flex',
                            flexDirection: 'column',
                            gap: '3px',
                            alignItems: 'center',
                          }}
                        >
                          {barRows.map((row) => {
                            const lit = row <= activeDots;
                            return (
                              <span
                                key={row}
                                aria-hidden="true"
                                style={{
                                  width: '8px',
                                  height: '8px',
                                  borderRadius: '9999px',
                                  background: lit
                                    ? bar.isPeak
                                      ? '#B08AFF'
                                      : '#7227FF'
                                    : 'rgba(231, 222, 252, 0.14)',
                                  boxShadow:
                                    lit && bar.isPeak
                                      ? '0 0 8px rgba(176, 138, 255, 0.7)'
                                      : undefined,
                                }}
                              />
                            );
                          })}
                        </div>
                        <div
                          style={{
                            width: '100%',
                            height: '3px',
                            borderRadius: '9999px',
                            background: 'rgba(231, 222, 252, 0.12)',
                            overflow: 'hidden',
                          }}
                        >
                          <div
                            style={{
                              width: `${clampedPct}%`,
                              height: '100%',
                              background: bar.isPeak ? '#B08AFF' : '#7227FF',
                            }}
                          />
                        </div>
                        <span
                          style={{
                            fontSize: '10px',
                            fontWeight: bar.isPeak ? 700 : 500,
                            color: bar.isPeak ? '#B08AFF' : '#E7DEFC',
                          }}
                        >
                          {bar.label}
                        </span>
                      </div>
                    );
                  })}
                </div>
              ) : null}
            </div>

            <div
              style={{
                background: 'rgba(255, 255, 255, 0.04)',
                border: '1px solid rgba(231, 222, 252, 0.12)',
                borderRadius: '10px',
                padding: '12px',
                display: 'flex',
                flexDirection: 'column',
                gap: '10px',
              }}
            >
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: '8px',
                  flexWrap: 'wrap',
                }}
              >
                <span style={{ fontSize: '11px', fontWeight: 600, color: '#E7DEFC' }}>
                  {block.labels?.rate ?? 'Savings rate'}
                </span>
                <span
                  style={{
                    fontSize: '10px',
                    fontWeight: 600,
                    padding: '2px 7px',
                    borderRadius: '9999px',
                    background: savingsPill.background,
                    border: `1px solid ${savingsPill.borderColor}`,
                    color: savingsPill.color,
                    fontVariantNumeric: 'tabular-nums',
                  }}
                >
                  {block.savingsDeltaDisplay}
                </span>
              </div>

              <div
                style={{
                  fontSize: '22px',
                  fontWeight: 700,
                  color: '#F4F1FA',
                  fontVariantNumeric: 'tabular-nums',
                }}
              >
                {block.savingsRateDisplay}
              </div>

              <div style={{ fontSize: '11px', color: '#E7DEFC', opacity: 0.82 }}>
                {block.savingsSummaryDisplay}
              </div>

              <div
                role="img"
                aria-label={`${block.labels?.rate ?? 'Savings rate'} ${block.savingsRateDisplay}`}
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(7, minmax(0, 1fr))',
                  gap: '6px',
                  paddingTop: '2px',
                }}
              >
                {dotIndices.map((idx) => {
                  const lit = idx < litDots;
                  const highlight = lit && idx === litDots - 1;
                  return (
                    <span
                      key={idx}
                      aria-hidden="true"
                      style={{
                        width: '10px',
                        height: '10px',
                        borderRadius: '9999px',
                        justifySelf: 'center',
                        background: lit
                          ? highlight
                            ? '#B08AFF'
                            : '#7227FF'
                          : 'rgba(231, 222, 252, 0.14)',
                        boxShadow: highlight ? '0 0 8px rgba(176, 138, 255, 0.75)' : undefined,
                      }}
                    />
                  );
                })}
              </div>
            </div>
          </div>

          {block.categories.length > 0 ? (
            <div
              style={{
                background: 'rgba(255, 255, 255, 0.04)',
                border: '1px solid rgba(231, 222, 252, 0.12)',
                borderRadius: '10px',
                padding: '12px',
                display: 'flex',
                flexDirection: 'column',
                gap: '8px',
              }}
            >
              <span
                style={{
                  fontSize: '11px',
                  fontWeight: 600,
                  ...labelCaseStyle(rtl, '0.06em'),
                  color: '#E7DEFC',
                }}
              >
                {block.labels?.breakdown ?? 'Spending breakdown'}
              </span>
              {block.categories.map((cat, idx) => {
                const clampedShare = Math.round(clampUnit(cat.sharePct, 0, 100));
                return (
                  <div
                    key={`${cat.label}-${idx}`}
                    style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}
                  >
                    <div
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        gap: '8px',
                        fontSize: '12px',
                      }}
                    >
                      <span style={{ color: '#E7DEFC', textAlign: 'start' }}>{cat.label}</span>
                      <span
                        style={{
                          color: '#F4F1FA',
                          fontWeight: 600,
                          textAlign: 'end',
                          fontVariantNumeric: 'tabular-nums',
                        }}
                      >
                        {cat.amountDisplay} · {cat.shareDisplay}
                      </span>
                    </div>
                    <div
                      style={{
                        width: '100%',
                        height: '4px',
                        borderRadius: '9999px',
                        background: 'rgba(231, 222, 252, 0.12)',
                        overflow: 'hidden',
                      }}
                    >
                      <div
                        style={{
                          width: `${clampedShare}%`,
                          height: '100%',
                          borderRadius: '9999px',
                          background: 'linear-gradient(90deg, #7227FF, #B08AFF)',
                        }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          ) : null}

          {block.weeklyTrend.length > 0 ? (
            <div
              style={{
                background: 'rgba(255, 255, 255, 0.04)',
                border: '1px solid rgba(231, 222, 252, 0.12)',
                borderRadius: '10px',
                padding: '12px',
                display: 'flex',
                flexDirection: 'column',
                gap: '8px',
              }}
            >
              <span
                style={{
                  fontSize: '11px',
                  fontWeight: 600,
                  ...labelCaseStyle(rtl, '0.06em'),
                  color: '#E7DEFC',
                }}
              >
                {block.labels?.trend ?? 'Weekly trend'}
              </span>
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fit, minmax(110px, 1fr))',
                  gap: '8px',
                }}
              >
                {block.weeklyTrend.map((point, idx) => (
                  <div
                    key={`${point.label}-${idx}`}
                    style={{
                      background: 'rgba(11, 8, 25, 0.55)',
                      border: '1px solid rgba(231, 222, 252, 0.1)',
                      borderRadius: '8px',
                      padding: '8px 10px',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: '3px',
                    }}
                  >
                    <span style={{ fontSize: '10px', color: '#E7DEFC', opacity: 0.78 }}>
                      {point.label}
                    </span>
                    <span
                      style={{
                        fontSize: '13px',
                        fontWeight: 600,
                        color: '#F4F1FA',
                        fontVariantNumeric: 'tabular-nums',
                      }}
                    >
                      {point.spendingDisplay}
                    </span>
                    <span
                      style={{
                        fontSize: '11px',
                        fontWeight: 600,
                        color: '#B08AFF',
                        fontVariantNumeric: 'tabular-nums',
                      }}
                    >
                      {point.savingsRateDisplay}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          ) : null}

          {block.unquotedNote ? (
            <div
              style={{
                background: 'rgba(176, 138, 255, 0.1)',
                border: '1px solid rgba(176, 138, 255, 0.22)',
                borderRadius: '8px',
                padding: '8px 10px',
                fontSize: '11px',
                color: '#E7DEFC',
                lineHeight: 1.45,
              }}
            >
              {block.unquotedNote}
            </div>
          ) : null}
        </div>
      );
    }

    default: {
      const exhaustive: never = block;
      return exhaustive;
    }
  }
}
