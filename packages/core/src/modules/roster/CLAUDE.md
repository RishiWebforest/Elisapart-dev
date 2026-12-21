# Module: roster (shift models and the roster week)

Build step 5, plan `../../../../../../docs/plans/roster.md` (approved 2 Dec 2026), flow `../../../../../../docs/flows/` (flow 01 once part 2 is built). Three parts: **part 1 built** (shift models, the draft week, ADM-05, ADM-02 draft, ADM-03); **part 2 built** (publication and confirmation, ADM-04, ADM-06, EMP-02, EMP-03, Home); **part 3 built** (tools, print, department heads: ADM-02 tools, ADM-05 apply, DH-01, DH-02). The step is complete.

The module is switchable: a hotel uses it once its stage is pilot or live (`moduleAvailability`); tests switch it on with `moduleLive(unitId, ['roster', 'time'], by)`.

## What it owns

| Table | Belongs to | Notes |
|---|---|---|
| `shift_models` | The place of its master value (central or a hotel's), side table of the list `shift-model`, key `value_id` (as `working_time_models`) | `start_time`, `end_time` (text `HH:MM`), `ends_next_day`, `colour` (one of `SHIFT_COLOURS`), `default_unit_department_id` (hotel values only), `parameters` (named texts, decision 9). No row: the model has no times yet and cannot be chosen. The app role cannot delete |
| `roster_weeks` | A hotel (row-level security) | `week_start` a Monday (check); unique per hotel and week; made by the first shift (`INSERT … ON CONFLICT`); `version` counts every draft change; `latest_version_no` (0 until part 2 publishes), `has_unpublished_changes` (only after a publication). The app role cannot delete |
| `shifts` | A hotel (row-level security) | One draft shift. `shift_key` (stable across versions, part 2), the day within the week (trigger `app.shift_in_week`, `SHIFT_NOT_IN_WEEK`), times, `planned_minutes`, the model as source and its name copied, department, area (`location_id`, an AREA of step 4) or `location_text`, `is_home_office`, `internal_note`. Deleted for real while a draft |

The master list `shift-model` (`platform/masterdata/lists.ts`, GENERIC, local values allowed, not reviewed). A hotel's own model counts as a central model (MD-3: `central_mapping_id` required). Three starter models are seeded once (`STARTER_SHIFT_MODELS` in `platform/files/catalogue.ts`, by `rights/seed.ts`): Früh 06:30–14:30, Spät 14:00–22:00, Housekeeping 08:00–16:00. They are central values: a hotel adds its own beside them, it does not change them (the plan's decision 9 said each hotel changes them; review 08, section 8).

## Services

- `shift-models.service.ts`: `listShiftModels(ctx, unitId)` (ADM-05; `roster.shift_models_manage` or `roster.edit` read), `setShiftModelValues(ctx, valueId, values & {version})` (first times with version 0), `shiftModelsFor(tx, unitId, {usable, inactive})`, `checkTimes`, `minutesOf`.
- `week.service.ts`: `rosterWeek(ctx, unitId, weekStart, {departmentId})` (ADM-02), `saveShift(ctx, id, input)` (create without `version`, change with it), `removeShift(ctx, id, {version})`, `rosterWeekAccess` (registry), `mondayOf`, `isoWeekOf`.
- Routes (`apps/web/app/api/v1/admin/`): `roster/weeks` (GET), `roster/shifts/:id` (PUT), `roster/shifts/:id/remove` (POST), `shift-models` (GET), `shift-models/:id` (PUT). A hotel's new model is made through `master-values/:id` (PUT, with `centralMappingId`), then its times through `shift-models/:id`.
- Screens: `apps/web/app/(app)/admin/roster/` (ADM-02 with the ADM-03 drawer) and `admin/roster/shift-models/` (ADM-05); the tabs in `components/roster/roster-tabs.tsx`. Menu entries `roster-admin` and `shift-models` (hidden, a tab) in `PAGES` and in `components/app-shell.tsx`.

## Rules (part 1)

