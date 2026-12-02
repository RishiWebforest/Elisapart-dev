-- Build step 5, part 2 (docs/plans/roster.md, decision 11): publication and confirmation. roster_versions: one
-- published version of a week (TIME-03), with time, publisher and the deadline rule used; published_shifts: the
-- whole week as published in that version (append-only; the employees read only the latest, TIME-02);
-- shift_changes: what changed for a person against the previous version, whether it needs confirmation (TIME-06)
-- and its deadline (TIME-07). The record type ShiftChange (its messages and reminders). One column on
-- working_time_models: the weekly development budget (TIME-55, decision 4). Undo: drop the three tables, the
-- trigger functions and the column; the record-type checks as in 20261203140000_roster_draft.

-- ── roster_versions ──
CREATE TABLE roster_versions (
  id              uuid           PRIMARY KEY,
  unit_id         uuid           NOT NULL REFERENCES units (id),
  roster_week_id  uuid           NOT NULL REFERENCES roster_weeks (id),
  version_no      integer        NOT NULL CONSTRAINT roster_versions_no CHECK (version_no >= 1),
  publication_id  uuid           NOT NULL,
  published_at    timestamptz(6) NOT NULL DEFAULT now(),
  published_by_id uuid           NOT NULL REFERENCES users (id),
  deadline_mode   text           NOT NULL CONSTRAINT roster_versions_mode CHECK (deadline_mode IN ('BEFORE_SHIFT_START', 'HOURS_BEFORE_SHIFT')),
  deadline_hours  integer        CONSTRAINT roster_versions_hours CHECK (deadline_hours IS NULL OR deadline_hours BETWEEN 1 AND 336),
  shift_count     integer        NOT NULL DEFAULT 0,
  change_count    integer        NOT NULL DEFAULT 0,
  ack_required_count integer     NOT NULL DEFAULT 0,
  CONSTRAINT roster_versions_week_no_key UNIQUE (roster_week_id, version_no),
  CONSTRAINT roster_versions_publication_week_key UNIQUE (publication_id, roster_week_id),
  CONSTRAINT roster_versions_hours_mode CHECK ((deadline_mode = 'HOURS_BEFORE_SHIFT') = (deadline_hours IS NOT NULL))
);
CREATE INDEX roster_versions_unit_idx ON roster_versions (unit_id, published_at);

-- A version follows the week's latest one and belongs to the week's hotel.
CREATE OR REPLACE FUNCTION app.roster_version_next() RETURNS trigger
  LANGUAGE plpgsql AS $$
DECLARE
  w roster_weeks%ROWTYPE;
BEGIN
  SELECT * INTO w FROM roster_weeks WHERE id = NEW.roster_week_id;
  IF w.unit_id IS DISTINCT FROM NEW.unit_id OR NEW.version_no <> w.latest_version_no + 1 THEN
    RAISE EXCEPTION 'ROSTER_VERSION_NOT_NEXT' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
DROP TRIGGER IF EXISTS roster_versions_next ON roster_versions;
CREATE TRIGGER roster_versions_next BEFORE INSERT ON roster_versions FOR EACH ROW EXECUTE FUNCTION app.roster_version_next();
REVOKE UPDATE, DELETE ON roster_versions FROM elisapart_app;

