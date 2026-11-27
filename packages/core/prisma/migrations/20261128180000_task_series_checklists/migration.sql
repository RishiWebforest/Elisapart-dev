-- Slice 2e part 2 (docs/plans/shared-services-2e.md, approved 27 Nov 2026): tasks from templates,
-- recurring tasks, checklists, proof, compliance.
-- tasks gains: the template and version it was made from, the series and the day of an occurrence,
-- proof required, compliance, and the record it came from (a later module's). task_series: a recurring
-- task with its rule by the calendar (decision D-5). checklist_runs and checklist_items: one run per
-- checklist task, its items copied from the template version; items locked while the task is with the
-- reviewer or closed (trigger). The record-type checks are renewed for TaskSeries and ChecklistItem
-- (explicit yes of 27 Nov 2026).
-- Undo: drop the three tables, the new columns of tasks, the enums recurrence_unit, checklist_item_kind
-- and checklist_result, and app.checklist_items_guard(); renew the record-type checks with the list before.

CREATE TYPE recurrence_unit AS ENUM ('DAY', 'WEEK', 'MONTH', 'YEAR');
CREATE TYPE checklist_item_kind AS ENUM ('CHECK', 'PASS_FAIL', 'NUMBER', 'TEXT');
CREATE TYPE checklist_result AS ENUM ('OPEN', 'DONE', 'FAILED');

CREATE TABLE task_series (
  id                  uuid            PRIMARY KEY,
  unit_id             uuid            NOT NULL REFERENCES units (id),
  title               text            NOT NULL,
  description         text,
  template_id         uuid            REFERENCES templates (id),
  template_version_no integer,
  every               integer         NOT NULL DEFAULT 1,
  unit                recurrence_unit NOT NULL,
  weekdays            integer[]       NOT NULL DEFAULT '{}',
  month_day           integer,
  month               integer,
  due_time            text,
  starts_on           date            NOT NULL,
  ends_on             date,
  next_due_on         date,
  assignee_user_id    uuid            NOT NULL REFERENCES users (id),
  review_required     boolean         NOT NULL DEFAULT false,
  reviewer_user_id    uuid            REFERENCES users (id),
  proof_required      boolean         NOT NULL DEFAULT false,
  compliance          boolean         NOT NULL DEFAULT false,
  active              boolean         NOT NULL DEFAULT true,
  version             integer         NOT NULL DEFAULT 1,
  created_at          timestamptz(6)  NOT NULL DEFAULT now(),
  created_by_id       uuid            NOT NULL REFERENCES users (id),
  updated_at          timestamptz(6)  NOT NULL DEFAULT now(),
  updated_by_id       uuid            NOT NULL REFERENCES users (id),
  CONSTRAINT task_series_title_not_blank CHECK (btrim(title) <> ''),
  CONSTRAINT task_series_every CHECK (every BETWEEN 1 AND 366),
  CONSTRAINT task_series_month_day CHECK (month_day IS NULL OR month_day = -1 OR month_day BETWEEN 1 AND 31),
  CONSTRAINT task_series_month CHECK (month IS NULL OR month BETWEEN 1 AND 12),
  CONSTRAINT task_series_due_time CHECK (due_time IS NULL OR due_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  CONSTRAINT task_series_ends CHECK (ends_on IS NULL OR ends_on >= starts_on),
  CONSTRAINT task_series_review CHECK (NOT review_required OR reviewer_user_id IS NOT NULL)
);
CREATE INDEX task_series_next_idx ON task_series (next_due_on) WHERE active;
REVOKE DELETE ON task_series FROM elisapart_app;

ALTER TABLE tasks
  ADD COLUMN template_id         uuid    REFERENCES templates (id),
  ADD COLUMN template_version_no integer,
  ADD COLUMN series_id           uuid    REFERENCES task_series (id),
  ADD COLUMN occurrence_on       date,
  ADD COLUMN proof_required      boolean NOT NULL DEFAULT false,
  ADD COLUMN compliance          boolean NOT NULL DEFAULT false,
  ADD COLUMN source_entity_type  text,
  ADD COLUMN source_entity_id    uuid,
  ADD CONSTRAINT tasks_occurrence_of_series CHECK ((series_id IS NULL) = (occurrence_on IS NULL)),
  ADD CONSTRAINT tasks_template_version CHECK ((template_id IS NULL) = (template_version_no IS NULL));
CREATE UNIQUE INDEX tasks_series_occurrence_key ON tasks (series_id, occurrence_on) WHERE series_id IS NOT NULL;

CREATE TABLE checklist_runs (
  id                  uuid           PRIMARY KEY,
  unit_id             uuid           NOT NULL REFERENCES units (id),
  task_id             uuid           NOT NULL UNIQUE REFERENCES tasks (id),
  template_id         uuid           REFERENCES templates (id),
  template_version_no integer,
  created_at          timestamptz(6) NOT NULL DEFAULT now()
);
REVOKE DELETE ON checklist_runs FROM elisapart_app;

CREATE TABLE checklist_items (
  id             uuid                PRIMARY KEY,
  unit_id        uuid                NOT NULL REFERENCES units (id),
  run_id         uuid                NOT NULL REFERENCES checklist_runs (id),
  position       integer             NOT NULL,
  label          text                NOT NULL,
  kind           checklist_item_kind NOT NULL,
  photo_required boolean             NOT NULL DEFAULT false,
  target         numeric(12, 3),
  result         checklist_result    NOT NULL DEFAULT 'OPEN',
  value_number   numeric(12, 3),
  value_text     text,
  comment        text,
  done_by_id     uuid                REFERENCES users (id),
  done_at        timestamptz(6),
  version        integer             NOT NULL DEFAULT 1,
  CONSTRAINT checklist_items_position_key UNIQUE (run_id, position),
  CONSTRAINT checklist_items_failed_comment CHECK (result <> 'FAILED' OR (comment IS NOT NULL AND btrim(comment) <> '')),
  CONSTRAINT checklist_items_done_together CHECK ((result = 'OPEN') = (done_at IS NULL))
);
REVOKE DELETE ON checklist_items FROM elisapart_app;

-- Recurring tasks and checklists (slice 2e part 2): the rules that hold whatever the service does.

-- CL-6: an item is answered while its task is open or in progress; with the reviewer, completed or
-- cancelled it cannot change. What the item asks (copied from the template version) never changes.
CREATE OR REPLACE FUNCTION app.checklist_items_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  state text;
BEGIN
  IF (NEW.id, NEW.unit_id, NEW.run_id, NEW.position, NEW.label, NEW.kind, NEW.photo_required, NEW.target)
     IS DISTINCT FROM
     (OLD.id, OLD.unit_id, OLD.run_id, OLD.position, OLD.label, OLD.kind, OLD.photo_required, OLD.target) THEN
    RAISE EXCEPTION 'CHECKLIST_LOCKED: what a checklist item asks cannot change' USING ERRCODE = 'check_violation';
  END IF;
  SELECT t.status::text INTO state FROM checklist_runs r JOIN tasks t ON t.id = r.task_id WHERE r.id = OLD.run_id;
  IF state NOT IN ('OPEN', 'IN_PROGRESS') THEN
    RAISE EXCEPTION 'CHECKLIST_LOCKED: the checklist of a task that is with the reviewer or closed cannot change' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
DROP TRIGGER IF EXISTS checklist_items_guard ON checklist_items;
CREATE TRIGGER checklist_items_guard BEFORE UPDATE ON checklist_items FOR EACH ROW EXECUTE FUNCTION app.checklist_items_guard();

-- Hotel tables: row-level security on the hotel, forced (AGENT.md §5).
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['task_series', 'checklist_runs', 'checklist_items'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I', t || '_scope', t);
    EXECUTE format('CREATE POLICY %I ON %I USING (app.unit_in_scope(unit_id)) WITH CHECK (app.unit_in_scope(unit_id))', t || '_scope', t);
  END LOOP;
END
$$;

-- ── The record-type checks, renewed (scripts/record-types-sql.ts) ──
ALTER TABLE audit.entries DROP CONSTRAINT IF EXISTS entries_entity_type_registered;
ALTER TABLE audit.entries ADD CONSTRAINT entries_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem'));
ALTER TABLE audit.entries DROP CONSTRAINT IF EXISTS entries_root_entity_type_registered;
ALTER TABLE audit.entries ADD CONSTRAINT entries_root_entity_type_registered CHECK (root_entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem'));
ALTER TABLE audit.sensitive_access DROP CONSTRAINT IF EXISTS sensitive_access_entity_type_registered;
ALTER TABLE audit.sensitive_access ADD CONSTRAINT sensitive_access_entity_type_registered CHECK (entity_type IS NULL OR entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem'));
ALTER TABLE process_numbers DROP CONSTRAINT IF EXISTS process_numbers_entity_type_registered;
ALTER TABLE process_numbers ADD CONSTRAINT process_numbers_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem'));
ALTER TABLE notifications DROP CONSTRAINT IF EXISTS notifications_entity_type_registered;
ALTER TABLE notifications ADD CONSTRAINT notifications_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem'));
ALTER TABLE reminders DROP CONSTRAINT IF EXISTS reminders_entity_type_registered;
ALTER TABLE reminders ADD CONSTRAINT reminders_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem'));
ALTER TABLE file_links DROP CONSTRAINT IF EXISTS file_links_entity_type_registered;
ALTER TABLE file_links ADD CONSTRAINT file_links_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem'));
ALTER TABLE upload_sessions DROP CONSTRAINT IF EXISTS upload_sessions_target_entity_type_registered;
ALTER TABLE upload_sessions ADD CONSTRAINT upload_sessions_target_entity_type_registered CHECK (target_entity_type IS NULL OR target_entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem'));
ALTER TABLE comments DROP CONSTRAINT IF EXISTS comments_entity_type_registered;
ALTER TABLE comments ADD CONSTRAINT comments_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem'));
ALTER TABLE acknowledgments DROP CONSTRAINT IF EXISTS acknowledgments_entity_type_registered;
ALTER TABLE acknowledgments ADD CONSTRAINT acknowledgments_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob', 'Template', 'TaskSeries', 'ChecklistItem'));
