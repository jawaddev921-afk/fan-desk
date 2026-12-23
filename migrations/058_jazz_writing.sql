-- When Jazz started writing a reply in this chat (NULL = not now): the open chat shows "Jazz is writing".
ALTER TABLE fans ADD COLUMN IF NOT EXISTS jazz_started_at BIGINT;
