# platform/backups: backups and restore tests (slice 2h part 3, 30 Nov 2026)

PLAT-57 · SA-16 System status (the backup tiles, banners and "Record restore test"). Plan: `../../../../../../docs/plans/shared-services-2h.md` (rules BK-1 to BK-6, decisions D-9, D-10). Flow: `docs/flows/17-system-status-processors-interfaces.md`.

The portal does not make backups. The hosting side makes them and reports each run; the portal keeps what was reported, shows it and warns.

## What it owns

- `backup_runs`: one backup as reported: kind (`DATABASE`, `FILES`), start, end, `SUCCEEDED` or `FAILED`, where it is kept, size, error. `restore_tests`: a restore test recorded by hand: the day, the reported backup or a description of it, `PASSED` or `FAILED`, notes, who, and the next due day. Both: group tables, read and written at group level and by the system (`prisma/sql/backups.sql`); the app role may neither change nor remove a row.
- `command.ts`: reads the arguments of the server command. `scripts/cli.ts`: `pnpm cli ops backup-run --kind database|files --state succeeded|failed --started <ISO> --finished <ISO> [--location …] [--size <bytes>] [--error …] [--id <uuid>]`. There is no route for reporting a run (D-9: nothing more to protect).
- `backups.service.ts`: `recordBackupRun` (the command; a failed run tells system administration at once, `backups.failed`), `backupStatusIn` (what `systemStatus` shows), `listBackupRuns`, `recordRestoreTest`, `monitorBackups` (the job `backups.monitor`, every hour at :10).

## Rules

| Rule | Where | Error |
|---|---|---|
| BK-1: a run is reported by the command; the same id twice is one run; a run is never changed | `recordBackupRun`, the grants | `VALIDATION_ERROR` 400 |
| BK-2: System status shows the last successful backup of each kind; `NONE` until one is reported | `kindStatus` | – |
| BK-3: the latest run failed → `FAILED` (told at once); no successful run within `system.backup.database.maxAgeHours` (8) / `system.backup.files.maxAgeHours` (26) → `OVERDUE`, told once per last successful run; nothing before the first run | `kindStatus`, `monitorBackups` | – |
| BK-4: a restore test by hand: the day (not in the future), which backup, the result, notes; the next is due `system.restoreTest.intervalDays` (90) later; the same id again returns it | `recordRestoreTest` | `VALIDATION_ERROR` 400 |
| BK-5: reminded `system.restoreTest.remindDaysBefore` (14) days before the due day and on it, once each (`backups.restore-test`); the banner shows from the first reminder. Before the first test, the due day is the interval after the first successful backup | `restoreStatus`, `monitorBackups` | – |
| BK-6: `admin.system_status_view` at group level | every read and `recordRestoreTest` | `PERMISSION_DENIED` 403 |
| BK-7 (review 04, F-08): after a restore test that failed the state is `FAILED` (worked out from the last test, nothing stored): a red banner, the tile marked, "next test: due now" until a test that passed is recorded; who sees System status is told at once (`backups.restore-test` with `due: failed`), except who recorded it, and except for a failed test of an earlier day entered after a newer one | `restoreStatus`, `recordRestoreTest` | – |
| PR-5 (processor register): a service's next-review day reminds who keeps the register, once per day set (`processors.review`) | `monitorBackups` | – |

"Told once" (`tellOnce`): the watch runs every hour; a message whose key is already written is not asked for again. The fan-out's own rule (one message per person and key) holds either way.

## Tests

`packages/core/tests/backups.test.ts`, `apps/web/tests/backups-routes.test.ts`, `apps/web/e2e/backups.spec.ts` (it runs the real command). Review 04: BK-7 in `packages/core/tests/review-04-fixes-privacy-status.test.ts`, probe P8 in `review-04-system.test.ts`, and the failed test in `apps/web/e2e/backups.spec.ts`.
