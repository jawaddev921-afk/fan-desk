-- The whole fan roster of an account (every subscriber, not only the ones who wrote), read in the background: when each subscription ends,
-- and where the roster import stopped, so a roster of hundreds of thousands can take many small steps.
ALTER TABLE fans ADD COLUMN expires_at BIGINT;
ALTER TABLE accounts ADD COLUMN roster_status TEXT NOT NULL DEFAULT 'idle'; -- idle (not read yet), running, done, failed
ALTER TABLE accounts ADD COLUMN roster_cursor TEXT;
ALTER TABLE accounts ADD COLUMN roster_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE accounts ADD COLUMN roster_total INTEGER; -- how many fans OnlyFans says there are (its "Fans" list)
ALTER TABLE accounts ADD COLUMN roster_updated_at BIGINT;
ALTER TABLE accounts ADD COLUMN roster_lease_until BIGINT;
ALTER TABLE accounts ADD COLUMN roster_error TEXT;
-- the inbox lists only fans with a chat; the spend fill walks the fans whose spend was never read
CREATE INDEX fans_with_chat ON fans (account_id, last_message_at DESC) WHERE last_message_at IS NOT NULL;
CREATE INDEX fans_without_spend ON fans (account_id, fan_id) WHERE stats_at IS NULL;