| Rule | Where | Error |
|---|---|---|
| R-1: draft shifts with `roster.edit` in the hotel; a hotel's model values with `roster.shift_models_manage` there; central values with `admin.master_data_central` | services | `PERMISSION_DENIED` 403 |
| R-2: the draft is read with `roster.view_draft`; with the DEPARTMENT scope only the departments the reader heads today (`departmentScopeOf` in `scope.ts`, review 08 F-03; a former head who kept the profiles reads none), and without internal notes (review 08 F-02). Another hotel's week answers `UNIT_OUT_OF_SCOPE` (rule R-19 of the platform for a list of another hotel); an unknown hotel answers 403 too, since the rights check refuses first (review 08, section 8) | `rosterWeek` | 403, 404 |
| R-3: a shift is for a person with an assignment in the hotel covering the day; the grid offers only those days | `saveShift` | `VALIDATION_ERROR` `employeeId.not_in_hotel` 400 |
| R-4: several shifts a day and overlaps are allowed; an end at or before the start needs "ends the next day"; at most 24 hours | `checkTimes` | `VALIDATION_ERROR` `endTime.before_start` / `too_long` 400 |
| R-5: a home-office shift needs `time.clock_home_office` for the person in the hotel (decision 6) | `saveShift` | `VALIDATION_ERROR` `isHomeOffice.not_authorised` 400 |
| R-6: a week runs Monday to Sunday; a week that has ended is read only | `saveShift`, `removeShift` | `VALIDATION_ERROR` `weekStart.not_monday` 400; `INVALID_STATE` 409 |
| R-7: a change or removal carries the shift's version and takes the week's lock (`FOR UPDATE` on `roster_weeks`); the same id twice is one shift (X-19, `sameIdAgain` for the race) | `saveShift`, `removeShift` | `VERSION_CONFLICT` 409 |
| A model without times, or out of use, is not chosen for a shift | `assertValueUsable`, `saveShift` | `VALIDATION_ERROR` `shiftModelValueId.no_values` 400 |
| A department or area of another hotel is refused | `saveShift` | `VALIDATION_ERROR` `unitDepartmentId.not_in_hotel`, `locationId.not_in_hotel` 400 |

## History

Every draft change of a shift's person, day, times or model in the drawer, and every removal, writes one line to the week's history (record type `RosterWeek`, field `shift`): who, which day, times and model; never the internal note. A change of department, area, place or note alone writes none (review 08, F-17; a known issue). The tools write one summary line per week they touch, not a line per shift (review 09, section 8): a copy `copied` (the source week and "made / skipped"), an applied model `modelApplied` (the model and its times), an undo `massChangeUndone` (action `RESTORE`); what each changed shift was is kept in `roster_mass_update_items`. A leaver's removal writes one `DELETE` line per week with its reason. The publication writes one line per week (action `SEND`: the version, the confirmations asked, the deadline rule). A model's changes go to its master value's history (`MasterValue`, fields `shiftTimes`, `colour`, `defaultDepartment`, `parameters`): there is no record type `ShiftModel` (a difference from the plan).

## Tests

`tests/roster-draft.test.ts` (rules R-1 to R-7, readers of two hotels, the department scope, the same id twice), a `RosterWeek` row in `tests/rule-reads.test.ts`, `apps/web/tests/roster-routes.test.ts` (9), `apps/web/e2e/roster.spec.ts` (2 flows).

## Pitfalls

