-- Slice 2c (docs/plans/shared-services-2c.md, approved 27 Nov 2026): files.
-- retention_categories: the data categories a file is kept by (rows from code, read-only for the app;
-- periods and the run come with slice 2f). document_types: the file rules of a value of the master list
-- `document-type`. file_blobs: one stored object per content and hotel. files: the document. file_versions:
-- its versions (append-only but for the preview and text states). file_links: a file on a record.
-- file_texts: the text of a PDF version. upload_sessions: one upload on its way (the person's own).
-- Also: foreign keys on the two logo columns of unit_brandings, and the record-type checks renewed for
-- the new type File and the two new columns. sensitive_access.file_version_id gets no foreign key: the
-- access log outlives a deleted file (explicit yes of 27 Nov 2026).
-- Undo: drop the eight tables, their eight enums, app.file_versions_append_only(), the two foreign keys of
-- unit_brandings; renew the record-type checks with the list before (without File and the two new columns).

CREATE TYPE retention_anchor AS ENUM ('RECORD_CLOSED', 'FISCAL_YEAR_END', 'EMPLOYEE_EXIT', 'CREATED', 'VALID_UNTIL');
CREATE TYPE retention_action AS ENUM ('DELETE', 'ANONYMISE');
CREATE TYPE validity_date_mode AS ENUM ('NONE', 'OPTIONAL', 'REQUIRED');
CREATE TYPE file_scan_status AS ENUM ('PENDING', 'CLEAN', 'NOT_SCANNED', 'INFECTED', 'FAILED');
CREATE TYPE file_source AS ENUM ('UPLOAD', 'CAMERA', 'SYSTEM_GENERATED');
CREATE TYPE file_preview_status AS ENUM ('PENDING', 'READY', 'UNSUPPORTED', 'FAILED');
CREATE TYPE file_text_status AS ENUM ('PENDING', 'EXTRACTED', 'NO_TEXT', 'UNSUPPORTED', 'FAILED');
CREATE TYPE upload_status AS ENUM ('CREATED', 'COMPLETED', 'FAILED', 'EXPIRED');

-- ── retention_categories (group table; seeded, read-only for the app) ───────
CREATE TABLE retention_categories (
  key                   text             PRIMARY KEY,
  label                 jsonb            NOT NULL,
  anchor                retention_anchor NOT NULL,
  action                retention_action NOT NULL,
  requires_confirmation boolean          NOT NULL DEFAULT true,
  active                boolean          NOT NULL DEFAULT true,
  sort_order            integer          NOT NULL DEFAULT 0,
  CONSTRAINT retention_categories_key_format CHECK (key ~ '^[a-z][a-z0-9-]*$')
);
REVOKE INSERT, UPDATE, DELETE ON retention_categories FROM elisapart_app;

-- ── document_types (the file rules of a value of the list `document-type`) ──
CREATE TABLE document_types (
  value_id               uuid               PRIMARY KEY REFERENCES master_values (id),
  validity_date_mode     validity_date_mode NOT NULL DEFAULT 'NONE',
  retention_category_key text               REFERENCES retention_categories (key),
  updated_at             timestamptz(6)     NOT NULL DEFAULT now(),
  updated_by_id          uuid               REFERENCES users (id),
  version                integer            NOT NULL DEFAULT 1
);
REVOKE DELETE ON document_types FROM elisapart_app;

-- ── file_blobs (one stored object per content and hotel) ────────────────────
CREATE TABLE file_blobs (
  id           uuid             PRIMARY KEY,
  unit_id      uuid             NOT NULL REFERENCES units (id),
  sha256       bytea            NOT NULL,
  size_bytes   bigint           NOT NULL,
  mime_type    text             NOT NULL,
  storage_key  text             NOT NULL,
  scan_status  file_scan_status NOT NULL DEFAULT 'PENDING',
  scanned_at   timestamptz(6),
  scan_result  text,
  purged_at    timestamptz(6),
  created_at   timestamptz(6)   NOT NULL DEFAULT now(),
  CONSTRAINT file_blobs_sha256_length CHECK (octet_length(sha256) = 32),
  CONSTRAINT file_blobs_size_positive CHECK (size_bytes > 0)
);
CREATE UNIQUE INDEX file_blobs_unit_sha256_key ON file_blobs (unit_id, sha256) WHERE purged_at IS NULL;
CREATE INDEX file_blobs_pending_idx ON file_blobs (created_at) WHERE scan_status = 'PENDING';
REVOKE DELETE ON file_blobs FROM elisapart_app;

-- ── files (the document) ───────────────────────────────────────────────────
CREATE TABLE files (
  id                     uuid           PRIMARY KEY,
  unit_id                uuid           NOT NULL REFERENCES units (id),
  title                  text           NOT NULL,
  document_type_id       uuid           REFERENCES master_values (id),
  current_version_id     uuid,
  valid_until            date,
  tags                   text[]         NOT NULL DEFAULT '{}',
  source                 file_source    NOT NULL DEFAULT 'UPLOAD',
  uploaded_by_id         uuid           REFERENCES users (id),
  retention_category_key text           NOT NULL REFERENCES retention_categories (key),
  created_at             timestamptz(6) NOT NULL DEFAULT now(),
  created_by_id          uuid           REFERENCES users (id),
  updated_at             timestamptz(6) NOT NULL DEFAULT now(),
  updated_by_id          uuid           REFERENCES users (id),
  version                integer        NOT NULL DEFAULT 1,
  CONSTRAINT files_title_length CHECK (char_length(title) BETWEEN 1 AND 200),
  CONSTRAINT files_tags_count CHECK (cardinality(tags) <= 20)
);
CREATE INDEX files_unit_idx ON files (unit_id);
CREATE INDEX files_valid_until_idx ON files (valid_until) WHERE valid_until IS NOT NULL;
CREATE INDEX files_tags_idx ON files USING gin (tags);
REVOKE DELETE ON files FROM elisapart_app;

-- ── file_versions (append-only but for the preview and text states) ─────────
CREATE TABLE file_versions (
  id                 uuid                PRIMARY KEY,
  unit_id            uuid                NOT NULL REFERENCES units (id),
  file_id            uuid                NOT NULL REFERENCES files (id),
  version_no         integer             NOT NULL,
  blob_id            uuid                NOT NULL REFERENCES file_blobs (id),
  original_file_name text                NOT NULL,
  uploaded_by_id     uuid                REFERENCES users (id),
  uploaded_at        timestamptz(6)      NOT NULL DEFAULT now(),
  change_note        text,
  page_count         integer,
  preview_status     file_preview_status NOT NULL DEFAULT 'PENDING',
  preview_pages      integer             NOT NULL DEFAULT 0,
  text_status        file_text_status    NOT NULL DEFAULT 'PENDING',
  CONSTRAINT file_versions_no_positive CHECK (version_no > 0),
  CONSTRAINT file_versions_name_length CHECK (char_length(original_file_name) BETWEEN 1 AND 200)
);
CREATE UNIQUE INDEX file_versions_file_no_key ON file_versions (file_id, version_no);
CREATE UNIQUE INDEX file_versions_id_file_key ON file_versions (id, file_id);
CREATE INDEX file_versions_blob_idx ON file_versions (blob_id);
REVOKE DELETE ON file_versions FROM elisapart_app;
-- The current version must be one of the file's own versions (checked at commit: the file is written first).
ALTER TABLE files ADD CONSTRAINT files_current_version_fkey
  FOREIGN KEY (current_version_id, id) REFERENCES file_versions (id, file_id) DEFERRABLE INITIALLY DEFERRED;

-- ── file_links (a file on a record) ─────────────────────────────────────────
CREATE TABLE file_links (
  id             uuid           PRIMARY KEY,
  unit_id        uuid           NOT NULL REFERENCES units (id),
  file_id        uuid           NOT NULL REFERENCES files (id),
  entity_type    text           NOT NULL,
  entity_id      uuid           NOT NULL,
  purpose        text           NOT NULL,
  linked_by_id   uuid           REFERENCES users (id),
  linked_at      timestamptz(6) NOT NULL DEFAULT now(),
  unlinked_at    timestamptz(6),
  unlinked_by_id uuid           REFERENCES users (id),
  unlink_reason  text,
  CONSTRAINT file_links_purpose_format CHECK (purpose ~ '^[a-z][a-z0-9-]*$')
);
CREATE UNIQUE INDEX file_links_active_key ON file_links (file_id, entity_type, entity_id, purpose) WHERE unlinked_at IS NULL;
CREATE INDEX file_links_entity_idx ON file_links (entity_type, entity_id) WHERE unlinked_at IS NULL;
CREATE INDEX file_links_file_idx ON file_links (file_id);
REVOKE DELETE ON file_links FROM elisapart_app;

-- ── file_texts (the text of one PDF version, for the search of slice 2f) ────
CREATE TABLE file_texts (
  file_version_id uuid           PRIMARY KEY REFERENCES file_versions (id),
  unit_id         uuid           NOT NULL REFERENCES units (id),
  method          text           NOT NULL,
  content         text           NOT NULL,
  extracted_at    timestamptz(6) NOT NULL DEFAULT now(),
  CONSTRAINT file_texts_method CHECK (method IN ('TEXT_LAYER'))
);

-- ── upload_sessions (one upload on its way; the person's own) ───────────────
CREATE TABLE upload_sessions (
  id                 uuid           PRIMARY KEY,
  user_id            uuid           NOT NULL REFERENCES users (id),
  target_unit_id     uuid           NOT NULL REFERENCES units (id),
  status             upload_status  NOT NULL DEFAULT 'CREATED',
  file_name          text           NOT NULL,
  declared_size      bigint         NOT NULL,
  declared_sha256    bytea          NOT NULL,
  target_file_id     uuid           REFERENCES files (id),
  target_entity_type text,
  target_entity_id   uuid,
  target_purpose     text,
  metadata           jsonb          NOT NULL DEFAULT '{}',
  result_file_id     uuid           REFERENCES files (id),
  result_version_id  uuid           REFERENCES file_versions (id),
  error_code         text,
  created_at         timestamptz(6) NOT NULL DEFAULT now(),
  expires_at         timestamptz(6) NOT NULL,
  completed_at       timestamptz(6),
  CONSTRAINT upload_sessions_target CHECK ((target_file_id IS NULL) <> (target_entity_id IS NULL)),
  CONSTRAINT upload_sessions_record CHECK ((target_entity_id IS NULL) = (target_entity_type IS NULL) AND (target_entity_id IS NULL) = (target_purpose IS NULL)),
  CONSTRAINT upload_sessions_sha256_length CHECK (octet_length(declared_sha256) = 32),
  CONSTRAINT upload_sessions_size_positive CHECK (declared_size > 0)
);
CREATE INDEX upload_sessions_user_idx ON upload_sessions (user_id);
CREATE INDEX upload_sessions_open_idx ON upload_sessions (expires_at) WHERE status = 'CREATED';
REVOKE DELETE ON upload_sessions FROM elisapart_app;

-- ── The logos of a hotel are files ──────────────────────────────────────────
ALTER TABLE unit_brandings ADD CONSTRAINT unit_brandings_logo_file_id_fkey FOREIGN KEY (logo_file_id) REFERENCES files (id);
ALTER TABLE unit_brandings ADD CONSTRAINT unit_brandings_logo_dark_file_id_fkey FOREIGN KEY (logo_dark_file_id) REFERENCES files (id);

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

-- Rule X-10: the record-type checks renewed for the type File and the two new columns (written out from
-- platform/registry/record-types.ts by scripts/record-types-sql.ts; registry.test.ts compares).
ALTER TABLE audit.entries DROP CONSTRAINT IF EXISTS entries_entity_type_registered;
ALTER TABLE audit.entries ADD CONSTRAINT entries_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File'));
ALTER TABLE audit.entries DROP CONSTRAINT IF EXISTS entries_root_entity_type_registered;
ALTER TABLE audit.entries ADD CONSTRAINT entries_root_entity_type_registered CHECK (root_entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File'));
ALTER TABLE audit.sensitive_access DROP CONSTRAINT IF EXISTS sensitive_access_entity_type_registered;
ALTER TABLE audit.sensitive_access ADD CONSTRAINT sensitive_access_entity_type_registered CHECK (entity_type IS NULL OR entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File'));
ALTER TABLE process_numbers DROP CONSTRAINT IF EXISTS process_numbers_entity_type_registered;
ALTER TABLE process_numbers ADD CONSTRAINT process_numbers_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File'));
ALTER TABLE notifications DROP CONSTRAINT IF EXISTS notifications_entity_type_registered;
ALTER TABLE notifications ADD CONSTRAINT notifications_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File'));
ALTER TABLE reminders DROP CONSTRAINT IF EXISTS reminders_entity_type_registered;
ALTER TABLE reminders ADD CONSTRAINT reminders_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File'));
ALTER TABLE file_links DROP CONSTRAINT IF EXISTS file_links_entity_type_registered;
ALTER TABLE file_links ADD CONSTRAINT file_links_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File'));
ALTER TABLE upload_sessions DROP CONSTRAINT IF EXISTS upload_sessions_target_entity_type_registered;
ALTER TABLE upload_sessions ADD CONSTRAINT upload_sessions_target_entity_type_registered CHECK (target_entity_type IS NULL OR target_entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File'));
