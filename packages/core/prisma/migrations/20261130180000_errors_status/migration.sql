-- Slice 2h part 1 (docs/plans/shared-services-2h.md, approved 30 Nov 2026): errors and System status.
-- error_groups: identical failures as one group (fingerprint), with where, first and last seen, how often,
-- open or completed. error_events: one occurrence with its reference (E- and five characters), the place,
-- the person and hotel when known, and a summary without personal data (decision D-6); pruned after
-- system.errors.keepDays, the group stays. problem_report_replies: an answer to a problem report (D-7);
-- problem_reports gains the error it belongs to and the note of what was passed on to support.
-- job_run_logs: the error of a failed run; rows without a hotel readable at group level; the system may
-- remove old rows (system.jobLog.keepDays). The record-type checks are renewed for ErrorGroup
-- (explicit yes of 30 Nov 2026).
-- Undo: drop problem_report_replies, the columns problem_reports.error_event_id and forwarded_note and
-- job_run_logs.error_event_id, error_events, error_groups and the enums error_source and
-- error_group_state; put the policy job_run_logs_scope back and revoke DELETE on job_run_logs; renew the
-- record-type checks with the list before.

CREATE TYPE error_group_state AS ENUM ('OPEN', 'COMPLETED');
CREATE TYPE error_source AS ENUM ('API', 'PAGE', 'JOB');

CREATE TABLE error_groups (
  id              uuid              PRIMARY KEY,
  fingerprint     text              NOT NULL CONSTRAINT error_groups_fingerprint_key UNIQUE,
  source          error_source      NOT NULL,
  module          text              NOT NULL,
  title           text              NOT NULL,
  error_code      text,
  route           text,
  first_seen_at   timestamptz(6)    NOT NULL DEFAULT now(),
  last_seen_at    timestamptz(6)    NOT NULL DEFAULT now(),
  event_count     integer           NOT NULL DEFAULT 1,
  state           error_group_state NOT NULL DEFAULT 'OPEN',
  completed_at    timestamptz(6),
  completed_by_id uuid              REFERENCES users (id),
  last_release    text,
  last_reference  text,
  version         integer           NOT NULL DEFAULT 1,
  CONSTRAINT error_groups_completed CHECK ((state = 'COMPLETED') = (completed_at IS NOT NULL))
);
CREATE INDEX error_groups_state_idx ON error_groups (state, last_seen_at DESC);
REVOKE DELETE ON error_groups FROM elisapart_app;

CREATE TABLE error_events (
  id          uuid           PRIMARY KEY,
  group_id    uuid           NOT NULL REFERENCES error_groups (id),
  reference   text           NOT NULL CONSTRAINT error_events_reference_key UNIQUE,
  occurred_at timestamptz(6) NOT NULL DEFAULT now(),
  source      error_source   NOT NULL,
  route       text,
  module      text           NOT NULL,
  unit_id     uuid           REFERENCES units (id),
  user_id     uuid           REFERENCES users (id),
  request_id  uuid,
  digest      text,
  kind        text           NOT NULL,
  message     text           NOT NULL,
  frames      jsonb          NOT NULL DEFAULT '[]',
  error_code  text,
  release     text
);
CREATE INDEX error_events_group_idx ON error_events (group_id, occurred_at DESC);
CREATE INDEX error_events_digest_idx ON error_events (digest);
CREATE INDEX error_events_occurred_idx ON error_events (occurred_at);

CREATE TABLE problem_report_replies (
  id             uuid           PRIMARY KEY,
  report_id      uuid           NOT NULL REFERENCES problem_reports (id),
  author_user_id uuid           NOT NULL REFERENCES users (id),
  body           text           NOT NULL CONSTRAINT problem_report_replies_body CHECK (char_length(btrim(body)) BETWEEN 1 AND 2000),
  created_at     timestamptz(6) NOT NULL DEFAULT now()
);
CREATE INDEX problem_report_replies_report_idx ON problem_report_replies (report_id, created_at);
REVOKE UPDATE, DELETE ON problem_report_replies FROM elisapart_app;

ALTER TABLE problem_reports ADD COLUMN forwarded_note text;
ALTER TABLE problem_reports ADD COLUMN error_event_id uuid CONSTRAINT problem_reports_error_event_id_fkey REFERENCES error_events (id) ON DELETE SET NULL;
ALTER TABLE job_run_logs ADD COLUMN error_event_id uuid CONSTRAINT job_run_logs_error_event_id_fkey REFERENCES error_events (id) ON DELETE SET NULL;
GRANT DELETE ON job_run_logs TO elisapart_app;

