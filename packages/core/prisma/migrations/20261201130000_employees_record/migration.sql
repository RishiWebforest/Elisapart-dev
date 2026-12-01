-- Build step 3, part 1 (docs/plans/employees.md, approved 1 Dec 2026 with the explicit yes): the full
-- employee record. working_time_models: the values of a working-time model, a side table of the master
-- list `working-time-model` (like document_types for `document-type`). employee_terms: the working
-- conditions of a person by date (model, weekly hours, workdays, leave, job ticket, job bike).
-- employee_salaries and employee_bank_accounts: by date, read only through their services, which check the
-- salary and bank rights. employee_own_changes: what a person changed of their own data, for the hotel's
-- notice. department_heads: who heads a department in a hotel from a day; the rights engine reads it.
-- employee_terms, employee_salaries and employee_bank_accounts are group-level like `employees` (no
-- unit_id; read through the person's assignments). employee_own_changes and department_heads belong to a
-- hotel (forced row-level security).
-- Undo: drop the six tables.


-- ── working_time_models (the values of a value of the list `working-time-model`) ──
CREATE TABLE working_time_models (
  value_id                  uuid           PRIMARY KEY REFERENCES master_values (id),
  weekly_minutes            integer        NOT NULL CONSTRAINT working_time_models_minutes CHECK (weekly_minutes BETWEEN 60 AND 3600),
  workdays_per_week         numeric(3,1)   NOT NULL CONSTRAINT working_time_models_days CHECK (workdays_per_week BETWEEN 0.5 AND 7),
  default_annual_leave_days numeric(5,2)   NOT NULL CONSTRAINT working_time_models_leave CHECK (default_annual_leave_days BETWEEN 0 AND 60),
  updated_at                timestamptz(6) NOT NULL DEFAULT now(),
  updated_by_id             uuid           REFERENCES users (id),
  version                   integer        NOT NULL DEFAULT 1
);
REVOKE DELETE ON working_time_models FROM elisapart_app;

-- ── employee_terms (working conditions by date) ──
CREATE TABLE employee_terms (
  id                      uuid           PRIMARY KEY,
  employee_id             uuid           NOT NULL REFERENCES employees (id),
  effective_from          date           NOT NULL,
  effective_to            date,
  working_time_model_id   uuid           NOT NULL REFERENCES master_values (id),
  weekly_minutes          integer        NOT NULL CONSTRAINT employee_terms_minutes CHECK (weekly_minutes BETWEEN 60 AND 3600),
  workdays_per_week       numeric(3,1)   NOT NULL CONSTRAINT employee_terms_days CHECK (workdays_per_week BETWEEN 0.5 AND 7),
  annual_leave_days       numeric(5,2)   NOT NULL CONSTRAINT employee_terms_leave CHECK (annual_leave_days BETWEEN 0 AND 60),
  annual_leave_overridden boolean        NOT NULL DEFAULT false,
  job_ticket              boolean        NOT NULL DEFAULT false,
  job_bike                boolean        NOT NULL DEFAULT false,
  change_note             text           CONSTRAINT employee_terms_note CHECK (change_note IS NULL OR char_length(change_note) <= 500),
  created_by_id           uuid           REFERENCES users (id),
  created_at              timestamptz(6) NOT NULL DEFAULT now(),
  version                 integer        NOT NULL DEFAULT 1,
  CONSTRAINT employee_terms_period CHECK (effective_to IS NULL OR effective_to > effective_from),
  CONSTRAINT employee_terms_no_overlap EXCLUDE USING gist (employee_id WITH =, daterange(effective_from, effective_to, '[)') WITH &&)
);
CREATE INDEX employee_terms_model_idx ON employee_terms (working_time_model_id);
REVOKE DELETE ON employee_terms FROM elisapart_app;

-- ── employee_salaries (monthly gross by date) ──
CREATE TABLE employee_salaries (
  id                  uuid           PRIMARY KEY,
  employee_id         uuid           NOT NULL REFERENCES employees (id),
  effective_from      date           NOT NULL,
  effective_to        date,
  monthly_gross_cents bigint         NOT NULL CONSTRAINT employee_salaries_amount CHECK (monthly_gross_cents >= 0),
  change_note         text           CONSTRAINT employee_salaries_note CHECK (change_note IS NULL OR char_length(change_note) <= 500),
  created_by_id       uuid           REFERENCES users (id),
  created_at          timestamptz(6) NOT NULL DEFAULT now(),
  CONSTRAINT employee_salaries_period CHECK (effective_to IS NULL OR effective_to > effective_from),
  CONSTRAINT employee_salaries_no_overlap EXCLUDE USING gist (employee_id WITH =, daterange(effective_from, effective_to, '[)') WITH &&)
);
REVOKE DELETE ON employee_salaries FROM elisapart_app;

-- ── employee_bank_accounts (payment details; a change is a new row) ──
CREATE TYPE bank_account_source AS ENUM ('EMPLOYEE', 'ADMIN', 'IMPORT');
CREATE TABLE employee_bank_accounts (
  id             uuid                PRIMARY KEY,
  employee_id    uuid                NOT NULL REFERENCES employees (id),
  effective_from date                NOT NULL,
  account_holder text                NOT NULL CONSTRAINT employee_bank_holder CHECK (char_length(btrim(account_holder)) BETWEEN 1 AND 120),
  iban           text                NOT NULL CONSTRAINT employee_bank_iban CHECK (iban ~ '^[A-Z]{2}[0-9]{2}[A-Z0-9]{11,30}$'),
  bic            text                CONSTRAINT employee_bank_bic CHECK (bic IS NULL OR bic ~ '^[A-Z0-9]{8}([A-Z0-9]{3})?$'),
  bank_name      text                CONSTRAINT employee_bank_name CHECK (bank_name IS NULL OR char_length(bank_name) <= 120),
  source         bank_account_source NOT NULL,
  created_by_id  uuid                REFERENCES users (id),
  created_at     timestamptz(6)      NOT NULL DEFAULT now()
);
CREATE INDEX employee_bank_accounts_employee_idx ON employee_bank_accounts (employee_id, effective_from DESC, created_at DESC);
REVOKE UPDATE, DELETE ON employee_bank_accounts FROM elisapart_app;

-- ── employee_own_changes (what a person changed of their own data) ──
CREATE TYPE employee_own_change_field AS ENUM ('PHONE', 'ADDRESS', 'BANK');
CREATE TABLE employee_own_changes (
  id               uuid                      PRIMARY KEY,
  unit_id          uuid                      NOT NULL REFERENCES units (id),
  employee_id      uuid                      NOT NULL REFERENCES employees (id),
  field            employee_own_change_field NOT NULL,
  old_value        jsonb                     NOT NULL DEFAULT '{}',
  new_value        jsonb                     NOT NULL DEFAULT '{}',
  bank_account_id  uuid                      REFERENCES employee_bank_accounts (id),
  payroll_relevant boolean                   NOT NULL DEFAULT false,
  noticed_by_id    uuid                      REFERENCES users (id),
  noticed_at       timestamptz(6),
  created_at       timestamptz(6)            NOT NULL DEFAULT now(),
  CONSTRAINT employee_own_changes_noticed CHECK ((noticed_by_id IS NULL) = (noticed_at IS NULL))
);
CREATE INDEX employee_own_changes_employee_idx ON employee_own_changes (employee_id, created_at DESC);
REVOKE DELETE ON employee_own_changes FROM elisapart_app;

-- ── department_heads (who heads a department in a hotel from a day) ──
CREATE TABLE department_heads (
  id                 uuid           PRIMARY KEY,
  unit_id            uuid           NOT NULL REFERENCES units (id),
  unit_department_id uuid           NOT NULL,
  employee_id        uuid           NOT NULL REFERENCES employees (id),
  effective_from     date           NOT NULL,
  effective_to       date,
  created_by_id      uuid           REFERENCES users (id),
  created_at         timestamptz(6) NOT NULL DEFAULT now(),
  version            integer        NOT NULL DEFAULT 1,
  CONSTRAINT department_heads_unit_department_fkey FOREIGN KEY (unit_id, unit_department_id) REFERENCES unit_departments (unit_id, id),
  CONSTRAINT department_heads_period CHECK (effective_to IS NULL OR effective_to > effective_from),
  -- One head per department and hotel at a time; a person may head several (OQ-15).
  CONSTRAINT department_heads_one_head EXCLUDE USING gist (unit_department_id WITH =, daterange(effective_from, effective_to, '[)') WITH &&)
);
CREATE INDEX department_heads_employee_idx ON department_heads (employee_id);
REVOKE DELETE ON department_heads FROM elisapart_app;

-- ── Row-level security for the two hotel tables (prisma/sql/employees-record.sql) ──
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['employee_own_changes', 'department_heads'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I', t || '_scope', t);
    EXECUTE format('CREATE POLICY %I ON %I USING (app.unit_in_scope(unit_id)) WITH CHECK (app.unit_in_scope(unit_id))', t || '_scope', t);
  END LOOP;
END
$$;
