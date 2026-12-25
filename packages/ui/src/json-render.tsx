import { type AppMessages, getLocaleBundle } from '@stellar-whatsapp/i18n';

export type UiTone = 'neutral' | 'positive' | 'warning' | 'danger';

export interface MetricGridItem {
  readonly label: string;
  readonly value: string;
  readonly delta?: string;
  readonly tone?: UiTone;
}

export interface MetricGridBlock {
  readonly type: 'MetricGrid';
  readonly title?: string;
  readonly items: readonly MetricGridItem[];
}

export interface StatusTableRow {
  readonly id: string;
  readonly cells: readonly string[];
  readonly status?: string;
  readonly tone?: UiTone;
}

export interface StatusTableBlock {
  readonly type: 'StatusTable';
  readonly title?: string;
  readonly columns: readonly string[];
  readonly rows: readonly StatusTableRow[];
}

export interface AlertBannerBlock {
  readonly type: 'AlertBanner';
  readonly tone: 'info' | 'warning' | 'danger' | 'success';
  readonly title: string;
  readonly body: string;
  readonly code?: string;
}

export interface ApprovalPreviewBlock {
  readonly type: 'ApprovalPreview';
  readonly approvalId: string;
  readonly actionType: string;
  readonly summary: string;
  readonly amountDisplay: string;
  readonly sourceChannel: string;
  readonly status: 'pending' | 'approved' | 'rejected' | 'expired' | 'cancelled';
}

export type UiBlock = MetricGridBlock | StatusTableBlock | AlertBannerBlock | ApprovalPreviewBlock;

export interface UiSpec {
  readonly version: '1.0';
  readonly title?: string;
  readonly subtitle?: string;
  readonly blocks: readonly UiBlock[];
}

export interface UiSpecRendererProps {
  readonly spec: UiSpec;
  readonly locale?: string;
  readonly onOpenApproval?: (approvalId: string) => void;
  readonly onDecideApproval?: (approvalId: string, decision: 'approved' | 'rejected') => void;
}

const VALID_BLOCK_TYPES = new Set(['MetricGrid', 'StatusTable', 'AlertBanner', 'ApprovalPreview']);

export function isUiSpec(value: unknown): value is UiSpec {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Record<string, unknown>;
  if (candidate.version !== '1.0' || !Array.isArray(candidate.blocks)) return false;
  return candidate.blocks.every((block) => {
    if (!block || typeof block !== 'object') return false;
    const type = (block as Record<string, unknown>).type;
    return typeof type === 'string' && VALID_BLOCK_TYPES.has(type);
  });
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

function labelCaseStyle(
  rtl: boolean,
  tracking: string
): { readonly textTransform?: 'uppercase'; readonly letterSpacing?: string } {
  return rtl ? {} : { textTransform: 'uppercase', letterSpacing: tracking };
}

export function UiSpecRenderer({
  spec,
  locale,
  onOpenApproval,
  onDecideApproval,
}: UiSpecRendererProps) {
  const bundle = getLocaleBundle(locale, 'en');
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
          {renderBlock(block, bundle.messages.web, bundle.rtl, onOpenApproval, onDecideApproval)}
        </div>
      ))}
    </div>
  );
}

function renderBlock(
  block: UiBlock,
  web: AppMessages['web'],
  rtl: boolean,
  onOpenApproval?: (approvalId: string) => void,
  onDecideApproval?: (approvalId: string, decision: 'approved' | 'rejected') => void
) {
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

    case 'StatusTable':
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
                        </td>
                      ))}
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
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      );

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
        block.status === 'pending'
          ? 'warning'
          : block.status === 'approved'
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
  }
}
