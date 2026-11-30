-- Retention (slice 2f part 3; PLAT-70, PLAT-72): the rules on legal_holds and retention_candidates that
-- hold whatever the service does. Both are the Super Admin's (admin.retention_manage, group level) and
-- the weekly scan's (system scope): read and written at group level only.
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['legal_holds', 'retention_candidates'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I', t || '_group', t);
    EXECUTE format('CREATE POLICY %I ON %I USING (app.group_level()) WITH CHECK (app.group_level())', t || '_group', t);
  END LOOP;
END
$$;
