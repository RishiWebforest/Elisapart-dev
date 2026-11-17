-- Tenancy helpers (architecture §3). core sets both values per transaction with set_config(..., true):
--   app.scope    'units' (a signed-in actor) or 'system' (jobs, migrations, health checks)
--   app.unit_ids '{<uuid>,<uuid>}' the units the actor may see
-- With nothing set, every policy sees no rows: a forgotten scope returns nothing, never another hotel's data.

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
