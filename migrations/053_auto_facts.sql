-- Notes and preferences are found by themselves (runAutoFacts, assistant/service.ts): when the free rules and the AI last read this fan's chat.
-- A fan whose last_message_at is newer has written since, so his chat is read again.
ALTER TABLE fans ADD COLUMN facts_at BIGINT;
ALTER TABLE fans ADD COLUMN ai_facts_at BIGINT;
