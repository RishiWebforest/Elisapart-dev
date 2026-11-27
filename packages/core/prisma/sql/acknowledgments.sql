-- Read and understood (slice 2d; HR-09 service part): the rules on the acknowledgments table that hold
-- whatever the service does. Only the person themselves confirms (app.user_id); nobody writes a row as
-- confirmed; a confirmed row never changes; who, what and which version never change.
CREATE OR REPLACE FUNCTION app.acknowledgments_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  me text := nullif(current_setting('app.user_id', true), '');
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'PENDING' THEN
      RAISE EXCEPTION 'ACKNOWLEDGMENT_LOCKED: a request starts open' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.status = 'ACKNOWLEDGED' THEN
    RAISE EXCEPTION 'ACKNOWLEDGMENT_LOCKED: a confirmation never changes' USING ERRCODE = 'check_violation';
  END IF;
  IF (NEW.id, NEW.unit_id, NEW.entity_type, NEW.entity_id, NEW.entity_version, NEW.user_id, NEW.requested_by_id, NEW.requested_at)
     IS DISTINCT FROM
     (OLD.id, OLD.unit_id, OLD.entity_type, OLD.entity_id, OLD.entity_version, OLD.user_id, OLD.requested_by_id, OLD.requested_at) THEN
    RAISE EXCEPTION 'ACKNOWLEDGMENT_LOCKED: who is asked about what cannot change' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status = 'ACKNOWLEDGED' AND (me IS NULL OR me <> OLD.user_id::text) THEN
    RAISE EXCEPTION 'ACKNOWLEDGMENT_NOT_PERSON: only the person themselves confirms' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
DROP TRIGGER IF EXISTS acknowledgments_guard ON acknowledgments;
CREATE TRIGGER acknowledgments_guard BEFORE INSERT OR UPDATE ON acknowledgments FOR EACH ROW EXECUTE FUNCTION app.acknowledgments_guard();

-- A hotel table: row-level security on the hotel, forced (AGENT.md §5).
ALTER TABLE acknowledgments ENABLE ROW LEVEL SECURITY;
ALTER TABLE acknowledgments FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS acknowledgments_scope ON acknowledgments;
CREATE POLICY acknowledgments_scope ON acknowledgments USING (app.unit_in_scope(unit_id)) WITH CHECK (app.unit_in_scope(unit_id));

-- An export belongs to the person who asked for it (the function of slice 2b).
ALTER TABLE export_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE export_jobs FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS export_jobs_person ON export_jobs;
CREATE POLICY export_jobs_person ON export_jobs USING (app.is_me(requested_by_id)) WITH CHECK (app.is_me(requested_by_id));
