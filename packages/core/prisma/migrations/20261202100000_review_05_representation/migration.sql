-- Review 05 fixes, part 2 (docs/plans/review-05-fixes.md, approved 1 Dec 2026 with the explicit yes):
-- a planned fixed-substitute entry, or one set today, can be withdrawn (F-36, F-10); a withdrawn entry no
-- longer holds its period. A return summary is kept once per representation, not once per end time (F-23).
-- Undo: drop the two columns and recreate the exclusion without its condition; the old unique key.

ALTER TABLE fixed_substitutes
  ADD COLUMN withdrawn_at    timestamptz(6),
  ADD COLUMN withdrawn_by_id uuid REFERENCES users (id);

ALTER TABLE fixed_substitutes DROP CONSTRAINT fixed_substitutes_one;
ALTER TABLE fixed_substitutes ADD CONSTRAINT fixed_substitutes_one
  EXCLUDE USING gist (unit_id WITH =, principal_user_id WITH =, daterange(valid_from, valid_to, '[)') WITH &&)
  WHERE (withdrawn_at IS NULL);

ALTER TABLE return_summaries DROP CONSTRAINT return_summaries_once;
ALTER TABLE return_summaries ADD CONSTRAINT return_summaries_once UNIQUE (user_id, representation_ids);
