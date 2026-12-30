import type {
  UiSpec,
  UiBlock,
  UiTone,
  ApprovalPreviewBlock,
  AlertBannerBlock,
  TransferTimelineStep,
  StatusTableBlock,
} from '@stellar-whatsapp/ui/spec';
import {
  TREASURY_CHAIN_REGISTRY,
  type TreasuryBridgeRail,
  type TreasuryChainId,
  treasuryPlace,
  type TreasuryTransferMode,
  type TreasuryTransferStatus,
} from '@stellar-whatsapp/wallet-core';

export const TREASURY_PLAN_UI_RESOURCE_URI = 'ui://pasillo/treasury-plan' as const;

export type {
  MetricGridItem as TreasuryMetricGridItem,
  MetricGridBlock as TreasuryMetricGridBlock,
  StatusTableRow as TreasuryStatusTableRow,
  StatusTableBlock as TreasuryStatusTableBlock,
  AlertBannerBlock as TreasuryAlertBannerBlock,
  ApprovalPreviewBlock as TreasuryApprovalPreviewBlock,
  TransferTimelineStep as TreasuryTransferTimelineStep,
  TransferTimelineBlock as TreasuryTransferTimelineBlock,
  UiTone as TreasuryUiTone,
} from '@stellar-whatsapp/ui/spec';

export type TreasuryAlertTone = AlertBannerBlock['tone'];
export type TreasuryApprovalStatus = Extract<
  ApprovalPreviewBlock['status'],
  'pending' | 'approved' | 'rejected' | 'expired' | 'cancelled'
>;
export type TreasuryTimelineStepStatus = TransferTimelineStep['status'];
export type TreasuryUiBlock = Extract<
  UiBlock,
  { type: 'MetricGrid' | 'StatusTable' | 'AlertBanner' | 'ApprovalPreview' | 'TransferTimeline' }
>;
export type TreasuryUiSpec = UiSpec<readonly TreasuryUiBlock[]>;

export interface TreasuryRailReadinessView {
  readonly rail: TreasuryBridgeRail;
  readonly ready: boolean;
  readonly reason?: string;
}

/** What the treasury holds in one place. */
export interface TreasuryHoldingView {
  readonly network: string;
  readonly asset: 'USDC' | 'ITS_TOKEN';
  /** Null when the network did not answer, which is not the same as holding nothing. */
  readonly usdCents: number | null;
}

export interface TreasuryStatusPolicyView {
  readonly environment: 'testnet' | 'mainnet';
  readonly enabled: boolean;
  readonly killSwitchEngaged: boolean;
  readonly allowedRails: readonly TreasuryBridgeRail[];
  readonly allowedChains: readonly string[];
  readonly allowedAssets: readonly string[];
  readonly maxSingleTransferUsdCents: number;
  readonly maxDailyVolumeUsdCents: number;
  readonly maxWeeklyVolumeUsdCents: number;
  readonly minLayerZeroDvnCount?: number;
  readonly minLayerzeroDvnCount?: number;
  readonly cooldownSeconds?: number;
  readonly policyVersion?: number;
}

export interface TreasuryUsageView {
  readonly dailySpentUsdCents: number;
  readonly dailyRemainingUsdCents: number;
  readonly weeklySpentUsdCents: number;
  readonly weeklyRemainingUsdCents: number;
}

export interface TreasuryTransferSummaryView {
  readonly id?: string;
  readonly transferId?: string;
  readonly rail: TreasuryBridgeRail;
  readonly status: string;
  readonly submissionUncertain?: boolean;
  readonly errorCode?: string | null;
  readonly sourceChain: string;
  readonly destinationChain: string;
  readonly asset: string;
  readonly amountMinor?: string;
  readonly amountSourceMinor?: string;
  readonly amountUsdCents?: number | null;
  readonly sourceTxHash?: string | null;
  readonly destinationTxHash?: string | null;
  readonly explorerUrl?: string | null;
  readonly createdAt?: string;
  readonly updatedAt?: string;
}

