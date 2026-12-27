CREATE TABLE IF NOT EXISTS wallet_cashflow_events (
  id TEXT PRIMARY KEY NOT NULL,
  customer_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  network TEXT NOT NULL,
  tx_hash TEXT NOT NULL,
  log_index INTEGER NOT NULL DEFAULT -1,
  block_or_ledger INTEGER,
  direction TEXT NOT NULL CHECK (direction IN ('inflow', 'outflow', 'self')),
  kind TEXT NOT NULL CHECK (kind IN ('spending_outflow', 'refund_inflow', 'income_inflow', 'savings_deposit', 'savings_withdraw', 'swap_neutral')),
  category TEXT NOT NULL DEFAULT 'other' CHECK (category IN ('remittance', 'merchant_pos', 'peer_transfer', 'cash_out', 'cash_in', 'savings', 'fx_swap', 'other')),
  provenance TEXT NOT NULL,
  asset TEXT NOT NULL,
  currency TEXT NOT NULL DEFAULT 'USD',
  amount_minor TEXT NOT NULL,
  amount_display_cents INTEGER NOT NULL CHECK (amount_display_cents >= 0),
  amount_usd_cents INTEGER CHECK (amount_usd_cents IS NULL OR amount_usd_cents >= 0),
  fx_rate_micros INTEGER CHECK (fx_rate_micros IS NULL OR fx_rate_micros > 0),
  fx_source TEXT NOT NULL DEFAULT 'unquoted' CHECK (fx_source IN ('identity_usd', 'settlement_quote', 'stellar_dex_live', 'stablefx_live', 'unquoted')),
  counterparty_address TEXT,
  counterparty_label TEXT,
  reference_id TEXT,
  occurred_at_ms INTEGER NOT NULL,
  reorged_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_wallet_cashflow_unique_event ON wallet_cashflow_events (customer_id, network, tx_hash, log_index, direction);
CREATE INDEX IF NOT EXISTS idx_wallet_cashflow_active_window ON wallet_cashflow_events (customer_id, occurred_at_ms DESC) WHERE reorged_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_wallet_cashflow_chain_tx ON wallet_cashflow_events (network, tx_hash, log_index);
