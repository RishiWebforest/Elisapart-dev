-- 20261118110000_rights (step 1a; docs/plans/foundation.md B1 "0103_rights", area 01).
-- Permission catalogue, roles, assignments, individual overrides, protected fields, mask texts,
-- support access, view as user. The catalogue rows themselves come from the deploy-time seed
-- (scripts/seed-catalogue.ts), which reads the code catalogue.
-- Naming rule: scope_unit_id / scope_unit_group_id name the scope of a grant; they are not ownership
-- columns, so these tables carry no row-level security. The rights engine reads them before the
-- request's scope is known, and only core reads them.

CREATE TYPE record_scope AS ENUM ('ALL', 'DEPARTMENT', 'OWN', 'SUMMARY');
CREATE TYPE permission_scope_kind AS ENUM ('UNIT', 'GROUP');
CREATE TYPE role_kind AS ENUM ('STANDARD', 'CUSTOM');
CREATE TYPE role_profile AS ENUM ('SA', 'LA', 'DH', 'EMP', 'AST', 'OWN', 'PO', 'TO', 'SUP');
CREATE TYPE grant_effect AS ENUM ('GRANT', 'DENY');
CREATE TYPE grant_scope_type AS ENUM ('UNIT', 'UNIT_GROUP', 'ALL_HOTELS', 'GROUP_WIDE');
CREATE TYPE role_assignment_source AS ENUM ('MANUAL', 'ONBOARDING', 'SETUP_ASSISTANT', 'SUPPORT_GRANT', 'IMPORT');
CREATE TYPE permission_override_source AS ENUM ('MANUAL', 'SENSITIVE_DELEGATION', 'SUPPORT_GRANT', 'EMERGENCY_OFF_DUTY', 'HOME_OFFICE', 'FLOATER', 'SYSTEM');
CREATE TYPE field_category AS ENUM ('SALARY', 'BANK', 'DISCIPLINARY', 'PERSONNEL_INTERNAL', 'LEADERSHIP_NOTE', 'HEALTH', 'PAYROLL', 'BONUS', 'SECURITY');
CREATE TYPE mask_style AS ENUM ('REPLACEMENT_TEXT', 'HIDE_COLUMN', 'CHANGED_ONLY');
CREATE TYPE reveal_kind AS ENUM ('PERMISSIONS', 'NOBODY', 'AS_AUDITED_FIELD');
CREATE TYPE view_as_end_reason AS ENUM ('ENDED_BY_ADMIN', 'TIMEOUT', 'SESSION_ENDED');

-- ── permissions (seeded; read-only for the app) ──────────────────────────────
CREATE TABLE permissions (
  key                     text                  PRIMARY KEY CONSTRAINT permissions_key_format CHECK (key ~ '^[a-z]+\.[a-z0-9_]+$'),
  module                  module_key            NOT NULL,
  description             jsonb                 NOT NULL,
  sensitive               boolean               NOT NULL DEFAULT false,
  central_only            boolean               NOT NULL DEFAULT false,
  scope_kind              permission_scope_kind NOT NULL DEFAULT 'UNIT',
  allowed_record_scopes   record_scope[]        NOT NULL,
  requires                text[]                NOT NULL DEFAULT '{}',
  self_approval_forbidden boolean               NOT NULL DEFAULT false,
  created_at              timestamptz(6)        NOT NULL DEFAULT now(),
  updated_at              timestamptz(6)        NOT NULL DEFAULT now(),
  CONSTRAINT permissions_key_matches_module CHECK (split_part(key, '.', 1) = module::text)
);
REVOKE INSERT, UPDATE, DELETE ON permissions FROM elisapart_app;

