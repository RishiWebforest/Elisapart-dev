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


-- ════ Part 2 (migration 20261203160000_roster_publication): publication and confirmation ════

-- ── roster_versions ──
CREATE TABLE roster_versions (
  id              uuid           PRIMARY KEY,
  unit_id         uuid           NOT NULL REFERENCES units (id),
  roster_week_id  uuid           NOT NULL REFERENCES roster_weeks (id),
  version_no      integer        NOT NULL CONSTRAINT roster_versions_no CHECK (version_no >= 1),
  publication_id  uuid           NOT NULL,
  published_at    timestamptz(6) NOT NULL DEFAULT now(),
  published_by_id uuid           NOT NULL REFERENCES users (id),
  deadline_mode   text           NOT NULL CONSTRAINT roster_versions_mode CHECK (deadline_mode IN ('BEFORE_SHIFT_START', 'HOURS_BEFORE_SHIFT')),
  deadline_hours  integer        CONSTRAINT roster_versions_hours CHECK (deadline_hours IS NULL OR deadline_hours BETWEEN 1 AND 336),
  shift_count     integer        NOT NULL DEFAULT 0,
  change_count    integer        NOT NULL DEFAULT 0,
  ack_required_count integer     NOT NULL DEFAULT 0,
  CONSTRAINT roster_versions_week_no_key UNIQUE (roster_week_id, version_no),
  CONSTRAINT roster_versions_publication_week_key UNIQUE (publication_id, roster_week_id),
  CONSTRAINT roster_versions_hours_mode CHECK ((deadline_mode = 'HOURS_BEFORE_SHIFT') = (deadline_hours IS NOT NULL))
);
CREATE INDEX roster_versions_unit_idx ON roster_versions (unit_id, published_at);

-- A version follows the week's latest one and belongs to the week's hotel.
CREATE OR REPLACE FUNCTION app.roster_version_next() RETURNS trigger
  LANGUAGE plpgsql AS $$
DECLARE
  w roster_weeks%ROWTYPE;
BEGIN
  SELECT * INTO w FROM roster_weeks WHERE id = NEW.roster_week_id;
  IF w.unit_id IS DISTINCT FROM NEW.unit_id OR NEW.version_no <> w.latest_version_no + 1 THEN
    RAISE EXCEPTION 'ROSTER_VERSION_NOT_NEXT' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
DROP TRIGGER IF EXISTS roster_versions_next ON roster_versions;
CREATE TRIGGER roster_versions_next BEFORE INSERT ON roster_versions FOR EACH ROW EXECUTE FUNCTION app.roster_version_next();
REVOKE UPDATE, DELETE ON roster_versions FROM elisapart_app;

