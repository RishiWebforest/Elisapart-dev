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
| K-2: responsible person and reviewer are internal accounts with a running role that reaches the hotel **and** the rights to see and work their own tasks there (`tasks.view` and `tasks.work`, reach "all" or "own"). Checked at creation and on reassigning; the people list offers nobody else. The person's grants are read with `grantsOfAccount` **before** the transaction (never inside one: it uses a connection of its own) | `assignableWhere`, `worksTasks` | `ASSIGNEE_NOT_IN_HOTEL` 422 |
| K-3: each action only from its states | every action after `forChange` | `INVALID_STATE` 409 |
| K-4: the reviewer is never the responsible person (at creation, on reassigning, and when approving: also for someone who manages tasks). Nobody approves a task they pressed "done" on: `completedById` holds who pressed it from handing in on (`doneBy` in the detail); approving keeps it, sending back, reopening and cancelling clear it | `createTask`, `updateTask`, `completeTask`, `reviewTask` | `VALIDATION_ERROR` 400, `OWN_REQUEST_NOT_ALLOWED` 403 |
| K-6: a change request changes only the fields it sends; `null` removes, a field left out stays. A due time goes with its day | `updateTask` | – |
| K-5: every task gets a process number `<HOTEL>-TSK-<year>-<n>` | `allocateProcessNumber` in `createTask` | – |
| Stale version | `forChange` (row locked first) | `VERSION_CONFLICT` 409 |
| Not this person's action (e.g. the creator presses "done") | `allow` | `RECORD_OUT_OF_SCOPE` 403 |

Who may do what: start and done = the responsible person with `tasks.work`; approve and send back = the reviewer with `tasks.work`; edit, reassign, cancel, reopen = the creator with `tasks.create_assign`; everything = holders of `tasks.manage` (except approving their own work).

## "My tasks"

Tabs at Berlin time: today (open or in progress, due later today), upcoming (due after today or without a date), overdue (the due moment has passed), in progress, for review (mine waiting, and what waits for my review), history (completed and cancelled). `scope=all` lists every task of the hotel the reader may see and is honoured only for holders of `tasks.manage`.

## Order and pages

`listTasks` takes `sort` from `TASK_SORTS` (`due`, `title`, `created`, `updated`; `-` in front for descending). Without a choice: by due time, tasks without a day last; the history by last change, newest first. A page beyond the last is answered with the last (rules LS-1, LS-2). An id that is not one is "not found" before any query.

## Picking the responsible person

`listAssignees(ctx, unitId, { q, cursor, limit })` answers a part of the people with `nextCursor` (rule PK-1, picker COM-30). The candidates come from the database in the order of their names; K-2 is judged per person afterwards, so a part is filled from as many batches as it needs (a bounded number per request; "more" goes on). The reviewer is picked from the same list without the responsible person.

## Due date and time

A task has a due day (`dueOn`, optional when changed, required in the new-task form) and an optional clock time (`dueTime`, HH:mm, Berlin; client feedback of 25 Nov 2026). Both are kept in `dueAt` with `allDay`:

| Entered | `dueAt` | `allDay` | Overdue from |
|---|---|---|---|
| Day only | The end of the day (= start of the next day) | true | Midnight after the day |
| Day and time | That moment | false | That moment |
| Nothing | null | true | Never |

A clock time that does not exist on its day (02:00 to 02:59 on the night the clocks go forward) is refused: `VALIDATION_ERROR` 400, field `dueTime`, reason `no_such_time` (rule DT-1, slice 2a; review 03 F-08). A time in the hour that comes twice in autumn is accepted; one of its two moments is stored.

Overdue is derived, never stored: open or in progress, and `dueAt <= now`. A task whose time has passed leaves "today" for "overdue" the same day. A time of 00:00 belongs to the day it is entered for (`allDay` tells it apart from "by the end of the day before"). A time without a day is refused (`VALIDATION_ERROR` 400, field `dueTime`, reason `needs_day`). The history records `dueOn` and `dueTime` as separate fields.

## Not built yet (slice 2e and others)

Department tasks and taking over, recurrence and compliance tasks, templates, checklists, proof files, comments, linked records, subtasks over several hotels, substitutes.

## Messages and reminders (slice 2b)

The responsible person is told when a task is given to them, returned, cancelled or reopened, and the reviewer when it is handed in (`tell`, events in `platform/notifications/events.ts`). Reminders (`task-reminders.ts`, rule RM-2): one at the due moment, or on the due day at `reminder.task.allDayAt` for a task without a time, and one `reminder.task.overdueHours` later; never more. `planTaskReminders` runs on create, a new due date or person, a return from review and reopen; `endTaskReminders` on done, handed in and cancel. When a reminder fires, `TASK_REMINDERS.check` sends it only if the task is still open, still due then and still that person's. `due.ts` holds how a due moment reads (`dueOf`, `dueText`).

Decided 26 Nov 2026 (fix plan for review 03, decision 1): a department head is always also an employee. The department-head profile (DH) is an addition to the employee profile: alone it gives no task rights that count yet (its reach is "the department", empty until step 3) and no `tasks.create_assign`, so an account with DH alone is not offered as responsible. From step 3 the portal keeps the two profiles together.

Confirmed as built on 26 Nov 2026: "done" is accepted straight from "open"; a task waiting for review can be cancelled.

## Tests

`packages/core/tests/tasks.test.ts` (18), `packages/core/tests/review-03-tasks.test.ts` (31), `packages/core/tests/reminders.test.ts`, `apps/web/tests/hr-tasks-routes.test.ts`, `apps/web/tests/review-03-routes.test.ts`, `apps/web/e2e/tasks.spec.ts`.
