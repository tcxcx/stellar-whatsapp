CREATE TABLE IF NOT EXISTS wallet_cashflow_inclusions (
  position INTEGER PRIMARY KEY AUTOINCREMENT,
  network TEXT NOT NULL,
  tx_hash TEXT NOT NULL,
  log_index INTEGER NOT NULL,
  block_hash TEXT NOT NULL,
  block_or_ledger INTEGER,
  pending_json TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_wallet_cashflow_inclusion
  ON wallet_cashflow_inclusions (network, tx_hash, log_index, block_hash);
