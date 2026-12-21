-- The time clock (build step 6): readable copy of the tables and rules as the migrations left them.
-- Part 1: 20261217100000_time_clock (the reception phone, PINs, clock events, time records and their pauses).
-- Part 2: 20261218100000_time_presence (live statuses; the index of open sessions).
-- Review 10: 20261219110000_review_10_fixes_clock (the mark LATE_CLOCK_OUT).
-- Part 3: 20261219120000_time_corrections (corrections, the MAX outbox, the pause key, the work day kept; the column
-- approval_requests.unit_department_id is in the migration); 20261219130000_time_corrections_admin (the target RECORD,
-- the deferrable key to the resulting version); 20261219140000_time_corrections_approvals (approval_requests.subject_employee_id
-- for My Approvals, T-39; the search kind 'time-correction').
-- Review 11: 20261222100000_review_11_fixes (one open request per missing day; what was asked stays as asked).
-- Part 4: 20261222110000_time_offline_holidays (a hotel's own holidays; the offline buffer's verifiers and batches; the
-- phone's offline switch; the origin SYSTEM_OFFLINE_CONFLICT; the settings a hotel may only make stricter, in the migration).
-- The record-type checks are in the migration (rule RT-2).

-- ── Enums ──
CREATE TYPE kiosk_device_status AS ENUM ('ACTIVE', 'REPLACED', 'REVOKED');
CREATE TYPE kiosk_pin_revoke_reason AS ENUM ('REASSIGNED', 'OFFBOARDED', 'COMPROMISED');
CREATE TYPE clock_event_type AS ENUM ('WORK_START', 'WORK_END', 'PAUSE_START', 'PAUSE_END');
CREATE TYPE clock_source AS ENUM ('KIOSK', 'OWN_PHONE', 'HOME_OFFICE_PHONE', 'SYSTEM');
CREATE TYPE clock_processing AS ENUM ('APPLIED', 'IGNORED_DUPLICATE_ACTION', 'CONFLICT');
CREATE TYPE clock_system_reason AS ENUM ('FORGOTTEN_PAUSE_AUTO_CLOSE', 'STALE_SESSION_AUTO_CLOSE');
CREATE TYPE time_source AS ENUM ('KIOSK', 'OWN_PHONE', 'HOME_OFFICE_PHONE', 'SYSTEM', 'CORRECTION', 'ADMIN');
CREATE TYPE time_auto_closed AS ENUM ('NONE', 'FORGOTTEN_PAUSE', 'STALE_SESSION', 'LATE_CLOCK_OUT'); -- LATE_CLOCK_OUT: review 10 F-10
CREATE TYPE time_version_reason AS ENUM ('CLOCK_EVENT', 'CORRECTION_APPROVED', 'ADMIN_EDIT', 'OFFLINE_SYNC', 'STALE_SESSION_AUTO_CLOSE', 'VOIDED');
CREATE TYPE correction_origin AS ENUM ('EMPLOYEE', 'SYSTEM_FORGOTTEN_PAUSE', 'SYSTEM_STALE_SESSION', 'SYSTEM_LATE_CLOCK_OUT', 'ADMIN',
  'SYSTEM_OFFLINE_CONFLICT'); -- part 4 (T-26)
CREATE TYPE correction_target AS ENUM (
  'WORK_START', 'WORK_END', 'PAUSE_START', 'PAUSE_END', 'ADD_PAUSE', 'REMOVE_PAUSE', 'MISSING_RECORD', 'REMOVE_RECORD', 'RECORD');
CREATE TYPE correction_state AS ENUM ('PENDING', 'APPROVED', 'REJECTED', 'WITHDRAWN');
CREATE TYPE correction_cause AS ENUM ('EMPLOYEE', 'TECHNICAL', 'ADMIN');
CREATE TYPE correction_decider_capacity AS ENUM ('ADMIN', 'DEPARTMENT_HEAD');
CREATE TYPE time_max_signal_type AS ENUM ('LATENESS', 'LATENESS_WITHDRAWN', 'EMPLOYEE_CAUSED_CORRECTION');


-- ── kiosk_devices (a hotel's reception phones) ──
CREATE TABLE kiosk_devices (
  id                  uuid                PRIMARY KEY,
  unit_id             uuid                NOT NULL REFERENCES units (id),
  name                text                NOT NULL CONSTRAINT kiosk_devices_name CHECK (length(btrim(name)) BETWEEN 1 AND 60),
  status              kiosk_device_status NOT NULL DEFAULT 'ACTIVE',
  token_hash          bytea               NOT NULL CONSTRAINT kiosk_devices_token_hash_key UNIQUE,
  registered_by_id    uuid                NOT NULL REFERENCES users (id),
  registered_at       timestamptz(6)      NOT NULL DEFAULT now(),
  replaces_device_id  uuid                REFERENCES kiosk_devices (id),
  idle_return_seconds integer             NOT NULL DEFAULT 20 CONSTRAINT kiosk_devices_idle CHECK (idle_return_seconds BETWEEN 5 AND 120),
  display_locale      text                NOT NULL DEFAULT 'de',
  last_seen_at        timestamptz(6),
  app_version         text,
  pin_fail_count      integer             NOT NULL DEFAULT 0 CONSTRAINT kiosk_devices_fail_count CHECK (pin_fail_count >= 0),
  pin_paused_until    timestamptz(6),
  pin_fail_window_from timestamptz(6),                 -- review 10 (F-01): wrong PINs are counted from here, within the window
  revoked_at          timestamptz(6),
  revoked_by_id       uuid                REFERENCES users (id),
  updated_at          timestamptz(6)      NOT NULL DEFAULT now(),
  updated_by_id       uuid                REFERENCES users (id),
  version             integer             NOT NULL DEFAULT 1,
  offline_enabled     boolean             NOT NULL DEFAULT true,  -- part 4 (D-7)
  last_synced_at      timestamptz(6),                             -- part 4 (ADM-18)
  CONSTRAINT kiosk_devices_revoked CHECK ((status = 'ACTIVE') = (revoked_at IS NULL))
);
CREATE INDEX kiosk_devices_unit_idx ON kiosk_devices (unit_id, status);
REVOKE DELETE ON kiosk_devices FROM elisapart_app;

-- The reception phone is found by its key before its hotel is known (decision 13: this one function instead of the
-- system scope in code). It answers the device's id, hotel and status for one hash, nothing else. The scope is
-- switched for its one query and back (a function's own SET of app.scope needs a superuser); an error inside the
-- block undoes the switch with the block.
CREATE OR REPLACE FUNCTION app.kiosk_device_for_token(p_hash bytea)
  RETURNS TABLE (id uuid, unit_id uuid, status kiosk_device_status)
  LANGUAGE plpgsql AS $$
DECLARE
  before text := coalesce(current_setting('app.scope', true), '');
BEGIN
  PERFORM set_config('app.scope', 'system', true);
  RETURN QUERY SELECT d.id, d.unit_id, d.status FROM kiosk_devices d WHERE d.token_hash = p_hash;
  PERFORM set_config('app.scope', before, true);
END
$$;
REVOKE ALL ON FUNCTION app.kiosk_device_for_token(bytea) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.kiosk_device_for_token(bytea) TO elisapart_app;

ALTER TABLE audit.security_events
  ADD CONSTRAINT security_events_kiosk_device_id_fkey FOREIGN KEY (kiosk_device_id) REFERENCES kiosk_devices (id);

-- ── kiosk_pins (the group: a person may clock in several hotels) ──
CREATE TABLE kiosk_pins (
  id             uuid                    PRIMARY KEY,
  employee_id    uuid                    NOT NULL REFERENCES employees (id),
  pin_digest     bytea                   NOT NULL,
  pepper_key_id  text                    NOT NULL,
  assigned_by_id uuid                    NOT NULL REFERENCES users (id),
  assigned_at    timestamptz(6)          NOT NULL DEFAULT now(),
  revoked_at     timestamptz(6),
  revoked_by_id  uuid                    REFERENCES users (id),
  revoke_reason  kiosk_pin_revoke_reason,
  CONSTRAINT kiosk_pins_revoked CHECK ((revoked_at IS NULL) = (revoke_reason IS NULL))
);
CREATE UNIQUE INDEX kiosk_pins_active_digest_key ON kiosk_pins (pin_digest) WHERE revoked_at IS NULL;
CREATE UNIQUE INDEX kiosk_pins_active_employee_key ON kiosk_pins (employee_id) WHERE revoked_at IS NULL;
CREATE INDEX kiosk_pins_employee_idx ON kiosk_pins (employee_id);
REVOKE DELETE ON kiosk_pins FROM elisapart_app;

-- Only the revocation is written after the insert, and only once.
CREATE OR REPLACE FUNCTION app.kiosk_pin_update() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.revoked_at IS NOT NULL
     OR NEW.id IS DISTINCT FROM OLD.id OR NEW.employee_id IS DISTINCT FROM OLD.employee_id
     OR NEW.pin_digest IS DISTINCT FROM OLD.pin_digest OR NEW.pepper_key_id IS DISTINCT FROM OLD.pepper_key_id
     OR NEW.assigned_by_id IS DISTINCT FROM OLD.assigned_by_id OR NEW.assigned_at IS DISTINCT FROM OLD.assigned_at THEN
    RAISE EXCEPTION 'KIOSK_PIN_LOCKED: only an active PIN is revoked, once' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
DROP TRIGGER IF EXISTS kiosk_pins_update ON kiosk_pins;
CREATE TRIGGER kiosk_pins_update BEFORE UPDATE ON kiosk_pins FOR EACH ROW EXECUTE FUNCTION app.kiosk_pin_update();

-- ── clock_events (append-only) ──
CREATE TABLE clock_events (
  id                   uuid                PRIMARY KEY,
  unit_id              uuid                NOT NULL REFERENCES units (id),
  client_event_id      uuid                NOT NULL CONSTRAINT clock_events_client_event_id_key UNIQUE,
  employee_id          uuid                NOT NULL REFERENCES employees (id),
  event_type           clock_event_type    NOT NULL,
  source               clock_source        NOT NULL,
  kiosk_device_id      uuid                REFERENCES kiosk_devices (id),
  occurred_at          timestamptz(6)      NOT NULL,
  device_recorded_at   timestamptz(6),
  received_at          timestamptz(6)      NOT NULL DEFAULT now(),
  captured_offline     boolean             NOT NULL DEFAULT false,
  sync_batch_id        uuid,
  clock_skew_seconds   integer,
  pin_verified_offline boolean             NOT NULL DEFAULT false,
  processing           clock_processing    NOT NULL DEFAULT 'APPLIED',
  system_reason        clock_system_reason,
  created_by_id        uuid                REFERENCES users (id),
  CONSTRAINT clock_events_work_source CHECK (event_type NOT IN ('WORK_START', 'WORK_END') OR source IN ('KIOSK', 'HOME_OFFICE_PHONE', 'SYSTEM')),
  CONSTRAINT clock_events_kiosk_device CHECK ((source = 'KIOSK') = (kiosk_device_id IS NOT NULL)),
  CONSTRAINT clock_events_system_reason CHECK ((source = 'SYSTEM') = (system_reason IS NOT NULL))
);
CREATE INDEX clock_events_employee_idx ON clock_events (employee_id, occurred_at);
CREATE INDEX clock_events_unit_idx ON clock_events (unit_id, occurred_at);
REVOKE UPDATE, DELETE ON clock_events FROM elisapart_app;

-- ── time_records (one row per version; append-only) ──
CREATE TABLE time_records (
  id                       uuid                PRIMARY KEY,
  record_key               uuid                NOT NULL,
  version_no               integer             NOT NULL CONSTRAINT time_records_version_no CHECK (version_no >= 1),
  unit_id                  uuid                NOT NULL REFERENCES units (id),
  employee_id              uuid                NOT NULL REFERENCES employees (id),
  work_date                date                NOT NULL,
  unit_department_id       uuid                REFERENCES unit_departments (id),
  shift_key                uuid,
  planned_start_at         timestamptz(6),
  planned_end_at           timestamptz(6),
  start_at                 timestamptz(6)      NOT NULL,
  end_at                   timestamptz(6),
  is_home_office           boolean             NOT NULL DEFAULT false,
  start_source             time_source         NOT NULL,
  end_source               time_source,
  captured_offline         boolean             NOT NULL DEFAULT false,
  no_shift_planned         boolean             NOT NULL DEFAULT false,
  pause_minutes            integer             NOT NULL DEFAULT 0 CONSTRAINT time_records_pause CHECK (pause_minutes >= 0),
  worked_minutes           integer             CONSTRAINT time_records_worked CHECK (worked_minutes IS NULL OR worked_minutes >= 0),
  late_minutes             integer             NOT NULL DEFAULT 0 CONSTRAINT time_records_late CHECK (late_minutes >= 0),
  tolerance_minutes        integer             NOT NULL,
  late_beyond_tolerance    boolean             NOT NULL DEFAULT false,
  auto_closed              time_auto_closed    NOT NULL DEFAULT 'NONE',
  version_reason           time_version_reason NOT NULL,
  caused_by_clock_event_id uuid                REFERENCES clock_events (id),
  caused_by_correction_id  uuid,
  created_at               timestamptz(6)      NOT NULL DEFAULT now(),
  created_by_id            uuid                REFERENCES users (id),
  CONSTRAINT time_records_key_version_key UNIQUE (record_key, version_no),
  CONSTRAINT time_records_end CHECK (end_at IS NULL OR end_at >= start_at),
  CONSTRAINT time_records_end_source CHECK ((end_at IS NULL) = (end_source IS NULL)),
  CONSTRAINT time_records_planned CHECK ((planned_start_at IS NULL) = (planned_end_at IS NULL)),
  CONSTRAINT time_records_shift CHECK (no_shift_planned = (shift_key IS NULL))
);
CREATE INDEX time_records_employee_idx ON time_records (employee_id, work_date);
CREATE INDEX time_records_unit_idx ON time_records (unit_id, work_date);
REVOKE UPDATE, DELETE ON time_records FROM elisapart_app;

-- A record keeps its person, hotel and day across its versions.
CREATE OR REPLACE FUNCTION app.time_record_same_record() RETURNS trigger
  LANGUAGE plpgsql AS $$
DECLARE
  first time_records%ROWTYPE;
BEGIN
  IF NEW.version_no = 1 THEN
    RETURN NEW;
  END IF;
  SELECT * INTO first FROM time_records WHERE record_key = NEW.record_key AND version_no = 1;
  IF first.id IS NULL OR first.unit_id IS DISTINCT FROM NEW.unit_id OR first.employee_id IS DISTINCT FROM NEW.employee_id
     OR first.work_date IS DISTINCT FROM NEW.work_date THEN
    RAISE EXCEPTION 'TIME_RECORD_KEY_MISMATCH' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
DROP TRIGGER IF EXISTS time_records_same_record ON time_records;
CREATE TRIGGER time_records_same_record BEFORE INSERT ON time_records FOR EACH ROW EXECUTE FUNCTION app.time_record_same_record();

-- ── time_record_pauses (the pauses of one version row) ──
CREATE TABLE time_record_pauses (
  id             uuid             PRIMARY KEY,
  unit_id        uuid             NOT NULL REFERENCES units (id),
  time_record_id uuid             NOT NULL REFERENCES time_records (id),
  pause_key      uuid             NOT NULL, -- the same across the record's versions (part 3)
  start_at       timestamptz(6)   NOT NULL,
  end_at         timestamptz(6),
  start_source   time_source      NOT NULL,
  end_source     time_source,
  auto_closed    time_auto_closed NOT NULL DEFAULT 'NONE',
  CONSTRAINT time_record_pauses_end CHECK (end_at IS NULL OR end_at >= start_at),
  CONSTRAINT time_record_pauses_end_source CHECK ((end_at IS NULL) = (end_source IS NULL))
);
CREATE INDEX time_record_pauses_record_idx ON time_record_pauses (time_record_id);
CREATE UNIQUE INDEX time_record_pauses_key ON time_record_pauses (time_record_id, pause_key);
REVOKE UPDATE, DELETE ON time_record_pauses FROM elisapart_app;

-- A pause lies inside its session and belongs to the record's hotel.
CREATE OR REPLACE FUNCTION app.time_pause_in_session() RETURNS trigger
  LANGUAGE plpgsql AS $$
DECLARE
  r time_records%ROWTYPE;
BEGIN
  SELECT * INTO r FROM time_records WHERE id = NEW.time_record_id;
  IF r.unit_id IS DISTINCT FROM NEW.unit_id OR NEW.start_at < r.start_at
     OR (r.end_at IS NOT NULL AND (NEW.end_at IS NULL OR NEW.end_at > r.end_at)) THEN
    RAISE EXCEPTION 'PAUSE_NOT_IN_SESSION' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
DROP TRIGGER IF EXISTS time_record_pauses_in_session ON time_record_pauses;
CREATE TRIGGER time_record_pauses_in_session BEFORE INSERT ON time_record_pauses FOR EACH ROW EXECUTE FUNCTION app.time_pause_in_session();

-- The current version of each record, without voided ones (read in the caller's scope).
CREATE OR REPLACE VIEW time_record_current WITH (security_invoker = true) AS
  SELECT c.* FROM (
    SELECT DISTINCT ON (t.record_key) t.* FROM time_records t ORDER BY t.record_key, t.version_no DESC
  ) c WHERE c.version_reason <> 'VOIDED';
GRANT SELECT ON time_record_current TO elisapart_app;

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['kiosk_devices', 'clock_events', 'time_records', 'time_record_pauses'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I', t || '_scope', t);
    EXECUTE format('CREATE POLICY %I ON %I USING (app.unit_in_scope(unit_id)) WITH CHECK (app.unit_in_scope(unit_id))', t || '_scope', t);
  END LOOP;
END
$$;

-- ════ Part 2: 20261218100000_time_presence ════

-- ── presence_status_entries (a person's live status beside the clocking; T-13, T-14, T-29, T-32) ──
CREATE TYPE presence_status_kind AS ENUM ('OUT_OF_HOUSE', 'TEMPORARY');
CREATE TYPE presence_visibility AS ENUM ('ALL_EMPLOYEES', 'LEADERSHIP_ONLY');
CREATE TYPE presence_set_via AS ENUM ('EMPLOYEE', 'ADMIN', 'KIOSK');
CREATE TYPE presence_end_reason AS ENUM ('ENDED', 'REPLACED', 'WORK_END', 'RAN_OUT');

CREATE TABLE presence_status_entries (
  id                 uuid                 PRIMARY KEY,
  unit_id            uuid                 NOT NULL REFERENCES units (id),
  employee_id        uuid                 NOT NULL REFERENCES employees (id),
  kind               presence_status_kind NOT NULL,
  label_value_id     uuid                 REFERENCES master_values (id),
  label              text,
  note               text                 CONSTRAINT presence_status_entries_note CHECK (note IS NULL OR length(note) BETWEEN 1 AND 200),
  expected_return_at timestamptz(6),
  visibility         presence_visibility,
  starts_at          timestamptz(6)       NOT NULL,
  ends_at            timestamptz(6),
  set_by_id          uuid                 REFERENCES users (id),
  set_via            presence_set_via     NOT NULL,
  kiosk_device_id    uuid                 REFERENCES kiosk_devices (id),
  time_record_key    uuid                 NOT NULL,
  ended_at           timestamptz(6),
  ended_by_id        uuid                 REFERENCES users (id),
  end_reason         presence_end_reason,
  created_at         timestamptz(6)       NOT NULL DEFAULT now(),
  updated_at         timestamptz(6)       NOT NULL DEFAULT now(),
  version            integer              NOT NULL DEFAULT 1,
  -- Out of house: a note, a return and who may see them; no label, no end. Temporary: a label and maybe an end.
  CONSTRAINT presence_status_entries_kind CHECK (
    (kind = 'OUT_OF_HOUSE' AND label_value_id IS NULL AND label IS NULL AND ends_at IS NULL AND visibility IS NOT NULL)
    OR (kind = 'TEMPORARY' AND label_value_id IS NOT NULL AND label IS NOT NULL AND note IS NULL
        AND expected_return_at IS NULL AND visibility IS NULL)),
  CONSTRAINT presence_status_entries_times CHECK (
    (ends_at IS NULL OR ends_at > starts_at)
    AND (expected_return_at IS NULL OR expected_return_at > starts_at)
    AND (ended_at IS NULL OR ended_at >= starts_at)),
  CONSTRAINT presence_status_entries_ended CHECK ((ended_at IS NULL) = (end_reason IS NULL)),
  CONSTRAINT presence_status_entries_kiosk CHECK ((set_via = 'KIOSK') = (kiosk_device_id IS NOT NULL)),
  CONSTRAINT presence_status_entries_setter CHECK (set_via = 'KIOSK' OR set_by_id IS NOT NULL)
);
-- One open status per person and hotel (the open session's hotel; T-8 holds per hotel).
CREATE UNIQUE INDEX presence_status_entries_open_key ON presence_status_entries (unit_id, employee_id) WHERE ended_at IS NULL;
CREATE INDEX presence_status_entries_employee_idx ON presence_status_entries (employee_id, starts_at);
CREATE INDEX presence_status_entries_record_idx ON presence_status_entries (time_record_key);
CREATE INDEX presence_status_entries_label_idx ON presence_status_entries (label_value_id);
REVOKE DELETE ON presence_status_entries FROM elisapart_app;

-- History stays true: only the end (when, by whom, why) is written after the insert, once. The label's value may be
-- moved by a merge of master data (the copied label text stays).
CREATE OR REPLACE FUNCTION app.presence_entry_update() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.unit_id IS DISTINCT FROM OLD.unit_id OR NEW.employee_id IS DISTINCT FROM OLD.employee_id
     OR NEW.kind IS DISTINCT FROM OLD.kind OR NEW.label IS DISTINCT FROM OLD.label OR NEW.note IS DISTINCT FROM OLD.note
     OR NEW.expected_return_at IS DISTINCT FROM OLD.expected_return_at OR NEW.visibility IS DISTINCT FROM OLD.visibility
     OR NEW.starts_at IS DISTINCT FROM OLD.starts_at OR NEW.ends_at IS DISTINCT FROM OLD.ends_at
     OR NEW.set_by_id IS DISTINCT FROM OLD.set_by_id OR NEW.set_via IS DISTINCT FROM OLD.set_via
     OR NEW.kiosk_device_id IS DISTINCT FROM OLD.kiosk_device_id OR NEW.time_record_key IS DISTINCT FROM OLD.time_record_key
     OR NEW.created_at IS DISTINCT FROM OLD.created_at
     OR (OLD.ended_at IS NOT NULL AND (NEW.ended_at IS DISTINCT FROM OLD.ended_at OR NEW.ended_by_id IS DISTINCT FROM OLD.ended_by_id
                                       OR NEW.end_reason IS DISTINCT FROM OLD.end_reason)) THEN
    RAISE EXCEPTION 'PRESENCE_ENTRY_LOCKED: only the end of an open status is written, once' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
DROP TRIGGER IF EXISTS presence_status_entries_update ON presence_status_entries;
CREATE TRIGGER presence_status_entries_update BEFORE UPDATE ON presence_status_entries FOR EACH ROW EXECUTE FUNCTION app.presence_entry_update();

ALTER TABLE presence_status_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE presence_status_entries FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS presence_status_entries_scope ON presence_status_entries;
CREATE POLICY presence_status_entries_scope ON presence_status_entries
  USING (app.unit_in_scope(unit_id)) WITH CHECK (app.unit_in_scope(unit_id));

-- ── The open sessions (the live reads, the minute job): versions without an end, by hotel and start ──
CREATE INDEX time_records_open_idx ON time_records (unit_id, start_at) WHERE end_at IS NULL;

-- ── correction_requests ──
CREATE TABLE correction_requests (
  id                        uuid                        PRIMARY KEY,
  unit_id                   uuid                        NOT NULL REFERENCES units (id),
  number                    text                        NOT NULL CONSTRAINT correction_requests_number_key UNIQUE,
  employee_id               uuid                        NOT NULL REFERENCES employees (id),
  work_date                 date                        NOT NULL,
  unit_department_id        uuid                        REFERENCES unit_departments (id),
  record_key                uuid,
  pause_key                 uuid,
  origin                    correction_origin           NOT NULL,
  target                    correction_target           NOT NULL,
  original_value            jsonb,
  requested_value           jsonb,
  reason                    text                        CONSTRAINT correction_requests_reason CHECK (reason IS NULL OR length(btrim(reason)) BETWEEN 1 AND 500),
  requested_by_id           uuid                        REFERENCES users (id),
  completed_at              timestamptz(6),
  state                     correction_state            NOT NULL DEFAULT 'PENDING',
  approved_value            jsonb,
  cause                     correction_cause,
  decided_by_id             uuid                        REFERENCES users (id),
  decided_at                timestamptz(6),
  decider_capacity          correction_decider_capacity,
  decision_reason           text                        CONSTRAINT correction_requests_decision_reason CHECK (decision_reason IS NULL OR length(btrim(decision_reason)) BETWEEN 1 AND 500),
  resulting_version_id      uuid                        REFERENCES time_records (id) DEFERRABLE INITIALLY IMMEDIATE,
  employee_caused_ordinal   integer                     CONSTRAINT correction_requests_ordinal CHECK (employee_caused_ordinal IS NULL OR employee_caused_ordinal >= 1),
  proves_on_time            boolean                     NOT NULL DEFAULT false,
  is_prior_month_adjustment boolean                     NOT NULL DEFAULT false,
  version                   integer                     NOT NULL DEFAULT 1,
  created_at                timestamptz(6)              NOT NULL DEFAULT now(),
  updated_at                timestamptz(6)              NOT NULL DEFAULT now(),
  -- Only a missing day has no record until it is approved.
  CONSTRAINT correction_requests_record CHECK (record_key IS NOT NULL OR (target = 'MISSING_RECORD' AND state <> 'APPROVED')),
  -- A pause's start, end or removal names the pause.
  CONSTRAINT correction_requests_pause CHECK (target NOT IN ('PAUSE_START', 'PAUSE_END', 'REMOVE_PAUSE') OR pause_key IS NOT NULL),
  -- The person's own request has its time, reason and author from the start; an automatic one waits to be completed.
  CONSTRAINT correction_requests_employee CHECK (
    origin <> 'EMPLOYEE' OR (requested_value IS NOT NULL AND reason IS NOT NULL AND requested_by_id IS NOT NULL)),
  CONSTRAINT correction_requests_completed CHECK (
    completed_at IS NULL OR (origin IN ('SYSTEM_FORGOTTEN_PAUSE', 'SYSTEM_STALE_SESSION', 'SYSTEM_LATE_CLOCK_OUT') AND requested_value IS NOT NULL)),
  -- A decision is written with its state: who, when, in which capacity; a rejection with its reason; an approval
  -- with its cause and value, adjusted with its reason.
  CONSTRAINT correction_requests_decided CHECK (
    (state IN ('APPROVED', 'REJECTED')) = (decided_at IS NOT NULL AND decided_by_id IS NOT NULL AND decider_capacity IS NOT NULL)),
  CONSTRAINT correction_requests_rejected CHECK (state <> 'REJECTED' OR decision_reason IS NOT NULL),
  CONSTRAINT correction_requests_approved CHECK (
    (state = 'APPROVED') = (cause IS NOT NULL AND approved_value IS NOT NULL AND resulting_version_id IS NOT NULL)),
  CONSTRAINT correction_requests_adjusted CHECK (
    state <> 'APPROVED' OR approved_value IS NOT DISTINCT FROM requested_value OR decision_reason IS NOT NULL),
  CONSTRAINT correction_requests_record_admin CHECK (target::text <> 'RECORD' OR origin = 'ADMIN'),
  CONSTRAINT correction_requests_ordinal_cause CHECK (employee_caused_ordinal IS NULL OR (state = 'APPROVED' AND cause = 'EMPLOYEE'))
);
-- One open request per entry of a record: two would contradict each other.
CREATE UNIQUE INDEX correction_requests_one_open ON correction_requests (record_key, target, coalesce(pause_key, '00000000-0000-0000-0000-000000000000'::uuid))
  WHERE state = 'PENDING' AND record_key IS NOT NULL;
-- And one open request per missing day: per person, hotel and work day (review 11 F-15, 20261222100000_review_11_fixes).
CREATE UNIQUE INDEX correction_requests_one_open_day ON correction_requests (unit_id, employee_id, work_date)
  WHERE state = 'PENDING' AND target = 'MISSING_RECORD';
CREATE INDEX correction_requests_unit_idx ON correction_requests (unit_id, state, work_date);
CREATE INDEX correction_requests_employee_idx ON correction_requests (employee_id, work_date);
CREATE INDEX correction_requests_record_idx ON correction_requests (record_key);
REVOKE DELETE ON correction_requests FROM elisapart_app;

-- What a request is about never changes; the decision is written once, with the state; a decided or withdrawn request
-- changes no more. A missing day gets its record key with its approval.
CREATE OR REPLACE FUNCTION app.correction_request_guard() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.state <> 'PENDING' THEN
    RAISE EXCEPTION 'CORRECTION_ALREADY_DECIDED' USING ERRCODE = 'P0001';
  END IF;
  IF (NEW.unit_id, NEW.number, NEW.employee_id, NEW.work_date, NEW.pause_key, NEW.origin, NEW.target, NEW.original_value,
      NEW.requested_by_id, NEW.created_at)
     IS DISTINCT FROM (OLD.unit_id, OLD.number, OLD.employee_id, OLD.work_date, OLD.pause_key, OLD.origin, OLD.target,
      OLD.original_value, OLD.requested_by_id, OLD.created_at)
     OR (OLD.record_key IS NOT NULL AND NEW.record_key IS DISTINCT FROM OLD.record_key)
     OR (OLD.record_key IS NULL AND NEW.record_key IS NOT NULL AND NEW.state <> 'APPROVED') THEN
    RAISE EXCEPTION 'CORRECTION_FIXED_FIELD' USING ERRCODE = 'P0001';
  END IF;
  -- While it is open, what was asked and why stays as asked; completing an automatic request sets both once, with
  -- completed_at (review 11 F-17, 20261222100000_review_11_fixes).
  IF (NEW.requested_value, NEW.reason, NEW.completed_at) IS DISTINCT FROM (OLD.requested_value, OLD.reason, OLD.completed_at)
     AND NOT (OLD.completed_at IS NULL AND NEW.completed_at IS NOT NULL AND NEW.state = 'PENDING') THEN
    RAISE EXCEPTION 'CORRECTION_FIXED_FIELD' USING ERRCODE = 'P0001';
  END IF;
  -- The decision's columns stay empty while it is open.
  IF NEW.state = 'PENDING' AND (NEW.approved_value, NEW.cause, NEW.decided_by_id, NEW.decided_at, NEW.decider_capacity,
      NEW.decision_reason, NEW.resulting_version_id, NEW.employee_caused_ordinal) IS DISTINCT FROM
      (NULL::jsonb, NULL::correction_cause, NULL::uuid, NULL::timestamptz, NULL::correction_decider_capacity, NULL::text,
       NULL::uuid, NULL::integer) THEN
    RAISE EXCEPTION 'CORRECTION_NOT_DECIDED' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
DROP TRIGGER IF EXISTS correction_requests_guard ON correction_requests;
CREATE TRIGGER correction_requests_guard BEFORE UPDATE ON correction_requests FOR EACH ROW EXECUTE FUNCTION app.correction_request_guard();

ALTER TABLE time_records ADD CONSTRAINT time_records_caused_by_correction_id_fkey
  FOREIGN KEY (caused_by_correction_id) REFERENCES correction_requests (id);

-- ── time_max_signals (the MAX outbox; append-only) ──
CREATE TABLE time_max_signals (
  id                        uuid                 PRIMARY KEY,
  unit_id                   uuid                 NOT NULL REFERENCES units (id),
  employee_id               uuid                 NOT NULL REFERENCES employees (id),
  signal_type               time_max_signal_type NOT NULL,
  occurred_on               date                 NOT NULL,
  reference_month           date                 NOT NULL CONSTRAINT time_max_signals_month CHECK (reference_month = date_trunc('month', reference_month)::date),
  is_prior_month_adjustment boolean              NOT NULL DEFAULT false,
  value                     jsonb                NOT NULL DEFAULT '{}'::jsonb,
  withdraws_signal_id       uuid                 REFERENCES time_max_signals (id),
  source_entity_type        text                 NOT NULL CONSTRAINT time_max_signals_source CHECK (source_entity_type IN ('TimeRecord', 'CorrectionRequest')),
  source_entity_id          uuid                 NOT NULL,
  emitted_at                timestamptz(6)       NOT NULL DEFAULT now(),
  CONSTRAINT time_max_signals_withdrawal CHECK ((signal_type = 'LATENESS_WITHDRAWN') = (withdraws_signal_id IS NOT NULL))
);
-- A lateness is withdrawn once.
CREATE UNIQUE INDEX time_max_signals_withdraws_key ON time_max_signals (withdraws_signal_id) WHERE withdraws_signal_id IS NOT NULL;
CREATE INDEX time_max_signals_month_idx ON time_max_signals (unit_id, employee_id, reference_month);
CREATE INDEX time_max_signals_source_idx ON time_max_signals (source_entity_id);
REVOKE UPDATE, DELETE ON time_max_signals FROM elisapart_app;

ALTER TABLE correction_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE correction_requests FORCE ROW LEVEL SECURITY;
CREATE POLICY correction_requests_scope ON correction_requests
  USING (app.unit_in_scope(unit_id)) WITH CHECK (app.unit_in_scope(unit_id));
ALTER TABLE time_max_signals ENABLE ROW LEVEL SECURITY;
ALTER TABLE time_max_signals FORCE ROW LEVEL SECURITY;
CREATE POLICY time_max_signals_scope ON time_max_signals
  USING (app.unit_in_scope(unit_id)) WITH CHECK (app.unit_in_scope(unit_id));

-- ════ Part 4: 20261222110000_time_offline_holidays ════

-- ── public_holidays (a hotel's own days, OQ-48; never deleted) ──
CREATE TABLE public_holidays (
  id                  uuid           PRIMARY KEY,
  unit_id             uuid           NOT NULL REFERENCES units (id),
  holiday_date        date           NOT NULL,
  name                text           NOT NULL CONSTRAINT public_holidays_name CHECK (length(btrim(name)) BETWEEN 1 AND 100),
  half_day            boolean        NOT NULL DEFAULT false,
  switched_off_at     timestamptz(6),
  switched_off_by_id  uuid           REFERENCES users (id),
  created_at          timestamptz(6) NOT NULL DEFAULT now(),
  created_by_id       uuid           NOT NULL REFERENCES users (id),
  updated_at          timestamptz(6) NOT NULL DEFAULT now(),
  updated_by_id       uuid           REFERENCES users (id),
  version             integer        NOT NULL DEFAULT 1,
  CONSTRAINT public_holidays_unit_date_key UNIQUE (unit_id, holiday_date),
  CONSTRAINT public_holidays_switched_off CHECK ((switched_off_at IS NULL) = (switched_off_by_id IS NULL))
);
REVOKE DELETE ON public_holidays FROM elisapart_app;

-- ── kiosk_offline_verifiers (T-25, T-42: a PIN's check value for one phone; derived secrets, deleted when they stop) ──
CREATE TABLE kiosk_offline_verifiers (
  kiosk_device_id  uuid           NOT NULL REFERENCES kiosk_devices (id),
  kiosk_pin_id     uuid           NOT NULL REFERENCES kiosk_pins (id),
  unit_id          uuid           NOT NULL REFERENCES units (id),
  verifier         bytea          NOT NULL,
  created_at       timestamptz(6) NOT NULL DEFAULT now(),
  PRIMARY KEY (kiosk_device_id, kiosk_pin_id)
);
CREATE INDEX kiosk_offline_verifiers_pin_idx ON kiosk_offline_verifiers (kiosk_pin_id);
REVOKE UPDATE ON kiosk_offline_verifiers FROM elisapart_app;

-- ── kiosk_sync_batches (T-26, T-43: one sending of a phone's buffer; only the review is written after the insert) ──
CREATE TABLE kiosk_sync_batches (
  id               uuid           PRIMARY KEY,
  unit_id          uuid           NOT NULL REFERENCES units (id),
  kiosk_device_id  uuid           NOT NULL REFERENCES kiosk_devices (id),
  received_at      timestamptz(6) NOT NULL DEFAULT now(),
  sent_at          timestamptz(6) NOT NULL,
  skew_seconds     integer        NOT NULL,
  applied_count    integer        NOT NULL DEFAULT 0 CONSTRAINT kiosk_sync_batches_applied CHECK (applied_count >= 0),
  conflict_count   integer        NOT NULL DEFAULT 0 CONSTRAINT kiosk_sync_batches_conflicts CHECK (conflict_count >= 0),
  reviewed_at      timestamptz(6),
  reviewed_by_id   uuid           REFERENCES users (id),
  version          integer        NOT NULL DEFAULT 1,
  CONSTRAINT kiosk_sync_batches_reviewed CHECK ((reviewed_at IS NULL) = (reviewed_by_id IS NULL))
);
CREATE INDEX kiosk_sync_batches_review_idx ON kiosk_sync_batches (unit_id, received_at) WHERE reviewed_at IS NULL;
REVOKE DELETE ON kiosk_sync_batches FROM elisapart_app;

-- The counts are written while the batch is applied, in its transactions; the review once, afterwards.
CREATE OR REPLACE FUNCTION app.kiosk_sync_batch_update() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.id, NEW.unit_id, NEW.kiosk_device_id, NEW.received_at, NEW.sent_at, NEW.skew_seconds)
     IS DISTINCT FROM (OLD.id, OLD.unit_id, OLD.kiosk_device_id, OLD.received_at, OLD.sent_at, OLD.skew_seconds)
     OR (OLD.reviewed_at IS NOT NULL AND (NEW.reviewed_at, NEW.reviewed_by_id, NEW.applied_count, NEW.conflict_count)
         IS DISTINCT FROM (OLD.reviewed_at, OLD.reviewed_by_id, OLD.applied_count, OLD.conflict_count)) THEN
    RAISE EXCEPTION 'KIOSK_SYNC_BATCH_LOCKED: only the counts, then the review once, are written' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER kiosk_sync_batches_update BEFORE UPDATE ON kiosk_sync_batches FOR EACH ROW EXECUTE FUNCTION app.kiosk_sync_batch_update();

ALTER TABLE clock_events
  ADD CONSTRAINT clock_events_sync_batch_id_fkey FOREIGN KEY (sync_batch_id) REFERENCES kiosk_sync_batches (id);

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['public_holidays', 'kiosk_offline_verifiers', 'kiosk_sync_batches'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY %I ON %I USING (app.unit_in_scope(unit_id)) WITH CHECK (app.unit_in_scope(unit_id))', t || '_scope', t);
  END LOOP;
END
$$;
