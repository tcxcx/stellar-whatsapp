import {
  paymentStepStatus,
  settlementStatus,
} from '@stellar-whatsapp/intelligence/transfer-status';
import { approvalSummary, deskSnapshot } from '@/lib/desk-snapshot';
import { formatLocaleTime } from '@stellar-whatsapp/i18n';
import type { RecordedToolInvocation, UiRenderSpec } from '@stellar-whatsapp/intelligence';
import {
  isUiBlock,
  isUiSpec,
  type QuoteCardBlock,
  type ReceiptCardBlock,
  type TransferTimelineBlock,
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
    settledAt: z.string().min(1).optional(),
    updatedAt: z.string().min(1).optional(),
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
  status: z.string().min(1),
  steps: z.unknown().optional(),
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
    quote.corridor;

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
  const status = settlementStatus(receipt.status);
  return {
    type: 'ReceiptCard',
    referenceCode: receipt.referenceCode,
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
    ...(status === 'paid'
      ? {
          status,
          settledAt: receipt.settledAt
            ? formatLocaleTime(receipt.settledAt, localeBundle.language)
            : '…',
          ...(receipt.referralCode ? { referralCode: receipt.referralCode } : {}),
          ...(receipt.referralCta ? { referralCta: receipt.referralCta } : {}),
          ...(receipt.explorerUrl ? { explorerUrl: receipt.explorerUrl } : {}),
          ...(receipt.shareableUrl ? { receiptImageUrl: receipt.shareableUrl } : {}),
        }
      : {
          status,
          updatedAt: receipt.updatedAt
            ? formatLocaleTime(receipt.updatedAt, localeBundle.language)
            : '…',
        }),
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
  const outcome = paymentStepStatus(transfer.status);
  const current = {
    type: 'TransferTimeline' as const,
    transferId,
    title: transfer.stageLabel,
    steps: transfer.steps,
  };
  if (
    isUiBlock(current) &&
    current.type === 'TransferTimeline' &&
    current.steps.at(-1)?.status === outcome
  )
    return current;
  return {
    type: 'TransferTimeline',
    transferId,
    title: transfer.stageLabel,
    steps: [
      {
        id: 'state',
        label: transfer.stageLabel,
        status: outcome,
        ...(confirmedLabel && outcome === 'completed' ? { timestamp: confirmedLabel } : {}),
        ...(transfer.failureReason && outcome === 'failed'
          ? { detail: transfer.failureReason }
          : {}),
      },
    ],
  };
}

function adaptToolCallsToUiBlocks(
  toolCalls: readonly RecordedToolInvocation[],
  localeBundle: WebLocaleBundle
): UiBlock[] {
  const blocks: UiBlock[] = [];
  const seenQuotes = new Set<string>();
  const latest = new Map<string, number>();
  function showLatest(key: string, block: ReceiptCardBlock | TransferTimelineBlock) {
    const index = latest.get(key) ?? blocks.length;
    blocks[index] = block;
    latest.set(key, index);
  }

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
      if (parsed.success)
        showLatest(
          'receipt:' + parsed.data.receipt.referenceCode,
          buildReceiptCardBlock(parsed.data.receipt, localeBundle)
        );
      continue;
    }

    if (canonicalName === 'wallet.get_transfer_status') {
      const parsed = TransferStatusOutputSchema.safeParse(call.output);
      if (parsed.success) {
        const key = parsed.data.transferId ?? parsed.data.txHash ?? parsed.data.stageLabel;
        showLatest('timeline:' + key, buildTransferTimelineBlock(parsed.data, localeBundle));
      }
    }
  }

  return blocks;
}

const count = z.number().int().nonnegative().optional();
const operations = z.object({
  itemCount: count,
  openCount: count,
  draftCount: count,
  pendingApprovalsCount: count,
  formattedTotal: z.string().nullish(),
  byCurrency: z
    .array(
      z.object({
        currency: z.string().regex(/^[A-Z]{3}$/),
        totalAmountCents: z.number().int(),
      })
    )
    .optional(),
  items: deskSnapshot.shape.opsItems.optional(),
});
const memoryEntries = z.array(
  z.object({ id: z.string(), category: z.string(), content: z.string() })
);

