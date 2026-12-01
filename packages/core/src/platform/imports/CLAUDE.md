# platform/imports: the import helper (slice 2g part 3, 30 Nov 2026)

PLAT-76 · ADM-80 Data import (a tab of Hotel settings). Plan: `../../../../../../docs/plans/shared-services-2g.md` (rules IM-1 to IM-7, decisions D-8, D-9). Flow: `docs/flows/16-languages-account-export-import.md`.

## What it owns

- `import_jobs`: one import: type, options (the list of list values), effective date (types that need one), source note, the file in the file store (`imports/<job>/<name>`, no File row), state `UPLOADED` → `VALIDATING` → `VALIDATED` → `IMPORTING` → `IMPORTED` (or `FAILED`, `CANCELLED`), the counts, who and when. Central (no hotel) or a hotel's; row-level security as master values (`prisma/sql/imports-problems.sql`).
- `import_rows`: each row of the file with its raw and parsed values, `VALID` / `ERROR` / `IMPORTED` and its problems (`{field, code}`), and what it made. Removed with the file after `imports.keepDays`; the job stays (`rows_removed_at`).
- `master_values.import_job_id`: the import a value came from.
- `csv.ts`: `readCsv` (UTF-8 with or without a byte-order mark, else Windows-1252; comma or semicolon from the header line; quotes; empty lines skipped; header names lower-cased), `writeCsv` (the template, for Excel in German). No package (D-9).
- `imports.service.ts`: `startImport`, `validateImport` (job `imports.validate`), `executeImport`, `runImport` (job `imports.execute`), `cancelImport`, `listImports`, `importDetail`, `importTemplate`, `expireImports` (job `imports.expire`, nightly 04:20).
- `IMPORT_TYPES`: `list-values` (central values of a generic list: `label`, `label_en`, `synonyms`; written by `createMasterValue` with the row's id as the value's id, so a second run writes nothing twice). Employees (step 3) and starting balances (step 7, with the effective date) add theirs: columns, required columns, whether a date is needed, the target's right, `check` (every row against the file and what exists, nothing written), `write` (one row, as the target's own "create").

## Rules

| Rule | Where | Error |
|---|---|---|
| IM-1: `admin.data_import` (Super Admin) and the target's right (`admin.master_data_central`) | `allowed` | `PERMISSION_DENIED` 403 |
| IM-2: the whole file first: at most `imports.maxBytes` (5 MB) and `imports.maxRows` (5,000) rows, readable, the required columns | `startImport` | `IMPORT_FILE_INVALID` 422 (detail `empty`, `unreadable`, `columns`, `too_many_rows`, `too_large`) |
| IM-3: every row checked in the background; nothing written but the job and its rows | `validateImport` | – |
| IM-4: list values: a label (1–120), the English label and synonyms optional; a label already in the list (or as a synonym) or twice in the file is an error on that row | `LIST_VALUES.check` | – |
| IM-5: "import valid rows" after the check; error rows skipped; written with the rights of who started it, rebuilt when it runs; sent twice, written once | `executeImport`, `runImport` | `INVALID_STATE` 409, `VERSION_CONFLICT` 409 |
| IM-6: cancelled before it is written; a written import is not undone (a value is changed or switched off on SA-08) | `cancelImport` | `INVALID_STATE` 409 |
| IM-7: rows and file removed after `imports.keepDays` (90) | `expireImports` | – |

## Tests

`packages/core/tests/imports-problems.test.ts`, `apps/web/tests/imports-problems-routes.test.ts`, `apps/web/e2e/import-report.spec.ts`.

## Review 04, small points (rule IM-8; fix round of 1 Dec 2026)

- The check says "valid" only for what the import will write. It follows the name rules of a central value: a name or synonym may not repeat a central name, English name or synonym (`exists`); none of a row's names may repeat a name of a hotel's own value in use (`local`); a later row is checked against the valid rows above it (`twice`); an English name alone may repeat another English name or synonym, not a name.
- The import runs as the person who pressed "Import": `executeImport` puts them into the job (`userId`) and writes a history entry; `runImport` builds their rights (a job queued before this runs as who uploaded the file). The import's history names both people.
- Tests: `imports-problems.test.ts` ("review 04: small points of import and problem reports").
