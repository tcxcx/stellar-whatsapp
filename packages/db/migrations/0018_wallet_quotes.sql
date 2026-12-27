CREATE TABLE IF NOT EXISTS wallet_quotes (
  id TEXT PRIMARY KEY NOT NULL,
  owner_hash TEXT NOT NULL,
  terms_json TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  locked_at INTEGER,
  approval_id TEXT UNIQUE
);
CREATE INDEX IF NOT EXISTS idx_wallet_quotes_expiry ON wallet_quotes(expires_at);
