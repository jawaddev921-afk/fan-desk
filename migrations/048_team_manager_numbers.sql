-- A Team Manager sees how the chatters are doing (replies sent, chats held): the built-in role gets Dashboard Analytics.
UPDATE team_roles SET permissions = (permissions::jsonb || '["team.dashboard_analytics"]'::jsonb)::text
  WHERE builtin AND name = 'Team Manager' AND NOT (permissions::jsonb @> '["team.dashboard_analytics"]'::jsonb);
UPDATE team_members SET permissions = (permissions::jsonb || '["team.dashboard_analytics"]'::jsonb)::text
  WHERE role = 'Team Manager' AND NOT (permissions::jsonb @> '["team.dashboard_analytics"]'::jsonb);
