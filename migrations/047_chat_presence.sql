-- Who is writing to a chat right now: a row is refreshed every few seconds while someone types, and counts for 12 seconds.
CREATE TABLE chat_presence (
  account_id TEXT NOT NULL,
  fan_id     TEXT NOT NULL,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  at         BIGINT NOT NULL,
  PRIMARY KEY (account_id, fan_id, user_id)
);
ALTER TABLE chat_presence ENABLE ROW LEVEL SECURITY;