-- ── roles, role_permissions ──────────────────────────────────────────────────
CREATE TABLE roles (
  id                    uuid           PRIMARY KEY,
  key                   text           NOT NULL CONSTRAINT roles_key_format CHECK (key ~ '^[A-Z][A-Z0-9_]*$'),
  name                  jsonb          NOT NULL,
  kind                  role_kind      NOT NULL DEFAULT 'CUSTOM',
  profile               role_profile,
  based_on_role_id      uuid           REFERENCES roles (id),
  allowed_account_kinds user_kind[]    NOT NULL,
  -- Scopes beyond one unit (group, all hotels, group-wide) are possible for group roles only.
  allows_group_scopes   boolean        NOT NULL DEFAULT false,
  description           text,
  active                boolean        NOT NULL DEFAULT true,
  created_at            timestamptz(6) NOT NULL DEFAULT now(),
  created_by_id         uuid           REFERENCES users (id),
  updated_at            timestamptz(6) NOT NULL DEFAULT now(),
  updated_by_id         uuid           REFERENCES users (id),
  version               integer        NOT NULL DEFAULT 1,
  CONSTRAINT roles_profile_only_standard CHECK ((kind = 'STANDARD') = (profile IS NOT NULL))
);
CREATE UNIQUE INDEX roles_key_key ON roles (key);
CREATE UNIQUE INDEX roles_profile_key ON roles (profile);

CREATE TABLE role_permissions (
  role_id        uuid         NOT NULL REFERENCES roles (id),
  permission_key text         NOT NULL REFERENCES permissions (key),
  record_scope   record_scope NOT NULL,
  PRIMARY KEY (role_id, permission_key)
);
CREATE INDEX role_permissions_permission_idx ON role_permissions (permission_key);

