-- OnlyFans' automatic welcome was taken for a person's reply, so new subscribers never got to Jazz. Chats she lost only to such messages (the same text to 3 or more fans) go back to her.
-- Only where replies wait as drafts: nothing starts to send itself. Who wrote in the last 12 hours and has no answer gets his draft now.
WITH mass AS (
  SELECT account_id, text FROM messages WHERE direction = 'out' AND source = 'human' AND text <> '' GROUP BY account_id, text HAVING COUNT(DISTINCT fan_id) >= 3
), back AS (
  UPDATE fans f SET mode = 'assistant', handoff_reason = NULL FROM accounts a
  WHERE a.account_id = f.account_id AND a.send_mode = 'draft' AND f.ai_mode IS DISTINCT FROM 'auto' AND f.mode = 'human' AND f.handoff_reason = 'creator/team replied in OnlyFans'
    AND EXISTS (SELECT 1 FROM messages m WHERE m.account_id = f.account_id AND m.fan_id = f.fan_id AND m.direction = 'out' AND m.source = 'human')
    AND NOT EXISTS (SELECT 1 FROM messages m WHERE m.account_id = f.account_id AND m.fan_id = f.fan_id AND m.direction = 'out' AND m.source = 'human'
      AND NOT EXISTS (SELECT 1 FROM mass WHERE mass.account_id = m.account_id AND mass.text = m.text))
  RETURNING f.account_id, f.fan_id, a.ai_enabled
)
INSERT INTO reply_jobs (account_id, fan_id, run_at)
SELECT b.account_id, b.fan_id, 0 FROM back b
JOIN LATERAL (SELECT m.direction, m.created_at FROM messages m WHERE m.account_id = b.account_id AND m.fan_id = b.fan_id AND m.source <> 'system' ORDER BY m.created_at DESC, m.id DESC LIMIT 1) last ON true
WHERE b.ai_enabled = 1 AND last.direction = 'in' AND last.created_at > EXTRACT(EPOCH FROM now()) * 1000 - 43200000
ON CONFLICT (account_id, fan_id) DO NOTHING;
