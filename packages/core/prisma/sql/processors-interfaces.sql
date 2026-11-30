-- Processor register and interfaces (slice 2h part 2; PLAT-74, PLAT-50): the rules that hold whatever the
-- services do. The register is the Super Admin's (admin.processors_manage, group level). An interface
-- connection of the group is readable by everyone signed in (the service decides who sees the page), a
-- hotel's in its hotel; both are written at group level and by the system (the regular check).
ALTER TABLE processors ENABLE ROW LEVEL SECURITY;
ALTER TABLE processors FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS processors_group ON processors;
CREATE POLICY processors_group ON processors USING (app.group_level()) WITH CHECK (app.group_level());

ALTER TABLE interface_connections ENABLE ROW LEVEL SECURITY;
ALTER TABLE interface_connections FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS interface_connections_read ON interface_connections;
CREATE POLICY interface_connections_read ON interface_connections FOR SELECT
  USING (unit_id IS NULL OR app.unit_in_scope(unit_id));
DROP POLICY IF EXISTS interface_connections_insert ON interface_connections;
CREATE POLICY interface_connections_insert ON interface_connections FOR INSERT WITH CHECK (app.group_level());
DROP POLICY IF EXISTS interface_connections_update ON interface_connections;
CREATE POLICY interface_connections_update ON interface_connections FOR UPDATE
  USING (app.group_level()) WITH CHECK (app.group_level());

-- D-5: no data to a service before it is documented. An interface that sends personal data outside and
-- is not a core service is switched on only while its processor is documented.
CREATE OR REPLACE FUNCTION app.check_interface_processor() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.active AND NEW.sends_personal_data AND NOT NEW.core THEN
    IF NEW.processor_id IS NULL OR NOT EXISTS (SELECT 1 FROM processors p WHERE p.id = NEW.processor_id AND p.state = 'DOCUMENTED') THEN
      RAISE EXCEPTION 'PROCESSOR_NOT_DOCUMENTED' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
DROP TRIGGER IF EXISTS interface_connections_processor ON interface_connections;
CREATE TRIGGER interface_connections_processor BEFORE INSERT OR UPDATE ON interface_connections
  FOR EACH ROW EXECUTE FUNCTION app.check_interface_processor();