-- ── role_unit_permissions (unit-owned: a hotel's exception on a role) ────────
CREATE TABLE role_unit_permissions (
  id             uuid           PRIMARY KEY,
  role_id        uuid           NOT NULL REFERENCES roles (id),
  unit_id        uuid           NOT NULL REFERENCES units (id),
  permission_key text           NOT NULL REFERENCES permissions (key),
  effect         grant_effect   NOT NULL,
  record_scope   record_scope,
  reason         text           NOT NULL,
  set_by_id      uuid           NOT NULL REFERENCES users (id),
  created_at     timestamptz(6) NOT NULL DEFAULT now(),
  updated_at     timestamptz(6) NOT NULL DEFAULT now(),
  version        integer        NOT NULL DEFAULT 1,
  CONSTRAINT role_unit_permissions_grant_scope CHECK ((effect = 'GRANT') = (record_scope IS NOT NULL))
);
CREATE UNIQUE INDEX role_unit_permissions_key ON role_unit_permissions (role_id, unit_id, permission_key);
CREATE INDEX role_unit_permissions_unit_idx ON role_unit_permissions (unit_id);
ALTER TABLE role_unit_permissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE role_unit_permissions FORCE ROW LEVEL SECURITY;
CREATE POLICY role_unit_permissions_scope ON role_unit_permissions
  USING (app.unit_in_scope(unit_id)) WITH CHECK (app.unit_in_scope(unit_id));

-- ── role_assignments ─────────────────────────────────────────────────────────
-- Active = valid_from <= now < coalesce(ended_at, valid_to, infinity). Rows are never deleted.
CREATE TABLE role_assignments (
  id                  uuid                   PRIMARY KEY,
  user_id             uuid                   NOT NULL REFERENCES users (id),
  role_id             uuid                   NOT NULL REFERENCES roles (id),
  scope_type          grant_scope_type       NOT NULL,
  scope_unit_id       uuid                   REFERENCES units (id),
  scope_unit_group_id uuid                   REFERENCES unit_groups (id),
  valid_from          timestamptz(6)         NOT NULL DEFAULT now(),
  valid_to            timestamptz(6),
  reason              text,
  assigned_by_id      uuid                   NOT NULL REFERENCES users (id),
  source              role_assignment_source NOT NULL DEFAULT 'MANUAL',
  source_id           uuid,
  ended_at            timestamptz(6),
  ended_by_id         uuid                   REFERENCES users (id),
  created_at          timestamptz(6)         NOT NULL DEFAULT now(),
  CONSTRAINT role_assignments_scope_columns CHECK (
    (scope_type = 'UNIT' AND scope_unit_id IS NOT NULL AND scope_unit_group_id IS NULL)
    OR (scope_type = 'UNIT_GROUP' AND scope_unit_group_id IS NOT NULL AND scope_unit_id IS NULL)
    OR (scope_type IN ('ALL_HOTELS', 'GROUP_WIDE') AND scope_unit_id IS NULL AND scope_unit_group_id IS NULL)
  ),
  CONSTRAINT role_assignments_reason_beyond_unit CHECK (scope_type = 'UNIT' OR reason IS NOT NULL),
  CONSTRAINT role_assignments_period CHECK (valid_to IS NULL OR valid_to > valid_from)
);
CREATE INDEX role_assignments_user_idx ON role_assignments (user_id);
CREATE INDEX role_assignments_role_idx ON role_assignments (role_id);
CREATE INDEX role_assignments_unit_idx ON role_assignments (scope_unit_id);
CREATE INDEX role_assignments_source_idx ON role_assignments (source, source_id);
REVOKE DELETE ON role_assignments FROM elisapart_app;

-- ── permission_overrides ─────────────────────────────────────────────────────
-- One permission, or every non-sensitive permission of a module. DENY beats every grant.
-- subject_employee_id gets its FK with the Employee table (step 3).
CREATE TABLE permission_overrides (
  id                      uuid                       PRIMARY KEY,
  user_id                 uuid                       NOT NULL REFERENCES users (id),
  permission_key          text                       REFERENCES permissions (key),
  module                  module_key,
  effect                  grant_effect               NOT NULL,
  record_scope            record_scope,
  scope_type              grant_scope_type           NOT NULL,
  scope_unit_id           uuid                       REFERENCES units (id),
  scope_unit_group_id     uuid                       REFERENCES unit_groups (id),
  subject_employee_id     uuid,
  valid_from              timestamptz(6)             NOT NULL DEFAULT now(),
  valid_to                timestamptz(6),
  reason                  text,
  granted_by_id           uuid                       NOT NULL REFERENCES users (id),
  source                  permission_override_source NOT NULL DEFAULT 'MANUAL',
  source_id               uuid,
  expiry_reminder_sent_at timestamptz(6),
  revoked_at              timestamptz(6),
  revoked_by_id           uuid                       REFERENCES users (id),
  revoke_reason           text,
  created_at              timestamptz(6)             NOT NULL DEFAULT now(),
  CONSTRAINT permission_overrides_key_or_module CHECK ((permission_key IS NULL) <> (module IS NULL)),
  CONSTRAINT permission_overrides_grant_scope CHECK ((effect = 'GRANT') = (record_scope IS NOT NULL)),
  CONSTRAINT permission_overrides_subject_only_deny CHECK (subject_employee_id IS NULL OR effect = 'DENY'),
  CONSTRAINT permission_overrides_scope_columns CHECK (
    (scope_type = 'UNIT' AND scope_unit_id IS NOT NULL AND scope_unit_group_id IS NULL)
    OR (scope_type = 'UNIT_GROUP' AND scope_unit_group_id IS NOT NULL AND scope_unit_id IS NULL)
    OR (scope_type IN ('ALL_HOTELS', 'GROUP_WIDE') AND scope_unit_id IS NULL AND scope_unit_group_id IS NULL)
  ),
  CONSTRAINT permission_overrides_delegation_dated CHECK (source <> 'SENSITIVE_DELEGATION' OR (valid_to IS NOT NULL AND reason IS NOT NULL)),
  CONSTRAINT permission_overrides_reason CHECK (reason IS NOT NULL OR (effect = 'GRANT' AND source = 'MANUAL')),
  CONSTRAINT permission_overrides_period CHECK (valid_to IS NULL OR valid_to > valid_from)
);
CREATE INDEX permission_overrides_user_idx ON permission_overrides (user_id);
CREATE INDEX permission_overrides_unit_idx ON permission_overrides (scope_unit_id);
CREATE INDEX permission_overrides_source_idx ON permission_overrides (source, source_id);
CREATE INDEX permission_overrides_expiry_idx ON permission_overrides (valid_to) WHERE valid_to IS NOT NULL AND revoked_at IS NULL;
REVOKE DELETE ON permission_overrides FROM elisapart_app;

-- ── protected_fields (seeded; read-only for the app) ─────────────────────────
-- reveal_permission_keys: every key is needed (payroll amounts need the salary right as well).
-- An array can't carry a foreign key; the seed and the catalogue test check that each key exists.
CREATE TABLE protected_fields (
  key                    text           PRIMARY KEY,
  entity_name            text           NOT NULL,
  field_paths            text[]         NOT NULL,
  category               field_category,
  reveal_kind            reveal_kind    NOT NULL,
  reveal_permission_keys text[]         NOT NULL DEFAULT '{}',
  reveal_record_scope    record_scope,
  edit_permission_key    text           REFERENCES permissions (key),
  self_visible           boolean        NOT NULL DEFAULT false,
  mask_style             mask_style     NOT NULL,
  log_access             boolean        NOT NULL DEFAULT false,
  description            jsonb          NOT NULL,
  created_at             timestamptz(6) NOT NULL DEFAULT now(),
  updated_at             timestamptz(6) NOT NULL DEFAULT now(),
  CONSTRAINT protected_fields_reveal_keys CHECK ((reveal_kind = 'PERMISSIONS') = (cardinality(reveal_permission_keys) > 0)),
  CONSTRAINT protected_fields_category CHECK ((category IS NULL) = (reveal_kind = 'AS_AUDITED_FIELD'))
);
REVOKE INSERT, UPDATE, DELETE ON protected_fields FROM elisapart_app;

-- ── field_mask_rules (central default with unit_id null, or one per unit) ────
CREATE TABLE field_mask_rules (
  id               uuid           PRIMARY KEY,
  field_key        text           NOT NULL REFERENCES protected_fields (key),
  unit_id          uuid           REFERENCES units (id),
  replacement_text jsonb          NOT NULL,
  active           boolean        NOT NULL DEFAULT true,
  set_by_id        uuid           NOT NULL REFERENCES users (id),
  created_at       timestamptz(6) NOT NULL DEFAULT now(),
  updated_at       timestamptz(6) NOT NULL DEFAULT now(),
  version          integer        NOT NULL DEFAULT 1
);
CREATE UNIQUE INDEX field_mask_rules_field_unit_key
  ON field_mask_rules (field_key, coalesce(unit_id, '00000000-0000-0000-0000-000000000000'::uuid));
CREATE INDEX field_mask_rules_unit_idx ON field_mask_rules (unit_id);
-- Everyone reads the central default; only group level changes it.
ALTER TABLE field_mask_rules ENABLE ROW LEVEL SECURITY;
ALTER TABLE field_mask_rules FORCE ROW LEVEL SECURITY;
CREATE POLICY field_mask_rules_read ON field_mask_rules FOR SELECT
  USING (unit_id IS NULL OR app.unit_in_scope(unit_id));
CREATE POLICY field_mask_rules_insert ON field_mask_rules FOR INSERT
  WITH CHECK (CASE WHEN unit_id IS NULL THEN app.group_level() ELSE app.unit_in_scope(unit_id) END);
CREATE POLICY field_mask_rules_update ON field_mask_rules FOR UPDATE
  USING (CASE WHEN unit_id IS NULL THEN app.group_level() ELSE app.unit_in_scope(unit_id) END)
  WITH CHECK (CASE WHEN unit_id IS NULL THEN app.group_level() ELSE app.unit_in_scope(unit_id) END);
REVOKE DELETE ON field_mask_rules FROM elisapart_app;

-- ── support_access_grants ────────────────────────────────────────────────────
CREATE TABLE support_access_grants (
  id                      uuid             PRIMARY KEY,
  support_user_id         uuid             NOT NULL REFERENCES users (id),
  granted_by_id           uuid             NOT NULL REFERENCES users (id),
  reason                  text             NOT NULL,
  scope_type              grant_scope_type NOT NULL,
  scope_unit_id           uuid             REFERENCES units (id),
  scope_unit_group_id     uuid             REFERENCES unit_groups (id),
  role_id                 uuid             NOT NULL REFERENCES roles (id),
  included_sensitive_keys text[]           NOT NULL DEFAULT '{}',
  starts_at               timestamptz(6)   NOT NULL DEFAULT now(),
  ends_at                 timestamptz(6)   NOT NULL,
  ended_at                timestamptz(6),
  ended_by_id             uuid             REFERENCES users (id),
  created_at              timestamptz(6)   NOT NULL DEFAULT now(),
  CONSTRAINT support_access_grants_scope_columns CHECK (
    (scope_type = 'UNIT' AND scope_unit_id IS NOT NULL AND scope_unit_group_id IS NULL)
    OR (scope_type = 'UNIT_GROUP' AND scope_unit_group_id IS NOT NULL AND scope_unit_id IS NULL)
    OR (scope_type IN ('ALL_HOTELS', 'GROUP_WIDE') AND scope_unit_id IS NULL AND scope_unit_group_id IS NULL)
  ),
  CONSTRAINT support_access_grants_period CHECK (ends_at > starts_at)
);
CREATE INDEX support_access_grants_user_idx ON support_access_grants (support_user_id);
REVOKE DELETE ON support_access_grants FROM elisapart_app;

-- ── view_as_sessions ─────────────────────────────────────────────────────────
CREATE TABLE view_as_sessions (
  id             uuid           PRIMARY KEY,
  admin_user_id  uuid           NOT NULL REFERENCES users (id),
  target_user_id uuid           NOT NULL REFERENCES users (id),
  session_id     uuid           NOT NULL REFERENCES sessions (id),
  active_unit_id uuid           REFERENCES units (id),
  reason         text,
  started_at     timestamptz(6) NOT NULL DEFAULT now(),
  ended_at       timestamptz(6),
  end_reason     view_as_end_reason,
  CONSTRAINT view_as_sessions_not_self CHECK (admin_user_id <> target_user_id),
  CONSTRAINT view_as_sessions_end_consistent CHECK ((ended_at IS NULL) = (end_reason IS NULL))
);
-- One active simulation per admin.
CREATE UNIQUE INDEX view_as_sessions_one_active ON view_as_sessions (admin_user_id) WHERE ended_at IS NULL;
CREATE INDEX view_as_sessions_target_idx ON view_as_sessions (target_user_id);
REVOKE DELETE ON view_as_sessions FROM elisapart_app;

ALTER TABLE sessions
  ADD CONSTRAINT sessions_view_as_session_id_fkey FOREIGN KEY (view_as_session_id) REFERENCES view_as_sessions (id);

-- ── Rules (prisma/sql/rights.sql) ────────────────────────────────────────────
-- The seeded catalogue is read-only for the app: standard roles and their permissions change only
-- through the deploy-time seed, which runs as the owner.
CREATE OR REPLACE FUNCTION app.lock_standard_roles() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  affected_role uuid;
  role_kind_value role_kind;
BEGIN
  IF current_user <> 'elisapart_app' THEN
    RETURN coalesce(NEW, OLD);
  END IF;
  IF TG_TABLE_NAME = 'roles' THEN
    IF (TG_OP <> 'INSERT' AND OLD.kind = 'STANDARD') OR (TG_OP <> 'DELETE' AND NEW.kind = 'STANDARD') THEN
      RAISE EXCEPTION 'STANDARD_ROLE_LOCKED' USING ERRCODE = 'check_violation';
    END IF;
  ELSE
    affected_role := CASE WHEN TG_OP = 'DELETE' THEN OLD.role_id ELSE NEW.role_id END;
    SELECT kind INTO role_kind_value FROM roles WHERE id = affected_role;
    IF role_kind_value = 'STANDARD' THEN
      RAISE EXCEPTION 'STANDARD_ROLE_LOCKED' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN coalesce(NEW, OLD);
END
$$;

-- A record scope must be one the permission allows.
CREATE OR REPLACE FUNCTION app.check_record_scope() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  allowed record_scope[];
BEGIN
  IF NEW.permission_key IS NULL OR NEW.record_scope IS NULL THEN
    RETURN NEW;
  END IF;
  SELECT allowed_record_scopes INTO allowed FROM permissions WHERE key = NEW.permission_key;
  IF NOT (NEW.record_scope = ANY (allowed)) THEN
    RAISE EXCEPTION 'RECORD_SCOPE_NOT_ALLOWED' USING ERRCODE = 'check_violation', DETAIL = NEW.permission_key || ' ' || NEW.record_scope;
  END IF;
  RETURN NEW;
END
$$;

-- A role is only for the account kinds it names, and scopes beyond one unit only for group roles.
CREATE OR REPLACE FUNCTION app.check_role_assignment() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  user_kind_value user_kind;
  allowed_kinds user_kind[];
  group_scopes boolean;
BEGIN
  SELECT kind INTO user_kind_value FROM users WHERE id = NEW.user_id;
  SELECT allowed_account_kinds, allows_group_scopes INTO allowed_kinds, group_scopes FROM roles WHERE id = NEW.role_id;
  IF NOT (user_kind_value = ANY (allowed_kinds)) THEN
    RAISE EXCEPTION 'ROLE_NOT_ALLOWED_FOR_ACCOUNT' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.scope_type <> 'UNIT' AND NOT group_scopes THEN
    RAISE EXCEPTION 'SCOPE_NOT_ALLOWED_FOR_ROLE' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;

-- Lock-out protection: the last active group-wide Super Admin assignment can't be ended.
CREATE OR REPLACE FUNCTION app.keep_last_super_admin() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  is_sa boolean;
  others integer;
BEGIN
  IF OLD.scope_type <> 'GROUP_WIDE' OR OLD.ended_at IS NOT NULL OR (OLD.valid_to IS NOT NULL AND OLD.valid_to <= now()) THEN
    RETURN NEW;
  END IF;
  IF NEW.ended_at IS NULL AND NEW.valid_to IS NOT DISTINCT FROM OLD.valid_to AND NEW.scope_type = 'GROUP_WIDE' AND NEW.role_id = OLD.role_id THEN
    RETURN NEW;
  END IF;
  SELECT profile = 'SA' INTO is_sa FROM roles WHERE id = OLD.role_id;
  IF NOT coalesce(is_sa, false) THEN
    RETURN NEW;
  END IF;
  SELECT count(*) INTO others
  FROM role_assignments a JOIN roles r ON r.id = a.role_id JOIN users u ON u.id = a.user_id
  WHERE a.id <> OLD.id AND r.profile = 'SA' AND a.scope_type = 'GROUP_WIDE' AND a.ended_at IS NULL
    AND a.valid_from <= now() AND (a.valid_to IS NULL OR a.valid_to > now()) AND u.status <> 'DEACTIVATED';
  IF others = 0 THEN
    RAISE EXCEPTION 'LAST_SUPER_ADMIN' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;

-- An individual grant of a sensitive permission is always time-limited and has a reason
-- (foundation plan, decision 12). A deny needs no end date.
CREATE OR REPLACE FUNCTION app.check_permission_override() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  is_sensitive boolean;
BEGIN
  IF NEW.permission_key IS NOT NULL AND NEW.effect = 'GRANT' THEN
    SELECT sensitive INTO is_sensitive FROM permissions WHERE key = NEW.permission_key;
    IF is_sensitive AND NEW.reason IS NULL THEN
      RAISE EXCEPTION 'REASON_REQUIRED' USING ERRCODE = 'check_violation';
    END IF;
    IF is_sensitive AND NEW.valid_to IS NULL THEN
      RAISE EXCEPTION 'END_DATE_REQUIRED' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END
$$;

-- Support access is only for SUPPORT accounts.
CREATE OR REPLACE FUNCTION app.check_support_grant() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF (SELECT kind FROM users WHERE id = NEW.support_user_id) <> 'SUPPORT' THEN
    RAISE EXCEPTION 'SUPPORT_ACCOUNT_REQUIRED' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;

-- users.rights_version is the key of the permission cache: every change to a person's grants bumps
-- it, and a change to a role bumps it for everyone who holds the role.
CREATE OR REPLACE FUNCTION app.bump_rights_version() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  affected_role uuid;
BEGIN
  IF TG_TABLE_NAME IN ('role_assignments', 'permission_overrides') THEN
    UPDATE users SET rights_version = rights_version + 1 WHERE id = coalesce(NEW.user_id, OLD.user_id);
  ELSIF TG_TABLE_NAME = 'support_access_grants' THEN
    UPDATE users SET rights_version = rights_version + 1 WHERE id = coalesce(NEW.support_user_id, OLD.support_user_id);
  ELSE
    affected_role := CASE WHEN TG_OP = 'DELETE' THEN OLD.role_id ELSE NEW.role_id END;
    UPDATE users SET rights_version = rights_version + 1
    WHERE id IN (SELECT user_id FROM role_assignments WHERE role_id = affected_role);
  END IF;
  RETURN coalesce(NEW, OLD);
END
$$;

CREATE TRIGGER roles_lock_standard BEFORE INSERT OR UPDATE OR DELETE ON roles
  FOR EACH ROW EXECUTE FUNCTION app.lock_standard_roles();
CREATE TRIGGER role_permissions_lock_standard BEFORE INSERT OR UPDATE OR DELETE ON role_permissions
  FOR EACH ROW EXECUTE FUNCTION app.lock_standard_roles();

CREATE TRIGGER role_permissions_record_scope BEFORE INSERT OR UPDATE ON role_permissions
  FOR EACH ROW EXECUTE FUNCTION app.check_record_scope();
CREATE TRIGGER role_unit_permissions_record_scope BEFORE INSERT OR UPDATE ON role_unit_permissions
  FOR EACH ROW EXECUTE FUNCTION app.check_record_scope();
CREATE TRIGGER permission_overrides_record_scope BEFORE INSERT OR UPDATE ON permission_overrides
  FOR EACH ROW EXECUTE FUNCTION app.check_record_scope();

CREATE TRIGGER role_assignments_check BEFORE INSERT OR UPDATE OF user_id, role_id, scope_type ON role_assignments
  FOR EACH ROW EXECUTE FUNCTION app.check_role_assignment();
CREATE TRIGGER role_assignments_keep_last_sa BEFORE UPDATE ON role_assignments
  FOR EACH ROW EXECUTE FUNCTION app.keep_last_super_admin();
CREATE TRIGGER permission_overrides_check BEFORE INSERT OR UPDATE ON permission_overrides
  FOR EACH ROW EXECUTE FUNCTION app.check_permission_override();
CREATE TRIGGER support_access_grants_check BEFORE INSERT OR UPDATE OF support_user_id ON support_access_grants
  FOR EACH ROW EXECUTE FUNCTION app.check_support_grant();

CREATE TRIGGER role_assignments_bump AFTER INSERT OR UPDATE ON role_assignments
  FOR EACH ROW EXECUTE FUNCTION app.bump_rights_version();
CREATE TRIGGER permission_overrides_bump AFTER INSERT OR UPDATE ON permission_overrides
  FOR EACH ROW EXECUTE FUNCTION app.bump_rights_version();
CREATE TRIGGER support_access_grants_bump AFTER INSERT OR UPDATE ON support_access_grants
  FOR EACH ROW EXECUTE FUNCTION app.bump_rights_version();
CREATE TRIGGER role_permissions_bump AFTER INSERT OR UPDATE OR DELETE ON role_permissions
  FOR EACH ROW EXECUTE FUNCTION app.bump_rights_version();
CREATE TRIGGER role_unit_permissions_bump AFTER INSERT OR UPDATE OR DELETE ON role_unit_permissions
  FOR EACH ROW EXECUTE FUNCTION app.bump_rights_version();