-- Errors and System status (slice 2h part 1; PLAT-58, PLAT-59): the rules that hold whatever the services
-- do. Error groups and their occurrences are read and written at group level (the Super Admin, who holds
-- admin.system_status_view) and by the system, which keeps an error from any failing request. A reply to
-- a problem report follows its report: system administration, and the reporter for their own report.
-- Job run rows without a hotel are readable at group level (decision of 17 Nov 2026); the system alone
-- removes old rows.
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['error_groups', 'error_events'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I', t || '_group', t);
    EXECUTE format('CREATE POLICY %I ON %I USING (app.group_level()) WITH CHECK (app.group_level())', t || '_group', t);
  END LOOP;
END
$$;

ALTER TABLE problem_report_replies ENABLE ROW LEVEL SECURITY;
ALTER TABLE problem_report_replies FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS problem_report_replies_report ON problem_report_replies;
CREATE POLICY problem_report_replies_report ON problem_report_replies
  USING (app.group_level() OR EXISTS (SELECT 1 FROM problem_reports r WHERE r.id = report_id AND app.is_me(r.reporter_user_id)))
  WITH CHECK (app.group_level());

DROP POLICY IF EXISTS job_run_logs_scope ON job_run_logs;
DROP POLICY IF EXISTS job_run_logs_read ON job_run_logs;
DROP POLICY IF EXISTS job_run_logs_write ON job_run_logs;
DROP POLICY IF EXISTS job_run_logs_prune ON job_run_logs;
CREATE POLICY job_run_logs_read ON job_run_logs FOR SELECT
  USING (app.is_system() OR (unit_id IS NULL AND app.group_level()) OR unit_id = ANY (app.unit_ids()));
CREATE POLICY job_run_logs_write ON job_run_logs FOR INSERT
  WITH CHECK (app.is_system() OR unit_id = ANY (app.unit_ids()));
CREATE POLICY job_run_logs_prune ON job_run_logs FOR DELETE
  USING (app.is_system());

-- ── The record-type checks, renewed (scripts/record-types-sql.ts) ──
ALTER TABLE audit.entries DROP CONSTRAINT IF EXISTS entries_entity_type_registered;
ALTER TABLE audit.entries ADD CONSTRAINT entries_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView', 'LegalHold', 'RetentionCandidate', 'DataAccessRequest', 'ImportJob', 'ProblemReport', 'ErrorGroup'));
ALTER TABLE audit.entries DROP CONSTRAINT IF EXISTS entries_root_entity_type_registered;
ALTER TABLE audit.entries ADD CONSTRAINT entries_root_entity_type_registered CHECK (root_entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView', 'LegalHold', 'RetentionCandidate', 'DataAccessRequest', 'ImportJob', 'ProblemReport', 'ErrorGroup'));
ALTER TABLE audit.sensitive_access DROP CONSTRAINT IF EXISTS sensitive_access_entity_type_registered;
ALTER TABLE audit.sensitive_access ADD CONSTRAINT sensitive_access_entity_type_registered CHECK (entity_type IS NULL OR entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView', 'LegalHold', 'RetentionCandidate', 'DataAccessRequest', 'ImportJob', 'ProblemReport', 'ErrorGroup'));
ALTER TABLE process_numbers DROP CONSTRAINT IF EXISTS process_numbers_entity_type_registered;
ALTER TABLE process_numbers ADD CONSTRAINT process_numbers_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView', 'LegalHold', 'RetentionCandidate', 'DataAccessRequest', 'ImportJob', 'ProblemReport', 'ErrorGroup'));
ALTER TABLE notifications DROP CONSTRAINT IF EXISTS notifications_entity_type_registered;
ALTER TABLE notifications ADD CONSTRAINT notifications_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView', 'LegalHold', 'RetentionCandidate', 'DataAccessRequest', 'ImportJob', 'ProblemReport', 'ErrorGroup'));
ALTER TABLE reminders DROP CONSTRAINT IF EXISTS reminders_entity_type_registered;
ALTER TABLE reminders ADD CONSTRAINT reminders_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView', 'LegalHold', 'RetentionCandidate', 'DataAccessRequest', 'ImportJob', 'ProblemReport', 'ErrorGroup'));
ALTER TABLE file_links DROP CONSTRAINT IF EXISTS file_links_entity_type_registered;
ALTER TABLE file_links ADD CONSTRAINT file_links_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView', 'LegalHold', 'RetentionCandidate', 'DataAccessRequest', 'ImportJob', 'ProblemReport', 'ErrorGroup'));
ALTER TABLE upload_sessions DROP CONSTRAINT IF EXISTS upload_sessions_target_entity_type_registered;
ALTER TABLE upload_sessions ADD CONSTRAINT upload_sessions_target_entity_type_registered CHECK (target_entity_type IS NULL OR target_entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView', 'LegalHold', 'RetentionCandidate', 'DataAccessRequest', 'ImportJob', 'ProblemReport', 'ErrorGroup'));
ALTER TABLE comments DROP CONSTRAINT IF EXISTS comments_entity_type_registered;
ALTER TABLE comments ADD CONSTRAINT comments_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView', 'LegalHold', 'RetentionCandidate', 'DataAccessRequest', 'ImportJob', 'ProblemReport', 'ErrorGroup'));
ALTER TABLE acknowledgments DROP CONSTRAINT IF EXISTS acknowledgments_entity_type_registered;
ALTER TABLE acknowledgments ADD CONSTRAINT acknowledgments_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView', 'LegalHold', 'RetentionCandidate', 'DataAccessRequest', 'ImportJob', 'ProblemReport', 'ErrorGroup'));
ALTER TABLE approval_requests DROP CONSTRAINT IF EXISTS approval_requests_entity_type_registered;
ALTER TABLE approval_requests ADD CONSTRAINT approval_requests_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView', 'LegalHold', 'RetentionCandidate', 'DataAccessRequest', 'ImportJob', 'ProblemReport', 'ErrorGroup'));
ALTER TABLE search_documents DROP CONSTRAINT IF EXISTS search_documents_entity_type_registered;
ALTER TABLE search_documents ADD CONSTRAINT search_documents_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView', 'LegalHold', 'RetentionCandidate', 'DataAccessRequest', 'ImportJob', 'ProblemReport', 'ErrorGroup'));
ALTER TABLE retention_candidates DROP CONSTRAINT IF EXISTS retention_candidates_entity_type_registered;
ALTER TABLE retention_candidates ADD CONSTRAINT retention_candidates_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView', 'LegalHold', 'RetentionCandidate', 'DataAccessRequest', 'ImportJob', 'ProblemReport', 'ErrorGroup'));
