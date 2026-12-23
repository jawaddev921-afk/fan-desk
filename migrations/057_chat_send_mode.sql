-- How Jazz's replies go out in this one chat; NULL = like the account.
ALTER TABLE fans ADD COLUMN ai_mode TEXT CHECK (ai_mode IN ('draft', 'auto'));
