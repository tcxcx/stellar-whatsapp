ALTER TABLE fx_rate_alerts ADD COLUMN consent_binding TEXT;
ALTER TABLE fx_rate_alerts ADD COLUMN observed_rate_micros INTEGER;
CREATE UNIQUE INDEX IF NOT EXISTS idx_fx_alert_active_consent ON fx_rate_alerts (consent_binding) WHERE status = 'active';
CREATE INDEX IF NOT EXISTS idx_fx_alert_customer ON fx_rate_alerts (customer_id, created_at, id);
