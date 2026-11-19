-- Slice 1b-3 (docs/plans/foundation-1b.md, decision D-9): a role can be held "acting"
-- ("Marlene Vogt (kommissarisch)" as hotel director on SA-22). A label only: the rights are the same.
-- Undo: ALTER TABLE role_assignments DROP COLUMN acting;
ALTER TABLE role_assignments ADD COLUMN acting boolean NOT NULL DEFAULT false;
