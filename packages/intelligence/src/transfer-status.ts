import { isMoneyGramAnchorDomain } from '@stellar-whatsapp/wallet-stellar';
import type {
  AnchorSessionRecord,
  ClaimablePaymentLinkRecord,
  CustomerWalletRecord,
  WalletCashflowEventRecord,
  InboundDepositNetwork,
  HarnessStore,
  RemittanceSettlementRecord,
  WalletApprovalSessionRecord,
} from '@stellar-whatsapp/db';
import { z } from 'zod';

export function hasPickupReference(session: AnchorSessionRecord) {
  return Boolean(
    session.network &&
    isMoneyGramAnchorDomain(session.network, session.anchorDomain) &&
    session.kind === 'withdraw' &&
    session.stellarTxHash &&
    session.status === 'pending_user_transfer_complete' &&
    session.settlement.providerStatus === session.status &&
    session.settlement.confirmedAt &&
    session.settlement.sealedPickup
  );
}

export function approvalState(record: WalletApprovalSessionRecord, now: Date) {
  const status = record.executionResult?.['status'];
  switch (status) {
    case 'reauthorization_required':
    case 'reversed':
    case 'rejected':
      return status;
    case 'cancelled':
      return 'rejected';
    case 'broadcast_uncertain':
      return record.executionResult?.['relayTransactionId'] ? 'submitted' : 'unconfirmed';
    case 'unverified':
      return 'unconfirmed';
    case 'registration_conflict':
    case 'deploy_failed':
    case 'rejected_nonce_replayed':
    case 'failed':
      return 'failed';
  }
  if (!record.consumedAt) return record.expiresAt <= now.toISOString() ? 'expired' : 'pending';
  if (status === 'approved' || status === 'completed') return status;
  return 'submitted';
}

export function walletApprovalState(record: WalletApprovalSessionRecord, now: Date) {
  const state = approvalState(record, now);
  return state === 'approved' || state === 'completed' ? 'confirmed' : state;
}

export function paymentLinkView(row: ClaimablePaymentLinkRecord, nowIso: string) {
  const { id, amountCents, currency, expiresAt } = row;
  const status =
    (row.status === 'open' || row.status === 'funded') && expiresAt <= nowIso
      ? 'expired'
      : row.status;
  return { id, amountCents, currency, status, expiresAt };
}

const resultRefs = z.object({
  claimableLink: z.object({ id: z.string() }).nullish(),
  settlement: z.object({ settlementId: z.string() }).nullish(),
  referenceCode: z.string().nullish(),
});
type PaymentQuery = Parameters<HarnessStore['findRemittanceSettlement']>[0];

export async function resolvePayment(store: HarnessStore, query: PaymentQuery) {
  const { workspaceId, customerId, referenceOrId, approvalId, txHash } = query;
  const [direct, record] = await Promise.all([
    store.findRemittanceSettlement(query),
    approvalId ? store.getWalletApprovalForRequest(customerId, approvalId) : null,
  ]);
  const session =
    record?.workspaceId === workspaceId &&
    record.customerId === customerId &&
    record.approvalId === approvalId
      ? record
      : null;
  if (direct) return { settlement: direct, session };
  const refs = resultRefs.safeParse(session?.executionResult).data;
  const key = refs?.settlement?.settlementId ?? refs?.referenceCode;
  if (session && key) {
    const settlement = await store.findRemittanceSettlement({
      workspaceId,
      customerId,
      referenceOrId: key,
      txHash,
    });
    if (
      settlement &&
      (!referenceOrId ||
        [settlement.settlementId, settlement.referenceCode].includes(referenceOrId)) &&
      (!settlement.metadata['intentId'] || settlement.metadata['intentId'] === session.intentId) &&
      (!settlement.metadata['approvalId'] || settlement.metadata['approvalId'] === approvalId)
    )
      return { settlement, session };
  }
  const linkId = refs?.claimableLink?.id ?? (!approvalId ? referenceOrId : undefined);
  if (referenceOrId && referenceOrId !== linkId) return {};
  const link = linkId
    ? await store.getClaimablePaymentLink(linkId)
    : txHash && !approvalId
      ? await store.getClaimablePaymentLinkByTransaction(txHash)
      : null;
  if (
    link &&
    link.senderCustomerId === customerId &&
    link.workspaceId === workspaceId &&
    (!txHash ||
      [link.txHash, link.claimTxHash].some((hash) => hash?.toLowerCase() === txHash.toLowerCase()))
  )
    return { link, session };
  return !referenceOrId && !txHash ? { session } : {};
}

export function settlementSource(
  row: RemittanceSettlementRecord,
  wallet: CustomerWalletRecord
): InboundDepositNetwork | null {
  if (wallet.workspaceId !== row.workspaceId || wallet.customerId !== row.customerId) return null;
  const hash = row.walletTxHash;
  if (!hash) return null;
  if (
    row.sourceChain === 'XLM' &&
    /^[a-f0-9]{64}$/i.test(hash) &&
    (wallet.stellarNetwork === 'stellar-testnet' || wallet.stellarNetwork === 'stellar-mainnet')
  )
    return wallet.stellarNetwork;
  if (
    row.sourceChain === 'ARC' &&
    /^0x[a-f0-9]{64}$/i.test(hash) &&
    (wallet.arcNetwork === 'arc-testnet' || wallet.arcNetwork === 'arc-mainnet')
  )
    return wallet.arcNetwork;
  return null;
}

