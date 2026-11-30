-- Slice 2g part 3 (docs/plans/shared-services-2g.md, approved 30 Nov 2026): imports and "report a problem".
-- import_jobs: one import from a CSV file, central or a hotel's, with its type, options, effective date
-- (when the type needs one), source note, the file in the file store, its state and counts (decisions D-8,
-- D-9). import_rows: each row with its raw and parsed values, its state and messages, and what it made;
-- removed with the file after imports.keepDays, the job stays. master_values.import_job_id: the import a
-- value came from. problem_reports: a report with its own reference, the area, page and time on the device,
-- the description, the error page's reference, the screenshot in the file store, the device details; its
-- reporter and system administration see it (D-10, D-11). The record-type checks are renewed for ImportJob
-- and ProblemReport (explicit yes of 30 Nov 2026).
-- Undo: drop problem_reports, import_rows, import_jobs (after master_values.import_job_id) and the enums
-- problem_report_state, import_row_state, import_state; renew the record-type checks with the list before.

CREATE TYPE import_state AS ENUM ('UPLOADED', 'VALIDATING', 'VALIDATED', 'IMPORTING', 'IMPORTED', 'FAILED', 'CANCELLED');
CREATE TYPE import_row_state AS ENUM ('VALID', 'ERROR', 'SKIPPED', 'IMPORTED');
CREATE TYPE problem_report_state AS ENUM ('OPEN', 'IN_PROGRESS', 'COMPLETED');

CREATE TABLE import_jobs (
  id              uuid           PRIMARY KEY,
  unit_id         uuid           REFERENCES units (id),
  import_type     text           NOT NULL CONSTRAINT import_jobs_type_format CHECK (import_type ~ '^[a-z][a-z0-9-]*$'),
  options         jsonb          NOT NULL DEFAULT '{}',
  effective_date  date,
  source_note     text           NOT NULL CONSTRAINT import_jobs_source_note CHECK (char_length(btrim(source_note)) BETWEEN 1 AND 300),
  file_name       text           NOT NULL,
  size_bytes      integer        NOT NULL CONSTRAINT import_jobs_size CHECK (size_bytes >= 0),
  storage_key     text,
  state           import_state   NOT NULL DEFAULT 'UPLOADED',
  row_count       integer        NOT NULL DEFAULT 0,
  valid_count     integer        NOT NULL DEFAULT 0,
  error_count     integer        NOT NULL DEFAULT 0,
  skipped_count   integer        NOT NULL DEFAULT 0,
  imported_count  integer        NOT NULL DEFAULT 0,
  error           text,
  created_by_id   uuid           NOT NULL REFERENCES users (id),
  created_at      timestamptz(6) NOT NULL DEFAULT now(),
  validated_at    timestamptz(6),
  imported_at     timestamptz(6),
  rows_removed_at timestamptz(6),
  version         integer        NOT NULL DEFAULT 1
);
CREATE INDEX import_jobs_created_idx ON import_jobs (created_at DESC);
REVOKE DELETE ON import_jobs FROM elisapart_app;

CREATE TABLE import_rows (
  id                 uuid             PRIMARY KEY,
  import_job_id      uuid             NOT NULL REFERENCES import_jobs (id),
  unit_id            uuid             REFERENCES units (id),
  row_no             integer          NOT NULL,
  raw                jsonb            NOT NULL,
  parsed             jsonb,
  state              import_row_state NOT NULL,
  errors             jsonb            NOT NULL DEFAULT '[]',
  target_entity_type text,
  target_entity_id   uuid,
  CONSTRAINT import_rows_job_row_key UNIQUE (import_job_id, row_no)
);

ALTER TABLE master_values ADD COLUMN import_job_id uuid REFERENCES import_jobs (id);

CREATE TABLE problem_reports (
  id                      uuid                 PRIMARY KEY,
  reference               text                 NOT NULL CONSTRAINT problem_reports_reference_key UNIQUE,
  unit_id                 uuid                 REFERENCES units (id),
  reporter_user_id        uuid                 NOT NULL REFERENCES users (id),
  area                    text                 NOT NULL,
  page                    text                 NOT NULL,
  client_occurred_at      timestamptz(6)       NOT NULL,
  description             text                 NOT NULL CONSTRAINT problem_reports_description CHECK (char_length(btrim(description)) BETWEEN 10 AND 2000),
  error_reference         text,
  screenshot_key          text,
  screenshot_type         text,
  screenshot_bytes        integer,
  client_context          jsonb                NOT NULL DEFAULT '{}',
  state                   problem_report_state NOT NULL DEFAULT 'OPEN',
  assignee_user_id        uuid                 REFERENCES users (id),
  forwarded_to_support_at timestamptz(6),
  created_at              timestamptz(6)       NOT NULL DEFAULT now(),
  version                 integer              NOT NULL DEFAULT 1,
  CONSTRAINT problem_reports_screenshot CHECK ((screenshot_key IS NULL) = (screenshot_type IS NULL))
);
CREATE INDEX problem_reports_state_idx ON problem_reports (state, created_at DESC);
REVOKE DELETE ON problem_reports FROM elisapart_app;

