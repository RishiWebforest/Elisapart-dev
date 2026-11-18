-- 20261118120000_platform_core (step 1a; docs/plans/foundation.md B1 "0104_platform_core", area 02).
-- Audit entries, the sensitive-access log, settings, numbering, locales.

CREATE TYPE audit_actor_type AS ENUM ('USER', 'SYSTEM', 'INTERFACE', 'EXTERNAL_USER', 'SUPPORT');
CREATE TYPE audit_action AS ENUM (
  'CREATE', 'UPDATE', 'STATUS_CHANGE', 'ARCHIVE', 'RESTORE', 'DELETE', 'ANONYMISE', 'LINK', 'UNLINK',
  'APPROVE', 'REJECT', 'RETURN', 'REOPEN', 'EXPORT', 'DOWNLOAD', 'SEND', 'CONFIG_CHANGE'
);
CREATE TYPE sensitive_access_type AS ENUM (
  'VIEW_FIELD', 'VIEW_RECORD', 'DOWNLOAD_FILE', 'EXPORT', 'REVEAL_MASKED', 'VIEW_AS_START', 'VIEW_AS_END', 'SUPPORT_ACCESS'
);
CREATE TYPE text_direction AS ENUM ('LTR', 'RTL');

-- ── audit.entries ────────────────────────────────────────────────────────────
-- Written by core in the same transaction as the change. unit_id null = a group-level change
-- (users, rights, central lists). actor_label keeps the name as it was at the time.
CREATE TABLE audit.entries (
  id                      uuid             NOT NULL,
  occurred_at             timestamptz(6)   NOT NULL DEFAULT now(),
  unit_id                 uuid             REFERENCES units (id),
  actor_type              audit_actor_type NOT NULL,
  actor_user_id           uuid             REFERENCES users (id),
  actor_label             text             NOT NULL,
  interface_key           text,
  acting_for_user_id      uuid             REFERENCES users (id),
  support_access_grant_id uuid             REFERENCES support_access_grants (id),
  module                  text             NOT NULL,
  entity_type             text             NOT NULL,
  entity_id               uuid             NOT NULL,
  root_entity_type        text             NOT NULL,
  root_entity_id          uuid             NOT NULL,
  process_number          text,
  action                  audit_action     NOT NULL,
  -- [{ field, old, new, sensitivity }]: sensitivity names the protected field, so a viewer without
  -- its reveal right sees only "changed" (OQ-79).
  changes                 jsonb            NOT NULL DEFAULT '[]',
  reason                  text,
  request_id              uuid             NOT NULL,
  ip                      inet,
  PRIMARY KEY (id, occurred_at)
) PARTITION BY RANGE (occurred_at);
CREATE INDEX entries_root_idx ON audit.entries (root_entity_type, root_entity_id, occurred_at DESC);
CREATE INDEX entries_unit_idx ON audit.entries (unit_id, occurred_at DESC);
CREATE INDEX entries_actor_idx ON audit.entries (actor_user_id, occurred_at DESC);
CREATE INDEX entries_request_idx ON audit.entries (request_id);
CREATE TABLE audit_parts.entries_default PARTITION OF audit.entries DEFAULT;
SELECT audit.ensure_partitions('entries', 12);

-- ── audit.sensitive_access ───────────────────────────────────────────────────
-- One table for every read of sensitive data (foundation plan, decision 19: areas 01 and 02 each
-- modelled it). subject_employee_id and file_version_id get their FKs with those tables.
CREATE TABLE audit.sensitive_access (
  id                      uuid                  NOT NULL,
  occurred_at             timestamptz(6)        NOT NULL DEFAULT now(),
  unit_id                 uuid                  REFERENCES units (id),
  user_id                 uuid                  NOT NULL REFERENCES users (id),
  access_type             sensitive_access_type NOT NULL,
  field_key               text                  REFERENCES protected_fields (key),
  permission_key          text                  REFERENCES permissions (key),
  subject_employee_id     uuid,
  entity_type             text,
  entity_id               uuid,
  file_version_id         uuid,
  via_delegation          boolean               NOT NULL DEFAULT false,
  support_access_grant_id uuid                  REFERENCES support_access_grants (id),
  view_as_session_id      uuid                  REFERENCES view_as_sessions (id),
  request_id              uuid                  NOT NULL,
  PRIMARY KEY (id, occurred_at)
) PARTITION BY RANGE (occurred_at);
CREATE INDEX sensitive_access_user_idx ON audit.sensitive_access (user_id, occurred_at DESC);
CREATE INDEX sensitive_access_subject_idx ON audit.sensitive_access (subject_employee_id, occurred_at DESC);
CREATE INDEX sensitive_access_unit_idx ON audit.sensitive_access (unit_id, occurred_at DESC);
CREATE TABLE audit_parts.sensitive_access_default PARTITION OF audit.sensitive_access DEFAULT;
SELECT audit.ensure_partitions('sensitive_access', 12);

