-- units: the code is fixed for ever once code_fixed_at is set (SA-03 "fix the hotel code"),
-- and code_fixed_at itself can't be cleared.
CREATE OR REPLACE FUNCTION app.units_guard_code() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.code_fixed_at IS NOT NULL THEN
    IF NEW.code IS DISTINCT FROM OLD.code THEN
      RAISE EXCEPTION 'UNIT_CODE_FIXED' USING ERRCODE = 'check_violation', DETAIL = 'unit ' || OLD.id;
    END IF;
    IF NEW.code_fixed_at IS NULL THEN
      RAISE EXCEPTION 'UNIT_CODE_FIXED' USING ERRCODE = 'check_violation', DETAIL = 'unit ' || OLD.id;
    END IF;
  END IF;
  RETURN NEW;
END
$$;

DROP TRIGGER IF EXISTS units_guard_code ON units;
CREATE TRIGGER units_guard_code BEFORE UPDATE ON units
  FOR EACH ROW EXECUTE FUNCTION app.units_guard_code();
