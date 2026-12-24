-- The bell asks for the newest paid PPVs and tips every 30 seconds: without this it reads every message of the account.
CREATE INDEX IF NOT EXISTS messages_paid_or_tip ON messages (account_id, created_at DESC) WHERE (direction = 'out' AND opened AND price > 0) OR text LIKE '[tip]%';
