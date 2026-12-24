CREATE TABLE IF NOT EXISTS customer_compliance (
  customer_id TEXT PRIMARY KEY,
  didit_session_id TEXT,
  kyc_status TEXT NOT NULL DEFAULT 'not_started',
  full_name TEXT,
  document_number TEXT,
  country_code TEXT,
  last_transaction_id TEXT,
  last_transaction_status TEXT,
  last_transaction_score INTEGER,
  last_transaction_rules_json TEXT NOT NULL DEFAULT '[]',
  wallet_alerts_json TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_customer_compliance_didit_session ON customer_compliance (didit_session_id);
CREATE INDEX IF NOT EXISTS idx_customer_compliance_kyc_status ON customer_compliance (kyc_status);
