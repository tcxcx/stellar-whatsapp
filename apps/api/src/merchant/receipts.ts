import {
  matchesMerchantRefund,
  type HarnessStore,
  type MerchantChargeRecord,
  type MerchantObservation,
  type IndexedReceiptReplacement,
  type WalletApprovalSessionRecord,
} from '@stellar-whatsapp/db';
import type { CanonicalTransferIntent } from '@stellar-whatsapp/wallet-core';
import { recordMerchantPaymentCashflow, recordMerchantRefundCashflow } from '../cashflow';
import type { ConfirmedWalletTransfer, WalletTransferRemoval } from '../deposits';
import {
  matchesMerchantTransfer,
  readClassicPayment,
  stellarNetwork,
  type MerchantLeg,
} from './proof';
import type { CreateMerchantAppOptions, MerchantWorkerEnv } from './routes';

interface ApprovalContext {
  readonly record: WalletApprovalSessionRecord;
  readonly actionMetadata?: Readonly<Record<string, unknown>> | null;
  readonly env?: MerchantWorkerEnv;
}
interface MerchantApproval extends ApprovalContext {
  readonly intent: CanonicalTransferIntent;
}
interface MerchantConfirmation extends MerchantApproval {
  readonly submission: {
    readonly network: string;
    readonly status: string;
    readonly txHash?: string;
    readonly ledgerOrBlock?: number | null;
  };
  readonly location?: WalletTransferRemoval;
}
export interface MerchantHooks {
  notify(input: {
    charge: MerchantChargeRecord;
    event: 'charge.cancelled' | 'charge.refund_pending' | 'charge.refund_cancelled';
    approvalId?: string | null;
    env?: MerchantWorkerEnv;
  }): Promise<void>;
  reserve(input: MerchantApproval): Promise<boolean>;
  release(input: ApprovalContext): Promise<void>;
  replacement(
    input: MerchantApproval & { priorTxHash: string; transfer: ConfirmedWalletTransfer }
  ): Promise<Extract<IndexedReceiptReplacement, { kind: 'merchant' }> | null>;
  confirm(input: MerchantConfirmation): Promise<MerchantChargeRecord | null>;
  onTransfer(event: ConfirmedWalletTransfer, env?: MerchantWorkerEnv): Promise<void>;
  onRemoval(event: WalletTransferRemoval, env?: MerchantWorkerEnv): Promise<void>;
}

export interface MerchantDelivery {
  readonly sent: readonly string[];
  readonly complete: boolean;
}
export interface MerchantDispatch {
  readonly delivered: ReadonlySet<string>;
  readonly store: HarnessStore;
  readonly charge: MerchantChargeRecord;
  readonly leg: MerchantLeg;
  readonly nowDate: Date;
  readonly env: MerchantWorkerEnv | undefined;
}
interface ReceiptInput {
  readonly store: HarnessStore;
  readonly charge: MerchantChargeRecord;
  readonly leg: MerchantLeg;
  readonly transfer: ConfirmedWalletTransfer;
  readonly intentId?: string;
  readonly payerCustomerId?: string | null;
  readonly payerAddress?: string | null;
  readonly env?: MerchantWorkerEnv;
}

async function binding(store: HarnessStore, { record, actionMetadata }: ApprovalContext) {
  const approval = record.approvalId ? await store.getPendingApproval(record.approvalId) : null;
  const paymentId = actionMetadata?.['merchantChargeId'];
  const refundId =
    actionMetadata?.['merchantRefundChargeId'] ??
    (approval?.actionType === 'wallet.merchant_refund' ? approval.payload['chargeId'] : null);
  if (!paymentId && !refundId && approval?.actionType !== 'wallet.merchant_refund') return null;
  const id = paymentId ?? refundId;
  if ((paymentId && refundId) || typeof id !== 'string' || record.sessionKind !== 'transfer')
    return false;
  const charge = await store.getMerchantCharge(id);
  if (
    !charge ||
    (!paymentId && (!charge.refundApprovalId || !matchesMerchantRefund(approval, charge)))
  )
    return false;
  return { charge, approval, leg: paymentId ? ('payment' as const) : ('refund' as const) };
}

