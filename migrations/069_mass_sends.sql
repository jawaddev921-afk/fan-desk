-- Every mass message sent or scheduled from Fan Desk (Super Mass). `sending` that never moved on, and `unknown`: OnlyFans did not confirm, so it is never sent again by itself.
CREATE TABLE IF NOT EXISTS mass_sends (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL,
  text TEXT NOT NULL,
  media INTEGER NOT NULL DEFAULT 0,
  price NUMERIC NOT NULL DEFAULT 0,
  audience TEXT NOT NULL,
  recipients INTEGER NOT NULL,
  schedule_at BIGINT,
  status TEXT NOT NULL,
  queue_id TEXT,
  error TEXT,
  created_by INTEGER NOT NULL,
  created_at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS mass_sends_account ON mass_sends (account_id, created_at DESC);
ALTER TABLE mass_sends ENABLE ROW LEVEL SECURITY;