-- ── published_shifts (the whole week of a version) ──
CREATE TABLE published_shifts (
  id                   uuid           PRIMARY KEY,
  unit_id              uuid           NOT NULL REFERENCES units (id),
  roster_version_id    uuid           NOT NULL REFERENCES roster_versions (id),
  shift_key            uuid           NOT NULL,
  employee_id          uuid           NOT NULL REFERENCES employees (id),
  shift_date           date           NOT NULL,
  start_time           text           NOT NULL CONSTRAINT published_shifts_start CHECK (start_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  end_time             text           NOT NULL CONSTRAINT published_shifts_end CHECK (end_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  ends_next_day        boolean        NOT NULL DEFAULT false,
  planned_minutes      integer        NOT NULL,
  planned_start_at     timestamptz(6) NOT NULL,
  planned_end_at       timestamptz(6) NOT NULL,
  shift_model_value_id uuid           REFERENCES master_values (id),
  shift_model_name     text,
  colour               text,
  unit_department_id   uuid           NOT NULL REFERENCES unit_departments (id),
  location_id          uuid           REFERENCES locations (id),
  location_text        text,
  is_home_office       boolean        NOT NULL DEFAULT false,
  internal_note        text,
  CONSTRAINT published_shifts_version_key_key UNIQUE (roster_version_id, shift_key),
  CONSTRAINT published_shifts_times CHECK (planned_end_at > planned_start_at)
);
CREATE INDEX published_shifts_employee_date_idx ON published_shifts (employee_id, shift_date);
REVOKE UPDATE, DELETE ON published_shifts FROM elisapart_app;

-- ── shift_changes (a person's change against the previous version) ──
CREATE TABLE shift_changes (
  id                          uuid           PRIMARY KEY,
  unit_id                     uuid           NOT NULL REFERENCES units (id),
  roster_week_id              uuid           NOT NULL REFERENCES roster_weeks (id),
  roster_version_id           uuid           NOT NULL REFERENCES roster_versions (id),
  shift_key                   uuid           NOT NULL,
  employee_id                 uuid           NOT NULL REFERENCES employees (id),
  kind                        text           NOT NULL CONSTRAINT shift_changes_kind CHECK (kind IN ('ADDED', 'CHANGED', 'REMOVED')),
  previous_published_shift_id uuid           REFERENCES published_shifts (id),
  new_published_shift_id      uuid           REFERENCES published_shifts (id),
  changed_fields              text[]         NOT NULL DEFAULT '{}',
  requires_acknowledgment     boolean        NOT NULL,
  deadline_at                 timestamptz(6),
  reminder_at                 timestamptz(6),
  acknowledged_at             timestamptz(6),
  acknowledged_after_deadline boolean        NOT NULL DEFAULT false,
  deadline_expired_at         timestamptz(6),
  superseded_by_id            uuid           REFERENCES shift_changes (id),
  created_at                  timestamptz(6) NOT NULL DEFAULT now(),
  version                     integer        NOT NULL DEFAULT 1,
  CONSTRAINT shift_changes_sides CHECK (
    (kind = 'ADDED' AND previous_published_shift_id IS NULL AND new_published_shift_id IS NOT NULL) OR
    (kind = 'REMOVED' AND previous_published_shift_id IS NOT NULL AND new_published_shift_id IS NULL) OR
    (kind = 'CHANGED' AND previous_published_shift_id IS NOT NULL AND new_published_shift_id IS NOT NULL)),
  CONSTRAINT shift_changes_deadline CHECK (NOT requires_acknowledgment OR deadline_at IS NOT NULL),
  CONSTRAINT shift_changes_ack CHECK (acknowledged_at IS NULL OR requires_acknowledgment)
);
CREATE INDEX shift_changes_employee_idx ON shift_changes (employee_id, created_at);
CREATE INDEX shift_changes_week_idx ON shift_changes (roster_week_id, shift_key);
CREATE INDEX shift_changes_open_idx ON shift_changes (unit_id, deadline_at) WHERE requires_acknowledgment AND acknowledged_at IS NULL AND superseded_by_id IS NULL;

-- After it is written, only the confirmation, the expiry mark and the replacement change; each once.
CREATE OR REPLACE FUNCTION app.shift_change_update() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.id, NEW.unit_id, NEW.roster_week_id, NEW.roster_version_id, NEW.shift_key, NEW.employee_id, NEW.kind,
      NEW.previous_published_shift_id, NEW.new_published_shift_id, NEW.changed_fields, NEW.requires_acknowledgment,
      NEW.deadline_at, NEW.reminder_at, NEW.created_at)
     IS DISTINCT FROM
     (OLD.id, OLD.unit_id, OLD.roster_week_id, OLD.roster_version_id, OLD.shift_key, OLD.employee_id, OLD.kind,
      OLD.previous_published_shift_id, OLD.new_published_shift_id, OLD.changed_fields, OLD.requires_acknowledgment,
      OLD.deadline_at, OLD.reminder_at, OLD.created_at)
     OR (OLD.acknowledged_at IS NOT NULL AND NEW.acknowledged_at IS DISTINCT FROM OLD.acknowledged_at)
     OR (OLD.superseded_by_id IS NOT NULL AND NEW.superseded_by_id IS DISTINCT FROM OLD.superseded_by_id)
     OR (OLD.deadline_expired_at IS NOT NULL AND NEW.deadline_expired_at IS DISTINCT FROM OLD.deadline_expired_at) THEN
    RAISE EXCEPTION 'SHIFT_CHANGE_FIXED' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
DROP TRIGGER IF EXISTS shift_changes_fixed ON shift_changes;
CREATE TRIGGER shift_changes_fixed BEFORE UPDATE ON shift_changes FOR EACH ROW EXECUTE FUNCTION app.shift_change_update();
REVOKE DELETE ON shift_changes FROM elisapart_app;

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['roster_versions', 'published_shifts', 'shift_changes'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I', t || '_scope', t);
    EXECUTE format('CREATE POLICY %I ON %I USING (app.unit_in_scope(unit_id)) WITH CHECK (app.unit_in_scope(unit_id))', t || '_scope', t);
  END LOOP;
END
$$;

-- ── The weekly development budget of a working-time model (TIME-55, decision 4) ──
ALTER TABLE working_time_models ADD COLUMN development_budget_minutes integer
  CONSTRAINT working_time_models_budget CHECK (development_budget_minutes IS NULL OR development_budget_minutes BETWEEN 0 AND 1200);

-- ── The record type ShiftChange (rule RT-2): its messages and reminders ──
ALTER TABLE audit.entries DROP CONSTRAINT IF EXISTS entries_entity_type_registered;
ALTER TABLE audit.entries ADD CONSTRAINT entries_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView', 'LegalHold', 'RetentionCandidate', 'DataAccessRequest', 'ImportJob', 'ProblemReport', 'ErrorGroup', 'Processor', 'InterfaceConnection', 'BackupRun', 'RestoreTest', 'PersonnelDocument', 'FixedSubstitute', 'Representation', 'ReturnSummary', 'Location', 'LocationNote', 'RosterWeek', 'ShiftChange')) NOT VALID;
ALTER TABLE audit.entries VALIDATE CONSTRAINT entries_entity_type_registered;
ALTER TABLE audit.entries DROP CONSTRAINT IF EXISTS entries_root_entity_type_registered;
ALTER TABLE audit.entries ADD CONSTRAINT entries_root_entity_type_registered CHECK (root_entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView', 'LegalHold', 'RetentionCandidate', 'DataAccessRequest', 'ImportJob', 'ProblemReport', 'ErrorGroup', 'Processor', 'InterfaceConnection', 'BackupRun', 'RestoreTest', 'PersonnelDocument', 'FixedSubstitute', 'Representation', 'ReturnSummary', 'Location', 'LocationNote', 'RosterWeek', 'ShiftChange')) NOT VALID;
ALTER TABLE audit.entries VALIDATE CONSTRAINT entries_root_entity_type_registered;
ALTER TABLE audit.sensitive_access DROP CONSTRAINT IF EXISTS sensitive_access_entity_type_registered;
ALTER TABLE audit.sensitive_access ADD CONSTRAINT sensitive_access_entity_type_registered CHECK (entity_type IS NULL OR entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView', 'LegalHold', 'RetentionCandidate', 'DataAccessRequest', 'ImportJob', 'ProblemReport', 'ErrorGroup', 'Processor', 'InterfaceConnection', 'BackupRun', 'RestoreTest', 'PersonnelDocument', 'FixedSubstitute', 'Representation', 'ReturnSummary', 'Location', 'LocationNote', 'RosterWeek', 'ShiftChange')) NOT VALID;
ALTER TABLE audit.sensitive_access VALIDATE CONSTRAINT sensitive_access_entity_type_registered;
ALTER TABLE process_numbers DROP CONSTRAINT IF EXISTS process_numbers_entity_type_registered;
ALTER TABLE process_numbers ADD CONSTRAINT process_numbers_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView', 'LegalHold', 'RetentionCandidate', 'DataAccessRequest', 'ImportJob', 'ProblemReport', 'ErrorGroup', 'Processor', 'InterfaceConnection', 'BackupRun', 'RestoreTest', 'PersonnelDocument', 'FixedSubstitute', 'Representation', 'ReturnSummary', 'Location', 'LocationNote', 'RosterWeek', 'ShiftChange')) NOT VALID;
ALTER TABLE process_numbers VALIDATE CONSTRAINT process_numbers_entity_type_registered;
ALTER TABLE notifications DROP CONSTRAINT IF EXISTS notifications_entity_type_registered;
ALTER TABLE notifications ADD CONSTRAINT notifications_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView', 'LegalHold', 'RetentionCandidate', 'DataAccessRequest', 'ImportJob', 'ProblemReport', 'ErrorGroup', 'Processor', 'InterfaceConnection', 'BackupRun', 'RestoreTest', 'PersonnelDocument', 'FixedSubstitute', 'Representation', 'ReturnSummary', 'Location', 'LocationNote', 'RosterWeek', 'ShiftChange')) NOT VALID;
ALTER TABLE notifications VALIDATE CONSTRAINT notifications_entity_type_registered;
ALTER TABLE reminders DROP CONSTRAINT IF EXISTS reminders_entity_type_registered;
ALTER TABLE reminders ADD CONSTRAINT reminders_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView', 'LegalHold', 'RetentionCandidate', 'DataAccessRequest', 'ImportJob', 'ProblemReport', 'ErrorGroup', 'Processor', 'InterfaceConnection', 'BackupRun', 'RestoreTest', 'PersonnelDocument', 'FixedSubstitute', 'Representation', 'ReturnSummary', 'Location', 'LocationNote', 'RosterWeek', 'ShiftChange')) NOT VALID;
ALTER TABLE reminders VALIDATE CONSTRAINT reminders_entity_type_registered;
ALTER TABLE file_links DROP CONSTRAINT IF EXISTS file_links_entity_type_registered;
ALTER TABLE file_links ADD CONSTRAINT file_links_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView', 'LegalHold', 'RetentionCandidate', 'DataAccessRequest', 'ImportJob', 'ProblemReport', 'ErrorGroup', 'Processor', 'InterfaceConnection', 'BackupRun', 'RestoreTest', 'PersonnelDocument', 'FixedSubstitute', 'Representation', 'ReturnSummary', 'Location', 'LocationNote', 'RosterWeek', 'ShiftChange')) NOT VALID;
ALTER TABLE file_links VALIDATE CONSTRAINT file_links_entity_type_registered;
ALTER TABLE upload_sessions DROP CONSTRAINT IF EXISTS upload_sessions_target_entity_type_registered;
ALTER TABLE upload_sessions ADD CONSTRAINT upload_sessions_target_entity_type_registered CHECK (target_entity_type IS NULL OR target_entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView', 'LegalHold', 'RetentionCandidate', 'DataAccessRequest', 'ImportJob', 'ProblemReport', 'ErrorGroup', 'Processor', 'InterfaceConnection', 'BackupRun', 'RestoreTest', 'PersonnelDocument', 'FixedSubstitute', 'Representation', 'ReturnSummary', 'Location', 'LocationNote', 'RosterWeek', 'ShiftChange')) NOT VALID;
ALTER TABLE upload_sessions VALIDATE CONSTRAINT upload_sessions_target_entity_type_registered;
ALTER TABLE comments DROP CONSTRAINT IF EXISTS comments_entity_type_registered;
ALTER TABLE comments ADD CONSTRAINT comments_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView', 'LegalHold', 'RetentionCandidate', 'DataAccessRequest', 'ImportJob', 'ProblemReport', 'ErrorGroup', 'Processor', 'InterfaceConnection', 'BackupRun', 'RestoreTest', 'PersonnelDocument', 'FixedSubstitute', 'Representation', 'ReturnSummary', 'Location', 'LocationNote', 'RosterWeek', 'ShiftChange')) NOT VALID;
ALTER TABLE comments VALIDATE CONSTRAINT comments_entity_type_registered;
ALTER TABLE acknowledgments DROP CONSTRAINT IF EXISTS acknowledgments_entity_type_registered;
ALTER TABLE acknowledgments ADD CONSTRAINT acknowledgments_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView', 'LegalHold', 'RetentionCandidate', 'DataAccessRequest', 'ImportJob', 'ProblemReport', 'ErrorGroup', 'Processor', 'InterfaceConnection', 'BackupRun', 'RestoreTest', 'PersonnelDocument', 'FixedSubstitute', 'Representation', 'ReturnSummary', 'Location', 'LocationNote', 'RosterWeek', 'ShiftChange')) NOT VALID;
ALTER TABLE acknowledgments VALIDATE CONSTRAINT acknowledgments_entity_type_registered;
ALTER TABLE approval_requests DROP CONSTRAINT IF EXISTS approval_requests_entity_type_registered;
ALTER TABLE approval_requests ADD CONSTRAINT approval_requests_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView', 'LegalHold', 'RetentionCandidate', 'DataAccessRequest', 'ImportJob', 'ProblemReport', 'ErrorGroup', 'Processor', 'InterfaceConnection', 'BackupRun', 'RestoreTest', 'PersonnelDocument', 'FixedSubstitute', 'Representation', 'ReturnSummary', 'Location', 'LocationNote', 'RosterWeek', 'ShiftChange')) NOT VALID;
ALTER TABLE approval_requests VALIDATE CONSTRAINT approval_requests_entity_type_registered;
ALTER TABLE search_documents DROP CONSTRAINT IF EXISTS search_documents_entity_type_registered;
ALTER TABLE search_documents ADD CONSTRAINT search_documents_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView', 'LegalHold', 'RetentionCandidate', 'DataAccessRequest', 'ImportJob', 'ProblemReport', 'ErrorGroup', 'Processor', 'InterfaceConnection', 'BackupRun', 'RestoreTest', 'PersonnelDocument', 'FixedSubstitute', 'Representation', 'ReturnSummary', 'Location', 'LocationNote', 'RosterWeek', 'ShiftChange')) NOT VALID;
ALTER TABLE search_documents VALIDATE CONSTRAINT search_documents_entity_type_registered;
ALTER TABLE retention_candidates DROP CONSTRAINT IF EXISTS retention_candidates_entity_type_registered;
ALTER TABLE retention_candidates ADD CONSTRAINT retention_candidates_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView', 'LegalHold', 'RetentionCandidate', 'DataAccessRequest', 'ImportJob', 'ProblemReport', 'ErrorGroup', 'Processor', 'InterfaceConnection', 'BackupRun', 'RestoreTest', 'PersonnelDocument', 'FixedSubstitute', 'Representation', 'ReturnSummary', 'Location', 'LocationNote', 'RosterWeek', 'ShiftChange')) NOT VALID;
ALTER TABLE retention_candidates VALIDATE CONSTRAINT retention_candidates_entity_type_registered;
ALTER TABLE representation_items DROP CONSTRAINT IF EXISTS representation_items_entity_type_registered;
ALTER TABLE representation_items ADD CONSTRAINT representation_items_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView', 'LegalHold', 'RetentionCandidate', 'DataAccessRequest', 'ImportJob', 'ProblemReport', 'ErrorGroup', 'Processor', 'InterfaceConnection', 'BackupRun', 'RestoreTest', 'PersonnelDocument', 'FixedSubstitute', 'Representation', 'ReturnSummary', 'Location', 'LocationNote', 'RosterWeek', 'ShiftChange')) NOT VALID;
ALTER TABLE representation_items VALIDATE CONSTRAINT representation_items_entity_type_registered;
ALTER TABLE representations DROP CONSTRAINT IF EXISTS representations_source_type_registered;
ALTER TABLE representations ADD CONSTRAINT representations_source_type_registered CHECK (source_type IS NULL OR source_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView', 'LegalHold', 'RetentionCandidate', 'DataAccessRequest', 'ImportJob', 'ProblemReport', 'ErrorGroup', 'Processor', 'InterfaceConnection', 'BackupRun', 'RestoreTest', 'PersonnelDocument', 'FixedSubstitute', 'Representation', 'ReturnSummary', 'Location', 'LocationNote', 'RosterWeek', 'ShiftChange')) NOT VALID;
ALTER TABLE representations VALIDATE CONSTRAINT representations_source_type_registered;
ALTER TABLE tasks DROP CONSTRAINT IF EXISTS tasks_source_entity_type_registered;
ALTER TABLE tasks ADD CONSTRAINT tasks_source_entity_type_registered CHECK (source_entity_type IS NULL OR source_entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView', 'LegalHold', 'RetentionCandidate', 'DataAccessRequest', 'ImportJob', 'ProblemReport', 'ErrorGroup', 'Processor', 'InterfaceConnection', 'BackupRun', 'RestoreTest', 'PersonnelDocument', 'FixedSubstitute', 'Representation', 'ReturnSummary', 'Location', 'LocationNote', 'RosterWeek', 'ShiftChange')) NOT VALID;
ALTER TABLE tasks VALIDATE CONSTRAINT tasks_source_entity_type_registered;
ALTER TABLE import_rows DROP CONSTRAINT IF EXISTS import_rows_target_entity_type_registered;
ALTER TABLE import_rows ADD CONSTRAINT import_rows_target_entity_type_registered CHECK (target_entity_type IS NULL OR target_entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView', 'LegalHold', 'RetentionCandidate', 'DataAccessRequest', 'ImportJob', 'ProblemReport', 'ErrorGroup', 'Processor', 'InterfaceConnection', 'BackupRun', 'RestoreTest', 'PersonnelDocument', 'FixedSubstitute', 'Representation', 'ReturnSummary', 'Location', 'LocationNote', 'RosterWeek', 'ShiftChange')) NOT VALID;
ALTER TABLE import_rows VALIDATE CONSTRAINT import_rows_target_entity_type_registered;
