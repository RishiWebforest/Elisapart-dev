# units module (scaffold 17 Nov 2026; tables 18 Nov 2026; services and screens SA-01, SA-03, SA-17 on 19 Nov 2026, slice 1b-1)

## Owns

Hotels and Central (the tenant itself), their branding, module stages, go-lives and parallel runs. Plans: `../../../../../docs/plans/foundation.md` (B1, M-1…M-14) and `../../../../../docs/plans/foundation-1b.md` (M-15…M-21, decisions D-1…D-5); model: `../../../../../docs/plans/architecture-data-model/01-identity-tenancy-rights.md` (Unit).

- `module-rows.ts`: `MODULE_ROWS`, the 18 rows of SA-03 and SA-17 (D-1). Four rows switch two modules together (roster + time, notices + knowledge, accounting + budget, purchasing + stock). Text keys `modules.<row key>`.
- `units.service.ts`: `listUnits` (SA-01), `getUnit` (SA-03, with the `may` flags the screen needs), `rollout` (SA-17), `createHotel` (D-5), `updateUnit` (name, short name, code until fixed, colours), `setModuleRowStage`, `approveGoLive`, `activateDueGoLives` (job), `endParallelRuns`; `listUnitsInScope(tx)` for the tenancy tests.
- Routes (`apps/web/app/api/v1/admin/`): `units` (GET), `units/:id` (GET, PUT create, PATCH), `units/:id/modules/:row` (PATCH), `units/:id/go-live` (POST), `units/:id/parallel-runs/end` (POST), `rollout` (GET). The absence display goes through `settings/:key` (PUT, `platform/settings/settings.admin.ts`).
- Screens: `apps/web/app/(app)/settings/hotels/` (SA-01, SA-03 under `[id]`), `settings/rollout/` (SA-17); shared parts in `apps/web/components/admin/`.

## Model

- `units`: `type` HOTEL or CENTRAL, `code` (exactly three upper-case letters, decision 11a), `code_fixed_at`, names, address, `federal_state` (public holidays), `timezone` (Europe/Berlin), `status` SETUP/ACTIVE/ARCHIVED, `sort_order`, standard columns, `version`.
- `unit_brandings` (one per unit; both colours null = the group colours), `unit_modules` (stage per unit and module; `platform` and `admin` have no row; `hr` and `tasks` have stages but are never OFF, D-2), `unit_module_participants` (pilot users; no screen yet), `module_parallel_runs`, `go_live_records` (append-only): unit-owned, forced RLS.
- `unit_modules.current_go_live_id` points to the approval in force. While the stage is not yet PRODUCTION it is an approval waiting for its date (D-4).
- `unit_groups` (tree), `unit_group_members` (`member_unit_id`, dated): group level, no RLS; core filters. Not used by any screen (D-10).
- Row-level security: a unit is visible when its id is in `app.unit_ids` or the scope is system (`units_scope`). Forced, so the owner role sees nothing without a scope either.

## States and transitions

Unit:

| From   | To       | Where                                                | Who (permission)                     |
| ------ | -------- | ---------------------------------------------------- | ------------------------------------ |
| –      | SETUP    | `createHotel` (SA-01 "Add new hotel"), bootstrap creates ACTIVE | `admin.units_manage`        |
| SETUP  | ACTIVE   | the hotel's first go-live approval (`approveGoLive`) | `admin.go_live_approve`              |
| ACTIVE | ARCHIVED | not built yet (no frame)                             | Super Admin                          |

Module row (all modules of a row move together):

| From                  | To         | Where                                                                    | Who                          |
| --------------------- | ---------- | ------------------------------------------------------------------------ | ---------------------------- |
| OFF                   | TEST       | switch on (SA-03)                                                        | `admin.modules_manage`       |
| TEST                  | PILOT      | "Start pilot"                                                            | `admin.modules_manage`       |
| PILOT                 | TEST       | "Back to test"                                                           | `admin.modules_manage`       |
| TEST, PILOT           | PRODUCTION | `approveGoLive` today, or `activateDueGoLives` on the approved date      | `admin.go_live_approve`, job |
| PRODUCTION            | PILOT      | "Withdraw production"                                                    | `admin.modules_manage`       |
| TEST, PILOT, PRODUCTION | OFF      | switch off with a reason (not `hr`, `tasks`)                             | `admin.modules_manage`       |

## Rules

