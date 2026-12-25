ALTER TABLE customer_wallets ADD COLUMN locale TEXT;
ALTER TABLE customer_wallets ADD COLUMN onchain_policy_json TEXT NOT NULL DEFAULT '{}';
ALTER TABLE wallet_approval_sessions ADD COLUMN locale TEXT;

CREATE TABLE IF NOT EXISTS claimable_payment_links (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  sender_customer_id TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'claimable_link',
  claim_code_hash TEXT NOT NULL,
  recipient_hint TEXT,
  asset_code TEXT NOT NULL DEFAULT 'USDC',
  amount_cents INTEGER NOT NULL,
  currency TEXT NOT NULL DEFAULT 'USD',
  escrow_mode TEXT NOT NULL DEFAULT 'soroban_escrow',
  onchain_escrow_id TEXT,
  status TEXT NOT NULL DEFAULT 'staged',
  tx_hash TEXT,
  claim_tx_hash TEXT,
  claimed_by_customer_id TEXT,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_claimable_payment_links_code_hash ON claimable_payment_links (claim_code_hash);
CREATE INDEX IF NOT EXISTS idx_claimable_payment_links_sender_created ON claimable_payment_links (sender_customer_id, created_at DESC);

CREATE TABLE IF NOT EXISTS wallet_guardians (
  id TEXT PRIMARY KEY,
  customer_id TEXT NOT NULL,
  guardian_label TEXT NOT NULL,
  guardian_wa_id TEXT,
  signer_key TEXT NOT NULL,
  policy_type TEXT NOT NULL DEFAULT 'threshold',
  context_rule_id INTEGER,
  weight INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'pending',
  recovery_status TEXT,
  recovery_unlock_at TEXT,
  recovery_new_passkey_spki TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_wallet_guardians_customer_status ON wallet_guardians (customer_id, status);

CREATE TABLE IF NOT EXISTS anchor_sessions (
  id TEXT PRIMARY KEY,
  customer_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  anchor_domain TEXT NOT NULL,
  kind TEXT NOT NULL,
  external_tx_id TEXT,
  interactive_url TEXT,
  asset_code TEXT NOT NULL DEFAULT 'USD',
  amount_cents INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'initiated',
  memo TEXT,
  stellar_tx_hash TEXT,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_anchor_sessions_customer_created ON anchor_sessions (customer_id, created_at DESC);

CREATE TABLE IF NOT EXISTS yield_positions (
  id TEXT PRIMARY KEY,
  customer_id TEXT NOT NULL,
  protocol TEXT NOT NULL,
  vault_address TEXT NOT NULL,
  asset_code TEXT NOT NULL DEFAULT 'USDC',
  principal_units TEXT NOT NULL DEFAULT '0',
  shares_units TEXT NOT NULL DEFAULT '0',
  usd_equivalent_cents INTEGER NOT NULL DEFAULT 0,
  apy_bps INTEGER NOT NULL DEFAULT 0,
  last_tx_hash TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_yield_positions_customer_vault ON yield_positions (customer_id, vault_address);

CREATE TABLE IF NOT EXISTS fx_rate_alerts (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  customer_id TEXT NOT NULL,
  whatsapp_user_id TEXT,
  base_currency TEXT NOT NULL,
  quote_currency TEXT NOT NULL,
  direction TEXT NOT NULL,
  target_rate_micros INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'active',
  cooldown_until TEXT,
  last_triggered_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_fx_rate_alerts_status_pair ON fx_rate_alerts (status, base_currency, quote_currency);