export interface BuildTreasuryStatusUiSpecInput {
  readonly holdings?: readonly TreasuryHoldingView[];
  readonly policy: TreasuryStatusPolicyView | null;
  readonly usage?: TreasuryUsageView | null;
  readonly railReadiness: readonly TreasuryRailReadinessView[];
  readonly recentTransfers?: readonly TreasuryTransferSummaryView[];
  readonly environment?: 'testnet' | 'mainnet';
}

export interface BuildTreasuryQuoteUiSpecInput {
  readonly quoteId?: string;
  readonly selectedRail: TreasuryBridgeRail;
  readonly executionAvailable?: boolean;
  readonly mode?: TreasuryTransferMode;
  readonly sourceChain: string;
  readonly destinationChain: string;
  readonly asset: string;
  readonly amountMinor?: string;
  readonly amountUsdCents?: number | null;
  readonly bridgeFeeUsdCents?: number | null;
  readonly nativeGasFeeStroopsOrWei?: string | null;
  readonly estimatedSeconds?: number | null;
  readonly expiresAt?: string | null;
  readonly policyDecision?: {
    readonly allowed: boolean;
    readonly code?: string;
    readonly reasons?: readonly string[];
  } | null;
  readonly warnings?: readonly string[];
}

export interface TreasuryPolicyChangeRow {
  readonly field: string;
  readonly previous: string;
  readonly next: string;
  readonly loosening?: boolean;
}

export interface BuildTreasuryApprovalUiSpecInput {
  readonly approvalId: string;
  readonly actionType: string;
  readonly summary: string;
  readonly amountCents?: number;
  readonly amountDisplay?: string;
  readonly sourceChannel: string;
  readonly status: TreasuryApprovalStatus;
  readonly rail?: TreasuryBridgeRail;
  readonly sourceChain?: string;
  readonly destinationChain?: string;
  readonly asset?: string;
  readonly transferId?: string;
  readonly killSwitchEngaged?: boolean;
  readonly warnings?: readonly string[];
  readonly policyChanges?: readonly TreasuryPolicyChangeRow[];
}

export interface BuildTreasuryTrackUiSpecInput {
  readonly transfer: TreasuryTransferSummaryView;
}

export type FormatTreasuryWhatsAppCardInput =
  | ({ readonly kind: 'status' } & BuildTreasuryStatusUiSpecInput)
  | {
      readonly kind: 'quote';
      readonly quote: BuildTreasuryQuoteUiSpecInput;
    }
  | {
      readonly kind: 'track';
      readonly transfer: TreasuryTransferSummaryView;
    }
  | {
      readonly kind: 'approval';
      readonly approvalId: string;
      readonly actionType: string;
      readonly summary: string;
      readonly amountDisplay: string;
      readonly rail?: TreasuryBridgeRail;
      readonly sourceChain?: string;
      readonly destinationChain?: string;
      readonly asset?: string;
      readonly warnings?: readonly string[];
    }
  | {
      readonly kind: 'kill_switch';
      readonly policy: TreasuryStatusPolicyView;
    }
  | {
      readonly kind: 'policy_frozen';
      readonly policy: TreasuryStatusPolicyView;
    };

