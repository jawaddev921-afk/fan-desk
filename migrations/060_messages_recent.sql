-- The inbox tab "Cooling" reads an account's messages of the last 7 days.
CREATE INDEX IF NOT EXISTS messages_recent ON messages (account_id, created_at);
