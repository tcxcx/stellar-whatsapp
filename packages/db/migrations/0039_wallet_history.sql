ALTER TABLE claimable_payment_links ADD COLUMN note TEXT;
UPDATE claimable_payment_links SET note = (
  SELECT json_extract(s.prepared_json, '$.actionMetadata.note') FROM wallet_approval_sessions AS s
  WHERE s.customer_id = claimable_payment_links.sender_customer_id
    AND json_extract(s.execution_result_json, '$.claimableLink.id') = claimable_payment_links.id
    AND json_extract(s.prepared_json, '$.actionMetadata.mode') IN ('create', 'fund')
  LIMIT 1
);
CREATE INDEX IF NOT EXISTS idx_approval_history ON wallet_approval_sessions (customer_id, coalesce(consumed_at, created_at), intent_id);
CREATE INDEX IF NOT EXISTS idx_link_addressed ON claimable_payment_links (recipient_hint) WHERE recipient_hint IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_link_claimed ON claimable_payment_links (claimed_by_customer_id) WHERE claimed_by_customer_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_charge_history ON merchant_charges (merchant_customer_id, coalesce(paid_at, created_at), id);
CREATE INDEX IF NOT EXISTS idx_cashflow_history ON wallet_cashflow_events (customer_id, occurred_at_ms, id);
CREATE INDEX IF NOT EXISTS idx_settlement_tx ON remittance_settlements (lower(wallet_tx_hash));
