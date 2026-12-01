# platform/views: saved views (slice 2f part 2, 30 Nov 2026)

PLAT-38, MGMT-22 · COM-19 Views & columns. Plan: `../../../../../../docs/plans/shared-services-2f.md` (rules SV-1 to SV-7, decisions D-6 to D-8). Flow: `docs/flows/15-search-views-archive-retention.md`.

## What it owns

`saved_views`: a named view of a list: its filters, sort, columns (in order, shown or hidden) and rows per page (`settings`, checked in code per list). `PERSONAL` (its owner's only, row-level security `app.is_me`), `ROLE_DEFAULT` and `HOTEL_DEFAULT` (published by the Super Admin, read by everyone, written at group level). One start view per person and list; one default per list and role, one per list and hotel; a personal name once per person and list (any case). A copy of a published default names it (`based_on_id`, cleared by the database when the default goes).

- `views.service.ts`: `VIEW_LISTS` (the lists with views, their right, filters, sorts and columns), `checkSettings`, `listViews`, `viewForList`, `saveView`, `changeView`, `deleteView`.
- Routes: `saved-views` (GET `list`, `unit`), `saved-views/:id` (PUT, PATCH, DELETE).
- Web: `components/views/views-sheet.tsx` (`ViewButton`: the drawer, a sheet on the phone), `server/views.ts` (`pageView`: which view a page opens with, the columns in the address). Used by My Tasks, Employees and Users & accounts.

## Rules

| Rule | Where | Error |
|---|---|---|
| SV-1: lists with views: `tasks` (tabs, scope, sort, rows), `employees` and `accounts` (filters, sort, columns, rows) | `VIEW_LISTS`, `checkSettings` | `VALIDATION_ERROR` 400 |
| SV-2: a personal view is saved with a name, renamed, deleted, made the start view | `saveView`, `changeView`, `deleteView` | `VALIDATION_ERROR` 400, `DUPLICATE` 409 |
| SV-3: only `platform.views_publish_default` (Super Admin) publishes a default for a role (all hotels) or a hotel; a second default for the same target is refused until asked to replace (`replace`); copies of the old one keep their settings | `saveView` | `PERMISSION_DENIED` 403, `DUPLICATE` 409 |
| SV-4: a list opens with the address; without one, the person's start view, else their role's default (the earliest published if several roles have one), else the active hotel's, else the list's own. `view=none`: the list's own | `listViews`, `pageView` | – |
| SV-5: views exist only for who may open the list (its right; Employees also beyond the own record, as the page); a view is an address, read with the person's rights | `mayOpen` | `PERMISSION_DENIED` 403 |
| SV-6: columns in the address that no longer fit the list are ignored (the list's own columns) | `parseColumns` | – |
| SV-7: changes with the view's version; a personal view of someone else is "not found" | `forChange` | `VERSION_CONFLICT` 409, `NOT_FOUND` 404 |

## Adding a list (a later module)

1. Its entry in `VIEW_LISTS` and the list key in the `saved_views_list` check (migration).
2. The page reads `pageView(ctx, key, searchParams, hotel)`; the list renders its columns from `columns` (table and phone cards) and puts a `ViewButton` in its filter row with `hrefFor` (its own address builder).
3. The list's name in `views.list-…`.

## Tests

`packages/core/tests/views.test.ts` (4), `apps/web/tests/views-routes.test.ts` (1), `apps/web/e2e/views.spec.ts` (2).

## After review 04 (1 Dec 2026; rules X-18, X-19)

A hotel's default view is given to who holds the list's right in that hotel (for Employees: beyond their own record); naming another hotel gives nothing. The same view sent twice at once is one view; a second start view made at the same moment answers `VERSION_CONFLICT`; a default that exists answers `DUPLICATE` on its role or hotel.

## Review 04, small points (rule V-12; fix round of 1 Dec 2026)

- A person keeps at most `views.maxPerPerson` (50) views of their own, over all lists: `saveView` counts under an advisory lock per person and answers `VIEW_LIMIT` 409 (detail code: the limit). Defaults for a role or a hotel do not count.
- Two views made the start view at the same moment answer `VERSION_CONFLICT` for one of them (`uniqueRuleOf`, since part 1); now with a same-moment test.
- The Employees list takes the rows per page of the saved view (`pagingOf(fromView)`), as Tasks and Users do.
- Tests: `views.test.ts` ("review 04: small points of saved views").

## Review 05 fixes (1 Dec 2026; F-38)

The limit of a person's own views counts only views of lists the person can still open; views of other lists take no place (they stay, and their owner can delete them).
