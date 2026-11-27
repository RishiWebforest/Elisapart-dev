-- Slice 2d part 3 (docs/plans/shared-services-2d.md, approved 27 Nov 2026): read and understood, exports.
-- acknowledgments: one person asked to confirm one version of a record (in this slice a file), with an
-- optional deadline and note; confirmed only by the person (trigger), never changed after. export_jobs:
-- an export a person asked for (the audit search in this slice; the person's data export of slice 2g
-- uses the same table), the person's own. The record-type checks are renewed for the new types
-- Acknowledgment and ExportJob and the new column acknowledgments.entity_type (explicit yes of
-- 27 Nov 2026).
-- Undo: drop the two tables, the enums acknowledgment_status, export_format and export_status, and
-- app.acknowledgments_guard(); renew the record-type checks with the list before.

CREATE TYPE acknowledgment_status AS ENUM ('PENDING', 'ACKNOWLEDGED', 'CANCELLED');
CREATE TYPE export_format AS ENUM ('XLSX', 'CSV');
CREATE TYPE export_status AS ENUM ('QUEUED', 'RUNNING', 'READY', 'FAILED', 'CANCELLED', 'EXPIRED');

CREATE TABLE acknowledgments (
  id              uuid                  PRIMARY KEY,
  unit_id         uuid                  NOT NULL REFERENCES units (id),
  entity_type     text                  NOT NULL,
  entity_id       uuid                  NOT NULL,
  entity_version  integer,
  user_id         uuid                  NOT NULL REFERENCES users (id),
  requested_by_id uuid                  NOT NULL REFERENCES users (id),
  requested_at    timestamptz(6)        NOT NULL DEFAULT now(),
  due_at          timestamptz(6),
  note            text,
  status          acknowledgment_status NOT NULL DEFAULT 'PENDING',
  acknowledged_at timestamptz(6),
  cancelled_at    timestamptz(6),
  cancel_reason   text,
  version         integer               NOT NULL DEFAULT 1,
  CONSTRAINT acknowledgments_confirmed_together CHECK ((status = 'ACKNOWLEDGED') = (acknowledged_at IS NOT NULL)),
  CONSTRAINT acknowledgments_note_length CHECK (note IS NULL OR char_length(note) <= 500)
);
CREATE UNIQUE INDEX acknowledgments_once ON acknowledgments (entity_type, entity_id, coalesce(entity_version, 0), user_id)
  WHERE status <> 'CANCELLED';
CREATE INDEX acknowledgments_person_idx ON acknowledgments (user_id, status);
CREATE INDEX acknowledgments_record_idx ON acknowledgments (entity_type, entity_id);
REVOKE DELETE ON acknowledgments FROM elisapart_app;

CREATE TABLE export_jobs (
  id              uuid           PRIMARY KEY,
  unit_id         uuid           REFERENCES units (id),
  requested_by_id uuid           NOT NULL REFERENCES users (id),
  kind            text           NOT NULL,
  parameters      jsonb          NOT NULL DEFAULT '{}',
  format          export_format  NOT NULL,
  status          export_status  NOT NULL DEFAULT 'QUEUED',
  rows_done       integer        NOT NULL DEFAULT 0,
  rows_total      integer,
  storage_key     text,
  file_name       text,
  size_bytes      integer,
  error           text,
  created_at      timestamptz(6) NOT NULL DEFAULT now(),
  started_at      timestamptz(6),
  finished_at     timestamptz(6),
  expires_at      timestamptz(6),
  CONSTRAINT export_jobs_kind_format CHECK (kind ~ '^[a-z][a-z0-9-]*$')
);
CREATE INDEX export_jobs_person_idx ON export_jobs (requested_by_id, created_at DESC);
REVOKE DELETE ON export_jobs FROM elisapart_app;

