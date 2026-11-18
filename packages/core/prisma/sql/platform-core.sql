-- Platform core rules (area 02; docs/plans/foundation.md B1 "0104_platform_core").

-- The audit logs are evidence: no row is ever changed or removed, whoever asks. The retention job of
-- step 2 gets a narrow exception (anonymising values, row kept) when its role exists.
CREATE OR REPLACE FUNCTION audit.reject_change() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'AUDIT_APPEND_ONLY' USING ERRCODE = 'check_violation', DETAIL = TG_TABLE_NAME;
END
$$;

-- A setting row that is already in effect is history: only a row that has not started may be removed.
CREATE OR REPLACE FUNCTION app.settings_keep_history() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.effective_from <= now() THEN
    RAISE EXCEPTION 'SETTING_IN_EFFECT' USING ERRCODE = 'check_violation', DETAIL = OLD.key;
  END IF;
  RETURN OLD;
END
$$;

-- The hotel code is fixed for ever by its first process number (foundation plan, decision 11b).
CREATE OR REPLACE FUNCTION app.fix_unit_code_on_first_number() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  UPDATE units SET code_fixed_at = now() WHERE id = NEW.unit_id AND code_fixed_at IS NULL;
  RETURN NEW;
END
$$;