function intentTransfer(
  intent: CanonicalTransferIntent,
  txHash: string,
  now: Date,
  location?: WalletTransferRemoval
): ConfirmedWalletTransfer | null {
  if (
    intent.family !== 'stellar' ||
    intent.lane !== 'customer_self_custody' ||
    !stellarNetwork(intent.network) ||
    intent.assetDecimals !== 7 ||
    (location && (location.network !== intent.network || location.txHash.toLowerCase() !== txHash))
  )
    return null;
  return {
    network: intent.network,
    txHash,
    asset: intent.asset,
    currency: intent.displayCurrency,
    amountDisplayCents: intent.displayAmountCents,
    amountMinor: intent.amountMinor,
    recipientAddress: intent.recipientAddress,
    senderAddress: intent.walletAddress,
    occurredAtMs: now.getTime(),
    logIndex: location?.logIndex ?? -1,
    blockOrLedger: location?.blockOrLedger ?? null,
    blockHash: location?.blockHash,
  };
}

async function authorized(
  store: HarnessStore,
  { record, intent }: MerchantApproval,
  charge: MerchantChargeRecord,
  leg: MerchantLeg,
  transfer: ConfirmedWalletTransfer
) {
  if (
    record.intentId !== intent.intentId ||
    intent.beneficiaryId !== charge.id ||
    record.customerId !== intent.customerId ||
    !matchesMerchantTransfer(charge, leg, transfer)
  )
    return false;
  const [sender, merchant] = await Promise.all([
    store.getCustomerWallet(record.customerId),
    store.getCustomerWallet(charge.merchantCustomerId),
  ]);
  return (
    sender?.workspaceId === record.workspaceId &&
    sender.stellarAddress === intent.walletAddress &&
    sender.stellarNetwork === intent.network &&
    merchant?.workspaceId === charge.workspaceId &&
    merchant.stellarAddress === charge.metadata['destination'] &&
    merchant.stellarNetwork === intent.network &&
    (leg === 'refund'
      ? merchant.customerId === sender.customerId
      : merchant.customerId !== sender.customerId)
  );
}

function observation(transfer: ConfirmedWalletTransfer, intentId?: string): MerchantObservation {
  return {
    ...(intentId ? { intentId } : {}),
    ...(transfer.logIndex >= 0 ? { logIndex: transfer.logIndex } : {}),
    blockOrLedger: transfer.blockOrLedger,
    ...(transfer.blockHash ? { blockHash: transfer.blockHash } : {}),
  };
}

function merchantIdForMemo(memo?: string) {
  if (!memo) return null;
  if (memo.startsWith('mchg_')) return memo;
  return /^[a-f0-9]{8}-[a-f0-9]{3}$/.test(memo) ? 'mchg_' + memo : null;
}

function matchesMemo(charge: MerchantChargeRecord, memo?: string) {
  if (memo === charge.id) return true;
  if (!memo || merchantIdForMemo(memo) !== charge.id) return false;
  const uri = URL.parse(charge.stellarUri);
  return uri?.protocol === 'web+stellar:' && uri.searchParams.get('memo') === memo;
}

function receiptLeg(charge: MerchantChargeRecord, txHash: string): MerchantLeg {
  return charge.refundTxHash?.toLowerCase() === txHash ? 'refund' : 'payment';
}

