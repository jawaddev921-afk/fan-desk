-- Team roles and per-member chat permissions: the owner picks a role and ticks what each person may do.
ALTER TABLE team_members ADD COLUMN role TEXT NOT NULL DEFAULT 'Chatter';
ALTER TABLE team_members ADD COLUMN permissions TEXT NOT NULL DEFAULT '["inbox.view","inbox.reply","inbox.notes","jazz.use","outbox.approve","library.use"]';
