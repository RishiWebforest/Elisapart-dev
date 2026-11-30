-- Slice 2g part 2 (docs/plans/shared-services-2g.md, approved 30 Nov 2026): a person's request for their
-- data and the person export. data_access_requests: who asked, how (in the portal, or entered by the
-- Super Admin with a reference), when, the answer-by day, open, answered (with the day it was handed
-- over and the export) or withdrawn; one open request per person (decision D-4). The export itself is an
-- export job of kind `person` with the new format ZIP (D-5). The record-type checks are renewed for
-- DataAccessRequest (explicit yes of 30 Nov 2026).
-- Undo: drop data_access_requests and the enums data_access_state and data_access_source; rename the
-- type export_format back without ZIP (no row uses it); renew the record-type checks with the list before.

ALTER TYPE export_format ADD VALUE IF NOT EXISTS 'ZIP';

CREATE TYPE data_access_source AS ENUM ('PORTAL', 'ENTERED');
CREATE TYPE data_access_state AS ENUM ('OPEN', 'ANSWERED', 'WITHDRAWN');

CREATE TABLE data_access_requests (
  id              uuid               PRIMARY KEY,
  subject_user_id uuid               NOT NULL REFERENCES users (id),
  source          data_access_source NOT NULL,
  reference       text,
  received_on     date               NOT NULL,
  answer_by       date               NOT NULL,
  state           data_access_state  NOT NULL DEFAULT 'OPEN',
  answered_on     date,
  answered_by_id  uuid               REFERENCES users (id),
  export_job_id   uuid               REFERENCES export_jobs (id),
  withdrawn_at    timestamptz(6),
  created_by_id   uuid               NOT NULL REFERENCES users (id),
  created_at      timestamptz(6)     NOT NULL DEFAULT now(),
  version         integer            NOT NULL DEFAULT 1,
  CONSTRAINT data_access_requests_reference CHECK (reference IS NULL OR char_length(reference) BETWEEN 1 AND 300),
  CONSTRAINT data_access_requests_answer_by CHECK (answer_by >= received_on),
  CONSTRAINT data_access_requests_answered CHECK ((state = 'ANSWERED') = (answered_on IS NOT NULL AND answered_by_id IS NOT NULL)),
  CONSTRAINT data_access_requests_withdrawn CHECK ((state = 'WITHDRAWN') = (withdrawn_at IS NOT NULL))
);
CREATE INDEX data_access_requests_subject_idx ON data_access_requests (subject_user_id, created_at DESC);
CREATE UNIQUE INDEX data_access_requests_one_open ON data_access_requests (subject_user_id) WHERE state = 'OPEN';
REVOKE DELETE ON data_access_requests FROM elisapart_app;

-- Privacy (slice 2g part 2; HR-21, HR-22; rules DP-1 to DP-4): the rules on data_access_requests that
-- hold whatever the service does. A request is readable and writable by its person and at group level
-- (the Super Admin, who holds admin.data_export_person; the system). One open request per person.
ALTER TABLE data_access_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE data_access_requests FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS data_access_requests_person ON data_access_requests;
CREATE POLICY data_access_requests_person ON data_access_requests
  USING (app.is_me(subject_user_id) OR app.group_level())
  WITH CHECK (app.is_me(subject_user_id) OR app.group_level());

-- ── The record-type checks, renewed (scripts/record-types-sql.ts) ──
ALTER TABLE audit.entries DROP CONSTRAINT IF EXISTS entries_entity_type_registered;
ALTER TABLE audit.entries ADD CONSTRAINT entries_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView', 'LegalHold', 'RetentionCandidate', 'DataAccessRequest'));
ALTER TABLE audit.entries DROP CONSTRAINT IF EXISTS entries_root_entity_type_registered;
ALTER TABLE audit.entries ADD CONSTRAINT entries_root_entity_type_registered CHECK (root_entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView', 'LegalHold', 'RetentionCandidate', 'DataAccessRequest'));
ALTER TABLE audit.sensitive_access DROP CONSTRAINT IF EXISTS sensitive_access_entity_type_registered;
ALTER TABLE audit.sensitive_access ADD CONSTRAINT sensitive_access_entity_type_registered CHECK (entity_type IS NULL OR entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView', 'LegalHold', 'RetentionCandidate', 'DataAccessRequest'));
ALTER TABLE process_numbers DROP CONSTRAINT IF EXISTS process_numbers_entity_type_registered;
ALTER TABLE process_numbers ADD CONSTRAINT process_numbers_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView', 'LegalHold', 'RetentionCandidate', 'DataAccessRequest'));
ALTER TABLE notifications DROP CONSTRAINT IF EXISTS notifications_entity_type_registered;
ALTER TABLE notifications ADD CONSTRAINT notifications_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView', 'LegalHold', 'RetentionCandidate', 'DataAccessRequest'));
ALTER TABLE reminders DROP CONSTRAINT IF EXISTS reminders_entity_type_registered;
ALTER TABLE reminders ADD CONSTRAINT reminders_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView', 'LegalHold', 'RetentionCandidate', 'DataAccessRequest'));
ALTER TABLE file_links DROP CONSTRAINT IF EXISTS file_links_entity_type_registered;
ALTER TABLE file_links ADD CONSTRAINT file_links_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView', 'LegalHold', 'RetentionCandidate', 'DataAccessRequest'));
ALTER TABLE upload_sessions DROP CONSTRAINT IF EXISTS upload_sessions_target_entity_type_registered;
ALTER TABLE upload_sessions ADD CONSTRAINT upload_sessions_target_entity_type_registered CHECK (target_entity_type IS NULL OR target_entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView', 'LegalHold', 'RetentionCandidate', 'DataAccessRequest'));
ALTER TABLE comments DROP CONSTRAINT IF EXISTS comments_entity_type_registered;
ALTER TABLE comments ADD CONSTRAINT comments_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView', 'LegalHold', 'RetentionCandidate', 'DataAccessRequest'));
ALTER TABLE acknowledgments DROP CONSTRAINT IF EXISTS acknowledgments_entity_type_registered;
ALTER TABLE acknowledgments ADD CONSTRAINT acknowledgments_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView', 'LegalHold', 'RetentionCandidate', 'DataAccessRequest'));
ALTER TABLE approval_requests DROP CONSTRAINT IF EXISTS approval_requests_entity_type_registered;
ALTER TABLE approval_requests ADD CONSTRAINT approval_requests_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView', 'LegalHold', 'RetentionCandidate', 'DataAccessRequest'));
ALTER TABLE search_documents DROP CONSTRAINT IF EXISTS search_documents_entity_type_registered;
ALTER TABLE search_documents ADD CONSTRAINT search_documents_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView', 'LegalHold', 'RetentionCandidate', 'DataAccessRequest'));
ALTER TABLE retention_candidates DROP CONSTRAINT IF EXISTS retention_candidates_entity_type_registered;
ALTER TABLE retention_candidates ADD CONSTRAINT retention_candidates_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView', 'LegalHold', 'RetentionCandidate', 'DataAccessRequest'));
