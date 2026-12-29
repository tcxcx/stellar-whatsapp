ALTER TABLE claimable_payment_links ADD COLUMN note TEXT;
UPDATE claimable_payment_links SET note = (
  SELECT json_extract(s.prepared_json, '$.actionMetadata.note') FROM wallet_approval_sessions AS s
  WHERE s.customer_id = claimable_payment_links.sender_customer_id
    AND json_extract(s.execution_result_json, '$.claimableLink.id') = claimable_payment_links.id
    AND json_extract(s.prepared_json, '$.actionMetadata.mode') IN ('create', 'fund')
  LIMIT 1
);
