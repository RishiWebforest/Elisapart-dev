-- Build step 5, part 1 (docs/plans/roster.md, approved 2 Dec 2026 with the explicit yes, decision 11): shift
-- models and the draft of a week. shift_models: the times of a value of the master list `shift-model` (a side
-- table like working_time_models; group-level like the list's values). roster_weeks: one hotel's week, Monday to
-- Sunday (OQ-12). shifts: the draft layer, read only by roster admins and, from part 3, department heads; the
-- published versions follow in part 2. Several shifts a day and overlaps are allowed (TIME-08): no constraint.
-- The record type RosterWeek (rule RT-2). Undo: drop shifts, roster_weeks, shift_models and the trigger
-- functions; the record-type checks as in 20261202140000_review_05_record_types.

-- ── shift_models (the times of a value of the list `shift-model`) ──
CREATE TABLE shift_models (
  value_id                   uuid           PRIMARY KEY REFERENCES master_values (id),
  start_time                 text           NOT NULL CONSTRAINT shift_models_start CHECK (start_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  end_time                   text           NOT NULL CONSTRAINT shift_models_end CHECK (end_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  ends_next_day              boolean        NOT NULL DEFAULT false,
  colour                     text           NOT NULL DEFAULT 'blue' CONSTRAINT shift_models_colour CHECK (colour IN ('blue', 'teal', 'green', 'violet', 'amber', 'rose', 'grey')),
  default_unit_department_id uuid           REFERENCES unit_departments (id),
  parameters                 jsonb          NOT NULL DEFAULT '{}'::jsonb,
  updated_at                 timestamptz(6) NOT NULL DEFAULT now(),
  updated_by_id              uuid           REFERENCES users (id),
  version                    integer        NOT NULL DEFAULT 1,
  CONSTRAINT shift_models_times CHECK (ends_next_day OR end_time > start_time)
);
REVOKE DELETE ON shift_models FROM elisapart_app;

-- ── roster_weeks ──
CREATE TABLE roster_weeks (
  id                      uuid           PRIMARY KEY,
  unit_id                 uuid           NOT NULL REFERENCES units (id),
  week_start              date           NOT NULL CONSTRAINT roster_weeks_monday CHECK (extract(isodow FROM week_start) = 1),
  latest_version_no       integer        NOT NULL DEFAULT 0 CONSTRAINT roster_weeks_version_no CHECK (latest_version_no >= 0),
  has_unpublished_changes boolean        NOT NULL DEFAULT false,
  created_at              timestamptz(6) NOT NULL DEFAULT now(),
  created_by_id           uuid           REFERENCES users (id),
  version                 integer        NOT NULL DEFAULT 1,
  CONSTRAINT roster_weeks_unit_week_key UNIQUE (unit_id, week_start)
);
REVOKE DELETE ON roster_weeks FROM elisapart_app;

-- ── shifts (the draft layer) ──
CREATE TABLE shifts (
  id                   uuid           PRIMARY KEY,
  unit_id              uuid           NOT NULL REFERENCES units (id),
  roster_week_id       uuid           NOT NULL REFERENCES roster_weeks (id),
  shift_key            uuid           NOT NULL,
  employee_id          uuid           NOT NULL REFERENCES employees (id),
  shift_date           date           NOT NULL,
  start_time           text           NOT NULL CONSTRAINT shifts_start CHECK (start_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  end_time             text           NOT NULL CONSTRAINT shifts_end CHECK (end_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  ends_next_day        boolean        NOT NULL DEFAULT false,
  planned_minutes      integer        NOT NULL CONSTRAINT shifts_minutes CHECK (planned_minutes BETWEEN 1 AND 1440),
  shift_model_value_id uuid           REFERENCES master_values (id),
  shift_model_name     text,
  unit_department_id   uuid           NOT NULL REFERENCES unit_departments (id),
  location_id          uuid           REFERENCES locations (id),
  location_text        text           CONSTRAINT shifts_location_text CHECK (location_text IS NULL OR length(location_text) <= 80),
  is_home_office       boolean        NOT NULL DEFAULT false,
  internal_note        text           CONSTRAINT shifts_note CHECK (internal_note IS NULL OR length(internal_note) <= 500),
  created_at           timestamptz(6) NOT NULL DEFAULT now(),
  created_by_id        uuid           REFERENCES users (id),
  updated_at           timestamptz(6) NOT NULL DEFAULT now(),
  updated_by_id        uuid           REFERENCES users (id),
  version              integer        NOT NULL DEFAULT 1,
  CONSTRAINT shifts_week_key_key UNIQUE (roster_week_id, shift_key),
  CONSTRAINT shifts_times CHECK (ends_next_day OR end_time > start_time)
);
CREATE INDEX shifts_unit_date_idx ON shifts (unit_id, shift_date);
CREATE INDEX shifts_employee_date_idx ON shifts (employee_id, shift_date);

-- A shift lies within its week and belongs to the week's hotel.
CREATE OR REPLACE FUNCTION app.shift_in_week() RETURNS trigger
  LANGUAGE plpgsql AS $$
DECLARE
  w roster_weeks%ROWTYPE;
BEGIN
  SELECT * INTO w FROM roster_weeks WHERE id = NEW.roster_week_id;
  IF w.unit_id IS DISTINCT FROM NEW.unit_id OR NEW.shift_date < w.week_start OR NEW.shift_date > w.week_start + 6 THEN
    RAISE EXCEPTION 'SHIFT_NOT_IN_WEEK' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
DROP TRIGGER IF EXISTS shifts_in_week ON shifts;
CREATE TRIGGER shifts_in_week BEFORE INSERT OR UPDATE OF roster_week_id, unit_id, shift_date ON shifts FOR EACH ROW EXECUTE FUNCTION app.shift_in_week();

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['roster_weeks', 'shifts'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I', t || '_scope', t);
    EXECUTE format('CREATE POLICY %I ON %I USING (app.unit_in_scope(unit_id)) WITH CHECK (app.unit_in_scope(unit_id))', t || '_scope', t);
  END LOOP;
END
$$;

-- ── The record type RosterWeek (rule RT-2): its history, later its messages and reminders ──
ALTER TABLE audit.entries DROP CONSTRAINT IF EXISTS entries_entity_type_registered;
ALTER TABLE audit.entries ADD CONSTRAINT entries_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView', 'LegalHold', 'RetentionCandidate', 'DataAccessRequest', 'ImportJob', 'ProblemReport', 'ErrorGroup', 'Processor', 'InterfaceConnection', 'BackupRun', 'RestoreTest', 'PersonnelDocument', 'FixedSubstitute', 'Representation', 'ReturnSummary', 'Location', 'LocationNote', 'RosterWeek')) NOT VALID;
ALTER TABLE audit.entries VALIDATE CONSTRAINT entries_entity_type_registered;
ALTER TABLE audit.entries DROP CONSTRAINT IF EXISTS entries_root_entity_type_registered;
ALTER TABLE audit.entries ADD CONSTRAINT entries_root_entity_type_registered CHECK (root_entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView', 'LegalHold', 'RetentionCandidate', 'DataAccessRequest', 'ImportJob', 'ProblemReport', 'ErrorGroup', 'Processor', 'InterfaceConnection', 'BackupRun', 'RestoreTest', 'PersonnelDocument', 'FixedSubstitute', 'Representation', 'ReturnSummary', 'Location', 'LocationNote', 'RosterWeek')) NOT VALID;
ALTER TABLE audit.entries VALIDATE CONSTRAINT entries_root_entity_type_registered;
ALTER TABLE audit.sensitive_access DROP CONSTRAINT IF EXISTS sensitive_access_entity_type_registered;
ALTER TABLE audit.sensitive_access ADD CONSTRAINT sensitive_access_entity_type_registered CHECK (entity_type IS NULL OR entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView', 'LegalHold', 'RetentionCandidate', 'DataAccessRequest', 'ImportJob', 'ProblemReport', 'ErrorGroup', 'Processor', 'InterfaceConnection', 'BackupRun', 'RestoreTest', 'PersonnelDocument', 'FixedSubstitute', 'Representation', 'ReturnSummary', 'Location', 'LocationNote', 'RosterWeek')) NOT VALID;
ALTER TABLE audit.sensitive_access VALIDATE CONSTRAINT sensitive_access_entity_type_registered;
ALTER TABLE process_numbers DROP CONSTRAINT IF EXISTS process_numbers_entity_type_registered;
ALTER TABLE process_numbers ADD CONSTRAINT process_numbers_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView', 'LegalHold', 'RetentionCandidate', 'DataAccessRequest', 'ImportJob', 'ProblemReport', 'ErrorGroup', 'Processor', 'InterfaceConnection', 'BackupRun', 'RestoreTest', 'PersonnelDocument', 'FixedSubstitute', 'Representation', 'ReturnSummary', 'Location', 'LocationNote', 'RosterWeek')) NOT VALID;
ALTER TABLE process_numbers VALIDATE CONSTRAINT process_numbers_entity_type_registered;
ALTER TABLE notifications DROP CONSTRAINT IF EXISTS notifications_entity_type_registered;
ALTER TABLE notifications ADD CONSTRAINT notifications_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView', 'LegalHold', 'RetentionCandidate', 'DataAccessRequest', 'ImportJob', 'ProblemReport', 'ErrorGroup', 'Processor', 'InterfaceConnection', 'BackupRun', 'RestoreTest', 'PersonnelDocument', 'FixedSubstitute', 'Representation', 'ReturnSummary', 'Location', 'LocationNote', 'RosterWeek')) NOT VALID;
ALTER TABLE notifications VALIDATE CONSTRAINT notifications_entity_type_registered;
ALTER TABLE reminders DROP CONSTRAINT IF EXISTS reminders_entity_type_registered;
ALTER TABLE reminders ADD CONSTRAINT reminders_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView', 'LegalHold', 'RetentionCandidate', 'DataAccessRequest', 'ImportJob', 'ProblemReport', 'ErrorGroup', 'Processor', 'InterfaceConnection', 'BackupRun', 'RestoreTest', 'PersonnelDocument', 'FixedSubstitute', 'Representation', 'ReturnSummary', 'Location', 'LocationNote', 'RosterWeek')) NOT VALID;
ALTER TABLE reminders VALIDATE CONSTRAINT reminders_entity_type_registered;
ALTER TABLE file_links DROP CONSTRAINT IF EXISTS file_links_entity_type_registered;
ALTER TABLE file_links ADD CONSTRAINT file_links_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView', 'LegalHold', 'RetentionCandidate', 'DataAccessRequest', 'ImportJob', 'ProblemReport', 'ErrorGroup', 'Processor', 'InterfaceConnection', 'BackupRun', 'RestoreTest', 'PersonnelDocument', 'FixedSubstitute', 'Representation', 'ReturnSummary', 'Location', 'LocationNote', 'RosterWeek')) NOT VALID;
ALTER TABLE file_links VALIDATE CONSTRAINT file_links_entity_type_registered;
ALTER TABLE upload_sessions DROP CONSTRAINT IF EXISTS upload_sessions_target_entity_type_registered;
ALTER TABLE upload_sessions ADD CONSTRAINT upload_sessions_target_entity_type_registered CHECK (target_entity_type IS NULL OR target_entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView', 'LegalHold', 'RetentionCandidate', 'DataAccessRequest', 'ImportJob', 'ProblemReport', 'ErrorGroup', 'Processor', 'InterfaceConnection', 'BackupRun', 'RestoreTest', 'PersonnelDocument', 'FixedSubstitute', 'Representation', 'ReturnSummary', 'Location', 'LocationNote', 'RosterWeek')) NOT VALID;
ALTER TABLE upload_sessions VALIDATE CONSTRAINT upload_sessions_target_entity_type_registered;
ALTER TABLE comments DROP CONSTRAINT IF EXISTS comments_entity_type_registered;
ALTER TABLE comments ADD CONSTRAINT comments_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView', 'LegalHold', 'RetentionCandidate', 'DataAccessRequest', 'ImportJob', 'ProblemReport', 'ErrorGroup', 'Processor', 'InterfaceConnection', 'BackupRun', 'RestoreTest', 'PersonnelDocument', 'FixedSubstitute', 'Representation', 'ReturnSummary', 'Location', 'LocationNote', 'RosterWeek')) NOT VALID;
ALTER TABLE comments VALIDATE CONSTRAINT comments_entity_type_registered;
ALTER TABLE acknowledgments DROP CONSTRAINT IF EXISTS acknowledgments_entity_type_registered;
ALTER TABLE acknowledgments ADD CONSTRAINT acknowledgments_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView', 'LegalHold', 'RetentionCandidate', 'DataAccessRequest', 'ImportJob', 'ProblemReport', 'ErrorGroup', 'Processor', 'InterfaceConnection', 'BackupRun', 'RestoreTest', 'PersonnelDocument', 'FixedSubstitute', 'Representation', 'ReturnSummary', 'Location', 'LocationNote', 'RosterWeek')) NOT VALID;
ALTER TABLE acknowledgments VALIDATE CONSTRAINT acknowledgments_entity_type_registered;
ALTER TABLE approval_requests DROP CONSTRAINT IF EXISTS approval_requests_entity_type_registered;
ALTER TABLE approval_requests ADD CONSTRAINT approval_requests_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView', 'LegalHold', 'RetentionCandidate', 'DataAccessRequest', 'ImportJob', 'ProblemReport', 'ErrorGroup', 'Processor', 'InterfaceConnection', 'BackupRun', 'RestoreTest', 'PersonnelDocument', 'FixedSubstitute', 'Representation', 'ReturnSummary', 'Location', 'LocationNote', 'RosterWeek')) NOT VALID;
ALTER TABLE approval_requests VALIDATE CONSTRAINT approval_requests_entity_type_registered;
ALTER TABLE search_documents DROP CONSTRAINT IF EXISTS search_documents_entity_type_registered;
ALTER TABLE search_documents ADD CONSTRAINT search_documents_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView', 'LegalHold', 'RetentionCandidate', 'DataAccessRequest', 'ImportJob', 'ProblemReport', 'ErrorGroup', 'Processor', 'InterfaceConnection', 'BackupRun', 'RestoreTest', 'PersonnelDocument', 'FixedSubstitute', 'Representation', 'ReturnSummary', 'Location', 'LocationNote', 'RosterWeek')) NOT VALID;
ALTER TABLE search_documents VALIDATE CONSTRAINT search_documents_entity_type_registered;
ALTER TABLE retention_candidates DROP CONSTRAINT IF EXISTS retention_candidates_entity_type_registered;
ALTER TABLE retention_candidates ADD CONSTRAINT retention_candidates_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView', 'LegalHold', 'RetentionCandidate', 'DataAccessRequest', 'ImportJob', 'ProblemReport', 'ErrorGroup', 'Processor', 'InterfaceConnection', 'BackupRun', 'RestoreTest', 'PersonnelDocument', 'FixedSubstitute', 'Representation', 'ReturnSummary', 'Location', 'LocationNote', 'RosterWeek')) NOT VALID;
ALTER TABLE retention_candidates VALIDATE CONSTRAINT retention_candidates_entity_type_registered;
ALTER TABLE representation_items DROP CONSTRAINT IF EXISTS representation_items_entity_type_registered;
ALTER TABLE representation_items ADD CONSTRAINT representation_items_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView', 'LegalHold', 'RetentionCandidate', 'DataAccessRequest', 'ImportJob', 'ProblemReport', 'ErrorGroup', 'Processor', 'InterfaceConnection', 'BackupRun', 'RestoreTest', 'PersonnelDocument', 'FixedSubstitute', 'Representation', 'ReturnSummary', 'Location', 'LocationNote', 'RosterWeek')) NOT VALID;
ALTER TABLE representation_items VALIDATE CONSTRAINT representation_items_entity_type_registered;
ALTER TABLE representations DROP CONSTRAINT IF EXISTS representations_source_type_registered;
ALTER TABLE representations ADD CONSTRAINT representations_source_type_registered CHECK (source_type IS NULL OR source_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView', 'LegalHold', 'RetentionCandidate', 'DataAccessRequest', 'ImportJob', 'ProblemReport', 'ErrorGroup', 'Processor', 'InterfaceConnection', 'BackupRun', 'RestoreTest', 'PersonnelDocument', 'FixedSubstitute', 'Representation', 'ReturnSummary', 'Location', 'LocationNote', 'RosterWeek')) NOT VALID;
ALTER TABLE representations VALIDATE CONSTRAINT representations_source_type_registered;
ALTER TABLE tasks DROP CONSTRAINT IF EXISTS tasks_source_entity_type_registered;
ALTER TABLE tasks ADD CONSTRAINT tasks_source_entity_type_registered CHECK (source_entity_type IS NULL OR source_entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView', 'LegalHold', 'RetentionCandidate', 'DataAccessRequest', 'ImportJob', 'ProblemReport', 'ErrorGroup', 'Processor', 'InterfaceConnection', 'BackupRun', 'RestoreTest', 'PersonnelDocument', 'FixedSubstitute', 'Representation', 'ReturnSummary', 'Location', 'LocationNote', 'RosterWeek')) NOT VALID;
ALTER TABLE tasks VALIDATE CONSTRAINT tasks_source_entity_type_registered;
ALTER TABLE import_rows DROP CONSTRAINT IF EXISTS import_rows_target_entity_type_registered;
ALTER TABLE import_rows ADD CONSTRAINT import_rows_target_entity_type_registered CHECK (target_entity_type IS NULL OR target_entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView', 'LegalHold', 'RetentionCandidate', 'DataAccessRequest', 'ImportJob', 'ProblemReport', 'ErrorGroup', 'Processor', 'InterfaceConnection', 'BackupRun', 'RestoreTest', 'PersonnelDocument', 'FixedSubstitute', 'Representation', 'ReturnSummary', 'Location', 'LocationNote', 'RosterWeek')) NOT VALID;
ALTER TABLE import_rows VALIDATE CONSTRAINT import_rows_target_entity_type_registered;
