-- Slice 2b (docs/plans/shared-services-2b.md, approved 26 Nov 2026): notifications, push and reminders.
-- notification_event_types: the kinds of message, filled from code when migrations run (read-only for
-- the app). notifications: one message to one person (the Info Board row). notification_deliveries:
-- one per channel and device. push_subscriptions: devices that allow push. push_bundles: bundled pushes
-- sent. notification_preferences: a person's push choices. reminders: planned reminders of a record.
-- A person's rows are protected by row-level security on the person (the explicit yes of 26 Nov 2026):
-- the new function app.user_id() reads the person the request acts as.
-- Undo: drop the seven tables, the five enums and the functions app.user_id() and app.is_me(uuid).

-- ── The person of the request ───────────────────────────────────────────────
CREATE OR REPLACE FUNCTION app.user_id() RETURNS uuid
LANGUAGE sql STABLE AS $$
  SELECT nullif(current_setting('app.user_id', true), '')::uuid
$$;
CREATE OR REPLACE FUNCTION app.is_me(u uuid) RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT app.is_system() OR u = app.user_id()
$$;
GRANT EXECUTE ON FUNCTION app.user_id(), app.is_me(uuid) TO elisapart_app;

CREATE TYPE notification_push_kind AS ENUM ('FULL', 'GENERIC');
CREATE TYPE notification_push_mode AS ENUM ('IMMEDIATE', 'BUNDLED');
CREATE TYPE notification_channel AS ENUM ('PUSH', 'EMAIL');
CREATE TYPE notification_delivery_state AS ENUM ('PENDING', 'HELD_QUIET_HOURS', 'QUEUED_BUNDLE', 'SENT', 'DELIVERED', 'FAILED', 'SKIPPED');
CREATE TYPE reminder_state AS ENUM ('SCHEDULED', 'SENT', 'CANCELLED', 'SUPERSEDED', 'SKIPPED');

-- ── notification_event_types (group table; seeded, read-only for the app) ────
CREATE TABLE notification_event_types (
  key                text                   PRIMARY KEY,
  group_key          text                   NOT NULL,
  module             module_key             NOT NULL,
  mandatory          boolean                NOT NULL,
  breaks_quiet_hours boolean                NOT NULL,
  push_kind          notification_push_kind NOT NULL,
  email_offices      boolean                NOT NULL DEFAULT false,
  sort_order         integer                NOT NULL DEFAULT 0,
  CONSTRAINT notification_event_types_key_format CHECK (key ~ '^[a-z][a-z0-9-]*(\.[a-z0-9-]+)+$')
);
REVOKE INSERT, UPDATE, DELETE ON notification_event_types FROM elisapart_app;

-- ── notification_preferences (one per person, made when first needed) ───────
CREATE TABLE notification_preferences (
  user_id        uuid                   PRIMARY KEY REFERENCES users (id),
  push_mode      notification_push_mode NOT NULL,
  push_off_groups text[]                NOT NULL DEFAULT '{}',
  created_at     timestamptz(6)         NOT NULL DEFAULT now(),
  updated_at     timestamptz(6)         NOT NULL DEFAULT now(),
  version        integer                NOT NULL DEFAULT 1
);

-- ── push_subscriptions (one per device and account) ─────────────────────────
CREATE TABLE push_subscriptions (
  id            uuid           PRIMARY KEY,
  user_id       uuid           NOT NULL REFERENCES users (id),
  device_id     uuid           NOT NULL REFERENCES devices (id),
  endpoint      text           NOT NULL,
  p256dh        text           NOT NULL,
  auth_secret   text           NOT NULL,
  created_at    timestamptz(6) NOT NULL DEFAULT now(),
  last_success_at timestamptz(6),
  failure_count integer        NOT NULL DEFAULT 0,
  revoked_at    timestamptz(6),
  revoke_reason text,
  CONSTRAINT push_subscriptions_endpoint_https CHECK (endpoint ~ '^https://')
);
CREATE UNIQUE INDEX push_subscriptions_endpoint_key ON push_subscriptions (endpoint);
CREATE INDEX push_subscriptions_user_idx ON push_subscriptions (user_id) WHERE revoked_at IS NULL;
CREATE INDEX push_subscriptions_device_idx ON push_subscriptions (device_id);

