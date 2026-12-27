CREATE TABLE IF NOT EXISTS whatsapp_replay (
  event_hash TEXT PRIMARY KEY NOT NULL,
  event_kind TEXT NOT NULL CHECK(event_kind IN ('message','sent','delivered','read','failed','deleted')),
  state TEXT NOT NULL CHECK(state IN ('processing','retry','done','terminal')),
  lease_id TEXT,
  lease_until_ms INTEGER NOT NULL,
  expires_at_ms INTEGER NOT NULL,
  sealed_reply TEXT,
  updated_at_ms INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_whatsapp_replay_expiry ON whatsapp_replay(expires_at_ms);
