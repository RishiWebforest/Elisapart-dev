-- 20261118090000_identity (step 1a; docs/plans/foundation.md B1 "0102_identity", area 01).
-- Users, credentials, challenges, tokens, devices, sessions and the security event log.
-- These are user-level tables: no unit_id, no row-level security; only core reads them.
-- Runs before the unit tables that refer to users.

CREATE EXTENSION IF NOT EXISTS citext;

-- ── Group-level helper (prisma/sql/app-scope.sql) ────────────────────────────
CREATE OR REPLACE FUNCTION app.group_level() RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT app.is_system() OR coalesce(current_setting('app.group_level', true), '') = 'true'
$$;
GRANT EXECUTE ON FUNCTION app.group_level() TO elisapart_app;

-- ── Audit schemas and partition helper (prisma/sql/audit-partitions.sql) ─────
CREATE SCHEMA IF NOT EXISTS audit;
CREATE SCHEMA IF NOT EXISTS audit_parts;

CREATE OR REPLACE FUNCTION audit.ensure_partitions(parent_table text, months_ahead integer DEFAULT 3) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  first_month date := date_trunc('month', now() AT TIME ZONE 'UTC')::date;
  month_start date;
  part_name text;
  created integer := 0;
BEGIN
  -- Only the known log tables: the argument never reaches SQL as free text.
  IF parent_table NOT IN ('security_events', 'entries', 'sensitive_access') THEN
    RAISE EXCEPTION 'unknown audit table %', parent_table;
  END IF;
  IF to_regclass('audit.' || parent_table) IS NULL THEN
    RETURN 0;
  END IF;
  IF months_ahead < 0 OR months_ahead > 36 THEN
    RAISE EXCEPTION 'months_ahead out of range';
  END IF;
  FOR i IN 0..months_ahead LOOP
    month_start := (first_month + make_interval(months => i))::date;
    part_name := parent_table || '_' || to_char(month_start, 'YYYY_MM');
    IF to_regclass('audit_parts.' || part_name) IS NULL THEN
      EXECUTE format(
        'CREATE TABLE audit_parts.%I PARTITION OF audit.%I FOR VALUES FROM (%L) TO (%L)',
        part_name, parent_table, month_start::timestamp AT TIME ZONE 'UTC', (month_start + interval '1 month')::timestamp AT TIME ZONE 'UTC'
      );
      created := created + 1;
    END IF;
  END LOOP;
  RETURN created;
END
$$;

