-- Imports and problem reports (slice 2g part 3; PLAT-76, PLAT-59): the rules that hold whatever the
-- services do. An import job and its rows belong to the group (no hotel: central list values) or to a
-- hotel, read and written as master values are: group rows at group level, a hotel's in that hotel. A
-- problem report is its reporter's and system administration's (group level).
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['import_jobs', 'import_rows'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I', t || '_scope', t);
    EXECUTE format(
      'CREATE POLICY %I ON %I USING (CASE WHEN unit_id IS NULL THEN app.group_level() ELSE app.unit_in_scope(unit_id) END) '
      'WITH CHECK (CASE WHEN unit_id IS NULL THEN app.group_level() ELSE app.unit_in_scope(unit_id) END)',
      t || '_scope', t);
  END LOOP;
END
$$;

ALTER TABLE problem_reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE problem_reports FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS problem_reports_person ON problem_reports;
CREATE POLICY problem_reports_person ON problem_reports
  USING (app.is_me(reporter_user_id) OR app.group_level())
  WITH CHECK (app.is_me(reporter_user_id) OR app.group_level());
