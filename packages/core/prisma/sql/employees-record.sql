-- Row-level security of the hotel tables of the employee record (build step 3, part 1). Applied by the
-- migration 20261201130000_employees_record; kept here as the readable copy.
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['employee_own_changes', 'department_heads'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I', t || '_scope', t);
    EXECUTE format('CREATE POLICY %I ON %I USING (app.unit_in_scope(unit_id)) WITH CHECK (app.unit_in_scope(unit_id))', t || '_scope', t);
  END LOOP;
END
$$;
