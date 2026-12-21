-- "Set chat reminder": the time (ms) at which the team wants to be reminded about this chat.
ALTER TABLE fans ADD COLUMN remind_at BIGINT;
