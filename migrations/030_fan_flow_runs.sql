-- Flows that run on a fan's chat (the runner is not built yet): what each fan is in or went through, shown in the fan's panel.
CREATE TABLE fan_flow_runs (
  id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(account_id) ON DELETE CASCADE,
  fan_id TEXT NOT NULL,
  flow_name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'running', -- running, done, stopped
  step TEXT,
  started_at BIGINT NOT NULL,
  finished_at BIGINT
);
CREATE INDEX fan_flow_runs_fan ON fan_flow_runs (account_id, fan_id, started_at DESC);
ALTER TABLE fan_flow_runs ENABLE ROW LEVEL SECURITY;
