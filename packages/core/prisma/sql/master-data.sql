-- Master data (slice 2a part 3; PLAT-61, PLAT-62, PLAT-63): the rules on master_values that hold
-- whatever the service does. The service checks the same first and answers with a declared error;
-- these are the last line when two requests arrive at the same moment.

-- A local value's central mapping, and any value's replacement, is a value of the same list; the
-- mapping is a central one. The name of a hotel's own value that is in use may not repeat a central
-- name or synonym of the list (case and surrounding spaces ignored; decision of 31 Oct 2026): the hotel
-- uses the central value. A deactivated local value is left alone: after a merge its name is a synonym
-- of the central value on purpose.
CREATE OR REPLACE FUNCTION app.check_master_value() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  other record;
BEGIN
  IF NEW.central_mapping_id IS NOT NULL THEN
    SELECT list_key, unit_id INTO other FROM master_values WHERE id = NEW.central_mapping_id;
    IF NOT FOUND OR other.unit_id IS NOT NULL OR other.list_key <> NEW.list_key THEN
      RAISE EXCEPTION 'MASTER_VALUE_MAPPING_NOT_CENTRAL' USING ERRCODE = 'check_violation', DETAIL = 'value ' || NEW.id;
    END IF;
  END IF;
  IF NEW.replaced_by_id IS NOT NULL THEN
    SELECT list_key INTO other FROM master_values WHERE id = NEW.replaced_by_id;
    IF NOT FOUND OR other.list_key <> NEW.list_key OR NEW.replaced_by_id = NEW.id THEN
      RAISE EXCEPTION 'MASTER_VALUE_REPLACEMENT_OTHER_LIST' USING ERRCODE = 'check_violation', DETAIL = 'value ' || NEW.id;
    END IF;
  END IF;
  IF NEW.unit_id IS NOT NULL AND NEW.active AND EXISTS (
    SELECT 1 FROM master_values c
     WHERE c.list_key = NEW.list_key AND c.unit_id IS NULL
       AND (lower(btrim(c.label)) = lower(btrim(NEW.label))
            OR EXISTS (SELECT 1 FROM unnest(c.synonyms) AS s WHERE lower(btrim(s)) = lower(btrim(NEW.label))))
  ) THEN
    RAISE EXCEPTION 'MASTER_VALUE_SYNONYM_OF_CENTRAL' USING ERRCODE = 'check_violation', DETAIL = 'value ' || NEW.id;
  END IF;
  RETURN NEW;
END
$$;

DROP TRIGGER IF EXISTS master_values_check ON master_values;
CREATE TRIGGER master_values_check BEFORE INSERT OR UPDATE OF list_key, unit_id, label, active, central_mapping_id, replaced_by_id ON master_values
  FOR EACH ROW EXECUTE FUNCTION app.check_master_value();

-- Everyone reads the central values and the values of their hotels; a central value is written at
-- group level only, a hotel's value in that hotel (as on settings).
DROP POLICY IF EXISTS master_values_read ON master_values;
CREATE POLICY master_values_read ON master_values FOR SELECT
  USING (unit_id IS NULL OR app.unit_in_scope(unit_id));
DROP POLICY IF EXISTS master_values_insert ON master_values;
CREATE POLICY master_values_insert ON master_values FOR INSERT
  WITH CHECK (CASE WHEN unit_id IS NULL THEN app.group_level() ELSE app.unit_in_scope(unit_id) END);
DROP POLICY IF EXISTS master_values_update ON master_values;
CREATE POLICY master_values_update ON master_values FOR UPDATE
  USING (CASE WHEN unit_id IS NULL THEN app.group_level() ELSE app.unit_in_scope(unit_id) END)
  WITH CHECK (CASE WHEN unit_id IS NULL THEN app.group_level() ELSE app.unit_in_scope(unit_id) END);
