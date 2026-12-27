ALTER TABLE wallet_cashflow_events ADD COLUMN block_hash TEXT;

CREATE TABLE IF NOT EXISTS wallet_cashflow_removals (
  network TEXT NOT NULL,
  tx_hash TEXT NOT NULL,
  log_index INTEGER NOT NULL,
  block_hash TEXT NOT NULL DEFAULT '',
  block_or_ledger INTEGER,
  reorged_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_wallet_cashflow_removal
  ON wallet_cashflow_removals (network, tx_hash, log_index, block_hash);

INSERT OR IGNORE INTO wallet_cashflow_removals (network, tx_hash, log_index, block_or_ledger, reorged_at)
SELECT network, tx_hash, log_index, MAX(block_or_ledger), MAX(reorged_at)
FROM wallet_cashflow_events
WHERE reorged_at IS NOT NULL
GROUP BY network, tx_hash, log_index;
