import { hashSecretToken, receiptStatusOrder, type HarnessStore } from '@stellar-whatsapp/db';
import type { WhatsAppStatusEvent } from '@stellar-whatsapp/whatsapp';
import { z } from 'zod';
import { openValue, sealValue } from './approval/finality';

const prefix = 'pasillo:v1:';
const target = z.strictObject({
  kind: z.enum([
    'approval',
    'deposit',
    'settlement',
    'merchant_payment',
    'merchant_refund',
    'message',
  ]),
  id: z.string().min(1).max(140),
  attempt: z.string().min(1).max(100),
});
const notice = z.object({
  attemptId: z.string(),
  messageHash: z.string().optional(),
  delivery: z.enum(receiptStatusOrder).optional(),
});
function scope(source: string, to: string) {
  return JSON.stringify(['whatsapp-receipt:v1', source.trim(), to.trim().replace(/^\+/, '')]);
}

export function merchantRecipientHash(chargeId: string, to: string) {
  return hashSecretToken(to.trim().replace(/^\+/, ''), 'merchant-notice:' + chargeId);
}

export async function receiptCallback(
  secret: string | undefined,
  source: string | undefined,
  to: string,
  targetData: z.infer<typeof target>
) {
  if (!secret || !source || !to) return;
  const parsed = target.safeParse(targetData);
  if (!parsed.success) return;
  const callback = prefix + (await sealValue(secret, scope(source, to), parsed.data));
  if (callback.length <= 512) return callback;
}

async function nextNotice(previous: unknown, attempt: string, event: WhatsAppStatusEvent) {
  const parsed = notice.safeParse(previous);
  if (!parsed.success || parsed.data.attemptId !== attempt) return;
  const { messageHash, delivery } = parsed.data;
  if (delivery && receiptStatusOrder.indexOf(delivery) >= receiptStatusOrder.indexOf(event.status))
    return;
  const hash = await hashSecretToken(event.id);
  if (messageHash && messageHash !== hash) return;
  return {
    attemptId: attempt,
    messageHash: hash,
    delivery: event.status,
    ok: event.status !== 'failed' && event.status !== 'deleted',
  };
}

export async function applyReceiptStatus(
  store: HarnessStore,
  secret: string | undefined,
  source: string | undefined,
  event: WhatsAppStatusEvent,
  messageFailed?: (approvalId: string) => Promise<void>
) {
  const { recipientId, receivingPhoneNumberId, callbackData } = event;
  if (
    !secret ||
    !source ||
    receivingPhoneNumberId !== source ||
    !recipientId ||
    !callbackData?.startsWith(prefix)
  )
    return;
  const opened = await openValue(
    secret,
    scope(source, recipientId),
    callbackData.slice(prefix.length)
  ).catch(() => null);
  const parsed = target.safeParse(opened);
  if (!parsed.success) return;
  const { kind, id, attempt } = parsed.data;
  if (kind === 'message') {
    if (event.status === 'failed') await messageFailed?.(id);
    return;
  }
  if (kind === 'merchant_payment' || kind === 'merchant_refund') {
    const charge = await store.getMerchantCharge(id);
    const payment = kind === 'merchant_payment';
    const txHash = payment ? charge?.txHash : charge?.refundTxHash;
    if (!charge || !txHash) return;
    await store.transitionMerchantReceipt({
      kind: 'notice_status',
      id,
      txHash,
      leg: payment ? 'payment' : 'refund',
      attemptId: attempt,
      recipientHash: await merchantRecipientHash(id, recipientId),
      status: event.status,
      messageHash: await hashSecretToken(event.id),
      nowIso: charge.updatedAt,
    });
    return;
  }
  if (kind === 'deposit') {
    await store.applyDepositReceiptStatus(id, {
      attempt,
      messageId: event.id,
      status: event.status,
      observedAt: new Date(Number(event.timestamp) * 1000).toISOString(),
    });
    return;
  }
  if (kind === 'approval') {
    const execution = (await store.getWalletApprovalSession(id))?.executionResult;
    if (!execution || execution['status'] === 'reversed') return;
    const whatsappReceipt = await nextNotice(execution['whatsappReceipt'], attempt, event);
    if (!whatsappReceipt) return;
    if (
      !(await store.updateWalletApprovalSessionExecution(
        id,
        { ...execution, whatsappReceipt },
        execution
      ))
    )
      throw new Error('Receipt changed during delivery');
    return;
  }
  const record = await store.getRemittanceSettlement(id);
  if (!record || !['paid', 'completed', 'settled'].includes(record.status)) return;
  const whatsappReceipt = await nextNotice(record.metadata['whatsappReceipt'], attempt, event);
  if (!whatsappReceipt) return;
  if (
    !(await store.updateRemittanceSettlement(id, {
      expected: record,
      updatedAt: record.updatedAt,
      metadata: { ...record.metadata, whatsappReceipt, whatsappNotice: event.status },
    }))
  )
    throw new Error('Receipt changed during delivery');
}
