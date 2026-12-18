-- Build step 6, part 3 (docs/plans/time-clock-part3.md, approved 18 Dec 2026 with the explicit yes, decision 8):
-- records and corrections. correction_requests: a request to correct one entry of a time record (T-18), opened by the
-- person, by the portal for a marked record (T-34) or by an admin (T-24), decided once (T-20). time_max_signals: the
-- MAX outbox of lateness and employee-caused corrections (T-22, T-23), append-only. time_record_pauses.pause_key: a
-- pause keeps its key across a record's versions (filled from the first version's pause with the same start).
-- time_records.caused_by_correction_id gets its foreign key; app.time_record_same_record keeps work_date too (T-41);
-- approval_requests.unit_department_id routes a correction in My Approvals (T-39). The record type CorrectionRequest
-- (rule RT-2). Undo: drop the two tables, their enums and functions, the column pause_key, the foreign key and
-- approval_requests.unit_department_id; the trigger function as in 20261217100000_time_clock; the record-type
-- checks with the list of 20261217100000_time_clock (the same statements without 'CorrectionRequest').
SELECT set_config('app.scope', 'system', false);

-- ── Enums ──
CREATE TYPE correction_origin AS ENUM ('EMPLOYEE', 'SYSTEM_FORGOTTEN_PAUSE', 'SYSTEM_STALE_SESSION', 'SYSTEM_LATE_CLOCK_OUT', 'ADMIN');
CREATE TYPE correction_target AS ENUM (
  'WORK_START', 'WORK_END', 'PAUSE_START', 'PAUSE_END', 'ADD_PAUSE', 'REMOVE_PAUSE', 'MISSING_RECORD', 'REMOVE_RECORD');
CREATE TYPE correction_state AS ENUM ('PENDING', 'APPROVED', 'REJECTED', 'WITHDRAWN');
CREATE TYPE correction_cause AS ENUM ('EMPLOYEE', 'TECHNICAL', 'ADMIN');
CREATE TYPE correction_decider_capacity AS ENUM ('ADMIN', 'DEPARTMENT_HEAD');
CREATE TYPE time_max_signal_type AS ENUM ('LATENESS', 'LATENESS_WITHDRAWN', 'EMPLOYEE_CAUSED_CORRECTION');

