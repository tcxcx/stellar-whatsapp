CREATE INDEX IF NOT EXISTS idx_merchant_customer_paid
  ON merchant_charges(workspace_id, merchant_customer_id, paid_at)
  WHERE paid_at IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_merchant_customer_refunded
  ON merchant_charges(workspace_id, merchant_customer_id, refunded_at)
  WHERE refunded_at IS NOT NULL;
