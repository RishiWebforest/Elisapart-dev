-- Slice 2a, decision D-3 (Rishi's yes of 26 Nov 2026; docs/plans/shared-services-2a.md, difference 1).
-- The display filter (COM-05) is used from now on. Its column started at "Personal", and everyone who
-- saved an appearance or a start hotel already has a row: built on that, their administration menu
-- would be hidden until they found the switch. The start value is "Admin" (everything the person may
-- open is shown); "Personal" is a choice somebody makes.
-- Undo: set the default back to 'PERSONAL'. The rows cannot be told apart afterwards, and need not be:
-- nobody could choose a value before this migration.

ALTER TABLE user_preferences ALTER COLUMN display_filter SET DEFAULT 'ADMIN';
UPDATE user_preferences SET display_filter = 'ADMIN';
