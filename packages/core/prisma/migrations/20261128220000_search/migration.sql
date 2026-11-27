-- Slice 2f part 1 (docs/plans/shared-services-2f.md, approved 27 Nov 2026): search and the archive.
-- The extensions pg_trgm (similar words, numbers, names) and unaccent (words without accents), both
-- part of PostgreSQL 16 and trusted. search_documents: one row per searchable record, a copy for
-- finding it (the record stays where it is), kept up to date through the queue search.index written in
-- the transaction of each change. tasks.archived_at: a task is archived when it is completed or
-- cancelled; today's closed tasks are marked. The record-type checks are renewed for the new column
-- search_documents.entity_type (explicit yes of 27 Nov 2026).
-- Undo: drop search_documents, app.search_documents_vector(), the configurations app.de_unaccent and
-- app.simple_unaccent, the extensions, the column tasks.archived_at; renew the record-type checks
-- without the search_documents check.

CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE EXTENSION IF NOT EXISTS unaccent;

CREATE TABLE search_documents (
  id              uuid           PRIMARY KEY,
  unit_id         uuid           REFERENCES units (id),
  entity_type     text           NOT NULL,
  entity_id       uuid           NOT NULL,
  kind            text           NOT NULL,
  module          text           NOT NULL,
  process_number  text,
  title           text           NOT NULL,
  subtitle        text,
  body            text           NOT NULL DEFAULT '',
  status_key      text,
  archived_at     timestamptz(6),
  occurred_on     date,
  units           uuid[]         NOT NULL DEFAULT '{}',
  own_user_ids    uuid[]         NOT NULL DEFAULT '{}',
  view_right      text,
  tsv             tsvector       NOT NULL DEFAULT ''::tsvector,
  indexed_at      timestamptz(6) NOT NULL DEFAULT now(),
  CONSTRAINT search_documents_record_key UNIQUE (entity_type, entity_id),
  CONSTRAINT search_documents_kind CHECK (kind IN ('task', 'file', 'employee', 'account', 'hotel'))
);
CREATE INDEX search_documents_tsv_idx ON search_documents USING gin (tsv);
CREATE INDEX search_documents_title_trgm_idx ON search_documents USING gin (title gin_trgm_ops);
CREATE INDEX search_documents_number_trgm_idx ON search_documents USING gin (process_number gin_trgm_ops);
CREATE INDEX search_documents_units_idx ON search_documents USING gin (units);
CREATE INDEX search_documents_own_idx ON search_documents USING gin (own_user_ids);

ALTER TABLE tasks ADD COLUMN archived_at timestamptz(6);
CREATE INDEX tasks_archived_idx ON tasks (unit_id, archived_at DESC) WHERE archived_at IS NOT NULL;

-- Search (slice 2f; PLAT-37, PLAT-25): the rules on search_documents that hold whatever the service does.

-- German words by their stem and without accents (Müller = Muller, Duschen = Dusche); names and
-- numbers also as plain words.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_ts_config c JOIN pg_namespace n ON n.oid = c.cfgnamespace WHERE n.nspname = 'app' AND c.cfgname = 'de_unaccent') THEN
    CREATE TEXT SEARCH CONFIGURATION app.de_unaccent (COPY = german);
    ALTER TEXT SEARCH CONFIGURATION app.de_unaccent ALTER MAPPING FOR hword, hword_part, word WITH unaccent, german_stem;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_ts_config c JOIN pg_namespace n ON n.oid = c.cfgnamespace WHERE n.nspname = 'app' AND c.cfgname = 'simple_unaccent') THEN
    CREATE TEXT SEARCH CONFIGURATION app.simple_unaccent (COPY = simple);
    ALTER TEXT SEARCH CONFIGURATION app.simple_unaccent ALTER MAPPING FOR hword, hword_part, word WITH unaccent, simple;
  END IF;
END
$$;

-- The search vector of a row: number and title first, then the subtitle, then the body; German stems
-- and plain words. Written by trigger, so every writer gets the same.
CREATE OR REPLACE FUNCTION app.search_documents_vector() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  NEW.tsv :=
    setweight(to_tsvector('app.de_unaccent', coalesce(NEW.process_number, '') || ' ' || NEW.title), 'A') ||
    setweight(to_tsvector('app.simple_unaccent', coalesce(NEW.process_number, '') || ' ' || NEW.title), 'A') ||
    setweight(to_tsvector('app.de_unaccent', coalesce(NEW.subtitle, '')), 'B') ||
    setweight(to_tsvector('app.simple_unaccent', coalesce(NEW.subtitle, '')), 'B') ||
    setweight(to_tsvector('app.de_unaccent', NEW.body), 'C') ||
    setweight(to_tsvector('app.simple_unaccent', NEW.body), 'D');
  RETURN NEW;
