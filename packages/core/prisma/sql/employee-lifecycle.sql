-- Row-level security of the tables of build step 3, part 3 (onboarding, offboarding, representation).
-- Applied by the migration 20261201190000_employee_lifecycle; kept here as the readable copy.
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['fixed_substitutes', 'representations', 'representation_items'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I', t || '_scope', t);
    EXECUTE format('CREATE POLICY %I ON %I USING (app.unit_in_scope(unit_id)) WITH CHECK (app.unit_in_scope(unit_id))', t || '_scope', t);
  END LOOP;
END
$$;
-- A return summary is the person's own.
ALTER TABLE return_summaries ENABLE ROW LEVEL SECURITY;
ALTER TABLE return_summaries FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS return_summaries_person ON return_summaries;
CREATE POLICY return_summaries_person ON return_summaries USING (app.is_me(user_id)) WITH CHECK (app.is_me(user_id));
-- It is written when a representation ends, by who ends it or the hourly job: anyone may add one; only the
-- person reads and confirms it.
DROP POLICY IF EXISTS return_summaries_written ON return_summaries;
CREATE POLICY return_summaries_written ON return_summaries FOR INSERT WITH CHECK (true);
