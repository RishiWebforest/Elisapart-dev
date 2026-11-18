-- 20261118100000_units_complete (step 1a; docs/plans/foundation.md B1 "0101_units_complete", area 01).
-- Branding, group hierarchy, module stages, pilot participants, parallel runs, go-live records.
-- Naming rule: unit_id means "this row belongs to that unit" (row-level security applies);
-- a column that only refers to a unit has another name (member_unit_id).

CREATE EXTENSION IF NOT EXISTS btree_gist;

-- Decision 11a (17 Nov 2026): the hotel code is exactly three letters, as in the approved design.
ALTER TABLE units DROP CONSTRAINT units_code_format;
ALTER TABLE units ADD CONSTRAINT units_code_format CHECK (code ~ '^[A-Z]{3}$');

-- The 24 modules of docs/plans/architecture-permissions.md §0.
CREATE TYPE module_key AS ENUM (
  'platform', 'admin', 'hr', 'tasks', 'roster', 'time', 'absence', 'max', 'payroll', 'accounting', 'budget',
  'purchasing', 'stock', 'technology', 'contracts', 'notices', 'knowledge', 'meetings', 'training',
  'conversations', 'complaints', 'media', 'reports', 'emergency'
);

-- ── unit_brandings ───────────────────────────────────────────────────────────
-- logo_file_id and logo_dark_file_id get their FK with the File table (step 2).
CREATE TABLE unit_brandings (
  id                uuid           PRIMARY KEY,
  unit_id           uuid           NOT NULL REFERENCES units (id),
  display_name      text           NOT NULL,
  logo_file_id      uuid,
  logo_dark_file_id uuid,
  primary_color     text           NOT NULL CONSTRAINT unit_brandings_primary_hex CHECK (primary_color ~ '^#[0-9A-Fa-f]{6}$'),
  accent_color      text           NOT NULL CONSTRAINT unit_brandings_accent_hex CHECK (accent_color ~ '^#[0-9A-Fa-f]{6}$'),
  labels            jsonb          NOT NULL DEFAULT '{}',
  created_at        timestamptz(6) NOT NULL DEFAULT now(),
  created_by_id     uuid           REFERENCES users (id),
  updated_at        timestamptz(6) NOT NULL DEFAULT now(),
  updated_by_id     uuid           REFERENCES users (id),
  version           integer        NOT NULL DEFAULT 1
);
CREATE UNIQUE INDEX unit_brandings_unit_id_key ON unit_brandings (unit_id);

-- ── unit_groups, unit_group_members (group level: no unit_id, no RLS) ────────
CREATE TABLE unit_groups (
  id            uuid           PRIMARY KEY,
  name          text           NOT NULL,
  parent_id     uuid           REFERENCES unit_groups (id),
  description   text,
  created_at    timestamptz(6) NOT NULL DEFAULT now(),
  created_by_id uuid           REFERENCES users (id),
  updated_at    timestamptz(6) NOT NULL DEFAULT now(),
  updated_by_id uuid           REFERENCES users (id),
  version       integer        NOT NULL DEFAULT 1,
  archived_at   timestamptz(6)
);
-- A name is unique among siblings (top-level groups are siblings of each other).
CREATE UNIQUE INDEX unit_groups_sibling_name_key
  ON unit_groups (coalesce(parent_id, '00000000-0000-0000-0000-000000000000'::uuid), name);
CREATE INDEX unit_groups_parent_idx ON unit_groups (parent_id);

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

CREATE TABLE unit_group_members (
  id             uuid           PRIMARY KEY,
  unit_group_id  uuid           NOT NULL REFERENCES unit_groups (id),
  member_unit_id uuid           NOT NULL REFERENCES units (id),
  valid_from     timestamptz(6) NOT NULL DEFAULT now(),
  valid_to       timestamptz(6),
  created_at     timestamptz(6) NOT NULL DEFAULT now(),
  created_by_id  uuid           REFERENCES users (id),
  CONSTRAINT unit_group_members_period CHECK (valid_to IS NULL OR valid_to > valid_from),
  -- A unit is in a group at most once at any moment.
  CONSTRAINT unit_group_members_no_overlap EXCLUDE USING gist (
    unit_group_id WITH =, member_unit_id WITH =, tstzrange(valid_from, valid_to) WITH &&
  )
);
CREATE INDEX unit_group_members_unit_idx ON unit_group_members (member_unit_id);

