ALTER TABLE session_delegations ADD COLUMN recurrence TEXT NOT NULL DEFAULT 'one_time';
ALTER TABLE session_delegations ADD COLUMN terms_hash TEXT;