-- Read and understood (slice 2d; HR-09 service part): the rules on the acknowledgments table that hold
-- whatever the service does. Only the person themselves confirms (app.user_id); nobody writes a row as
-- confirmed; a confirmed row never changes; who, what and which version never change.
CREATE OR REPLACE FUNCTION app.acknowledgments_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  me text := nullif(current_setting('app.user_id', true), '');
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'PENDING' THEN
      RAISE EXCEPTION 'ACKNOWLEDGMENT_LOCKED: a request starts open' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.status = 'ACKNOWLEDGED' THEN
    RAISE EXCEPTION 'ACKNOWLEDGMENT_LOCKED: a confirmation never changes' USING ERRCODE = 'check_violation';
  END IF;
  IF (NEW.id, NEW.unit_id, NEW.entity_type, NEW.entity_id, NEW.entity_version, NEW.user_id, NEW.requested_by_id, NEW.requested_at)
     IS DISTINCT FROM
     (OLD.id, OLD.unit_id, OLD.entity_type, OLD.entity_id, OLD.entity_version, OLD.user_id, OLD.requested_by_id, OLD.requested_at) THEN
    RAISE EXCEPTION 'ACKNOWLEDGMENT_LOCKED: who is asked about what cannot change' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status = 'ACKNOWLEDGED' AND (me IS NULL OR me <> OLD.user_id::text) THEN
    RAISE EXCEPTION 'ACKNOWLEDGMENT_NOT_PERSON: only the person themselves confirms' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
DROP TRIGGER IF EXISTS acknowledgments_guard ON acknowledgments;
CREATE TRIGGER acknowledgments_guard BEFORE INSERT OR UPDATE ON acknowledgments FOR EACH ROW EXECUTE FUNCTION app.acknowledgments_guard();

-- A hotel table: row-level security on the hotel, forced (AGENT.md §5).
ALTER TABLE acknowledgments ENABLE ROW LEVEL SECURITY;
ALTER TABLE acknowledgments FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS acknowledgments_scope ON acknowledgments;
CREATE POLICY acknowledgments_scope ON acknowledgments USING (app.unit_in_scope(unit_id)) WITH CHECK (app.unit_in_scope(unit_id));

-- An export belongs to the person who asked for it (the function of slice 2b).
ALTER TABLE export_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE export_jobs FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS export_jobs_person ON export_jobs;
CREATE POLICY export_jobs_person ON export_jobs USING (app.is_me(requested_by_id)) WITH CHECK (app.is_me(requested_by_id));

-- ── The record-type checks, renewed (scripts/record-types-sql.ts) ──
ALTER TABLE audit.entries DROP CONSTRAINT IF EXISTS entries_entity_type_registered;
ALTER TABLE audit.entries ADD CONSTRAINT entries_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob'));
ALTER TABLE audit.entries DROP CONSTRAINT IF EXISTS entries_root_entity_type_registered;
ALTER TABLE audit.entries ADD CONSTRAINT entries_root_entity_type_registered CHECK (root_entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob'));
ALTER TABLE audit.sensitive_access DROP CONSTRAINT IF EXISTS sensitive_access_entity_type_registered;
ALTER TABLE audit.sensitive_access ADD CONSTRAINT sensitive_access_entity_type_registered CHECK (entity_type IS NULL OR entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob'));
ALTER TABLE process_numbers DROP CONSTRAINT IF EXISTS process_numbers_entity_type_registered;
ALTER TABLE process_numbers ADD CONSTRAINT process_numbers_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob'));
ALTER TABLE notifications DROP CONSTRAINT IF EXISTS notifications_entity_type_registered;
ALTER TABLE notifications ADD CONSTRAINT notifications_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob'));
ALTER TABLE reminders DROP CONSTRAINT IF EXISTS reminders_entity_type_registered;
ALTER TABLE reminders ADD CONSTRAINT reminders_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob'));
ALTER TABLE file_links DROP CONSTRAINT IF EXISTS file_links_entity_type_registered;
ALTER TABLE file_links ADD CONSTRAINT file_links_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob'));
ALTER TABLE upload_sessions DROP CONSTRAINT IF EXISTS upload_sessions_target_entity_type_registered;
ALTER TABLE upload_sessions ADD CONSTRAINT upload_sessions_target_entity_type_registered CHECK (target_entity_type IS NULL OR target_entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob'));
ALTER TABLE comments DROP CONSTRAINT IF EXISTS comments_entity_type_registered;
ALTER TABLE comments ADD CONSTRAINT comments_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob'));
ALTER TABLE acknowledgments DROP CONSTRAINT IF EXISTS acknowledgments_entity_type_registered;
ALTER TABLE acknowledgments ADD CONSTRAINT acknowledgments_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment', 'Acknowledgment', 'ExportJob'));
