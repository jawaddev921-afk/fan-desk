-- Whether a fan has a chat (the inbox lists only those; the rest of the roster are subscribers who never wrote and were never written to).
-- last_message_at cannot say it: it only moves on a message FROM the fan, so a chat of messages we sent alone leaves it empty.
ALTER TABLE fans ADD COLUMN has_chat BOOLEAN NOT NULL DEFAULT false;
UPDATE fans SET has_chat = true WHERE EXISTS (SELECT 1 FROM messages m WHERE m.account_id = fans.account_id AND m.fan_id = fans.fan_id);
DROP INDEX fans_with_chat;
CREATE INDEX fans_chat ON fans (account_id, last_message_at DESC NULLS LAST) WHERE has_chat;
