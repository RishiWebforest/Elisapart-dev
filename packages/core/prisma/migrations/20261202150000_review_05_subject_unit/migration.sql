-- Review 05 fixes, part 5 (docs/plans/review-05-fixes.md, approved 1 Dec 2026 with the explicit yes): two
-- columns named `unit_id` only refer to a hotel (the hotel a legal hold covers, the hotel a problem was
-- reported in); the rule keeps that name for ownership (AGENT.md §5). They are renamed `subject_unit_id`.
-- Undo: rename them back.

ALTER TABLE legal_holds RENAME COLUMN unit_id TO subject_unit_id;
ALTER TABLE legal_holds RENAME CONSTRAINT legal_holds_unit_id_fkey TO legal_holds_subject_unit_id_fkey;
ALTER TABLE problem_reports RENAME COLUMN unit_id TO subject_unit_id;
ALTER TABLE problem_reports RENAME CONSTRAINT problem_reports_unit_id_fkey TO problem_reports_subject_unit_id_fkey;
