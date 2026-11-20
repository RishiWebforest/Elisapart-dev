-- Review 01, F-22 (docs/plans/review-01-fixes.md, M-4; decided 20 Nov 2026).
-- The three logs are append-only: the app role may only insert and read, and triggers refuse UPDATE
-- and DELETE for every role. TRUNCATE was still open to the owner role (the one that runs
-- migrations). A statement trigger refuses it on the three log tables.
-- Not covered: TRUNCATE of a single monthly partition by the owner; the owner role is used by
-- migrations only, and none may empty a log.
-- Undo: drop the three triggers and app.refuse_truncate().

CREATE OR REPLACE FUNCTION app.refuse_truncate() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'APPEND_ONLY: %.% cannot be emptied', TG_TABLE_SCHEMA, TG_TABLE_NAME USING ERRCODE = 'insufficient_privilege';
END
$$;

CREATE TRIGGER entries_not_emptied BEFORE TRUNCATE ON audit.entries
  FOR EACH STATEMENT EXECUTE FUNCTION app.refuse_truncate();
CREATE TRIGGER sensitive_access_not_emptied BEFORE TRUNCATE ON audit.sensitive_access
  FOR EACH STATEMENT EXECUTE FUNCTION app.refuse_truncate();
CREATE TRIGGER security_events_not_emptied BEFORE TRUNCATE ON audit.security_events
  FOR EACH STATEMENT EXECUTE FUNCTION app.refuse_truncate();
