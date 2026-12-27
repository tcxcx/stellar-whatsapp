CREATE TABLE IF NOT EXISTS wallet_commands (
  command_id TEXT PRIMARY KEY,
  fingerprint TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  result TEXT
);
CREATE INDEX IF NOT EXISTS idx_wallet_commands_age ON wallet_commands(created_at) WHERE result IS NOT NULL;
CREATE TABLE IF NOT EXISTS wallet_contacts (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  customer_id TEXT NOT NULL,
  phone TEXT NOT NULL,
  name TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (workspace_id, customer_id, phone)
);
CREATE INDEX IF NOT EXISTS idx_wallet_contacts_owner ON wallet_contacts(workspace_id,customer_id,updated_at DESC);
CREATE TABLE IF NOT EXISTS wallet_profile_images (
  customer_id TEXT PRIMARY KEY,
  content_type TEXT NOT NULL,
  image BLOB NOT NULL,
  updated_at TEXT NOT NULL
);
