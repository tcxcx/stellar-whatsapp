CREATE TABLE IF NOT EXISTS merchant_charges (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  merchant_customer_id TEXT NOT NULL,
  mode TEXT NOT NULL,
  branch_id TEXT,
  register_id TEXT,
  concept TEXT NOT NULL,
  detail TEXT,
  currency TEXT NOT NULL DEFAULT 'USD',
  amount_cents INTEGER,
  fixed_amount INTEGER NOT NULL,
  payment_code TEXT,
  payment_code_expires_at TEXT,
  stellar_uri TEXT NOT NULL,
  pay_url TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open',
  paid_amount_cents INTEGER,
  payer_customer_id TEXT,
  payer_address TEXT,
  tx_hash TEXT,
  settlement_day_iso TEXT,
  parent_static_charge_id TEXT,
  refund_approval_id TEXT,
  refund_tx_hash TEXT,
  metadata_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  paid_at TEXT,
  cancelled_at TEXT,
  refunded_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_merchant_charges_ws_created ON merchant_charges (workspace_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_merchant_charges_ws_branch_settlement ON merchant_charges (workspace_id, branch_id, settlement_day_iso);
CREATE INDEX IF NOT EXISTS idx_merchant_charges_code_status ON merchant_charges (payment_code, status);

CREATE TABLE IF NOT EXISTS merchant_webhooks (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  url TEXT NOT NULL,
  signing_secret TEXT NOT NULL,
  events_json TEXT NOT NULL DEFAULT '[]',
  notify_whatsapp_phone TEXT,
  notify_email TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_merchant_webhooks_ws_active ON merchant_webhooks (workspace_id, active);

CREATE TABLE IF NOT EXISTS merchant_report_schedules (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  branch_id TEXT,
  cadence TEXT NOT NULL,
  delivery_channel TEXT NOT NULL,
  destination TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1,
  last_sent_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_merchant_report_schedules_ws_active ON merchant_report_schedules (workspace_id, active);
