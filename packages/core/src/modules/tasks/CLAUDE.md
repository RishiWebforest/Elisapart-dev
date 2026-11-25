# Module: tasks

First slice of 2e (shared services), built on 23 Nov 2026 for a demo and out of roadmap order (`../../../../../../docs/plans/demo-employees-tasks.md`). Screens COM-09, COM-10, COM-11 in a thin form: tasks for people only. The step 2 plan (`docs/plans/shared-services.md`, slice 2e) adds the rest.

## What it owns

`tasks` (unit-owned, row-level security): number, title, description, responsible person, creator, reviewer, due time, state. Columns follow the data model (`02-platform-services.md`, Task) so slice 2e adds columns instead of renaming. A task's history is its audit trail (`recordHistory(tx, 'Task', id)`); there is no table of its own for state changes.

## States

`OPEN` → `IN_PROGRESS` (start) → `COMPLETED` (done); with `reviewRequired`: done → `FOR_REVIEW` → `COMPLETED` (approve) or back to `IN_PROGRESS` with a comment (`returnedAt` set). `OPEN`, `IN_PROGRESS`, `FOR_REVIEW` → `CANCELLED` (reason). `COMPLETED` → `IN_PROGRESS` (reopen, reason). A change of the responsible person sets an open task back to `OPEN`.

## Rules

| Rule | Where | Error |
|---|---|---|
| K-1: visible with `tasks.view` in the task's hotel; scope "own" = responsible person, creator or reviewer | `loadVisible`, `listTasks` (`scopeFilter` with `TASK_RULE`) | `NOT_FOUND` 404 |
| K-2: responsible person and reviewer are internal accounts with a running role that reaches the hotel | `assignableWhere` | `ASSIGNEE_NOT_IN_HOTEL` 422 |
| K-3: each action only from its states | every action after `forChange` | `INVALID_STATE` 409 |
| K-4: the reviewer is never the responsible person (at creation, on reassigning, and when approving: also for someone who manages tasks) | `createTask`, `updateTask`, `reviewTask` | `VALIDATION_ERROR` 400, `OWN_REQUEST_NOT_ALLOWED` 403 |
| K-5: every task gets a process number `<HOTEL>-TSK-<year>-<n>` | `allocateProcessNumber` in `createTask` | – |
| Stale version | `forChange` (row locked first) | `VERSION_CONFLICT` 409 |
| Not this person's action (e.g. the creator presses "done") | `allow` | `RECORD_OUT_OF_SCOPE` 403 |

Who may do what: start and done = the responsible person with `tasks.work`; approve and send back = the reviewer with `tasks.work`; edit, reassign, cancel, reopen = the creator with `tasks.create_assign`; everything = holders of `tasks.manage` (except approving their own work).

## "My tasks"

Tabs at Berlin time: today (open or in progress, due later today), upcoming (due after today or without a date), overdue (the due moment has passed), in progress, for review (mine waiting, and what waits for my review), history (completed and cancelled). `scope=all` lists every task of the hotel the reader may see and is honoured only for holders of `tasks.manage`.

## Due date and time

A task has a due day (`dueOn`, optional when changed, required in the new-task form) and an optional clock time (`dueTime`, HH:mm, Berlin; client feedback of 25 Nov 2026). Both are kept in `dueAt` with `allDay`:

| Entered | `dueAt` | `allDay` | Overdue from |
|---|---|---|---|
| Day only | The end of the day (= start of the next day) | true | Midnight after the day |
| Day and time | That moment | false | That moment |
| Nothing | null | true | Never |

Overdue is derived, never stored: open or in progress, and `dueAt <= now`. A task whose time has passed leaves "today" for "overdue" the same day. A time of 00:00 belongs to the day it is entered for (`allDay` tells it apart from "by the end of the day before"). A time without a day is refused (`VALIDATION_ERROR` 400, field `dueTime`, reason `needs_day`). The history records `dueOn` and `dueTime` as separate fields.

## Not built yet (slice 2e and others)

Department tasks and taking over, recurrence and compliance tasks, templates, checklists, proof files, comments, linked records, subtasks over several hotels, reminders and notifications (nobody is told when a task is given to them), substitutes.

Note for the full plan: the department-head profile (DH) alone does not hold `tasks.create_assign`; a department head who also holds the employee profile does.

## Tests

`packages/core/tests/tasks.test.ts` (16), `apps/web/tests/hr-tasks-routes.test.ts`, `apps/web/e2e/tasks.spec.ts`.