-- ── module_parallel_runs ─────────────────────────────────────────────────────
CREATE TABLE module_parallel_runs (
  id             uuid           PRIMARY KEY,
  unit_id        uuid           NOT NULL REFERENCES units (id),
  module         module_key     NOT NULL,
  legacy_system  text           NOT NULL,
  starts_on      date           NOT NULL,
  planned_end_on date           NOT NULL,
  ended_on       date,
  ended_by_id    uuid           REFERENCES users (id),
  note           text,
  created_at     timestamptz(6) NOT NULL DEFAULT now(),
  created_by_id  uuid           REFERENCES users (id),
  updated_at     timestamptz(6) NOT NULL DEFAULT now(),
  updated_by_id  uuid           REFERENCES users (id),
  version        integer        NOT NULL DEFAULT 1,
  CONSTRAINT module_parallel_runs_dates CHECK (planned_end_on >= starts_on AND (ended_on IS NULL OR ended_on >= starts_on)),
  -- One parallel run per unit and module at a time.
  CONSTRAINT module_parallel_runs_no_overlap EXCLUDE USING gist (
    unit_id WITH =, module WITH =, daterange(starts_on, coalesce(ended_on, planned_end_on), '[]') WITH &&
  )
);
CREATE UNIQUE INDEX module_parallel_runs_unit_id_id_key ON module_parallel_runs (unit_id, id);

-- ── go_live_records (append-only) ────────────────────────────────────────────
CREATE TABLE go_live_records (
  id              uuid           PRIMARY KEY,
  unit_id         uuid           NOT NULL REFERENCES units (id),
  module          module_key     NOT NULL,
  effective_date  date           NOT NULL,
  approved_by_id  uuid           NOT NULL REFERENCES users (id),
  approved_at     timestamptz(6) NOT NULL DEFAULT now(),
  release_version text           NOT NULL,
  parallel_run_id uuid,
  note            text,
  created_at      timestamptz(6) NOT NULL DEFAULT now(),
  -- The parallel run belongs to the same unit.
  CONSTRAINT go_live_records_parallel_run_fkey FOREIGN KEY (unit_id, parallel_run_id) REFERENCES module_parallel_runs (unit_id, id)
);
CREATE UNIQUE INDEX go_live_records_unit_id_id_key ON go_live_records (unit_id, id);
CREATE INDEX go_live_records_unit_module_idx ON go_live_records (unit_id, module, approved_at DESC);
REVOKE UPDATE, DELETE ON go_live_records FROM elisapart_app;

-- ── unit_modules ─────────────────────────────────────────────────────────────
CREATE TYPE module_stage AS ENUM ('TEST', 'PILOT', 'PRODUCTION', 'OFF');

CREATE TABLE unit_modules (
  id                 uuid           PRIMARY KEY,
  unit_id            uuid           NOT NULL REFERENCES units (id),
  module             module_key     NOT NULL,
  stage              module_stage   NOT NULL DEFAULT 'OFF',
  stage_since        timestamptz(6) NOT NULL DEFAULT now(),
  -- PILOT only: true = only the participants see it; false = everyone in the unit.
  pilot_restricted   boolean        NOT NULL DEFAULT false,
  current_go_live_id uuid,
  created_at         timestamptz(6) NOT NULL DEFAULT now(),
  created_by_id      uuid           REFERENCES users (id),
  updated_at         timestamptz(6) NOT NULL DEFAULT now(),
  updated_by_id      uuid           REFERENCES users (id),
  version            integer        NOT NULL DEFAULT 1,
  -- Shared services are always on and have no row.
  CONSTRAINT unit_modules_switchable CHECK (module NOT IN ('platform', 'admin', 'hr', 'tasks')),
  -- Production only with a go-live record (PLAT-77), of the same unit.
  CONSTRAINT unit_modules_production_needs_go_live CHECK (stage <> 'PRODUCTION' OR current_go_live_id IS NOT NULL),
  CONSTRAINT unit_modules_go_live_fkey FOREIGN KEY (unit_id, current_go_live_id) REFERENCES go_live_records (unit_id, id)
);
CREATE UNIQUE INDEX unit_modules_unit_module_key ON unit_modules (unit_id, module);
CREATE UNIQUE INDEX unit_modules_unit_id_id_key ON unit_modules (unit_id, id);

-- ── unit_module_participants ─────────────────────────────────────────────────
CREATE TABLE unit_module_participants (
  id             uuid           PRIMARY KEY,
  unit_id        uuid           NOT NULL REFERENCES units (id),
  unit_module_id uuid           NOT NULL,
  user_id        uuid           NOT NULL REFERENCES users (id),
  valid_from     timestamptz(6) NOT NULL DEFAULT now(),
  valid_to       timestamptz(6),
  created_at     timestamptz(6) NOT NULL DEFAULT now(),
  created_by_id  uuid           REFERENCES users (id),
  CONSTRAINT unit_module_participants_period CHECK (valid_to IS NULL OR valid_to > valid_from),
  CONSTRAINT unit_module_participants_module_fkey FOREIGN KEY (unit_id, unit_module_id) REFERENCES unit_modules (unit_id, id)
);
CREATE UNIQUE INDEX unit_module_participants_key ON unit_module_participants (unit_module_id, user_id, valid_from);
CREATE INDEX unit_module_participants_user_idx ON unit_module_participants (user_id);

-- ── Row-level security on the unit-owned tables ──────────────────────────────
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['unit_brandings', 'unit_modules', 'unit_module_participants', 'module_parallel_runs', 'go_live_records'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY %I ON %I USING (app.unit_in_scope(unit_id)) WITH CHECK (app.unit_in_scope(unit_id))', t || '_scope', t);
  END LOOP;
END
$$;
