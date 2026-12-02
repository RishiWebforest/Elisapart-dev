-- Review 06 fixes, part 4 (docs/plans/review-06-fixes.md, approved 2 Dec 2026 with the explicit yes):
-- F-09: two data statements of the review 05 round ran as the owner without the system scope; the tables are
-- under forced row-level security, so on a database with data they changed nothing. They run again here, in
-- the system scope, and only touch rows still in the old state, so a database where they did work is unchanged.
-- F-12: the apartments right carried over from a module-wide technology grant that covered only some records
-- is taken back. F-22: a push address remembers its first failure. F-16: files on a personnel document that
-- were linked onto another record before the review 05 round leave that record. F-18: working conditions,
-- salaries and bank details are read through an assignment that runs, is planned or is the home one.
-- The whole file can run twice. Undo: drop the column; the function as in 20261202090000_review_05_access.

SELECT set_config('app.scope', 'system', false);

-- F-09 (a): each current version keeps the file's validity date (20261202130000_review_05_version_dates).
UPDATE file_versions v SET valid_until = f.valid_until
  FROM files f
 WHERE f.current_version_id = v.id AND f.valid_until IS NOT NULL AND v.valid_until IS NULL;

-- F-09 (b), F-25: a hotel's exception on the old apartments key moves to the new one
-- (20261202090000_review_05_access); where the role and hotel have both, the old one goes.
DELETE FROM role_unit_permissions o
 WHERE o.permission_key = 'technology.apartments_manage'
   AND EXISTS (SELECT 1 FROM role_unit_permissions n
                WHERE n.role_id = o.role_id AND n.unit_id = o.unit_id AND n.permission_key = 'admin.locations_manage');
UPDATE role_unit_permissions SET permission_key = 'admin.locations_manage' WHERE permission_key = 'technology.apartments_manage';

-- F-09, found by the new migration check: runs closed by the interim rule of 20 Nov 2026 are the cancelled
-- ones (20261120180000_parallel_run_cancelled ran its UPDATE without the scope as well).
UPDATE module_parallel_runs SET cancelled_at = updated_at
 WHERE note = 'Approval taken back before its date' AND ended_on = starts_on AND cancelled_at IS NULL;

-- F-12: a carried-over apartments right whose module-wide technology grant reached only some records
-- (own, department) never covered apartments for all records: it is taken back.
UPDATE permission_overrides t
   SET revoked_at = now(), revoke_reason = 'review 06: the module-wide grant it came from covered only some records'
 WHERE t.permission_key = 'admin.locations_manage' AND t.effect = 'GRANT' AND t.revoked_at IS NULL
   AND t.reason LIKE '%(review 05: carried over)'
   AND EXISTS (SELECT 1 FROM permission_overrides o
                WHERE o.user_id = t.user_id AND o.module = 'technology' AND o.permission_key IS NULL AND o.effect = 'GRANT'
                  AND o.record_scope IS DISTINCT FROM 'ALL' AND o.scope_type = t.scope_type
                  AND o.scope_unit_id IS NOT DISTINCT FROM t.scope_unit_id
                  AND o.scope_unit_group_id IS NOT DISTINCT FROM t.scope_unit_group_id
                  AND o.valid_from = t.valid_from);

-- F-22: "not working for a day" counts from the first failure after the last success.
ALTER TABLE push_subscriptions ADD COLUMN IF NOT EXISTS first_failure_at timestamptz(6);

-- F-16: a personnel document's file sits on that document only (review 05, F-02); links made before are ended.
UPDATE file_links l
   SET unlinked_at = now(), unlink_reason = 'review 06: a personnel document''s file sits on that document only'
 WHERE l.unlinked_at IS NULL AND l.entity_type <> 'PersonnelDocument'
   AND EXISTS (SELECT 1 FROM file_links p WHERE p.file_id = l.file_id AND p.entity_type = 'PersonnelDocument' AND p.unlinked_at IS NULL);

-- F-18: the three tables of conditions, salaries and bank details are read through an assignment in a hotel of
-- the scope that runs or is planned, or the home one, as the employee record (E-1); not one ended long ago.
CREATE OR REPLACE FUNCTION app.employee_in_scope(e uuid) RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT app.is_system()
      OR EXISTS (SELECT 1 FROM employee_units eu
                  WHERE eu.employee_id = e AND app.unit_in_scope(eu.unit_id)
                    AND (eu.is_home OR eu.effective_to IS NULL OR eu.effective_to > (now() AT TIME ZONE 'Europe/Berlin')::date))
      OR EXISTS (SELECT 1 FROM users u WHERE u.employee_id = e AND u.id = app.user_id())
$$;

SELECT set_config('app.scope', '', false);
