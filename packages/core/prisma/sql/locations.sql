-- Apartments and areas (build step 4). Applied by the migration 20261201220000_locations; kept here as the
-- readable copy: a location belongs to a hotel, never to Central; row-level security on both tables.
CREATE OR REPLACE FUNCTION app.location_in_hotel() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM units WHERE id = NEW.unit_id AND type = 'HOTEL') THEN
    RAISE EXCEPTION 'LOCATION_NOT_IN_HOTEL' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
DROP TRIGGER IF EXISTS locations_in_hotel ON locations;
CREATE TRIGGER locations_in_hotel BEFORE INSERT OR UPDATE OF unit_id ON locations FOR EACH ROW EXECUTE FUNCTION app.location_in_hotel();

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['locations', 'location_notes'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I', t || '_scope', t);
    EXECUTE format('CREATE POLICY %I ON %I USING (app.unit_in_scope(unit_id)) WITH CHECK (app.unit_in_scope(unit_id))', t || '_scope', t);
  END LOOP;
END
$$;
