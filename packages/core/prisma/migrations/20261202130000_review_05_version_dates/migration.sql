-- Review 05 fixes, part 4c (docs/plans/review-05-fixes.md, approved 1 Dec 2026 with the explicit yes):
-- F-38, a file that goes back to an earlier version (the newer one had a virus) takes that version's
-- validity date again. Each version keeps the date it had; the current ones get the file's date now.
-- The column is not one of those the append-only rule of versions locks, so a date corrected later follows.
-- Undo: drop the column.

ALTER TABLE file_versions ADD COLUMN valid_until date;
UPDATE file_versions v SET valid_until = f.valid_until FROM files f WHERE f.current_version_id = v.id AND f.valid_until IS NOT NULL;
