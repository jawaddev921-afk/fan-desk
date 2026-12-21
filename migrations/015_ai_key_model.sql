-- Which model a user's own AI key is used with (Venice has several; Claude keeps using AI_MODEL, so NULL there).
ALTER TABLE ai_keys ADD COLUMN model TEXT;
