-- First slice of tasks (docs/plans/demo-employees-tasks.md, part 2; approved 23 Nov 2026).
-- One table, unit-owned. A task's history is its audit trail. Department tasks, recurrence,
-- checklists and proof files come with slice 2e and add columns.
-- Undo: drop the table and the two enums.

CREATE TYPE task_kind AS ENUM ('ONE_OFF', 'RECURRING', 'CHECKLIST', 'COMPLIANCE');
CREATE TYPE task_status AS ENUM ('OPEN', 'IN_PROGRESS', 'FOR_REVIEW', 'COMPLETED', 'CANCELLED');

CREATE TABLE tasks (
  id               uuid           PRIMARY KEY,
  unit_id          uuid           NOT NULL REFERENCES units (id),
  number           text           NOT NULL,
  title            text           NOT NULL,
  description      text,
  kind             task_kind      NOT NULL DEFAULT 'ONE_OFF',
  source_type      text           NOT NULL DEFAULT 'manual',
  assignee_user_id uuid           NOT NULL REFERENCES users (id),
  due_at           timestamptz(6),
  all_day          boolean        NOT NULL DEFAULT true,
  review_required  boolean        NOT NULL DEFAULT false,
  reviewer_user_id uuid           REFERENCES users (id),
  status           task_status    NOT NULL DEFAULT 'OPEN',
  returned_at      timestamptz(6),
  completed_at     timestamptz(6),
  completed_by_id  uuid           REFERENCES users (id),
  cancel_reason    text,
  created_at       timestamptz(6) NOT NULL DEFAULT now(),
  created_by_id    uuid           NOT NULL REFERENCES users (id),
  updated_at       timestamptz(6) NOT NULL DEFAULT now(),
  updated_by_id    uuid           REFERENCES users (id),
  version          integer        NOT NULL DEFAULT 1,
  CONSTRAINT tasks_title_filled CHECK (btrim(title) <> ''),
  CONSTRAINT tasks_completed CHECK ((status = 'COMPLETED') = (completed_at IS NOT NULL)),
  CONSTRAINT tasks_cancelled CHECK ((status = 'CANCELLED') <= (cancel_reason IS NOT NULL)),
  CONSTRAINT tasks_reviewer CHECK (NOT review_required OR reviewer_user_id IS NOT NULL),
  CONSTRAINT tasks_for_review CHECK (status <> 'FOR_REVIEW' OR review_required)
);
CREATE UNIQUE INDEX tasks_unit_number_key ON tasks (unit_id, number);
CREATE INDEX tasks_unit_status_due_idx ON tasks (unit_id, status, due_at);
CREATE INDEX tasks_assignee_status_idx ON tasks (assignee_user_id, status);

ALTER TABLE tasks ENABLE ROW LEVEL SECURITY;
ALTER TABLE tasks FORCE ROW LEVEL SECURITY;
CREATE POLICY tasks_scope ON tasks USING (app.unit_in_scope(unit_id)) WITH CHECK (app.unit_in_scope(unit_id));
