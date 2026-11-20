-- Review 01, F-12, the point left open (decided 20 Nov 2026; docs/plans/review-02-fixes.md, decision 4).
-- A parallel run planned with an approval that is taken back before its date never ran. Until now it
-- was closed on its first day, and that day stayed taken: approving again for the same day with a
-- parallel run was refused. A cancelled run is now marked, and the overlap rule leaves it out.
-- Undo: restore the constraint without its WHERE clause and drop the column.

ALTER TABLE module_parallel_runs ADD COLUMN cancelled_at timestamptz(6);

-- Runs closed by the interim rule (portal commit 282b260) are the cancelled ones.
UPDATE module_parallel_runs SET cancelled_at = updated_at
 WHERE note = 'Approval taken back before its date' AND ended_on = starts_on;

ALTER TABLE module_parallel_runs DROP CONSTRAINT module_parallel_runs_no_overlap;
-- One parallel run per unit and module at a time; cancelled ones do not count.
ALTER TABLE module_parallel_runs ADD CONSTRAINT module_parallel_runs_no_overlap EXCLUDE USING gist (
  unit_id WITH =, module WITH =, daterange(starts_on, coalesce(ended_on, planned_end_on), '[]') WITH &&
) WHERE (cancelled_at IS NULL);
