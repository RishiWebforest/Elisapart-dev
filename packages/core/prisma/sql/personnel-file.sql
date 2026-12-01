-- Row-level security of the personnel file (build step 3, part 2). Applied by the migration
-- 20261201160000_personnel_file; kept here as the readable copy.
ALTER TABLE personnel_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE personnel_documents FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS personnel_documents_scope ON personnel_documents;
CREATE POLICY personnel_documents_scope ON personnel_documents
  USING (app.unit_in_scope(unit_id)) WITH CHECK (app.unit_in_scope(unit_id));
