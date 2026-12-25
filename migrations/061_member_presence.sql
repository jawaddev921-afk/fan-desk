-- When a team member's browser last asked for alerts (every 30 s while the app is on screen), and when it last did so with the mouse or keyboard in use.
ALTER TABLE team_members ADD COLUMN IF NOT EXISTS seen_at BIGINT;
ALTER TABLE team_members ADD COLUMN IF NOT EXISTS active_at BIGINT;
