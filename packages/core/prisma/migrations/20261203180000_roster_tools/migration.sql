-- Build step 5, part 3 (docs/plans/roster.md, decision 11): the tools and the department heads. roster_mass_updates:
-- a copy (a week, departments or chosen people) or a changed model applied to drafts, the one a hotel may undo last
-- (TIME-11); roster_mass_update_items: what each made, changed or skipped, the full audit of mass changes;
-- roster_draft_comments: a department head's comment on the draft of their department, for the roster admins
-- (TIME-04). Two columns on shifts: the copy's conflict mark and the mass change that last wrote the shift. Undo:
-- drop the three tables and the two columns.

-- ── roster_mass_updates ──
CREATE TABLE roster_mass_updates (
  id               uuid           PRIMARY KEY,
  unit_id          uuid           NOT NULL REFERENCES units (id),
  kind             text           NOT NULL CONSTRAINT roster_mass_updates_kind CHECK (kind IN ('COPY_WEEK', 'COPY_DEPARTMENT', 'COPY_EMPLOYEES', 'APPLY_SHIFT_MODEL')),
  source_week_id   uuid           REFERENCES roster_weeks (id),
  target_week_ids  uuid[]         NOT NULL DEFAULT '{}',
  -- The version of each affected week right after the change: undo only while none has moved on (TIME-11).
  week_versions    jsonb          NOT NULL DEFAULT '{}'::jsonb,
  conflict_mode    text           CONSTRAINT roster_mass_updates_mode CHECK (conflict_mode IS NULL OR conflict_mode IN ('SKIP', 'MARK')),
  parameters       jsonb          NOT NULL DEFAULT '{}'::jsonb,
  result_summary   jsonb          NOT NULL DEFAULT '{}'::jsonb,
  created_at       timestamptz(6) NOT NULL DEFAULT now(),
  created_by_id    uuid           NOT NULL REFERENCES users (id),
  undone_at        timestamptz(6),
  undone_by_id     uuid           REFERENCES users (id),
  CONSTRAINT roster_mass_updates_undone CHECK ((undone_at IS NULL) = (undone_by_id IS NULL))
);
CREATE INDEX roster_mass_updates_unit_idx ON roster_mass_updates (unit_id, created_at DESC);
REVOKE DELETE ON roster_mass_updates FROM elisapart_app;

-- ── roster_mass_update_items (append-only) ──
CREATE TABLE roster_mass_update_items (
  id              uuid           PRIMARY KEY,
  unit_id         uuid           NOT NULL REFERENCES units (id),
  mass_update_id  uuid           NOT NULL REFERENCES roster_mass_updates (id),
  shift_key       uuid,
  employee_id     uuid           REFERENCES employees (id),
  shift_date      date,
  operation       text           NOT NULL CONSTRAINT roster_mass_update_items_op CHECK (operation IN ('CREATE', 'UPDATE', 'SKIPPED')),
  before_data     jsonb,
  after_data      jsonb,
  skip_reason     text
);
CREATE INDEX roster_mass_update_items_update_idx ON roster_mass_update_items (mass_update_id);
REVOKE UPDATE, DELETE ON roster_mass_update_items FROM elisapart_app;

-- ── roster_draft_comments ──
CREATE TABLE roster_draft_comments (
  id                   uuid           PRIMARY KEY,
  unit_id              uuid           NOT NULL REFERENCES units (id),
  roster_week_id       uuid           NOT NULL REFERENCES roster_weeks (id),
  unit_department_id   uuid           NOT NULL REFERENCES unit_departments (id),
  draft_for_version_no integer        NOT NULL CONSTRAINT roster_draft_comments_version CHECK (draft_for_version_no >= 1),
  author_id            uuid           NOT NULL REFERENCES users (id),
  body                 text           NOT NULL CONSTRAINT roster_draft_comments_body CHECK (length(body) BETWEEN 1 AND 2000),
  created_at           timestamptz(6) NOT NULL DEFAULT now()
);
CREATE INDEX roster_draft_comments_week_idx ON roster_draft_comments (roster_week_id, unit_department_id, created_at);
REVOKE UPDATE, DELETE ON roster_draft_comments FROM elisapart_app;

-- ── shifts: the copy's mark and the mass change that last wrote it ──
ALTER TABLE shifts ADD COLUMN copy_conflict_mark text CONSTRAINT shifts_copy_conflict_mark CHECK (copy_conflict_mark IS NULL OR copy_conflict_mark IN ('SAME_DAY'));
ALTER TABLE shifts ADD COLUMN last_mass_update_id uuid REFERENCES roster_mass_updates (id);

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['roster_mass_updates', 'roster_mass_update_items', 'roster_draft_comments'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I', t || '_scope', t);
    EXECUTE format('CREATE POLICY %I ON %I USING (app.unit_in_scope(unit_id)) WITH CHECK (app.unit_in_scope(unit_id))', t || '_scope', t);
  END LOOP;
END
$$;
