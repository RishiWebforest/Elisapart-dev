-- Saved views (slice 2f part 2; PLAT-38, MGMT-22): the rules on saved_views that hold whatever the
-- service does. A personal view is its owner's only; a published default (for a role or a hotel) is
-- read by everyone and written at group level (the Super Admin, SV-3).
ALTER TABLE saved_views ENABLE ROW LEVEL SECURITY;
ALTER TABLE saved_views FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS saved_views_read ON saved_views;
CREATE POLICY saved_views_read ON saved_views FOR SELECT
  USING (kind <> 'PERSONAL' OR app.is_me(owner_user_id));
DROP POLICY IF EXISTS saved_views_write ON saved_views;
CREATE POLICY saved_views_write ON saved_views FOR ALL
  USING (CASE WHEN kind = 'PERSONAL' THEN app.is_me(owner_user_id) ELSE app.group_level() END)
  WITH CHECK (CASE WHEN kind = 'PERSONAL' THEN app.is_me(owner_user_id) ELSE app.group_level() END);