const USD_NUMBER_FORMATTER = new Intl.NumberFormat('en-US', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

function formatUsdCents(cents: number): string {
  const safe = Number.isFinite(cents) ? Math.max(0, Math.round(cents)) : 0;
  return `$${USD_NUMBER_FORMATTER.format(safe / 100)} USD`;
}

export function formatTreasuryRailLabel(rail: TreasuryBridgeRail): string {
  switch (rail) {
    case 'cctp':
      return 'CCTP V2';
    case 'layerzero':
      return 'LayerZero V2';
    case 'axelar':
      return 'Axelar';
  }
}

export function formatTreasuryAssetLabel(asset: string): string {
  return asset === 'ITS_TOKEN' ? 'Axelar’s version of the dollar' : asset;
}

export function formatTreasuryChainLabel(chainId: string): string {
  const spec = TREASURY_CHAIN_REGISTRY[chainId as TreasuryChainId];
  return spec ? spec.displayName : chainId;
}

function formatNetworkFee(chainId: string, minor: string | null | undefined): string | null {
  const spec = TREASURY_CHAIN_REGISTRY[chainId as TreasuryChainId];
  if (!spec || !minor) return null;
  const whole = Number(minor) / 10 ** spec.nativeGasDecimals;
  return `${whole.toLocaleString('en-US', { maximumSignificantDigits: 4 })} ${spec.nativeGasAsset}`;
}

function formatEtaSeconds(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return 'Live settlement';
  if (seconds < 60) return `~${Math.round(seconds)}s`;
  const mins = Math.ceil(seconds / 60);
  return `~${mins}m`;
}

function mapTransferStatusTone(status: string): UiTone {
  switch (status) {
    case 'completed':
      return 'positive';
    case 'failed':
    case 'failed_stranded':
    case 'cancelled':
    case 'expired':
      return 'danger';
    case 'quoted':
    case 'staged_approval':
    case 'approved':
    case 'source_submitted':
    case 'awaiting_l1_finality':
    case 'attesting_or_verifying':
    case 'destination_pending_relay':
      return 'warning';
    default:
      return 'neutral';
  }
}

function waBold(text: string): string {
  const cleaned = text.replace(/\*/g, '').trim();
  return cleaned ? `*${cleaned}*` : '';
}

function normalizeWhatsAppCard(text: string): string {
  return text
    .replace(/\*\*([^*]+)\*\*/g, '*$1*')
    .replace(/\|/g, '·')
    .trim();
}

function buildRailReadinessTableBlock(
  railReadiness: readonly TreasuryRailReadinessView[]
): StatusTableBlock {
  return {
    type: 'StatusTable',
    title: 'Bridge Rail Readiness',
    columns: ['Rail', 'Details'],
    rows: railReadiness.map((item) => ({
      id: `rail-${item.rail}`,
      cells: [
        formatTreasuryRailLabel(item.rail),
        item.reason?.trim() || (item.ready ? 'Ready for live execution' : 'Unavailable'),
      ],
      status: item.ready ? 'ready' : 'unavailable',
      tone: item.ready ? 'positive' : 'warning',
    })),
  };
}

function resolveTransferId(transfer: TreasuryTransferSummaryView): string {
  return transfer.transferId ?? transfer.id ?? 'transfer';
}

function resolveTransferAmountDisplay(transfer: TreasuryTransferSummaryView): string {
  if (typeof transfer.amountUsdCents === 'number' && Number.isFinite(transfer.amountUsdCents)) {
    return `${formatUsdCents(transfer.amountUsdCents)} (${formatTreasuryAssetLabel(transfer.asset)})`;
  }
  const minor = transfer.amountMinor ?? transfer.amountSourceMinor ?? '0';
  return `${minor} ${formatTreasuryAssetLabel(transfer.asset)}`;
}

const holdingLabel = ({ network, asset }: TreasuryHoldingView) =>
  treasuryPlace(network) + (asset === 'USDC' ? '' : `, ${formatTreasuryAssetLabel(asset)}`);

const holdingAmount = ({ usdCents }: TreasuryHoldingView) =>
  usdCents === null ? 'Could not be read right now' : formatUsdCents(usdCents);

export function buildTreasuryStatusUiSpec(input: BuildTreasuryStatusUiSpecInput): TreasuryUiSpec {
  const blocks: TreasuryUiBlock[] = [];
  const environment = input.policy?.environment ?? input.environment ?? 'testnet';

  if (input.holdings?.length)
    blocks.push({
      type: 'MetricGrid',
      title: 'Where the money is',
      items: input.holdings.map((holding) => ({
        label: holdingLabel(holding),
        value: holdingAmount(holding),
        tone: holding.usdCents === null ? 'warning' : 'neutral',
      })),
    });

  if (!input.policy) {
    blocks.push({
      type: 'AlertBanner',
      tone: 'warning',
      title: 'Treasury policy not configured',
      body: 'Stage a human-approved spending policy before executing cross-chain treasury moves.',
      code: 'DENY_POLICY_UNCONFIGURED',
    });
  } else {
    const policy = input.policy;
    if (policy.killSwitchEngaged) {
      blocks.push({
        type: 'AlertBanner',
        tone: 'danger',
        title: 'Emergency kill switch engaged',
        body: 'All cross-chain treasury transfers are frozen until a passkey-signed policy approval lifts the freeze.',
        code: 'DENY_KILL_SWITCH_ENGAGED',
      });
    } else if (!policy.enabled) {
      blocks.push({
        type: 'AlertBanner',
        tone: 'warning',
        title: 'Treasury policy disabled',
        body: 'Cross-chain treasury transfers are paused by workspace policy.',
        code: 'DENY_POLICY_DISABLED',
      });
    }

    const dailySpent = input.usage?.dailySpentUsdCents ?? 0;
    const dailyRemaining =
      input.usage?.dailyRemainingUsdCents ??
      Math.max(0, policy.maxDailyVolumeUsdCents - dailySpent);
    const weeklySpent = input.usage?.weeklySpentUsdCents ?? 0;
    const weeklyRemaining =
      input.usage?.weeklyRemainingUsdCents ??
      Math.max(0, policy.maxWeeklyVolumeUsdCents - weeklySpent);

    const statusLabel = policy.killSwitchEngaged
      ? 'Frozen'
      : policy.enabled
        ? 'Active'
        : 'Disabled';
    const statusTone: UiTone = policy.killSwitchEngaged
      ? 'danger'
      : policy.enabled
        ? 'positive'
        : 'warning';

    blocks.push({
      type: 'MetricGrid',
      title: 'Spending Policy & UTC Caps',
      items: [
        {
          label: 'Policy Status',
          value: statusLabel,
          delta: `${policy.environment} · v${policy.policyVersion ?? 1}`,
          tone: statusTone,
        },
        {
          label: 'Single-Move Cap',
          value: formatUsdCents(policy.maxSingleTransferUsdCents),
          delta: policy.allowedAssets.map(formatTreasuryAssetLabel).join(', ') || 'No assets',
          tone: 'neutral',
        },
        {
          label: 'UTC Daily Remaining',
          value: formatUsdCents(dailyRemaining),
          delta: `${formatUsdCents(dailySpent)} / ${formatUsdCents(policy.maxDailyVolumeUsdCents)}`,
          tone: dailyRemaining === 0 && policy.maxDailyVolumeUsdCents > 0 ? 'warning' : 'positive',
        },
        {
          label: 'UTC Weekly Remaining',
          value: formatUsdCents(weeklyRemaining),
          delta: `${formatUsdCents(weeklySpent)} / ${formatUsdCents(policy.maxWeeklyVolumeUsdCents)}`,
          tone:
            weeklyRemaining === 0 && policy.maxWeeklyVolumeUsdCents > 0 ? 'warning' : 'positive',
        },
      ],
    });
  }

  if (input.railReadiness.length > 0) {
    blocks.push(buildRailReadinessTableBlock(input.railReadiness));
  }

  const recentTransfers = input.recentTransfers ?? [];
  if (recentTransfers.length > 0) {
    blocks.push({
      type: 'StatusTable',
      title: 'Recent Treasury Transfers',
      columns: ['Transfer', 'Route', 'Amount', 'Rail'],
      rows: recentTransfers.map((tr) => ({
        id: resolveTransferId(tr),
        cells: [
          resolveTransferId(tr),
          `${formatTreasuryChainLabel(tr.sourceChain)} -> ${formatTreasuryChainLabel(tr.destinationChain)}`,
          resolveTransferAmountDisplay(tr),
          formatTreasuryRailLabel(tr.rail),
        ],
        status: tr.status,
        tone: mapTransferStatusTone(tr.status),
      })),
    });
  }

  return {
    version: '1.0',
    title: 'Cross-Chain Treasury Status',
    subtitle: `Workspace treasury controls (${environment})`,
    blocks,
  };
}

export function buildTreasuryQuoteUiSpec(input: BuildTreasuryQuoteUiSpecInput): TreasuryUiSpec {
  const blocks: TreasuryUiBlock[] = [];
  const railLabel = formatTreasuryRailLabel(input.selectedRail);
  const routeDisplay = `${formatTreasuryChainLabel(input.sourceChain)} -> ${formatTreasuryChainLabel(input.destinationChain)}`;

  if (input.policyDecision && !input.policyDecision.allowed) {
    blocks.push({
      type: 'AlertBanner',
      tone: 'danger',
      title: 'Policy blocked quoted route',
      body:
        input.policyDecision.reasons?.filter(Boolean).join(' ') ||
        'Transfer violates workspace treasury spending policy.',
      ...(input.policyDecision.code ? { code: input.policyDecision.code } : {}),
    });
  } else if (input.warnings && input.warnings.length > 0) {
    blocks.push({
      type: 'AlertBanner',
      tone: 'warning',
      title: input.executionAvailable === false ? 'Not ready to send' : 'Before you approve',
      body: input.warnings.join(' '),
    });
  }

  const asset = formatTreasuryAssetLabel(input.asset);
  const amountDisplay =
    typeof input.amountUsdCents === 'number' && Number.isFinite(input.amountUsdCents)
      ? formatUsdCents(input.amountUsdCents)
      : `${input.amountMinor ?? '0'} ${asset}`;
  const feeDisplay =
    typeof input.bridgeFeeUsdCents === 'number' && Number.isFinite(input.bridgeFeeUsdCents)
      ? formatUsdCents(input.bridgeFeeUsdCents)
      : 'Unavailable';
  const networkFee = formatNetworkFee(input.sourceChain, input.nativeGasFeeStroopsOrWei);
  const etaDisplay =
    typeof input.estimatedSeconds === 'number' && Number.isFinite(input.estimatedSeconds)
      ? formatEtaSeconds(input.estimatedSeconds)
      : 'Unavailable';

  blocks.push({
    type: 'MetricGrid',
    title: input.executionAvailable === false ? 'Indicative Bridge Quote' : 'Live Bridge Quote',
    items: [
      {
        label: 'Route',
        value: routeDisplay,
        delta: railLabel,
        tone: input.executionAvailable === false ? 'warning' : 'positive',
      },
      {
        label: 'Amount',
        value: amountDisplay,
        delta: input.mode ? `${asset} · ${input.mode}` : asset,
        tone: 'neutral',
      },
      {
        label: 'Bridge Fee',
        value: feeDisplay,
        ...(networkFee ? { delta: `Network fee up to ${networkFee}` } : {}),
        tone: 'neutral',
      },
      {
        label: 'Estimated Settlement',
        value: etaDisplay,
        ...(input.expiresAt ? { delta: `Expires ${input.expiresAt}` } : {}),
        tone: 'neutral',
      },
    ],
  });

  const policyStepStatus: TreasuryTimelineStepStatus = input.policyDecision
    ? input.policyDecision.allowed
      ? 'completed'
      : 'failed'
    : 'pending';

  blocks.push({
    type: 'TransferTimeline',
    transferId: input.quoteId ?? 'treasury-quote',
    title: 'Settlement Plan',
    steps: [
      {
        id: 'quoted',
        label: 'Bridge quote received',
        status: 'completed',
        detail: `${amountDisplay} via ${railLabel}`,
      },
      {
        id: 'policy',
        label: 'Spending policy & rail invariants',
        status: policyStepStatus,
        detail:
          input.policyDecision && !input.policyDecision.allowed
            ? (input.policyDecision.reasons?.join(' ') ?? 'Denied by policy')
            : input.policyDecision?.allowed
              ? 'Checked against workspace caps and allowlists'
              : 'Waiting for a verified source estimate.',
      },
      {
        id: 'passkey',
        label: 'Passkey approval',
        status: 'pending',
        detail:
          input.executionAvailable === false
            ? 'This route is unavailable for transfers.'
            : 'Review the transfer before signing.',
      },
      {
        id: 'relay',
        label: 'Cross-chain attestation & destination relay',
        status: 'pending',
        detail: routeDisplay,
      },
    ],
  });

  return {
    version: '1.0',
    title: 'Cross-Chain Treasury Quote',
    subtitle: `${railLabel} · ${routeDisplay}`,
    blocks,
  };
}

export function buildTreasuryApprovalUiSpec(
  input: BuildTreasuryApprovalUiSpecInput
): TreasuryUiSpec {
  const blocks: TreasuryUiBlock[] = [];

  if (input.killSwitchEngaged) {
    blocks.push({
      type: 'AlertBanner',
      tone: 'danger',
      title: 'Kill switch active',
      body: 'Cross-chain treasury execution remains frozen until a human passkey approval lifts it.',
      code: 'DENY_KILL_SWITCH_ENGAGED',
    });
  } else if (input.warnings && input.warnings.length > 0) {
    blocks.push({
      type: 'AlertBanner',
      tone: 'warning',
      title: 'Review before passkey sign-off',
      body: input.warnings.join(' '),
    });
  }

  const amountDisplay =
    input.amountDisplay ??
    (typeof input.amountCents === 'number' ? formatUsdCents(input.amountCents) : '$0.00 USD');

  blocks.push({
    type: 'ApprovalPreview',
    approvalId: input.approvalId,
    actionType: input.actionType,
    summary: input.summary,
    amountDisplay,
    sourceChannel: input.sourceChannel,
    status: input.status,
  });

  if (input.rail && input.sourceChain && input.destinationChain) {
    const route = `${formatTreasuryChainLabel(input.sourceChain)} -> ${formatTreasuryChainLabel(input.destinationChain)}`;
    blocks.push({
      type: 'TransferTimeline',
      transferId: input.transferId ?? input.approvalId,
      title: 'Staged Treasury Execution',
      steps: [
        {
          id: 'staged',
          label: 'Transfer ready for review',
          status: 'completed',
          detail: `${amountDisplay} ${formatTreasuryAssetLabel(input.asset ?? '')}`.trim(),
        },
        {
          id: 'passkey',
          label: 'Awaiting WebAuthn passkey approval',
          status: input.status === 'approved' ? 'completed' : 'active',
          detail: `Approval ${input.approvalId}`,
        },
        {
          id: 'relay',
          label: `${formatTreasuryRailLabel(input.rail)} settlement`,
          status: 'pending',
          detail: route,
        },
      ],
    });
  }

  if (input.policyChanges && input.policyChanges.length > 0) {
    blocks.push({
      type: 'StatusTable',
      title: 'Proposed Policy Changes',
      columns: ['Field', 'Current', 'Proposed'],
      rows: input.policyChanges.map((change, idx) => ({
        id: `change-${idx}-${change.field}`,
        cells: [change.field, change.previous, change.next],
        status: change.loosening ? 'loosening' : 'tightening',
        tone: change.loosening ? 'warning' : 'positive',
      })),
    });
  }

  return {
    version: '1.0',
    title: 'Treasury Approval Preview',
    subtitle: input.actionType,
    blocks,
  };
}

function trackingNotice(transfer: TreasuryTransferSummaryView): string | null {
  if (transfer.submissionUncertain)
    return 'This is taking longer than usual. Pasillo is checking with the networks. Nothing will be sent twice.';
  switch (transfer.status) {
    case 'approved':
      return 'Approved. The money is about to leave.';
    case 'source_submitted':
      return 'Sent. Waiting for the first network to confirm it.';
    case 'attesting_or_verifying':
      return 'It left. Waiting for it to arrive.';
    case 'failed':
    case 'expired':
    case 'cancelled':
      return 'No money moved.';
    default:
      return null;
  }
}

export function buildTreasuryTrackUiSpec(input: BuildTreasuryTrackUiSpecInput): TreasuryUiSpec {
  const { transfer } = input;
  const transferId = resolveTransferId(transfer);
  const railLabel = formatTreasuryRailLabel(transfer.rail);
  const route = `${formatTreasuryChainLabel(transfer.sourceChain)} -> ${formatTreasuryChainLabel(transfer.destinationChain)}`;
  const blocks: TreasuryUiBlock[] = [];

  const notice = trackingNotice(transfer);
  if (notice) {
    blocks.push({
      type: 'AlertBanner',
      tone: transfer.submissionUncertain || transfer.errorCode ? 'warning' : 'info',
      title: 'Transfer status',
      body: notice,
    });
  }

  blocks.push({
    type: 'MetricGrid',
    title: 'Treasury Transfer',
    items: [
      {
        label: 'Route',
        value: route,
        delta: railLabel,
        tone: 'neutral',
      },
      {
        label: 'Amount',
        value: resolveTransferAmountDisplay(transfer),
        delta: transfer.submissionUncertain ? 'being checked' : transfer.status,
        tone: mapTransferStatusTone(transfer.status),
      },
    ],
  });

  const isFailed =
    transfer.status === 'failed' ||
    transfer.status === 'failed_stranded' ||
    transfer.status === 'cancelled' ||
    transfer.status === 'expired';
  const isCompleted = transfer.status === 'completed';
  const hasSubmitted =
    Boolean(transfer.sourceTxHash) ||
    transfer.status === 'source_submitted' ||
    transfer.status === 'awaiting_l1_finality' ||
    transfer.status === 'attesting_or_verifying' ||
    transfer.status === 'destination_pending_relay' ||
    isCompleted;
  const isAttesting =
    transfer.status === 'awaiting_l1_finality' ||
    transfer.status === 'attesting_or_verifying' ||
    transfer.status === 'destination_pending_relay';

  blocks.push({
    type: 'TransferTimeline',
    transferId,
    title: `${railLabel} Transfer Progress`,
    steps: [
      {
        id: 'staged',
        label: 'Quote & policy check',
        status: 'completed',
        ...(transfer.createdAt ? { timestamp: transfer.createdAt } : {}),
        detail: route,
      },
      {
        id: 'source',
        label: 'Source chain submission',
        status: isFailed ? 'failed' : hasSubmitted ? 'completed' : 'active',
        ...(transfer.sourceTxHash
          ? { detail: `Source tx ${transfer.sourceTxHash.slice(0, 14)}...` }
          : {}),
      },
      {
        id: 'verify',
        label: 'Bridge attestation & relay',
        status: isCompleted
          ? 'completed'
          : isFailed
            ? 'failed'
            : isAttesting
              ? 'active'
              : 'pending',
        detail: notice ?? transfer.status,
      },
      {
        id: 'destination',
        label: 'Destination settlement',
        status: isCompleted ? 'completed' : isFailed ? 'failed' : 'pending',
        ...(transfer.destinationTxHash
          ? { detail: `Dest tx ${transfer.destinationTxHash.slice(0, 14)}...` }
          : {}),
      },
    ],
  });

  return {
    version: '1.0',
    title: 'Treasury Transfer Tracker',
    subtitle: `${railLabel} · ${route}`,
    blocks,
  };
}

const transferStatusCopy = {
  quoted: 'Quote ready',
  staged_approval: 'Waiting for approval',
  approved: 'Approved',
  source_submitted: 'Submitted',
  awaiting_l1_finality: 'Waiting for confirmation',
  attesting_or_verifying: 'Waiting for delivery',
  destination_pending_relay: 'Delivery pending',
  completed: 'Delivered',
  failed: 'Failed',
  failed_stranded: 'Delivery failed. Contact support before retrying.',
  cancelled: 'Cancelled',
  expired: 'Expired',
} satisfies Record<TreasuryTransferStatus, string>;

function transferStatusLabel({ status, submissionUncertain }: TreasuryTransferSummaryView) {
  if (submissionUncertain) return 'Being checked';
  return Object.hasOwn(transferStatusCopy, status)
    ? transferStatusCopy[status as TreasuryTransferStatus]
    : 'Unverified';
}

function treasuryAmount(cents: number | null | undefined) {
  return typeof cents === 'number' && Number.isSafeInteger(cents) && cents >= 0
    ? formatUsdCents(cents)
    : 'Unavailable';
}

export function formatTreasuryWhatsAppCard(input: FormatTreasuryWhatsAppCardInput): string {
  const lines: string[] = [];
  switch (input.kind) {
    case 'status': {
      const { holdings = [], policy, usage, railReadiness, recentTransfers = [] } = input;
      lines.push(waBold('Treasury Status'));
      for (const holding of holdings)
        lines.push(`- ${holdingLabel(holding)}: ${waBold(holdingAmount(holding))}`);
      const known = holdings.flatMap(({ usdCents }) => usdCents ?? []);
      if (known.length > 1 && known.length === holdings.length)
        lines.push('- Total: ' + waBold(formatUsdCents(known.reduce((sum, cents) => sum + cents))));
      if (policy) {
        lines.push(
          '- Transfers: ' +
            waBold(policy.killSwitchEngaged ? 'Frozen' : policy.enabled ? 'Enabled' : 'Disabled'),
          '- Per transfer: ' + waBold(treasuryAmount(policy.maxSingleTransferUsdCents)),
          '- Remaining today: ' + waBold(treasuryAmount(usage?.dailyRemainingUsdCents)),
          '- Remaining this week: ' + waBold(treasuryAmount(usage?.weeklyRemainingUsdCents))
        );
      } else lines.push('- Set up a spending policy before requesting a transfer.');
      if (policy?.enabled && !policy.killSwitchEngaged && !railReadiness.some((r) => r.ready))
        lines.push('- ' + (railReadiness[0]?.reason ?? 'Nothing can be moved right now.'));
      for (const transfer of recentTransfers.slice(0, 3))
        lines.push(
          `- ${treasuryAmount(transfer.amountUsdCents)}, ${treasuryPlace(transfer.sourceChain)} → ${treasuryPlace(transfer.destinationChain)}: ${waBold(transferStatusLabel(transfer))}`
        );
      if ((policy?.environment ?? input.environment) === 'testnet') lines.push('- Test account');
      break;
    }
    case 'quote': {
      const { quote } = input;
      lines.push(
        waBold('Treasury Transfer Quote'),
        '- Amount: ' + waBold(treasuryAmount(quote.amountUsdCents))
      );
      if (quote.bridgeFeeUsdCents != null)
        lines.push('- Transfer fee estimate: ' + waBold(treasuryAmount(quote.bridgeFeeUsdCents)));
      if (quote.estimatedSeconds != null && quote.estimatedSeconds > 0)
        lines.push('- Estimated delivery: ' + waBold(formatEtaSeconds(quote.estimatedSeconds)));
      if (quote.executionAvailable === false || !quote.policyDecision)
        lines.push(
          '- ' + (quote.warnings?.join(' ') || 'Estimate only. This transfer cannot be sent yet.')
        );
      else
        lines.push(
          '- Spending policy: ' + waBold(quote.policyDecision.allowed ? 'Allowed' : 'Blocked')
        );
      break;
    }
    case 'track': {
      const { transfer } = input;
      lines.push(
        waBold('Treasury Transfer Status'),
        '- Reference: ' + waBold(resolveTransferId(transfer)),
        '- Amount: ' + waBold(treasuryAmount(transfer.amountUsdCents)),
        '- Status: ' + waBold(transferStatusLabel(transfer))
      );
      const notice = trackingNotice(transfer);
      if (notice) lines.push(notice);
      break;
    }
    case 'approval': {
      const payment = input.actionType === 'wallet.execute_treasury_transfer';
      lines.push(
        waBold('Treasury Approval Staged'),
        '- Reference: ' + waBold(input.approvalId),
        (payment ? '- Transfer amount: ' : '- Proposed limit: ') + waBold(input.amountDisplay),
        'Review the details and sign with your passkey to approve.'
      );
      break;
    }
    case 'kill_switch':
    case 'policy_frozen': {
      lines.push(
        waBold(
          input.kind === 'kill_switch'
            ? 'Emergency Treasury Kill Switch Engaged'
            : 'Treasury Policy Tightened & Frozen'
        ),
        '- Transfers: ' + waBold(input.policy.killSwitchEngaged ? 'Frozen' : 'Disabled'),
        '- Approve a new policy with your passkey to resume transfers.'
      );
      if (input.policy.environment === 'testnet') lines.push('- Test account');
      break;
    }
  }
  return normalizeWhatsAppCard(lines.join('\n'));
}
