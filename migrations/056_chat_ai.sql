-- Jazz switched on for one chat while "Handle chats with AI" is off for the account.
ALTER TABLE fans ADD COLUMN ai_on BOOLEAN NOT NULL DEFAULT FALSE;
