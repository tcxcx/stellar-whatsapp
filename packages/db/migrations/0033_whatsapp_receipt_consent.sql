ALTER TABLE channel_identities ADD COLUMN receipt_opt_in INTEGER NOT NULL DEFAULT 0;
ALTER TABLE channel_identities ADD COLUMN receipt_choice_at TEXT;
ALTER TABLE channel_identities ADD COLUMN receipt_choice_source TEXT;
ALTER TABLE channel_identities ADD COLUMN last_inbound_at TEXT;
