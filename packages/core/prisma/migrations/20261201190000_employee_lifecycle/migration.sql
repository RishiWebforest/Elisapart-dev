-- Build step 3, part 3 (docs/plans/employees.md, approved 1 Dec 2026 with the explicit yes): onboarding,
-- offboarding and representation. employees: when onboarding was finished and by whom, the checklist items
-- marked "does not apply" with their reasons (ON-2), and the deactivation after the exit (OF-3, OF-4).
-- fixed_substitutes: a person's fixed substitute in a hotel (RE-1). representations: a period in which the
-- substitute acts for the person (RE-2, RE-3); representation_items: what was taken over or done in it
-- (RE-4); return_summaries: what the person reads on return (RS-1, RS-2). The planned change of home hotel
-- (UT-1, UT-2) moved out of this step while building (see the plan's status block): no unit_transitions.
-- Undo: drop the four tables and the four enums, drop the five columns of employees.

ALTER TABLE employees
  ADD COLUMN onboarded_at              timestamptz(6),
  ADD COLUMN onboarded_by_id           uuid REFERENCES users (id),
  ADD COLUMN onboarding_not_applicable jsonb NOT NULL DEFAULT '{}',
  ADD COLUMN deactivated_at            timestamptz(6),
  ADD COLUMN deactivation_note         text,
  ADD CONSTRAINT employees_deactivation_note CHECK (deactivation_note IS NULL OR length(deactivation_note) <= 500);
-- People made before this step finished their onboarding long ago.
UPDATE employees SET onboarded_at = created_at WHERE lifecycle_status <> 'ONBOARDING';
UPDATE employees SET deactivated_at = updated_at WHERE lifecycle_status = 'DEACTIVATED';

CREATE TYPE representation_trigger AS ENUM ('MANUAL', 'VACATION', 'ILLNESS');
CREATE TYPE representation_status AS ENUM ('SCHEDULED', 'ACTIVE', 'ENDED', 'CANCELLED');
CREATE TYPE representation_item_kind AS ENUM ('TAKEN_OVER', 'ACTION');
CREATE TYPE return_summary_status AS ENUM ('PENDING', 'ACKNOWLEDGED');

-- ── fixed_substitutes (one per person and hotel at a time, AUTH-16, AUTH-23) ──
CREATE TABLE fixed_substitutes (
  id                         uuid           PRIMARY KEY,
  unit_id                    uuid           NOT NULL REFERENCES units (id),
  principal_user_id          uuid           NOT NULL REFERENCES users (id),
  substitute_user_id         uuid           NOT NULL REFERENCES users (id),
  covers_tasks_and_approvals boolean        NOT NULL DEFAULT true,
  valid_from                 date           NOT NULL,
  valid_to                   date,
  set_by_id                  uuid           REFERENCES users (id),
  reason                     text,
  created_at                 timestamptz(6) NOT NULL DEFAULT now(),
  version                    integer        NOT NULL DEFAULT 1,
  CONSTRAINT fixed_substitutes_not_self CHECK (principal_user_id <> substitute_user_id),
  CONSTRAINT fixed_substitutes_period CHECK (valid_to IS NULL OR valid_to > valid_from),
  CONSTRAINT fixed_substitutes_one EXCLUDE USING gist (unit_id WITH =, principal_user_id WITH =, daterange(valid_from, valid_to, '[)') WITH &&)
);
CREATE INDEX fixed_substitutes_substitute_idx ON fixed_substitutes (substitute_user_id);
REVOKE DELETE ON fixed_substitutes FROM elisapart_app;

-- ── representations (a period in which the substitute acts for the person) ──
CREATE TABLE representations (
  id                  uuid                   PRIMARY KEY,
  unit_id             uuid                   NOT NULL REFERENCES units (id),
  principal_user_id   uuid                   NOT NULL REFERENCES users (id),
  substitute_user_id  uuid                   NOT NULL REFERENCES users (id),
  fixed_substitute_id uuid                   REFERENCES fixed_substitutes (id),
  trigger             representation_trigger NOT NULL DEFAULT 'MANUAL',
  source_type         text,
  source_id           uuid,
  starts_at           timestamptz(6)         NOT NULL,
  ends_at             timestamptz(6),
  status              representation_status  NOT NULL DEFAULT 'SCHEDULED',
  activated_at        timestamptz(6),
  ended_at            timestamptz(6),
  end_reason          text,
  created_by_id       uuid                   REFERENCES users (id),
  created_at          timestamptz(6)         NOT NULL DEFAULT now(),
  version             integer                NOT NULL DEFAULT 1,
  CONSTRAINT representations_not_self CHECK (principal_user_id <> substitute_user_id),
  CONSTRAINT representations_period CHECK (ends_at IS NULL OR ends_at > starts_at),
  CONSTRAINT representations_one EXCLUDE USING gist (
    unit_id WITH =, principal_user_id WITH =, tstzrange(starts_at, ends_at, '[)') WITH &&
  ) WHERE (status IN ('SCHEDULED', 'ACTIVE'))
);
CREATE INDEX representations_substitute_idx ON representations (substitute_user_id, status);
CREATE INDEX representations_due_idx ON representations (status, starts_at);
REVOKE DELETE ON representations FROM elisapart_app;

CREATE TABLE representation_items (
  id                uuid                     PRIMARY KEY,
  unit_id           uuid                     NOT NULL REFERENCES units (id),
  representation_id uuid                     NOT NULL REFERENCES representations (id),
  entity_type       text                     NOT NULL,
  entity_id         uuid                     NOT NULL,
  kind              representation_item_kind NOT NULL,
  summary           text                     NOT NULL,
  occurred_at       timestamptz(6)           NOT NULL DEFAULT now(),
  completed_at      timestamptz(6)
);
CREATE INDEX representation_items_representation_idx ON representation_items (representation_id);
REVOKE DELETE ON representation_items FROM elisapart_app;

CREATE TABLE return_summaries (
  id                 uuid                  PRIMARY KEY,
  user_id            uuid                  NOT NULL REFERENCES users (id),
  period_from        timestamptz(6)        NOT NULL,
  period_to          timestamptz(6)        NOT NULL,
  representation_ids uuid[]                NOT NULL,
  content            jsonb                 NOT NULL,
  generated_at       timestamptz(6)        NOT NULL DEFAULT now(),
  status             return_summary_status NOT NULL DEFAULT 'PENDING',
  first_shown_at     timestamptz(6),
  acknowledged_at    timestamptz(6),
  reminded_at        timestamptz(6),
  CONSTRAINT return_summaries_once UNIQUE (user_id, period_to)
);
REVOKE DELETE ON return_summaries FROM elisapart_app;

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['fixed_substitutes', 'representations', 'representation_items'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I', t || '_scope', t);
    EXECUTE format('CREATE POLICY %I ON %I USING (app.unit_in_scope(unit_id)) WITH CHECK (app.unit_in_scope(unit_id))', t || '_scope', t);
  END LOOP;
END
$$;
-- A return summary is the person's own.
ALTER TABLE return_summaries ENABLE ROW LEVEL SECURITY;
ALTER TABLE return_summaries FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS return_summaries_person ON return_summaries;
CREATE POLICY return_summaries_person ON return_summaries USING (app.is_me(user_id)) WITH CHECK (app.is_me(user_id));
-- It is written when a representation ends, by who ends it or the hourly job: anyone may add one; only the
-- person reads and confirms it.
DROP POLICY IF EXISTS return_summaries_written ON return_summaries;
CREATE POLICY return_summaries_written ON return_summaries FOR INSERT WITH CHECK (true);

-- ── The record types FixedSubstitute, Representation, ReturnSummary (rule RT-2) ──
ALTER TABLE audit.entries DROP CONSTRAINT IF EXISTS entries_entity_type_registered;
ALTER TABLE audit.entries ADD CONSTRAINT entries_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView', 'LegalHold', 'RetentionCandidate', 'DataAccessRequest', 'ImportJob', 'ProblemReport', 'ErrorGroup', 'Processor', 'InterfaceConnection', 'BackupRun', 'RestoreTest', 'PersonnelDocument', 'FixedSubstitute', 'Representation', 'ReturnSummary'));
ALTER TABLE audit.entries DROP CONSTRAINT IF EXISTS entries_root_entity_type_registered;
ALTER TABLE audit.entries ADD CONSTRAINT entries_root_entity_type_registered CHECK (root_entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView', 'LegalHold', 'RetentionCandidate', 'DataAccessRequest', 'ImportJob', 'ProblemReport', 'ErrorGroup', 'Processor', 'InterfaceConnection', 'BackupRun', 'RestoreTest', 'PersonnelDocument', 'FixedSubstitute', 'Representation', 'ReturnSummary'));
ALTER TABLE audit.sensitive_access DROP CONSTRAINT IF EXISTS sensitive_access_entity_type_registered;
ALTER TABLE audit.sensitive_access ADD CONSTRAINT sensitive_access_entity_type_registered CHECK (entity_type IS NULL OR entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView', 'LegalHold', 'RetentionCandidate', 'DataAccessRequest', 'ImportJob', 'ProblemReport', 'ErrorGroup', 'Processor', 'InterfaceConnection', 'BackupRun', 'RestoreTest', 'PersonnelDocument', 'FixedSubstitute', 'Representation', 'ReturnSummary'));
ALTER TABLE process_numbers DROP CONSTRAINT IF EXISTS process_numbers_entity_type_registered;
ALTER TABLE process_numbers ADD CONSTRAINT process_numbers_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView', 'LegalHold', 'RetentionCandidate', 'DataAccessRequest', 'ImportJob', 'ProblemReport', 'ErrorGroup', 'Processor', 'InterfaceConnection', 'BackupRun', 'RestoreTest', 'PersonnelDocument', 'FixedSubstitute', 'Representation', 'ReturnSummary'));
ALTER TABLE notifications DROP CONSTRAINT IF EXISTS notifications_entity_type_registered;
ALTER TABLE notifications ADD CONSTRAINT notifications_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView', 'LegalHold', 'RetentionCandidate', 'DataAccessRequest', 'ImportJob', 'ProblemReport', 'ErrorGroup', 'Processor', 'InterfaceConnection', 'BackupRun', 'RestoreTest', 'PersonnelDocument', 'FixedSubstitute', 'Representation', 'ReturnSummary'));
ALTER TABLE reminders DROP CONSTRAINT IF EXISTS reminders_entity_type_registered;
ALTER TABLE reminders ADD CONSTRAINT reminders_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView', 'LegalHold', 'RetentionCandidate', 'DataAccessRequest', 'ImportJob', 'ProblemReport', 'ErrorGroup', 'Processor', 'InterfaceConnection', 'BackupRun', 'RestoreTest', 'PersonnelDocument', 'FixedSubstitute', 'Representation', 'ReturnSummary'));
ALTER TABLE file_links DROP CONSTRAINT IF EXISTS file_links_entity_type_registered;
ALTER TABLE file_links ADD CONSTRAINT file_links_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView', 'LegalHold', 'RetentionCandidate', 'DataAccessRequest', 'ImportJob', 'ProblemReport', 'ErrorGroup', 'Processor', 'InterfaceConnection', 'BackupRun', 'RestoreTest', 'PersonnelDocument', 'FixedSubstitute', 'Representation', 'ReturnSummary'));
ALTER TABLE upload_sessions DROP CONSTRAINT IF EXISTS upload_sessions_target_entity_type_registered;
ALTER TABLE upload_sessions ADD CONSTRAINT upload_sessions_target_entity_type_registered CHECK (target_entity_type IS NULL OR target_entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView', 'LegalHold', 'RetentionCandidate', 'DataAccessRequest', 'ImportJob', 'ProblemReport', 'ErrorGroup', 'Processor', 'InterfaceConnection', 'BackupRun', 'RestoreTest', 'PersonnelDocument', 'FixedSubstitute', 'Representation', 'ReturnSummary'));
ALTER TABLE comments DROP CONSTRAINT IF EXISTS comments_entity_type_registered;
ALTER TABLE comments ADD CONSTRAINT comments_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView', 'LegalHold', 'RetentionCandidate', 'DataAccessRequest', 'ImportJob', 'ProblemReport', 'ErrorGroup', 'Processor', 'InterfaceConnection', 'BackupRun', 'RestoreTest', 'PersonnelDocument', 'FixedSubstitute', 'Representation', 'ReturnSummary'));
ALTER TABLE acknowledgments DROP CONSTRAINT IF EXISTS acknowledgments_entity_type_registered;
ALTER TABLE acknowledgments ADD CONSTRAINT acknowledgments_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView', 'LegalHold', 'RetentionCandidate', 'DataAccessRequest', 'ImportJob', 'ProblemReport', 'ErrorGroup', 'Processor', 'InterfaceConnection', 'BackupRun', 'RestoreTest', 'PersonnelDocument', 'FixedSubstitute', 'Representation', 'ReturnSummary'));
ALTER TABLE approval_requests DROP CONSTRAINT IF EXISTS approval_requests_entity_type_registered;
ALTER TABLE approval_requests ADD CONSTRAINT approval_requests_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView', 'LegalHold', 'RetentionCandidate', 'DataAccessRequest', 'ImportJob', 'ProblemReport', 'ErrorGroup', 'Processor', 'InterfaceConnection', 'BackupRun', 'RestoreTest', 'PersonnelDocument', 'FixedSubstitute', 'Representation', 'ReturnSummary'));
ALTER TABLE search_documents DROP CONSTRAINT IF EXISTS search_documents_entity_type_registered;
ALTER TABLE search_documents ADD CONSTRAINT search_documents_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView', 'LegalHold', 'RetentionCandidate', 'DataAccessRequest', 'ImportJob', 'ProblemReport', 'ErrorGroup', 'Processor', 'InterfaceConnection', 'BackupRun', 'RestoreTest', 'PersonnelDocument', 'FixedSubstitute', 'Representation', 'ReturnSummary'));
ALTER TABLE retention_candidates DROP CONSTRAINT IF EXISTS retention_candidates_entity_type_registered;
ALTER TABLE retention_candidates ADD CONSTRAINT retention_candidates_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView', 'LegalHold', 'RetentionCandidate', 'DataAccessRequest', 'ImportJob', 'ProblemReport', 'ErrorGroup', 'Processor', 'InterfaceConnection', 'BackupRun', 'RestoreTest', 'PersonnelDocument', 'FixedSubstitute', 'Representation', 'ReturnSummary'));
