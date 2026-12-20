-- Shadow mode: for every draft Jazz writes while the account is in draft mode, remember whether the auto-send checks would have let it go
-- (would_auto 1/0), and keep the draft as Jazz wrote it when a person edits it before approving (draft_text).
ALTER TABLE outbox ADD COLUMN IF NOT EXISTS would_auto INTEGER;
ALTER TABLE outbox ADD COLUMN IF NOT EXISTS draft_text TEXT;
