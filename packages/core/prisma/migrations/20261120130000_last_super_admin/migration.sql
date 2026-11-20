-- Review 01, F-08 (docs/plans/review-01-fixes.md, M-1; decided 20 Nov 2026).
-- A Super Admin "remains" only with a group-wide Super Admin role that runs now, has no end date and
-- is not ended, on an account that is ACTIVE. The last one that remains cannot be ended, given an end
-- date or moved, and its account cannot leave ACTIVE. Before: every running Super Admin role on a
-- not-deactivated account counted, the account had no rule at all, and two changes at the same moment
-- could both pass.
-- Both functions take the same transaction lock before they count, so two changes are checked one
-- after the other; each statement in a trigger function sees what was committed before it.
-- Undo: restore app.keep_last_super_admin() from 20261118110000_rights and drop the users trigger and
-- app.keep_last_super_admin_account().

CREATE OR REPLACE FUNCTION app.keep_last_super_admin() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  was_lasting boolean;
  others integer;
BEGIN
  SELECT r.profile = 'SA' AND u.status = 'ACTIVE'
    INTO was_lasting
    FROM roles r, users u
   WHERE r.id = OLD.role_id AND u.id = OLD.user_id;
  was_lasting := coalesce(was_lasting, false)
    AND OLD.scope_type = 'GROUP_WIDE' AND OLD.ended_at IS NULL AND OLD.valid_to IS NULL AND OLD.valid_from <= now();
  IF NOT was_lasting THEN
    RETURN NEW;
  END IF;
  IF NEW.scope_type = 'GROUP_WIDE' AND NEW.ended_at IS NULL AND NEW.valid_to IS NULL AND NEW.valid_from <= now()
     AND NEW.role_id = OLD.role_id AND NEW.user_id = OLD.user_id THEN
    RETURN NEW;
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('app.keep_last_super_admin'));
  SELECT count(*) INTO others
    FROM role_assignments a JOIN roles r ON r.id = a.role_id JOIN users u ON u.id = a.user_id
   WHERE a.id <> OLD.id AND r.profile = 'SA' AND a.scope_type = 'GROUP_WIDE' AND a.ended_at IS NULL
     AND a.valid_to IS NULL AND a.valid_from <= now() AND u.status = 'ACTIVE';
  IF others = 0 THEN
    RAISE EXCEPTION 'LAST_SUPER_ADMIN' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;

CREATE OR REPLACE FUNCTION app.keep_last_super_admin_account() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  holds boolean;
  others integer;
BEGIN
  IF OLD.status <> 'ACTIVE' OR NEW.status = 'ACTIVE' THEN
    RETURN NEW;
  END IF;
  SELECT EXISTS (
    SELECT 1 FROM role_assignments a JOIN roles r ON r.id = a.role_id
     WHERE a.user_id = OLD.id AND r.profile = 'SA' AND a.scope_type = 'GROUP_WIDE' AND a.ended_at IS NULL
       AND a.valid_to IS NULL AND a.valid_from <= now()
  ) INTO holds;
  IF NOT holds THEN
    RETURN NEW;
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('app.keep_last_super_admin'));
  SELECT count(*) INTO others
    FROM role_assignments a JOIN roles r ON r.id = a.role_id JOIN users u ON u.id = a.user_id
   WHERE a.user_id <> OLD.id AND r.profile = 'SA' AND a.scope_type = 'GROUP_WIDE' AND a.ended_at IS NULL
     AND a.valid_to IS NULL AND a.valid_from <= now() AND u.status = 'ACTIVE';
  IF others = 0 THEN
    RAISE EXCEPTION 'LAST_SUPER_ADMIN' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER users_keep_last_super_admin BEFORE UPDATE OF status ON users
  FOR EACH ROW EXECUTE FUNCTION app.keep_last_super_admin_account();
