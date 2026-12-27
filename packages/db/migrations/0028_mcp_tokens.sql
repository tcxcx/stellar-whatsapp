CREATE TABLE IF NOT EXISTS mcp_tokens (
  id TEXT PRIMARY KEY NOT NULL,
  workspace_id TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  token_hash TEXT NOT NULL,
  binding_hash TEXT NOT NULL,
  scope TEXT NOT NULL CHECK (scope IN ('personal', 'workspace')),
  read_only INTEGER NOT NULL CHECK (read_only IN (0, 1)),
  toolsets_json TEXT NOT NULL,
  issued_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  revoked_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_mcp_tokens_actor ON mcp_tokens (workspace_id, actor_id, expires_at);
CREATE INDEX IF NOT EXISTS idx_mcp_tokens_expiry ON mcp_tokens (expires_at);
