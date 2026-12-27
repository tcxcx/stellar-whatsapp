CREATE TABLE IF NOT EXISTS fx_principal_quotes (
  quote_hash TEXT PRIMARY KEY NOT NULL,
  terms_hash TEXT NOT NULL,
  sealed_terms TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  execution_key TEXT UNIQUE,
  request_hash TEXT,
  submitted_at INTEGER,
  sealed_outcome TEXT,
  CHECK (
    (execution_key IS NULL AND request_hash IS NULL AND submitted_at IS NULL AND sealed_outcome IS NULL)
    OR (execution_key IS NOT NULL AND request_hash IS NOT NULL AND submitted_at IS NOT NULL)
  )
);
CREATE INDEX IF NOT EXISTS idx_fx_principal_expiry ON fx_principal_quotes(expires_at) WHERE submitted_at IS NULL;
