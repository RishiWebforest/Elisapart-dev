-- Rights rules that must hold whoever writes the row (area 01; docs/plans/foundation.md B1 "0103_rights").
-- Rules that need the grantor's own rights (cross-property grants, self-grants) are checked in core.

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