GRANT USAGE ON SCHEMA audit TO elisapart_app;
REVOKE ALL ON FUNCTION audit.ensure_partitions(text, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION audit.ensure_partitions(text, integer) TO elisapart_app;

-- ── users ────────────────────────────────────────────────────────────────────
CREATE TYPE user_kind AS ENUM ('INTERNAL', 'PAYROLL_OFFICE', 'TAX_OFFICE', 'OWNER_INVESTOR', 'SUPPORT', 'SYSTEM');
CREATE TYPE user_status AS ENUM ('INVITED', 'ACTIVE', 'DEACTIVATED');
CREATE TYPE deactivation_reason AS ENUM ('OFFBOARDING', 'IMMEDIATE_BY_ADMIN', 'SUPPORT_ENDED', 'EXTERNAL_ENDED', 'OTHER');

CREATE TABLE users (
  id                        uuid           PRIMARY KEY,
  kind                      user_kind      NOT NULL,
  -- FK to employees is added with the Employee table in step 3.
  employee_id               uuid,
  email                     citext         NOT NULL,
  first_name                text           NOT NULL,
  last_name                 text           NOT NULL,
  display_name              text           NOT NULL,
  organisation_name         text,
  locale                    text           NOT NULL DEFAULT 'de',
  status                    user_status    NOT NULL DEFAULT 'INVITED',
  locked_until              timestamptz(6),
  passkey_required          boolean        NOT NULL DEFAULT false,
  scheduled_deactivation_on date,
  deactivated_at            timestamptz(6),
  deactivated_by_id         uuid           REFERENCES users (id),
  deactivation_reason       deactivation_reason,
  invited_at                timestamptz(6),
  invited_by_id             uuid           REFERENCES users (id),
  last_login_at             timestamptz(6),
  rights_version            integer        NOT NULL DEFAULT 1,
  created_at                timestamptz(6) NOT NULL DEFAULT now(),
  updated_at                timestamptz(6) NOT NULL DEFAULT now(),
  version                   integer        NOT NULL DEFAULT 1,
  CONSTRAINT users_employee_only_internal CHECK (employee_id IS NULL OR kind = 'INTERNAL'),
  CONSTRAINT users_deactivation_consistent CHECK ((status = 'DEACTIVATED') = (deactivated_at IS NOT NULL))
);
CREATE UNIQUE INDEX users_email_key ON users (email);
CREATE UNIQUE INDEX users_employee_id_key ON users (employee_id);
-- Exactly one SYSTEM user: the actor of automatic actions (PLAT-66). It can never sign in.
CREATE UNIQUE INDEX users_one_system ON users ((true)) WHERE kind = 'SYSTEM';

INSERT INTO users (id, kind, email, first_name, last_name, display_name, status)
VALUES ('00000000-0000-7000-8000-000000000001', 'SYSTEM', 'system@elisapart.invalid', 'System', 'System', 'System', 'ACTIVE');

ALTER TABLE units
  ADD CONSTRAINT units_created_by_id_fkey FOREIGN KEY (created_by_id) REFERENCES users (id),
  ADD CONSTRAINT units_updated_by_id_fkey FOREIGN KEY (updated_by_id) REFERENCES users (id);

-- ── user_preferences ─────────────────────────────────────────────────────────
CREATE TYPE theme AS ENUM ('SYSTEM', 'LIGHT', 'DARK');
CREATE TYPE display_filter AS ENUM ('PERSONAL', 'DEPARTMENT_HEAD', 'ADMIN');

CREATE TABLE user_preferences (
  user_id          uuid           PRIMARY KEY REFERENCES users (id),
  theme            theme          NOT NULL DEFAULT 'SYSTEM',
  large_text       boolean        NOT NULL DEFAULT false,
  default_unit_id  uuid           REFERENCES units (id),
  start_all_hotels boolean        NOT NULL DEFAULT false,
  display_filter   display_filter NOT NULL DEFAULT 'PERSONAL',
  updated_at       timestamptz(6) NOT NULL DEFAULT now()
);

-- ── password_credentials ─────────────────────────────────────────────────────
-- hash is an Argon2id encoded string. Never returned by any API (core omits it from every select).
CREATE TABLE password_credentials (
  user_id         uuid           PRIMARY KEY REFERENCES users (id),
  hash            text           NOT NULL,
  changed_at      timestamptz(6) NOT NULL DEFAULT now(),
  must_change     boolean        NOT NULL DEFAULT false,
  failed_attempts integer        NOT NULL DEFAULT 0 CONSTRAINT password_credentials_attempts_nonneg CHECK (failed_attempts >= 0),
  last_failed_at  timestamptz(6)
);

-- ── passkey_credentials ──────────────────────────────────────────────────────
CREATE TABLE passkey_credentials (
  id              uuid           PRIMARY KEY,
  user_id         uuid           NOT NULL REFERENCES users (id),
  credential_id   bytea          NOT NULL,
  public_key      bytea          NOT NULL,
  sign_count      bigint         NOT NULL DEFAULT 0,
  transports      text[]         NOT NULL DEFAULT '{}',
  aaguid          uuid,
  backup_eligible boolean        NOT NULL DEFAULT false,
  backed_up       boolean        NOT NULL DEFAULT false,
  name            text           NOT NULL,
  last_used_at    timestamptz(6),
  revoked_at      timestamptz(6),
  revoked_by_id   uuid           REFERENCES users (id),
  created_at      timestamptz(6) NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX passkey_credentials_credential_id_key ON passkey_credentials (credential_id);
CREATE INDEX passkey_credentials_user_active_idx ON passkey_credentials (user_id) WHERE revoked_at IS NULL;

-- ── devices ──────────────────────────────────────────────────────────────────
CREATE TABLE devices (
  id              uuid           PRIMARY KEY,
  user_id         uuid           NOT NULL REFERENCES users (id),
  device_key_hash bytea          NOT NULL,
  label           text           NOT NULL,
  platform        text           NOT NULL DEFAULT '',
  browser         text           NOT NULL DEFAULT '',
  first_seen_at   timestamptz(6) NOT NULL DEFAULT now(),
  last_seen_at    timestamptz(6) NOT NULL DEFAULT now(),
  last_ip         inet,
  revoked_at      timestamptz(6),
  revoked_by_id   uuid           REFERENCES users (id)
);
CREATE UNIQUE INDEX devices_user_key_hash_key ON devices (user_id, device_key_hash);

-- ── sessions ─────────────────────────────────────────────────────────────────
CREATE TYPE auth_method AS ENUM ('PASSKEY', 'PASSWORD', 'RECOVERY_LINK');
-- UNLOCK_FAILED: too many wrong attempts on the lock screen (foundation plan, decision 13).
CREATE TYPE session_end_reason AS ENUM (
  'LOGOUT', 'EXPIRED', 'ENDED_BY_USER', 'ENDED_BY_ADMIN', 'ACCOUNT_DEACTIVATED',
  'PASSWORD_RESET', 'SUPPORT_ENDED', 'DEVICE_REMOVED', 'UNLOCK_FAILED'
);

CREATE TABLE sessions (
  id                     uuid           PRIMARY KEY,
  user_id                uuid           NOT NULL REFERENCES users (id),
  device_id              uuid           NOT NULL REFERENCES devices (id),
  token_hash             bytea          NOT NULL,
  auth_method            auth_method    NOT NULL,
  started_at             timestamptz(6) NOT NULL DEFAULT now(),
  -- Moved by user-initiated requests only, never by polling.
  last_activity_at       timestamptz(6) NOT NULL DEFAULT now(),
  locked_at              timestamptz(6),
  unlocked_at            timestamptz(6),
  -- Wrong attempts on the lock screen since the last unlock (auth.unlock.maxFailedAttempts).
  failed_unlock_attempts integer        NOT NULL DEFAULT 0 CONSTRAINT sessions_unlock_attempts_nonneg CHECK (failed_unlock_attempts >= 0),
  -- Last re-authentication for a critical action; valid for auth.stepUp.validMinutes (decision 14).
  step_up_at             timestamptz(6),
  absolute_expires_at    timestamptz(6) NOT NULL,
  active_unit_id         uuid           REFERENCES units (id),
  -- FK to view_as_sessions is added with that table (rights migration).
  view_as_session_id     uuid,
  ip                     inet,
  ended_at               timestamptz(6),
  end_reason             session_end_reason,
  ended_by_id            uuid           REFERENCES users (id),
  CONSTRAINT sessions_end_consistent CHECK ((ended_at IS NULL) = (end_reason IS NULL))
);
CREATE UNIQUE INDEX sessions_token_hash_key ON sessions (token_hash);
CREATE INDEX sessions_user_open_idx ON sessions (user_id) WHERE ended_at IS NULL;
CREATE INDEX sessions_device_idx ON sessions (device_id);

-- ── auth_challenges ──────────────────────────────────────────────────────────
CREATE TYPE auth_challenge_purpose AS ENUM ('REGISTER', 'AUTHENTICATE', 'UNLOCK', 'STEP_UP');

CREATE TABLE auth_challenges (
  id         uuid                   PRIMARY KEY,
  challenge  bytea                  NOT NULL,
  purpose    auth_challenge_purpose NOT NULL,
  user_id    uuid                   REFERENCES users (id),
  session_id uuid                   REFERENCES sessions (id),
  expires_at timestamptz(6)         NOT NULL,
  used_at    timestamptz(6),
  created_at timestamptz(6)         NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX auth_challenges_challenge_key ON auth_challenges (challenge);
CREATE INDEX auth_challenges_expires_idx ON auth_challenges (expires_at);

-- ── account_tokens ───────────────────────────────────────────────────────────
CREATE TYPE account_token_purpose AS ENUM ('PASSWORD_RESET', 'INVITATION', 'PASSKEY_ENROLMENT');

-- token_hash is the SHA-256 of the token; the token itself exists only in the e-mail.
CREATE TABLE account_tokens (
  id           uuid                  PRIMARY KEY,
  user_id      uuid                  NOT NULL REFERENCES users (id),
  purpose      account_token_purpose NOT NULL,
  token_hash   bytea                 NOT NULL,
  expires_at   timestamptz(6)        NOT NULL,
  used_at      timestamptz(6),
  requested_ip inet,
  created_at   timestamptz(6)        NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX account_tokens_token_hash_key ON account_tokens (token_hash);
CREATE INDEX account_tokens_user_purpose_open_idx ON account_tokens (user_id, purpose) WHERE used_at IS NULL;

-- ── audit.security_events ────────────────────────────────────────────────────
CREATE TYPE security_event_type AS ENUM (
  'LOGIN_SUCCEEDED', 'LOGIN_FAILED', 'ACCOUNT_TEMP_LOCKED', 'SESSION_LOCKED', 'SESSION_UNLOCKED', 'SESSION_ENDED',
  'PASSKEY_REGISTERED', 'PASSKEY_REMOVED', 'PASSWORD_CHANGED', 'PASSWORD_RESET_REQUESTED', 'PASSWORD_RESET_COMPLETED',
  'ACCOUNT_DEACTIVATED', 'ACCOUNT_REACTIVATED', 'NEW_DEVICE', 'SIGNCOUNT_ANOMALY',
  'KIOSK_REGISTERED', 'KIOSK_REPLACED', 'KIOSK_PIN_FAILED', 'KIOSK_PIN_PAUSED', 'KIOSK_PIN_ASSIGNED',
  'VIEW_AS_STARTED', 'VIEW_AS_ENDED', 'SUPPORT_ACCESS_STARTED', 'SUPPORT_ACCESS_ENDED'
);

-- Append-only, partitioned by month. kiosk_device_id gets its FK with the kiosk tables (step 6).
CREATE TABLE audit.security_events (
  id              uuid                NOT NULL,
  occurred_at     timestamptz(6)      NOT NULL DEFAULT now(),
  user_id         uuid                REFERENCES users (id),
  email_attempted citext,
  type            security_event_type NOT NULL,
  suspicious      boolean             NOT NULL DEFAULT false,
  session_id      uuid                REFERENCES sessions (id),
  device_id       uuid                REFERENCES devices (id),
  kiosk_device_id uuid,
  ip              inet,
  user_agent      text,
  detail          jsonb               NOT NULL DEFAULT '{}',
  PRIMARY KEY (id, occurred_at)
) PARTITION BY RANGE (occurred_at);
CREATE INDEX security_events_user_idx ON audit.security_events (user_id, occurred_at DESC);
CREATE INDEX security_events_type_idx ON audit.security_events (type, occurred_at DESC);
CREATE INDEX security_events_suspicious_idx ON audit.security_events (occurred_at DESC) WHERE suspicious;

-- A row that lands in the default partition means the monthly partition job is not running.
CREATE TABLE audit_parts.security_events_default PARTITION OF audit.security_events DEFAULT;
SELECT audit.ensure_partitions('security_events', 12);

-- Append-only for the app role; "suspicious" is set by a later event, never by an update.
GRANT SELECT, INSERT ON audit.security_events TO elisapart_app;
