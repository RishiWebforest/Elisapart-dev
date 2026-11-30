-- Slice 2h part 2 (docs/plans/shared-services-2h.md, approved 30 Nov 2026): the processor register and
-- the interfaces. processors: every outside service that receives personal data, for the whole group, with
-- purpose, which data, place of processing, the agreement's date, the next review and its state; its two
-- documents are files on it (decision D-4). interface_connections: one row per interface of the list in
-- code, for the group or a hotel: on or off, automatic or manual, the health from the regular check, how
-- it runs here, the outage told once (D-1 to D-3). A trigger keeps an interface that sends personal data
-- switched off until its processor is documented; core services are not blocked (D-5). The record-type
-- checks are renewed for Processor and InterfaceConnection (explicit yes of 30 Nov 2026).
-- Undo: drop interface_connections with its trigger and app.check_interface_processor, processors, and the
-- enums interface_health, interface_mode and processor_state; renew the record-type checks with the list before.

CREATE TYPE processor_state AS ENUM ('DOCUMENTED', 'DOCUMENTATION_MISSING', 'RETIRED');
CREATE TYPE interface_mode AS ENUM ('AUTOMATIC', 'MANUAL');
CREATE TYPE interface_health AS ENUM ('OK', 'ERROR', 'UNKNOWN');

CREATE TABLE processors (
  id                  uuid            PRIMARY KEY,
  name                text            NOT NULL CONSTRAINT processors_name CHECK (char_length(btrim(name)) BETWEEN 1 AND 120),
  kind                text            NOT NULL CONSTRAINT processors_kind CHECK (kind ~ '^[a-z][a-z0-9-]*$'),
  provider            text,
  purpose             text            NOT NULL CONSTRAINT processors_purpose CHECK (char_length(btrim(purpose)) BETWEEN 1 AND 500),
  data_categories     text            NOT NULL CONSTRAINT processors_data CHECK (char_length(btrim(data_categories)) BETWEEN 1 AND 500),
  location            text,
  agreement_signed_on date,
  review_due_on       date,
  state               processor_state NOT NULL DEFAULT 'DOCUMENTATION_MISSING',
  core_key            text            CONSTRAINT processors_core_key_key UNIQUE,
  created_at          timestamptz(6)  NOT NULL DEFAULT now(),
  created_by_id       uuid            REFERENCES users (id),
  updated_at          timestamptz(6)  NOT NULL DEFAULT now(),
  updated_by_id       uuid            REFERENCES users (id),
  version             integer         NOT NULL DEFAULT 1,
  CONSTRAINT processors_documented CHECK (state <> 'DOCUMENTED' OR agreement_signed_on IS NOT NULL)
);
CREATE UNIQUE INDEX processors_name_key ON processors (lower(btrim(name)));
REVOKE DELETE ON processors FROM elisapart_app;

CREATE TABLE interface_connections (
  id                   uuid             PRIMARY KEY,
  interface_key        text             NOT NULL CONSTRAINT interface_connections_key CHECK (interface_key ~ '^[a-z][a-z0-9-]*$'),
  unit_id              uuid             REFERENCES units (id),
  active               boolean          NOT NULL DEFAULT true,
  mode                 interface_mode   NOT NULL DEFAULT 'AUTOMATIC',
  health               interface_health NOT NULL DEFAULT 'UNKNOWN',
  runs_as              text,
  core                 boolean          NOT NULL DEFAULT false,
  sends_personal_data  boolean          NOT NULL DEFAULT false,
  last_check_at        timestamptz(6),
  last_success_at      timestamptz(6),
  last_error_at        timestamptz(6),
  last_error           text,
  consecutive_failures integer          NOT NULL DEFAULT 0,
  outage_notified_at   timestamptz(6),
  processor_id         uuid             REFERENCES processors (id),
  version              integer          NOT NULL DEFAULT 1
);
CREATE UNIQUE INDEX interface_connections_key_unit ON interface_connections (interface_key, coalesce(unit_id, '00000000-0000-0000-0000-000000000000'::uuid));
REVOKE DELETE ON interface_connections FROM elisapart_app;

-- Processor register and interfaces (slice 2h part 2; PLAT-74, PLAT-50): the rules that hold whatever the
-- services do. The register is the Super Admin's (admin.processors_manage, group level). An interface
-- connection of the group is readable by everyone signed in (the service decides who sees the page), a
-- hotel's in its hotel; both are written at group level and by the system (the regular check).
ALTER TABLE processors ENABLE ROW LEVEL SECURITY;
ALTER TABLE processors FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS processors_group ON processors;
CREATE POLICY processors_group ON processors USING (app.group_level()) WITH CHECK (app.group_level());

ALTER TABLE interface_connections ENABLE ROW LEVEL SECURITY;
ALTER TABLE interface_connections FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS interface_connections_read ON interface_connections;
CREATE POLICY interface_connections_read ON interface_connections FOR SELECT
  USING (unit_id IS NULL OR app.unit_in_scope(unit_id));
DROP POLICY IF EXISTS interface_connections_insert ON interface_connections;
CREATE POLICY interface_connections_insert ON interface_connections FOR INSERT WITH CHECK (app.group_level());
DROP POLICY IF EXISTS interface_connections_update ON interface_connections;
CREATE POLICY interface_connections_update ON interface_connections FOR UPDATE
  USING (app.group_level()) WITH CHECK (app.group_level());

-- D-5: no data to a service before it is documented. An interface that sends personal data outside and
-- is not a core service is switched on only while its processor is documented.
CREATE OR REPLACE FUNCTION app.check_interface_processor() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.active AND NEW.sends_personal_data AND NOT NEW.core THEN
    IF NEW.processor_id IS NULL OR NOT EXISTS (SELECT 1 FROM processors p WHERE p.id = NEW.processor_id AND p.state = 'DOCUMENTED') THEN
      RAISE EXCEPTION 'PROCESSOR_NOT_DOCUMENTED' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
