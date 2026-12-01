-- Review 05 fixes, part 2b (docs/plans/review-05-fixes.md, approved 1 Dec 2026 with the explicit yes):
-- a department head set by mistake is withdrawn on its first day (an empty period, F-12, F-35); the roles
-- that setting a head gives (decision 15) carry their source.
-- Undo: the old check (effective_to > effective_from) once no empty period is left; an enum value stays.

ALTER TABLE department_heads DROP CONSTRAINT department_heads_period;
ALTER TABLE department_heads ADD CONSTRAINT department_heads_period CHECK (effective_to IS NULL OR effective_to >= effective_from);

ALTER TYPE role_assignment_source ADD VALUE IF NOT EXISTS 'DEPARTMENT_HEAD';
