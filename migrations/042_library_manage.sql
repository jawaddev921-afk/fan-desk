-- Message Library: using it (library.use) and editing it (library.manage) are separate. Account Manager, Supervisor and Owner keep editing; Chatter only uses it.
UPDATE team_roles SET permissions = (permissions::jsonb || '["library.manage"]'::jsonb)::text
  WHERE builtin AND name IN ('Account Manager', 'Supervisor', 'Owner') AND NOT (permissions::jsonb @> '["library.manage"]'::jsonb);
UPDATE team_members SET permissions = (permissions::jsonb || '["library.manage"]'::jsonb)::text
  WHERE role IN ('Account Manager', 'Supervisor', 'Owner') AND NOT (permissions::jsonb @> '["library.manage"]'::jsonb);
