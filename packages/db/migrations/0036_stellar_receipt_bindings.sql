CREATE TABLE IF NOT EXISTS stellar_receipt_bindings (
  network TEXT NOT NULL,
  tx_hash TEXT NOT NULL,
  inner_hash TEXT NOT NULL,
  invocation_hash TEXT,
  relay_transaction_id TEXT NOT NULL,
  block_or_ledger INTEGER NOT NULL CHECK(block_or_ledger > 0),
  block_hash TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('confirmed','failed'))
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_stellar_receipt_binding ON stellar_receipt_bindings(network,tx_hash,relay_transaction_id,block_or_ledger,block_hash,status);
CREATE INDEX IF NOT EXISTS idx_stellar_receipt_inner ON stellar_receipt_bindings(network,inner_hash,tx_hash);
CREATE INDEX IF NOT EXISTS idx_stellar_receipt_job ON stellar_receipt_bindings(network,relay_transaction_id,invocation_hash) WHERE relay_transaction_id <> '';
