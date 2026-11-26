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
