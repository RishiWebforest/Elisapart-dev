-- Recurring tasks and checklists (slice 2e part 2): the rules that hold whatever the service does.

-- CL-6: an item is answered while its task is open or in progress; with the reviewer, completed or
-- cancelled it cannot change. What the item asks (copied from the template version) never changes.
CREATE OR REPLACE FUNCTION app.checklist_items_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  state text;
BEGIN
  IF (NEW.id, NEW.unit_id, NEW.run_id, NEW.position, NEW.label, NEW.kind, NEW.photo_required, NEW.target)
     IS DISTINCT FROM
     (OLD.id, OLD.unit_id, OLD.run_id, OLD.position, OLD.label, OLD.kind, OLD.photo_required, OLD.target) THEN
    RAISE EXCEPTION 'CHECKLIST_LOCKED: what a checklist item asks cannot change' USING ERRCODE = 'check_violation';
  END IF;
  SELECT t.status::text INTO state FROM checklist_runs r JOIN tasks t ON t.id = r.task_id WHERE r.id = OLD.run_id;
  IF state NOT IN ('OPEN', 'IN_PROGRESS') THEN
    RAISE EXCEPTION 'CHECKLIST_LOCKED: the checklist of a task that is with the reviewer or closed cannot change' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
DROP TRIGGER IF EXISTS checklist_items_guard ON checklist_items;
CREATE TRIGGER checklist_items_guard BEFORE UPDATE ON checklist_items FOR EACH ROW EXECUTE FUNCTION app.checklist_items_guard();

-- Hotel tables: row-level security on the hotel, forced (AGENT.md §5).
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['task_series', 'checklist_runs', 'checklist_items'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I', t || '_scope', t);
    EXECUTE format('CREATE POLICY %I ON %I USING (app.unit_in_scope(unit_id)) WITH CHECK (app.unit_in_scope(unit_id))', t || '_scope', t);
  END LOOP;
END
$$;
