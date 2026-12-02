-- Row-level security of a person's working conditions, salaries and bank details (review 05 fixes,
-- decision 11). First applied by 20261202090000_review_05_access; the rule below is the one of
-- 20261203090000_review_06_fixes (F-18), which replaced it; kept here as the readable copy (review 07, F-18).
-- A row is reachable when the person has an assignment in a hotel of the request's scope that runs, is
-- planned or is the home one (not one ended long ago), or the request is the person themselves.
CREATE OR REPLACE FUNCTION app.employee_in_scope(e uuid) RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT app.is_system()
      OR EXISTS (SELECT 1 FROM employee_units eu
                  WHERE eu.employee_id = e AND app.unit_in_scope(eu.unit_id)
                    AND (eu.is_home OR eu.effective_to IS NULL OR eu.effective_to > (now() AT TIME ZONE 'Europe/Berlin')::date))
      OR EXISTS (SELECT 1 FROM users u WHERE u.employee_id = e AND u.id = app.user_id())
$$;

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['employee_terms', 'employee_salaries', 'employee_bank_accounts'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I', t || '_person', t);
    EXECUTE format('CREATE POLICY %I ON %I USING (app.employee_in_scope(employee_id)) WITH CHECK (app.employee_in_scope(employee_id))', t || '_person', t);
  END LOOP;
END
$$;

-- A return summary is added only for the person of a representation the request can see (F-40).
DROP POLICY IF EXISTS return_summaries_written ON return_summaries;
CREATE POLICY return_summaries_written ON return_summaries FOR INSERT
  WITH CHECK (EXISTS (SELECT 1 FROM representations r WHERE r.principal_user_id = return_summaries.user_id AND app.unit_in_scope(r.unit_id)));
