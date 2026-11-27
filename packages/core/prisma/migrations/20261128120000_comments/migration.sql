-- Slice 2d part 2 (docs/plans/shared-services-2d.md, approved 27 Nov 2026): comments.
-- comments: a comment on a record (layer internal or external, optional category, the edit window, the
-- comment it corrects, withdrawn by whom and why). comment_revisions: the text before each edit
-- (append-only). comment_mentions: who was mentioned and the message sent. The app deletes nothing; the
-- revisions are only inserted (by the trigger). An external comment needs a record type that takes
-- them: none yet (decision D-2), so the check allows internal only. The record-type checks are renewed
-- for the new type Comment and the new column comments.entity_type (explicit yes of 27 Nov 2026).
-- Undo: drop the three tables, the enums comment_layer and comment_category and app.comments_guard();
-- renew the record-type checks with the list before (without Comment and comments.entity_type).

CREATE TYPE comment_layer AS ENUM ('INTERNAL', 'EXTERNAL');
CREATE TYPE comment_category AS ENUM ('QUESTION', 'NOTE', 'DECISION');

CREATE TABLE comments (
  id                  uuid             PRIMARY KEY,
  unit_id             uuid             NOT NULL REFERENCES units (id),
  entity_type         text             NOT NULL,
  entity_id           uuid             NOT NULL,
  author_user_id      uuid             NOT NULL REFERENCES users (id),
  author_role_label   text             NOT NULL,
  layer               comment_layer    NOT NULL DEFAULT 'INTERNAL',
  category            comment_category,
  body                text             NOT NULL,
  corrects_comment_id uuid             REFERENCES comments (id),
  editable_until      timestamptz(6)   NOT NULL,
  edited_at           timestamptz(6),
  withdrawn_at        timestamptz(6),
  withdrawn_by_id     uuid             REFERENCES users (id),
  withdraw_reason     text,
  version             integer          NOT NULL DEFAULT 1,
  created_at          timestamptz(6)   NOT NULL DEFAULT now(),
  CONSTRAINT comments_body_length CHECK (char_length(body) BETWEEN 1 AND 10000),
  CONSTRAINT comments_withdrawn_together CHECK ((withdrawn_at IS NULL) = (withdrawn_by_id IS NULL)),
  CONSTRAINT comments_external_types CHECK (layer = 'INTERNAL')
);
CREATE INDEX comments_record_idx ON comments (entity_type, entity_id, created_at DESC, id DESC);
REVOKE DELETE ON comments FROM elisapart_app;

CREATE TABLE comment_revisions (
  id             uuid             PRIMARY KEY,
  unit_id        uuid             NOT NULL REFERENCES units (id),
  comment_id     uuid             NOT NULL REFERENCES comments (id),
  revision_no    integer          NOT NULL,
  body           text             NOT NULL,
  category       comment_category,
  replaced_by_id uuid             REFERENCES users (id),
  replaced_at    timestamptz(6)   NOT NULL DEFAULT now(),
  CONSTRAINT comment_revisions_no_key UNIQUE (comment_id, revision_no)
);
REVOKE UPDATE, DELETE ON comment_revisions FROM elisapart_app;

CREATE TABLE comment_mentions (
  id                uuid           PRIMARY KEY,
  unit_id           uuid           NOT NULL REFERENCES units (id),
  comment_id        uuid           NOT NULL REFERENCES comments (id),
  mentioned_user_id uuid           NOT NULL REFERENCES users (id),
  notification_id   uuid,
  created_at        timestamptz(6) NOT NULL DEFAULT now(),
  CONSTRAINT comment_mentions_once UNIQUE (comment_id, mentioned_user_id)
);
CREATE INDEX comment_mentions_user_idx ON comment_mentions (mentioned_user_id);
REVOKE UPDATE, DELETE ON comment_mentions FROM elisapart_app;

-- Comments (slice 2d; PLAT-27 to PLAT-30): the rules on the comment tables that hold whatever the
-- service does.

