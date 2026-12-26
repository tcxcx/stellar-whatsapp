import type { OpsItemRecord, PendingApprovalRecord } from '@stellar-whatsapp/db';
import { formatLocaleTime } from '@stellar-whatsapp/i18n';
import type { RecordedToolInvocation, UiRenderSpec } from '@stellar-whatsapp/intelligence';
import {
  isUiBlock,
  isUiSpec,
  type QuoteCardBlock,
  type ReceiptCardBlock,
  type ReceiptCardStatus,
  type TransferTimelineBlock,
  type TransferTimelineStep,
  type UiBlock,
  type UiSpec,
} from '@stellar-whatsapp/ui';
import { z } from 'zod';
import type { WebLocaleBundle } from '@/lib/locale';
import { formatMoneyCents } from '@/lib/runtime';

const QuoteOutputSchema = z.object({
  quoteId: z.string().min(1),
  corridor: z.string().min(1),
  sendCurrency: z.string().min(1),
  receiveCurrency: z.string().min(1),
  sendAmountCents: z.number().int().nonnegative(),
  feeCents: z.number().int().nonnegative(),
  fxRate: z.string().min(1),
  receiveAmountCents: z.number().int().nonnegative(),
  expiresAt: z.string().min(1),
  recipientName: z.string().optional(),
  bankOrPartner: z.string().optional(),
  deliveryRail: z.string().optional(),
  savingsNote: z.string().optional(),
});

const PrepareRemittanceOutputSchema = z.object({
  quote: QuoteOutputSchema,
  recipientName: z.string().optional(),
  bankOrPartner: z.string().optional(),
  deliveryRail: z.string().optional(),
});

const ReceiptOutputSchema = z.object({
  found: z.literal(true),
  receipt: z.object({
    receiptId: z.string().min(1),
    referenceCode: z.string().min(1),
    status: z.string().min(1),
    recipientName: z.string().min(1),
    sendAmountCents: z.number().int().nonnegative(),
    sendCurrency: z.string().min(1),
    feeCents: z.number().int().nonnegative(),
    receiveAmountCents: z.number().int().nonnegative(),
    receiveCurrency: z.string().min(1),
    createdAt: z.string().min(1),
    shareableUrl: z.string().optional(),
    explorerUrl: z.string().optional(),
    referralCode: z.string().optional(),
    referralCta: z.string().optional(),
    destinationDisplay: z.string().optional(),
  }),
});

const TransferStatusOutputSchema = z.object({
  found: z.literal(true),
  transferId: z.string().min(1).optional(),
  txHash: z.string().min(1).optional(),
  status: z.enum(['staged', 'pending', 'processing', 'confirmed', 'paid', 'failed']),
  stageLabel: z.string().min(1),
  confirmedAt: z.string().optional(),
  failureReason: z.string().optional(),
});

function readOptionalString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

function resolveCanonicalToolName(call: RecordedToolInvocation): string {
  if (call.toolName === 'codemode_execute') {
    return readOptionalString(call.args.tool) ?? call.toolName;
  }
  return call.toolName;
}

function resolveCanonicalToolArgs(call: RecordedToolInvocation): Record<string, unknown> {
  if (
    call.toolName === 'codemode_execute' &&
    typeof call.args.args === 'object' &&
    call.args.args !== null &&
    !Array.isArray(call.args.args)
  ) {
    return call.args.args as Record<string, unknown>;
  }
  return call.args;
}