export function createMerchantReceipts(
  options: CreateMerchantAppOptions,
  resolveStore: (env: MerchantWorkerEnv | undefined) => Promise<HarnessStore>,
  now: () => Date,
  dispatch: (input: MerchantDispatch) => Promise<MerchantDelivery>,
  notifyTransition: MerchantHooks['notify']
) {
  async function project({ store, charge, leg, transfer, env }: ReceiptInput) {
    const nowDate = now();
    const nowIso = nowDate.toISOString();
    const txHash = transfer.txHash.toLowerCase();
    const location = observation(transfer);
    const receipt = { store, charge, occurredAtMs: transfer.occurredAtMs, nowIso, ...location };
    if (leg === 'payment') await recordMerchantPaymentCashflow({ ...receipt, txHash });
    else await recordMerchantRefundCashflow({ ...receipt, refundTxHash: txHash });
    const transition = { id: charge.id, leg, txHash, nowIso };
    if (await store.isWalletCashflowRemoved({ network: transfer.network, txHash, ...location })) {
      await store.transitionMerchantReceipt({ ...transition, kind: 'remove', location });
      return null;
    }
    return notify(store, charge, leg, txHash, env);
  }

  async function notify(
    store: HarnessStore,
    charge: MerchantChargeRecord,
    leg: MerchantLeg,
    txHash: string,
    env?: MerchantWorkerEnv
  ) {
    const nowDate = now();
    const transition = { id: charge.id, leg, txHash, nowIso: nowDate.toISOString() };
    const previous =
      leg === 'payment' ? charge.metadata.paymentReceipt : charge.metadata.refundReceipt;
    const claimId = crypto.randomUUID();
    const claimed = await store.transitionMerchantReceipt({
      ...transition,
      kind: 'notify',
      revision: previous?.revision ?? 0,
      claimId,
    });
    if (!claimed) return store.getMerchantCharge(charge.id);
    if (!previous?.delivery && !previous?.removedAt)
      await store.recordAuditEvent({
        workspaceId: charge.workspaceId,
        actorUserId:
          leg === 'refund'
            ? charge.merchantCustomerId
            : (charge.payerCustomerId ?? charge.merchantCustomerId),
        category: 'merchant_pos',
        action: leg === 'refund' ? 'merchant.charge.refunded' : 'merchant.charge.paid',
        targetType: 'merchant_charge',
        targetId: charge.id,
        metadata: {
          mode: charge.mode,
          paidAmountCents: charge.paidAmountCents,
          currency: charge.currency,
          branchId: charge.branchId,
          registerId: charge.registerId,
          txHash,
          approvalId: charge.refundApprovalId,
        },
      });
    const delivered = new Set(previous?.delivery?.sent);
    const outcome = await dispatch({ store, charge: claimed, nowDate, env, leg, delivered });
    const completed = await store.transitionMerchantReceipt({
      ...transition,
      kind: 'delivery',
      claimId,
      ...outcome,
    });
    if (!outcome.complete)
      await store.recordAuditEvent({
        workspaceId: charge.workspaceId,
        actorUserId: charge.merchantCustomerId,
        category: 'merchant_pos',
        action: 'merchant.charge.notifications_incomplete',
        targetType: 'merchant_charge',
        targetId: charge.id,
        metadata: {
          leg,
          txHash,
          revision: previous?.revision ?? 0,
          delivered: outcome.sent.length,
        },
      });
    return completed ?? store.getMerchantCharge(charge.id);
  }

  async function settle(input: ReceiptInput) {
    const { store, charge, leg, transfer, intentId } = input;
    const txHash = transfer.txHash.toLowerCase();
    const location = observation(transfer, intentId);
    if (
      !matchesMerchantTransfer(charge, leg, transfer) ||
      (!intentId && !matchesMemo(charge, transfer.memo)) ||
      (await store.isWalletCashflowRemoved({ network: transfer.network, txHash, ...location }))
    )
      return null;
    const payer = leg === 'payment' ? transfer.senderAddress! : transfer.recipientAddress!;
    const wallet = await store.getCustomerWalletByAddress(payer, transfer.network);
    if (
      (input.payerAddress && input.payerAddress !== payer) ||
      (input.payerCustomerId && input.payerCustomerId !== wallet?.customerId)
    )
      return null;
    const nowIso = new Date(transfer.occurredAtMs).toISOString();
    let paid: MerchantChargeRecord | null;
    if (leg === 'payment') {
      const result = await store.payMerchantChargeAtomic({
        id: charge.id,
        paidAmountCents: transfer.amountDisplayCents,
        payerAddress: payer,
        payerCustomerId: wallet?.customerId ?? null,
        txHash,
        nowIso,
        observation: location,
      });
      paid = result.ok ? result.charge : null;
    } else paid = await store.completeMerchantChargeRefund(charge.id, txHash, nowIso, location);
    if (!paid) {
      const last = await store.getMerchantChargeByTransaction(txHash);
      if (
        !last ||
        receiptLeg(last, txHash) !== leg ||
        (last.id !== charge.id && last.parentStaticChargeId !== charge.id)
      )
        return null;
      const receipt =
        leg === 'payment' ? last.metadata.paymentReceipt : last.metadata.refundReceipt;
      if (receipt?.removedAt || receipt?.intentId !== intentId) return null;
      if (receipt?.notifiedAt) return intentId ? last : null;
      paid = last;
    }
    return project({ ...input, charge: paid });
  }

  const hooks: MerchantHooks = {
    notify: notifyTransition,
    async reserve(input) {
      const { env, record, intent } = input;
      const store = await resolveStore(env);
      const bound = await binding(store, input);
      if (!bound) return bound === null;
      const { charge, leg, approval } = bound;
      const nowDate = now();
      const transfer = intentTransfer(intent, '', nowDate);
      if (!transfer || !(await authorized(store, input, charge, leg, transfer))) return false;
      if (
        leg === 'refund' &&
        approval?.status !== 'pending' &&
        !(
          approval?.status === 'approved' &&
          charge.metadata.refundReceipt?.intentId === record.intentId
        )
      )
        return false;
      return Boolean(
        await store.transitionMerchantReceipt({
          id: charge.id,
          leg,
          kind: 'reserve',
          intentId: record.intentId,
          approvalId: record.approvalId,
          nowIso: nowDate.toISOString(),
        })
      );
    },
    async release(input) {
      const store = await resolveStore(input.env);
      const bound = await binding(store, input);
      if (!bound) return;
      const { record } = input;
      const released = await store.transitionMerchantReceipt({
        id: bound.charge.id,
        leg: bound.leg,
        kind: 'release',
        intentId: record.intentId,
        approvalId: record.approvalId,
        nowIso: now().toISOString(),
      });
      if (released && bound.leg === 'refund' && bound.approval) {
        if (bound.approval.status === 'pending')
          await store.decideApproval({
            workspaceId: record.workspaceId,
            approvalId: bound.approval.id,
            actorUserId: record.customerId,
            decision: 'cancelled',
          });
        await notifyTransition({
          charge: released,
          event: 'charge.refund_cancelled',
          approvalId: record.approvalId,
          env: input.env,
        });
      }
    },
    async replacement(input) {
      const { record, transfer, priorTxHash } = input;
      const store = await resolveStore(input.env);
      const bound = await binding(store, input);
      if (!bound || (bound.leg === 'refund' && bound.approval?.status !== 'approved')) return null;
      const { leg } = bound;
      const charge = await store.getMerchantChargeByTransaction(priorTxHash);
      if (
        !charge ||
        charge.workspaceId !== bound.charge.workspaceId ||
        charge.merchantCustomerId !== bound.charge.merchantCustomerId ||
        (leg === 'payment' && charge.payerCustomerId !== record.customerId) ||
        (charge.id !== bound.charge.id &&
          (leg !== 'payment' || charge.parentStaticChargeId !== bound.charge.id)) ||
        receiptLeg(charge, priorTxHash) !== leg ||
        !matchesMerchantTransfer(charge, leg, transfer) ||
        !(await authorized(store, input, bound.charge, leg, transfer))
      )
        return null;
      const receipt =
        leg === 'payment' ? charge.metadata.paymentReceipt : charge.metadata.refundReceipt;
      if (!receipt?.removedAt || receipt.intentId !== record.intentId) return null;
      return {
        kind: 'merchant',
        customerId: record.customerId,
        charge,
        leg,
        transfer,
        priorTxHash,
        updatedAt: now().toISOString(),
      };
    },
    async confirm(input) {
      const { env, record, intent, submission } = input;
      const txHash = submission.txHash?.toLowerCase();
      if (
        !stellarNetwork(intent.network) ||
        submission.status !== 'confirmed' ||
        submission.network !== intent.network ||
        !txHash ||
        !/^[a-f0-9]{64}$/.test(txHash)
      )
        return null;
      const store = await resolveStore(env);
      const bound = await binding(store, input);
      if (!bound) return null;
      const { charge, leg } = bound;
      const transfer = intentTransfer(
        intent,
        txHash,
        now(),
        input.location ?? {
          network: intent.network,
          txHash,
          blockOrLedger: submission.ledgerOrBlock,
        }
      );
      if (!transfer || !(await authorized(store, input, charge, leg, transfer))) return null;
      return settle({
        store,
        charge,
        leg,
        transfer,
        env,
        intentId: record.intentId,
        ...(leg === 'payment' ? { payerCustomerId: record.customerId } : {}),
      });
    },
    async onTransfer(event, env) {
      if (!stellarNetwork(event.network) || !event.senderAddress || !event.recipientAddress) return;
      const store = await resolveStore(env);
      const txHash = event.txHash.toLowerCase();
      const known = await store.getMerchantChargeByTransaction(txHash);
      if (known) {
        const leg = receiptLeg(known, txHash);
        if (
          !matchesMerchantTransfer(known, leg, event) ||
          (await store.isWalletCashflowRemoved(event))
        )
          return;
        const observed = await store.transitionMerchantReceipt({
          id: known.id,
          leg,
          kind: 'observe',
          txHash,
          location: observation(event),
          nowIso: now().toISOString(),
        });
        const receipt =
          leg === 'payment' ? known.metadata.paymentReceipt : known.metadata.refundReceipt;
        if (observed || !receipt?.notifiedAt)
          await project({ store, charge: observed ?? known, leg, transfer: event, env });
        return;
      }
      let memo = event.memo;
      if (!memo) {
        if (
          !(options.liveRpc ?? env?.STELLAR_LIVE_RPC === 'true') ||
          !event.senderAddress.startsWith('G') ||
          !event.recipientAddress.startsWith('G') ||
          !(await store.hasPendingMerchantTransfer(
            event.network,
            event.senderAddress,
            event.recipientAddress
          ))
        )
          return;
        const receipt = await readClassicPayment(options, env, event.network, txHash, 'webhook');
        if (
          !receipt ||
          receipt.senderAddress !== event.senderAddress ||
          receipt.recipientAddress !== event.recipientAddress ||
          receipt.amountMinor !== event.amountMinor ||
          receipt.asset !== event.asset ||
          (event.blockOrLedger !== null && event.blockOrLedger !== receipt.blockOrLedger)
        )
          return;
        memo = receipt.memo;
      }
      const id = merchantIdForMemo(memo);
      if (!id) return;
      const charge = await store.getMerchantCharge(id);
      if (!charge) return;
      const leg = charge.metadata['destination'] === event.senderAddress ? 'refund' : 'payment';
      await settle({ store, charge, leg, transfer: { ...event, memo }, env });
    },
    async onRemoval(removal, env) {
      if (!stellarNetwork(removal.network)) return;
      const store = await resolveStore(env);
      const txHash = removal.txHash.toLowerCase();
      const charge = await store.getMerchantChargeByTransaction(txHash);
      if (!charge || charge.metadata['network'] !== removal.network) return;
      const leg = receiptLeg(charge, txHash);
      const receipt =
        leg === 'payment' ? charge.metadata.paymentReceipt : charge.metadata.refundReceipt;
      if (removal.logIndex !== undefined && receipt?.logIndex === undefined) {
        const rows = await store.listWalletCashflowByTransaction({
          network: removal.network,
          txHash,
          includeReorged: true,
        });
        if (
          !rows.some(
            (row) =>
              row.referenceId === charge.id &&
              row.reorgedAt &&
              (row.logIndex === -1 || row.logIndex === removal.logIndex) &&
              (!row.blockHash || !removal.blockHash || row.blockHash === removal.blockHash) &&
              (row.blockOrLedger === null ||
                removal.blockOrLedger == null ||
                row.blockOrLedger === removal.blockOrLedger)
          )
        )
          return;
      }
      const changed = await store.transitionMerchantReceipt({
        id: charge.id,
        leg,
        kind: 'remove',
        txHash,
        location: removal,
        nowIso: now().toISOString(),
      });
      if (changed)
        await store.recordAuditEvent({
          workspaceId: charge.workspaceId,
          actorUserId: charge.merchantCustomerId,
          category: 'merchant_pos',
          action: 'merchant.charge.' + leg + '_reversed',
          targetType: 'merchant_charge',
          targetId: charge.id,
          metadata: { txHash, logIndex: removal.logIndex, blockOrLedger: removal.blockOrLedger },
        });
      if (changed) await notify(store, changed, leg, txHash, env);
      else if (receipt?.removedAt && !receipt.notifiedAt)
        await notify(store, charge, leg, txHash, env);
    },
  };
  return { hooks, settle };
}
