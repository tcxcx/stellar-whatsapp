CREATE TABLE IF NOT EXISTS nearby_meetings (
  id TEXT PRIMARY KEY NOT NULL,
  beacon TEXT NOT NULL UNIQUE,
  receiver_customer_id TEXT NOT NULL,
  sender_customer_id TEXT CHECK (sender_customer_id <> receiver_customer_id),
  number INTEGER NOT NULL CHECK (number BETWEEN 100 AND 999),
  choices_json TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('open', 'choosing', 'ready', 'paying', 'closed')),
  closed_reason TEXT CHECK (closed_reason IN ('left', 'number_mismatch', 'expired')),
  amount_cents INTEGER CHECK (amount_cents > 0),
  currency TEXT CHECK (currency IN ('USD', 'EUR')),
  intent_id TEXT UNIQUE,
  expires_at INTEGER NOT NULL,
  CHECK ((state = 'closed') = (closed_reason IS NOT NULL)),
  CHECK (state NOT IN ('choosing', 'ready', 'paying') OR sender_customer_id IS NOT NULL),
  CHECK ((state = 'paying') = (amount_cents IS NOT NULL AND currency IS NOT NULL)),
  CHECK (intent_id IS NULL OR state = 'paying')
);
CREATE INDEX IF NOT EXISTS idx_nearby_meetings_receiver ON nearby_meetings (receiver_customer_id, state);
CREATE INDEX IF NOT EXISTS idx_nearby_meetings_expiry ON nearby_meetings (expires_at);
