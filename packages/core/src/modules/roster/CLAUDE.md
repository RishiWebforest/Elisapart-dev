# Module: roster (shift models and the roster week)

Build step 5, plan `../../../../../../docs/plans/roster.md` (approved 2 Dec 2026), flow `../../../../../../docs/flows/` (flow 01 once part 2 is built). Three parts: **part 1 built** (shift models, the draft week, ADM-05, ADM-02 draft, ADM-03); part 2 (publication and confirmation) and part 3 (tools and department heads) to come.

The module is switchable: a hotel uses it once its stage is pilot or live (`moduleAvailability`); tests switch it on with `moduleLive(unitId, ['roster', 'time'], by)`.

## What it owns

| Table | Belongs to | Notes |
|---|---|---|
| `shift_models` | The place of its master value (central or a hotel's), side table of the list `shift-model`, key `value_id` (as `working_time_models`) | `start_time`, `end_time` (text `HH:MM`), `ends_next_day`, `colour` (one of `SHIFT_COLOURS`), `default_unit_department_id` (hotel values only), `parameters` (named texts, decision 9). No row: the model has no times yet and cannot be chosen. The app role cannot delete |
| `roster_weeks` | A hotel (row-level security) | `week_start` a Monday (check); unique per hotel and week; made by the first shift (`INSERT … ON CONFLICT`); `version` counts every draft change; `latest_version_no` (0 until part 2 publishes), `has_unpublished_changes` (only after a publication). The app role cannot delete |
| `shifts` | A hotel (row-level security) | One draft shift. `shift_key` (stable across versions, part 2), the day within the week (trigger `app.shift_in_week`, `SHIFT_NOT_IN_WEEK`), times, `planned_minutes`, the model as source and its name copied, department, area (`location_id`, an AREA of step 4) or `location_text`, `is_home_office`, `internal_note`. Deleted for real while a draft |

The master list `shift-model` (`platform/masterdata/lists.ts`, GENERIC, local values allowed, not reviewed). A hotel's own model counts as a central model (MD-3: `central_mapping_id` required). Three starter models are seeded once (`STARTER_SHIFT_MODELS` in `platform/files/catalogue.ts`, by `rights/seed.ts`): Früh 06:30–14:30, Spät 14:00–22:00, Housekeeping 08:00–16:00.

## Services

- `shift-models.service.ts`: `listShiftModels(ctx, unitId)` (ADM-05; `roster.shift_models_manage` or `roster.edit` read), `setShiftModelValues(ctx, valueId, values & {version})` (first times with version 0), `shiftModelsFor(tx, unitId, {usable, inactive})`, `checkTimes`, `minutesOf`.
- `week.service.ts`: `rosterWeek(ctx, unitId, weekStart, {departmentId})` (ADM-02), `saveShift(ctx, id, input)` (create without `version`, change with it), `removeShift(ctx, id, {version})`, `rosterWeekAccess` (registry), `mondayOf`, `isoWeekOf`.
- Routes (`apps/web/app/api/v1/admin/`): `roster/weeks` (GET), `roster/shifts/:id` (PUT), `roster/shifts/:id/remove` (POST), `shift-models` (GET), `shift-models/:id` (PUT). A hotel's new model is made through `master-values/:id` (PUT, with `centralMappingId`), then its times through `shift-models/:id`.
- Screens: `apps/web/app/(app)/admin/roster/` (ADM-02 with the ADM-03 drawer) and `admin/roster/shift-models/` (ADM-05); the tabs in `components/roster/roster-tabs.tsx`. Menu entries `roster-admin` and `shift-models` (hidden, a tab) in `PAGES` and in `components/app-shell.tsx`.

## Rules (part 1)

| Rule | Where | Error |
|---|---|---|
| R-1: draft shifts with `roster.edit` in the hotel; a hotel's model values with `roster.shift_models_manage` there; central values with `admin.master_data_central` | services | `PERMISSION_DENIED` 403 |
| R-2: the draft is read with `roster.view_draft`; with the DEPARTMENT scope only the departments the reader heads (`ctx.headedDepartments`). Another hotel's week answers `UNIT_OUT_OF_SCOPE` (rule R-19 of the platform for a list of another hotel), an unknown hotel `NOT_FOUND` | `rosterWeek` | 403, 404 |
| R-3: a shift is for a person with an assignment in the hotel covering the day; the grid offers only those days | `saveShift` | `VALIDATION_ERROR` `employeeId.not_in_hotel` 400 |
| R-4: several shifts a day and overlaps are allowed; an end at or before the start needs "ends the next day"; at most 24 hours | `checkTimes` | `VALIDATION_ERROR` `endTime.before_start` / `too_long` 400 |
| R-5: a home-office shift needs `time.clock_home_office` for the person in the hotel (decision 6) | `saveShift` | `VALIDATION_ERROR` `isHomeOffice.not_authorised` 400 |
| R-6: a week runs Monday to Sunday; a week that has ended is read only | `saveShift`, `removeShift` | `VALIDATION_ERROR` `weekStart.not_monday` 400; `INVALID_STATE` 409 |
| R-7: a change or removal carries the shift's version and takes the week's lock (`FOR UPDATE` on `roster_weeks`); the same id twice is one shift (X-19, `sameIdAgain` for the race) | `saveShift`, `removeShift` | `VERSION_CONFLICT` 409 |
| A model without times, or out of use, is not chosen for a shift | `assertValueUsable`, `saveShift` | `VALIDATION_ERROR` `shiftModelValueId.no_values` 400 |
| A department or area of another hotel is refused | `saveShift` | `VALIDATION_ERROR` `unitDepartmentId.not_in_hotel`, `locationId.not_in_hotel` 400 |

## History

Every draft change writes one line to the week's history (record type `RosterWeek`, field `shift`): who, which day, times and model; never the internal note. A model's changes go to its master value's history (`MasterValue`, fields `shiftTimes`, `colour`, `defaultDepartment`, `parameters`): there is no record type `ShiftModel` (a difference from the plan).

## Tests

`tests/roster-draft.test.ts` (rules R-1 to R-7, readers of two hotels, the department scope, the same id twice), a `RosterWeek` row in `tests/rule-reads.test.ts`, `apps/web/tests/roster-routes.test.ts` (9), `apps/web/e2e/roster.spec.ts` (2 flows).

## Pitfalls

- `has_unpublished_changes` is set only once a version exists; before the first publication the whole week is the draft (the screen shows "Entwurf" from the shift count).
- The shift's version, not the week's, guards a change (the plan named the week's); the week's version still counts every change for part 2.
- The home-office check reads the person's rights before the transaction (`grantsOfAccount`), as rights are read everywhere.
- Not built in part 1: publication, the employee's week, confirmations (part 2); copy, apply a model, undo, draft against published, print, department heads' screens (part 3).
