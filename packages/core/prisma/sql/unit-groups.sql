-- unit_groups: the hierarchy must stay a tree (no group below itself).
CREATE OR REPLACE FUNCTION app.unit_groups_no_cycle() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  cursor_id uuid := NEW.parent_id;
  depth integer := 0;
BEGIN
  WHILE cursor_id IS NOT NULL LOOP
    IF cursor_id = NEW.id THEN
      RAISE EXCEPTION 'UNIT_GROUP_CYCLE' USING ERRCODE = 'check_violation', DETAIL = 'group ' || NEW.id;
    END IF;
    depth := depth + 1;
    IF depth > 50 THEN
      RAISE EXCEPTION 'UNIT_GROUP_TOO_DEEP' USING ERRCODE = 'check_violation';
    END IF;
    SELECT parent_id INTO cursor_id FROM unit_groups WHERE id = cursor_id;
  END LOOP;
  RETURN NEW;
END
$$;

DROP TRIGGER IF EXISTS unit_groups_no_cycle ON unit_groups;
CREATE TRIGGER unit_groups_no_cycle BEFORE INSERT OR UPDATE OF parent_id ON unit_groups
  FOR EACH ROW EXECUTE FUNCTION app.unit_groups_no_cycle();
