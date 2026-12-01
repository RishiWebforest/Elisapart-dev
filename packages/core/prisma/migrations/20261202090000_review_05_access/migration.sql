-- Review 05 fixes, part 1 (docs/plans/review-05-fixes.md, approved 1 Dec 2026 with the explicit yes):
-- row-level security on working conditions, salaries and bank details (decision 11, F-01); the insert rule
-- of return summaries narrowed (F-40); a deactivated employee can be reactivated (decision 7, F-07); the
-- apartments right carried over in its third place, a hotel's exception on a role (F-37).
-- Undo: drop the three policies and the function, the two columns; the old insert rule of return summaries.

ALTER TABLE employees
  ADD COLUMN reactivated_at    timestamptz(6),
  ADD COLUMN reactivated_by_id uuid REFERENCES users (id);

-- F-37: a hotel's exception on the old key moves along (the permission row exists since 20261201220000).
UPDATE role_unit_permissions SET permission_key = 'admin.locations_manage' WHERE permission_key = 'technology.apartments_manage';

-- as the person's assignments), or the request is the person themselves.
CREATE OR REPLACE FUNCTION app.employee_in_scope(e uuid) RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT app.is_system()
      OR EXISTS (SELECT 1 FROM employee_units eu WHERE eu.employee_id = e AND app.unit_in_scope(eu.unit_id))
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
