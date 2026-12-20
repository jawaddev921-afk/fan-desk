-- The activity log also records chat events (escalations, sends, alerts) with a severity, and each role has a notification level.
ALTER TABLE team_activity ADD COLUMN IF NOT EXISTS account_id TEXT;
ALTER TABLE team_activity ADD COLUMN IF NOT EXISTS fan_id TEXT;
ALTER TABLE team_activity ADD COLUMN IF NOT EXISTS severity TEXT NOT NULL DEFAULT 'info';
CREATE INDEX IF NOT EXISTS team_activity_severity_idx ON team_activity (owner_id, severity, created_at DESC);
ALTER TABLE team_roles ADD COLUMN IF NOT EXISTS notify TEXT NOT NULL DEFAULT 'important';
UPDATE team_roles SET notify = 'off' WHERE builtin AND name = 'Chatter';
UPDATE team_roles SET notify = 'all' WHERE builtin AND name = 'Supervisor';
