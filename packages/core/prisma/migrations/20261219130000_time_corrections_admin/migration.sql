-- Build step 6, part 3, slice 3a (docs/plans/time-clock-part3.md, T-24): the admin's direct change is a correction of
-- origin ADMIN decided in the same step. It is written decided, naming the version it makes, before that version
-- exists: the key to the version is checked at the commit (deferrable, immediate unless the change defers it). A change
-- of several entries at once is filed under the target RECORD (admin only). Undo: the foreign key not deferrable, drop
-- the check (the enum value stays: Postgres cannot drop one).
ALTER TYPE correction_target ADD VALUE IF NOT EXISTS 'RECORD';
ALTER TABLE correction_requests ALTER CONSTRAINT correction_requests_resulting_version_id_fkey DEFERRABLE INITIALLY IMMEDIATE;
ALTER TABLE correction_requests ADD CONSTRAINT correction_requests_record_admin CHECK (target::text <> 'RECORD' OR origin = 'ADMIN');
