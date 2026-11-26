-- Tenancy helpers (architecture §3). core sets these values per transaction with set_config(..., true):
--   app.scope    'units' (a signed-in actor) or 'system' (jobs, migrations, health checks)
--   app.unit_ids '{<uuid>,<uuid>}' the units the actor may see
--   app.group_level 'true' when the actor holds a GROUP_WIDE grant (central rows, unit_id null)
--   app.user_id  the person the request acts as, for rows that belong to one person (slice 2b)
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

-- Central rows (unit_id null): readable or writable only at group level. System scope counts.
CREATE OR REPLACE FUNCTION app.group_level() RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT app.is_system() OR coalesce(current_setting('app.group_level', true), '') = 'true'
$$;

-- The person the request acts as (slice 2b, approved 26 Nov 2026): a person's own rows (messages,
-- deliveries, push devices, preferences) are readable only by that person, or in system scope.
CREATE OR REPLACE FUNCTION app.user_id() RETURNS uuid
LANGUAGE sql STABLE AS $$
  SELECT nullif(current_setting('app.user_id', true), '')::uuid
$$;

CREATE OR REPLACE FUNCTION app.is_me(u uuid) RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT app.is_system() OR u = app.user_id()
$$;
