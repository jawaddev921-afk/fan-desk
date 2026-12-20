-- Workspace activity log: who changed what in the team (roles, members, invites). One row per action.
CREATE TABLE IF NOT EXISTS team_activity (
  id         INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  owner_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  actor_id   INTEGER REFERENCES users(id) ON DELETE SET NULL,
  action     TEXT NOT NULL,
  detail     TEXT NOT NULL DEFAULT '',
  created_at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS team_activity_owner_idx ON team_activity (owner_id, created_at DESC);
