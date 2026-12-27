ALTER TABLE merchant_webhooks ADD COLUMN merchant_customer_id TEXT;
ALTER TABLE merchant_webhooks ADD COLUMN revision INTEGER NOT NULL DEFAULT 1;
ALTER TABLE merchant_webhooks ADD COLUMN revoked_at TEXT;
ALTER TABLE merchant_webhooks ADD COLUMN last_change_id TEXT;
ALTER TABLE merchant_webhooks ADD COLUMN last_delivery_json TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS idx_merchant_hook_destination ON merchant_webhooks(workspace_id, merchant_customer_id, url) WHERE merchant_customer_id IS NOT NULL AND revoked_at IS NULL;
