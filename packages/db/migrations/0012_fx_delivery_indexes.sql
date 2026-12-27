CREATE INDEX IF NOT EXISTS idx_fx_sourceTxHash ON fx_conversions (lower(json_extract(payload_json, '$.sourceTxHash')));
CREATE INDEX IF NOT EXISTS idx_fx_sourceBurnTxHash ON fx_conversions (lower(json_extract(payload_json, '$.sourceBurnTxHash')));
CREATE INDEX IF NOT EXISTS idx_fx_destinationMintTxHash ON fx_conversions (lower(json_extract(payload_json, '$.destinationMintTxHash')));
CREATE INDEX IF NOT EXISTS idx_fx_fxTxHash ON fx_conversions (lower(json_extract(payload_json, '$.fxTxHash')));
