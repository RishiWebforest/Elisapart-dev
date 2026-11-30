-- Slice 2f part 2 (docs/plans/shared-services-2f.md, approved 27 Nov 2026): saved views.
-- saved_views: a named view of a list (filters, sort, columns, rows per page), personal or published by
-- the Super Admin as the default of a role or a hotel; one start view per person and list. A personal
-- view is its owner's only (row-level security). The record-type checks are renewed for SavedView
-- (explicit yes of 27 Nov 2026).
-- Undo: drop saved_views and the enum saved_view_kind; renew the record-type checks without SavedView.

CREATE TYPE saved_view_kind AS ENUM ('PERSONAL', 'ROLE_DEFAULT', 'HOTEL_DEFAULT');

CREATE TABLE saved_views (
  id              uuid            PRIMARY KEY,
  list_key        text            NOT NULL,
  name            text            NOT NULL,
  kind            saved_view_kind NOT NULL,
  owner_user_id   uuid            REFERENCES users (id),
  role_id         uuid            REFERENCES roles (id),
  unit_id         uuid            REFERENCES units (id),
  based_on_id     uuid            REFERENCES saved_views (id) ON DELETE SET NULL,
  settings        jsonb           NOT NULL DEFAULT '{}',
  is_start        boolean         NOT NULL DEFAULT false,
  published_by_id uuid            REFERENCES users (id),
  published_at    timestamptz(6),
  version         integer         NOT NULL DEFAULT 1,
  created_at      timestamptz(6)  NOT NULL DEFAULT now(),
  created_by_id   uuid            NOT NULL REFERENCES users (id),
  updated_at      timestamptz(6)  NOT NULL DEFAULT now(),
  updated_by_id   uuid            NOT NULL REFERENCES users (id),
  CONSTRAINT saved_views_list CHECK (list_key IN ('tasks', 'employees', 'accounts')),
  CONSTRAINT saved_views_name CHECK (btrim(name) <> '' AND length(name) <= 60),
  CONSTRAINT saved_views_personal CHECK ((kind = 'PERSONAL') = (owner_user_id IS NOT NULL)),
  CONSTRAINT saved_views_role CHECK ((kind = 'ROLE_DEFAULT') = (role_id IS NOT NULL)),
  CONSTRAINT saved_views_hotel CHECK ((kind = 'HOTEL_DEFAULT') = (unit_id IS NOT NULL)),
  CONSTRAINT saved_views_start_personal CHECK (kind = 'PERSONAL' OR NOT is_start),
  CONSTRAINT saved_views_published CHECK ((kind = 'PERSONAL') = (published_at IS NULL))
);
CREATE UNIQUE INDEX saved_views_personal_name_key ON saved_views (owner_user_id, list_key, lower(name)) WHERE kind = 'PERSONAL';
CREATE UNIQUE INDEX saved_views_role_default_key ON saved_views (list_key, role_id) WHERE kind = 'ROLE_DEFAULT';
CREATE UNIQUE INDEX saved_views_hotel_default_key ON saved_views (list_key, unit_id) WHERE kind = 'HOTEL_DEFAULT';
CREATE UNIQUE INDEX saved_views_start_key ON saved_views (owner_user_id, list_key) WHERE is_start;

-- Saved views (slice 2f part 2; PLAT-38, MGMT-22): the rules on saved_views that hold whatever the
-- service does. A personal view is its owner's only; a published default (for a role or a hotel) is
-- read by everyone and written at group level (the Super Admin, SV-3).
ALTER TABLE saved_views ENABLE ROW LEVEL SECURITY;
ALTER TABLE saved_views FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS saved_views_read ON saved_views;
CREATE POLICY saved_views_read ON saved_views FOR SELECT
  USING (kind <> 'PERSONAL' OR app.is_me(owner_user_id));
DROP POLICY IF EXISTS saved_views_write ON saved_views;
CREATE POLICY saved_views_write ON saved_views FOR ALL
  USING (CASE WHEN kind = 'PERSONAL' THEN app.is_me(owner_user_id) ELSE app.group_level() END)
  WITH CHECK (CASE WHEN kind = 'PERSONAL' THEN app.is_me(owner_user_id) ELSE app.group_level() END);

-- ── The record-type checks, renewed (scripts/record-types-sql.ts) ──
ALTER TABLE audit.entries DROP CONSTRAINT IF EXISTS entries_entity_type_registered;
ALTER TABLE audit.entries ADD CONSTRAINT entries_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView'));
ALTER TABLE audit.entries DROP CONSTRAINT IF EXISTS entries_root_entity_type_registered;
ALTER TABLE audit.entries ADD CONSTRAINT entries_root_entity_type_registered CHECK (root_entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView'));
ALTER TABLE audit.sensitive_access DROP CONSTRAINT IF EXISTS sensitive_access_entity_type_registered;
ALTER TABLE audit.sensitive_access ADD CONSTRAINT sensitive_access_entity_type_registered CHECK (entity_type IS NULL OR entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView'));
ALTER TABLE process_numbers DROP CONSTRAINT IF EXISTS process_numbers_entity_type_registered;
ALTER TABLE process_numbers ADD CONSTRAINT process_numbers_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView'));
ALTER TABLE notifications DROP CONSTRAINT IF EXISTS notifications_entity_type_registered;
ALTER TABLE notifications ADD CONSTRAINT notifications_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView'));
ALTER TABLE reminders DROP CONSTRAINT IF EXISTS reminders_entity_type_registered;
ALTER TABLE reminders ADD CONSTRAINT reminders_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView'));
ALTER TABLE file_links DROP CONSTRAINT IF EXISTS file_links_entity_type_registered;
ALTER TABLE file_links ADD CONSTRAINT file_links_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView'));
ALTER TABLE upload_sessions DROP CONSTRAINT IF EXISTS upload_sessions_target_entity_type_registered;
ALTER TABLE upload_sessions ADD CONSTRAINT upload_sessions_target_entity_type_registered CHECK (target_entity_type IS NULL OR target_entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView'));
ALTER TABLE comments DROP CONSTRAINT IF EXISTS comments_entity_type_registered;
ALTER TABLE comments ADD CONSTRAINT comments_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView'));
ALTER TABLE acknowledgments DROP CONSTRAINT IF EXISTS acknowledgments_entity_type_registered;
ALTER TABLE acknowledgments ADD CONSTRAINT acknowledgments_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView'));
ALTER TABLE approval_requests DROP CONSTRAINT IF EXISTS approval_requests_entity_type_registered;
ALTER TABLE approval_requests ADD CONSTRAINT approval_requests_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView'));
ALTER TABLE search_documents DROP CONSTRAINT IF EXISTS search_documents_entity_type_registered;
ALTER TABLE search_documents ADD CONSTRAINT search_documents_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem', 'ApprovalRequest', 'SavedView'));
