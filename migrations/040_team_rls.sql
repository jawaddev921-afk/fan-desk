-- Row level security on the tables 035 and 038 created (every table has it on with no policy: closes Supabase's public REST API).
ALTER TABLE team_groups ENABLE ROW LEVEL SECURITY;
ALTER TABLE team_group_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE team_activity ENABLE ROW LEVEL SECURITY;
