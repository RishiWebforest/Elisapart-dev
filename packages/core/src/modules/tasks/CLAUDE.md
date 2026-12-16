# Module: tasks

First slice of 2e (shared services), built on 23 Nov 2026 for a demo and out of roadmap order (`../../../../../../docs/plans/demo-employees-tasks.md`). Screens COM-09, COM-10, COM-11 in a thin form: tasks for people only. Slice 2e part 2 (27 Nov 2026, `../../../../../../docs/plans/shared-services-2e.md`) adds tasks from templates, proof, checklists (COM-12), compliance reminders, recurring series and "given by me". Flow: `docs/flows/11-tasks-and-approvals.md`.

## What it owns

`tasks` (unit-owned, row-level security): number, title, description, responsible person, creator, reviewer, due time, state; since 2e also `kind` (ONE_OFF, RECURRING, CHECKLIST, COMPLIANCE), the template and its version, the series and its day (`occurrence_on`, unique per series), `proof_required`, `compliance`, the source record (for later modules). `task_series` (a recurring task, `series.service.ts`), `checklist_runs` and `checklist_items` (`checklist.service.ts`), all unit-owned with row-level security (`prisma/sql/tasks-2e.sql`). Columns follow the data model (`02-platform-services.md`, Task) so slice 2e adds columns instead of renaming. A task's history is its audit trail (`recordHistory(tx, 'Task', id)`); there is no table of its own for state changes.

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

A clock time that does not exist on its day (02:00 to 02:59 on the night the clocks go forward) is refused: `VALIDATION_ERROR` 400, field `dueTime`, reason `no_such_time` (rule DT-1, slice 2a; review 03 F-08). A time in the hour that comes twice in autumn is accepted; its first moment (summer time) is stored (`berlinDayTime`, since review 09 fixes, part 3).

Overdue is derived, never stored: open or in progress, and `dueAt <= now`. A task whose time has passed leaves "today" for "overdue" the same day. A time of 00:00 belongs to the day it is entered for (`allDay` tells it apart from "by the end of the day before"). A time without a day is refused (`VALIDATION_ERROR` 400, field `dueTime`, reason `needs_day`). The history records `dueOn` and `dueTime` as separate fields.

## One way to make a task

`insertTask(tx, maker, data)` writes a task with its number, its checklist (copied from the template version), its history entry, the message to the responsible person and its reminders. `createTask` ("New task") and the series (`series.service.ts`) both use it, so an occurrence is made exactly like a task by hand. The caller checks the rights and the people (K-2) first.

## Templates, proof, compliance (slice 2e)

