-- Auto-send guard: an account can be paused (by a person or by the circuit breaker), and every outbox row says how it was decided.
ALTER TABLE accounts ADD COLUMN IF NOT EXISTS auto_paused_at BIGINT;
ALTER TABLE accounts ADD COLUMN IF NOT EXISTS auto_pause_reason TEXT;
ALTER TABLE accounts ADD COLUMN IF NOT EXISTS auto_paused_by INTEGER;
ALTER TABLE outbox ADD COLUMN IF NOT EXISTS decision TEXT;
ALTER TABLE outbox ADD COLUMN IF NOT EXISTS guard TEXT;

-- New permission: roles that held every permission (Supervisor, Owner) get it too. Stored lists are JSON text.
UPDATE team_roles SET permissions = (permissions::jsonb || '["izzy.enable_auto"]'::jsonb)::text
  WHERE builtin AND name IN ('Supervisor', 'Owner') AND NOT (permissions::jsonb @> '["izzy.enable_auto"]'::jsonb);
UPDATE team_members SET permissions = (permissions::jsonb || '["izzy.enable_auto"]'::jsonb)::text
  WHERE role IN ('Supervisor', 'Owner') AND NOT (permissions::jsonb @> '["izzy.enable_auto"]'::jsonb);
