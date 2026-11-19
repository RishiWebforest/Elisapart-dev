-- 20261119090000_units_admin (step 1b-1; docs/plans/foundation-1b.md, decisions D-2 and row 5).
-- "Mitarbeiter" (hr) and "Aufgaben" (tasks) get stages like the other modules but can never be
-- switched off; a unit's colours can be the group colours (null).

ALTER TABLE unit_modules DROP CONSTRAINT unit_modules_switchable;
ALTER TABLE unit_modules ADD CONSTRAINT unit_modules_switchable CHECK (module NOT IN ('platform', 'admin'));
ALTER TABLE unit_modules ADD CONSTRAINT unit_modules_never_off CHECK (module NOT IN ('hr', 'tasks') OR stage <> 'OFF');

ALTER TABLE unit_brandings ALTER COLUMN primary_color DROP NOT NULL;
ALTER TABLE unit_brandings ALTER COLUMN accent_color DROP NOT NULL;
ALTER TABLE unit_brandings ADD CONSTRAINT unit_brandings_colours_together CHECK ((primary_color IS NULL) = (accent_color IS NULL));

-- Existing units: hr and tasks start in Test. Ids are uuid v7 like the ones core creates.
CREATE FUNCTION pg_temp.uuid7() RETURNS uuid LANGUAGE sql VOLATILE AS $$
  SELECT encode(
    set_bit(set_bit(overlay(uuid_send(gen_random_uuid()) PLACING substring(int8send(floor(extract(epoch FROM clock_timestamp()) * 1000)::bigint) FROM 3) FROM 1 FOR 6), 52, 1), 53, 1),
    'hex')::uuid
$$;
SELECT set_config('app.scope', 'system', false);
INSERT INTO unit_modules (id, unit_id, module, stage)
SELECT pg_temp.uuid7(), u.id, m.module::module_key, 'TEST'
FROM units u CROSS JOIN (VALUES ('hr'), ('tasks')) AS m (module)
ON CONFLICT (unit_id, module) DO NOTHING;
SELECT set_config('app.scope', '', false);
