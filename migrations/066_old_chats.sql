-- "Waiting chats": Jazz writes drafts to fans who wrote before she was switched on (or while she was off).
-- old_chat: this job is one of those, never sent by itself. catch_up_at: when the chat was last picked, so the next batch takes other fans.
ALTER TABLE reply_jobs ADD COLUMN IF NOT EXISTS old_chat BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE fans ADD COLUMN IF NOT EXISTS catch_up_at BIGINT;