- The code is unique and, once `code_fixed_at` is set (first process number), can never change; `code_fixed_at` can't be cleared (trigger `units_guard_code`). The service checks both first, so the trigger is a safety net.
- Only one CENTRAL unit (partial unique index `units_one_central`); `createHotel` makes hotels only.
- A new hotel starts in SETUP with a branding row (group colours) and `hr`, `tasks` in TEST; everyone whose grants reach beyond named hotels gets a rights-version bump, so they see it at once.
- Stage changes name the stage the person saw (`from`); a different current stage answers `VERSION_CONFLICT`. Any manual change clears an approval still waiting for its date.
- Production only through an approval (`GO_LIVE_RECORD_REQUIRED` otherwise); a module is in PRODUCTION only with a go-live record of the same unit (check + composite FK). Go-live records are never changed.
- One approval may cover several rows: one go-live record per module, all with the same approver and time, shown as one log entry. The release comes from `APP_RELEASE` ("dev" without it).
- A parallel run starts on the go-live date and ends after it; runs of one module in one unit never overlap (exclusion constraint, plus a check before writing). Ending needs a reason (in the audit entry).
- The go-live log lists approvals, pilot starts (from the audit entries of stage changes), approvals taken back before their date (`CANCELLED`) and production taken back (`WITHDRAWN`).
- One change at a time per unit (review 01, F-13): `updateUnit`, `setModuleRowStage`, `approveGoLive` and `endParallelRuns` call `lockUnit` before they read what they check, so the second of two simultaneous changes sees the first one's result and answers `VERSION_CONFLICT` or `INVALID_STATE`. A new changing function must do the same. The unit's version also covers its colours.
- Taking an approval back (L-1; any manual stage change while it waits): go-live records are never changed, so `cancelApprovals` writes an audit entry (`GoLiveRecord`, action RETURN) that names them, and marks the planned parallel run as cancelled (`module_parallel_runs.cancelled_at`, since 20 Nov 2026). A cancelled run never ran and keeps no days: the overlap rule in the database and the check in `approveGoLive` both leave it out, so approving again for the same day with a parallel run works. Its `ended_on` is set as well, so nothing reports it as running or offers it for ending.
- L-3 (decided 20 Nov 2026): taking back the only approval of a hotel in which nothing ever went live and nothing waits sets it back to SETUP. Only a hotel that an approval made active: `approveGoLive` records Setup → Active as an audit entry, and `backToSetupIfNothingWasLive` looks for it (a hotel active from the start stays active). Approvals that were taken back never count as "was live", whatever their date (review 02, F-08).
- The job `modules.activate-go-live` takes each hotel's lock (`lockUnit`) like a manual change and only switches rows that are still in Test or Pilot and still point to the approval it read; a manual stage change is written only where the row is still what it read (review 02, F-07).
- A parallel run of an archived unit can't be ended.
- Group hierarchy: no cycles (trigger `unit_groups_no_cycle`), names unique among siblings, a unit in a group at most once at any moment (exclusion constraint).

## Errors

| Code                      | HTTP | When                                                                                   |
| ------------------------- | ---- | -------------------------------------------------------------------------------------- |
| `UNIT_CODE_TAKEN`         | 409  | Another unit has the code (`details[0].field` = `code`)                                |
| `UNIT_CODE_FIXED`         | 409  | Changing the code after the first process number                                       |
| `VERSION_CONFLICT`        | 409  | Stale unit `version`, or the module row's stage is not the `from` the person saw       |
| `INVALID_STATE`           | 409  | A stage change outside the chart; approving a module not in Test or Pilot or with an approval waiting; an archived unit; ending an ended run |
| `GO_LIVE_RECORD_REQUIRED` | 422  | Setting Production without an approval                                                 |
| `MODULE_ALWAYS_ON`        | 422  | Switching `hr` or `tasks` off                                                          |
| `REASON_REQUIRED`         | 422  | Switching off or ending a parallel run without a reason                                |
| `PERIOD_OVERLAP` | 409 | The new parallel run would cover days of another run of the module, running, planned or ended |
| `VALIDATION_ERROR`        | 400  | Code format; "live from" in the past; parallel run ending before the go-live; no rows  |
| `UNIT_GROUP_CYCLE`        | 409  | Moving a group below itself; raised by the trigger (no route yet)                      |

## Callers and side effects

- Every tenant table references `units`; `job_run_logs.unit_id` already does.
- The engine (`platform/rights/engine/authorize.ts`) reads `unit_modules` on every module check; stages are not cached, so a change counts from the next request.
- Switching the row `roster-time` off closes the hotel's open time-clock sessions after the change commits (`closeSessionsOfSwitchedOff` in `modules/time/tick.ts`; review 10 F-09, D-3). A failure there is logged and the minute job closes them on its next run.
- Job `modules.activate-go-live` (hourly at :01 Berlin time; the date check makes repeats harmless).

## Tests

`packages/core/tests/tenancy.test.ts` (isolation, forced RLS on every `unit_id` table), `tests/units.test.ts` (database rules), `tests/units-admin.test.ts` (services: rights, creation, stages, go-live, job, parallel runs), `apps/web/tests/units-routes.test.ts` (routes), `apps/web/e2e/hotels.spec.ts` (browser).

## Pitfalls

- Never read units outside `withScope`: without a scope the query returns no rows, which looks like "no hotels".
- A new unit is not in the creator's scope until their grants reload: `createHotel` writes in system scope after the rights check, then answers with a fresh context.
- `date` columns are calendar days: use `dateOnly` / `dayOf` / `berlinDate` from `platform/dates.ts`, never `new Date('YYYY-MM-DD')` arithmetic in local time.

## Review 03 F-20 (fixed 1 Dec 2026)

A parallel run that was ended before its first day is marked cancelled when its approval is taken back (`cancelApprovals` takes every run of the approval that is not cancelled yet, not only those without an end): approving again for the same day works. Test: `review-03-fixes.test.ts`, "a run that was ended before its first day…".

## Review 05 fixes, part 5 (1 Dec 2026)

A changed hotel code is checked by its unique key (the refusal is turned into `UNIT_CODE_TAKEN`), not by reading the other units on a second connection inside the transaction.
