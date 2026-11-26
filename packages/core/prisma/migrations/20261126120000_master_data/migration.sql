-- Slice 2a part 3 (docs/plans/shared-services-2a.md, approved 26 Nov 2026): master data.
-- master_lists: the catalogue of governed lists, filled from code when migrations run (like the rights
-- catalogue); the app role only reads it. master_values: the values of the simple lists, central
-- (unit_id empty) or a hotel's own. Values are never deleted; a deactivated value stays on old records.
-- Beyond the data model (02-platform-services.md): the standard columns and `version`, the review
-- columns (who, when, why), `replaced_by_id` ("new records instead under"), and the review states
-- named after the three outcomes of the review (merged, kept local, adopted).
-- Undo: drop master_values, master_lists, the function app.check_master_value and the two enums.

CREATE TYPE master_list_storage AS ENUM ('GENERIC', 'OWN_TABLE');
CREATE TYPE master_review_status AS ENUM ('NOT_REQUIRED', 'PENDING', 'MERGED', 'KEPT_LOCAL', 'ADOPTED');

-- ── master_lists (group table; seeded, read-only for the app) ────────────────
CREATE TABLE master_lists (
  list_key     text                PRIMARY KEY,
  label        jsonb               NOT NULL,
  module       text                NOT NULL,
  storage      master_list_storage NOT NULL,
  allows_local boolean             NOT NULL,
  review_local boolean             NOT NULL,
  sort_order   integer             NOT NULL DEFAULT 0,
  CONSTRAINT master_lists_key_format CHECK (list_key ~ '^[a-z][a-z0-9-]{1,39}$')
);
REVOKE INSERT, UPDATE, DELETE ON master_lists FROM elisapart_app;

-- ── master_values (central when unit_id is empty, else a hotel's own) ────────
CREATE TABLE master_values (
  id                 uuid                 PRIMARY KEY,
  list_key           text                 NOT NULL REFERENCES master_lists (list_key),
  unit_id            uuid                 REFERENCES units (id),
  code               text                 NOT NULL,
  label              text                 NOT NULL,
  labels             jsonb                NOT NULL DEFAULT '{}',
  synonyms           text[]               NOT NULL DEFAULT '{}',
  is_local           boolean              NOT NULL,
  central_mapping_id uuid                 REFERENCES master_values (id),
  review_status      master_review_status NOT NULL DEFAULT 'NOT_REQUIRED',
  reviewed_at        timestamptz(6),
  reviewed_by_id     uuid                 REFERENCES users (id),
  review_note        text,
  replaced_by_id     uuid                 REFERENCES master_values (id),
  sort_order         integer              NOT NULL DEFAULT 0,
  active             boolean              NOT NULL DEFAULT true,
  deactivated_at     timestamptz(6),
  deactivated_by_id  uuid                 REFERENCES users (id),
  created_at         timestamptz(6)       NOT NULL DEFAULT now(),
  created_by_id      uuid                 REFERENCES users (id),
  updated_at         timestamptz(6)       NOT NULL DEFAULT now(),
  updated_by_id      uuid                 REFERENCES users (id),
  version            integer              NOT NULL DEFAULT 1,
  CONSTRAINT master_values_local_has_unit CHECK (is_local = (unit_id IS NOT NULL)),
  CONSTRAINT master_values_local_mapped CHECK (NOT is_local OR central_mapping_id IS NOT NULL),
  CONSTRAINT master_values_central_unmapped CHECK (is_local OR central_mapping_id IS NULL),
  CONSTRAINT master_values_label_filled CHECK (btrim(label) <> ''),
  CONSTRAINT master_values_code_format CHECK (code ~ '^[a-z0-9][a-z0-9-]{0,59}$'),
  CONSTRAINT master_values_deactivated CHECK (active = (deactivated_at IS NULL))
);
-- One code and one name per list and hotel (the central values count as one "hotel"), whatever the case.
CREATE UNIQUE INDEX master_values_code_key
  ON master_values (list_key, coalesce(unit_id, '00000000-0000-0000-0000-000000000000'::uuid), code);
CREATE UNIQUE INDEX master_values_label_key
  ON master_values (list_key, coalesce(unit_id, '00000000-0000-0000-0000-000000000000'::uuid), lower(btrim(label)));
CREATE INDEX master_values_unit_idx ON master_values (unit_id);
CREATE INDEX master_values_mapping_idx ON master_values (central_mapping_id);
CREATE INDEX master_values_replaced_by_idx ON master_values (replaced_by_id);
-- Never deleted (PLAT-63).
REVOKE DELETE ON master_values FROM elisapart_app;
ALTER TABLE master_values ENABLE ROW LEVEL SECURITY;
ALTER TABLE master_values FORCE ROW LEVEL SECURITY;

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
