-- Answering chats is the chatters' job. Seeing a chat no longer brings replying, notes and approving with it, and only the Chatter role holds those three.
-- Supervisors get inbox.take_over (a logged emergency take-over); the Owner holds everything.
UPDATE team_roles SET permissions = (SELECT COALESCE(jsonb_agg(p), '[]'::jsonb)::text FROM jsonb_array_elements_text(team_roles.permissions::jsonb) AS t(p) WHERE p NOT IN ('inbox.reply', 'inbox.notes', 'outbox.approve'))
  WHERE builtin AND name IN ('Account Manager', 'Team Manager', 'Supervisor');
UPDATE team_members SET permissions = (SELECT COALESCE(jsonb_agg(p), '[]'::jsonb)::text FROM jsonb_array_elements_text(team_members.permissions::jsonb) AS t(p) WHERE p NOT IN ('inbox.reply', 'inbox.notes', 'outbox.approve'))
  WHERE role IN ('Account Manager', 'Team Manager', 'Supervisor');
UPDATE team_roles SET permissions = (permissions::jsonb || '["inbox.take_over"]'::jsonb)::text
  WHERE builtin AND name IN ('Supervisor', 'Owner') AND NOT (permissions::jsonb @> '["inbox.take_over"]'::jsonb);
UPDATE team_members SET permissions = (permissions::jsonb || '["inbox.take_over"]'::jsonb)::text
  WHERE role IN ('Supervisor', 'Owner') AND NOT (permissions::jsonb @> '["inbox.take_over"]'::jsonb);
