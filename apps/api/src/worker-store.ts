import { createD1HarnessStore, type D1DatabaseLike, type HarnessStore } from '@stellar-whatsapp/db';
import { HTTPException } from 'hono/http-exception';

const ready = new WeakMap<D1DatabaseLike, HarnessStore>();

export async function workerStore(db: D1DatabaseLike | undefined) {
  if (!db) throw new HTTPException(503, { message: 'Storage unavailable' });
  const cached = ready.get(db);
  if (cached) return cached;
  try {
    await db
      .prepare(`SELECT claimable_payment_links.note,merchant_webhooks.last_delivery_json,merchant_webhooks.last_change_id,merchant_webhooks.revision,sealed_outcome,pending_json,whatsapp_status,whatsapp_attempt,receipt_opt_in,receipt_choice_at,receipt_choice_source,last_inbound_at FROM wallet_cashflow_inclusions INDEXED BY idx_wallet_cashflow_inclusion
      CROSS JOIN referrals INDEXED BY idx_referrals_referred_unique
      CROSS JOIN inbound_deposits
      CROSS JOIN claimable_payment_links
      CROSS JOIN channel_identities
      CROSS JOIN fx_principal_quotes
      CROSS JOIN stellar_receipt_bindings INDEXED BY idx_stellar_receipt_inner
      CROSS JOIN merchant_webhooks INDEXED BY idx_merchant_hook_destination
      CROSS JOIN wallet_browser_sessions
      WHERE wallet_browser_sessions.idle_seconds>0 AND referred_customer_id IS NOT NULL AND merchant_webhooks.merchant_customer_id IS NOT NULL AND merchant_webhooks.revoked_at IS NULL LIMIT 0`)
      .all();
  } catch (cause) {
    throw new HTTPException(503, { message: 'Storage unavailable', cause });
  }
  const store = createD1HarnessStore(db);
  ready.set(db, store);
  return store;
}
