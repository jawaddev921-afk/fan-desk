-- Chatter groups: Team Manager can group chatters and assign fans/chats to a group.
CREATE TABLE IF NOT EXISTS team_groups (
  id          INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  owner_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name        TEXT NOT NULL,
  created_at  BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS team_groups_owner_idx ON team_groups (owner_id);

CREATE TABLE IF NOT EXISTS team_group_members (
  group_id  INTEGER NOT NULL REFERENCES team_groups(id) ON DELETE CASCADE,
  user_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY (group_id, user_id)
);
CREATE INDEX IF NOT EXISTS team_group_members_user_idx ON team_group_members (user_id);
