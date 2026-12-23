-- How bumps go out, apart from replies (accounts.send_mode): 'draft' = a person approves each one (the default), 'auto' = by themselves while "Bump fans" is on.
ALTER TABLE accounts ADD COLUMN IF NOT EXISTS bump_mode TEXT NOT NULL DEFAULT 'draft';
-- Whether the webhook also asks OFMAPI for "a fan came online": one delivery per visit of every fan, so only while an account bumps fans.
ALTER TABLE connections ADD COLUMN IF NOT EXISTS online_events BOOLEAN NOT NULL DEFAULT FALSE;
