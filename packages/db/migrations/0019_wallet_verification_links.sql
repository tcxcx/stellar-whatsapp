CREATE TABLE IF NOT EXISTS wallet_verification_links (
  customer_id TEXT PRIMARY KEY REFERENCES customer_compliance(customer_id) ON DELETE CASCADE,
  session_id TEXT NOT NULL,
  wrapped_url TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
