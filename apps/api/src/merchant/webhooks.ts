import {
  MERCHANT_WEBHOOK_EVENTS,
  type MerchantWebhookEvent,
  type MerchantWebhookRecord,
} from '@stellar-whatsapp/db';
import { assertSafeStellarHttpsUrl } from '@stellar-whatsapp/wallet-stellar';
import { openValue } from '../approval/finality';

export function merchantEndpoint(url: string) {
  if (/[?#\\\s]/.test(url)) throw new Error('INVALID_WEBHOOK');
  return assertSafeStellarHttpsUrl(url, 'Merchant webhook');
}

export function webhookEvents(events: readonly MerchantWebhookEvent[]) {
  const selected = new Set(events);
  if (selected.has('charge.paid')) selected.add('charge.payment_reversed');
  if (selected.has('charge.refund_pending')) selected.add('charge.refund_cancelled');
  if (selected.has('charge.refunded')) selected.add('charge.refund_reversed');
  return MERCHANT_WEBHOOK_EVENTS.filter((name) => selected.has(name));
}

export function webhookKeyBinding({
  workspaceId,
  merchantCustomerId,
  id,
  url,
}: Pick<MerchantWebhookRecord, 'workspaceId' | 'merchantCustomerId' | 'id' | 'url'>) {
  return JSON.stringify(['merchant:webhook-key:v1', workspaceId, merchantCustomerId, id, url]);
}

export async function webhookKey(hook: MerchantWebhookRecord, secret?: string) {
  if (!hook.active || hook.revokedAt || !hook.signingSecret) throw new Error('WEBHOOK_INACTIVE');
  if (hook.merchantCustomerId === null) return hook.signingSecret;
  if (!secret) throw new Error('WEBHOOK_KEY_UNAVAILABLE');
  const value = await openValue(secret, webhookKeyBinding(hook), hook.signingSecret);
  if (typeof value !== 'string' || !/^whsec_[0-9a-f]{64}$/.test(value))
    throw new Error('WEBHOOK_KEY_UNAVAILABLE');
  return value;
}
