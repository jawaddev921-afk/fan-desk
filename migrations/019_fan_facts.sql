-- What is known about a fan (SuperCreator's Insights): preference tags and short labelled notes. A person adds them, or presses "Fill with AI" to read the chat.
CREATE TABLE fan_facts (
  id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id TEXT NOT NULL,
  fan_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('preference', 'note')),
  label TEXT,
  text TEXT NOT NULL,
  source TEXT NOT NULL CHECK (source IN ('ai', 'manual')),
  created_at BIGINT NOT NULL
);
CREATE INDEX fan_facts_by_fan ON fan_facts(account_id, fan_id);
ALTER TABLE fan_facts ENABLE ROW LEVEL SECURITY;
