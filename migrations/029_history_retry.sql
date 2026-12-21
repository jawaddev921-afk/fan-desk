-- A chat whose history read failed (no page came back) waits before it is tried again, so one broken chat never blocks the others.
ALTER TABLE fans ADD COLUMN history_tried_at BIGINT;
