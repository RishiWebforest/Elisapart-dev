-- Build step 6, part 1 (docs/plans/time-clock.md, approved 16 Dec 2026 with the explicit yes, decision 13): the
-- reception phone and clocking. kiosk_devices: a hotel's registered reception phones (T-1, T-2; several per hotel,
-- decision 4); the device key is kept only as its hash. kiosk_pins: one active PIN per person across the group
-- (T-3; the digest is an HMAC with the server secret KIOSK_PIN_PEPPER, decision 3); only its revocation is ever
-- written after the insert. clock_events: every button pressed, append-only, unique by the id the device made
-- (X-19). time_records: the worked session, one row per version (structural choice 2 of the data model), the
-- current version the highest; time_record_pauses: the pauses of one version row, copied forward. The record
-- type KioskDevice (rule RT-2; the time record joins with part 3, with its history). Undo: drop the view, the five
-- tables, the enums, the functions and the foreign key on audit.security_events; the record-type checks with the
-- list of 20261203160000_roster_publication (the same statements without 'KioskDevice').

-- ── Enums ──
CREATE TYPE kiosk_device_status AS ENUM ('ACTIVE', 'REPLACED', 'REVOKED');
CREATE TYPE kiosk_pin_revoke_reason AS ENUM ('REASSIGNED', 'OFFBOARDED', 'COMPROMISED');
CREATE TYPE clock_event_type AS ENUM ('WORK_START', 'WORK_END', 'PAUSE_START', 'PAUSE_END');
CREATE TYPE clock_source AS ENUM ('KIOSK', 'OWN_PHONE', 'HOME_OFFICE_PHONE', 'SYSTEM');
CREATE TYPE clock_processing AS ENUM ('APPLIED', 'IGNORED_DUPLICATE_ACTION', 'CONFLICT');
CREATE TYPE clock_system_reason AS ENUM ('FORGOTTEN_PAUSE_AUTO_CLOSE', 'STALE_SESSION_AUTO_CLOSE');
CREATE TYPE time_source AS ENUM ('KIOSK', 'OWN_PHONE', 'HOME_OFFICE_PHONE', 'SYSTEM', 'CORRECTION', 'ADMIN');
CREATE TYPE time_auto_closed AS ENUM ('NONE', 'FORGOTTEN_PAUSE', 'STALE_SESSION');
CREATE TYPE time_version_reason AS ENUM ('CLOCK_EVENT', 'CORRECTION_APPROVED', 'ADMIN_EDIT', 'OFFLINE_SYNC', 'STALE_SESSION_AUTO_CLOSE', 'VOIDED');

