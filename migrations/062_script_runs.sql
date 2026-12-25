-- Where a chat is in one of the creator's scripts: the next step to send, and when (run_at NULL = after the fan's next message). One script at a time per chat.
CREATE TABLE IF NOT EXISTS script_runs (
  account_id TEXT NOT NULL,
  fan_id TEXT NOT NULL,
  script_id INTEGER NOT NULL,
  step INTEGER NOT NULL DEFAULT 0,
  run_at BIGINT,
  outbox_id TEXT,
  last_at BIGINT NOT NULL,
  unpaid INTEGER NOT NULL DEFAULT 0,
  done BOOLEAN NOT NULL DEFAULT FALSE,
  PRIMARY KEY (account_id, fan_id)
);
CREATE INDEX IF NOT EXISTS script_runs_due ON script_runs (run_at) WHERE run_at IS NOT NULL;
ALTER TABLE script_runs ENABLE ROW LEVEL SECURITY;