-- Imports and problem reports (slice 2g part 3; PLAT-76, PLAT-59): the rules that hold whatever the
-- services do. An import job and its rows belong to the group (no hotel: central list values) or to a
-- hotel, read and written as master values are: group rows at group level, a hotel's in that hotel. A
-- problem report is its reporter's and system administration's (group level).
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['import_jobs', 'import_rows'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I', t || '_scope', t);
    EXECUTE format(
      'CREATE POLICY %I ON %I USING (CASE WHEN unit_id IS NULL THEN app.group_level() ELSE app.unit_in_scope(unit_id) END) '
      'WITH CHECK (CASE WHEN unit_id IS NULL THEN app.group_level() ELSE app.unit_in_scope(unit_id) END)',
      t || '_scope', t);
  END LOOP;
END
$$;

ALTER TABLE problem_reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE problem_reports FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS problem_reports_person ON problem_reports;
CREATE POLICY problem_reports_person ON problem_reports
  USING (app.is_me(reporter_user_id) OR app.group_level())
  WITH CHECK (app.is_me(reporter_user_id) OR app.group_level());

-- ── The record-type checks, renewed (scripts/record-types-sql.ts) ──
ALTER TABLE audit.entries DROP CONSTRAINT IF EXISTS entries_entity_type_registered;
ALTER TABLE audit.entries ADD CONSTRAINT entries_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView', 'LegalHold', 'RetentionCandidate', 'DataAccessRequest', 'ImportJob', 'ProblemReport'));
ALTER TABLE audit.entries DROP CONSTRAINT IF EXISTS entries_root_entity_type_registered;
ALTER TABLE audit.entries ADD CONSTRAINT entries_root_entity_type_registered CHECK (root_entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView', 'LegalHold', 'RetentionCandidate', 'DataAccessRequest', 'ImportJob', 'ProblemReport'));
ALTER TABLE audit.sensitive_access DROP CONSTRAINT IF EXISTS sensitive_access_entity_type_registered;
ALTER TABLE audit.sensitive_access ADD CONSTRAINT sensitive_access_entity_type_registered CHECK (entity_type IS NULL OR entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView', 'LegalHold', 'RetentionCandidate', 'DataAccessRequest', 'ImportJob', 'ProblemReport'));
ALTER TABLE process_numbers DROP CONSTRAINT IF EXISTS process_numbers_entity_type_registered;
ALTER TABLE process_numbers ADD CONSTRAINT process_numbers_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView', 'LegalHold', 'RetentionCandidate', 'DataAccessRequest', 'ImportJob', 'ProblemReport'));
ALTER TABLE notifications DROP CONSTRAINT IF EXISTS notifications_entity_type_registered;
ALTER TABLE notifications ADD CONSTRAINT notifications_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView', 'LegalHold', 'RetentionCandidate', 'DataAccessRequest', 'ImportJob', 'ProblemReport'));
ALTER TABLE reminders DROP CONSTRAINT IF EXISTS reminders_entity_type_registered;
ALTER TABLE reminders ADD CONSTRAINT reminders_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView', 'LegalHold', 'RetentionCandidate', 'DataAccessRequest', 'ImportJob', 'ProblemReport'));
ALTER TABLE file_links DROP CONSTRAINT IF EXISTS file_links_entity_type_registered;
ALTER TABLE file_links ADD CONSTRAINT file_links_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView', 'LegalHold', 'RetentionCandidate', 'DataAccessRequest', 'ImportJob', 'ProblemReport'));
ALTER TABLE upload_sessions DROP CONSTRAINT IF EXISTS upload_sessions_target_entity_type_registered;
ALTER TABLE upload_sessions ADD CONSTRAINT upload_sessions_target_entity_type_registered CHECK (target_entity_type IS NULL OR target_entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView', 'LegalHold', 'RetentionCandidate', 'DataAccessRequest', 'ImportJob', 'ProblemReport'));
ALTER TABLE comments DROP CONSTRAINT IF EXISTS comments_entity_type_registered;
ALTER TABLE comments ADD CONSTRAINT comments_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView', 'LegalHold', 'RetentionCandidate', 'DataAccessRequest', 'ImportJob', 'ProblemReport'));
ALTER TABLE acknowledgments DROP CONSTRAINT IF EXISTS acknowledgments_entity_type_registered;
ALTER TABLE acknowledgments ADD CONSTRAINT acknowledgments_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView', 'LegalHold', 'RetentionCandidate', 'DataAccessRequest', 'ImportJob', 'ProblemReport'));
ALTER TABLE approval_requests DROP CONSTRAINT IF EXISTS approval_requests_entity_type_registered;
ALTER TABLE approval_requests ADD CONSTRAINT approval_requests_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView', 'LegalHold', 'RetentionCandidate', 'DataAccessRequest', 'ImportJob', 'ProblemReport'));
ALTER TABLE search_documents DROP CONSTRAINT IF EXISTS search_documents_entity_type_registered;
ALTER TABLE search_documents ADD CONSTRAINT search_documents_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView', 'LegalHold', 'RetentionCandidate', 'DataAccessRequest', 'ImportJob', 'ProblemReport'));
ALTER TABLE retention_candidates DROP CONSTRAINT IF EXISTS retention_candidates_entity_type_registered;
ALTER TABLE retention_candidates ADD CONSTRAINT retention_candidates_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView', 'LegalHold', 'RetentionCandidate', 'DataAccessRequest', 'ImportJob', 'ProblemReport'));
