import type { ActivityLine } from '@stellar-whatsapp/activity';
import {
  receiptStatusOrder,
  type ReceiptDeliveryStatus,
  type WalletHistoryRow,
} from '@stellar-whatsapp/db';
import { z } from 'zod';
import { resolveEffectiveChargeState } from './merchant-summary';
import { paymentLinkView, walletApprovalState } from './transfer-status';
import { cashSummary } from './wallet-history';

type Status = ActivityLine['status'];
type Row<Source extends WalletHistoryRow['source']> = Extract<WalletHistoryRow, { source: Source }>;
type Details = Omit<ActivityLine, 'id' | 'at' | 'nearby' | 'reference'> &
  Partial<Pick<ActivityLine, 'nearby' | 'reference'>>;
export interface HistoryOwner {
  readonly customerId: string;
  readonly now: Date;
}

const stopped: Record<string, Status> = {
  confirmed: 'completed',
  completed: 'completed',
  claimed: 'completed',
  paid: 'completed',
  refund_pending: 'completed',
  refunded: 'completed',
  rejected: 'cancelled',
  expired: 'cancelled',
  cancelled: 'cancelled',
  returned: 'returned',
  unwound_to_source: 'returned',
  failed: 'failed',
  error: 'failed',
  memo_unsupported: 'failed',
  reauthorization_required: 'failed',
  reversed: 'failed',
  funding_reversed: 'failed',
};
/** Anything the owning record has not finished is still waiting, including states added later. */
const statusOf = (state: string): Status => stopped[state] ?? 'waiting';

const receiptSchema = z.object({
  delivery: z.enum(receiptStatusOrder).optional(),
  ok: z.boolean().optional(),
  pending: z.boolean().optional(),
});
export type WalletReceiptStatus = ReceiptDeliveryStatus | 'accepted' | 'unconfirmed';
export function receiptState(value: unknown): WalletReceiptStatus | undefined {
  const result = receiptSchema.safeParse(value);
  if (!result.success) return;
  const { delivery, ok, pending } = result.data;
  if (delivery) return delivery;
  if (ok === true) return 'accepted';
  return ok === false || pending ? 'unconfirmed' : undefined;
}
function depositReceipt(deposit: Row<'movement'>['deposit']): WalletReceiptStatus | undefined {
  if (deposit?.whatsappStatus) return deposit.whatsappStatus;
  if (!deposit?.notifiedAt) return;
  return deposit.notifiedAt.startsWith('lease:') ? 'unconfirmed' : 'accepted';
}

/** The start of the record's own id, so support can find it before a payment has a receipt. */
export function referenceFor(id: string) {
  const own = id.replace(/^(?:[a-z]+:)?(?:(?:wint_)?[a-z]+_)?/, '').replace(/[^a-z0-9]/gi, '');
  return 'PAS-' + own.slice(0, 8).toUpperCase();
}
const receiptUrl = (code: string) => '/v1/wallet/receipts/' + encodeURIComponent(code) + '.png';

const phoneNumber = (hint: string | null | undefined) =>
  hint && /^\+?[1-9]\d{6,14}$/.test(hint) ? '+' + hint.replace('+', '') : null;
const account =
  /^(?:[GCM][A-Z2-7]{55}|[GCM][A-Z2-7]{3,}(?:…|\.{3})[A-Z2-7]{4,}|0x[0-9a-f]{40}|0x[0-9a-f]+(?:…|\.{3})[0-9a-f]{4,})$/i;
/** An outside wallet has no name, so it reads like a card: the last four characters. */
const nameOf = (label: string | null) =>
  label && account.test(label) ? '•• ' + label.slice(-4).toUpperCase() : label || null;

function cents(amount: string, roundUp = false) {
  const [whole = '0', part = ''] = amount.split('.');
  const extra = roundUp && /[1-9]/.test(part.slice(2)) ? 1 : 0;
  return Number(whole + part.slice(0, 2).padEnd(2, '0')) + extra;
}

const decimal = z.string().regex(/^\d+(?:\.\d+)?$/);
const approvalSchema = z.object({
  intent: z.object({
    walletAddress: z.string(),
    recipientAddress: z.string(),
    displayCurrency: z.string(),
    displayAmountCents: z.number().int(),
    displayFeeCents: z.number().int().nonnegative(),
  }),
  actionMetadata: z
    .object({
      mode: z.string().optional(),
      note: z.string().optional(),
      concept: z.string().optional(),
      recipientHint: z.string().optional(),
      requestId: z.string().optional(),
      nearbyCustomerId: z.string().optional(),
      merchantChargeId: z.string().optional(),
      merchantRefundChargeId: z.string().optional(),
      split: z.object({ bill: z.object({ title: z.string().nullable() }) }).optional(),
    })
    .catch({})
    .default({}),
  conversionMetadata: z
    .object({
      fromAmount: decimal,
      toAmount: decimal,
      toCurrency: z.string(),
      rate: decimal,
      feeAmount: decimal,
    })
    .nullish()
    .catch(null),
});
const resultSchema = z
  .object({
    referenceCode: z.string().nullish(),
    whatsappReceipt: z.unknown(),
    savings: z.object({ amountDisplayCents: z.number().int().positive() }).nullish().catch(null),
    fxConversion: z.object({ actualReceivedAmount: decimal }).nullish().catch(null),
  })
  .partial();

