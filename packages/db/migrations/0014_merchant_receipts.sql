CREATE UNIQUE INDEX IF NOT EXISTS idx_merchant_payment_tx ON merchant_charges(lower(tx_hash));
CREATE UNIQUE INDEX IF NOT EXISTS idx_merchant_refund_tx ON merchant_charges(lower(refund_tx_hash));
CREATE INDEX IF NOT EXISTS idx_merchant_open_destination ON merchant_charges(json_extract(metadata_json, '$.network'), json_extract(metadata_json, '$.destination'), status);
CREATE INDEX IF NOT EXISTS idx_merchant_customer_created ON merchant_charges(workspace_id, merchant_customer_id, created_at);
CREATE UNIQUE INDEX IF NOT EXISTS idx_merchant_static_intent ON merchant_charges(parent_static_charge_id, json_extract(metadata_json, '$.paymentReceipt.intentId'));
