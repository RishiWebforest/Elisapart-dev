-- Comments (slice 2d; PLAT-27 to PLAT-30): the rules on the comment tables that hold whatever the
-- service does.

-- A comment's text changes only while its edit window runs, only by its author, never once withdrawn;
-- each change keeps the text before it (comment_revisions). "Withdrawn" cannot be undone. Who wrote it,
-- on what, in which layer and until when it may be edited never change (PLAT-29).
CREATE OR REPLACE FUNCTION app.comments_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  me text := nullif(current_setting('app.user_id', true), '');
BEGIN
  IF (NEW.id, NEW.unit_id, NEW.entity_type, NEW.entity_id, NEW.author_user_id, NEW.author_role_label, NEW.layer,
      NEW.corrects_comment_id, NEW.editable_until, NEW.created_at)
     IS DISTINCT FROM
     (OLD.id, OLD.unit_id, OLD.entity_type, OLD.entity_id, OLD.author_user_id, OLD.author_role_label, OLD.layer,
      OLD.corrects_comment_id, OLD.editable_until, OLD.created_at) THEN
    RAISE EXCEPTION 'COMMENT_LOCKED: who wrote a comment, on what and when cannot change' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.withdrawn_at IS NOT NULL AND (NEW.withdrawn_at, NEW.withdrawn_by_id, NEW.withdraw_reason)
     IS DISTINCT FROM (OLD.withdrawn_at, OLD.withdrawn_by_id, OLD.withdraw_reason) THEN
    RAISE EXCEPTION 'COMMENT_WITHDRAWN: a withdrawal cannot be undone or changed' USING ERRCODE = 'check_violation';
  END IF;
  IF (NEW.body, NEW.category) IS DISTINCT FROM (OLD.body, OLD.category) THEN
    IF OLD.withdrawn_at IS NOT NULL THEN
      RAISE EXCEPTION 'COMMENT_WITHDRAWN: a withdrawn comment cannot be edited' USING ERRCODE = 'check_violation';
    END IF;
    IF now() >= OLD.editable_until THEN
      RAISE EXCEPTION 'COMMENT_EDIT_WINDOW: the edit window of this comment has passed' USING ERRCODE = 'check_violation';
    END IF;
    IF me IS NULL OR me <> OLD.author_user_id::text THEN
      RAISE EXCEPTION 'COMMENT_NOT_AUTHOR: only the author edits a comment' USING ERRCODE = 'check_violation';
    END IF;
    INSERT INTO comment_revisions (id, unit_id, comment_id, revision_no, body, category, replaced_by_id)
    VALUES (gen_random_uuid(), OLD.unit_id, OLD.id,
            (SELECT coalesce(max(revision_no), 0) + 1 FROM comment_revisions WHERE comment_id = OLD.id),
            OLD.body, OLD.category, OLD.author_user_id);
  END IF;
  RETURN NEW;
END
$$;
DROP TRIGGER IF EXISTS comments_guard ON comments;
CREATE TRIGGER comments_guard BEFORE UPDATE ON comments FOR EACH ROW EXECUTE FUNCTION app.comments_guard();

-- Hotel tables: row-level security on the hotel, forced (AGENT.md §5).
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['comments', 'comment_revisions', 'comment_mentions'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I', t || '_scope', t);
    EXECUTE format('CREATE POLICY %I ON %I USING (app.unit_in_scope(unit_id)) WITH CHECK (app.unit_in_scope(unit_id))', t || '_scope', t);
  END LOOP;
END
$$;
