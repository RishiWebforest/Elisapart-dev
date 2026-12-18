# platform/search: search and the archive (slice 2f part 1, 27 Nov 2026)

PLAT-37, PLAT-25, PLAT-69 · COM-06 Search, COM-24 Archive. Plan: `../../../../../../docs/plans/shared-services-2f.md` (rules SE-1 to SE-10, AR-1 to AR-4, decisions D-1 to D-5, D-12). Flow: `docs/flows/15-search-views-archive-retention.md`.

## What it owns

`search_documents`: one row per searchable record, a copy for finding it (the record stays where it is). Hotel or group rows (row-level security as on master data: everyone reads the group's rows and their hotels'; the service narrows further). The search vector is written by trigger (`app.search_documents_vector`): number and title first, then the subtitle, then the body; German stems (`app.de_unaccent`) and plain words (`app.simple_unaccent`), both without accents (extensions `unaccent`, `pg_trgm`).

- `mappers.ts`: `SEARCH_MAPPERS`, one per record type: Task, File (title, tags, document type, the PDF text of the current version, cut at 200,000 characters), Employee, User (accounts), Unit (hotels), CorrectionRequest (time corrections, step 6 part 3: number, name, reasons; right `time.correction_decide`). A mapper returns the row (kind, hotel or hotels, "own" people, the right that lets a reader see the kind at all, archived) or null (the row is removed). It never reads a protected value (X-12).
- `index.service.ts`: `queueSearchIndex(tx, type, id)` (job `search.index`, in the caller's transaction); `writeAudit` calls it for the entry's record and its root, so every audited change of a searchable record queues its row (X-14). `indexRecord` (the job; a task's files follow it), `reindexSearch` (job `search.reindex`, command `pnpm search:reindex [kind]`; rows replaced in place). The PDF text job (`files/process.ts`) queues the file when its text is read.
- `search.service.ts`: `search(ctx, query)`.
- `archive.service.ts`: `listArchive` (closed tasks), `archiveNotifications` (job `notifications.archive`, nightly 02:50).
- Routes: `search` (GET), `archive` (GET). Screens: `apps/web/app/(app)/search/`, `apps/web/app/(app)/archive/`; the box in the top bar (desktop) and the icon (phone) when the session overview says `search`.

## Rules

| Rule | Where | Error |
|---|---|---|
| SE-1: at least `search.minQueryLength` (2) characters; words as prefixes, by stem and without accents; the process number anywhere in it | `search`, `textMatch` | `VALIDATION_ERROR` 400 (field `q`) |
| SE-3: two checks. The query narrows to rows whose kind's right the reader holds in one of the row's hotels (with "own" scope: rows that are theirs; group-level right: all). Then every candidate is checked by its record's own rule before it is counted or shown: tasks by the task list's condition (`TASK_RULE`), employees by `visibleAssignments`, accounts by `visibleUsersWhere`, hotels by the settings right, files by `visibleLinks` (FL-1), time corrections by the queue's rule (`CORRECTION_RULE`, never one's own) | `narrowing`, `openable` | – |
| SE-5: filters hotel, kind, period (days), active / archive / both | `search` | `VALIDATION_ERROR` 400 (`unit`, `kind`, `from`, `to`) |
| SE-6: relevance, then active before archived, newest indexed; 20 at a time; counts per kind of checked hits up to 200 (`capped` beyond); at most 1,000 candidates read | `search` | – |
| SE-7: a file hit carries the sentence around the match and its page (the stored text has one line per page; the page with most words of the query); its link opens the record with `?file=&page=` and the viewer at that page | `snippetOf` | – |
| SE-9: a failing query answers "unavailable"; rows are rebuilt in place, so a rebuild never makes search unavailable | `search` | `SEARCH_UNAVAILABLE` 503 |
| SE-10: `platform.search` (SA, LA, EMP, OWN); the offices have none | `search` | `PERMISSION_DENIED` 403 |
| AR-1: `tasks.archived_at` is set when a task is completed or cancelled, cleared when reopened (`move` in tasks); History shows the last `tasks.history.days` (30) | `modules/tasks` | – |
| AR-2, AR-3: the Archive lists closed tasks by the task list's condition, by kind, year and keyword, newest closed first, paged; `platform.archive_view` | `listArchive` | `PERMISSION_DENIED` 403, `VALIDATION_ERROR` 400 (`year`) |
| AR-4: read, non-mandatory Info Board messages older than `notifications.infoBoard.keepDays` (90) are archived nightly | `archiveNotifications` | – |

## Adding a kind (a later module)

1. A mapper in `SEARCH_MAPPERS` and its kind in `SEARCH_KINDS` (and the `search_documents_kind` check in a migration).
2. Its rule in `openable` (the record's own list condition, in batch).
3. The record's changes write audit entries (they do already); `pnpm search:reindex <kind>` after the deploy.
4. The kind's name in the `search.kind-…` texts and the icon in `search-page.tsx`; its closed states in `listArchive`.

## Pitfalls

- A row's `own_user_ids` of a file come from the tasks it is on; a reassigned task re-indexes its files with it.
- The demo and any database written before slice 2f need `pnpm search:reindex` once (`pnpm demo:setup` does it).
- Tests run the queued jobs with `indexSearch()` from `testing`.

## Tests

`packages/core/tests/search.test.ts` (6), `apps/web/tests/search-routes.test.ts` (2), `apps/web/e2e/search-archive.spec.ts` (2).

## Review 04, small points (rule SE-11; fix round of 1 Dec 2026)

- A task's files follow it wherever they hang: `indexRecord` writes the files on the task, on its comments and on its checklist items again when the task changes (who may find a file depends on the task's people).
- A person who is renamed (`updateAccount`) has their tasks written again: a task is found by the name of who it is given to.
- An employee row carries no function and department any more. They belong to one hotel's assignment: `search()` adds them per reader from an assignment the reader sees (`employeeSubtitles`), and nobody finds a person by another hotel's function.
- The day a record belongs to is the day in Berlin; for a task that is still open, the day it is due as the task shows it (a task without a time is due at the end of its day).
- **After the deploy of this round: `pnpm search:reindex` once** (rows written before carry the old day and the old line under an employee's name).
- Tests: `search.test.ts` ("review 04: small points of search").
