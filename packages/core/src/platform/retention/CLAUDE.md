# platform/retention: retention periods, holds and the due list (slice 2f part 3, 30 Nov 2026)

PLAT-70, PLAT-72 · SA-15 Retention. Plan: `../../../../../../docs/plans/shared-services-2f.md` (rules RT-1 to RT-6, decisions D-9 to D-11, D-13). Flow: `docs/flows/15-search-views-archive-retention.md`.

## What it owns

- The categories are `retention_categories` (rows from code, `files/catalogue.ts` `RETENTION_CATEGORIES`: anchor, action, years, minimum). The personnel file and time records are anonymised (D-9).
- Periods: the settings `retention.period.<key>` (`RETENTION_SETTINGS` in the settings catalogue, one per category), central, effective from a day, never below the minimum (the schema refuses it; the service answers `RETENTION_BELOW_MINIMUM`).
- `legal_holds`: categories, a hotel or all, a period of the records (dates), a reason, until lifted or a date. Group table (row-level security: group level only); never deleted.
- `retention_candidates`: the records whose period has ended: `DUE`, `ON_HOLD` (with the hold), `KEPT` (until a day, with a reason). `DONE` is for the run of step 3. Unique per record and category.
- `retention.service.ts`: `retentionOverview`, `setRetentionPeriod`, `setHold`, `liftHold`, `runRetentionScan` (job `retention.scan`, Mondays 03:00; command `pnpm retention:scan`), `retentionDue`, `keepLonger`.
- Routes: `retention` (GET), `retention/periods/:category` (PUT), `retention/due` (GET), `retention/due/:id/keep` (POST), `legal-holds/:id` (PUT), `legal-holds/:id/lift` (POST). Screen: `apps/web/app/(app)/settings/retention/` (a tab next to the notification rules, `components/admin/rules-tabs.tsx`).

## Rules

| Rule | Where | Error |
|---|---|---|
| RT-1: a period in years per category, from a day (today or later); a record keeps the longer of the period on its anchor day and today's, so a shorter period applies only to records whose period starts afterwards | `setRetentionPeriod`, `yearsFor` | `VALIDATION_ERROR` 400 |
| RT-2: never below the category's minimum (OQ-25's default until the tax adviser names others) | `setRetentionPeriod` | `RETENTION_BELOW_MINIMUM` 422 (detail code: the minimum) |
| RT-3: a hold needs categories, a period and a reason; lifting needs a reason; several holds at once; the due list follows a hold at once | `setHold`, `liftHold`, `markHeld` | `VALIDATION_ERROR` 400, `VERSION_CONFLICT` 409, `INVALID_STATE` 409 |
| RT-4: the weekly scan lists closed tasks past their period (anchor: the day they were closed) and their files (RT-7); marks what a hold keeps; takes off what is no longer due; tells the Super Admin (`retention.due`, group "System") | `runRetentionScan` | – |
| RT-7 (review 04, F-10): a file is listed once, under its own category (`files.retention_category_key`), not under its task's. The files of a closed task are those on the task, on its comments and on its checklist items. The period starts where the file's category says: the closing of the record (the latest, when the file is on several), the end of the business year the file came in (accounting, payroll), the day it was made (media, general); categories that start with an employee's exit are not scanned yet. A file that is also on a record that is still open is not due. A hold covers a file by the file's category. One scan at a time (advisory lock `retention.scan`); the clean-up goes by type, id and category, so a file whose category changed leaves its old row | `runRetentionScan`, `fileAnchor` | – |
| RT-5: nothing is deleted or anonymised; a due record can be kept longer, until a later day, with a reason | `keepLonger` | `VALIDATION_ERROR` 400, `VERSION_CONFLICT` 409 |
| RT-6: periods, holds and "keep longer" are in the audit log | the services | – |
| All of it: `admin.retention_manage` (Super Admin, group level) | every function | `PERMISSION_DENIED` 403 |

## Step 3 (D-13)

The run: confirm, then delete or anonymise the due records with their children (comments, file links, checklists, reminders, notifications, search rows), the one database role that may replace values in old audit entries, the erasure log replayed after a restore, holds on one record or one person, and the scan of the personnel file and time records.

## Tests

`packages/core/tests/retention.test.ts` (3), `packages/core/tests/review-04-fixes-files.test.ts` (RT-7: 4), probe P10 in `review-04-system.test.ts`, `apps/web/tests/retention-routes.test.ts` (1), `apps/web/e2e/retention.spec.ts` (1).

## Review 04, small points (fix round of 1 Dec 2026)

- A retention period is changed only by `setRetentionPeriod` (right `admin.retention_manage`, the minimum, a day it starts). The settings carry `ownScreen`, and the general settings change (`changeSetting`, right `admin.settings_central`) answers `NOT_FOUND` for them.
- A record that was kept longer leaves the list once it is no longer due (reopened, a longer period, a file whose category changed): the scan's clean-up includes `KEPT` rows; one still due keeps its row.
- Tests: `retention.test.ts` ("review 04: small points of retention").

## Review 05 fixes (1 Dec 2026; F-29)

A file's period that starts on the day it was made counts from its current version when that is a later one (the content kept now).
F-38: the files of every closed task are looked at, each by its own period (a file's period can end before its task's).
- Part 5: `legal_holds.unit_id` is `subject_unit_id` now (the hotel a hold covers; `unit_id` is kept for ownership). The same for `problem_reports` (`platform/problems`).