function approvalLine(
  { approval, conversionStatus, payerName }: Row<'approval'>,
  { now }: HistoryOwner
): Details | null {
  const prepared = approvalSchema.safeParse(approval.prepared);
  if (!prepared.success) return null;
  const { intent, actionMetadata: terms, conversionMetadata: quote } = prepared.data;
  const result = resultSchema.safeParse(approval.executionResult).data ?? {};
  const state = walletApprovalState(approval, now);
  const done = state === 'confirmed';
  const label = approval.recipientDisplayName;
  const base = {
    state,
    status: statusOf(state),
    currency: intent.displayCurrency,
    feeCents: intent.displayFeeCents,
    title: null,
    note: terms.note ?? null,
    nearby: terms.nearbyCustomerId !== undefined,
    receiptDelivery: done ? receiptState(result.whatsappReceipt) : undefined,
    ...(done && result.referenceCode
      ? { reference: result.referenceCode, receiptUrl: receiptUrl(result.referenceCode) }
      : {}),
    ...(state === 'pending' ? { next: { kind: 'approval' as const, id: approval.intentId } } : {}),
  };
  const amount = intent.displayAmountCents;
  switch (approval.sessionKind) {
    case 'cctp_convert': {
      const exchange = { ...base, kind: 'exchange', flow: 'self', party: null } as const;
      if (!quote) return { ...exchange, amountCents: -amount };
      const undone = state !== 'reversed' && conversionStatus === 'unwound_to_source';
      const arrived = done ? result.fxConversion?.actualReceivedAmount : undefined;
      const rate =
        arrived && arrived !== quote.toAmount
          ? Number(arrived) / Number(quote.fromAmount)
          : Number(quote.rate);
      return {
        ...exchange,
        ...(undone
          ? {
              state: conversionStatus,
              status: statusOf(conversionStatus),
              receiptUrl: undefined,
              receiptDelivery: undefined,
            }
          : {}),
        amountCents: -amount,
        received: { amountCents: cents(arrived ?? quote.toAmount), currency: quote.toCurrency },
        rate: String(Number(rate.toPrecision(6))),
        feeCents: cents(quote.feeAmount, true),
      };
    }
    case 'yield_deposit':
    case 'yield_withdraw': {
      const moved = (done && result.savings?.amountDisplayCents) || amount;
      return {
        ...base,
        kind: 'savings',
        flow: 'self',
        amountCents: approval.sessionKind === 'yield_deposit' ? -moved : moved,
        party: null,
      };
    }
    case 'payment_request':
      return terms.mode === 'pay'
        ? { ...base, kind: 'request', flow: 'out', amountCents: -amount, party: nameOf(label) }
        : {
            ...base,
            feeCents: undefined,
            flow: 'in',
            amountCents: amount,
            ...(terms.split
              ? { kind: 'split', title: terms.split.bill.title, party: label || null }
              : { kind: 'request', party: phoneNumber(terms.recipientHint) }),
          };
    case 'claimable_link':
      return {
        ...base,
        kind: 'link',
        flow: 'out',
        amountCents: -amount,
        party: phoneNumber(terms.recipientHint),
      };
  }
  if (terms.merchantRefundChargeId)
    return {
      ...base,
      kind: 'refund',
      flow: 'out',
      amountCents: -amount,
      title: label,
      party: payerName,
      reference: referenceFor(terms.merchantRefundChargeId),
    };
  if (terms.merchantChargeId)
    return {
      ...base,
      kind: 'payment',
      flow: 'out',
      amountCents: -amount,
      party: nameOf(label),
      note: terms.concept ?? null,
      reference: referenceFor(terms.merchantChargeId),
    };
  const own = intent.recipientAddress === intent.walletAddress;
  return {
    ...base,
    kind: own ? 'move' : 'sent',
    flow: own ? 'self' : 'out',
    amountCents: -amount,
    party: own ? null : nameOf(label),
  };
}

function linkLine(
  { link, ownerName, payerName, settlement, deposit, receipt }: Row<'link'>,
  { customerId, now }: HistoryOwner
): Details {
  const { status: state } = paymentLinkView(link, now.toISOString());
  const request = link.kind === 'payment_request';
  const mine = link.senderCustomerId === customerId;
  // Money set aside past its date goes back by itself or when its sender asks, so it still waits.
  const late = state === 'expired' && !request;
  const status = late ? 'waiting' : statusOf(state);
  const incoming = request === mine;
  const settled = state === 'claimed' ? settlement : null;
  const open = state === 'open' || state === 'funded';
  return {
    kind: request ? 'request' : 'link',
    state,
    status,
    flow: status === 'returned' ? 'self' : incoming ? 'in' : 'out',
    amountCents: incoming || status === 'returned' ? link.amountCents : -link.amountCents,
    currency: link.currency,
    title: null,
    party: mine ? (payerName ?? phoneNumber(link.recipientHint)) : nameOf(ownerName),
    note: link.note,
    receiptDelivery:
      state !== 'claimed'
        ? undefined
        : incoming
          ? depositReceipt(deposit)
          : link.claimedByCustomerId === customerId
            ? receiptState(receipt)
            : undefined,
    ...(settled ? { reference: settled.referenceCode } : {}),
    ...(settled?.status === 'paid' && settled.customerId === customerId
      ? { receiptUrl: receiptUrl(settled.referenceCode) }
      : {}),
    ...(mine
      ? (open || late) && { next: { kind: 'link' as const, id: link.id } }
      : request && open && { next: { kind: 'pay' as const, id: link.id } }),
  };
}

