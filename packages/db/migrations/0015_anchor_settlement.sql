ALTER TABLE anchor_sessions ADD COLUMN network TEXT;
ALTER TABLE anchor_sessions ADD COLUMN wallet_address TEXT;
ALTER TABLE anchor_sessions ADD COLUMN revision INTEGER NOT NULL DEFAULT 0;
ALTER TABLE anchor_sessions ADD COLUMN settlement_json TEXT NOT NULL DEFAULT '{}';

CREATE UNIQUE INDEX IF NOT EXISTS idx_anchor_external ON anchor_sessions (network, anchor_domain, external_tx_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_anchor_transaction ON anchor_sessions (network, stellar_tx_hash, wallet_address, kind);
