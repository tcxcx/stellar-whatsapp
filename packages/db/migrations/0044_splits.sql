CREATE TABLE IF NOT EXISTS splits (
  id TEXT PRIMARY KEY NOT NULL,
  host_customer_id TEXT NOT NULL,
  bill_json TEXT NOT NULL,
  beacon TEXT NOT NULL UNIQUE,
  invite_code TEXT NOT NULL UNIQUE,
  number INTEGER NOT NULL CHECK (number BETWEEN 100 AND 999),
  choices_json TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('gathering', 'requested', 'closed')),
  mode TEXT CHECK (mode IN ('items', 'equal')),
  picks_json TEXT NOT NULL DEFAULT '{}',
  table_ends_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  CHECK (state <> 'gathering' OR mode IS NULL),
  CHECK (state <> 'requested' OR mode IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS idx_splits_host ON splits (host_customer_id, created_at);
CREATE INDEX IF NOT EXISTS idx_splits_never_asked ON splits (created_at) WHERE mode IS NULL;
CREATE TABLE IF NOT EXISTS split_seats (
  id TEXT PRIMARY KEY NOT NULL,
  split_id TEXT NOT NULL,
  position INTEGER,
  phone TEXT NOT NULL,
  name TEXT NOT NULL,
  via TEXT NOT NULL CHECK (via IN ('host', 'nearby', 'link', 'contact')),
  state TEXT NOT NULL CHECK (state IN ('matching', 'seated', 'refused', 'left', 'removed')),
  share_cents INTEGER CHECK (share_cents >= 0),
  request_id TEXT UNIQUE,
  paid_in_cash INTEGER NOT NULL DEFAULT 0 CHECK (paid_in_cash IN (0, 1)),
  let_go_at INTEGER,
  told_at INTEGER,
  newcomer_id TEXT UNIQUE,
  joined_at INTEGER NOT NULL,
  UNIQUE (split_id, phone),
  UNIQUE (split_id, position),
  CHECK (state <> 'seated' OR position IS NOT NULL),
  CHECK (via <> 'host' OR state = 'seated'),
  CHECK (share_cents IS NULL OR state = 'seated'),
  CHECK (request_id IS NULL OR (via <> 'host' AND COALESCE(share_cents, 0) > 0)),
  CHECK (paid_in_cash = 0 OR request_id IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS idx_split_seats_phone ON split_seats (phone, state);
CREATE TABLE IF NOT EXISTS receipt_scans (
  customer_id TEXT PRIMARY KEY NOT NULL,
  day INTEGER NOT NULL,
  scans INTEGER NOT NULL CHECK (scans > 0)
);
