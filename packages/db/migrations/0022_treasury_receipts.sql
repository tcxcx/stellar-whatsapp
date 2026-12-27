CREATE UNIQUE INDEX IF NOT EXISTS idx_treasury_source_tx ON treasury_transfers(source_chain, source_tx_hash) WHERE source_tx_hash IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_treasury_destination_tx ON treasury_transfers(destination_chain, destination_tx_hash) WHERE destination_tx_hash IS NOT NULL;
