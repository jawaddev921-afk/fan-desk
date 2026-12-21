-- Default distribution weights per chatter in a group (JSON: [{"userId":1,"weight":2}]).
ALTER TABLE team_groups ADD COLUMN IF NOT EXISTS weights_json TEXT NOT NULL DEFAULT '[]';
