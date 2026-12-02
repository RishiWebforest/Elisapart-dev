# platform/audit: the audit log, the History panel and the audit search

Written since step 1 (`../../../../../../docs/plans/foundation.md` X-1 to X-5); read since slice 2d (`../../../../../../docs/plans/shared-services-2d.md`, rules HI-1 to HI-4, AU-1 to AU-4, RA-1). Screens: COM-16 History panel on six records, SA-13 Audit search.

## The parts

- `audit.service.ts`: `writeAudit` (in the transaction of the change; actor, record, root record, changes with `sensitivity` for protected values, reason), `diffChanges`, `recordSensitiveAccess` (the access log).
- `entries.ts`: how an entry leaves core, the same for the panel and the search. `presentEntries` names the ids among the values (people, hotels, list values, employees, files, departments, roles, tasks, templates, task series), hides a protected value from a reader without its reveal right (`hidden: true`, "changed"; OQ-79) and writes one access-log line (`REVEAL_MASKED`) for each protected value it shows (HR-23).
- `history.ts`: `recordHistoryPage(ctx, type, id, { cursor, field })`: the record's access answer first (`../registry/access.ts`, RA-1), then its entries newest first, 30 at a time (cursor on time and id), filtered by one field, with the fields that occur and the count. `historyIn` is the same inside an open transaction.
- `search.ts`: `searchAudit`, `auditEntry` (with `openHref` when the reader may open the record), `auditActors` (who wrote entries in the period, for the picker), `searchAccessLog`. `auditReach(ctx)`: with `admin.audit_search_central` everything and the access log; with `platform.audit_view_unit` the hotels where it is held, never entries without a hotel. `entryConditions` and `readEntries` are what the export of slice 2d-3 reads with.
- `partitions.ts`: the monthly partitions (job `audit.partition-maintenance`).

## Rules

| Rule | Where | Error |
|---|---|---|
| HI-1: the history is seen by whoever may open the record (decision D-6); row-level security leaves out other hotels' entries and, below group level, entries without a hotel; an employee's history keeps to the hotels whose part the reader sees (E-8, `historyUnits`) | `recordHistoryPage` | `NOT_FOUND` 404 |
| HI-2: who (person, System, interface; support access, substitute), when, what, field old → new, reason | `presentEntries` | – |
| HI-3: a protected value only with its reveal right, else "changed"; each value shown is logged | `presentEntries` | – |
| HI-4: nobody changes or removes an entry | trigger `audit.reject_change` (`AUDIT_APPEND_ONLY`) | – |
| AU-1: central or the hotels of `platform.audit_view_unit`; the access log central only | `auditReach` | `PERMISSION_DENIED` 403 |
| AU-2: period at most 366 days, real calendar days, filters known; 50 at a time; the count stops at 1,000 | `periodOf`, `entryConditions` | `VALIDATION_ERROR` 400 |
| AU-3: one entry within reach | `auditEntry` | `NOT_FOUND` 404 |
| The text search reads process number, person, reason and field names, never values (it would find a protected value) | `entryConditions` | – |

## Pitfalls

- A field written into `changes` needs a name in the web texts (`history.field-<kebab>`); `apps/web/tests/history-texts.test.ts` reads the literals `{ field: '…', old:` from core and fails for a missing one. Values in UPPER_CASE are translated by `history.value-<kebab>` where one exists.
- Ids among the values are named for every reader who sees the entry; a value that must stay hidden is a protected field (with `sensitivity`), not an id.
- The search never uses `changes::text`: a protected value would be found by its content.
- Security events (`audit.security_events`) are not in the search: they have no row-level security yet (known issue) and show per person on SA-07.

## Tests

`packages/core/tests/history-audit.test.ts`; the history checks in `tasks.test.ts`, `employees.test.ts`, `masterdata.test.ts`, `review-03-*.test.ts` read through `historyOf` (`tests/helpers.ts`); `tests/navigation.test.ts` (the menu entry); `apps/web/e2e/history-audit.spec.ts`.

## Review 05 fixes (1 Dec 2026; F-17, decision 8)

- `presentEntries` leaves out entries about a personnel document (as the record or the root) that the reader may not open, asked once per document (`readsPersonnelDocument` in `modules/hr`). Pages can be shorter than 50 then; the cursor stays on the raw rows.
- The reason of an entry with a hidden value is hidden with it; the text search does not read the reason of an entry that carries a protected value.

## Review 06 fixes, part 3 (2 Dec 2026; F-05)

The audit search, its count and its export leave out every entry about a personnel document the reader may not open and about its files (`withoutUnopened` with `personnelRecordsHiddenFrom`); `presentEntries` also leaves out a file's entries when the file is on such a document, so a single entry asked for by its id answers "not found". Probes A1, A5.
