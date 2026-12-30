CREATE INDEX IF NOT EXISTS idx_approval_open ON wallet_approval_sessions (consumed_at)
  WHERE json_extract(execution_result_json, '$.status') IN ('executing', 'broadcast_uncertain', 'submitted', 'applying', 'retry_projection', 'deploying', 'awaiting_conversion', 'unverified');
CREATE INDEX IF NOT EXISTS idx_claim_open ON claimable_payment_links (updated_at)
  WHERE status IN ('redeeming', 'returning', 'review_required');
CREATE INDEX IF NOT EXISTS idx_claim_due ON claimable_payment_links (expires_at)
  WHERE status = 'funded';
ALTER TABLE wallet_browser_sessions ADD COLUMN ends_at INTEGER;
ALTER TABLE wallet_browser_sessions ADD COLUMN idle_seconds INTEGER NOT NULL DEFAULT 0;
