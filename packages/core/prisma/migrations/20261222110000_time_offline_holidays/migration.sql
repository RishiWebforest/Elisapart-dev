-- Build step 6, part 4 (docs/plans/time-clock-part4.md, slice 4a): the offline buffer's tables (used from slice 4b),
-- a hotel's own holidays, and the settings a hotel may only make stricter (decisions 8 and 9 of review 11's round and
-- of the plan). Undo: drop public_holidays, kiosk_offline_verifiers, kiosk_sync_batches with their function, the two
-- columns of kiosk_devices and the foreign key of clock_events; the enum value stays (unused); the settings rows stay
-- (settings are history).

-- ── T-26: a conflict of an offline press opens a correction of its own origin ──
ALTER TYPE correction_origin ADD VALUE IF NOT EXISTS 'SYSTEM_OFFLINE_CONFLICT';

-- ── public_holidays (a hotel's own days, OQ-48; never deleted) ──
CREATE TABLE public_holidays (
  id                  uuid           PRIMARY KEY,
  unit_id             uuid           NOT NULL REFERENCES units (id),
  holiday_date        date           NOT NULL,
  name                text           NOT NULL CONSTRAINT public_holidays_name CHECK (length(btrim(name)) BETWEEN 1 AND 100),
  half_day            boolean        NOT NULL DEFAULT false,
  switched_off_at     timestamptz(6),
  switched_off_by_id  uuid           REFERENCES users (id),
  created_at          timestamptz(6) NOT NULL DEFAULT now(),
  created_by_id       uuid           NOT NULL REFERENCES users (id),
  updated_at          timestamptz(6) NOT NULL DEFAULT now(),
  updated_by_id       uuid           REFERENCES users (id),
  version             integer        NOT NULL DEFAULT 1,
  CONSTRAINT public_holidays_unit_date_key UNIQUE (unit_id, holiday_date),
  CONSTRAINT public_holidays_switched_off CHECK ((switched_off_at IS NULL) = (switched_off_by_id IS NULL))
);
REVOKE DELETE ON public_holidays FROM elisapart_app;

-- ── kiosk_offline_verifiers (T-25, T-42: a PIN's check value for one phone; derived secrets, deleted when they stop) ──
CREATE TABLE kiosk_offline_verifiers (
  kiosk_device_id  uuid           NOT NULL REFERENCES kiosk_devices (id),
  kiosk_pin_id     uuid           NOT NULL REFERENCES kiosk_pins (id),
  unit_id          uuid           NOT NULL REFERENCES units (id),
  verifier         bytea          NOT NULL,
  created_at       timestamptz(6) NOT NULL DEFAULT now(),
  PRIMARY KEY (kiosk_device_id, kiosk_pin_id)
);
CREATE INDEX kiosk_offline_verifiers_pin_idx ON kiosk_offline_verifiers (kiosk_pin_id);
REVOKE UPDATE ON kiosk_offline_verifiers FROM elisapart_app;

-- ── kiosk_sync_batches (T-26, T-43: one sending of a phone's buffer; only the review is written after the insert) ──
CREATE TABLE kiosk_sync_batches (
  id               uuid           PRIMARY KEY,
  unit_id          uuid           NOT NULL REFERENCES units (id),
  kiosk_device_id  uuid           NOT NULL REFERENCES kiosk_devices (id),
  received_at      timestamptz(6) NOT NULL DEFAULT now(),
  sent_at          timestamptz(6) NOT NULL,
  skew_seconds     integer        NOT NULL,
  applied_count    integer        NOT NULL DEFAULT 0 CONSTRAINT kiosk_sync_batches_applied CHECK (applied_count >= 0),
  conflict_count   integer        NOT NULL DEFAULT 0 CONSTRAINT kiosk_sync_batches_conflicts CHECK (conflict_count >= 0),
  reviewed_at      timestamptz(6),
  reviewed_by_id   uuid           REFERENCES users (id),
  version          integer        NOT NULL DEFAULT 1,
  CONSTRAINT kiosk_sync_batches_reviewed CHECK ((reviewed_at IS NULL) = (reviewed_by_id IS NULL))
);
CREATE INDEX kiosk_sync_batches_review_idx ON kiosk_sync_batches (unit_id, received_at) WHERE reviewed_at IS NULL;
REVOKE DELETE ON kiosk_sync_batches FROM elisapart_app;

-- The counts are written while the batch is applied, in its transactions; the review once, afterwards.
CREATE OR REPLACE FUNCTION app.kiosk_sync_batch_update() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.id, NEW.unit_id, NEW.kiosk_device_id, NEW.received_at, NEW.sent_at, NEW.skew_seconds)
     IS DISTINCT FROM (OLD.id, OLD.unit_id, OLD.kiosk_device_id, OLD.received_at, OLD.sent_at, OLD.skew_seconds)
     OR (OLD.reviewed_at IS NOT NULL AND (NEW.reviewed_at, NEW.reviewed_by_id, NEW.applied_count, NEW.conflict_count)
         IS DISTINCT FROM (OLD.reviewed_at, OLD.reviewed_by_id, OLD.applied_count, OLD.conflict_count)) THEN
    RAISE EXCEPTION 'KIOSK_SYNC_BATCH_LOCKED: only the counts, then the review once, are written' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER kiosk_sync_batches_update BEFORE UPDATE ON kiosk_sync_batches FOR EACH ROW EXECUTE FUNCTION app.kiosk_sync_batch_update();

ALTER TABLE clock_events
  ADD CONSTRAINT clock_events_sync_batch_id_fkey FOREIGN KEY (sync_batch_id) REFERENCES kiosk_sync_batches (id);

-- ── kiosk_devices: the offline switch per phone (D-7) and its last sync (ADM-18) ──
ALTER TABLE kiosk_devices
  ADD COLUMN offline_enabled boolean NOT NULL DEFAULT true,
  ADD COLUMN last_synced_at  timestamptz(6);

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['public_holidays', 'kiosk_offline_verifiers', 'kiosk_sync_batches'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY %I ON %I USING (app.unit_in_scope(unit_id)) WITH CHECK (app.unit_in_scope(unit_id))', t || '_scope', t);
  END LOOP;
END
$$;

-- ── The record type PublicHoliday (rule RT-2; generated by scripts/record-types-sql.ts) ──
ALTER TABLE audit.entries DROP CONSTRAINT IF EXISTS entries_entity_type_registered;
ALTER TABLE audit.entries ADD CONSTRAINT entries_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView', 'LegalHold', 'RetentionCandidate', 'DataAccessRequest', 'ImportJob', 'ProblemReport', 'ErrorGroup', 'Processor', 'InterfaceConnection', 'BackupRun', 'RestoreTest', 'PersonnelDocument', 'FixedSubstitute', 'Representation', 'ReturnSummary', 'Location', 'LocationNote', 'RosterWeek', 'ShiftChange', 'KioskDevice', 'TimeRecord', 'PresenceStatusEntry', 'Shift', 'CorrectionRequest', 'PublicHoliday')) NOT VALID;
ALTER TABLE audit.entries VALIDATE CONSTRAINT entries_entity_type_registered;
ALTER TABLE audit.entries DROP CONSTRAINT IF EXISTS entries_root_entity_type_registered;
ALTER TABLE audit.entries ADD CONSTRAINT entries_root_entity_type_registered CHECK (root_entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView', 'LegalHold', 'RetentionCandidate', 'DataAccessRequest', 'ImportJob', 'ProblemReport', 'ErrorGroup', 'Processor', 'InterfaceConnection', 'BackupRun', 'RestoreTest', 'PersonnelDocument', 'FixedSubstitute', 'Representation', 'ReturnSummary', 'Location', 'LocationNote', 'RosterWeek', 'ShiftChange', 'KioskDevice', 'TimeRecord', 'PresenceStatusEntry', 'Shift', 'CorrectionRequest', 'PublicHoliday')) NOT VALID;
ALTER TABLE audit.entries VALIDATE CONSTRAINT entries_root_entity_type_registered;
ALTER TABLE audit.sensitive_access DROP CONSTRAINT IF EXISTS sensitive_access_entity_type_registered;
ALTER TABLE audit.sensitive_access ADD CONSTRAINT sensitive_access_entity_type_registered CHECK (entity_type IS NULL OR entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView', 'LegalHold', 'RetentionCandidate', 'DataAccessRequest', 'ImportJob', 'ProblemReport', 'ErrorGroup', 'Processor', 'InterfaceConnection', 'BackupRun', 'RestoreTest', 'PersonnelDocument', 'FixedSubstitute', 'Representation', 'ReturnSummary', 'Location', 'LocationNote', 'RosterWeek', 'ShiftChange', 'KioskDevice', 'TimeRecord', 'PresenceStatusEntry', 'Shift', 'CorrectionRequest', 'PublicHoliday')) NOT VALID;
ALTER TABLE audit.sensitive_access VALIDATE CONSTRAINT sensitive_access_entity_type_registered;
ALTER TABLE process_numbers DROP CONSTRAINT IF EXISTS process_numbers_entity_type_registered;
ALTER TABLE process_numbers ADD CONSTRAINT process_numbers_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView', 'LegalHold', 'RetentionCandidate', 'DataAccessRequest', 'ImportJob', 'ProblemReport', 'ErrorGroup', 'Processor', 'InterfaceConnection', 'BackupRun', 'RestoreTest', 'PersonnelDocument', 'FixedSubstitute', 'Representation', 'ReturnSummary', 'Location', 'LocationNote', 'RosterWeek', 'ShiftChange', 'KioskDevice', 'TimeRecord', 'PresenceStatusEntry', 'Shift', 'CorrectionRequest', 'PublicHoliday')) NOT VALID;
ALTER TABLE process_numbers VALIDATE CONSTRAINT process_numbers_entity_type_registered;
ALTER TABLE notifications DROP CONSTRAINT IF EXISTS notifications_entity_type_registered;
ALTER TABLE notifications ADD CONSTRAINT notifications_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView', 'LegalHold', 'RetentionCandidate', 'DataAccessRequest', 'ImportJob', 'ProblemReport', 'ErrorGroup', 'Processor', 'InterfaceConnection', 'BackupRun', 'RestoreTest', 'PersonnelDocument', 'FixedSubstitute', 'Representation', 'ReturnSummary', 'Location', 'LocationNote', 'RosterWeek', 'ShiftChange', 'KioskDevice', 'TimeRecord', 'PresenceStatusEntry', 'Shift', 'CorrectionRequest', 'PublicHoliday')) NOT VALID;
ALTER TABLE notifications VALIDATE CONSTRAINT notifications_entity_type_registered;
ALTER TABLE reminders DROP CONSTRAINT IF EXISTS reminders_entity_type_registered;
ALTER TABLE reminders ADD CONSTRAINT reminders_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView', 'LegalHold', 'RetentionCandidate', 'DataAccessRequest', 'ImportJob', 'ProblemReport', 'ErrorGroup', 'Processor', 'InterfaceConnection', 'BackupRun', 'RestoreTest', 'PersonnelDocument', 'FixedSubstitute', 'Representation', 'ReturnSummary', 'Location', 'LocationNote', 'RosterWeek', 'ShiftChange', 'KioskDevice', 'TimeRecord', 'PresenceStatusEntry', 'Shift', 'CorrectionRequest', 'PublicHoliday')) NOT VALID;
ALTER TABLE reminders VALIDATE CONSTRAINT reminders_entity_type_registered;
ALTER TABLE file_links DROP CONSTRAINT IF EXISTS file_links_entity_type_registered;
ALTER TABLE file_links ADD CONSTRAINT file_links_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView', 'LegalHold', 'RetentionCandidate', 'DataAccessRequest', 'ImportJob', 'ProblemReport', 'ErrorGroup', 'Processor', 'InterfaceConnection', 'BackupRun', 'RestoreTest', 'PersonnelDocument', 'FixedSubstitute', 'Representation', 'ReturnSummary', 'Location', 'LocationNote', 'RosterWeek', 'ShiftChange', 'KioskDevice', 'TimeRecord', 'PresenceStatusEntry', 'Shift', 'CorrectionRequest', 'PublicHoliday')) NOT VALID;
ALTER TABLE file_links VALIDATE CONSTRAINT file_links_entity_type_registered;
ALTER TABLE upload_sessions DROP CONSTRAINT IF EXISTS upload_sessions_target_entity_type_registered;
ALTER TABLE upload_sessions ADD CONSTRAINT upload_sessions_target_entity_type_registered CHECK (target_entity_type IS NULL OR target_entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView', 'LegalHold', 'RetentionCandidate', 'DataAccessRequest', 'ImportJob', 'ProblemReport', 'ErrorGroup', 'Processor', 'InterfaceConnection', 'BackupRun', 'RestoreTest', 'PersonnelDocument', 'FixedSubstitute', 'Representation', 'ReturnSummary', 'Location', 'LocationNote', 'RosterWeek', 'ShiftChange', 'KioskDevice', 'TimeRecord', 'PresenceStatusEntry', 'Shift', 'CorrectionRequest', 'PublicHoliday')) NOT VALID;
ALTER TABLE upload_sessions VALIDATE CONSTRAINT upload_sessions_target_entity_type_registered;
ALTER TABLE comments DROP CONSTRAINT IF EXISTS comments_entity_type_registered;
ALTER TABLE comments ADD CONSTRAINT comments_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView', 'LegalHold', 'RetentionCandidate', 'DataAccessRequest', 'ImportJob', 'ProblemReport', 'ErrorGroup', 'Processor', 'InterfaceConnection', 'BackupRun', 'RestoreTest', 'PersonnelDocument', 'FixedSubstitute', 'Representation', 'ReturnSummary', 'Location', 'LocationNote', 'RosterWeek', 'ShiftChange', 'KioskDevice', 'TimeRecord', 'PresenceStatusEntry', 'Shift', 'CorrectionRequest', 'PublicHoliday')) NOT VALID;
ALTER TABLE comments VALIDATE CONSTRAINT comments_entity_type_registered;
ALTER TABLE acknowledgments DROP CONSTRAINT IF EXISTS acknowledgments_entity_type_registered;
ALTER TABLE acknowledgments ADD CONSTRAINT acknowledgments_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView', 'LegalHold', 'RetentionCandidate', 'DataAccessRequest', 'ImportJob', 'ProblemReport', 'ErrorGroup', 'Processor', 'InterfaceConnection', 'BackupRun', 'RestoreTest', 'PersonnelDocument', 'FixedSubstitute', 'Representation', 'ReturnSummary', 'Location', 'LocationNote', 'RosterWeek', 'ShiftChange', 'KioskDevice', 'TimeRecord', 'PresenceStatusEntry', 'Shift', 'CorrectionRequest', 'PublicHoliday')) NOT VALID;
ALTER TABLE acknowledgments VALIDATE CONSTRAINT acknowledgments_entity_type_registered;
ALTER TABLE approval_requests DROP CONSTRAINT IF EXISTS approval_requests_entity_type_registered;
ALTER TABLE approval_requests ADD CONSTRAINT approval_requests_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView', 'LegalHold', 'RetentionCandidate', 'DataAccessRequest', 'ImportJob', 'ProblemReport', 'ErrorGroup', 'Processor', 'InterfaceConnection', 'BackupRun', 'RestoreTest', 'PersonnelDocument', 'FixedSubstitute', 'Representation', 'ReturnSummary', 'Location', 'LocationNote', 'RosterWeek', 'ShiftChange', 'KioskDevice', 'TimeRecord', 'PresenceStatusEntry', 'Shift', 'CorrectionRequest', 'PublicHoliday')) NOT VALID;
ALTER TABLE approval_requests VALIDATE CONSTRAINT approval_requests_entity_type_registered;
ALTER TABLE search_documents DROP CONSTRAINT IF EXISTS search_documents_entity_type_registered;
ALTER TABLE search_documents ADD CONSTRAINT search_documents_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView', 'LegalHold', 'RetentionCandidate', 'DataAccessRequest', 'ImportJob', 'ProblemReport', 'ErrorGroup', 'Processor', 'InterfaceConnection', 'BackupRun', 'RestoreTest', 'PersonnelDocument', 'FixedSubstitute', 'Representation', 'ReturnSummary', 'Location', 'LocationNote', 'RosterWeek', 'ShiftChange', 'KioskDevice', 'TimeRecord', 'PresenceStatusEntry', 'Shift', 'CorrectionRequest', 'PublicHoliday')) NOT VALID;
ALTER TABLE search_documents VALIDATE CONSTRAINT search_documents_entity_type_registered;
ALTER TABLE retention_candidates DROP CONSTRAINT IF EXISTS retention_candidates_entity_type_registered;
ALTER TABLE retention_candidates ADD CONSTRAINT retention_candidates_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView', 'LegalHold', 'RetentionCandidate', 'DataAccessRequest', 'ImportJob', 'ProblemReport', 'ErrorGroup', 'Processor', 'InterfaceConnection', 'BackupRun', 'RestoreTest', 'PersonnelDocument', 'FixedSubstitute', 'Representation', 'ReturnSummary', 'Location', 'LocationNote', 'RosterWeek', 'ShiftChange', 'KioskDevice', 'TimeRecord', 'PresenceStatusEntry', 'Shift', 'CorrectionRequest', 'PublicHoliday')) NOT VALID;
ALTER TABLE retention_candidates VALIDATE CONSTRAINT retention_candidates_entity_type_registered;
ALTER TABLE representation_items DROP CONSTRAINT IF EXISTS representation_items_entity_type_registered;
ALTER TABLE representation_items ADD CONSTRAINT representation_items_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView', 'LegalHold', 'RetentionCandidate', 'DataAccessRequest', 'ImportJob', 'ProblemReport', 'ErrorGroup', 'Processor', 'InterfaceConnection', 'BackupRun', 'RestoreTest', 'PersonnelDocument', 'FixedSubstitute', 'Representation', 'ReturnSummary', 'Location', 'LocationNote', 'RosterWeek', 'ShiftChange', 'KioskDevice', 'TimeRecord', 'PresenceStatusEntry', 'Shift', 'CorrectionRequest', 'PublicHoliday')) NOT VALID;
ALTER TABLE representation_items VALIDATE CONSTRAINT representation_items_entity_type_registered;
ALTER TABLE representations DROP CONSTRAINT IF EXISTS representations_source_type_registered;
ALTER TABLE representations ADD CONSTRAINT representations_source_type_registered CHECK (source_type IS NULL OR source_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView', 'LegalHold', 'RetentionCandidate', 'DataAccessRequest', 'ImportJob', 'ProblemReport', 'ErrorGroup', 'Processor', 'InterfaceConnection', 'BackupRun', 'RestoreTest', 'PersonnelDocument', 'FixedSubstitute', 'Representation', 'ReturnSummary', 'Location', 'LocationNote', 'RosterWeek', 'ShiftChange', 'KioskDevice', 'TimeRecord', 'PresenceStatusEntry', 'Shift', 'CorrectionRequest', 'PublicHoliday')) NOT VALID;
ALTER TABLE representations VALIDATE CONSTRAINT representations_source_type_registered;
ALTER TABLE tasks DROP CONSTRAINT IF EXISTS tasks_source_entity_type_registered;
ALTER TABLE tasks ADD CONSTRAINT tasks_source_entity_type_registered CHECK (source_entity_type IS NULL OR source_entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView', 'LegalHold', 'RetentionCandidate', 'DataAccessRequest', 'ImportJob', 'ProblemReport', 'ErrorGroup', 'Processor', 'InterfaceConnection', 'BackupRun', 'RestoreTest', 'PersonnelDocument', 'FixedSubstitute', 'Representation', 'ReturnSummary', 'Location', 'LocationNote', 'RosterWeek', 'ShiftChange', 'KioskDevice', 'TimeRecord', 'PresenceStatusEntry', 'Shift', 'CorrectionRequest', 'PublicHoliday')) NOT VALID;
ALTER TABLE tasks VALIDATE CONSTRAINT tasks_source_entity_type_registered;
ALTER TABLE import_rows DROP CONSTRAINT IF EXISTS import_rows_target_entity_type_registered;
ALTER TABLE import_rows ADD CONSTRAINT import_rows_target_entity_type_registered CHECK (target_entity_type IS NULL OR target_entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView', 'LegalHold', 'RetentionCandidate', 'DataAccessRequest', 'ImportJob', 'ProblemReport', 'ErrorGroup', 'Processor', 'InterfaceConnection', 'BackupRun', 'RestoreTest', 'PersonnelDocument', 'FixedSubstitute', 'Representation', 'ReturnSummary', 'Location', 'LocationNote', 'RosterWeek', 'ShiftChange', 'KioskDevice', 'TimeRecord', 'PresenceStatusEntry', 'Shift', 'CorrectionRequest', 'PublicHoliday')) NOT VALID;
ALTER TABLE import_rows VALIDATE CONSTRAINT import_rows_target_entity_type_registered;

-- ── Decisions 8 (review 11's round) and 9: a hotel may only be stricter ──
-- `auth.kiosk.maxPinFailures` (fewer tries), `auth.kiosk.pinPauseSeconds` (a longer pause), `roster.ack.deadlineMode`
-- (a number of hours before the shift is stricter than "before the shift starts") and `roster.ack.deadlineHours` (more
-- hours). A hotel's newest value that is laxer than the central value in force now goes back to the central value
-- from now: a row with no value (settings are append-only). The defaults are those of the catalogue today.
SELECT set_config('app.scope', 'system', false);

INSERT INTO settings (id, key, unit_id, value, effective_from, reason, created_at, created_by_id)
SELECT gen_random_uuid(), h.key, h.unit_id, NULL, greatest(now(), h.effective_from + interval '1 millisecond'),
       'Step 6 part 4 (decisions 8 and 9): a hotel may only be stricter than the central value; back to it', now(), h.created_by_id
  FROM (
    SELECT DISTINCT ON (s.key, s.unit_id) s.key, s.unit_id, s.value, s.effective_from, s.created_by_id
      FROM settings s
     WHERE s.unit_id IS NOT NULL AND s.effective_from <= now()
       AND s.key IN ('auth.kiosk.maxPinFailures', 'auth.kiosk.pinPauseSeconds', 'roster.ack.deadlineMode', 'roster.ack.deadlineHours')
     ORDER BY s.key, s.unit_id, s.effective_from DESC
  ) h
  CROSS JOIN LATERAL (
    SELECT coalesce(
      (SELECT c.value FROM settings c WHERE c.key = h.key AND c.unit_id IS NULL AND c.effective_from <= now()
        ORDER BY c.effective_from DESC LIMIT 1),
      CASE h.key
        WHEN 'auth.kiosk.maxPinFailures' THEN '5'::jsonb
        WHEN 'auth.kiosk.pinPauseSeconds' THEN '60'::jsonb
        WHEN 'roster.ack.deadlineMode' THEN '"BEFORE_SHIFT_START"'::jsonb
        WHEN 'roster.ack.deadlineHours' THEN '24'::jsonb
      END) AS value
  ) central
 WHERE h.value IS NOT NULL
   AND ((h.key = 'auth.kiosk.maxPinFailures' AND (h.value #>> '{}')::int > (central.value #>> '{}')::int)
     OR (h.key = 'auth.kiosk.pinPauseSeconds' AND (h.value #>> '{}')::int < (central.value #>> '{}')::int)
     OR (h.key = 'roster.ack.deadlineMode' AND h.value #>> '{}' = 'BEFORE_SHIFT_START' AND central.value #>> '{}' = 'HOURS_BEFORE_SHIFT')
     OR (h.key = 'roster.ack.deadlineHours' AND (h.value #>> '{}')::int < (central.value #>> '{}')::int))
   AND true -- (tests narrow the statement to their hotel here)
;

SELECT set_config('app.scope', '', false);