function saleLine({ charge, payerName }: Row<'sale'>, { now }: HistoryOwner): Details {
  const { effectiveStatus: state } = resolveEffectiveChargeState(charge, now);
  return {
    kind: 'sale',
    state,
    status: statusOf(state),
    flow: 'in',
    amountCents: charge.paidAmountCents ?? charge.amountCents,
    currency: charge.currency,
    title: charge.concept,
    party: payerName,
    note: charge.detail,
    next: { kind: 'charge', id: charge.id },
  };
}

function cashLine({ cash }: Row<'cash'>, { now }: HistoryOwner): Details {
  const summary = cashSummary(cash, cash.network ?? 'stellar-testnet', now);
  const out = summary.kind === 'withdraw';
  // A provider's refund is money that came back. Everywhere else `refunded` is a finished sale.
  const status = summary.status === 'refunded' ? 'returned' : statusOf(summary.status);
  return {
    kind: out ? 'cash_out' : 'cash_in',
    state: summary.pickupAvailable ? 'pickup' : summary.status,
    status,
    flow: status === 'returned' ? 'self' : out ? 'out' : 'in',
    amountCents:
      summary.amountCents === 0
        ? null
        : out && status !== 'returned'
          ? -summary.amountCents
          : summary.amountCents,
    currency: summary.currency,
    title: null,
    party: summary.provider,
    note: null,
    next: { kind: 'cash', id: cash.id },
  };
}

function movementLine(
  { movement, settlement, deposit, note, nearby, shop }: Row<'movement'>,
  { customerId }: HistoryOwner
): Details {
  const { direction, kind, provenance, amountDisplayCents, reorgedAt } = movement;
  const state = reorgedAt ? 'reversed' : 'confirmed';
  const saving = kind === 'savings_deposit' || kind === 'savings_withdraw';
  const own = saving || direction === 'self' || kind === 'swap_neutral';
  const incoming = direction === 'inflow';
  const known = settlement !== null || provenance === 'approval_execution';
  const base = {
    state,
    status: statusOf(state),
    flow: own ? ('self' as const) : incoming ? ('in' as const) : ('out' as const),
    amountCents: direction === 'outflow' ? -amountDisplayCents : amountDisplayCents,
    currency: movement.currency,
    title: null,
    party: own ? null : nameOf(movement.counterpartyLabel ?? movement.counterpartyAddress),
    note,
    nearby,
    receiptDelivery: incoming && !reorgedAt ? depositReceipt(deposit) : undefined,
    ...(settlement ? { reference: settlement.referenceCode } : {}),
    ...(!incoming &&
    !reorgedAt &&
    settlement?.status === 'paid' &&
    settlement.customerId === customerId
      ? { receiptUrl: receiptUrl(settlement.referenceCode) }
      : {}),
  };
  if (saving) return { ...base, kind: 'savings' };
  if (own) return { ...base, kind: 'move' };
  if (provenance === 'merchant_pos') {
    // The buyer's rows carry what was bought. The shop's carry the buyer's name.
    const mine = shop?.customerId === customerId;
    const reference = movement.referenceId ? referenceFor(movement.referenceId) : undefined;
    const sold = { ...base, ...(reference ? { reference } : {}) };
    if (mine) return { ...sold, kind: incoming ? 'sale' : 'refund' };
    const party = shop?.name ?? null;
    return incoming
      ? { ...sold, kind: 'refund', party, title: movement.counterpartyLabel }
      : { ...sold, kind: 'payment', party, note: movement.counterpartyLabel };
  }
  if (provenance === 'anchor_ramp') return { ...base, kind: incoming ? 'cash_in' : 'cash_out' };
  if (incoming) return { ...base, kind: known ? 'received' : 'deposit' };
  return { ...base, kind: 'sent' };
}

/** What one stored event looks like to its owner. Null when another row already tells it. */
export function activityLine(row: WalletHistoryRow, owner: HistoryOwner): ActivityLine | null {
  if (row.covered) return null;
  let details: Details | null;
  switch (row.source) {
    case 'approval':
      details = approvalLine(row, owner);
      break;
    case 'link':
      details = linkLine(row, owner);
      break;
    case 'sale':
      details = saleLine(row, owner);
      break;
    case 'cash':
      details = cashLine(row, owner);
      break;
    case 'movement':
      details = movementLine(row, owner);
  }
  return (
    details && {
      id: row.id,
      at: new Date(row.atMs).toISOString(),
      nearby: false,
      reference: referenceFor(row.id),
      ...details,
    }
  );
}
