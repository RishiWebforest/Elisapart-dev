-- Review 05 fixes, part 4a (docs/plans/review-05-fixes.md, approved 1 Dec 2026 with the explicit yes):
-- F-37, the last place the apartments right lived in. A right given or denied by hand for the whole
-- technology module used to cover keeping apartments (`technology.apartments_manage`); that right moved to
-- administration (`admin.locations_manage`, step 4), so each such row that still runs gets its twin for
-- the new right, with the same person, reach, dates and source. Nothing is removed.
-- Undo: revoke the rows whose reason ends with "(review 05: carried over)".

INSERT INTO permission_overrides (
  id, user_id, permission_key, module, effect, record_scope, scope_type, scope_unit_id, scope_unit_group_id,
  subject_employee_id, valid_from, valid_to, reason, granted_by_id, source, source_id)
SELECT gen_random_uuid(), o.user_id, 'admin.locations_manage', NULL, o.effect,
       CASE WHEN o.effect = 'GRANT' THEN 'ALL'::record_scope END,
       o.scope_type, o.scope_unit_id, o.scope_unit_group_id, NULL, o.valid_from, o.valid_to,
       trim(coalesce(o.reason, '') || ' (review 05: carried over)'), o.granted_by_id, o.source, o.source_id
  FROM permission_overrides o
 WHERE o.module = 'technology' AND o.permission_key IS NULL AND o.revoked_at IS NULL AND o.subject_employee_id IS NULL
   AND (o.valid_to IS NULL OR o.valid_to > now())
   AND NOT EXISTS (
     SELECT 1 FROM permission_overrides t
      WHERE t.user_id = o.user_id AND t.permission_key = 'admin.locations_manage' AND t.effect = o.effect
        AND t.scope_type = o.scope_type AND t.scope_unit_id IS NOT DISTINCT FROM o.scope_unit_id
        AND t.scope_unit_group_id IS NOT DISTINCT FROM o.scope_unit_group_id AND t.revoked_at IS NULL);
