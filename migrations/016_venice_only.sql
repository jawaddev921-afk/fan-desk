-- Claude is no longer an AI option (it refuses explicit chats): only Venice keys remain.
DELETE FROM ai_keys WHERE provider <> 'venice';
ALTER TABLE ai_keys ALTER COLUMN provider SET DEFAULT 'venice';
