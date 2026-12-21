-- The payment ledger: every tip, PPV, post, stream and subscription payment of an account (OFMAPI GET /transactions), whoever the fan is and whether or not his chat was read.
CREATE TABLE fan_payments (
  account_id TEXT NOT NULL REFERENCES accounts(account_id) ON DELETE CASCADE,
  tx_id TEXT NOT NULL,
  fan_id TEXT NOT NULL,
  type TEXT NOT NULL,          -- tip, message, post, stream, new_subscription, recurring_subscription, other
  amount NUMERIC NOT NULL,     -- USD, what the fan paid
  net NUMERIC,
  fee NUMERIC,
  status TEXT,                 -- done, loading (pending)
  description TEXT,
  created_at BIGINT NOT NULL,
  PRIMARY KEY (account_id, tx_id)
);
CREATE INDEX fan_payments_fan ON fan_payments (account_id, fan_id, created_at DESC);
ALTER TABLE fan_payments ENABLE ROW LEVEL SECURITY;

-- Reading the ledger is a background import like the roster: idle, running, done, failed; `pay_full_at` is when a whole walk last finished (a later walk may stop at the first page it already knows).
ALTER TABLE accounts ADD COLUMN pay_status TEXT NOT NULL DEFAULT 'idle';
ALTER TABLE accounts ADD COLUMN pay_cursor TEXT;
ALTER TABLE accounts ADD COLUMN pay_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE accounts ADD COLUMN pay_updated_at BIGINT;
ALTER TABLE accounts ADD COLUMN pay_lease_until BIGINT;
ALTER TABLE accounts ADD COLUMN pay_error TEXT;
ALTER TABLE accounts ADD COLUMN pay_full_at BIGINT;
