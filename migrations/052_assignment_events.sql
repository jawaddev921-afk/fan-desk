-- Every change of who holds a chat: from whom, to whom, by whom, when (the chat itself only keeps the latest).
CREATE TABLE assignment_events (
  id           BIGSERIAL PRIMARY KEY,
  account_id   TEXT NOT NULL,
  fan_id       TEXT NOT NULL,
  from_user_id INTEGER,
  to_user_id   INTEGER,
  by_user_id   INTEGER,
  at           BIGINT NOT NULL
);
CREATE INDEX assignment_events_fan ON assignment_events (account_id, fan_id, at DESC);
ALTER TABLE assignment_events ENABLE ROW LEVEL SECURITY;
