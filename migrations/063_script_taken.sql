-- Which scripts a fan has been through, and when the last step went out: a script reaches the same fan once, its next version only after a wait.
CREATE TABLE IF NOT EXISTS script_taken (
  account_id TEXT NOT NULL,
  fan_id TEXT NOT NULL,
  script_id INTEGER NOT NULL,
  at BIGINT NOT NULL,
  PRIMARY KEY (account_id, fan_id, script_id)
);
ALTER TABLE script_taken ENABLE ROW LEVEL SECURITY;
INSERT INTO script_taken (account_id, fan_id, script_id, at) SELECT account_id, fan_id, script_id, last_at FROM script_runs WHERE step > 0 ON CONFLICT DO NOTHING;
