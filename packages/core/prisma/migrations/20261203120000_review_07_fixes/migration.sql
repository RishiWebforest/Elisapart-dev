-- Review 07 fixes, part 4 (docs/plans/review-07-fixes.md, approved 2 Dec 2026 with the explicit yes, decision 3):
-- F-11 (review 07 decision 8): a role with sensitive rights given for a time gets the reminder before it ends,
-- once, as a sensitive right given for a time does (`permission_overrides.expiry_reminder_sent_at`).
-- No data statement. The file can run twice. Undo: drop the column.

ALTER TABLE role_assignments ADD COLUMN IF NOT EXISTS expiry_reminder_sent_at timestamptz(6);
