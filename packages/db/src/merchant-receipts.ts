import { receiptStatusOrder } from './schema';
import { classifyFixedChargePayFailure } from './row-mappers';
import type {
  IndexedReceiptReplacement,
  MerchantChargeRecord,
  MerchantReceipt,
  MerchantReceiptTransition,
  PayMerchantChargeAtomicInput,
  PayMerchantChargeFailureReason,
} from './store';

export function merchantReceiptDelivery(charge: MerchantChargeRecord) {
  const { paymentReceipt, refundReceipt } = charge.metadata;
  const last = paymentReceipt?.removedAt || !charge.refundTxHash ? paymentReceipt : refundReceipt;
  const status = Object.values(last?.notices ?? {}).find((value) => value.owner)?.status;
  return status === 'retryable' ? 'unconfirmed' : status === 'rejected' ? 'failed' : status;
}

const noticeOrder = [
  'unconfirmed',
  'retryable',
  'rejected',
  'accepted',
  ...receiptStatusOrder,
] as const;

export function merchantPaymentFailure(
  charge: MerchantChargeRecord,
  input: PayMerchantChargeAtomicInput
): PayMerchantChargeFailureReason | null {
  if (!Number.isSafeInteger(input.paidAmountCents) || input.paidAmountCents < 1)
    return 'invalid_amount';
  if (!input.txHash.trim()) return 'already_used';
  if (
    charge.fixedAmount &&
    charge.status === 'processing' &&
    input.observation?.intentId &&
    input.observation.intentId === charge.metadata.paymentReceipt?.intentId
  ) {
    return charge.amountCents === input.paidAmountCents ? null : 'amount_immutable';
  }
  if (
    charge.status !== 'open' ||
    (charge.paymentCodeExpiresAt && charge.paymentCodeExpiresAt <= input.nowIso) ||
    (charge.fixedAmount && charge.amountCents !== input.paidAmountCents)
  ) {
    return classifyFixedChargePayFailure(charge, input.paidAmountCents, input.nowIso);
  }
  if (input.observation?.intentId && charge.fixedAmount) return 'already_used';
  return null;
}

export function replaceMerchantReceipt(
  input: Extract<IndexedReceiptReplacement, { kind: 'merchant' }>,
  intentId: string
) {
  const { charge, leg, priorTxHash, transfer, updatedAt } = input;
  const { logIndex, blockOrLedger, blockHash, txHash } = transfer;
  if (
    logIndex < 0 ||
    !blockOrLedger ||
    transfer.network !== charge.metadata['network'] ||
    !/^[0-9a-f]{64}$/.test(txHash) ||
    txHash === priorTxHash
  )
    return null;
  const payment = leg === 'payment';
  const receipt = payment ? charge.metadata.paymentReceipt : charge.metadata.refundReceipt;
  if (!receipt?.removedAt || receipt.intentId !== intentId) return null;
  const next = merchantReceiptTransition(charge, {
    kind: 'observe',
    id: charge.id,
    leg,
    txHash: priorTxHash,
    location: { logIndex, blockOrLedger, blockHash, intentId },
    nowIso: updatedAt,
  });
  if (!next) return null;
  if (!payment) return { ...next, refundTxHash: txHash };
  const approvalId = charge.refundApprovalId;
  if (!approvalId || receipt.refundBinding?.approvalId === approvalId) return { ...next, txHash };
  return {
    ...next,
    txHash,
    metadata: {
      ...next.metadata,
      paymentReceipt: {
        ...next.metadata.paymentReceipt,
        refundBinding: { approvalId, paymentHash: priorTxHash },
      },
    },
  };
}

