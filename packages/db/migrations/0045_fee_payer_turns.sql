CREATE TABLE IF NOT EXISTS stellar_fee_payer_turns (
  account TEXT PRIMARY KEY NOT NULL,
  sequence INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