-- A comment's text changes only while its edit window runs, only by its author, never once withdrawn;
-- each change keeps the text before it (comment_revisions). "Withdrawn" cannot be undone. Who wrote it,
-- on what, in which layer and until when it may be edited never change (PLAT-29).
CREATE OR REPLACE FUNCTION app.comments_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  me text := nullif(current_setting('app.user_id', true), '');
BEGIN
  IF (NEW.id, NEW.unit_id, NEW.entity_type, NEW.entity_id, NEW.author_user_id, NEW.author_role_label, NEW.layer,
      NEW.corrects_comment_id, NEW.editable_until, NEW.created_at)
     IS DISTINCT FROM
     (OLD.id, OLD.unit_id, OLD.entity_type, OLD.entity_id, OLD.author_user_id, OLD.author_role_label, OLD.layer,
      OLD.corrects_comment_id, OLD.editable_until, OLD.created_at) THEN
    RAISE EXCEPTION 'COMMENT_LOCKED: who wrote a comment, on what and when cannot change' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.withdrawn_at IS NOT NULL AND (NEW.withdrawn_at, NEW.withdrawn_by_id, NEW.withdraw_reason)
     IS DISTINCT FROM (OLD.withdrawn_at, OLD.withdrawn_by_id, OLD.withdraw_reason) THEN
    RAISE EXCEPTION 'COMMENT_WITHDRAWN: a withdrawal cannot be undone or changed' USING ERRCODE = 'check_violation';
  END IF;
  IF (NEW.body, NEW.category) IS DISTINCT FROM (OLD.body, OLD.category) THEN
    IF OLD.withdrawn_at IS NOT NULL THEN
      RAISE EXCEPTION 'COMMENT_WITHDRAWN: a withdrawn comment cannot be edited' USING ERRCODE = 'check_violation';
    END IF;
    IF now() >= OLD.editable_until THEN
      RAISE EXCEPTION 'COMMENT_EDIT_WINDOW: the edit window of this comment has passed' USING ERRCODE = 'check_violation';
    END IF;
    IF me IS NULL OR me <> OLD.author_user_id::text THEN
      RAISE EXCEPTION 'COMMENT_NOT_AUTHOR: only the author edits a comment' USING ERRCODE = 'check_violation';
    END IF;
    INSERT INTO comment_revisions (id, unit_id, comment_id, revision_no, body, category, replaced_by_id)
    VALUES (gen_random_uuid(), OLD.unit_id, OLD.id,
            (SELECT coalesce(max(revision_no), 0) + 1 FROM comment_revisions WHERE comment_id = OLD.id),
            OLD.body, OLD.category, OLD.author_user_id);
  END IF;
  RETURN NEW;
END
$$;
DROP TRIGGER IF EXISTS comments_guard ON comments;
CREATE TRIGGER comments_guard BEFORE UPDATE ON comments FOR EACH ROW EXECUTE FUNCTION app.comments_guard();

-- Hotel tables: row-level security on the hotel, forced (AGENT.md §5).
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['comments', 'comment_revisions', 'comment_mentions'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I', t || '_scope', t);
    EXECUTE format('CREATE POLICY %I ON %I USING (app.unit_in_scope(unit_id)) WITH CHECK (app.unit_in_scope(unit_id))', t || '_scope', t);
  END LOOP;
END
$$;

-- ── The record-type checks, renewed (scripts/record-types-sql.ts) ──
ALTER TABLE audit.entries DROP CONSTRAINT IF EXISTS entries_entity_type_registered;
ALTER TABLE audit.entries ADD CONSTRAINT entries_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment'));
ALTER TABLE audit.entries DROP CONSTRAINT IF EXISTS entries_root_entity_type_registered;
ALTER TABLE audit.entries ADD CONSTRAINT entries_root_entity_type_registered CHECK (root_entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment'));
ALTER TABLE audit.sensitive_access DROP CONSTRAINT IF EXISTS sensitive_access_entity_type_registered;
ALTER TABLE audit.sensitive_access ADD CONSTRAINT sensitive_access_entity_type_registered CHECK (entity_type IS NULL OR entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment'));
ALTER TABLE process_numbers DROP CONSTRAINT IF EXISTS process_numbers_entity_type_registered;
ALTER TABLE process_numbers ADD CONSTRAINT process_numbers_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment'));
ALTER TABLE notifications DROP CONSTRAINT IF EXISTS notifications_entity_type_registered;
ALTER TABLE notifications ADD CONSTRAINT notifications_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment'));
ALTER TABLE reminders DROP CONSTRAINT IF EXISTS reminders_entity_type_registered;
ALTER TABLE reminders ADD CONSTRAINT reminders_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment'));
ALTER TABLE file_links DROP CONSTRAINT IF EXISTS file_links_entity_type_registered;
ALTER TABLE file_links ADD CONSTRAINT file_links_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment'));
ALTER TABLE upload_sessions DROP CONSTRAINT IF EXISTS upload_sessions_target_entity_type_registered;
ALTER TABLE upload_sessions ADD CONSTRAINT upload_sessions_target_entity_type_registered CHECK (target_entity_type IS NULL OR target_entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment'));
ALTER TABLE comments DROP CONSTRAINT IF EXISTS comments_entity_type_registered;
ALTER TABLE comments ADD CONSTRAINT comments_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task', 'File', 'Comment'));