-- ── kiosk_devices (a hotel's reception phones) ──
CREATE TABLE kiosk_devices (
  id                  uuid                PRIMARY KEY,
  unit_id             uuid                NOT NULL REFERENCES units (id),
  name                text                NOT NULL CONSTRAINT kiosk_devices_name CHECK (length(btrim(name)) BETWEEN 1 AND 60),
  status              kiosk_device_status NOT NULL DEFAULT 'ACTIVE',
  token_hash          bytea               NOT NULL CONSTRAINT kiosk_devices_token_hash_key UNIQUE,
  registered_by_id    uuid                NOT NULL REFERENCES users (id),
  registered_at       timestamptz(6)      NOT NULL DEFAULT now(),
  replaces_device_id  uuid                REFERENCES kiosk_devices (id),
  idle_return_seconds integer             NOT NULL DEFAULT 20 CONSTRAINT kiosk_devices_idle CHECK (idle_return_seconds BETWEEN 5 AND 120),
  display_locale      text                NOT NULL DEFAULT 'de',
  last_seen_at        timestamptz(6),
  app_version         text,
  pin_fail_count      integer             NOT NULL DEFAULT 0 CONSTRAINT kiosk_devices_fail_count CHECK (pin_fail_count >= 0),
  pin_paused_until    timestamptz(6),
  revoked_at          timestamptz(6),
  revoked_by_id       uuid                REFERENCES users (id),
  updated_at          timestamptz(6)      NOT NULL DEFAULT now(),
  updated_by_id       uuid                REFERENCES users (id),
  version             integer             NOT NULL DEFAULT 1,
  CONSTRAINT kiosk_devices_revoked CHECK ((status = 'ACTIVE') = (revoked_at IS NULL))
);
CREATE INDEX kiosk_devices_unit_idx ON kiosk_devices (unit_id, status);
REVOKE DELETE ON kiosk_devices FROM elisapart_app;

-- The reception phone is found by its key before its hotel is known (decision 13: this one function instead of the
-- system scope in code). It answers the device's id, hotel and status for one hash, nothing else. The scope is
-- switched for its one query and back (a function's own SET of app.scope needs a superuser); an error inside the
-- block undoes the switch with the block.
CREATE OR REPLACE FUNCTION app.kiosk_device_for_token(p_hash bytea)
  RETURNS TABLE (id uuid, unit_id uuid, status kiosk_device_status)
  LANGUAGE plpgsql AS $$
DECLARE
  before text := coalesce(current_setting('app.scope', true), '');
BEGIN
  PERFORM set_config('app.scope', 'system', true);
  RETURN QUERY SELECT d.id, d.unit_id, d.status FROM kiosk_devices d WHERE d.token_hash = p_hash;
  PERFORM set_config('app.scope', before, true);
END
$$;
REVOKE ALL ON FUNCTION app.kiosk_device_for_token(bytea) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.kiosk_device_for_token(bytea) TO elisapart_app;

ALTER TABLE audit.security_events
  ADD CONSTRAINT security_events_kiosk_device_id_fkey FOREIGN KEY (kiosk_device_id) REFERENCES kiosk_devices (id);

-- ── kiosk_pins (the group: a person may clock in several hotels) ──
CREATE TABLE kiosk_pins (
  id             uuid                    PRIMARY KEY,
  employee_id    uuid                    NOT NULL REFERENCES employees (id),
  pin_digest     bytea                   NOT NULL,
  pepper_key_id  text                    NOT NULL,
  assigned_by_id uuid                    NOT NULL REFERENCES users (id),
  assigned_at    timestamptz(6)          NOT NULL DEFAULT now(),
  revoked_at     timestamptz(6),
  revoked_by_id  uuid                    REFERENCES users (id),
  revoke_reason  kiosk_pin_revoke_reason,
  CONSTRAINT kiosk_pins_revoked CHECK ((revoked_at IS NULL) = (revoke_reason IS NULL))
);
CREATE UNIQUE INDEX kiosk_pins_active_digest_key ON kiosk_pins (pin_digest) WHERE revoked_at IS NULL;
CREATE UNIQUE INDEX kiosk_pins_active_employee_key ON kiosk_pins (employee_id) WHERE revoked_at IS NULL;
CREATE INDEX kiosk_pins_employee_idx ON kiosk_pins (employee_id);
REVOKE DELETE ON kiosk_pins FROM elisapart_app;

-- Only the revocation is written after the insert, and only once.
CREATE OR REPLACE FUNCTION app.kiosk_pin_update() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.revoked_at IS NOT NULL
     OR NEW.id IS DISTINCT FROM OLD.id OR NEW.employee_id IS DISTINCT FROM OLD.employee_id
     OR NEW.pin_digest IS DISTINCT FROM OLD.pin_digest OR NEW.pepper_key_id IS DISTINCT FROM OLD.pepper_key_id
     OR NEW.assigned_by_id IS DISTINCT FROM OLD.assigned_by_id OR NEW.assigned_at IS DISTINCT FROM OLD.assigned_at THEN
    RAISE EXCEPTION 'KIOSK_PIN_LOCKED: only an active PIN is revoked, once' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
DROP TRIGGER IF EXISTS kiosk_pins_update ON kiosk_pins;
CREATE TRIGGER kiosk_pins_update BEFORE UPDATE ON kiosk_pins FOR EACH ROW EXECUTE FUNCTION app.kiosk_pin_update();

-- ── clock_events (append-only) ──
CREATE TABLE clock_events (
  id                   uuid                PRIMARY KEY,
  unit_id              uuid                NOT NULL REFERENCES units (id),
  client_event_id      uuid                NOT NULL CONSTRAINT clock_events_client_event_id_key UNIQUE,
  employee_id          uuid                NOT NULL REFERENCES employees (id),
  event_type           clock_event_type    NOT NULL,
  source               clock_source        NOT NULL,
  kiosk_device_id      uuid                REFERENCES kiosk_devices (id),
  occurred_at          timestamptz(6)      NOT NULL,
  device_recorded_at   timestamptz(6),
  received_at          timestamptz(6)      NOT NULL DEFAULT now(),
  captured_offline     boolean             NOT NULL DEFAULT false,
  sync_batch_id        uuid,
  clock_skew_seconds   integer,
  pin_verified_offline boolean             NOT NULL DEFAULT false,
  processing           clock_processing    NOT NULL DEFAULT 'APPLIED',
  system_reason        clock_system_reason,
  created_by_id        uuid                REFERENCES users (id),
  CONSTRAINT clock_events_work_source CHECK (event_type NOT IN ('WORK_START', 'WORK_END') OR source IN ('KIOSK', 'HOME_OFFICE_PHONE', 'SYSTEM')),
  CONSTRAINT clock_events_kiosk_device CHECK ((source = 'KIOSK') = (kiosk_device_id IS NOT NULL)),
  CONSTRAINT clock_events_system_reason CHECK ((source = 'SYSTEM') = (system_reason IS NOT NULL))
);
CREATE INDEX clock_events_employee_idx ON clock_events (employee_id, occurred_at);
CREATE INDEX clock_events_unit_idx ON clock_events (unit_id, occurred_at);
REVOKE UPDATE, DELETE ON clock_events FROM elisapart_app;

-- ── time_records (one row per version; append-only) ──
CREATE TABLE time_records (
  id                       uuid                PRIMARY KEY,
  record_key               uuid                NOT NULL,
  version_no               integer             NOT NULL CONSTRAINT time_records_version_no CHECK (version_no >= 1),
  unit_id                  uuid                NOT NULL REFERENCES units (id),
  employee_id              uuid                NOT NULL REFERENCES employees (id),
  work_date                date                NOT NULL,
  unit_department_id       uuid                REFERENCES unit_departments (id),
  shift_key                uuid,
  planned_start_at         timestamptz(6),
  planned_end_at           timestamptz(6),
  start_at                 timestamptz(6)      NOT NULL,
  end_at                   timestamptz(6),
  is_home_office           boolean             NOT NULL DEFAULT false,
  start_source             time_source         NOT NULL,
  end_source               time_source,
  captured_offline         boolean             NOT NULL DEFAULT false,
  no_shift_planned         boolean             NOT NULL DEFAULT false,
  pause_minutes            integer             NOT NULL DEFAULT 0 CONSTRAINT time_records_pause CHECK (pause_minutes >= 0),
  worked_minutes           integer             CONSTRAINT time_records_worked CHECK (worked_minutes IS NULL OR worked_minutes >= 0),
  late_minutes             integer             NOT NULL DEFAULT 0 CONSTRAINT time_records_late CHECK (late_minutes >= 0),
  tolerance_minutes        integer             NOT NULL,
  late_beyond_tolerance    boolean             NOT NULL DEFAULT false,
  auto_closed              time_auto_closed    NOT NULL DEFAULT 'NONE',
  version_reason           time_version_reason NOT NULL,
  caused_by_clock_event_id uuid                REFERENCES clock_events (id),
  caused_by_correction_id  uuid,
  created_at               timestamptz(6)      NOT NULL DEFAULT now(),
  created_by_id            uuid                REFERENCES users (id),
  CONSTRAINT time_records_key_version_key UNIQUE (record_key, version_no),
  CONSTRAINT time_records_end CHECK (end_at IS NULL OR end_at >= start_at),
  CONSTRAINT time_records_end_source CHECK ((end_at IS NULL) = (end_source IS NULL)),
  CONSTRAINT time_records_planned CHECK ((planned_start_at IS NULL) = (planned_end_at IS NULL)),
  CONSTRAINT time_records_shift CHECK (no_shift_planned = (shift_key IS NULL))
);
CREATE INDEX time_records_employee_idx ON time_records (employee_id, work_date);
CREATE INDEX time_records_unit_idx ON time_records (unit_id, work_date);
REVOKE UPDATE, DELETE ON time_records FROM elisapart_app;

-- A record keeps its person, hotel and day across its versions.
CREATE OR REPLACE FUNCTION app.time_record_same_record() RETURNS trigger
  LANGUAGE plpgsql AS $$
DECLARE
  first time_records%ROWTYPE;
BEGIN
  IF NEW.version_no = 1 THEN
    RETURN NEW;
  END IF;
  SELECT * INTO first FROM time_records WHERE record_key = NEW.record_key AND version_no = 1;
  IF first.id IS NULL OR first.unit_id IS DISTINCT FROM NEW.unit_id OR first.employee_id IS DISTINCT FROM NEW.employee_id THEN
    RAISE EXCEPTION 'TIME_RECORD_KEY_MISMATCH' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
DROP TRIGGER IF EXISTS time_records_same_record ON time_records;
CREATE TRIGGER time_records_same_record BEFORE INSERT ON time_records FOR EACH ROW EXECUTE FUNCTION app.time_record_same_record();

-- ── time_record_pauses (the pauses of one version row) ──
CREATE TABLE time_record_pauses (
  id             uuid             PRIMARY KEY,
  unit_id        uuid             NOT NULL REFERENCES units (id),
  time_record_id uuid             NOT NULL REFERENCES time_records (id),
  start_at       timestamptz(6)   NOT NULL,
  end_at         timestamptz(6),
  start_source   time_source      NOT NULL,
  end_source     time_source,
  auto_closed    time_auto_closed NOT NULL DEFAULT 'NONE',
  CONSTRAINT time_record_pauses_end CHECK (end_at IS NULL OR end_at >= start_at),
  CONSTRAINT time_record_pauses_end_source CHECK ((end_at IS NULL) = (end_source IS NULL))
);
CREATE INDEX time_record_pauses_record_idx ON time_record_pauses (time_record_id);
REVOKE UPDATE, DELETE ON time_record_pauses FROM elisapart_app;

-- A pause lies inside its session and belongs to the record's hotel.
CREATE OR REPLACE FUNCTION app.time_pause_in_session() RETURNS trigger
  LANGUAGE plpgsql AS $$
DECLARE
  r time_records%ROWTYPE;
BEGIN
  SELECT * INTO r FROM time_records WHERE id = NEW.time_record_id;
  IF r.unit_id IS DISTINCT FROM NEW.unit_id OR NEW.start_at < r.start_at
     OR (r.end_at IS NOT NULL AND (NEW.end_at IS NULL OR NEW.end_at > r.end_at)) THEN
    RAISE EXCEPTION 'PAUSE_NOT_IN_SESSION' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
DROP TRIGGER IF EXISTS time_record_pauses_in_session ON time_record_pauses;
CREATE TRIGGER time_record_pauses_in_session BEFORE INSERT ON time_record_pauses FOR EACH ROW EXECUTE FUNCTION app.time_pause_in_session();

-- The current version of each record, without voided ones (read in the caller's scope).
CREATE OR REPLACE VIEW time_record_current WITH (security_invoker = true) AS
  SELECT c.* FROM (
    SELECT DISTINCT ON (t.record_key) t.* FROM time_records t ORDER BY t.record_key, t.version_no DESC
  ) c WHERE c.version_reason <> 'VOIDED';
GRANT SELECT ON time_record_current TO elisapart_app;

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['kiosk_devices', 'clock_events', 'time_records', 'time_record_pauses'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I', t || '_scope', t);
    EXECUTE format('CREATE POLICY %I ON %I USING (app.unit_in_scope(unit_id)) WITH CHECK (app.unit_in_scope(unit_id))', t || '_scope', t);
  END LOOP;
END
$$;

-- ── The record type KioskDevice (rule RT-2; generated by scripts/record-types-sql.ts) ──
ALTER TABLE audit.entries DROP CONSTRAINT IF EXISTS entries_entity_type_registered;
ALTER TABLE audit.entries ADD CONSTRAINT entries_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView', 'LegalHold', 'RetentionCandidate', 'DataAccessRequest', 'ImportJob', 'ProblemReport', 'ErrorGroup', 'Processor', 'InterfaceConnection', 'BackupRun', 'RestoreTest', 'PersonnelDocument', 'FixedSubstitute', 'Representation', 'ReturnSummary', 'Location', 'LocationNote', 'RosterWeek', 'ShiftChange', 'KioskDevice')) NOT VALID;
ALTER TABLE audit.entries VALIDATE CONSTRAINT entries_entity_type_registered;
ALTER TABLE audit.entries DROP CONSTRAINT IF EXISTS entries_root_entity_type_registered;
ALTER TABLE audit.entries ADD CONSTRAINT entries_root_entity_type_registered CHECK (root_entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView', 'LegalHold', 'RetentionCandidate', 'DataAccessRequest', 'ImportJob', 'ProblemReport', 'ErrorGroup', 'Processor', 'InterfaceConnection', 'BackupRun', 'RestoreTest', 'PersonnelDocument', 'FixedSubstitute', 'Representation', 'ReturnSummary', 'Location', 'LocationNote', 'RosterWeek', 'ShiftChange', 'KioskDevice')) NOT VALID;
ALTER TABLE audit.entries VALIDATE CONSTRAINT entries_root_entity_type_registered;
ALTER TABLE audit.sensitive_access DROP CONSTRAINT IF EXISTS sensitive_access_entity_type_registered;
ALTER TABLE audit.sensitive_access ADD CONSTRAINT sensitive_access_entity_type_registered CHECK (entity_type IS NULL OR entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView', 'LegalHold', 'RetentionCandidate', 'DataAccessRequest', 'ImportJob', 'ProblemReport', 'ErrorGroup', 'Processor', 'InterfaceConnection', 'BackupRun', 'RestoreTest', 'PersonnelDocument', 'FixedSubstitute', 'Representation', 'ReturnSummary', 'Location', 'LocationNote', 'RosterWeek', 'ShiftChange', 'KioskDevice')) NOT VALID;
ALTER TABLE audit.sensitive_access VALIDATE CONSTRAINT sensitive_access_entity_type_registered;
ALTER TABLE process_numbers DROP CONSTRAINT IF EXISTS process_numbers_entity_type_registered;
ALTER TABLE process_numbers ADD CONSTRAINT process_numbers_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView', 'LegalHold', 'RetentionCandidate', 'DataAccessRequest', 'ImportJob', 'ProblemReport', 'ErrorGroup', 'Processor', 'InterfaceConnection', 'BackupRun', 'RestoreTest', 'PersonnelDocument', 'FixedSubstitute', 'Representation', 'ReturnSummary', 'Location', 'LocationNote', 'RosterWeek', 'ShiftChange', 'KioskDevice')) NOT VALID;
ALTER TABLE process_numbers VALIDATE CONSTRAINT process_numbers_entity_type_registered;
ALTER TABLE notifications DROP CONSTRAINT IF EXISTS notifications_entity_type_registered;
ALTER TABLE notifications ADD CONSTRAINT notifications_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView', 'LegalHold', 'RetentionCandidate', 'DataAccessRequest', 'ImportJob', 'ProblemReport', 'ErrorGroup', 'Processor', 'InterfaceConnection', 'BackupRun', 'RestoreTest', 'PersonnelDocument', 'FixedSubstitute', 'Representation', 'ReturnSummary', 'Location', 'LocationNote', 'RosterWeek', 'ShiftChange', 'KioskDevice')) NOT VALID;
ALTER TABLE notifications VALIDATE CONSTRAINT notifications_entity_type_registered;
ALTER TABLE reminders DROP CONSTRAINT IF EXISTS reminders_entity_type_registered;
ALTER TABLE reminders ADD CONSTRAINT reminders_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView', 'LegalHold', 'RetentionCandidate', 'DataAccessRequest', 'ImportJob', 'ProblemReport', 'ErrorGroup', 'Processor', 'InterfaceConnection', 'BackupRun', 'RestoreTest', 'PersonnelDocument', 'FixedSubstitute', 'Representation', 'ReturnSummary', 'Location', 'LocationNote', 'RosterWeek', 'ShiftChange', 'KioskDevice')) NOT VALID;
ALTER TABLE reminders VALIDATE CONSTRAINT reminders_entity_type_registered;
ALTER TABLE file_links DROP CONSTRAINT IF EXISTS file_links_entity_type_registered;
ALTER TABLE file_links ADD CONSTRAINT file_links_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView', 'LegalHold', 'RetentionCandidate', 'DataAccessRequest', 'ImportJob', 'ProblemReport', 'ErrorGroup', 'Processor', 'InterfaceConnection', 'BackupRun', 'RestoreTest', 'PersonnelDocument', 'FixedSubstitute', 'Representation', 'ReturnSummary', 'Location', 'LocationNote', 'RosterWeek', 'ShiftChange', 'KioskDevice')) NOT VALID;
ALTER TABLE file_links VALIDATE CONSTRAINT file_links_entity_type_registered;
ALTER TABLE upload_sessions DROP CONSTRAINT IF EXISTS upload_sessions_target_entity_type_registered;
ALTER TABLE upload_sessions ADD CONSTRAINT upload_sessions_target_entity_type_registered CHECK (target_entity_type IS NULL OR target_entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView', 'LegalHold', 'RetentionCandidate', 'DataAccessRequest', 'ImportJob', 'ProblemReport', 'ErrorGroup', 'Processor', 'InterfaceConnection', 'BackupRun', 'RestoreTest', 'PersonnelDocument', 'FixedSubstitute', 'Representation', 'ReturnSummary', 'Location', 'LocationNote', 'RosterWeek', 'ShiftChange', 'KioskDevice')) NOT VALID;
ALTER TABLE upload_sessions VALIDATE CONSTRAINT upload_sessions_target_entity_type_registered;
ALTER TABLE comments DROP CONSTRAINT IF EXISTS comments_entity_type_registered;
ALTER TABLE comments ADD CONSTRAINT comments_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView', 'LegalHold', 'RetentionCandidate', 'DataAccessRequest', 'ImportJob', 'ProblemReport', 'ErrorGroup', 'Processor', 'InterfaceConnection', 'BackupRun', 'RestoreTest', 'PersonnelDocument', 'FixedSubstitute', 'Representation', 'ReturnSummary', 'Location', 'LocationNote', 'RosterWeek', 'ShiftChange', 'KioskDevice')) NOT VALID;
ALTER TABLE comments VALIDATE CONSTRAINT comments_entity_type_registered;
ALTER TABLE acknowledgments DROP CONSTRAINT IF EXISTS acknowledgments_entity_type_registered;
ALTER TABLE acknowledgments ADD CONSTRAINT acknowledgments_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView', 'LegalHold', 'RetentionCandidate', 'DataAccessRequest', 'ImportJob', 'ProblemReport', 'ErrorGroup', 'Processor', 'InterfaceConnection', 'BackupRun', 'RestoreTest', 'PersonnelDocument', 'FixedSubstitute', 'Representation', 'ReturnSummary', 'Location', 'LocationNote', 'RosterWeek', 'ShiftChange', 'KioskDevice')) NOT VALID;
ALTER TABLE acknowledgments VALIDATE CONSTRAINT acknowledgments_entity_type_registered;
ALTER TABLE approval_requests DROP CONSTRAINT IF EXISTS approval_requests_entity_type_registered;
ALTER TABLE approval_requests ADD CONSTRAINT approval_requests_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView', 'LegalHold', 'RetentionCandidate', 'DataAccessRequest', 'ImportJob', 'ProblemReport', 'ErrorGroup', 'Processor', 'InterfaceConnection', 'BackupRun', 'RestoreTest', 'PersonnelDocument', 'FixedSubstitute', 'Representation', 'ReturnSummary', 'Location', 'LocationNote', 'RosterWeek', 'ShiftChange', 'KioskDevice')) NOT VALID;
ALTER TABLE approval_requests VALIDATE CONSTRAINT approval_requests_entity_type_registered;
ALTER TABLE search_documents DROP CONSTRAINT IF EXISTS search_documents_entity_type_registered;
ALTER TABLE search_documents ADD CONSTRAINT search_documents_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView', 'LegalHold', 'RetentionCandidate', 'DataAccessRequest', 'ImportJob', 'ProblemReport', 'ErrorGroup', 'Processor', 'InterfaceConnection', 'BackupRun', 'RestoreTest', 'PersonnelDocument', 'FixedSubstitute', 'Representation', 'ReturnSummary', 'Location', 'LocationNote', 'RosterWeek', 'ShiftChange', 'KioskDevice')) NOT VALID;
ALTER TABLE search_documents VALIDATE CONSTRAINT search_documents_entity_type_registered;
ALTER TABLE retention_candidates DROP CONSTRAINT IF EXISTS retention_candidates_entity_type_registered;
ALTER TABLE retention_candidates ADD CONSTRAINT retention_candidates_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView', 'LegalHold', 'RetentionCandidate', 'DataAccessRequest', 'ImportJob', 'ProblemReport', 'ErrorGroup', 'Processor', 'InterfaceConnection', 'BackupRun', 'RestoreTest', 'PersonnelDocument', 'FixedSubstitute', 'Representation', 'ReturnSummary', 'Location', 'LocationNote', 'RosterWeek', 'ShiftChange', 'KioskDevice')) NOT VALID;
ALTER TABLE retention_candidates VALIDATE CONSTRAINT retention_candidates_entity_type_registered;
ALTER TABLE representation_items DROP CONSTRAINT IF EXISTS representation_items_entity_type_registered;
ALTER TABLE representation_items ADD CONSTRAINT representation_items_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView', 'LegalHold', 'RetentionCandidate', 'DataAccessRequest', 'ImportJob', 'ProblemReport', 'ErrorGroup', 'Processor', 'InterfaceConnection', 'BackupRun', 'RestoreTest', 'PersonnelDocument', 'FixedSubstitute', 'Representation', 'ReturnSummary', 'Location', 'LocationNote', 'RosterWeek', 'ShiftChange', 'KioskDevice')) NOT VALID;
ALTER TABLE representation_items VALIDATE CONSTRAINT representation_items_entity_type_registered;
ALTER TABLE representations DROP CONSTRAINT IF EXISTS representations_source_type_registered;
ALTER TABLE representations ADD CONSTRAINT representations_source_type_registered CHECK (source_type IS NULL OR source_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView', 'LegalHold', 'RetentionCandidate', 'DataAccessRequest', 'ImportJob', 'ProblemReport', 'ErrorGroup', 'Processor', 'InterfaceConnection', 'BackupRun', 'RestoreTest', 'PersonnelDocument', 'FixedSubstitute', 'Representation', 'ReturnSummary', 'Location', 'LocationNote', 'RosterWeek', 'ShiftChange', 'KioskDevice')) NOT VALID;
ALTER TABLE representations VALIDATE CONSTRAINT representations_source_type_registered;
ALTER TABLE tasks DROP CONSTRAINT IF EXISTS tasks_source_entity_type_registered;
ALTER TABLE tasks ADD CONSTRAINT tasks_source_entity_type_registered CHECK (source_entity_type IS NULL OR source_entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView', 'LegalHold', 'RetentionCandidate', 'DataAccessRequest', 'ImportJob', 'ProblemReport', 'ErrorGroup', 'Processor', 'InterfaceConnection', 'BackupRun', 'RestoreTest', 'PersonnelDocument', 'FixedSubstitute', 'Representation', 'ReturnSummary', 'Location', 'LocationNote', 'RosterWeek', 'ShiftChange', 'KioskDevice')) NOT VALID;
ALTER TABLE tasks VALIDATE CONSTRAINT tasks_source_entity_type_registered;
ALTER TABLE import_rows DROP CONSTRAINT IF EXISTS import_rows_target_entity_type_registered;
ALTER TABLE import_rows ADD CONSTRAINT import_rows_target_entity_type_registered CHECK (target_entity_type IS NULL OR target_entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView', 'LegalHold', 'RetentionCandidate', 'DataAccessRequest', 'ImportJob', 'ProblemReport', 'ErrorGroup', 'Processor', 'InterfaceConnection', 'BackupRun', 'RestoreTest', 'PersonnelDocument', 'FixedSubstitute', 'Representation', 'ReturnSummary', 'Location', 'LocationNote', 'RosterWeek', 'ShiftChange', 'KioskDevice')) NOT VALID;
ALTER TABLE import_rows VALIDATE CONSTRAINT import_rows_target_entity_type_registered;
