import type { HarnessStore, MerchantChargeRecord, PendingApprovalRecord } from './store';

export function matchesMerchantRefund(
  approval: PendingApprovalRecord | null | undefined,
  charge: MerchantChargeRecord
) {
  const binding = charge.metadata.paymentReceipt?.refundBinding;
  const original = approval?.payload['originalTxHash'] ?? approval?.payload['txHash'];
  return (
    approval?.actionType === 'wallet.merchant_refund' &&
    (!charge.refundApprovalId || charge.refundApprovalId === approval.id) &&
    approval.workspaceId === charge.workspaceId &&
    approval.amountCents === charge.paidAmountCents &&
    approval.currency === charge.currency &&
    approval.payload['chargeId'] === charge.id &&
    approval.payload['merchantCustomerId'] === charge.merchantCustomerId &&
    !!charge.payerAddress &&
    approval.payload['payerAddress'] === charge.payerAddress &&
    !!charge.txHash &&
    (original === charge.txHash ||
      Boolean(
        binding &&
        binding.approvalId === approval.id &&
        charge.refundApprovalId === approval.id &&
        binding.paymentHash === original
      ))
  );
}

export async function refundRetryAt(store: HarnessStore, charge: MerchantChargeRecord) {
  const id = charge.refundApprovalId;
  if (
    !id ||
    charge.status !== 'refund_pending' ||
    charge.refundTxHash ||
    charge.metadata.refundReceipt ||
    charge.metadata.paymentReceipt?.removedAt
  )
    return null;
  const [approval, session] = await Promise.all([
    store.getPendingApproval(id),
    store.getWalletApprovalForRequest(charge.merchantCustomerId, id),
  ]);
  if (
    approval?.status !== 'pending' ||
    !matchesMerchantRefund(approval, charge) ||
    session?.consumedAt ||
    session?.executionResult
  )
    return null;
  return session && session.expiresAt > approval.expiresAt ? session.expiresAt : approval.expiresAt;
}

export async function stageMerchantRefund(input: {
  readonly store: HarnessStore;
  readonly charge: MerchantChargeRecord;
  readonly actorId: string;
  readonly channel: string;
  readonly reason?: string;
  readonly now: Date;
}) {
  const { store, charge, actorId, channel, reason, now } = input;
  const { workspaceId, paidAmountCents, payerAddress, txHash, currency } = charge;
  const retryAt = await refundRetryAt(store, charge);
  if (
    actorId !== charge.merchantCustomerId ||
    (charge.status !== 'paid' && (!retryAt || retryAt > now.toISOString())) ||
    !paidAmountCents ||
    !txHash ||
    !payerAddress ||
    payerAddress === charge.metadata['destination'] ||
    charge.metadata.paymentReceipt?.removedAt
  )
    return null;

  const payer = charge.payerCustomerId
    ? await store.getCustomerWallet(charge.payerCustomerId)
    : null;
  const recipientDisplayName =
    payer?.stellarAddress === payerAddress && payer.stellarNetwork === charge.metadata['network']
      ? payer.displayName?.trim()
      : null;
  const approval = await store.stageApproval({
    now,
    workspaceId,
    createdByUserId: actorId,
    ttlSeconds: 300,
    actionType: 'wallet.merchant_refund',
    summary:
      'Refund ' + (paidAmountCents / 100).toFixed(2) + ' ' + currency + ' for ' + charge.concept,
    amountCents: paidAmountCents,
    currency,
    sourceChannel: channel,
    payload: {
      chargeId: charge.id,
      merchantCustomerId: charge.merchantCustomerId,
      payerCustomerId: charge.payerCustomerId,
      payerAddress,
      recipientAddress: payerAddress,
      recipientDisplayName: recipientDisplayName || charge.concept,
      originalTxHash: txHash,
      branchId: charge.branchId,
      registerId: charge.registerId,
      concept: charge.concept,
      amountCents: paidAmountCents,
      currency,
      requiresPasskey: true,
      ...(reason ? { reason } : {}),
    },
  });
  const updated = await store.markMerchantChargeRefundPending(
    charge.id,
    approval.id,
    now.toISOString(),
    charge.refundApprovalId
  );
  if (!updated) {
    await store.decideApproval({
      approvalId: approval.id,
      workspaceId,
      actorUserId: actorId,
      decision: 'cancelled',
    });
    return null;
  }
  await store.recordAuditEvent({
    workspaceId,
    actorUserId: actorId,
    category: 'merchant_pos',
    action: 'merchant.charge.refund_staged',
    targetType: 'merchant_charge',
    targetId: charge.id,
    metadata: { approvalId: approval.id, amountCents: paidAmountCents, currency, channel },
  });
  return { charge: updated, approval };
}

export async function releaseMerchantRefund(
  store: HarnessStore,
  approval: PendingApprovalRecord,
  now: Date
): Promise<MerchantChargeRecord | null> {
  const chargeId = approval.payload['chargeId'];
  if (approval.actionType !== 'wallet.merchant_refund' || typeof chargeId !== 'string') return null;
  const current = await store.getPendingApproval(approval.id);
  if (
    current?.status !== 'cancelled' ||
    current.workspaceId !== approval.workspaceId ||
    current.payload['chargeId'] !== chargeId
  )
    return null;
  return store.transitionMerchantReceipt({
    id: chargeId,
    kind: 'release',
    leg: 'refund',
    approvalId: approval.id,
    nowIso: now.toISOString(),
  });
}
