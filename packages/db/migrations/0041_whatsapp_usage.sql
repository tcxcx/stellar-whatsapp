CREATE TABLE IF NOT EXISTS whatsapp_usage (
  usage_hash TEXT PRIMARY KEY NOT NULL,
  used INTEGER NOT NULL,
  resets_at_ms INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_whatsapp_usage_reset ON whatsapp_usage(resets_at_ms);
