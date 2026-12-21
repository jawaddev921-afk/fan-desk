-- Notifications go by role and work, not by a level picked per role: the level column (039) is not used.
ALTER TABLE team_roles DROP COLUMN IF EXISTS notify;
