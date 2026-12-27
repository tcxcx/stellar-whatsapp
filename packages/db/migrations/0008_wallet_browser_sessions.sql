CREATE TABLE IF NOT EXISTS wallet_browser_sessions (
  message_hash TEXT PRIMARY KEY NOT NULL,
  customer_id TEXT NOT NULL,
  binding_hash TEXT NOT NULL,
  credential_hash TEXT UNIQUE NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('code', 'session', 'revoked')),
  expires_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_wallet_browser_sessions_expires ON wallet_browser_sessions (expires_at);
