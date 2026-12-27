CREATE UNIQUE INDEX IF NOT EXISTS idx_referrals_referred_unique
  ON referrals (referred_customer_id) WHERE referred_customer_id IS NOT NULL;
