-- What started a script when it was not the fan's words: subscribe, resubscribe, online, like, tip, buy or expire. NULL = his words.
ALTER TABLE script_runs ADD COLUMN IF NOT EXISTS event TEXT;
