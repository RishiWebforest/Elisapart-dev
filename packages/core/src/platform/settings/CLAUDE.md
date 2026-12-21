# Platform: settings

Business values an admin can change (`../../../../../../CLAUDE.md`: no business value hard-coded). Rule in `AGENT.md` §4 ("Settings").

## How a setting works

| Piece | Where | What |
|---|---|---|
| The definition | `catalogue.ts`, `defineSetting` (`definition.ts`) | Key, schema, default (the spec's value or an open question's proposal, with its `source`), who may override it, and for `UNIT_STRICTER_ONLY` the `isStricter(unit, central)` test (required). `ownScreen`: a setting with a screen of its own, which the general change refuses |
| Reading | `getSetting(tx, DEFINITION, { unitId, at })` | The newest row in force at `at` (a hotel's, else Central's, else the default). Rows are append-only: a change is a new row from a moment (`effective_from`), so a past moment reads the value of that moment |
| Writing | `setSetting` (`settings.service.ts`); from the screens `changeSetting` (`settings.admin.ts`, `PUT /admin/settings/:key`) | A hotel value needs `admin.settings_unit` there, a central one `admin.settings_central`; a hotel value `null` goes back to Central's; each change writes an audit row |

## Who may override

| Policy | A hotel may | Error |
|---|---|---|
| `CENTRAL_ONLY` | Nothing: one value for the group | `SETTING_POLICY_VIOLATION` 422 |
| `UNIT_ANY` | Any valid value | `VALIDATION_ERROR` 400 (the schema) |
| `UNIT_STRICTER_ONLY` (step 6 part 4, D-8, D-9) | Only a value at least as strict as Central's at that moment (`isStricter`). A hotel value that a later central change made laxer gives way to Central's when read (`getSetting`), so a hotel is never laxer than Central; the migration `20261222110000_time_offline_holidays` gave each laxer hotel value a row back to Central's | `SETTING_POLICY_VIOLATION` 422 |

Stricter-only since step 6 part 4: `auth.kiosk.maxPinFailures` (fewer), `auth.kiosk.pinPauseSeconds` (longer), `roster.ack.deadlineMode` (hours before the shift is stricter than "before the shift starts") and `roster.ack.deadlineHours` (more), each on its own.

## Screens that change settings

- SA-20 "Time & absence" (`/settings/time`, `timeStandards` in `modules/time`): the central roster and time values with their bounds, what a hotel may do with each, and the hotels that differ ("Hotel-Abweichungen"); saved one `PUT /admin/settings/:key` per changed value.
- ADM-18 (`/admin/time/settings`): the hotel's confirmation deadline (`setHotelDeadline` in `modules/time`, through `setSetting`), stricter only, or back to Central's.
- The modules' own settings screens (retention, PIN settings) as their `CLAUDE.md` says.

## Tests

`tests/time-holidays.test.ts` (D-8, D-9: stricter only, a hotel value a later central change overtook giving way, the migration's rows back to Central), `tests/time-settings.test.ts` (ADM-18's deadline, SA-20's list).