-- ── published_shifts (the whole week of a version) ──
CREATE TABLE published_shifts (
  id                   uuid           PRIMARY KEY,
  unit_id              uuid           NOT NULL REFERENCES units (id),
  roster_version_id    uuid           NOT NULL REFERENCES roster_versions (id),
  shift_key            uuid           NOT NULL,
  employee_id          uuid           NOT NULL REFERENCES employees (id),
  shift_date           date           NOT NULL,
  start_time           text           NOT NULL CONSTRAINT published_shifts_start CHECK (start_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  end_time             text           NOT NULL CONSTRAINT published_shifts_end CHECK (end_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  ends_next_day        boolean        NOT NULL DEFAULT false,
  planned_minutes      integer        NOT NULL,
  planned_start_at     timestamptz(6) NOT NULL,
  planned_end_at       timestamptz(6) NOT NULL,
  shift_model_value_id uuid           REFERENCES master_values (id),
  shift_model_name     text,
  colour               text,
  unit_department_id   uuid           NOT NULL REFERENCES unit_departments (id),
  location_id          uuid           REFERENCES locations (id),
  location_text        text,
  is_home_office       boolean        NOT NULL DEFAULT false,
  internal_note        text,
  CONSTRAINT published_shifts_version_key_key UNIQUE (roster_version_id, shift_key),
  CONSTRAINT published_shifts_times CHECK (planned_end_at > planned_start_at)
);
CREATE INDEX published_shifts_employee_date_idx ON published_shifts (employee_id, shift_date);
REVOKE UPDATE, DELETE ON published_shifts FROM elisapart_app;

-- ── shift_changes (a person's change against the previous version) ──
CREATE TABLE shift_changes (
  id                          uuid           PRIMARY KEY,
  unit_id                     uuid           NOT NULL REFERENCES units (id),
  roster_week_id              uuid           NOT NULL REFERENCES roster_weeks (id),
  roster_version_id           uuid           NOT NULL REFERENCES roster_versions (id),
  shift_key                   uuid           NOT NULL,
  employee_id                 uuid           NOT NULL REFERENCES employees (id),
  kind                        text           NOT NULL CONSTRAINT shift_changes_kind CHECK (kind IN ('ADDED', 'CHANGED', 'REMOVED')),
  previous_published_shift_id uuid           REFERENCES published_shifts (id),
  new_published_shift_id      uuid           REFERENCES published_shifts (id),
  changed_fields              text[]         NOT NULL DEFAULT '{}',
  requires_acknowledgment     boolean        NOT NULL,
  deadline_at                 timestamptz(6),
  reminder_at                 timestamptz(6),
  acknowledged_at             timestamptz(6),
  acknowledged_after_deadline boolean        NOT NULL DEFAULT false,
  deadline_expired_at         timestamptz(6),
  superseded_by_id            uuid           REFERENCES shift_changes (id),
  created_at                  timestamptz(6) NOT NULL DEFAULT now(),
  version                     integer        NOT NULL DEFAULT 1,
  CONSTRAINT shift_changes_sides CHECK (
    (kind = 'ADDED' AND previous_published_shift_id IS NULL AND new_published_shift_id IS NOT NULL) OR
    (kind = 'REMOVED' AND previous_published_shift_id IS NOT NULL AND new_published_shift_id IS NULL) OR
    (kind = 'CHANGED' AND previous_published_shift_id IS NOT NULL AND new_published_shift_id IS NOT NULL)),
  CONSTRAINT shift_changes_deadline CHECK (NOT requires_acknowledgment OR deadline_at IS NOT NULL),
  CONSTRAINT shift_changes_ack CHECK (acknowledged_at IS NULL OR requires_acknowledgment)
);
CREATE INDEX shift_changes_employee_idx ON shift_changes (employee_id, created_at);
CREATE INDEX shift_changes_week_idx ON shift_changes (roster_week_id, shift_key);
CREATE INDEX shift_changes_open_idx ON shift_changes (unit_id, deadline_at) WHERE requires_acknowledgment AND acknowledged_at IS NULL AND superseded_by_id IS NULL;

-- After it is written, only the confirmation, the expiry mark and the replacement change; each once.
CREATE OR REPLACE FUNCTION app.shift_change_update() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.id, NEW.unit_id, NEW.roster_week_id, NEW.roster_version_id, NEW.shift_key, NEW.employee_id, NEW.kind,
      NEW.previous_published_shift_id, NEW.new_published_shift_id, NEW.changed_fields, NEW.requires_acknowledgment,
      NEW.deadline_at, NEW.reminder_at, NEW.created_at)
     IS DISTINCT FROM
     (OLD.id, OLD.unit_id, OLD.roster_week_id, OLD.roster_version_id, OLD.shift_key, OLD.employee_id, OLD.kind,
      OLD.previous_published_shift_id, OLD.new_published_shift_id, OLD.changed_fields, OLD.requires_acknowledgment,
      OLD.deadline_at, OLD.reminder_at, OLD.created_at)
     OR (OLD.acknowledged_at IS NOT NULL AND NEW.acknowledged_at IS DISTINCT FROM OLD.acknowledged_at)
     OR (OLD.superseded_by_id IS NOT NULL AND NEW.superseded_by_id IS DISTINCT FROM OLD.superseded_by_id)
     OR (OLD.deadline_expired_at IS NOT NULL AND NEW.deadline_expired_at IS DISTINCT FROM OLD.deadline_expired_at) THEN
    RAISE EXCEPTION 'SHIFT_CHANGE_FIXED' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
DROP TRIGGER IF EXISTS shift_changes_fixed ON shift_changes;
CREATE TRIGGER shift_changes_fixed BEFORE UPDATE ON shift_changes FOR EACH ROW EXECUTE FUNCTION app.shift_change_update();
REVOKE DELETE ON shift_changes FROM elisapart_app;

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['roster_versions', 'published_shifts', 'shift_changes'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I', t || '_scope', t);
    EXECUTE format('CREATE POLICY %I ON %I USING (app.unit_in_scope(unit_id)) WITH CHECK (app.unit_in_scope(unit_id))', t || '_scope', t);
  END LOOP;
END
$$;

-- ── The weekly development budget of a working-time model (TIME-55, decision 4) ──
ALTER TABLE working_time_models ADD COLUMN development_budget_minutes integer
  CONSTRAINT working_time_models_budget CHECK (development_budget_minutes IS NULL OR development_budget_minutes BETWEEN 0 AND 1200);


-- ════ Part 3 (migration 20261203180000_roster_tools): the tools and the department heads ════

-- ── roster_mass_updates ──
CREATE TABLE roster_mass_updates (
  id               uuid           PRIMARY KEY,
  unit_id          uuid           NOT NULL REFERENCES units (id),
  kind             text           NOT NULL CONSTRAINT roster_mass_updates_kind CHECK (kind IN ('COPY_WEEK', 'COPY_DEPARTMENT', 'COPY_EMPLOYEES', 'APPLY_SHIFT_MODEL')),
  source_week_id   uuid           REFERENCES roster_weeks (id),
  target_week_ids  uuid[]         NOT NULL DEFAULT '{}',
  -- The version of each affected week right after the change: undo only while none has moved on (TIME-11).
  week_versions    jsonb          NOT NULL DEFAULT '{}'::jsonb,
  conflict_mode    text           CONSTRAINT roster_mass_updates_mode CHECK (conflict_mode IS NULL OR conflict_mode IN ('SKIP', 'MARK')),
  parameters       jsonb          NOT NULL DEFAULT '{}'::jsonb,
  result_summary   jsonb          NOT NULL DEFAULT '{}'::jsonb,
  created_at       timestamptz(6) NOT NULL DEFAULT now(),
  created_by_id    uuid           NOT NULL REFERENCES users (id),
  undone_at        timestamptz(6),
  undone_by_id     uuid           REFERENCES users (id),
  CONSTRAINT roster_mass_updates_undone CHECK ((undone_at IS NULL) = (undone_by_id IS NULL))
);
CREATE INDEX roster_mass_updates_unit_idx ON roster_mass_updates (unit_id, created_at DESC);
REVOKE DELETE ON roster_mass_updates FROM elisapart_app;

-- ── roster_mass_update_items (append-only) ──
CREATE TABLE roster_mass_update_items (
  id              uuid           PRIMARY KEY,
  unit_id         uuid           NOT NULL REFERENCES units (id),
  mass_update_id  uuid           NOT NULL REFERENCES roster_mass_updates (id),
  shift_key       uuid,
  employee_id     uuid           REFERENCES employees (id),
  shift_date      date,
  operation       text           NOT NULL CONSTRAINT roster_mass_update_items_op CHECK (operation IN ('CREATE', 'UPDATE', 'SKIPPED')),
  before_data     jsonb,
  after_data      jsonb,
  skip_reason     text
);
CREATE INDEX roster_mass_update_items_update_idx ON roster_mass_update_items (mass_update_id);
REVOKE UPDATE, DELETE ON roster_mass_update_items FROM elisapart_app;

-- ── roster_draft_comments ──
CREATE TABLE roster_draft_comments (
  id                   uuid           PRIMARY KEY,
  unit_id              uuid           NOT NULL REFERENCES units (id),
  roster_week_id       uuid           NOT NULL REFERENCES roster_weeks (id),
  unit_department_id   uuid           NOT NULL REFERENCES unit_departments (id),
  draft_for_version_no integer        NOT NULL CONSTRAINT roster_draft_comments_version CHECK (draft_for_version_no >= 1),
  author_id            uuid           NOT NULL REFERENCES users (id),
  body                 text           NOT NULL CONSTRAINT roster_draft_comments_body CHECK (length(body) BETWEEN 1 AND 2000),
  created_at           timestamptz(6) NOT NULL DEFAULT now()
);
CREATE INDEX roster_draft_comments_week_idx ON roster_draft_comments (roster_week_id, unit_department_id, created_at);
REVOKE UPDATE, DELETE ON roster_draft_comments FROM elisapart_app;

-- ── shifts: the copy's mark and the mass change that last wrote it ──
ALTER TABLE shifts ADD COLUMN copy_conflict_mark text CONSTRAINT shifts_copy_conflict_mark CHECK (copy_conflict_mark IS NULL OR copy_conflict_mark IN ('SAME_DAY'));
ALTER TABLE shifts ADD COLUMN last_mass_update_id uuid REFERENCES roster_mass_updates (id);

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['roster_mass_updates', 'roster_mass_update_items', 'roster_draft_comments'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I', t || '_scope', t);
    EXECUTE format('CREATE POLICY %I ON %I USING (app.unit_in_scope(unit_id)) WITH CHECK (app.unit_in_scope(unit_id))', t || '_scope', t);
  END LOOP;
END
$$;
