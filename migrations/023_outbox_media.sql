-- A reply from the dashboard can carry vault media (ids), a pay-per-view price and a send time (OFMAPI: media, price, scheduleAt).
ALTER TABLE outbox ADD COLUMN media JSONB;
ALTER TABLE outbox ADD COLUMN price NUMERIC;
ALTER TABLE outbox ADD COLUMN schedule_at BIGINT;
