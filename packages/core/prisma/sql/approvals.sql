-- My Approvals (slice 2e part 3; PLAT-35): the rules on approval_requests that hold whatever the service does.

-- A request belongs to a hotel (a hotel's local list value) or to the group. Everyone reads those of
-- their hotels and the group's; the service shows a person only what they may decide (AP-2). A group
-- request is written at group level, a hotel's in that hotel.
ALTER TABLE approval_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE approval_requests FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS approval_requests_read ON approval_requests;
CREATE POLICY approval_requests_read ON approval_requests FOR SELECT
  USING (unit_id IS NULL OR app.unit_in_scope(unit_id));
DROP POLICY IF EXISTS approval_requests_insert ON approval_requests;
CREATE POLICY approval_requests_insert ON approval_requests FOR INSERT
  WITH CHECK (CASE WHEN unit_id IS NULL THEN app.group_level() ELSE app.unit_in_scope(unit_id) END);
DROP POLICY IF EXISTS approval_requests_update ON approval_requests;
CREATE POLICY approval_requests_update ON approval_requests FOR UPDATE
  USING (CASE WHEN unit_id IS NULL THEN app.group_level() ELSE app.unit_in_scope(unit_id) END)
  WITH CHECK (CASE WHEN unit_id IS NULL THEN app.group_level() ELSE app.unit_in_scope(unit_id) END);