GRANT SELECT, INSERT ON audit.entries, audit.sensitive_access TO elisapart_app;

-- A hotel reads its own rows; group-level rows (unit_id null) are read at group level only.
-- Anyone may write a group-level row about their own action (e.g. changing their password).
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['entries', 'sensitive_access'] LOOP
    EXECUTE format('ALTER TABLE audit.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE audit.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY %I ON audit.%I FOR SELECT USING (CASE WHEN unit_id IS NULL THEN app.group_level() ELSE app.unit_in_scope(unit_id) END)', t || '_read', t);
    EXECUTE format('CREATE POLICY %I ON audit.%I FOR INSERT WITH CHECK (unit_id IS NULL OR app.unit_in_scope(unit_id))', t || '_insert', t);
  END LOOP;
END
$$;

-- ── settings ─────────────────────────────────────────────────────────────────
-- A business value: central default (unit_id null) or a unit's own value. Rows are history: a
-- change is a new row with its effective_from; value null on a unit row = "use the central value".
CREATE TABLE settings (
  id             uuid           PRIMARY KEY,
  key            text           NOT NULL,
  unit_id        uuid           REFERENCES units (id),
  value          jsonb,
  effective_from timestamptz(6) NOT NULL DEFAULT now(),
  reason         text,
  created_at     timestamptz(6) NOT NULL DEFAULT now(),
  created_by_id  uuid           NOT NULL REFERENCES users (id),
  CONSTRAINT settings_central_has_value CHECK (unit_id IS NOT NULL OR value IS NOT NULL)
);
CREATE UNIQUE INDEX settings_key_unit_effective_key
  ON settings (key, coalesce(unit_id, '00000000-0000-0000-0000-000000000000'::uuid), effective_from);
CREATE INDEX settings_unit_idx ON settings (unit_id);
REVOKE UPDATE ON settings FROM elisapart_app;
ALTER TABLE settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE settings FORCE ROW LEVEL SECURITY;
CREATE POLICY settings_read ON settings FOR SELECT
  USING (unit_id IS NULL OR app.unit_in_scope(unit_id));
CREATE POLICY settings_insert ON settings FOR INSERT
  WITH CHECK (CASE WHEN unit_id IS NULL THEN app.group_level() ELSE app.unit_in_scope(unit_id) END);
CREATE POLICY settings_delete ON settings FOR DELETE
  USING (CASE WHEN unit_id IS NULL THEN app.group_level() ELSE app.unit_in_scope(unit_id) END);

-- ── number_sequences, process_numbers ────────────────────────────────────────
CREATE TABLE number_sequences (
  unit_id uuid    NOT NULL REFERENCES units (id),
  type    text    NOT NULL CONSTRAINT number_sequences_type_format CHECK (type ~ '^[A-Z]{2,4}$'),
  year    integer NOT NULL CONSTRAINT number_sequences_year_range CHECK (year BETWEEN 2000 AND 2999),
  next    integer NOT NULL DEFAULT 1 CONSTRAINT number_sequences_next_positive CHECK (next >= 1),
  PRIMARY KEY (unit_id, type, year)
);
REVOKE DELETE ON number_sequences FROM elisapart_app;

