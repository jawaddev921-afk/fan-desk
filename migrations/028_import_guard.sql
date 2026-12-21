-- The safe import: a pause (by us after a warning from OnlyFans, or by the owner), escalating strikes, and the day's count of import calls.
ALTER TABLE accounts ADD COLUMN import_paused_until BIGINT;
ALTER TABLE accounts ADD COLUMN import_pause_reason TEXT;
ALTER TABLE accounts ADD COLUMN import_strikes INTEGER NOT NULL DEFAULT 0;
ALTER TABLE accounts ADD COLUMN import_strike_at BIGINT;
ALTER TABLE accounts ADD COLUMN import_day TEXT; -- the UTC date import_calls counts for
ALTER TABLE accounts ADD COLUMN import_calls INTEGER NOT NULL DEFAULT 0;
