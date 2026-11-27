-- Templates (slice 2e; PLAT-64): the rules on the template tables that hold whatever the service does.

-- A version is what tasks and checklists were made from: it never changes (PLAT-64, "not retroactive").
CREATE OR REPLACE FUNCTION app.template_versions_append_only() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'TEMPLATE_VERSION_LOCKED: a template version cannot be changed or removed' USING ERRCODE = 'check_violation';
END
$$;
DROP TRIGGER IF EXISTS template_versions_append_only ON template_versions;
CREATE TRIGGER template_versions_append_only BEFORE UPDATE OR DELETE ON template_versions
  FOR EACH ROW EXECUTE FUNCTION app.template_versions_append_only();

-- Everyone reads the central templates and those of their hotels; a central template is written at
-- group level only, a hotel's own in that hotel (as master data).
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['templates', 'template_versions'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I', t || '_read', t);
    EXECUTE format('CREATE POLICY %I ON %I FOR SELECT USING (unit_id IS NULL OR app.unit_in_scope(unit_id))', t || '_read', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I', t || '_insert', t);
    EXECUTE format('CREATE POLICY %I ON %I FOR INSERT WITH CHECK (CASE WHEN unit_id IS NULL THEN app.group_level() ELSE app.unit_in_scope(unit_id) END)', t || '_insert', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I', t || '_update', t);
    EXECUTE format('CREATE POLICY %I ON %I FOR UPDATE USING (CASE WHEN unit_id IS NULL THEN app.group_level() ELSE app.unit_in_scope(unit_id) END) WITH CHECK (CASE WHEN unit_id IS NULL THEN app.group_level() ELSE app.unit_in_scope(unit_id) END)', t || '_update', t);
  END LOOP;
END
$$;