CREATE TABLE process_numbers (
  id          uuid           PRIMARY KEY,
  unit_id     uuid           NOT NULL REFERENCES units (id),
  number      text           NOT NULL,
  type        text           NOT NULL,
  year        integer        NOT NULL,
  seq         integer        NOT NULL,
  entity_type text           NOT NULL,
  entity_id   uuid           NOT NULL,
  issued_at   timestamptz(6) NOT NULL DEFAULT now(),
  CONSTRAINT process_numbers_sequence_fkey FOREIGN KEY (unit_id, type, year) REFERENCES number_sequences (unit_id, type, year)
);
CREATE UNIQUE INDEX process_numbers_number_key ON process_numbers (number);
CREATE UNIQUE INDEX process_numbers_entity_key ON process_numbers (entity_type, entity_id);
CREATE UNIQUE INDEX process_numbers_unit_type_year_seq_key ON process_numbers (unit_id, type, year, seq);
REVOKE UPDATE, DELETE ON process_numbers FROM elisapart_app;

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['number_sequences', 'process_numbers'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY %I ON %I USING (app.unit_in_scope(unit_id)) WITH CHECK (app.unit_in_scope(unit_id))', t || '_scope', t);
  END LOOP;
END
$$;

-- ── locales ──────────────────────────────────────────────────────────────────
-- UI texts are files in the repository (apps/web/messages); a language is a file plus a row here.
CREATE TABLE locales (
  code                        text           PRIMARY KEY CONSTRAINT locales_code_format CHECK (code ~ '^[a-z]{2,3}(-[A-Z]{2})?$'),
  name                        text           NOT NULL,
  native_name                 text           NOT NULL,
  direction                   text_direction NOT NULL DEFAULT 'LTR',
  enabled                     boolean        NOT NULL DEFAULT false,
  is_default                  boolean        NOT NULL DEFAULT false,
  fallback_code               text           REFERENCES locales (code),
  ui_coverage                 numeric(5, 2)  NOT NULL DEFAULT 0 CONSTRAINT locales_coverage_range CHECK (ui_coverage BETWEEN 0 AND 100),
  dynamic_translation_enabled boolean        NOT NULL DEFAULT false,
  created_at                  timestamptz(6) NOT NULL DEFAULT now(),
  updated_at                  timestamptz(6) NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX locales_one_default ON locales ((true)) WHERE is_default;
REVOKE DELETE ON locales FROM elisapart_app;

-- German and English at launch (OQ-9).
INSERT INTO locales (code, name, native_name, direction, enabled, is_default, fallback_code)
VALUES ('de', 'German', 'Deutsch', 'LTR', true, true, NULL);
INSERT INTO locales (code, name, native_name, direction, enabled, is_default, fallback_code)
VALUES ('en', 'English', 'English', 'LTR', true, false, 'de');

-- ── Rules (prisma/sql/platform-core.sql) ─────────────────────────────────────
-- The audit logs are evidence: no row is ever changed or removed, whoever asks. The retention job of
-- step 2 gets a narrow exception (anonymising values, row kept) when its role exists.
CREATE OR REPLACE FUNCTION audit.reject_change() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'AUDIT_APPEND_ONLY' USING ERRCODE = 'check_violation', DETAIL = TG_TABLE_NAME;
END
$$;

-- A setting row that is already in effect is history: only a row that has not started may be removed.
CREATE OR REPLACE FUNCTION app.settings_keep_history() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.effective_from <= now() THEN
    RAISE EXCEPTION 'SETTING_IN_EFFECT' USING ERRCODE = 'check_violation', DETAIL = OLD.key;
  END IF;
  RETURN OLD;
END
$$;

-- The hotel code is fixed for ever by its first process number (foundation plan, decision 11b).
CREATE OR REPLACE FUNCTION app.fix_unit_code_on_first_number() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  UPDATE units SET code_fixed_at = now() WHERE id = NEW.unit_id AND code_fixed_at IS NULL;
  RETURN NEW;
END
$$;

CREATE TRIGGER entries_append_only BEFORE UPDATE OR DELETE ON audit.entries
  FOR EACH ROW EXECUTE FUNCTION audit.reject_change();
CREATE TRIGGER sensitive_access_append_only BEFORE UPDATE OR DELETE ON audit.sensitive_access
  FOR EACH ROW EXECUTE FUNCTION audit.reject_change();
CREATE TRIGGER security_events_append_only BEFORE UPDATE OR DELETE ON audit.security_events
  FOR EACH ROW EXECUTE FUNCTION audit.reject_change();
CREATE TRIGGER settings_keep_history BEFORE DELETE ON settings
  FOR EACH ROW EXECUTE FUNCTION app.settings_keep_history();
CREATE TRIGGER process_numbers_fix_unit_code AFTER INSERT ON process_numbers
  FOR EACH ROW EXECUTE FUNCTION app.fix_unit_code_on_first_number();