| Rule | Where | Error |
|---|---|---|
| TK-1: a template usable in the hotel (central or the hotel's own, active); a locked one decides description, review, proof and compliance (what was sent is ignored), an adjustable one fills them in unless sent. Title, person and due date stay the creator's | `templateFor`, `fromTemplate` | `VALIDATION_ERROR` 400, field `templateId`, reason `not_usable` |
| TK-2: "proof required": done (or handed in) needs at least one file on the task (`Task` / `attachment`); the detail says `proofMissing` | `completeTask` | `PROOF_REQUIRED` 422 |
| TK-3: a checklist task: done needs every item answered; the details list the open positions | `completeTask` | `CHECKLIST_INCOMPLETE` 422 |
| TK-4: a compliance task also gets the standard reminders before its day (`reminder.standard.offsetsDays` without 0, at `reminder.standard.at`; event `tasks.task.due-soon`, purpose `ahead`) | `planTaskReminders` | – |
| TK-5: every row and the detail carry `kind` and the template | `rowOf` | – |
| TK-6: `scope=given`: tasks I created for someone else, by the same tabs | `listTasks` | – |

The detail also says who cancelled the task, and who reopened it and why (from the history; row 16 of the plan). `GET /task-templates` (`taskTemplates`) is what "New task" offers; `tasksManagedIn(ctx)` tells the page where a task may repeat.

## Checklists (COM-12)

| Rule | Where | Error |
|---|---|---|
| CL-1: one run per checklist task, its items copied from the template version when the task is made | `insertTask` | – |
| CL-2: the responsible person (or who manages tasks) answers while the task is open or in progress; each answer is saved at once; the first one starts the task. The task row is held, so "done" and the last answer, or two answers at once, follow one another | `answerItem` | `RECORD_OUT_OF_SCOPE` 403, `VERSION_CONFLICT` 409 |
| CL-3: check and text are done or open; pass/fail and number also failed; a failed item needs a comment; a number needs its value; a text its answer | `checkAnswer` | `VALIDATION_ERROR` 400 |
| CL-4: a photo-required item needs a photo first (file place `ChecklistItem` / `photo`, added by the responsible person while the items may be answered) | `answerItem`, `checklistItemForFiles` | `PHOTO_REQUIRED` 422 |
| CL-5: who made the task is told of a failed item once per item (`tasks.checklist.failed`, dedupe key per item) | `answerItem` | – |
| CL-6: locked while for review or closed, also in the database (trigger `app.checklist_items_guard`, `CHECKLIST_LOCKED`) | `answerItem`, trigger | `INVALID_STATE` 409 |

## Recurring tasks

| Rule | Where | Error |
|---|---|---|
| RC-1: every N days; every N weeks on weekdays; every N months on a day (a day the month lacks is its last; -1 the last); every year on a date (29 February: 28th in other years); first due day, optional last day and due time. A due time between 02:00 and 02:59 is refused for a series (it would not exist on the day the clocks go forward) | `recurrence.ts`, `checkSeries` | `VALIDATION_ERROR` 400 (`recurrence.<part>`) |
| RC-2: the first occurrence at once, with the others due within `tasks.recurrence.leadDays` (7); then the hourly job `tasks.recurring` (`runRecurringTasks`), each series in its own transaction holding its row; unique per series and day. Only the first occurrence is announced to the responsible person; the next ones come with their reminders | `createSeries`, `makeOccurrences` | – |
| RC-3: a missed occurrence stays overdue; the next one still comes | – | – |
| RC-4: a change applies to the occurrences not yet made (from the day after the last one made); ending makes no more | `updateSeries`, `endSeries` | `VERSION_CONFLICT`, `INVALID_STATE` 409 |
| RC-5: made and changed with `tasks.manage` in the hotel; seen by who may see its tasks (all in the hotel, or own as responsible, creator or reviewer) | `createSeries`, `getSeries` | `PERMISSION_DENIED` 403, `NOT_FOUND` 404 |

An occurrence uses the template version the series was made with. When the responsible person no longer reaches the hotel (K-2), the job makes no occurrence for that series and logs it; the series waits until it is changed.

## Archive (slice 2f)

`archived_at` is set by `move` when a task becomes `COMPLETED` or `CANCELLED` and cleared on any other move (reopen). "History" shows closed tasks of the last `tasks.history.days` (30); all closed tasks are in the Archive (`platform/search/archive.service.ts`) and in search. Every audited change of a task queues its search row (`platform/search`).

## Not built yet

Department tasks and taking over (step 3), linked records (later modules), subtasks over several hotels (D-12), substitutes (step 3).

## Messages and reminders (slice 2b)

The responsible person is told when a task is given to them, returned, cancelled or reopened, and the reviewer when it is handed in (`tell`, events in `platform/notifications/events.ts`). Reminders (`task-reminders.ts`, rule RM-2): one at the due moment, or on the due day at `reminder.task.allDayAt` for a task without a time, and one `reminder.task.overdueHours` later; never more. `planTaskReminders` runs on create, a new due date or person, a return from review and reopen; `endTaskReminders` on done, handed in and cancel. When a reminder fires, `TASK_REMINDERS.check` sends it only if the task is still open, still due then and still that person's. `due.ts` holds how a due moment reads (`dueOf`, `dueText`).

Decided 26 Nov 2026 (fix plan for review 03, decision 1): a department head is always also an employee. The department-head profile (DH) is an addition to the employee profile: alone it gives no task rights that count yet (its reach is "the department", empty until step 3) and no `tasks.create_assign`, so an account with DH alone is not offered as responsible. From step 3 the portal keeps the two profiles together.

Confirmed as built on 26 Nov 2026: "done" is accepted straight from "open"; a task waiting for review can be cancelled.

## Tests

`packages/core/tests/tasks.test.ts` (18), `packages/core/tests/review-03-tasks.test.ts` (31), `packages/core/tests/tasks-2e.test.ts` (templates, proof, checklists, compliance, given by me, series), `packages/core/tests/unit/recurrence.test.ts` (the calendar rule), `packages/core/tests/reminders.test.ts`, `apps/web/tests/hr-tasks-routes.test.ts`, `apps/web/tests/review-03-routes.test.ts`, `apps/web/tests/tasks-2e-routes.test.ts`, `apps/web/e2e/tasks.spec.ts`, `apps/web/e2e/tasks-2e.spec.ts`.

## After review 04 (1 Dec 2026; fix plan `docs/plans/review-04-fixes.md`, part 2)

| Rule | Where | Error |
|---|---|---|
| K-7: a file cannot be removed from a task that asks for proof once the task is handed in (waiting for review, completed, cancelled), by anybody; the same for the photo a checklist item asks for. "Send back" and "Reopen" make it removable again. Approving checks the proof and the photos again (a virus may have taken one) | `taskForFiles` and `checklistItemForFiles` (`fixed`), `removeFromRecord`, `reviewTask`, `missingPhotos` | `INVALID_STATE` 409; `PROOF_REQUIRED`, `PHOTO_REQUIRED` 422 |
| K-8: a compliance task is cancelled only by who manages tasks, and only with a reason | `cancelTask`, `may.cancel` | `PERMISSION_DENIED` 403, `REASON_REQUIRED` 422 |
| RC-6: the first day of a series is today or later | `createSeries` | `VALIDATION_ERROR` (`startsOn`, `in_past`) |
| RC-7 (refines RC-3): of the days a series missed (it waited, or the job was down), only the latest one is made, once; the earlier ones are skipped and the series' history says how many (`skippedDays`) | `makeOccurrences` | – |
| RC-8: the hourly job asks what "New task" asks: the responsible person and the reviewer can work tasks in the hotel, the template is active. Otherwise the series waits and who manages tasks in the hotel is told once per waiting day and reason (`tasks.series.waiting`). A series that fails is kept as an error and does not stop the others (`failed` in the job's summary) | `runRecurringTasks`, `whyWaiting` | – |
| CL-7: who may answer a checklist item (the responsible person, or who manages the task) may add its photo | `checklistItemForFiles` | – |

- `TaskDetail.may.manage`: manages the task in every state (the record's access answer uses it for comments, CM-9). `may.series`: may open the series the task comes from; the screen offers "Series" only then.
- The Tasks module can never be switched off (`NEVER_OFF_MODULES`), so the job has nothing to check there (review 04, F-19: does not apply).
- X-19: a series sent twice at once is one series; another hotel's id answers "not found".

## Review 05 fixes (1 Dec 2026)

- F-27 (K-7): a photo an answered checklist item asked for is not taken off (`fixed`; `guardPhotoRemoval`), and the last proof of a handed-in task stays (`guardProofRemoval`). Both run when the file leaves the record (the place's `onUnlinked`) and hold the task's row, as "done" does, so a removal and "done" at the same moment follow one another. A removal by the system (a virus) goes through; approving checks again.
- F-11: taking over a task in a representation refuses its reviewer and moves the reminders (`modules/hr`). F-36: a task the reader stands in for, or one taken over while they were away, opens through `readsTaskThroughRepresentation`.
- F-38: proof on a cancelled task can be removed (it stays on a task handed in or done); a recurring series sent again after midnight answers the series it made (the same id is looked at before the first day).
