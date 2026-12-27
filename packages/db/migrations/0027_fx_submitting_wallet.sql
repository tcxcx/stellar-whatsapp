CREATE INDEX IF NOT EXISTS idx_fx_submitting_wallet
  ON fx_conversions (lower(json_extract(payload_json, '$.arcWalletAddress')), updated_at)
  WHERE coalesce(json_extract(payload_json, '$.reorg.resume'), json_extract(payload_json, '$.status')) IN ('mint_submitting', 'fx_submitting');
