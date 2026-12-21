-- How long a chat may wait for a person (set by the Team Manager), and the alerts people get when it waits too long.
CREATE TABLE team_settings (
  owner_id      INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  reply_minutes INTEGER NOT NULL DEFAULT 10
);
ALTER TABLE team_settings ENABLE ROW LEVEL SECURITY;

-- One alert per person per waiting chat: `since` is the time of the fan's unanswered message, so a new message starts a new wait.
CREATE TABLE team_alerts (
  id         INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  owner_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  account_id TEXT NOT NULL,
  fan_id     TEXT NOT NULL,
  since      BIGINT NOT NULL,
  level      INTEGER NOT NULL,
  text       TEXT NOT NULL,
  created_at BIGINT NOT NULL,
  read_at    BIGINT
);
CREATE UNIQUE INDEX team_alerts_once ON team_alerts (user_id, account_id, fan_id, since);
CREATE INDEX team_alerts_user ON team_alerts (user_id, created_at DESC);
ALTER TABLE team_alerts ENABLE ROW LEVEL SECURITY;
