-- Teams: an owner (the user who holds the OFMAPI key) invites chatters. A chatter asks to join with the invite code, the owner approves
-- and picks the accounts they may work on. A chatter sees the inbox of those accounts only. approved_by records who sent each reply.
CREATE TABLE team_invites (
  owner_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  token_enc TEXT NOT NULL,
  created_at BIGINT NOT NULL
);
CREATE TABLE team_members (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status TEXT NOT NULL CHECK (status IN ('pending', 'active')),
  created_at BIGINT NOT NULL
);
CREATE INDEX team_members_owner ON team_members(owner_id);
CREATE TABLE team_member_accounts (
  user_id INTEGER NOT NULL REFERENCES team_members(user_id) ON DELETE CASCADE,
  account_id TEXT NOT NULL REFERENCES accounts(account_id) ON DELETE CASCADE,
  PRIMARY KEY (user_id, account_id)
);
ALTER TABLE outbox ADD COLUMN approved_by INTEGER;
ALTER TABLE team_invites ENABLE ROW LEVEL SECURITY;
ALTER TABLE team_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE team_member_accounts ENABLE ROW LEVEL SECURITY;
