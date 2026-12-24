CREATE TABLE IF NOT EXISTS customer_wallets (
  customer_id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  whatsapp_user_id TEXT,
  display_name TEXT,
  stellar_network TEXT NOT NULL DEFAULT 'stellar-testnet',
  stellar_address TEXT NOT NULL,
  stellar_deployed INTEGER NOT NULL DEFAULT 0,
  arc_network TEXT NOT NULL DEFAULT 'arc-testnet',
  arc_address TEXT NOT NULL,
  arc_deployed INTEGER NOT NULL DEFAULT 0,
  passkey_credential_id TEXT NOT NULL,
  passkey_public_key_spki TEXT NOT NULL,
  passkey_rp_id TEXT NOT NULL,
  passkey_counter INTEGER NOT NULL DEFAULT 0,
  holdings_json TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS wallet_approval_sessions (
  intent_id TEXT PRIMARY KEY,
  approval_id TEXT,
  workspace_id TEXT NOT NULL,
  customer_id TEXT NOT NULL,
  session_kind TEXT NOT NULL,
  token_hash TEXT NOT NULL,
  channel_thread_id TEXT,
  recipient_display_name TEXT NOT NULL,
  bank_display_name TEXT NOT NULL,
  destination_city TEXT NOT NULL,
  prepared_json TEXT NOT NULL,
  simulation_json TEXT NOT NULL,
  steps_json TEXT NOT NULL DEFAULT '[]',
  execution_result_json TEXT,
  expires_at TEXT NOT NULL,
  consumed_at TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS fx_conversions (
  conversion_id TEXT PRIMARY KEY,
  idempotency_key TEXT NOT NULL UNIQUE,
  payload_json TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_customer_wallets_whatsapp_user ON customer_wallets (whatsapp_user_id) WHERE whatsapp_user_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_customer_wallets_ws ON customer_wallets (workspace_id);
CREATE INDEX IF NOT EXISTS idx_wallet_approval_sessions_customer ON wallet_approval_sessions (customer_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_wallet_approval_sessions_approval ON wallet_approval_sessions (approval_id);
CREATE INDEX IF NOT EXISTS idx_fx_conversions_updated ON fx_conversions (updated_at DESC);
