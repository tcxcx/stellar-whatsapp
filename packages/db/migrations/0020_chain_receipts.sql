CREATE TABLE IF NOT EXISTS chain_receipts (
  network TEXT NOT NULL,
  tx_hash TEXT NOT NULL,
  block_or_ledger INTEGER NOT NULL CHECK(block_or_ledger > 0),
  block_hash TEXT,
  status TEXT NOT NULL CHECK(status IN ('confirmed','failed'))
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_chain_receipt ON chain_receipts(network,tx_hash);
