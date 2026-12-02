-- The roster (build step 5): readable copy of the tables and rules as the migrations left them.
-- Part 1: 20261203140000_roster_draft.

-- ── shift_models (the times of a value of the list `shift-model`) ──
CREATE TABLE shift_models (
  value_id                   uuid           PRIMARY KEY REFERENCES master_values (id),
  start_time                 text           NOT NULL CONSTRAINT shift_models_start CHECK (start_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  end_time                   text           NOT NULL CONSTRAINT shift_models_end CHECK (end_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  ends_next_day              boolean        NOT NULL DEFAULT false,
  colour                     text           NOT NULL DEFAULT 'blue' CONSTRAINT shift_models_colour CHECK (colour IN ('blue', 'teal', 'green', 'violet', 'amber', 'rose', 'grey')),
  default_unit_department_id uuid           REFERENCES unit_departments (id),
  parameters                 jsonb          NOT NULL DEFAULT '{}'::jsonb,
  updated_at                 timestamptz(6) NOT NULL DEFAULT now(),
  updated_by_id              uuid           REFERENCES users (id),
  version                    integer        NOT NULL DEFAULT 1,
  CONSTRAINT shift_models_times CHECK (ends_next_day OR end_time > start_time)
);
REVOKE DELETE ON shift_models FROM elisapart_app;

-- ── roster_weeks ──
CREATE TABLE roster_weeks (
  id                      uuid           PRIMARY KEY,
  unit_id                 uuid           NOT NULL REFERENCES units (id),
  week_start              date           NOT NULL CONSTRAINT roster_weeks_monday CHECK (extract(isodow FROM week_start) = 1),
  latest_version_no       integer        NOT NULL DEFAULT 0 CONSTRAINT roster_weeks_version_no CHECK (latest_version_no >= 0),
  has_unpublished_changes boolean        NOT NULL DEFAULT false,
  created_at              timestamptz(6) NOT NULL DEFAULT now(),
  created_by_id           uuid           REFERENCES users (id),
  version                 integer        NOT NULL DEFAULT 1,
  CONSTRAINT roster_weeks_unit_week_key UNIQUE (unit_id, week_start)
);
REVOKE DELETE ON roster_weeks FROM elisapart_app;

-- ── shifts (the draft layer) ──
CREATE TABLE shifts (
  id                   uuid           PRIMARY KEY,
  unit_id              uuid           NOT NULL REFERENCES units (id),
  roster_week_id       uuid           NOT NULL REFERENCES roster_weeks (id),
  shift_key            uuid           NOT NULL,
  employee_id          uuid           NOT NULL REFERENCES employees (id),
  shift_date           date           NOT NULL,
  start_time           text           NOT NULL CONSTRAINT shifts_start CHECK (start_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  end_time             text           NOT NULL CONSTRAINT shifts_end CHECK (end_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  ends_next_day        boolean        NOT NULL DEFAULT false,
  planned_minutes      integer        NOT NULL CONSTRAINT shifts_minutes CHECK (planned_minutes BETWEEN 1 AND 1440),
  shift_model_value_id uuid           REFERENCES master_values (id),
  shift_model_name     text,
  unit_department_id   uuid           NOT NULL REFERENCES unit_departments (id),
  location_id          uuid           REFERENCES locations (id),
  location_text        text           CONSTRAINT shifts_location_text CHECK (location_text IS NULL OR length(location_text) <= 80),
  is_home_office       boolean        NOT NULL DEFAULT false,
  internal_note        text           CONSTRAINT shifts_note CHECK (internal_note IS NULL OR length(internal_note) <= 500),
  created_at           timestamptz(6) NOT NULL DEFAULT now(),
  created_by_id        uuid           REFERENCES users (id),
  updated_at           timestamptz(6) NOT NULL DEFAULT now(),
  updated_by_id        uuid           REFERENCES users (id),
  version              integer        NOT NULL DEFAULT 1,
  CONSTRAINT shifts_week_key_key UNIQUE (roster_week_id, shift_key),
  CONSTRAINT shifts_times CHECK (ends_next_day OR end_time > start_time)
);
CREATE INDEX shifts_unit_date_idx ON shifts (unit_id, shift_date);
CREATE INDEX shifts_employee_date_idx ON shifts (employee_id, shift_date);

-- A shift lies within its week and belongs to the week's hotel.
CREATE OR REPLACE FUNCTION app.shift_in_week() RETURNS trigger
  LANGUAGE plpgsql AS $$
DECLARE
  w roster_weeks%ROWTYPE;
BEGIN
  SELECT * INTO w FROM roster_weeks WHERE id = NEW.roster_week_id;
  IF w.unit_id IS DISTINCT FROM NEW.unit_id OR NEW.shift_date < w.week_start OR NEW.shift_date > w.week_start + 6 THEN
    RAISE EXCEPTION 'SHIFT_NOT_IN_WEEK' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
DROP TRIGGER IF EXISTS shifts_in_week ON shifts;
CREATE TRIGGER shifts_in_week BEFORE INSERT OR UPDATE OF roster_week_id, unit_id, shift_date ON shifts FOR EACH ROW EXECUTE FUNCTION app.shift_in_week();

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['roster_weeks', 'shifts'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I', t || '_scope', t);
    EXECUTE format('CREATE POLICY %I ON %I USING (app.unit_in_scope(unit_id)) WITH CHECK (app.unit_in_scope(unit_id))', t || '_scope', t);
  END LOOP;
END
$$;

