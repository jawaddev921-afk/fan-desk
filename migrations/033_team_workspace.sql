-- Team workspace: role definitions for the Role Permissions Table, member fields shown in the team table, and soft-removed members.
CREATE TABLE team_roles (
  id SERIAL PRIMARY KEY,
  owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  permissions TEXT NOT NULL DEFAULT '[]',
  builtin BOOLEAN NOT NULL DEFAULT FALSE,
  position INTEGER NOT NULL DEFAULT 0,
  created_at BIGINT NOT NULL
);
CREATE UNIQUE INDEX team_roles_owner_name ON team_roles(owner_id, name);
CREATE INDEX team_roles_owner ON team_roles(owner_id);
ALTER TABLE team_roles ENABLE ROW LEVEL SECURITY;

ALTER TABLE team_members ADD COLUMN display_name TEXT;
ALTER TABLE team_members ADD COLUMN tags TEXT NOT NULL DEFAULT '[]';
ALTER TABLE team_members ADD COLUMN commission_pct DOUBLE PRECISION NOT NULL DEFAULT 0;
ALTER TABLE team_members ADD COLUMN hourly_rate DOUBLE PRECISION NOT NULL DEFAULT 0;
ALTER TABLE team_members ADD COLUMN removed_at BIGINT;
