CREATE TABLE IF NOT EXISTS beneficiaries (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  customer_id TEXT NOT NULL,
  full_name TEXT NOT NULL,
  country_code TEXT NOT NULL,
  city TEXT,
  delivery_rail TEXT NOT NULL DEFAULT 'bank_deposit',
  bank_code TEXT,
  bank_name TEXT,
  account_type TEXT,
  account_number TEXT,
  document_id TEXT,
  wallet_provider TEXT,
  phone_number TEXT,
  pickup_partner TEXT,
  metadata_json TEXT NOT NULL DEFAULT '{}',
  last_used_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_beneficiaries_customer_last_used ON beneficiaries (customer_id, last_used_at DESC);
CREATE INDEX IF NOT EXISTS idx_beneficiaries_workspace_customer ON beneficiaries (workspace_id, customer_id);

CREATE TABLE IF NOT EXISTS remittance_settlements (
  settlement_id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  customer_id TEXT NOT NULL,
  quote_id TEXT NOT NULL,
  beneficiary_id TEXT,
  corridor TEXT NOT NULL,
  delivery_rail TEXT NOT NULL DEFAULT 'bank_deposit',
  send_currency TEXT NOT NULL,
  receive_currency TEXT NOT NULL,
  send_amount_cents INTEGER NOT NULL,
  fee_cents INTEGER NOT NULL,
  receive_amount_cents INTEGER NOT NULL,
  fx_rate TEXT NOT NULL DEFAULT '1.000000',
  source_chain TEXT NOT NULL DEFAULT 'XLM',
  wallet_tx_hash TEXT,
  idempotency_key TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'quoted',
  reference_code TEXT NOT NULL UNIQUE,
  provider_name TEXT,
  provider_reference TEXT,
  receipt_url TEXT,
  error_code TEXT,
  error_message TEXT,
  metadata_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_remittance_settlements_customer_created ON remittance_settlements (customer_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_remittance_settlements_status ON remittance_settlements (status);

CREATE TABLE IF NOT EXISTS service_orders (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  customer_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  country_code TEXT NOT NULL,
  provider_name TEXT NOT NULL,
  operator_or_biller_id TEXT NOT NULL,
  operator_or_biller_name TEXT NOT NULL,
  target_reference TEXT NOT NULL,
  amount_cents INTEGER NOT NULL,
  currency TEXT NOT NULL DEFAULT 'USD',
  fee_cents INTEGER NOT NULL DEFAULT 0,
  idempotency_key TEXT NOT NULL UNIQUE,
  approval_id TEXT,
  wallet_tx_hash TEXT,
  external_order_id TEXT,
  status TEXT NOT NULL DEFAULT 'staged',
  receipt_code TEXT NOT NULL UNIQUE,
  metadata_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_service_orders_customer_kind_created ON service_orders (customer_id, kind, created_at DESC);

CREATE TABLE IF NOT EXISTS referrals (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  referrer_customer_id TEXT NOT NULL,
  referral_code TEXT NOT NULL UNIQUE,
  referred_customer_id TEXT,
  status TEXT NOT NULL DEFAULT 'issued',
  reward_cents INTEGER NOT NULL DEFAULT 0,
  currency TEXT NOT NULL DEFAULT 'USD',
  qualifying_settlement_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_referrals_referrer ON referrals (referrer_customer_id);
CREATE INDEX IF NOT EXISTS idx_referrals_referred ON referrals (referred_customer_id);

CREATE TABLE IF NOT EXISTS mcp_stashes (
  stash_id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  session_id TEXT,
  tool_name TEXT NOT NULL,
  content_type TEXT NOT NULL DEFAULT 'application/json',
  total_bytes INTEGER NOT NULL,
  payload_text TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_mcp_stashes_workspace_created ON mcp_stashes (workspace_id, created_at DESC);

CREATE TABLE IF NOT EXISTS mcp_loop_state (
  session_key TEXT PRIMARY KEY,
  last_fingerprint TEXT NOT NULL,
  consecutive_count INTEGER NOT NULL DEFAULT 0,
  last_ok INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS session_delegations (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  customer_id TEXT NOT NULL,
  delegate_label TEXT NOT NULL,
  delegate_public_key TEXT NOT NULL,
  scope_kind TEXT NOT NULL,
  max_per_tx_cents INTEGER NOT NULL,
  max_daily_cents INTEGER NOT NULL,
  spent_today_cents INTEGER NOT NULL DEFAULT 0,
  spent_day_iso TEXT,
  allowed_corridors_json TEXT NOT NULL DEFAULT '[]',
  context_rule_id INTEGER,
  status TEXT NOT NULL DEFAULT 'staged',
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_session_delegations_customer_status ON session_delegations (customer_id, status);

CREATE TABLE IF NOT EXISTS whatsapp_turn_history (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  channel_thread_id TEXT NOT NULL,
  role TEXT NOT NULL,
  content TEXT NOT NULL,
  metadata_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_whatsapp_turn_history_ws_thread_created ON whatsapp_turn_history (workspace_id, channel_thread_id, created_at);
