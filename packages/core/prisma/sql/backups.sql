-- Backups and restore tests (slice 2h part 3; PLAT-57): the rules that hold whatever the services do.
-- Both tables belong to the group: read and written at group level (the Super Admin, who holds
-- admin.system_status_view) and by the system, which records a backup run the hosting side reports. A row
-- is never changed or removed (the app role holds neither UPDATE nor DELETE).
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['backup_runs', 'restore_tests'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I', t || '_group', t);
    EXECUTE format('CREATE POLICY %I ON %I USING (app.group_level()) WITH CHECK (app.group_level())', t || '_group', t);
  END LOOP;
END
$$;