export function matchesSettlementDebit(
  row: RemittanceSettlementRecord,
  debit: WalletCashflowEventRecord
) {
  if (
    debit.reorgedAt ||
    debit.direction !== 'outflow' ||
    debit.customerId !== row.customerId ||
    debit.workspaceId !== row.workspaceId ||
    debit.txHash !== row.walletTxHash?.toLowerCase() ||
    debit.currency !== row.sendCurrency ||
    debit.amountDisplayCents !== row.sendAmountCents
  )
    return false;
  if (debit.referenceId)
    return [row.settlementId, row.metadata['intentId'], row.metadata['paymentRequestId']].includes(
      debit.referenceId
    );
  if (row.metadata['intentId'] || row.idempotencyKey.startsWith('approval:')) return false;
  const symbol = row.sendCurrency === 'USD' ? 'USDC' : row.sendCurrency === 'EUR' ? 'EURC' : null;
  if (!symbol || debit.asset !== symbol) return false;
  const factor = debit.network.startsWith('stellar-') ? 100000n : 10000n;
  return BigInt(row.sendAmountCents) * factor === BigInt(debit.amountMinor);
}

export async function settlementReversed(
  store: HarnessStore,
  row: RemittanceSettlementRecord,
  network: InboundDepositNetwork
) {
  if (!row.walletTxHash) return true;
  const key = { network, txHash: row.walletTxHash };
  if (!(await store.isWalletCashflowRemoved(key))) return false;
  const active = await store.listWalletCashflowByTransaction({
    ...key,
    customerId: row.customerId,
    workspaceId: row.workspaceId,
  });
  return active.filter((leg) => matchesSettlementDebit(row, leg)).length !== 1;
}

export async function currentSettlementStatus(
  store: HarnessStore,
  row: RemittanceSettlementRecord,
  wallet?: CustomerWalletRecord | null
) {
  const network = wallet && settlementSource(row, wallet);
  if (
    network &&
    settlementStatus(row.status) === 'paid' &&
    (await settlementReversed(store, row, network))
  )
    return 'reversed';
  return row.status;
}

export function settlementStatus(status: string) {
  switch (status.toLowerCase()) {
    case 'paid':
    case 'settled':
    case 'confirmed':
    case 'completed':
      return 'paid';
    case 'reversed':
      return 'reversed';
    case 'failed':
    case 'rejected':
    case 'cancelled':
      return 'failed';
    case 'processing':
    case 'wallet_submitted':
    case 'fx_converted':
    case 'anchor_pending':
    case 'bank_payout_pending':
      return 'processing';
    default:
      return 'pending';
  }
}

export function deliveryName(row: RemittanceSettlementRecord) {
  if (row.deliveryRail === 'mobile_wallet') return 'Wallet payment';
  if (row.deliveryRail === 'cash_pickup') return 'Cash pickup';
  return 'Bank transfer';
}

export type PaymentStep = {
  readonly id: string;
  readonly label: string;
  readonly status: 'completed' | 'active' | 'pending' | 'failed';
  readonly timestamp?: string;
  readonly detail?: string;
};

const descriptions: Readonly<Record<string, string>> = {
  pending: 'Awaiting authorization',
  submitted: 'Payment submitted for confirmation',
  processing: 'Awaiting confirmation',
  confirmed: 'Confirmed',
  paid: 'Payment confirmed',
  open: 'Awaiting payment',
  funded: 'Funds ready to collect',
  redeeming: 'Collection in progress',
  claimed: 'Funds collected',
  paying: 'Payment in progress',
  expired: 'Link expired',
  rejected: 'Authorization declined',
  cancelled: 'Cancelled',
  failed: 'Payment failed',
  reversed: 'Payment reversed',
  returning: 'Returning funds to sender',
  returned: 'Funds returned to sender',
  return_reversed: 'Return reversed',
  funding_reversed: 'Funding reversed',
  reauthorization_required: 'A new authorization is required',
  unconfirmed: 'Outcome unknown. Check activity before trying again.',
  staged: 'Awaiting approval',
};
export function paymentStepStatus(status: string): PaymentStep['status'] {
  if (['paid', 'confirmed', 'claimed', 'returned'].includes(status)) return 'completed';
  return [
    'failed',
    'cancelled',
    'rejected',
    'expired',
    'reversed',
    'return_reversed',
    'funding_reversed',
  ].includes(status)
    ? 'failed'
    : 'active';
}

export function paymentTimeline(input: {
  transferId: string;
  status: string;
  rawStatus: string;
  createdAt: string;
  updatedAt?: string | null;
  title: string;
  detail?: string;
  stage?: string;
}) {
  const { status, rawStatus, createdAt, updatedAt, title, detail, transferId } = input;
  const stageLabel = input.stage ?? descriptions[status] ?? 'Awaiting confirmation';
  const outcome = paymentStepStatus(status);
  const steps: PaymentStep[] = [
    {
      id: 'created',
      label: title,
      status: 'completed',
      timestamp: createdAt,
      ...(detail ? { detail } : {}),
    },
    {
      id: 'state',
      label: stageLabel,
      status: outcome,
      ...(updatedAt ? { timestamp: updatedAt } : {}),
    },
  ];
  return {
    found: true,
    transferId,
    status,
    rawStatus,
    stageLabel,
    steps,
    ...(outcome === 'completed' && updatedAt ? { confirmedAt: updatedAt } : {}),
  };
}