-- ── push_bundles (append-only) ──────────────────────────────────────────────
CREATE TABLE push_bundles (
  id         uuid           PRIMARY KEY,
  user_id    uuid           NOT NULL REFERENCES users (id),
  slot_at    timestamptz(6) NOT NULL,
  item_count integer        NOT NULL CHECK (item_count > 0),
  sent_at    timestamptz(6) NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX push_bundles_user_slot_key ON push_bundles (user_id, slot_at);
REVOKE UPDATE, DELETE ON push_bundles FROM elisapart_app;

-- ── reminders (hotel table) ─────────────────────────────────────────────────
CREATE TABLE reminders (
  id                uuid           PRIMARY KEY,
  unit_id           uuid           NOT NULL REFERENCES units (id),
  entity_type       text           NOT NULL,
  entity_id         uuid           NOT NULL,
  template          text           NOT NULL,
  purpose           text           NOT NULL,
  position          integer        NOT NULL,
  anchor_at         timestamptz(6) NOT NULL,
  fire_at           timestamptz(6) NOT NULL,
  recipient_user_id uuid           NOT NULL REFERENCES users (id),
  generation        integer        NOT NULL,
  state             reminder_state NOT NULL DEFAULT 'SCHEDULED',
  cancel_reason     text,
  sent_at           timestamptz(6),
  created_at        timestamptz(6) NOT NULL DEFAULT now(),
  updated_at        timestamptz(6) NOT NULL DEFAULT now(),
  CONSTRAINT reminders_cancel_reason CHECK ((state IN ('CANCELLED', 'SKIPPED')) = (cancel_reason IS NOT NULL))
);
CREATE UNIQUE INDEX reminders_series_key ON reminders (entity_type, entity_id, purpose, position, generation);
CREATE INDEX reminders_due_idx ON reminders (fire_at) WHERE state = 'SCHEDULED';
CREATE INDEX reminders_entity_idx ON reminders (entity_type, entity_id);
CREATE INDEX reminders_unit_idx ON reminders (unit_id);
REVOKE DELETE ON reminders FROM elisapart_app;

-- ── notifications (one message to one person: the Info Board row) ───────────
CREATE TABLE notifications (
  id                uuid           PRIMARY KEY,
  recipient_user_id uuid           NOT NULL REFERENCES users (id),
  unit_id           uuid           REFERENCES units (id),
  event_type_key    text           NOT NULL REFERENCES notification_event_types (key),
  entity_type       text           NOT NULL,
  entity_id         uuid           NOT NULL,
  params            jsonb          NOT NULL DEFAULT '{}',
  mandatory         boolean        NOT NULL,
  emergency         boolean        NOT NULL,
  read_at           timestamptz(6),
  archived_at       timestamptz(6),
  reminder_id       uuid           REFERENCES reminders (id),
  actor_user_id     uuid           REFERENCES users (id),
  dedupe_key        text,
  created_at        timestamptz(6) NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX notifications_recipient_dedupe_key ON notifications (recipient_user_id, dedupe_key) WHERE dedupe_key IS NOT NULL;
CREATE INDEX notifications_recipient_idx ON notifications (recipient_user_id, created_at DESC, id DESC);
CREATE INDEX notifications_unread_idx ON notifications (recipient_user_id) WHERE read_at IS NULL AND archived_at IS NULL;
CREATE INDEX notifications_entity_idx ON notifications (entity_type, entity_id);
-- Messages are kept as history: read and archived are timestamps; nothing is deleted by the app.
REVOKE DELETE ON notifications FROM elisapart_app;

-- ── notification_deliveries (one per channel and device) ────────────────────
CREATE TABLE notification_deliveries (
  id                   uuid                        PRIMARY KEY,
  notification_id      uuid                        NOT NULL REFERENCES notifications (id),
  user_id              uuid                        NOT NULL REFERENCES users (id),
  channel              notification_channel        NOT NULL,
  state                notification_delivery_state NOT NULL DEFAULT 'PENDING',
  due_at               timestamptz(6)              NOT NULL,
  push_subscription_id uuid                        REFERENCES push_subscriptions (id),
  push_bundle_id       uuid                        REFERENCES push_bundles (id),
  to_address           citext,
  sent_at              timestamptz(6),
  delivered_at         timestamptz(6),
  attempts             integer                     NOT NULL DEFAULT 0,
  last_error           text,
  created_at           timestamptz(6)              NOT NULL DEFAULT now(),
  updated_at           timestamptz(6)              NOT NULL DEFAULT now(),
  CONSTRAINT notification_deliveries_target CHECK ((channel = 'PUSH') = (push_subscription_id IS NOT NULL) AND (channel = 'EMAIL') = (to_address IS NOT NULL))
);
CREATE INDEX notification_deliveries_due_idx ON notification_deliveries (state, due_at);
CREATE INDEX notification_deliveries_notification_idx ON notification_deliveries (notification_id);
CREATE INDEX notification_deliveries_user_idx ON notification_deliveries (user_id, state);
REVOKE DELETE ON notification_deliveries FROM elisapart_app;

-- Notifications (slice 2b): row-level security on a person's own rows. A person reads and changes their
-- messages, deliveries, push devices, bundles and preferences; the worker works in system scope.
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['notification_preferences', 'notifications', 'notification_deliveries', 'push_subscriptions', 'push_bundles'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I', t || '_person', t);
    EXECUTE format('CREATE POLICY %I ON %I USING (app.is_me(%I)) WITH CHECK (app.is_me(%I))',
      t || '_person', t, CASE WHEN t = 'notifications' THEN 'recipient_user_id' ELSE 'user_id' END,
      CASE WHEN t = 'notifications' THEN 'recipient_user_id' ELSE 'user_id' END);
  END LOOP;
END
$$;

-- Reminders belong to the hotel of their record.
ALTER TABLE reminders ENABLE ROW LEVEL SECURITY;
ALTER TABLE reminders FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS reminders_scope ON reminders;
CREATE POLICY reminders_scope ON reminders USING (app.unit_in_scope(unit_id)) WITH CHECK (app.unit_in_scope(unit_id));

-- Rule X-10: the two new tables that point at any record take only registered record types (written out
-- from platform/registry/record-types.ts; registry.test.ts compares).
ALTER TABLE notifications ADD CONSTRAINT notifications_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task'));
ALTER TABLE reminders ADD CONSTRAINT reminders_entity_type_registered CHECK (entity_type IN ('User', 'Role', 'RoleAssignment', 'PermissionOverride', 'SupportAccessGrant', 'Unit', 'UnitModule', 'GoLiveRecord', 'ModuleParallelRun', 'Setting', 'MasterValue', 'Department', 'UnitDepartment', 'Employee', 'EmployeeUnit', 'Task'));