function buildQuoteCardBlock(
  quote: z.infer<typeof QuoteOutputSchema>,
  args: Record<string, unknown>,
  localeBundle: WebLocaleBundle
): QuoteCardBlock {
  const recipientName =
    quote.recipientName ??
    readOptionalString(args.recipientName) ??
    readOptionalString(args.counterparty);
  const bankOrPartner =
    quote.bankOrPartner ??
    readOptionalString(args.bankDisplayName) ??
    readOptionalString(args.bankName);
  const deliveryRail =
    quote.deliveryRail ??
    readOptionalString(args.payoutMethod) ??
    readOptionalString(args.deliveryRail) ??
    'Stellar Corridor';

  return {
    type: 'QuoteCard',
    quoteId: quote.quoteId,
    corridor: quote.corridor,
    ...(recipientName ? { recipientName } : {}),
    ...(bankOrPartner ? { bankOrPartner } : {}),
    deliveryRail,
    sendDisplay: formatMoneyCents(quote.sendAmountCents, quote.sendCurrency, localeBundle.locale),
    feeDisplay: formatMoneyCents(quote.feeCents, quote.sendCurrency, localeBundle.locale),
    fxRateDisplay: `1 ${quote.sendCurrency} = ${quote.fxRate} ${quote.receiveCurrency}`,
    receiveDisplay: formatMoneyCents(
      quote.receiveAmountCents,
      quote.receiveCurrency,
      localeBundle.locale
    ),
    expiresAt: formatLocaleTime(quote.expiresAt, localeBundle.language),
    ...(quote.savingsNote ? { savingsNote: quote.savingsNote } : {}),
  };
}

function normalizeReceiptStatus(rawStatus: string): ReceiptCardStatus {
  const lower = rawStatus.toLowerCase();
  if (
    lower === 'paid' ||
    lower === 'confirmed' ||
    lower === 'approved' ||
    lower === 'executed' ||
    lower === 'completed'
  ) {
    return 'paid';
  }
  if (lower === 'processing') {
    return 'processing';
  }
  if (lower === 'failed' || lower === 'rejected' || lower === 'cancelled' || lower === 'expired') {
    return 'failed';
  }
  return 'pending';
}

function computeFxRateDisplay(
  sendAmountCents: number,
  feeCents: number,
  sendCurrency: string,
  receiveAmountCents: number,
  receiveCurrency: string
): string {
  if (sendCurrency.toUpperCase() === receiveCurrency.toUpperCase()) {
    return `1 ${sendCurrency} = 1.0000 ${receiveCurrency}`;
  }
  const netSend = Math.max(0, sendAmountCents - feeCents);
  if (netSend > 0 && receiveAmountCents > 0) {
    return `1 ${sendCurrency} = ${(receiveAmountCents / netSend).toFixed(4)} ${receiveCurrency}`;
  }
  return `${sendCurrency} / ${receiveCurrency}`;
}

function buildReceiptCardBlock(
  receipt: z.infer<typeof ReceiptOutputSchema>['receipt'],
  localeBundle: WebLocaleBundle
): ReceiptCardBlock {
  return {
    type: 'ReceiptCard',
    referenceCode: receipt.referenceCode,
    status: normalizeReceiptStatus(receipt.status),
    recipientName: receipt.recipientName,
    destinationDisplay: receipt.destinationDisplay ?? `${receipt.receiveCurrency} settlement`,
    sendDisplay: formatMoneyCents(
      receipt.sendAmountCents,
      receipt.sendCurrency,
      localeBundle.locale
    ),
    feeDisplay: formatMoneyCents(receipt.feeCents, receipt.sendCurrency, localeBundle.locale),
    fxRateDisplay: computeFxRateDisplay(
      receipt.sendAmountCents,
      receipt.feeCents,
      receipt.sendCurrency,
      receipt.receiveAmountCents,
      receipt.receiveCurrency
    ),
    receiveDisplay: formatMoneyCents(
      receipt.receiveAmountCents,
      receipt.receiveCurrency,
      localeBundle.locale
    ),
    settledAt: formatLocaleTime(receipt.createdAt, localeBundle.language),
    ...(receipt.referralCode ? { referralCode: receipt.referralCode } : {}),
    ...(receipt.referralCta ? { referralCta: receipt.referralCta } : {}),
    ...(receipt.explorerUrl ? { explorerUrl: receipt.explorerUrl } : {}),
    ...(receipt.shareableUrl ? { receiptImageUrl: receipt.shareableUrl } : {}),
  };
}