DROP TRIGGER IF EXISTS interface_connections_processor ON interface_connections;
CREATE TRIGGER interface_connections_processor BEFORE INSERT OR UPDATE ON interface_connections
  FOR EACH ROW EXECUTE FUNCTION app.check_interface_processor();

-- ── The record-type checks, renewed (scripts/record-types-sql.ts) ──
ALTER TABLE audit.entries DROP CONSTRAINT IF EXISTS entries_entity_type_registered;
ALTER TABLE audit.entries ADD CONSTRAINT entries_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView', 'LegalHold', 'RetentionCandidate', 'DataAccessRequest', 'ImportJob', 'ProblemReport', 'ErrorGroup', 'Processor', 'InterfaceConnection'));
ALTER TABLE audit.entries DROP CONSTRAINT IF EXISTS entries_root_entity_type_registered;
ALTER TABLE audit.entries ADD CONSTRAINT entries_root_entity_type_registered CHECK (root_entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView', 'LegalHold', 'RetentionCandidate', 'DataAccessRequest', 'ImportJob', 'ProblemReport', 'ErrorGroup', 'Processor', 'InterfaceConnection'));
ALTER TABLE audit.sensitive_access DROP CONSTRAINT IF EXISTS sensitive_access_entity_type_registered;
ALTER TABLE audit.sensitive_access ADD CONSTRAINT sensitive_access_entity_type_registered CHECK (entity_type IS NULL OR entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView', 'LegalHold', 'RetentionCandidate', 'DataAccessRequest', 'ImportJob', 'ProblemReport', 'ErrorGroup', 'Processor', 'InterfaceConnection'));
ALTER TABLE process_numbers DROP CONSTRAINT IF EXISTS process_numbers_entity_type_registered;
ALTER TABLE process_numbers ADD CONSTRAINT process_numbers_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView', 'LegalHold', 'RetentionCandidate', 'DataAccessRequest', 'ImportJob', 'ProblemReport', 'ErrorGroup', 'Processor', 'InterfaceConnection'));
ALTER TABLE notifications DROP CONSTRAINT IF EXISTS notifications_entity_type_registered;
ALTER TABLE notifications ADD CONSTRAINT notifications_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView', 'LegalHold', 'RetentionCandidate', 'DataAccessRequest', 'ImportJob', 'ProblemReport', 'ErrorGroup', 'Processor', 'InterfaceConnection'));
ALTER TABLE reminders DROP CONSTRAINT IF EXISTS reminders_entity_type_registered;
ALTER TABLE reminders ADD CONSTRAINT reminders_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView', 'LegalHold', 'RetentionCandidate', 'DataAccessRequest', 'ImportJob', 'ProblemReport', 'ErrorGroup', 'Processor', 'InterfaceConnection'));
ALTER TABLE file_links DROP CONSTRAINT IF EXISTS file_links_entity_type_registered;
ALTER TABLE file_links ADD CONSTRAINT file_links_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView', 'LegalHold', 'RetentionCandidate', 'DataAccessRequest', 'ImportJob', 'ProblemReport', 'ErrorGroup', 'Processor', 'InterfaceConnection'));
ALTER TABLE upload_sessions DROP CONSTRAINT IF EXISTS upload_sessions_target_entity_type_registered;
ALTER TABLE upload_sessions ADD CONSTRAINT upload_sessions_target_entity_type_registered CHECK (target_entity_type IS NULL OR target_entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView', 'LegalHold', 'RetentionCandidate', 'DataAccessRequest', 'ImportJob', 'ProblemReport', 'ErrorGroup', 'Processor', 'InterfaceConnection'));
ALTER TABLE comments DROP CONSTRAINT IF EXISTS comments_entity_type_registered;
ALTER TABLE comments ADD CONSTRAINT comments_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView', 'LegalHold', 'RetentionCandidate', 'DataAccessRequest', 'ImportJob', 'ProblemReport', 'ErrorGroup', 'Processor', 'InterfaceConnection'));
ALTER TABLE acknowledgments DROP CONSTRAINT IF EXISTS acknowledgments_entity_type_registered;
ALTER TABLE acknowledgments ADD CONSTRAINT acknowledgments_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView', 'LegalHold', 'RetentionCandidate', 'DataAccessRequest', 'ImportJob', 'ProblemReport', 'ErrorGroup', 'Processor', 'InterfaceConnection'));
ALTER TABLE approval_requests DROP CONSTRAINT IF EXISTS approval_requests_entity_type_registered;
ALTER TABLE approval_requests ADD CONSTRAINT approval_requests_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView', 'LegalHold', 'RetentionCandidate', 'DataAccessRequest', 'ImportJob', 'ProblemReport', 'ErrorGroup', 'Processor', 'InterfaceConnection'));
ALTER TABLE search_documents DROP CONSTRAINT IF EXISTS search_documents_entity_type_registered;
ALTER TABLE search_documents ADD CONSTRAINT search_documents_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView', 'LegalHold', 'RetentionCandidate', 'DataAccessRequest', 'ImportJob', 'ProblemReport', 'ErrorGroup', 'Processor', 'InterfaceConnection'));
ALTER TABLE retention_candidates DROP CONSTRAINT IF EXISTS retention_candidates_entity_type_registered;
ALTER TABLE retention_candidates ADD CONSTRAINT retention_candidates_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView', 'LegalHold', 'RetentionCandidate', 'DataAccessRequest', 'ImportJob', 'ProblemReport', 'ErrorGroup', 'Processor', 'InterfaceConnection'));
