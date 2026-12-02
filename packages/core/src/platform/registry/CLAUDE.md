# platform/registry: the register of record types (slice 2a part 3, 26 Nov 2026)

Rule X-10 of the step 2 plan (`../../../../../../docs/plans/shared-services.md`), rules RT-1 and RT-2 of `shared-services-2a.md`.

## What it is

`record-types.ts` lists every kind of record another table may point at with `(entity_type, entity_id)`: its name, its module, and whether a record of it belongs to a hotel, the group, or either. Today three tables have such a column: `audit.entries` (`entity_type`, `root_entity_type`), `audit.sensitive_access` (`entity_type`, may be empty) and `process_numbers` (`entity_type`). Files, comments, notifications, approvals and search (slices 2b to 2f) will add theirs.

## Rules

| Rule | Where | What happens otherwise |
|---|---|---|
| RT-1: a type exists only if it is in `RECORD_TYPES` | `writeAudit`, `recordSensitiveAccess`, `allocateProcessNumber` take a `RecordType` (the compiler refuses another name) and call `assertRecordType` | An `Error` "record type … is not registered": a programming error, never an answer to a person |
| The database says the same | A check on each column (migration `record_types`; names in `RECORD_TYPE_COLUMNS`) | The insert is refused with the name of the check |
| RT-2: register and database do not drift | `tests/registry.test.ts` reads the checks back and compares them with `RECORD_TYPE_NAMES`; it also scans the source for `entityType: '…'` | The build fails |

## Adding a record type

1. Add it to `RECORD_TYPES`.
2. Run `pnpm --filter @elisapart/core exec tsx scripts/record-types-sql.ts` and put its output into a new migration (it drops and re-adds the four checks; say so in the migration's comment, with "Undo: the same statements with the list before").
3. `pnpm check`: `registry.test.ts` passes again.

A new table with an `entity_type` column: add it to `RECORD_TYPE_COLUMNS` first; the script then writes its check too.

## Who may open a record (RA-1, slice 2d)

`access.ts`: `recordAccess(ctx, type, id)` answers for a record type with a History panel (and, from 2d-2 and 2d-3, comments and "read and understood"): its hotel (or none), the hotels whose part the reader sees (`historyUnits`, employees E-8), its name and page, whether the reader manages it; `NOT_FOUND` when the reader may not open it or the type has no answer. The answer is the record's own detail check (`getTask`, `getEmployee`, `getMasterValue`, `getUnit`, `getAccount`, `fileDetail`), imported when needed. Types with an answer: `HAS_PANELS` (Task, Employee, MasterValue, Unit, User, File). A new type adds a case there.

## Search (slice 2f)

A record type is found by search when it has a mapper in `platform/search/mappers.ts` and a rule in `search.service.ts` `openable`; its changes queue the search row through `writeAudit`. `search_documents.entity_type` carries the register's check.

## Not built yet

What later slices hang on an entry: its retention category and how it is found by the search (2f); whether a record type takes external comments (2d-2, none before steps 9 and 13). Reminders ask their module (`notifications/reminders.service.ts` `sourceFor`); files ask their place (`files/places.ts`). The nightly check that reports rows whose record no longer exists (`integrity.polymorphicCheck`) comes with 2h.

## Pitfalls

- Tests may not invent type names any more (`Test`, `Review` were used before): use a registered one.
- A type is never removed from the list while rows carry it: the check would refuse the migration.

## Review 05 fixes (1 Dec 2026; F-40)

`recordTypeSql` adds each check "not valid" and then validates it (no table held for a full check). Four more columns are in `RECORD_TYPE_COLUMNS`: `representation_items.entity_type`, `representations.source_type`, `tasks.source_entity_type`, `import_rows.target_entity_type` (migration `review_05_record_types`).

## Review 07 fixes, part 4 (2 Dec 2026; F-14)

The `File` access answer is a check (history, comments, the audit search's "open record"), not an opening: it calls `fileDetail` with `quiet`, so nothing goes to the access log. The viewer logs its own opening. Probe P-N3.
