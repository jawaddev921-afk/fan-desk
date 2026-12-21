-- Who assigned the chat, and when.
ALTER TABLE fans ADD COLUMN IF NOT EXISTS assigned_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE fans ADD COLUMN IF NOT EXISTS assigned_at BIGINT;
