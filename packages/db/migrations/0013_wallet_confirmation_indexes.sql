CREATE INDEX IF NOT EXISTS idx_approval_transaction ON wallet_approval_sessions (json_extract(execution_result_json, '$.network'), lower(json_extract(execution_result_json, '$.txHash')));
CREATE UNIQUE INDEX IF NOT EXISTS idx_claim_funding ON claimable_payment_links (lower(tx_hash));
CREATE UNIQUE INDEX IF NOT EXISTS idx_claim_payout ON claimable_payment_links (lower(claim_tx_hash));
