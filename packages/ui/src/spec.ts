export const APPROVAL_STATUSES = [
  'pending',
  'approved',
  'rejected',
  'expired',
  'cancelled',
  'completed',
  'reversed',
  'failed',
  'reauthorization_required',
  'unconfirmed',
  'submitted',
] as const;

export type UiTone = 'neutral' | 'positive' | 'warning' | 'danger';

export interface PaymentQrBlock {
  readonly type: 'PaymentQr';
  readonly label: string;
  readonly rows: readonly string[];
}

export function paymentQrPath(rows: unknown) {
  if (!Array.isArray(rows)) return null;
  const size = rows.length;
  if (size < 21 || size > 57 || size % 4 !== 1) return null;
  let path = '';
  for (let y = 0; y < size; y++) {
    const row = rows[y];
    if (typeof row !== 'string' || row.length !== size || /[^01]/.test(row)) return null;
    for (const run of row.matchAll(/1+/g)) {
      const length = run[0].length;
      path += 'M' + (run.index + 4) + ' ' + (y + 4) + 'h' + length + 'v1h-' + length + 'z';
    }
  }
  return path ? { path, side: size + 8 } : null;
}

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
  readonly detail?: { readonly kind: 'receipt' | 'cash' | 'charge'; readonly id: string };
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
  readonly status: (typeof APPROVAL_STATUSES)[number];
}

export interface QuoteCardBlock {
  readonly type: 'QuoteCard';
  readonly quoteId: string;
  readonly corridor: string;
  readonly recipientName?: string;
  readonly bankOrPartner?: string;
  readonly deliveryRail: string;
  readonly sendDisplay: string;
  readonly feeDisplay: string;
  readonly fxRateDisplay: string;
  readonly receiveDisplay: string;
  readonly expiresAt: string;
  readonly savingsNote?: string;
}

export type ReceiptCardStatus = 'paid' | 'processing' | 'pending' | 'failed' | 'reversed';

export type ReceiptCardDetails = {
  readonly referenceCode: string;
  readonly recipientName: string;
  readonly destinationDisplay: string;
  readonly sendDisplay: string;
  readonly feeDisplay: string;
  readonly fxRateDisplay: string;
  readonly receiveDisplay: string;
  readonly referralCode?: string;
  readonly referralCta?: string;
  readonly explorerUrl?: string;
  readonly receiptImageUrl?: string;
} & (
  | { readonly status: 'paid'; readonly settledAt: string; readonly updatedAt?: never }
  | {
      readonly status: Exclude<ReceiptCardStatus, 'paid'>;
      readonly updatedAt: string;
      readonly settledAt?: never;
      readonly explorerUrl?: never;
      readonly receiptImageUrl?: never;
    }
);
export type ReceiptCardBlock = ReceiptCardDetails & { readonly type: 'ReceiptCard' };

export type TransferTimelineStepStatus = 'completed' | 'active' | 'pending' | 'failed';

export interface TransferTimelineStep {
  readonly id: string;
  readonly label: string;
  readonly detail?: string;
  readonly status: TransferTimelineStepStatus;
  readonly timestamp?: string;
}

export interface TransferTimelineBlock {
  readonly type: 'TransferTimeline';
  readonly transferId: string;
  readonly title: string;
  readonly steps: readonly TransferTimelineStep[];
}

export interface WalletInsightsDailyBar {
  readonly label: string;
  readonly amountDisplay: string;
  readonly heightPct: number;
  readonly dotHeight: number;
  readonly isPeak?: boolean;
}

export interface WalletInsightsCategoryItem {
  readonly label: string;
  readonly amountDisplay: string;
  readonly shareDisplay: string;
  readonly sharePct: number;
}

export interface WalletInsightsWeekPoint {
  readonly label: string;
  readonly spendingDisplay: string;
  readonly savingsRateDisplay: string;
}

export interface WalletInsightsCardBlock {
  readonly type: 'WalletInsightsCard';
  readonly balanceStatus?: 'live' | 'unlinked' | 'unavailable';
  readonly labels?: Readonly<
    Record<
      | 'status'
      | 'total'
      | 'available'
      | 'savings'
      | 'spending'
      | 'rate'
      | 'breakdown'
      | 'trend'
      | 'unlinked',
      string
    >
  >;
  readonly periodLabel: string;
  readonly walletLinked: boolean;
  readonly netWorthDisplay: string;
  readonly liquidBalanceDisplay: string;
  readonly savingsBalanceDisplay: string;
  readonly yieldApyDisplay?: string;
  readonly weeklySpendingDisplay: string;
  readonly spendingDeltaDisplay: string;
  readonly spendingDeltaTone: UiTone;
  readonly refundsDisplay?: string;
  readonly dailyAverageDisplay?: string;
  readonly dailyBars: readonly WalletInsightsDailyBar[];
  readonly savingsRateDisplay: string;
  readonly savingsDeltaDisplay: string;
  readonly savingsDeltaTone: UiTone;
  readonly savingsSummaryDisplay: string;
  readonly savingsLitDots: number;
  readonly categories: readonly WalletInsightsCategoryItem[];
  readonly weeklyTrend: readonly WalletInsightsWeekPoint[];
  readonly unquotedNote?: string;
}

export type UiBlock =
  | PaymentQrBlock
  | MetricGridBlock
  | StatusTableBlock
  | AlertBannerBlock
  | ApprovalPreviewBlock
  | QuoteCardBlock
  | ReceiptCardBlock
  | TransferTimelineBlock
  | WalletInsightsCardBlock;

export interface UiSpec<Blocks extends readonly UiBlock[] = readonly UiBlock[]> {
  readonly version: '1.0';
  readonly title?: string;
  readonly subtitle?: string;
  readonly blocks: Blocks;
}
