-- Which kind of campaign made an outbox row (a bump, so far): the bump runner reads it to wait between two bumps to the same fan.
ALTER TABLE outbox ADD COLUMN IF NOT EXISTS campaign TEXT;
CREATE INDEX IF NOT EXISTS outbox_campaign_idx ON outbox (account_id, fan_id, campaign, created_at DESC) WHERE campaign IS NOT NULL;
