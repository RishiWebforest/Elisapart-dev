-- Slice 2e part 1 (docs/plans/shared-services-2e.md, approved 27 Nov 2026): templates.
-- templates: a task or checklist template, central (no hotel; LOCKED: hotels use it as it is,
-- ADJUSTABLE: hotels may also copy it as their own) or a hotel's own (LOCAL; a copy names the central
-- template it came from). template_versions: the content of each version (JSON, checked by kind in the
-- service), append-only. The record-type checks are renewed for the new type Template (explicit yes of
-- 27 Nov 2026).
-- Undo: drop the two tables, the enums template_kind and template_use, and
-- app.template_versions_append_only(); renew the record-type checks with the list before.

CREATE TYPE template_kind AS ENUM ('TASK', 'CHECKLIST');
CREATE TYPE template_use AS ENUM ('LOCKED', 'ADJUSTABLE', 'LOCAL');

CREATE TABLE templates (
  id                 uuid           PRIMARY KEY,
  unit_id            uuid           REFERENCES units (id),
  kind               template_kind  NOT NULL,
  name               text           NOT NULL,
  use                template_use   NOT NULL,
  source_template_id uuid           REFERENCES templates (id),
  current_version    integer        NOT NULL DEFAULT 1,
  active             boolean        NOT NULL DEFAULT true,
  version            integer        NOT NULL DEFAULT 1,
  created_at         timestamptz(6) NOT NULL DEFAULT now(),
  created_by_id      uuid           NOT NULL REFERENCES users (id),
  updated_at         timestamptz(6) NOT NULL DEFAULT now(),
  updated_by_id      uuid           NOT NULL REFERENCES users (id),
  CONSTRAINT templates_name_not_blank CHECK (btrim(name) <> '' AND char_length(name) <= 120),
  CONSTRAINT templates_use_fits_owner CHECK ((unit_id IS NULL) = (use IN ('LOCKED', 'ADJUSTABLE'))),
  CONSTRAINT templates_copy_is_local CHECK (source_template_id IS NULL OR unit_id IS NOT NULL)
);
CREATE UNIQUE INDEX templates_name_once ON templates (coalesce(unit_id, '00000000-0000-0000-0000-000000000000'::uuid), kind, lower(btrim(name)));
CREATE INDEX templates_unit_idx ON templates (unit_id);
REVOKE DELETE ON templates FROM elisapart_app;

CREATE TABLE template_versions (
  id              uuid           PRIMARY KEY,
  template_id     uuid           NOT NULL REFERENCES templates (id),
  unit_id         uuid           REFERENCES units (id),
  version_no      integer        NOT NULL,
  content         jsonb          NOT NULL,
  change_note     text,
  published_by_id uuid           NOT NULL REFERENCES users (id),
  published_at    timestamptz(6) NOT NULL DEFAULT now(),
  CONSTRAINT template_versions_no_key UNIQUE (template_id, version_no)
);
REVOKE UPDATE, DELETE ON template_versions FROM elisapart_app;

-- Templates (slice 2e; PLAT-64): the rules on the template tables that hold whatever the service does.

-- A version is what tasks and checklists were made from: it never changes (PLAT-64, "not retroactive").
CREATE OR REPLACE FUNCTION app.template_versions_append_only() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'TEMPLATE_VERSION_LOCKED: a template version cannot be changed or removed' USING ERRCODE = 'check_violation';
END
$$;
DROP TRIGGER IF EXISTS template_versions_append_only ON template_versions;
CREATE TRIGGER template_versions_append_only BEFORE UPDATE OR DELETE ON template_versions
  FOR EACH ROW EXECUTE FUNCTION app.template_versions_append_only();

-- Everyone reads the central templates and those of their hotels; a central template is written at
-- group level only, a hotel's own in that hotel (as master data).
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['templates', 'template_versions'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I', t || '_read', t);
    EXECUTE format('CREATE POLICY %I ON %I FOR SELECT USING (unit_id IS NULL OR app.unit_in_scope(unit_id))', t || '_read', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I', t || '_insert', t);
    EXECUTE format('CREATE POLICY %I ON %I FOR INSERT WITH CHECK (CASE WHEN unit_id IS NULL THEN app.group_level() ELSE app.unit_in_scope(unit_id) END)', t || '_insert', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I', t || '_update', t);
    EXECUTE format('CREATE POLICY %I ON %I FOR UPDATE USING (CASE WHEN unit_id IS NULL THEN app.group_level() ELSE app.unit_in_scope(unit_id) END) WITH CHECK (CASE WHEN unit_id IS NULL THEN app.group_level() ELSE app.unit_in_scope(unit_id) END)', t || '_update', t);
  END LOOP;
END
$$;

-- ── The record-type checks, renewed (scripts/record-types-sql.ts) ──
ALTER TABLE audit.entries DROP CONSTRAINT IF EXISTS entries_entity_type_registered;
ALTER TABLE audit.entries ADD CONSTRAINT entries_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template'));
ALTER TABLE audit.entries DROP CONSTRAINT IF EXISTS entries_root_entity_type_registered;
ALTER TABLE audit.entries ADD CONSTRAINT entries_root_entity_type_registered CHECK (root_entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template'));
ALTER TABLE audit.sensitive_access DROP CONSTRAINT IF EXISTS sensitive_access_entity_type_registered;
ALTER TABLE audit.sensitive_access ADD CONSTRAINT sensitive_access_entity_type_registered CHECK (entity_type IS NULL OR entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template'));
ALTER TABLE process_numbers DROP CONSTRAINT IF EXISTS process_numbers_entity_type_registered;
ALTER TABLE process_numbers ADD CONSTRAINT process_numbers_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template'));
ALTER TABLE notifications DROP CONSTRAINT IF EXISTS notifications_entity_type_registered;
ALTER TABLE notifications ADD CONSTRAINT notifications_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template'));
ALTER TABLE reminders DROP CONSTRAINT IF EXISTS reminders_entity_type_registered;
ALTER TABLE reminders ADD CONSTRAINT reminders_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template'));
ALTER TABLE file_links DROP CONSTRAINT IF EXISTS file_links_entity_type_registered;
ALTER TABLE file_links ADD CONSTRAINT file_links_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template'));
ALTER TABLE upload_sessions DROP CONSTRAINT IF EXISTS upload_sessions_target_entity_type_registered;
ALTER TABLE upload_sessions ADD CONSTRAINT upload_sessions_target_entity_type_registered CHECK (target_entity_type IS NULL OR target_entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template'));
ALTER TABLE comments DROP CONSTRAINT IF EXISTS comments_entity_type_registered;
ALTER TABLE comments ADD CONSTRAINT comments_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template'));
ALTER TABLE acknowledgments DROP CONSTRAINT IF EXISTS acknowledgments_entity_type_registered;
ALTER TABLE acknowledgments ADD CONSTRAINT acknowledgments_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template'));
