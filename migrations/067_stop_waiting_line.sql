-- Drafts for old unanswered chats are no longer made by themselves: the line is emptied, and whoever stood in it can be picked again from the card on the Jazz page.
WITH gone AS (DELETE FROM reply_jobs WHERE old_chat RETURNING account_id, fan_id)
UPDATE fans SET catch_up_at = NULL FROM gone WHERE fans.account_id = gone.account_id AND fans.fan_id = gone.fan_id;