- `has_unpublished_changes` is set only once a version exists; before the first publication the whole week is the draft (the screen shows "Entwurf" from the shift count).
- The shift's version, not the week's, guards a change (the plan named the week's); the week's version still counts every change for part 2.
- The home-office check reads the person's rights before the transaction (`grantsOfAccount`), as rights are read everywhere.
- Not built in this step: requested days off and absences on the grid (step 7); a confirmation queued while offline. Holidays came with step 6 part 4 (below).

## Part 2: publication and confirmation (2 Dec 2026)

| Table | Belongs to | Notes |
|---|---|---|
| `roster_versions` | A hotel (row-level security) | One published version of a week: number (the week's latest + 1, trigger `app.roster_version_next`), the publication it belongs to (unique with the week: X-19), time, publisher, the deadline rule used, counts. No update or delete for the app role |
| `published_shifts` | A hotel | The whole week as published in that version (days before today copied from the previous version, R-6), with `planned_start_at` / `planned_end_at` (Berlin) for steps 6 and 7. No update or delete |
| `shift_changes` | A hotel | One person's change against the previous version: `ADDED`, `CHANGED` (with `changed_fields`), `REMOVED`; whether it needs confirmation, its deadline and reminder; afterwards only the confirmation, the expiry mark and the replacement change, each once (trigger `app.shift_change_update`). Record type `ShiftChange` |

`working_time_models.development_budget_minutes` (TIME-55, decision 4): set on Master data with the model's values.

- `publication.service.ts`: `diffWeek`, `fieldsChanged`, `deadlineOf`, `plannedTimes` (pure); `publicationPreview` (ADM-04), `publishWeeks` (R-8 to R-13). The week rows are locked in id order; the publication id is looked for again under the locks.
- `confirmation.service.ts`: `myRoster` (EMP-02), `myShift` (EMP-03), `acknowledgeShiftChange`, `myOpenShiftChanges` (Home), `rosterAcknowledgments` (ADM-06), `SHIFT_CHANGE_REMINDERS` (the reminder source), `shiftChangeAccess` and `publishedWeekAccess` (messages, registry).
- `rosterWeek` now answers what is published beside the draft: each shift's `state` (`NEW`, `CHANGED`, `PUBLISHED`), `needsConfirmation`, `openConfirmation`, the published shifts the draft deleted (`removed`), `openConfirmations`.
- Settings `ROSTER_SETTINGS`: `roster.ack.deadlineMode` (`BEFORE_SHIFT_START`), `roster.ack.deadlineHours` (24), both a hotel may set (to any value: "only stricter" is not enforced, review 08 F-16, a known issue); `roster.ack.reminderMinWindowHours` (2, central). The dialog may choose hours for one publication.
- Messages (group `roster`, or `acknowledgments` where the person must act): `roster.week.published` (first publication, everyone with a shift), `roster.shift.changed` (confirm by …), `roster.shift.changed-info`, `roster.shift.changed-info-open` (review 08), `roster.shift.changed-started` (review 09), `roster.ack.reminder`, `roster.ack.expired` and `roster.ack.late` (to who holds `roster.acknowledgments_view`).
- Routes: `admin/roster/publication` (GET preview), `admin/roster/publications/:id` (POST), `admin/roster/acknowledgments` (GET), `roster` (GET), `roster/shifts/:key` (GET), `roster/changes/:id/acknowledge` (POST), `me/shift-changes` (GET). Screens: `/roster`, `/roster/shift/[key]`, `/admin/roster/acknowledgments`, the publish dialog `components/roster/publish-dialog.tsx`, Home's `components/roster/shift-change-actions.tsx`. Menu entry "Dienstplan & Zeit" (`roster-time`, `roster.view_published`).
- The person export's part "work" has the sheets "Dienstplan" (the latest version of each week) and "Schichtänderungen".

| Rule | Where | Error |
|---|---|---|
| R-6 (part 2): in a published week a day before today keeps its published shifts | `saveShift`, `removeShift`, `publishOne` | `INVALID_STATE` 409 |
| R-8: one publication, one or several weeks of one hotel, all or nothing; a week without anything new is left out; nothing at all is refused; each week names the version read; the same publication id answers what it made | `publishWeeks` | `NOTHING_TO_PUBLISH` 409, `VERSION_CONFLICT` 409, `PERMISSION_DENIED` 403 |
| R-9: day, start, end, added, removed need confirmation; model, department, place, home office, note are information. A shift given to another person is removed for one and added for the other. The first publication asks nobody | `diffWeek` | – |
| R-10, R-11: the deadline and its reminder (see the flow's "As built") | `deadlineOf` | – |
| R-12: only the person confirms, twice answers the same; after the deadline it is late and the admins are told; a change replaced by a later publication of the same shift cannot be confirmed; information needs no confirmation | `acknowledgeShiftChange` | `NOT_FOUND` 404, `INVALID_STATE` 409 |
| R-2, R-20: the staff read the latest version of a hotel where they hold `roster.view_published`; their own notes only | `myRoster`, `myShift` | `NOT_FOUND` 404 |

Tests: `tests/roster-publication.test.ts` (11), a `ShiftChange` row in `rule-reads.test.ts`, `apps/web/tests/roster-routes.test.ts` (17), the browser flow `roster.spec.ts` (publish, change, publish again, confirm on the phone, ADM-06).

## Part 3: the tools and the department heads (3 Dec 2026)

| Table | Belongs to | Notes |
|---|---|---|
| `roster_mass_updates` | A hotel (row-level security) | A copy (`COPY_WEEK`, `COPY_DEPARTMENT`, `COPY_EMPLOYEES`) or an applied model (`APPLY_SHIFT_MODEL`): source and target weeks, the version of each target week right after it (`week_versions`), the conflict mode, the result per person; undone once (`undone_at`). No delete |
| `roster_mass_update_items` | A hotel | What each mass change made, changed or skipped (with the reason); the before and after of a change. Append-only |
| `roster_draft_comments` | A hotel | A comment on the draft of one department of a week, written for the version not published yet (`draft_for_version_no`). Append-only |

Two columns on `shifts`: `copy_conflict_mark` (`SAME_DAY`: copied with "mark" onto a day that had a shift) and `last_mass_update_id` (the mass change that last wrote it; a change by hand clears both).

- `tools.service.ts`: `copyShifts`, `shiftModelApplyCandidates`, `applyShiftModel`, `undoMassUpdate`, `undoFor` (the editor's undo button), `draftAgainstPublished`.
- `department.service.ts`: `departmentOverview` (DH-01), `draftComments`, `commentDraft` (DH-02), `rosterPrint`. Since step 6, part 2 (T-31) DH-01's "Heute" lines carry each person's live status: the page (`app/(app)/department/page.tsx`) adds the time module's `colleaguesOf`, which decides what the head may see. This module does not read the time module (the time module reads this one). Since step 6, part 3 (slice 3d-2) the tab row of "Abteilung" is one component, `components/department/department-tabs.tsx`, with the hotel and the tabs worked out by `server/department-tabs.ts` (`headedUnitOf`, `departmentTabsFor`); the time module's DH-04 "Korrekturen" joins it where the head holds the right.
- `week.service.ts`: `checkShiftFacts`, the checks every way of writing a shift runs (X-21: the drawer, a copy, an applied model); `rosterWeek` answers `undo`, `comments`, each shift's `copyConflict`, and `may.print`.
- Routes: `admin/roster/copies/:id` (POST), `admin/roster/model-applications/:id` (POST), `admin/shift-models/:id/apply` (GET the candidates), `admin/roster/mass-updates/:id/undo` (POST), `admin/roster/comparison` (GET), `department` (GET), `department/roster-draft/comments/:id` (PUT), `roster/comments` (GET). Screens: the editor's tools row (copy, draft vs published, undo, print, comments), "Schicht anlegen" with a people picker, a day view on phones; ADM-05 "Auf Entwürfe anwenden"; `/department` and `/department/roster-draft` (menu "Abteilung", only for who heads a department: `departmentOnly` in `PAGES`); `/admin/roster/print` in the route group `(print)` without the portal frame.
- Message `roster.draft.comment` (group "Dienstplan"), to who holds `roster.edit` in the hotel.
- Demo: `scripts/demo-roster.ts` (Potsdam live, this and next week published, Jonas's change open, the week after next a draft with Ayşe's comment).

| Rule | Where | Error |
|---|---|---|
| R-15: a copy adds and never replaces; a person's day with a shift keeps it and the copied shift is skipped (`SKIP`, default) or added and marked (`MARK`); what the drawer refuses is skipped with its reason; a past day of a published target week is skipped; nothing at all is refused | `copyShifts` | `NOTHING_TO_COPY` 409, `INVALID_STATE` (target week over) |
| R-14: a model is applied only to draft shifts of a week not over that differ from its times and are not as published; a chosen shift outside that set refuses the whole change | `shiftModelApplyCandidates`, `applyShiftModel` | `INVALID_STATE` 409 (detail `shiftIds.not_draft`) |
| R-16: only the hotel's latest mass change, and only while every week it touched still has the version it left (a later change, a copy, an applied model or a publication moves it on); undone once; not once a week it touched is over (review 08 F-12) | `undoMassUpdate`, `undoFor` | `UNDO_NOT_AVAILABLE` 409; `INVALID_STATE` 409 (a week over) |
| R-17: a head reads the draft of the departments they head and comments on them; the admins read every comment, the head only those for the draft not published yet | `rosterWeek`, `draftComments`, `commentDraft` | `NOT_FOUND` 404 (another department), `INVALID_STATE` (no draft, week over) |
| R-18: the print shows the latest published week, no notes, for who holds `roster.export_pdf`; a head only the departments they head (review 08) | `rosterPrint` | `PERMISSION_DENIED` 403 (the plan said 404) |

Tests: `tests/roster-tools.test.ts` (9: copy, undo with its race, apply, comparison, heads and print, the demo's roster), a row in `rule-same-id.test.ts` for the comments, `apps/web/tests/roster-routes.test.ts` (25), the browser flows in `roster.spec.ts` (copy and undo, print, the head's comment).

## Review 08 fixes, part 1: people who leave, and a shift's day and person (3 Dec 2026)

- **"Works in this hotel on that day"** (`presence.ts`, rule R-3 extended; review 08 F-01, decision 2): an assignment in the hotel covers the day, the record is not deactivated, and no exit date lies before the day (the exit day itself is a working day). `checkShiftFacts` (the drawer, a copy, an applied model), `peopleOf` (the grid offers no day after the exit), the publication (`withoutLeavers`) and the confirmations ask it. Refusal: `VALIDATION_ERROR` `employeeId.not_in_hotel`.
- **The people lock:** every writer that gives a shift a person and a day (the drawer, a copy, an applied model) takes the people first (`lockPeople`: their employee rows, `FOR SHARE`, id order), then the weeks, then the shifts; `checkShiftFacts` reads the person under it, so a deactivation running at the same moment (`lockEmployee`, `FOR NO KEY UPDATE`) is waited for. Undo, removing a shift, the leaver's removal and the publication take no people lock: they take the weeks in id order, then the shifts, which keeps the same order (review 09, F-13). `AGENT.md` §4 has a row for each.
- **A leaver's shifts go** (`leavers.ts` `releaseShiftsOf`): when an exit date is set (from the day after it), at "deactivate now" (from today), at the job's deactivation (after the exit day) and when an assignment ends (that hotel, from its end day); never before today. Each week touched shows as changed and gets a history line (action `DELETE`, reason "Austritt", "Deaktiviert" or "Zuordnung beendet"). Across hotels through the scope switch of `hr/shared.ts` `assignmentSpan`, for that one person's shifts only (plan decision 3, `AGENT.md` §9 yes of 3 Dec 2026). Cancelling the exit brings nothing back.
- **The publication** leaves out a draft of a person who no longer works there that day (so a published one goes out as removed) and marks such a change `left`: it asks no confirmation and tells nobody.
- **Confirmations:** an open (or expired) change of a person who has left that day has the state `LEFT` on ADM-06 and is not counted open; its reminder and the expiry alert are skipped (`skip: 'left'`). Since review 09 (F-01) every other reader asks the same rule; see "Review 09 fixes, part 2".
- **The offboarding check "shifts"** (`futureShiftCount`): the person's shifts after the exit day in every hotel, draft or published and not yet published as removed; a number through the scope switch.
- **A shift keeps its day and its person** (review 08 F-06, decision 5): `saveShift` refuses a changed day (`VALIDATION_ERROR` `shiftDate.fixed`) or person (`employeeId.fixed`) for an existing shift; a move is a removal and an addition, as on the screens. A change never leaves its week. Since review 09 (F-02) a new shift under a removed published shift's id is refused too, so a move cannot be made that way either.
- Tests: probes P-RL a, b, c and P-RM (`review-08-a.test.ts`, `review-08-b.test.ts`; P-RM changed with decision 5); `review-08-fixes.test.ts` (part 1: the exit in two hotels with the publication and the check, "deactivate now", the end of an assignment, the open confirmation of a leaver, the people lock with `holdThen`).

## Review 08 fixes, part 2: department heads and confirmations (3 Dec 2026)

- **One rule for a head's departments** (`scope.ts` `departmentScopeOf`, review 08 F-03, decision 3): with the scope "all" every department; with the scope "department" the departments the reader heads today (none for a former head who kept the profiles); with any other scope, or none, no department (review 09 decision 9, built in the review 10 fix round, F-21). DH-01 (`department.service.ts`) asks the same rule; its private copy is gone. The week view, the draft comparison, the confirmations list (ADM-06), the change's access (`shiftChangeAccess`, which the fan-out asks for every recipient, so the "not confirmed" and "confirmed late" alerts and a message that waited follow it) and the print ask it.
- **No internal notes for a head** (F-02): the week view and its route give a reader with the department scope every shift without its internal note.
- **The week's history** (plan decision 2): its lines name no department, so `rosterWeekAccess` answers "not found" to a reader with only the department scope; heads read the draft itself.
- **A change that asks nothing leaves an open confirmation open** (F-04, decision 4): at publication only a line that needs confirmation replaces the person's open confirmation of that shift; a note or place changed afterwards keeps it, deadline and reminder included, and the person gets `roster.shift.changed-info-open` ("the earlier change still waits for your confirmation", group `acknowledgments`). The publish preview counts "replaced" only for lines that need confirmation. Since review 09 (F-03) "needs confirmation" means the kind of change, also after the shift has started; see "Review 09 fixes, part 2".
- Tests: probes P-RN, P-RH, P-RA, P-RS (`review-08-a.test.ts`); `review-08-fixes.test.ts` (part 2: a former head sees nothing; a head prints only their departments; a note on a shift with an open confirmation).

## Review 08 fixes, part 3: the tools and the clock change (3 Dec 2026)

- **"Apply a model" runs the drawer's checks** (F-05, X-21): each chosen shift goes through `checkShiftFacts` with the model's times and the model itself (in use, the person works there that day, department and area the hotel's, home office with the person's right read before the transaction, `homeOfficeOf`). The candidates leave out a shift that would fail; a chosen shift that fails refuses the whole change with the drawer's reason. The people are locked before the weeks.
- **Versions per shift** (F-12, reported, reproduced first): `applyShiftModel(ctx, id, { unitId, valueId, shifts: [{ id, version }] })`; a shift changed since the dialog read it answers `VERSION_CONFLICT`. The route body and the dialog send `shifts`.
- **The same id in another hotel** (F-11, X-19): a copy, a model application or a publication sent again answers what it made only for the same hotel (and a publication only for the same weeks); otherwise `NOT_FOUND`. `rule-same-id.test.ts` walks the `POST` routes that take a new id (`newIdParams`) as well. A publication id is not unique on its own, so a director who cannot see another hotel's publication publishes under the same id; the reader of two hotels is the case F-11 found (probe P-RI).
- **Undo** (F-12): an empty copy is kept (for X-19) but never counts as the hotel's latest and cannot be undone (`madeSomething`); undo after a week it touched is over answers `INVALID_STATE` ("week over"), as removing the shift does.
- **Editing a shift as it is removed** (F-13) answers `NOT_FOUND`.
- **The clock change** (F-14, DT-1): `checkShiftFacts` refuses a start or end that does not exist on the day (`VALIDATION_ERROR` `startTime.not_on_day` / `endTime.not_on_day`; copy skips such a shift with that reason, apply refuses it), and a shift of more than 24 real hours. Planned minutes are real minutes (`shiftMinutes`: 420 and 540 across the clock-change nights). `plannedTimes` and `shiftMinutes` take a time the clock jumps over from the first minute after the jump (`momentOf`), and a time that happens twice as its first occurrence (so only since review 09 fixes, part 3: until then `berlinDayTime` gave the second).
- Tests: probes P-RX (its variant changed with decision 2: ending the assignment removes the shift, so applying refuses), P-RI, P-RE, P-RU, P-RD, P-RT; `review-08-fixes.test.ts` (part 3); `rule-same-id.test.ts` (three roster rows).

## Review 08 fixes, part 4 (3 Dec 2026; F-13)

Confirming a change and a publication that replaces an open confirmation take the change's reminders before the change (the reminder job's order), so a confirmation at the deadline minute and the expiry wait for each other. `review-08-fixes.test.ts` (part 4, with `holdThen`).

## Review 09 fixes, part 2: confirmations (16 Dec 2026)

- **One reading of "waits for confirmation"** (`open-changes.ts`, review 09 F-01, decision 2; fixes decision 2). `leaversOf(tx, rows)` asks `whoWorks` per hotel and answers, for each change, whether its person no longer works there on the change's day; `publishedDepartmentsOf(tx, rows)` answers the department of each change's shift as last published. Every reader asks them: Home and EMP-02 (`myOpenShiftChanges`, `myRoster`), EMP-03 (`myShift`), confirming, the week view (its count and each shift's mark), ADM-06 and its alerts (`shiftChangeAccess`), DH-01 and the reminders.
- **A leaver is asked nothing** (F-01): a waiting change of a day on which the person no longer works in the hotel leaves their own lists; EMP-03 shows it as `LEFT` (`myroster.no-longer-here`: "You no longer work in this hotel on this day, so this change needs no confirmation", no button); confirming it answers `INVALID_STATE` with detail `id.left` before anything is written, so no "confirmed late" goes out; the week view and DH-01 do not count it, as ADM-06 did already. Nothing is stored: a cancelled exit makes the change wait again.
- **A change after the shift began replaces the earlier confirmation** (F-03, decision 4): at publication a line of a kind that asks (day, start, end, added, removed: `line.needsConfirmation`) replaces the person's open confirmation of that shift even when the line itself asks nothing because the shift has started (R-10); the preview counts by the same rule. The person gets `roster.shift.changed-started` (group `roster`): "Your shift on {day} was changed after it began", with the new times or "the shift is cancelled", and "no confirmation needed". A note, place or model change still leaves the confirmation open (review 08 F-04). A leaver's line asks nothing and replaces nothing, as before.
- **One department per confirmation** (F-08, fixes decision 2): a confirmation belongs to the department of its shift as last published (the shift's row in the latest version of its week that holds it; a removed shift's last published row). A later publication that moves the shift to another department takes its open confirmation along: the week view, ADM-06, the alerts and DH-01 show it to the new department's head and no longer to the old one's. `departmentOfChange` (the change's own version) is gone.
- Tests: probes P9-AL, P9-ST, P9-DC (`review-09-a.test.ts`, unmarked); `review-09-fixes.test.ts` (part 2: a leaver on every side and a cancelled exit; a time change and a removal after the start, with a note as control; a department move).

## Review 09 fixes, part 3: a removed shift's id, the October hour (16 Dec 2026)

- **A removed shift's id is not used again** (F-02, decision 3): `saveShift` refuses a new shift under an id that a published version of the hotel holds as a shift's key (`INVALID_STATE` with detail `id.removed`, "This shift was removed; add a new one"), before anything is written. Published rows are never changed, so the read needs no lock. A removal and a new shift under the old id was still a move under the same key, and a move to another week put one key in two weeks. The screens always make a new id; the drawer shows `roster.error-removed` should a request from elsewhere meet it. The same id sent twice for a shift that exists still answers the shift (X-19); a draft that was never published holds no key and its id may be used again.
- **A time that happens twice is its first occurrence** (F-05, decision 6): `berlinDayTime` (`platform/dates.ts`) answers the earlier instant (summer time) for 02:00 to 02:59 on the last Sunday of October; it answered the second. `momentOf`, `plannedTimes` and `shiftMinutes` follow it, so 01:30 to 02:30 on that night counts 60 minutes and 18:00 to 02:30 the night before 510. Callers outside the roster (task due times, file and notification reminders, acknowledgments) move the same way for that hour only. A time the clock jumps over in March answers as before. No stored shift had such a time (test and client demo databases checked; the demo and dev databases have no roster tables yet).
- Tests: probes P9-RA (changed with decision 3: the re-add answers `id.removed`, the week publishes the removal) and P9-OC (`review-09-b.test.ts`, unmarked); `review-09-fixes.test.ts` (part 3: the removed id; `berlinDayTime` on both nights and the minutes across the October hour).

## Review 09 fixes, part 5: tests and documents (16 Dec 2026; F-13)

No rule changed; the tests now reach what review 08's round fixed and the documents say what the code does.
- **Same-moment tests wait for both calls:** `holdThen(…, waiters)` hands over only when that many sessions wait behind the holder (`src/testing/hold.ts`). "A confirmation sent twice" also checks one history line and one version step; "a draft change against a publication" holds the shift (which the change does not take before the week); "two publications" waits for both. The older roster tests that used `Promise.all` alone (two first shifts of a week, the same publication id twice, the same copy id twice, undo against a new change, the same comment id twice) run inside the hold. Each was run once with its lock taken out and failed, except the copy's look-again under the lock: the unique id with `sameIdAgain` answers the same without it, a second safeguard.
- **Fixes no test reached** (`review-09-fixes.test.ts`, part 5): the leaver's shift removal and "deactivate now" across hotels by the home hotel's director (not the Super Admin), the head's "draft against published" (only their departments), a model application's id sent again in another hotel (`NOT_FOUND`), and "apply" asking "works in this hotel" for a shift written before the fix (not offered; chosen, the whole change is refused). The X-21 rows in `rule-second-way.test.ts` name them, and `removeShift` names its test.
- **Fixed dates with a fixed clock:** the clock-change tests (`review-08-fixes.test.ts`, part 3) and P-RT make their calls on a day before the night they test, for people who start on a fixed day.
- **The head's browser flow** (`roster.spec.ts`) makes its own department, person and shift, and checks that the head does not see them; it fails when the head filter is taken out.

## Holidays on the grid (step 6 part 4, slice 4c-3)

The roster's grids show the hotel's holidays: ADM-02 (`/admin/roster`), its print (`/admin/roster/print`), the head's draft (`/department/roster-draft`) and "Mein Dienstplan" (`/roster`, the phone's day tabs too). A statutory holiday of the hotel's federal state is tinted and named "Feiertag" in its day's head; a hotel's own day (ADM-18, for example Heiligabend as a half day) is named "Hotel" without a tint; a note below the grid names each with its date (`apps/web/components/roster/holidays.tsx`). Information only (D-3): a holiday changes no shift, no planned minutes and no confirmation.

The days come from the time module (`rosterHolidays(ctx, unitIds, from, to)` in `modules/time/holidays.service.ts`, T-45, cut by the roster rights, X-18), which the pages read beside the roster read. This module does not read the time module; the time module reads the roster. Rules, tables and tests: `../time/CLAUDE.md` (part 4) and `docs/flows/02-time-clock-and-corrections.md`. Browser flow: `apps/web/e2e/time-offline.spec.ts` (the "Hotel" tag in Heiligabend's week, Karfreitag's "Feiertag").
