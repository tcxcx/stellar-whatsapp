CREATE INDEX IF NOT EXISTS idx_approval_spend ON wallet_approval_sessions (customer_id,consumed_at);
CREATE INDEX IF NOT EXISTS idx_approval_nonce ON wallet_approval_sessions (customer_id,json_extract(prepared_json,'$.intent.nonce')) WHERE consumed_at IS NOT NULL;
