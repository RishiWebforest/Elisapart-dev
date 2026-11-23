-- First slice of employees (docs/plans/demo-employees-tasks.md, part 1; approved 23 Nov 2026).
-- Departments (central list, switched on per hotel), employees (group-level) and their assignment to
-- hotels (unit-owned, effective-dated). The link from an account to its employee, users.employee_id,
-- exists since the identity migration and gets its foreign key here.
-- Undo: drop the foreign key on users, then the four tables and the enum.

CREATE TYPE employee_lifecycle_status AS ENUM ('ONBOARDING', 'ACTIVE', 'EXIT_SCHEDULED', 'DEACTIVATED');

-- ── departments (central list; no unit_id, no row-level security) ────────────
CREATE TABLE departments (
  id                     uuid           PRIMARY KEY,
  code                   text           NOT NULL,
  name                   text           NOT NULL,
  complaint_attributable boolean        NOT NULL DEFAULT false,
  active                 boolean        NOT NULL DEFAULT true,
  sort_order             integer        NOT NULL DEFAULT 0,
  created_at             timestamptz(6) NOT NULL DEFAULT now(),
  created_by_id          uuid           REFERENCES users (id),
  updated_at             timestamptz(6) NOT NULL DEFAULT now(),
  updated_by_id          uuid           REFERENCES users (id),
  version                integer        NOT NULL DEFAULT 1,
  CONSTRAINT departments_code_format CHECK (code ~ '^[A-Z][A-Z0-9]{1,9}$'),
  CONSTRAINT departments_name_filled CHECK (btrim(name) <> '')
);
CREATE UNIQUE INDEX departments_code_key ON departments (code);

-- ── unit_departments (unit-owned) ────────────────────────────────────────────
CREATE TABLE unit_departments (
  id            uuid           PRIMARY KEY,
  unit_id       uuid           NOT NULL REFERENCES units (id),
  department_id uuid           NOT NULL REFERENCES departments (id),
  active        boolean        NOT NULL DEFAULT true,
  sort_order    integer        NOT NULL DEFAULT 0,
  created_at    timestamptz(6) NOT NULL DEFAULT now(),
  created_by_id uuid           REFERENCES users (id),
  updated_at    timestamptz(6) NOT NULL DEFAULT now(),
  updated_by_id uuid           REFERENCES users (id),
  version       integer        NOT NULL DEFAULT 1
);
CREATE UNIQUE INDEX unit_departments_unit_department_key ON unit_departments (unit_id, department_id);
CREATE UNIQUE INDEX unit_departments_unit_id_id_key ON unit_departments (unit_id, id);

-- ── employees (group-level; visibility comes from employee_units) ────────────
CREATE TABLE employees (
  id                  uuid                      PRIMARY KEY,
  employee_number     text                      NOT NULL,
  first_name          text                      NOT NULL,
  last_name           text                      NOT NULL,
  email               citext                    NOT NULL,
  phone               text                      NOT NULL,
  address_street      text,
  address_postal_code text,
  address_city        text,
  address_country     text,
  entry_date          date                      NOT NULL,
  exit_date           date,
  lifecycle_status    employee_lifecycle_status NOT NULL DEFAULT 'ACTIVE',
  anonymised_at       timestamptz(6),
  created_at          timestamptz(6)            NOT NULL DEFAULT now(),
  created_by_id       uuid                      REFERENCES users (id),
  updated_at          timestamptz(6)            NOT NULL DEFAULT now(),
  updated_by_id       uuid                      REFERENCES users (id),
  version             integer                   NOT NULL DEFAULT 1,
  CONSTRAINT employees_number_filled CHECK (btrim(employee_number) <> ''),
  CONSTRAINT employees_exit_after_entry CHECK (exit_date IS NULL OR exit_date >= entry_date),
  -- "Exit scheduled" and the exit date go together.
  CONSTRAINT employees_exit_status CHECK ((lifecycle_status = 'EXIT_SCHEDULED') <= (exit_date IS NOT NULL))
);
CREATE UNIQUE INDEX employees_employee_number_key ON employees (employee_number);
CREATE INDEX employees_name_idx ON employees (last_name, first_name);

ALTER TABLE users ADD CONSTRAINT users_employee_id_fkey FOREIGN KEY (employee_id) REFERENCES employees (id);

-- ── employee_units (unit-owned, effective-dated) ─────────────────────────────
CREATE TABLE employee_units (
  id                  uuid           PRIMARY KEY,
  unit_id             uuid           NOT NULL REFERENCES units (id),
  employee_id         uuid           NOT NULL REFERENCES employees (id),
  effective_from      date           NOT NULL,
  effective_to        date,
  is_home             boolean        NOT NULL DEFAULT false,
  unit_department_id  uuid           NOT NULL,
  function_title      text           NOT NULL,
  home_office_allowed boolean        NOT NULL DEFAULT false,
  created_at          timestamptz(6) NOT NULL DEFAULT now(),
  created_by_id       uuid           REFERENCES users (id),
  updated_at          timestamptz(6) NOT NULL DEFAULT now(),
  updated_by_id       uuid           REFERENCES users (id),
  version             integer        NOT NULL DEFAULT 1,
  -- The department belongs to the same hotel.
  CONSTRAINT employee_units_unit_department_fkey FOREIGN KEY (unit_id, unit_department_id) REFERENCES unit_departments (unit_id, id),
  CONSTRAINT employee_units_dates CHECK (effective_to IS NULL OR effective_to > effective_from),
  CONSTRAINT employee_units_function_filled CHECK (btrim(function_title) <> ''),
  -- One assignment per person and hotel at a time.
  CONSTRAINT employee_units_no_overlap EXCLUDE USING gist (
    employee_id WITH =, unit_id WITH =, daterange(effective_from, effective_to, '[)') WITH &&
  ),
  -- One home hotel per person at a time.
  CONSTRAINT employee_units_one_home EXCLUDE USING gist (
    employee_id WITH =, daterange(effective_from, effective_to, '[)') WITH &&
  ) WHERE (is_home)
);
CREATE INDEX employee_units_employee_idx ON employee_units (employee_id);
CREATE INDEX employee_units_unit_department_idx ON employee_units (unit_id, unit_department_id);

-- ── Row-level security on the unit-owned tables ──────────────────────────────
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['unit_departments', 'employee_units'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY %I ON %I USING (app.unit_in_scope(unit_id)) WITH CHECK (app.unit_in_scope(unit_id))', t || '_scope', t);
  END LOOP;
END
$$;
