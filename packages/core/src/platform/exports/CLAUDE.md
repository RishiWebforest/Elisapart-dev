# platform/exports: exports a person asks for (slice 2d part 3, from 27 Nov 2026)

Plan: `../../../../../../docs/plans/shared-services-2d.md` (rules EX-1 to EX-4; decision D-10; X-17). Screen: the export on SA-13 (dialog and banner). The person's data export of slice 2g uses the same table and queue: kind `person`, format `ZIP` (added in 2g), made by `../privacy/person-export.ts` when `runExport` meets that kind, kept `privacy.dataExport.fileValidityDays`; its messages link to SA-24 (`params.href`). See `../privacy/CLAUDE.md`.

## What it is

`requestExport` (under the id the page made; answers the job at once, the route says 202; one waiting or running export per person, `EXPORT_RUNNING`; more rows than `exports.maxRows` refused before it starts, `EXPORT_TOO_LARGE`; writes an audit entry `EXPORT` with the filters and an access-log line), `exportJob`, `latestExport` (for the banner), `cancelExport`, `exportContent` (the person's own, while `READY`). Kinds: `audit` (the changes, one line per changed field) and `audit-access` (the access log, central only). Formats: `XLSX` (package `write-excel-file`) and `CSV` (semicolons, every value quoted, a UTF-8 byte-order mark, for Excel in German).

The worker's job `exports.run` (`runExport`) rebuilds the person's rights (`buildAuthContext`), reads with exactly the conditions of the search on screen (`entryConditions`, `accessConditions`, `readEntries`, `readAccess` of `../audit/search.ts`) in batches of 500 with their scope, so protected values stay "changed" without the reveal right; a right lost meanwhile ends it `FAILED`; a cancel between batches stops it. The file goes to the file store under `exports/<person>/<job>/<name>` (not a `File` row: an export belongs to no record), is kept `exports.resultKeepDays` (7) and removed by the nightly `exports.expire`. Messages: `exports.export.ready`, `exports.export.failed` (group "Files & documents").

## Tables and their protection

`export_jobs`: the person's own (`app.is_me(requested_by_id)`); the worker reads and writes in system scope. Column headers and values are in the person's language; field names and kinds of change are written as the portal names them (their words come with the reports, step 21).

## Rules

| Rule | Where | Error |
|---|---|---|
| EX-1: filters on screen, a period of at most a year; one at a time | `requestExport` | `EXPORT_RUNNING` 409, `VALIDATION_ERROR` 400 |
| EX-2: the person's rights when it runs; at most `exports.maxRows` | `runExport`, `requestExport` | `EXPORT_TOO_LARGE` 422 |
| EX-3: logged in the audit log and the access log | `requestExport` | – |
| EX-4: progress, cancel, ready or failed told; downloaded only by the person while kept | `cancelExport`, `exportContent`, `expireExports` | `NOT_FOUND` 404, `EXPORT_NOT_READY` 409, `INVALID_STATE` 409 |
| EX-5 (review 04, F-15): an export file is handed out only outside a view as another person, while the asker still holds the right the export needed (a person export: `admin.data_export_person`; other kinds: the conditions are worked out again), and before its last moment (`expiresAt`, to the minute, not only once the hourly job marked it) | `exportContent` | `VIEW_AS_READ_ONLY` 403, `PERMISSION_DENIED` 403, `NOT_FOUND` 404 |
| EX-6 (review 04, F-16): every CSV the portal writes goes through `../csv.ts`: a cell that starts with `=`, `+`, `-`, `@`, a tab or a line break gets a leading apostrophe, unless it is a plain number or phone number | `csvCell`, `csvFile` (used by the audit export, the person export and the import's template) | – |

## Tests

`packages/core/tests/acknowledgments-exports.test.ts` (`runExports` in `testing` runs the waiting jobs); `apps/web/e2e/acknowledgments-export.spec.ts`.

## Review 05 fixes (1 Dec 2026; F-30)

- An audit export keeps the hotels it covered when it was made (`parameters.reach`). It is downloaded only while the reader still reads the audit log of every one of them (or of the hotel asked for); an export from before this rule only centrally.
- CSV (F-38): only a plain number or a phone number that starts like a formula stays as it is; anything else, arithmetic of digits too, is written as text (`platform/csv.ts`).
