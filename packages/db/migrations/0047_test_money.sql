CREATE TABLE IF NOT EXISTS test_money (
  customer_id TEXT PRIMARY KEY NOT NULL,
  asked_at INTEGER NOT NULL,
  tx_hash TEXT,
  sent_at INTEGER,
  arrived_at INTEGER,
  CHECK ((tx_hash IS NULL) = (sent_at IS NULL)),
  CHECK (arrived_at IS NULL OR tx_hash IS NOT NULL)
);
