-- Time off: a member asks for a period away, a manager approves or declines it. An approved leave that covers "now" makes the member away:
-- they are left out when chats are handed out.
CREATE TABLE team_leave (
  id          INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  owner_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  starts_at   BIGINT NOT NULL,
  ends_at     BIGINT NOT NULL,
  reason      TEXT NOT NULL DEFAULT '',
  status      TEXT NOT NULL DEFAULT 'pending',   -- pending | approved | declined | cancelled
  decided_by  INTEGER REFERENCES users(id) ON DELETE SET NULL,
  decided_at  BIGINT,
  note        TEXT,                               -- why it was declined
  created_at  BIGINT NOT NULL
);
CREATE INDEX team_leave_owner ON team_leave (owner_id, ends_at);
CREATE INDEX team_leave_user ON team_leave (user_id, ends_at);
ALTER TABLE team_leave ENABLE ROW LEVEL SECURITY;