function buildTransferTimelineBlock(
  transfer: z.infer<typeof TransferStatusOutputSchema>,
  localeBundle: WebLocaleBundle
): TransferTimelineBlock {
  const transferId = transfer.transferId ?? transfer.txHash ?? 'transfer';
  const confirmedLabel = transfer.confirmedAt
    ? formatLocaleTime(transfer.confirmedAt, localeBundle.language)
    : undefined;
  const txDetail = transfer.txHash ? `Tx ${transfer.txHash.slice(0, 12)}...` : undefined;

  let steps: TransferTimelineStep[];
  switch (transfer.status) {
    case 'staged':
      steps = [
        { id: 'staged', label: 'Approval staged', detail: transfer.stageLabel, status: 'active' },
        { id: 'processing', label: 'Stellar settlement', status: 'pending' },
        { id: 'settled', label: 'Recipient payout', status: 'pending' },
      ];
      break;
    case 'pending':
      steps = [
        { id: 'staged', label: 'Approval staged', status: 'completed' },
        {
          id: 'processing',
          label: 'Queued for settlement',
          detail: transfer.stageLabel,
          status: 'active',
        },
        { id: 'settled', label: 'Recipient payout', status: 'pending' },
      ];
      break;
    case 'processing':
      steps = [
        { id: 'staged', label: 'Approval confirmed', status: 'completed' },
        {
          id: 'processing',
          label: 'Corridor settlement in flight',
          detail: txDetail ?? transfer.stageLabel,
          status: 'active',
        },
        { id: 'settled', label: 'Recipient payout', status: 'pending' },
      ];
      break;
    case 'confirmed':
    case 'paid':
      steps = [
        { id: 'staged', label: 'Approval confirmed', status: 'completed' },
        {
          id: 'processing',
          label: 'Stellar settlement confirmed',
          ...(txDetail ? { detail: txDetail } : {}),
          status: 'completed',
        },
        {
          id: 'settled',
          label: transfer.status === 'paid' ? 'Paid to recipient' : 'Transfer confirmed',
          detail: transfer.stageLabel,
          status: 'completed',
          ...(confirmedLabel ? { timestamp: confirmedLabel } : {}),
        },
      ];
      break;
    case 'failed':
      steps = [
        { id: 'staged', label: 'Request submitted', status: 'completed' },
        {
          id: 'processing',
          label: 'Settlement halted',
          detail: transfer.failureReason ?? transfer.stageLabel,
          status: 'failed',
          ...(confirmedLabel ? { timestamp: confirmedLabel } : {}),
        },
        { id: 'settled', label: 'Recipient payout', status: 'pending' },
      ];
      break;
    default: {
      const exhaustive: never = transfer.status;
      return exhaustive;
    }
  }

  return {
    type: 'TransferTimeline',
    transferId,
    title: transfer.stageLabel,
    steps,
  };
}

function adaptToolCallsToUiBlocks(
  toolCalls: readonly RecordedToolInvocation[],
  localeBundle: WebLocaleBundle
): UiBlock[] {
  const blocks: UiBlock[] = [];
  const seenQuotes = new Set<string>();
  const seenReceipts = new Set<string>();
  const seenTimelines = new Set<string>();

  for (const call of toolCalls) {
    if (!call.ok || call.output === undefined || call.output === null) {
      continue;
    }

    if (isUiSpec(call.output)) {
      blocks.push(...call.output.blocks);
      continue;
    }
    if (isUiBlock(call.output)) {
      blocks.push(call.output);
      continue;
    }

    const canonicalName = resolveCanonicalToolName(call);
    const args = resolveCanonicalToolArgs(call);

    if (canonicalName === 'wallet.quote_remittance') {
      const parsed = QuoteOutputSchema.safeParse(call.output);
      if (parsed.success && !seenQuotes.has(parsed.data.quoteId)) {
        seenQuotes.add(parsed.data.quoteId);
        blocks.push(buildQuoteCardBlock(parsed.data, args, localeBundle));
      }
      continue;
    }

    if (canonicalName === 'wallet.prepare_remittance') {
      const parsed = PrepareRemittanceOutputSchema.safeParse(call.output);
      if (parsed.success && !seenQuotes.has(parsed.data.quote.quoteId)) {
        seenQuotes.add(parsed.data.quote.quoteId);
        blocks.push(
          buildQuoteCardBlock(
            {
              ...parsed.data.quote,
              recipientName: parsed.data.recipientName ?? parsed.data.quote.recipientName,
              bankOrPartner: parsed.data.bankOrPartner ?? parsed.data.quote.bankOrPartner,
              deliveryRail: parsed.data.deliveryRail ?? parsed.data.quote.deliveryRail,
            },
            args,
            localeBundle
          )
        );
      }
      continue;
    }

    if (canonicalName === 'wallet.get_receipt') {
      const parsed = ReceiptOutputSchema.safeParse(call.output);
      if (parsed.success && !seenReceipts.has(parsed.data.receipt.referenceCode)) {
        seenReceipts.add(parsed.data.receipt.referenceCode);
        blocks.push(buildReceiptCardBlock(parsed.data.receipt, localeBundle));
      }
      continue;
    }

    if (canonicalName === 'wallet.get_transfer_status') {
      const parsed = TransferStatusOutputSchema.safeParse(call.output);
      if (parsed.success) {
        const key = parsed.data.transferId ?? parsed.data.txHash ?? parsed.data.stageLabel;
        if (!seenTimelines.has(key)) {
          seenTimelines.add(key);
          blocks.push(buildTransferTimelineBlock(parsed.data, localeBundle));
        }
      }
    }
  }

  return blocks;
}