export function merchantReceiptTransition(
  charge: MerchantChargeRecord,
  event: MerchantReceiptTransition
): MerchantChargeRecord | null {
  const payment = event.leg === 'payment';
  const key = payment ? 'paymentReceipt' : 'refundReceipt';
  const receipt = charge.metadata[key];
  const updated = { ...charge, updatedAt: event.nowIso };
  if (event.kind === 'reserve' || event.kind === 'release') {
    if (
      !payment &&
      (!event.approvalId ||
        event.approvalId !== charge.refundApprovalId ||
        (charge.status !== 'refund_pending' &&
          !(event.kind === 'release' && charge.status === 'reversed')) ||
        charge.refundTxHash)
    )
      return null;
    if (event.kind === 'release') {
      if (receipt?.intentId !== event.intentId && (payment || receipt?.intentId)) return null;
      if (payment && charge.status !== 'processing') return null;
      const metadata = { ...charge.metadata };
      delete metadata[key];
      if (!payment && event.approvalId) metadata['releasedRefundApprovalId'] = event.approvalId;
      return {
        ...updated,
        metadata,
        status: payment ? 'open' : charge.status === 'reversed' ? 'reversed' : 'paid',
        refundApprovalId: null,
      };
    }
    if (
      receipt?.intentId === event.intentId &&
      (payment ? charge.status === 'processing' : charge.status === 'refund_pending')
    )
      return charge;
    if (receipt?.intentId) return null;
    if (payment) {
      if (
        charge.status !== 'open' ||
        (charge.paymentCodeExpiresAt && charge.paymentCodeExpiresAt <= event.nowIso)
      )
        return null;
      if (!charge.fixedAmount) return charge;
    }
    return {
      ...updated,
      status: payment ? 'processing' : 'refund_pending',
      metadata: { ...charge.metadata, [key]: { intentId: event.intentId } },
    };
  }
  if (
    !('txHash' in event) ||
    (payment ? charge.txHash : charge.refundTxHash)?.toLowerCase() !== event.txHash.toLowerCase()
  )
    return null;
  if (event.kind === 'reserve_notice' || event.kind === 'notice_status') {
    if (!receipt) return null;
    const { recipientHash, attemptId } = event;
    const previous = receipt.notices?.[recipientHash];
    if (event.kind === 'reserve_notice') {
      if (
        receipt.delivery?.claimId !== event.claimId ||
        (previous && previous.status !== 'retryable')
      )
        return null;
    } else if (
      !previous ||
      previous.attemptId !== attemptId ||
      (previous.messageHash && previous.messageHash !== event.messageHash) ||
      noticeOrder.indexOf(previous.status) >= noticeOrder.indexOf(event.status)
    )
      return null;
    const notices = {
      ...receipt.notices,
      [recipientHash]:
        event.kind === 'reserve_notice'
          ? { attemptId, owner: event.owner, status: 'unconfirmed' as const }
          : {
              ...previous!,
              status: event.status,
              ...(event.messageHash ? { messageHash: event.messageHash } : {}),
            },
    };
    return { ...charge, metadata: { ...charge.metadata, [key]: { ...receipt, notices } } };
  }
  const location = 'location' in event ? event.location : undefined;
  let next: MerchantReceipt;
  if (event.kind === 'notify') {
    if (receipt?.notifiedAt || event.revision !== (receipt?.revision ?? 0)) return null;
    const delivery = receipt?.delivery;
    if (delivery?.claimId && Date.parse(event.nowIso) - Date.parse(delivery.startedAt) < 60000)
      return null;
    next = {
      ...receipt,
      delivery: { claimId: event.claimId, startedAt: event.nowIso, sent: delivery?.sent ?? [] },
    };
  } else if (event.kind === 'delivery') {
    if (receipt?.delivery?.claimId !== event.claimId) return null;
    const { delivery, ...previous } = receipt;
    next = event.complete
      ? { ...previous, notifiedAt: event.nowIso }
      : { ...previous, delivery: { ...delivery, claimId: null, sent: event.sent } };
  } else if (event.kind === 'remove') {
    if (
      receipt?.removedAt ||
      (location?.logIndex !== undefined &&
        receipt?.logIndex !== undefined &&
        location.logIndex !== receipt.logIndex) ||
      (location?.blockOrLedger != null &&
        receipt?.blockOrLedger != null &&
        location.blockOrLedger !== receipt.blockOrLedger) ||
      (location?.blockHash && receipt?.blockHash && location.blockHash !== receipt.blockHash)
    )
      return null;
    const {
      delivery: _delivery,
      notifiedAt: _notified,
      notices: _notices,
      ...metadata
    } = receipt ?? {};
    next = { ...metadata, revision: (receipt?.revision ?? 0) + 1, removedAt: event.nowIso };
  } else {
    if (!location) return null;
    if (!receipt?.removedAt && receipt?.logIndex !== undefined) {
      if (receipt.logIndex !== location.logIndex) return null;
      if ((location.blockOrLedger ?? 0) < (receipt.blockOrLedger ?? 0)) return null;
      if (
        receipt.blockOrLedger === location.blockOrLedger &&
        (!location.blockHash || location.blockHash === receipt.blockHash)
      )
        return null;
    }
    const { removedAt: _removedAt, ...retained } = receipt ?? {};
    if (receipt?.removedAt) {
      const {
        delivery: _delivery,
        notifiedAt: _notified,
        notices: _notices,
        ...metadata
      } = retained;
      next = { ...metadata, ...location, revision: (receipt.revision ?? 0) + 1 };
    } else next = { ...retained, ...location };
  }
  const metadata = { ...charge.metadata, [key]: next };
  return {
    ...updated,
    metadata,
    status: metadata.paymentReceipt?.removedAt
      ? 'reversed'
      : charge.refundTxHash && !metadata.refundReceipt?.removedAt
        ? 'refunded'
        : charge.refundApprovalId
          ? 'refund_pending'
          : 'paid',
  };
}
