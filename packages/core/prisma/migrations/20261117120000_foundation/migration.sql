-- 20261117120000_foundation
-- Runs as elisapart_owner. The roles elisapart_owner and elisapart_app are created per environment
-- (locally by scripts/db-setup-local.ts, on AWS by the staging/production setup), not here.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'elisapart_app') THEN
    RAISE EXCEPTION 'role elisapart_app is missing: run the database setup for this environment first';
  END IF;
END
$$;

-- ── Privileges for the app role ──────────────────────────────────────────────
-- Tables created by the owner from here on are readable and writable by the app role. Append-only
-- tables revoke UPDATE and DELETE again in their own migration. Row-level security still applies.
GRANT USAGE ON SCHEMA public TO elisapart_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO elisapart_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO elisapart_app;

-- ── Tenancy helpers (prisma/sql/app-scope.sql) ───────────────────────────────
CREATE SCHEMA IF NOT EXISTS app;

CREATE OR REPLACE FUNCTION app.is_system() RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT coalesce(current_setting('app.scope', true), '') = 'system'
$$;

CREATE OR REPLACE FUNCTION app.unit_ids() RETURNS uuid[]
LANGUAGE sql STABLE AS $$
  SELECT coalesce(nullif(current_setting('app.unit_ids', true), ''), '{}')::uuid[]
$$;

CREATE OR REPLACE FUNCTION app.unit_in_scope(u uuid) RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT app.is_system() OR u = ANY (app.unit_ids())
$$;

GRANT USAGE ON SCHEMA app TO elisapart_app;
GRANT EXECUTE ON FUNCTION app.is_system(), app.unit_ids(), app.unit_in_scope(uuid) TO elisapart_app;

-- ── units ────────────────────────────────────────────────────────────────────
CREATE TYPE unit_type AS ENUM ('HOTEL', 'CENTRAL');
CREATE TYPE unit_status AS ENUM ('SETUP', 'ACTIVE', 'ARCHIVED');

CREATE TABLE units (
  id                uuid         PRIMARY KEY,
  type              unit_type    NOT NULL,
  code              text         NOT NULL CONSTRAINT units_code_format CHECK (code ~ '^[A-Z]{2,5}$'),
  code_fixed_at     timestamptz(6),
  name              text         NOT NULL,
  short_name        text         NOT NULL,
  legal_entity_name text,
  street            text,
  postal_code       text,
  city              text,
  country           text         NOT NULL DEFAULT 'DE',
  federal_state     text,
  timezone          text         NOT NULL DEFAULT 'Europe/Berlin',
  status            unit_status  NOT NULL DEFAULT 'SETUP',
  sort_order        integer      NOT NULL DEFAULT 0,
  created_at        timestamptz(6) NOT NULL DEFAULT now(),
  created_by_id     uuid,
  updated_at        timestamptz(6) NOT NULL DEFAULT now(),
  updated_by_id     uuid,
  version           integer      NOT NULL DEFAULT 1,
  archived_at       timestamptz(6)
);
CREATE UNIQUE INDEX units_code_key ON units (code);
-- Only one Central unit.
CREATE UNIQUE INDEX units_one_central ON units ((true)) WHERE type = 'CENTRAL';

ALTER TABLE units ENABLE ROW LEVEL SECURITY;
ALTER TABLE units FORCE ROW LEVEL SECURITY;
CREATE POLICY units_scope ON units
  USING (app.unit_in_scope(id))
  WITH CHECK (app.unit_in_scope(id));

-- prisma/sql/units.sql
CREATE OR REPLACE FUNCTION app.units_guard_code() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.code_fixed_at IS NOT NULL THEN
    IF NEW.code IS DISTINCT FROM OLD.code THEN
      RAISE EXCEPTION 'UNIT_CODE_FIXED' USING ERRCODE = 'check_violation', DETAIL = 'unit ' || OLD.id;
    END IF;
    IF NEW.code_fixed_at IS NULL THEN
      RAISE EXCEPTION 'UNIT_CODE_FIXED' USING ERRCODE = 'check_violation', DETAIL = 'unit ' || OLD.id;
    END IF;
  END IF;
  RETURN NEW;
END
$$;

DROP TRIGGER IF EXISTS units_guard_code ON units;
CREATE TRIGGER units_guard_code BEFORE UPDATE ON units
  FOR EACH ROW EXECUTE FUNCTION app.units_guard_code();
