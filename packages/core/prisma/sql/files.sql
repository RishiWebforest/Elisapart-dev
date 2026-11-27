-- Files (slice 2c; PLAT-22 to PLAT-26): the rules on the file tables that hold whatever the service does.

-- A version never changes once written (PLAT-24): only its preview and text states may be filled in
-- by the worker. The current version of a file is changed on `files`, never here.
CREATE OR REPLACE FUNCTION app.file_versions_append_only() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.id, NEW.unit_id, NEW.file_id, NEW.version_no, NEW.blob_id, NEW.original_file_name, NEW.uploaded_by_id,
      NEW.uploaded_at, NEW.change_note)
     IS DISTINCT FROM
     (OLD.id, OLD.unit_id, OLD.file_id, OLD.version_no, OLD.blob_id, OLD.original_file_name, OLD.uploaded_by_id,
      OLD.uploaded_at, OLD.change_note) THEN
    RAISE EXCEPTION 'FILE_VERSION_LOCKED: a file version cannot be changed' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
DROP TRIGGER IF EXISTS file_versions_append_only ON file_versions;
CREATE TRIGGER file_versions_append_only BEFORE UPDATE ON file_versions
  FOR EACH ROW EXECUTE FUNCTION app.file_versions_append_only();

-- Hotel tables: row-level security on the hotel, forced (AGENT.md §5).
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['file_blobs', 'files', 'file_versions', 'file_links', 'file_texts'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I', t || '_scope', t);
    EXECUTE format('CREATE POLICY %I ON %I USING (app.unit_in_scope(unit_id)) WITH CHECK (app.unit_in_scope(unit_id))', t || '_scope', t);
  END LOOP;
END
$$;

-- An upload on its way belongs to its person (the function of slice 2b).
ALTER TABLE upload_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE upload_sessions FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS upload_sessions_person ON upload_sessions;
CREATE POLICY upload_sessions_person ON upload_sessions USING (app.is_me(user_id)) WITH CHECK (app.is_me(user_id));
