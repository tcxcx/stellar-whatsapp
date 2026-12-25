CREATE TABLE IF NOT EXISTS inbound_deposits (
  id TEXT PRIMARY KEY,
  customer_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  network TEXT NOT NULL,
  asset TEXT NOT NULL,
  amount_minor TEXT NOT NULL,
  amount_display_cents INTEGER NOT NULL DEFAULT 0,
  currency TEXT NOT NULL DEFAULT 'USD',
  tx_hash TEXT NOT NULL,
  log_index INTEGER NOT NULL DEFAULT 0,
  sender_address TEXT,
  source TEXT NOT NULL,
  notified_at TEXT,
  whatsapp_message_id TEXT,
  created_at TEXT NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_inbound_deposits_unique_event ON inbound_deposits (network, tx_hash, log_index);
CREATE INDEX IF NOT EXISTS idx_inbound_deposits_customer_created ON inbound_deposits (customer_id, created_at DESC);