-- ── time_record_pauses.pause_key (the same across a record's versions) ──
ALTER TABLE time_record_pauses ADD COLUMN pause_key uuid;
WITH keyed AS (
  SELECT t.record_key, p.start_at, gen_random_uuid() AS pause_key
    FROM time_record_pauses p JOIN time_records t ON t.id = p.time_record_id
   GROUP BY t.record_key, p.start_at
)
UPDATE time_record_pauses p SET pause_key = keyed.pause_key
  FROM time_records t, keyed
 WHERE t.id = p.time_record_id AND keyed.record_key = t.record_key AND keyed.start_at = p.start_at;
ALTER TABLE time_record_pauses ALTER COLUMN pause_key SET NOT NULL;
CREATE UNIQUE INDEX time_record_pauses_key ON time_record_pauses (time_record_id, pause_key);

-- ── correction_requests ──
CREATE TABLE correction_requests (
  id                        uuid                        PRIMARY KEY,
  unit_id                   uuid                        NOT NULL REFERENCES units (id),
  number                    text                        NOT NULL CONSTRAINT correction_requests_number_key UNIQUE,
  employee_id               uuid                        NOT NULL REFERENCES employees (id),
  work_date                 date                        NOT NULL,
  unit_department_id        uuid                        REFERENCES unit_departments (id),
  record_key                uuid,
  pause_key                 uuid,
  origin                    correction_origin           NOT NULL,
  target                    correction_target           NOT NULL,
  original_value            jsonb,
  requested_value           jsonb,
  reason                    text                        CONSTRAINT correction_requests_reason CHECK (reason IS NULL OR length(btrim(reason)) BETWEEN 1 AND 500),
  requested_by_id           uuid                        REFERENCES users (id),
  completed_at              timestamptz(6),
  state                     correction_state            NOT NULL DEFAULT 'PENDING',
  approved_value            jsonb,
  cause                     correction_cause,
  decided_by_id             uuid                        REFERENCES users (id),
  decided_at                timestamptz(6),
  decider_capacity          correction_decider_capacity,
  decision_reason           text                        CONSTRAINT correction_requests_decision_reason CHECK (decision_reason IS NULL OR length(btrim(decision_reason)) BETWEEN 1 AND 500),
  resulting_version_id      uuid                        REFERENCES time_records (id),
  employee_caused_ordinal   integer                     CONSTRAINT correction_requests_ordinal CHECK (employee_caused_ordinal IS NULL OR employee_caused_ordinal >= 1),
  proves_on_time            boolean                     NOT NULL DEFAULT false,
  is_prior_month_adjustment boolean                     NOT NULL DEFAULT false,
  version                   integer                     NOT NULL DEFAULT 1,
  created_at                timestamptz(6)              NOT NULL DEFAULT now(),
  updated_at                timestamptz(6)              NOT NULL DEFAULT now(),
  -- Only a missing day has no record until it is approved.
  CONSTRAINT correction_requests_record CHECK (record_key IS NOT NULL OR (target = 'MISSING_RECORD' AND state <> 'APPROVED')),
  -- A pause's start, end or removal names the pause.
  CONSTRAINT correction_requests_pause CHECK (target NOT IN ('PAUSE_START', 'PAUSE_END', 'REMOVE_PAUSE') OR pause_key IS NOT NULL),
  -- The person's own request has its time, reason and author from the start; an automatic one waits to be completed.
  CONSTRAINT correction_requests_employee CHECK (
    origin <> 'EMPLOYEE' OR (requested_value IS NOT NULL AND reason IS NOT NULL AND requested_by_id IS NOT NULL)),
  CONSTRAINT correction_requests_completed CHECK (
    completed_at IS NULL OR (origin IN ('SYSTEM_FORGOTTEN_PAUSE', 'SYSTEM_STALE_SESSION', 'SYSTEM_LATE_CLOCK_OUT') AND requested_value IS NOT NULL)),
  -- A decision is written with its state: who, when, in which capacity; a rejection with its reason; an approval
  -- with its cause and value, adjusted with its reason.
  CONSTRAINT correction_requests_decided CHECK (
    (state IN ('APPROVED', 'REJECTED')) = (decided_at IS NOT NULL AND decided_by_id IS NOT NULL AND decider_capacity IS NOT NULL)),
  CONSTRAINT correction_requests_rejected CHECK (state <> 'REJECTED' OR decision_reason IS NOT NULL),
  CONSTRAINT correction_requests_approved CHECK (
    (state = 'APPROVED') = (cause IS NOT NULL AND approved_value IS NOT NULL AND resulting_version_id IS NOT NULL)),
  CONSTRAINT correction_requests_adjusted CHECK (
    state <> 'APPROVED' OR approved_value IS NOT DISTINCT FROM requested_value OR decision_reason IS NOT NULL),
  CONSTRAINT correction_requests_ordinal_cause CHECK (employee_caused_ordinal IS NULL OR (state = 'APPROVED' AND cause = 'EMPLOYEE'))
);
-- One open request per entry of a record: two would contradict each other.
CREATE UNIQUE INDEX correction_requests_one_open ON correction_requests (record_key, target, coalesce(pause_key, '00000000-0000-0000-0000-000000000000'::uuid))
  WHERE state = 'PENDING' AND record_key IS NOT NULL;
CREATE INDEX correction_requests_unit_idx ON correction_requests (unit_id, state, work_date);
CREATE INDEX correction_requests_employee_idx ON correction_requests (employee_id, work_date);
CREATE INDEX correction_requests_record_idx ON correction_requests (record_key);
REVOKE DELETE ON correction_requests FROM elisapart_app;

-- What a request is about never changes; the decision is written once, with the state; a decided or withdrawn request
-- changes no more. A missing day gets its record key with its approval.
CREATE OR REPLACE FUNCTION app.correction_request_guard() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.state <> 'PENDING' THEN
    RAISE EXCEPTION 'CORRECTION_ALREADY_DECIDED' USING ERRCODE = 'P0001';
  END IF;
  IF (NEW.unit_id, NEW.number, NEW.employee_id, NEW.work_date, NEW.pause_key, NEW.origin, NEW.target, NEW.original_value,
      NEW.requested_by_id, NEW.created_at)
     IS DISTINCT FROM (OLD.unit_id, OLD.number, OLD.employee_id, OLD.work_date, OLD.pause_key, OLD.origin, OLD.target,
      OLD.original_value, OLD.requested_by_id, OLD.created_at)
     OR (OLD.record_key IS NOT NULL AND NEW.record_key IS DISTINCT FROM OLD.record_key)
     OR (OLD.record_key IS NULL AND NEW.record_key IS NOT NULL AND NEW.state <> 'APPROVED') THEN
    RAISE EXCEPTION 'CORRECTION_FIXED_FIELD' USING ERRCODE = 'P0001';
  END IF;
  -- The decision's columns stay empty while it is open.
  IF NEW.state = 'PENDING' AND (NEW.approved_value, NEW.cause, NEW.decided_by_id, NEW.decided_at, NEW.decider_capacity,
      NEW.decision_reason, NEW.resulting_version_id, NEW.employee_caused_ordinal) IS DISTINCT FROM
      (NULL::jsonb, NULL::correction_cause, NULL::uuid, NULL::timestamptz, NULL::correction_decider_capacity, NULL::text,
       NULL::uuid, NULL::integer) THEN
    RAISE EXCEPTION 'CORRECTION_NOT_DECIDED' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
DROP TRIGGER IF EXISTS correction_requests_guard ON correction_requests;
CREATE TRIGGER correction_requests_guard BEFORE UPDATE ON correction_requests FOR EACH ROW EXECUTE FUNCTION app.correction_request_guard();

ALTER TABLE time_records ADD CONSTRAINT time_records_caused_by_correction_id_fkey
  FOREIGN KEY (caused_by_correction_id) REFERENCES correction_requests (id);

-- ── time_max_signals (the MAX outbox; append-only) ──
CREATE TABLE time_max_signals (
  id                        uuid                 PRIMARY KEY,
  unit_id                   uuid                 NOT NULL REFERENCES units (id),
  employee_id               uuid                 NOT NULL REFERENCES employees (id),
  signal_type               time_max_signal_type NOT NULL,
  occurred_on               date                 NOT NULL,
  reference_month           date                 NOT NULL CONSTRAINT time_max_signals_month CHECK (reference_month = date_trunc('month', reference_month)::date),
  is_prior_month_adjustment boolean              NOT NULL DEFAULT false,
  value                     jsonb                NOT NULL DEFAULT '{}'::jsonb,
  withdraws_signal_id       uuid                 REFERENCES time_max_signals (id),
  source_entity_type        text                 NOT NULL CONSTRAINT time_max_signals_source CHECK (source_entity_type IN ('TimeRecord', 'CorrectionRequest')),
  source_entity_id          uuid                 NOT NULL,
  emitted_at                timestamptz(6)       NOT NULL DEFAULT now(),
  CONSTRAINT time_max_signals_withdrawal CHECK ((signal_type = 'LATENESS_WITHDRAWN') = (withdraws_signal_id IS NOT NULL))
);
-- A lateness is withdrawn once.
CREATE UNIQUE INDEX time_max_signals_withdraws_key ON time_max_signals (withdraws_signal_id) WHERE withdraws_signal_id IS NOT NULL;
CREATE INDEX time_max_signals_month_idx ON time_max_signals (unit_id, employee_id, reference_month);
CREATE INDEX time_max_signals_source_idx ON time_max_signals (source_entity_id);
REVOKE UPDATE, DELETE ON time_max_signals FROM elisapart_app;

-- ── The record's work day never changes between versions (T-41, review 10 section 12 condition 2) ──
CREATE OR REPLACE FUNCTION app.time_record_same_record() RETURNS trigger
  LANGUAGE plpgsql AS $$
DECLARE
  first time_records%ROWTYPE;
BEGIN
  IF NEW.version_no = 1 THEN
    RETURN NEW;
  END IF;
  SELECT * INTO first FROM time_records WHERE record_key = NEW.record_key AND version_no = 1;
  IF first.id IS NULL OR first.unit_id IS DISTINCT FROM NEW.unit_id OR first.employee_id IS DISTINCT FROM NEW.employee_id
     OR first.work_date IS DISTINCT FROM NEW.work_date THEN
    RAISE EXCEPTION 'TIME_RECORD_KEY_MISMATCH' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;

-- ── My Approvals: the department a request is routed by (T-39) ──
ALTER TABLE approval_requests ADD COLUMN unit_department_id uuid REFERENCES unit_departments (id);

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['correction_requests', 'time_max_signals'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I', t || '_scope', t);
    EXECUTE format('CREATE POLICY %I ON %I USING (app.unit_in_scope(unit_id)) WITH CHECK (app.unit_in_scope(unit_id))', t || '_scope', t);
  END LOOP;
END
$$;

-- ── The record type CorrectionRequest (rule RT-2; generated by scripts/record-types-sql.ts) ──
ALTER TABLE audit.entries DROP CONSTRAINT IF EXISTS entries_entity_type_registered;
ALTER TABLE audit.entries ADD CONSTRAINT entries_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView', 'LegalHold', 'RetentionCandidate', 'DataAccessRequest', 'ImportJob', 'ProblemReport', 'ErrorGroup', 'Processor', 'InterfaceConnection', 'BackupRun', 'RestoreTest', 'PersonnelDocument', 'FixedSubstitute', 'Representation', 'ReturnSummary', 'Location', 'LocationNote', 'RosterWeek', 'ShiftChange', 'KioskDevice', 'TimeRecord', 'PresenceStatusEntry', 'Shift', 'CorrectionRequest')) NOT VALID;
ALTER TABLE audit.entries VALIDATE CONSTRAINT entries_entity_type_registered;
ALTER TABLE audit.entries DROP CONSTRAINT IF EXISTS entries_root_entity_type_registered;
ALTER TABLE audit.entries ADD CONSTRAINT entries_root_entity_type_registered CHECK (root_entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView', 'LegalHold', 'RetentionCandidate', 'DataAccessRequest', 'ImportJob', 'ProblemReport', 'ErrorGroup', 'Processor', 'InterfaceConnection', 'BackupRun', 'RestoreTest', 'PersonnelDocument', 'FixedSubstitute', 'Representation', 'ReturnSummary', 'Location', 'LocationNote', 'RosterWeek', 'ShiftChange', 'KioskDevice', 'TimeRecord', 'PresenceStatusEntry', 'Shift', 'CorrectionRequest')) NOT VALID;
ALTER TABLE audit.entries VALIDATE CONSTRAINT entries_root_entity_type_registered;
ALTER TABLE audit.sensitive_access DROP CONSTRAINT IF EXISTS sensitive_access_entity_type_registered;
ALTER TABLE audit.sensitive_access ADD CONSTRAINT sensitive_access_entity_type_registered CHECK (entity_type IS NULL OR entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView', 'LegalHold', 'RetentionCandidate', 'DataAccessRequest', 'ImportJob', 'ProblemReport', 'ErrorGroup', 'Processor', 'InterfaceConnection', 'BackupRun', 'RestoreTest', 'PersonnelDocument', 'FixedSubstitute', 'Representation', 'ReturnSummary', 'Location', 'LocationNote', 'RosterWeek', 'ShiftChange', 'KioskDevice', 'TimeRecord', 'PresenceStatusEntry', 'Shift', 'CorrectionRequest')) NOT VALID;
ALTER TABLE audit.sensitive_access VALIDATE CONSTRAINT sensitive_access_entity_type_registered;
ALTER TABLE process_numbers DROP CONSTRAINT IF EXISTS process_numbers_entity_type_registered;
ALTER TABLE process_numbers ADD CONSTRAINT process_numbers_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView', 'LegalHold', 'RetentionCandidate', 'DataAccessRequest', 'ImportJob', 'ProblemReport', 'ErrorGroup', 'Processor', 'InterfaceConnection', 'BackupRun', 'RestoreTest', 'PersonnelDocument', 'FixedSubstitute', 'Representation', 'ReturnSummary', 'Location', 'LocationNote', 'RosterWeek', 'ShiftChange', 'KioskDevice', 'TimeRecord', 'PresenceStatusEntry', 'Shift', 'CorrectionRequest')) NOT VALID;
ALTER TABLE process_numbers VALIDATE CONSTRAINT process_numbers_entity_type_registered;
ALTER TABLE notifications DROP CONSTRAINT IF EXISTS notifications_entity_type_registered;
ALTER TABLE notifications ADD CONSTRAINT notifications_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView', 'LegalHold', 'RetentionCandidate', 'DataAccessRequest', 'ImportJob', 'ProblemReport', 'ErrorGroup', 'Processor', 'InterfaceConnection', 'BackupRun', 'RestoreTest', 'PersonnelDocument', 'FixedSubstitute', 'Representation', 'ReturnSummary', 'Location', 'LocationNote', 'RosterWeek', 'ShiftChange', 'KioskDevice', 'TimeRecord', 'PresenceStatusEntry', 'Shift', 'CorrectionRequest')) NOT VALID;
ALTER TABLE notifications VALIDATE CONSTRAINT notifications_entity_type_registered;
ALTER TABLE reminders DROP CONSTRAINT IF EXISTS reminders_entity_type_registered;
ALTER TABLE reminders ADD CONSTRAINT reminders_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView', 'LegalHold', 'RetentionCandidate', 'DataAccessRequest', 'ImportJob', 'ProblemReport', 'ErrorGroup', 'Processor', 'InterfaceConnection', 'BackupRun', 'RestoreTest', 'PersonnelDocument', 'FixedSubstitute', 'Representation', 'ReturnSummary', 'Location', 'LocationNote', 'RosterWeek', 'ShiftChange', 'KioskDevice', 'TimeRecord', 'PresenceStatusEntry', 'Shift', 'CorrectionRequest')) NOT VALID;
ALTER TABLE reminders VALIDATE CONSTRAINT reminders_entity_type_registered;
ALTER TABLE file_links DROP CONSTRAINT IF EXISTS file_links_entity_type_registered;
ALTER TABLE file_links ADD CONSTRAINT file_links_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView', 'LegalHold', 'RetentionCandidate', 'DataAccessRequest', 'ImportJob', 'ProblemReport', 'ErrorGroup', 'Processor', 'InterfaceConnection', 'BackupRun', 'RestoreTest', 'PersonnelDocument', 'FixedSubstitute', 'Representation', 'ReturnSummary', 'Location', 'LocationNote', 'RosterWeek', 'ShiftChange', 'KioskDevice', 'TimeRecord', 'PresenceStatusEntry', 'Shift', 'CorrectionRequest')) NOT VALID;
ALTER TABLE file_links VALIDATE CONSTRAINT file_links_entity_type_registered;
ALTER TABLE upload_sessions DROP CONSTRAINT IF EXISTS upload_sessions_target_entity_type_registered;
ALTER TABLE upload_sessions ADD CONSTRAINT upload_sessions_target_entity_type_registered CHECK (target_entity_type IS NULL OR target_entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView', 'LegalHold', 'RetentionCandidate', 'DataAccessRequest', 'ImportJob', 'ProblemReport', 'ErrorGroup', 'Processor', 'InterfaceConnection', 'BackupRun', 'RestoreTest', 'PersonnelDocument', 'FixedSubstitute', 'Representation', 'ReturnSummary', 'Location', 'LocationNote', 'RosterWeek', 'ShiftChange', 'KioskDevice', 'TimeRecord', 'PresenceStatusEntry', 'Shift', 'CorrectionRequest')) NOT VALID;
ALTER TABLE upload_sessions VALIDATE CONSTRAINT upload_sessions_target_entity_type_registered;
ALTER TABLE comments DROP CONSTRAINT IF EXISTS comments_entity_type_registered;
ALTER TABLE comments ADD CONSTRAINT comments_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView', 'LegalHold', 'RetentionCandidate', 'DataAccessRequest', 'ImportJob', 'ProblemReport', 'ErrorGroup', 'Processor', 'InterfaceConnection', 'BackupRun', 'RestoreTest', 'PersonnelDocument', 'FixedSubstitute', 'Representation', 'ReturnSummary', 'Location', 'LocationNote', 'RosterWeek', 'ShiftChange', 'KioskDevice', 'TimeRecord', 'PresenceStatusEntry', 'Shift', 'CorrectionRequest')) NOT VALID;
ALTER TABLE comments VALIDATE CONSTRAINT comments_entity_type_registered;
ALTER TABLE acknowledgments DROP CONSTRAINT IF EXISTS acknowledgments_entity_type_registered;
ALTER TABLE acknowledgments ADD CONSTRAINT acknowledgments_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView', 'LegalHold', 'RetentionCandidate', 'DataAccessRequest', 'ImportJob', 'ProblemReport', 'ErrorGroup', 'Processor', 'InterfaceConnection', 'BackupRun', 'RestoreTest', 'PersonnelDocument', 'FixedSubstitute', 'Representation', 'ReturnSummary', 'Location', 'LocationNote', 'RosterWeek', 'ShiftChange', 'KioskDevice', 'TimeRecord', 'PresenceStatusEntry', 'Shift', 'CorrectionRequest')) NOT VALID;
ALTER TABLE acknowledgments VALIDATE CONSTRAINT acknowledgments_entity_type_registered;
ALTER TABLE approval_requests DROP CONSTRAINT IF EXISTS approval_requests_entity_type_registered;
ALTER TABLE approval_requests ADD CONSTRAINT approval_requests_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView', 'LegalHold', 'RetentionCandidate', 'DataAccessRequest', 'ImportJob', 'ProblemReport', 'ErrorGroup', 'Processor', 'InterfaceConnection', 'BackupRun', 'RestoreTest', 'PersonnelDocument', 'FixedSubstitute', 'Representation', 'ReturnSummary', 'Location', 'LocationNote', 'RosterWeek', 'ShiftChange', 'KioskDevice', 'TimeRecord', 'PresenceStatusEntry', 'Shift', 'CorrectionRequest')) NOT VALID;
ALTER TABLE approval_requests VALIDATE CONSTRAINT approval_requests_entity_type_registered;
ALTER TABLE search_documents DROP CONSTRAINT IF EXISTS search_documents_entity_type_registered;
ALTER TABLE search_documents ADD CONSTRAINT search_documents_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView', 'LegalHold', 'RetentionCandidate', 'DataAccessRequest', 'ImportJob', 'ProblemReport', 'ErrorGroup', 'Processor', 'InterfaceConnection', 'BackupRun', 'RestoreTest', 'PersonnelDocument', 'FixedSubstitute', 'Representation', 'ReturnSummary', 'Location', 'LocationNote', 'RosterWeek', 'ShiftChange', 'KioskDevice', 'TimeRecord', 'PresenceStatusEntry', 'Shift', 'CorrectionRequest')) NOT VALID;
ALTER TABLE search_documents VALIDATE CONSTRAINT search_documents_entity_type_registered;
ALTER TABLE retention_candidates DROP CONSTRAINT IF EXISTS retention_candidates_entity_type_registered;
ALTER TABLE retention_candidates ADD CONSTRAINT retention_candidates_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView', 'LegalHold', 'RetentionCandidate', 'DataAccessRequest', 'ImportJob', 'ProblemReport', 'ErrorGroup', 'Processor', 'InterfaceConnection', 'BackupRun', 'RestoreTest', 'PersonnelDocument', 'FixedSubstitute', 'Representation', 'ReturnSummary', 'Location', 'LocationNote', 'RosterWeek', 'ShiftChange', 'KioskDevice', 'TimeRecord', 'PresenceStatusEntry', 'Shift', 'CorrectionRequest')) NOT VALID;
ALTER TABLE retention_candidates VALIDATE CONSTRAINT retention_candidates_entity_type_registered;
ALTER TABLE representation_items DROP CONSTRAINT IF EXISTS representation_items_entity_type_registered;
ALTER TABLE representation_items ADD CONSTRAINT representation_items_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView', 'LegalHold', 'RetentionCandidate', 'DataAccessRequest', 'ImportJob', 'ProblemReport', 'ErrorGroup', 'Processor', 'InterfaceConnection', 'BackupRun', 'RestoreTest', 'PersonnelDocument', 'FixedSubstitute', 'Representation', 'ReturnSummary', 'Location', 'LocationNote', 'RosterWeek', 'ShiftChange', 'KioskDevice', 'TimeRecord', 'PresenceStatusEntry', 'Shift', 'CorrectionRequest')) NOT VALID;
ALTER TABLE representation_items VALIDATE CONSTRAINT representation_items_entity_type_registered;
ALTER TABLE representations DROP CONSTRAINT IF EXISTS representations_source_type_registered;
ALTER TABLE representations ADD CONSTRAINT representations_source_type_registered CHECK (source_type IS NULL OR source_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView', 'LegalHold', 'RetentionCandidate', 'DataAccessRequest', 'ImportJob', 'ProblemReport', 'ErrorGroup', 'Processor', 'InterfaceConnection', 'BackupRun', 'RestoreTest', 'PersonnelDocument', 'FixedSubstitute', 'Representation', 'ReturnSummary', 'Location', 'LocationNote', 'RosterWeek', 'ShiftChange', 'KioskDevice', 'TimeRecord', 'PresenceStatusEntry', 'Shift', 'CorrectionRequest')) NOT VALID;
ALTER TABLE representations VALIDATE CONSTRAINT representations_source_type_registered;
ALTER TABLE tasks DROP CONSTRAINT IF EXISTS tasks_source_entity_type_registered;
ALTER TABLE tasks ADD CONSTRAINT tasks_source_entity_type_registered CHECK (source_entity_type IS NULL OR source_entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView', 'LegalHold', 'RetentionCandidate', 'DataAccessRequest', 'ImportJob', 'ProblemReport', 'ErrorGroup', 'Processor', 'InterfaceConnection', 'BackupRun', 'RestoreTest', 'PersonnelDocument', 'FixedSubstitute', 'Representation', 'ReturnSummary', 'Location', 'LocationNote', 'RosterWeek', 'ShiftChange', 'KioskDevice', 'TimeRecord', 'PresenceStatusEntry', 'Shift', 'CorrectionRequest')) NOT VALID;
ALTER TABLE tasks VALIDATE CONSTRAINT tasks_source_entity_type_registered;
ALTER TABLE import_rows DROP CONSTRAINT IF EXISTS import_rows_target_entity_type_registered;
ALTER TABLE import_rows ADD CONSTRAINT import_rows_target_entity_type_registered CHECK (target_entity_type IS NULL OR target_entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView', 'LegalHold', 'RetentionCandidate', 'DataAccessRequest', 'ImportJob', 'ProblemReport', 'ErrorGroup', 'Processor', 'InterfaceConnection', 'BackupRun', 'RestoreTest', 'PersonnelDocument', 'FixedSubstitute', 'Representation', 'ReturnSummary', 'Location', 'LocationNote', 'RosterWeek', 'ShiftChange', 'KioskDevice', 'TimeRecord', 'PresenceStatusEntry', 'Shift', 'CorrectionRequest')) NOT VALID;
ALTER TABLE import_rows VALIDATE CONSTRAINT import_rows_target_entity_type_registered;

SELECT set_config('app.scope', '', false);
