ALTER TABLE fans ADD COLUMN assigned_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS fans_assigned_idx ON fans (account_id, assigned_user_id);
