-- Build step 6, part 3, slice 3b-2 (docs/plans/time-clock-part3.md, T-39, search): My Approvals learns whom a request
-- is about, so nobody is shown, counted or told their own (a correction, also an automatic one, which has no person
-- who asked); and a correction is found by its number.
ALTER TABLE approval_requests ADD COLUMN subject_employee_id uuid REFERENCES employees (id);
COMMENT ON COLUMN approval_requests.subject_employee_id IS 'The person the request is about (T-39): never shown, counted or told to them';
CREATE INDEX approval_requests_subject_idx ON approval_requests (subject_employee_id) WHERE subject_employee_id IS NOT NULL;

ALTER TABLE search_documents DROP CONSTRAINT search_documents_kind;
ALTER TABLE search_documents ADD CONSTRAINT search_documents_kind
  CHECK (kind IN ('task', 'file', 'employee', 'account', 'hotel', 'time-correction'));
