-- Where the full-history import of a chat stopped (the provider's cursor), and whether it reached the oldest message: a chat of hundreds of messages takes many calls and can span several sync steps.
ALTER TABLE fans ADD COLUMN history_cursor TEXT;
ALTER TABLE fans ADD COLUMN history_done BOOLEAN NOT NULL DEFAULT false;
