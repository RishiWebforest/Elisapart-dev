# platform/error-log: errors of the portal and System status (slice 2h part 1, 30 Nov 2026)

PLAT-58, PLAT-59 · SA-16 System status (a tab of Audit & Support), COM-23 (the reference on error pages). Plan: `../../../../../../docs/plans/shared-services-2h.md` (rules ER-1 to ER-9, decision D-6). Flow: `docs/flows/17-system-status-processors-interfaces.md`. The folder is `error-log` because `platform/errors.ts` (AppError) exists.

## What it owns

- `error_groups`: identical failures as one group (unique `fingerprint`): source (`API`, `PAGE`, `JOB`), module, title, error code, route as a pattern, first and last seen, occurrences, `OPEN` or `COMPLETED`, the latest reference. Never deleted.
- `error_events`: one occurrence: its reference (`E-` and five characters, `shortReference('E')` in `platform/ids.ts`), where, the person and hotel when known, the request id, Next's `digest` for a failed page, and the summary: kind, cleaned message, up to five frames (file and line). Removed after `system.errors.keepDays` (90).
- Both tables: row-level security at group level (`prisma/sql/errors-status.sql`); written as the system.
- `summary.ts` (pure): `scrub` (takes out quoted values, e-mail addresses, ids, numbers), `summarise`, `routePattern`, `moduleOf`, `fingerprintOf`.
- `capture.ts`: `captureError` (never throws, never keeps an error that happened while keeping one, at most `MAX_PER_HOUR` = 20 stored occurrences of a group per hour; tells the holders of `admin.system_status_view` about a new group and one that fails again: `errors.group.new`), `errorReferenceFor` (a person finds the reference of their own failed page by its digest; an occurrence without a person becomes theirs).
- `status.service.ts`: `systemStatus` (tiles, environment, jobs, and the backups and restore tests from `platform/backups`), `listErrorGroups`, `errorGroupDetail`, `setErrorGroupState`, `pruneErrors` (job `errors.prune`, 04:30), `pruneJobRuns` (job `job-runs.prune`, 04:35; `system.jobLog.keepDays`, 30).

## Who calls `captureError`

- The route wrapper (`apps/web/server/route.ts`): every unexpected error and every `AppError` with a status of 500 or more. The answer names the reference (`details` field `reference`; `ApiError.reference` in the client).
- `apps/web/instrumentation.ts` (`onRequestError`): a page, layout or server action that fails. The error page (`app/(app)/error.tsx`) then asks `GET /errors/reference?digest=` and shows `E-…` in place of the framework's code.
- The worker (`apps/worker/src/run.ts`): a failed job; its run row carries the reference and `error_event_id`.

A module needs no code for this. A refusal (400 to 499) is not an error.

## Rules

| Rule | Where | Error |
|---|---|---|
| ER-1, ER-2: failures are kept and get a reference shown to the person | the three callers | `INTERNAL_ERROR` 500 |
| ER-3: identical failures (kind, cleaned message, place, top three frames, error code) are one group | `fingerprintOf` | – |
| ER-4 (D-6): no request body, form value, cookie or raw message is stored | `summarise`, `scrub` | – |
| ER-5: keeping never makes the failure worse | `captureError` | – |
| ER-6: a new group, and a completed one that fails again, tell system administration once | `keep` | – |
| ER-7: "Mark as completed"; the same error reopens it | `setErrorGroupState`, `keep` | `VERSION_CONFLICT` 409 |
| ER-8: occurrences pruned after the keep days; the group stays | `pruneErrors` | – |
| ER-9: `admin.system_status_view` at group level | every read and write | `PERMISSION_DENIED` 403 |
| ER-10 (review 04, F-25): a failed page's occurrence carries the person whose session the failing request had (`apps/web/instrumentation.ts` reads the session cookie with `sessionUserId`); `errorReferenceFor` finds only that person's own, and one without a person is handed to nobody. A problem report is linked to an error only when the reporter met it themselves (the typed reference stays as text). A page failure is filed under its area: `moduleOf` drops the folders that only group pages (`(app)`) and the file name (`page`) | `errorReferenceFor`, `moduleOf`, `reportProblem` (`../problems`) | – |

## Job run log

`job_run_logs` rows without a hotel are readable at group level (policy `job_run_logs_read`); rows are never changed; only the system removes old ones (`job_run_logs_prune`).

## Tests

`packages/core/tests/error-log.test.ts` (the first tests: keeping an error never does harm), `apps/web/tests/system-status-routes.test.ts`, `apps/web/e2e/system-status.spec.ts`. "Make a test error" and "Test the error page" on SA-16 make a failure on purpose. Review 04 (ER-10): three tests in `packages/core/tests/error-log.test.ts`.
