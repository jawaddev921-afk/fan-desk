-- "Analyst" was a built-in role once (slot 5) and no longer is, but ensureRoles only adds roles, so an owner who already had it still sees it in the role list.
-- One nobody holds is removed; one a member still holds stays as a custom role (the owner can delete it), with the member's role and permissions untouched.
DELETE FROM team_roles WHERE builtin AND name = 'Analyst' AND NOT EXISTS (SELECT 1 FROM team_members m WHERE m.owner_id = team_roles.owner_id AND m.role = team_roles.name);
UPDATE team_roles SET builtin = FALSE WHERE builtin AND name = 'Analyst';