END
$$;
DROP TRIGGER IF EXISTS search_documents_vector ON search_documents;
CREATE TRIGGER search_documents_vector BEFORE INSERT OR UPDATE ON search_documents
  FOR EACH ROW EXECUTE FUNCTION app.search_documents_vector();

-- A row is a copy for finding records, never the record. Everyone reads the group's rows and those of
-- their hotels (the service narrows further and checks every hit by its record's own rule); a group
-- row is written at group level, a hotel's in that hotel.
ALTER TABLE search_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE search_documents FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS search_documents_read ON search_documents;
CREATE POLICY search_documents_read ON search_documents FOR SELECT
  USING (unit_id IS NULL OR app.unit_in_scope(unit_id));
DROP POLICY IF EXISTS search_documents_write ON search_documents;
CREATE POLICY search_documents_write ON search_documents FOR ALL
  USING (CASE WHEN unit_id IS NULL THEN app.group_level() ELSE app.unit_in_scope(unit_id) END)
  WITH CHECK (CASE WHEN unit_id IS NULL THEN app.group_level() ELSE app.unit_in_scope(unit_id) END);

-- Today's closed tasks are archived: completed at their completion, cancelled at their last change.
SELECT set_config('app.scope', 'system', false);
UPDATE tasks SET archived_at = coalesce(completed_at, updated_at) WHERE status IN ('COMPLETED', 'CANCELLED') AND archived_at IS NULL;
SELECT set_config('app.scope', '', false);

-- ── The record-type checks, renewed (scripts/record-types-sql.ts) ──
ALTER TABLE audit.entries DROP CONSTRAINT IF EXISTS entries_entity_type_registered;
ALTER TABLE audit.entries ADD CONSTRAINT entries_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest'));
ALTER TABLE audit.entries DROP CONSTRAINT IF EXISTS entries_root_entity_type_registered;
ALTER TABLE audit.entries ADD CONSTRAINT entries_root_entity_type_registered CHECK (root_entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest'));
ALTER TABLE audit.sensitive_access DROP CONSTRAINT IF EXISTS sensitive_access_entity_type_registered;
ALTER TABLE audit.sensitive_access ADD CONSTRAINT sensitive_access_entity_type_registered CHECK (entity_type IS NULL OR entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest'));
ALTER TABLE process_numbers DROP CONSTRAINT IF EXISTS process_numbers_entity_type_registered;
ALTER TABLE process_numbers ADD CONSTRAINT process_numbers_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest'));
ALTER TABLE notifications DROP CONSTRAINT IF EXISTS notifications_entity_type_registered;
ALTER TABLE notifications ADD CONSTRAINT notifications_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest'));
ALTER TABLE reminders DROP CONSTRAINT IF EXISTS reminders_entity_type_registered;
ALTER TABLE reminders ADD CONSTRAINT reminders_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest'));
ALTER TABLE file_links DROP CONSTRAINT IF EXISTS file_links_entity_type_registered;
ALTER TABLE file_links ADD CONSTRAINT file_links_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest'));
ALTER TABLE upload_sessions DROP CONSTRAINT IF EXISTS upload_sessions_target_entity_type_registered;
ALTER TABLE upload_sessions ADD CONSTRAINT upload_sessions_target_entity_type_registered CHECK (target_entity_type IS NULL OR target_entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest'));
ALTER TABLE comments DROP CONSTRAINT IF EXISTS comments_entity_type_registered;
ALTER TABLE comments ADD CONSTRAINT comments_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest'));
ALTER TABLE acknowledgments DROP CONSTRAINT IF EXISTS acknowledgments_entity_type_registered;
ALTER TABLE acknowledgments ADD CONSTRAINT acknowledgments_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest'));
ALTER TABLE approval_requests DROP CONSTRAINT IF EXISTS approval_requests_entity_type_registered;
ALTER TABLE approval_requests ADD CONSTRAINT approval_requests_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest'));
ALTER TABLE search_documents DROP CONSTRAINT IF EXISTS search_documents_entity_type_registered;
ALTER TABLE search_documents ADD CONSTRAINT search_documents_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest'));