export function adaptIntelligenceToUiSpec(
  specs: readonly UiRenderSpec[],
  options: {
    readonly injectionFlagged: boolean;
    readonly stagedApprovals: readonly z.infer<typeof approvalSummary>[];
    readonly toolCalls?: readonly RecordedToolInvocation[];
    readonly localeBundle: WebLocaleBundle;
    readonly defaultCurrency: string;
  }
): UiSpec | undefined {
  const blocks: UiBlock[] = [];
  const { localeBundle } = options;
  const web = localeBundle.messages.web;
  const approvalMsgs = localeBundle.messages.approval;
  const approvals = new Map(options.stagedApprovals.map((approval) => [approval.id, approval]));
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

  const views = [...specs];
  if (!views.some((spec) => spec.type === 'ops_summary')) {
    let summary: unknown;
    for (const call of options.toolCalls ?? []) {
      if (call.ok && resolveCanonicalToolName(call) === 'whatsapp.get_summary')
        summary = call.output;
    }
    if (summary) {
      const result = operations.safeParse(summary);
      if (result.success)
        views.push({ type: 'ops_summary', title: web.ledgerTitle, props: result.data });
    }
  }
  for (const spec of views) {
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
      case 'ops_summary':
      case 'ops_table': {
        const result = operations.safeParse(spec.props);
        if (!result.success) break;
        const {
          items = [],
          byCurrency,
          formattedTotal,
          itemCount,
          openCount,
          draftCount,
          pendingApprovalsCount,
        } = result.data;
        if (spec.type === 'ops_summary') {
          const amounts = new Map(byCurrency?.map((row) => [row.currency, row.totalAmountCents]));
          if (!byCurrency)
            for (const item of items)
              amounts.set(item.currency, (amounts.get(item.currency) ?? 0) + item.amountCents);
          const metrics: { label: string; value: string; delta?: string }[] = [];
          if (formattedTotal && amounts.size === 0)
            metrics.push({
              label: web.amountLabel,
              value: formattedTotal,
              ...(itemCount === undefined ? {} : { delta: String(itemCount) }),
            });
          else
            for (const [currency, total] of amounts) {
              if (Number.isSafeInteger(total))
                metrics.push({
                  label: currency,
                  value: formatMoneyCents(total, currency, localeBundle.locale),
                });
            }
          if (openCount !== undefined && draftCount !== undefined)
            metrics.push({ label: web.uiStatusHeader, value: openCount + ' / ' + draftCount });
          if (pendingApprovalsCount !== undefined)
            metrics.push({ label: web.pendingQueue, value: String(pendingApprovalsCount) });
          if (metrics.length)
            blocks.push({ type: 'MetricGrid', title: web.ledgerTitle, items: metrics });
        }
        if (items.length) {
          blocks.push({
            type: 'StatusTable',
            title: web.ledgerTitle,
            columns: [web.stagedPayloadLabel, web.actionTypeLabel, recipientLabel, web.amountLabel],
            rows: items.map((item) => ({
              id: item.id,
              cells: [
                item.title,
                item.kind,
                item.counterparty ?? '-',
                formatMoneyCents(item.amountCents, item.currency, localeBundle.locale),
              ],
              status: item.status,
            })),
          });
        }
        break;
      }
      case 'approval_card':
        break;
      case 'approval_queue': {
        const list = z.array(approvalSummary).safeParse(spec.props.approvals);
        if (list.success)
          for (const item of list.data) {
            if (!approvals.has(item.id)) approvals.set(item.id, item);
          }
        break;
      }
      case 'memory_list': {
        const parsed = memoryEntries.safeParse(spec.props.entries);
        if (!parsed.success) break;
        const entries = parsed.data;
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

  for (const approval of approvals.values()) {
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