export function adaptIntelligenceToUiSpec(
  specs: readonly UiRenderSpec[],
  options: {
    readonly injectionFlagged: boolean;
    readonly stagedApprovals: readonly PendingApprovalRecord[];
    readonly toolCalls?: readonly RecordedToolInvocation[];
    readonly localeBundle: WebLocaleBundle;
    readonly defaultCurrency: string;
  }
): UiSpec | undefined {
  const blocks: UiBlock[] = [];
  const { localeBundle, defaultCurrency } = options;
  const web = localeBundle.messages.web;
  const approvalMsgs = localeBundle.messages.approval;
  const recipientLabel = localeBundle.messages.whatsapp.approvalCards.fieldRecipient;

  if (options.injectionFlagged) {
    blocks.push({
      type: 'AlertBanner',
      tone: 'danger',
      title: approvalMsgs.riskWarningTitle,
      code: 'APPROVAL_BYPASS_BLOCKED',
      body: web.yellowTraySubtitle,
    });
  }

  for (const spec of specs) {
    const embeddedUiSpec = spec.props.uiSpec;
    if (isUiSpec(embeddedUiSpec)) {
      blocks.push(...embeddedUiSpec.blocks);
      continue;
    }
    const embeddedBlock = spec.props.block;
    if (isUiBlock(embeddedBlock)) {
      blocks.push(embeddedBlock);
      continue;
    }

    switch (spec.type) {
      case 'ops_summary': {
        const props = spec.props as {
          itemCount?: number;
          openCount?: number;
          draftCount?: number;
          pendingApprovalsCount?: number;
          formattedTotal?: string;
          items?: OpsItemRecord[];
        };
        const items = Array.isArray(props.items) ? props.items : [];
        const totalCents = items.reduce((sum, item) => sum + item.amountCents, 0);
        const formattedTotal =
          items.length > 0
            ? formatMoneyCents(totalCents, defaultCurrency, localeBundle.locale)
            : (props.formattedTotal ?? formatMoneyCents(0, defaultCurrency, localeBundle.locale));

        blocks.push({
          type: 'MetricGrid',
          title: web.ledgerTitle,
          items: [
            {
              label: web.amountLabel,
              value: formattedTotal,
              delta: String(props.itemCount ?? items.length),
              tone: 'neutral',
            },
            {
              label: web.uiStatusHeader,
              value: `${props.openCount ?? 0} / ${props.draftCount ?? 0}`,
              tone: 'positive',
            },
            {
              label: web.pendingQueue,
              value: String(props.pendingApprovalsCount ?? 0),
              delta: web.oneTapBadge,
              tone: (props.pendingApprovalsCount ?? 0) > 0 ? 'warning' : 'neutral',
            },
          ],
        });
        if (items.length > 0) {
          blocks.push({
            type: 'StatusTable',
            title: web.ledgerTitle,
            columns: [web.stagedPayloadLabel, recipientLabel, web.amountLabel],
            rows: items.map((item) => ({
              id: item.id,
              cells: [
                item.title,
                item.counterparty ?? 'Internal',
                formatMoneyCents(item.amountCents, item.currency, localeBundle.locale),
              ],
              status: item.status,
              tone:
                item.status === 'approved' || item.status === 'executed'
                  ? 'positive'
                  : item.status === 'rejected'
                    ? 'danger'
                    : 'neutral',
            })),
          });
        }
        break;
      }

      case 'ops_table': {
        const items = (spec.props.items as OpsItemRecord[] | undefined) ?? [];
        if (items.length > 0) {
          blocks.push({
            type: 'StatusTable',
            title: web.ledgerTitle,
            columns: [web.stagedPayloadLabel, web.actionTypeLabel, recipientLabel, web.amountLabel],
            rows: items.map((item) => ({
              id: item.id,
              cells: [
                item.title,
                item.kind,
                item.counterparty ?? 'Internal',
                formatMoneyCents(item.amountCents, item.currency, localeBundle.locale),
              ],
              status: item.status,
              tone: item.status === 'open' ? 'positive' : 'neutral',
            })),
          });
        }
        break;
      }

      case 'approval_card': {
        const props = spec.props as {
          approvalId?: string;
          actionType?: string;
          summary?: string;
          amountCents?: number;
          currency?: string;
          status?: PendingApprovalRecord['status'];
          sourceChannel?: string;
        };
        if (props.approvalId) {
          blocks.push({
            type: 'ApprovalPreview',
            approvalId: props.approvalId,
            actionType: props.actionType ?? 'whatsapp.execute_transfer',
            summary: props.summary ?? spec.title,
            amountDisplay: formatMoneyCents(
              props.amountCents ?? 0,
              props.currency ?? defaultCurrency,
              localeBundle.locale
            ),
            sourceChannel: props.sourceChannel ?? 'web',
            status: props.status ?? 'pending',
          });
        }
        break;
      }

      case 'approval_queue': {
        const list = (spec.props.approvals as PendingApprovalRecord[] | undefined) ?? [];
        for (const approval of list) {
          blocks.push({
            type: 'ApprovalPreview',
            approvalId: approval.id,
            actionType: approval.actionType,
            summary: approval.summary,
            amountDisplay: formatMoneyCents(
              approval.amountCents,
              approval.currency,
              localeBundle.locale
            ),
            sourceChannel: approval.sourceChannel,
            status: approval.status,
          });
        }
        break;
      }

      case 'memory_list': {
        const entries =
          (spec.props.entries as
            | Array<{ id: string; content: string; category: string }>
            | undefined) ?? [];
        blocks.push({
          type: 'StatusTable',
          title: spec.title,
          columns: [web.approvalIdLabel, web.actionTypeLabel, web.stagedPayloadLabel],
          rows: entries.map((entry) => ({
            id: entry.id,
            cells: [entry.id, entry.category, entry.content],
            status: 'stored',
            tone: 'neutral',
          })),
        });
        break;
      }
    }
  }

  if (options.toolCalls && options.toolCalls.length > 0) {
    blocks.push(...adaptToolCallsToUiBlocks(options.toolCalls, localeBundle));
  }

  for (const approval of options.stagedApprovals) {
    const alreadyPresent = blocks.some(
      (block) => block.type === 'ApprovalPreview' && block.approvalId === approval.id
    );
    if (!alreadyPresent) {
      blocks.push({
        type: 'ApprovalPreview',
        approvalId: approval.id,
        actionType: approval.actionType,
        summary: approval.summary,
        amountDisplay: formatMoneyCents(
          approval.amountCents,
          approval.currency,
          localeBundle.locale
        ),
        sourceChannel: approval.sourceChannel,
        status: approval.status,
      });
    }
  }

  if (blocks.length === 0) return undefined;
  return {
    version: '1.0',
    blocks,
  };
}
