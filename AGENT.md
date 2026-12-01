# Elisapart portal — code rules

One repository for the whole portal: the mobile-first web app (PWA) for every role, its API under `/api/v1`, and a background worker. Architecture: `../docs/ARCHITECTURE.md` (approved plan: `../docs/plans/architecture.md`). Built so far (19 Nov 2026): the scaffold, the local part of step 0, slice 1a (identity, units, rights and platform core with their database rules, the rights engine, sign-in, texts in German and English, the first screens) and slice 1b: the hotel and rollout screens, the users, rights and roles screens, and group structure, support access and view as user (`../docs/STATUS.md` has the current state; plans: `../docs/plans/foundation.md`, `../docs/plans/foundation-1b.md`). Hosting (Docker, AWS, backups, Sentry) waits for the client's AWS account.

The kit's default is two repositories (Express API + Next.js panel). This project departs from it (`../docs/DECISIONS.md`, 17 Nov 2026): Next.js only, with all domain code in `packages/core` so a separate API stays possible.

## 1. Architecture

- **Modular monolith:** `apps/web` (Next.js 16: pages and route handlers), `apps/worker` (Node process running pg-boss jobs), `packages/core` (`@elisapart/core`: all domain code and the only code that touches the database).
- **core is the only database layer.** Route handlers, server components and job handlers call `core` with an actor context. They never import Prisma, `src/generated` or `pg`. Every rights check and every audit write happens in `core`, so a page, an API call and a job pass the same rules.
- **Functions, not classes:** services are exported functions. Classes only for errors (`AppError`) and infrastructure adapters (storage, e-mail, push, OCR, PMS).
- **Zod at the boundary:** every route validates body, query and params with a schema from `core`; the same schemas build the OpenAPI document.
- **Prisma 7 + PostgreSQL 16** through `@prisma/adapter-pg`. Rules that must hold whoever writes the row (numbers, ledgers, frozen months, uniqueness across rows, row-level security) live in SQL in `packages/core/prisma/sql/*.sql`, applied by a migration.
- **Tenancy (architecture §3):** every hotel- or Central-owned row has `unit_id`. Two locks:
  1. `core` resolves the actor's units once per request and filters every query by them.
  2. Every database access runs in `withScope(scope, fn)`, which sets `app.scope` and `app.unit_ids` for the transaction; PostgreSQL row-level security (enabled **and forced**) does the rest. With no scope, a query returns nothing.
- **`unit_id` means ownership and nothing else.** A table with `unit_id` is unit-owned and gets forced row-level security (the tenancy test checks every one). A column that only refers to a unit has another name: `scope_unit_id` on grants, `member_unit_id` on group membership, `active_unit_id` on sessions. User-level and group-level tables (users, sessions, roles, assignments, overrides) have no `unit_id` and no RLS; only `core` reads them.
- **Central rows** (`unit_id` null on settings, mask texts, audit): `withScope({ kind: 'units', unitIds, groupLevel: true })` for holders of a GROUP_WIDE grant; policies use `app.group_level()`.
- **`systemScope(reason)`** sees every unit. Only jobs, migrations, health checks, seeds and the rights engine's grant loader use it. Never from a request handler on behalf of a user.
- **Every service acting for a user:** the request's context (`contextForSession(session)` in routes and pages, which respects a running "view as user"; `buildAuthContext` in jobs and tests) → `withScope(scopeOf(ctx))` → `authorize` before acting, `scopeFilter` for lists, `protectFields` before returning protected values (`src/platform/rights/CLAUDE.md`).
- **Jobs (pg-boss):** queues are listed in `QUEUES` (`packages/core/src/platform/jobs.ts`); a queue not listed doesn't exist. Create a job with `enqueue(tx, queue, data)` inside the same `withScope` transaction as the data it belongs to. Handlers in `apps/worker/src/handlers.ts` call `core`; no business logic in the worker. Cron schedules in `SCHEDULES`, always in Europe/Berlin.

## 2. Folders

- `apps/web/app/`: pages per role and module; `app/api/v1/<area>/…/route.ts`: route handlers (thin: parse, call core, format), each built with `route()` from `apps/web/server/route.ts`.
- `apps/web/proxy.ts`: the Content-Security-Policy with a nonce per request, nothing else. Static security headers are in `next.config.ts`.
- `apps/web/components/`: shadcn/ui and domain components (step 1). `apps/web/messages/`: `de.json`, `en.json` (step 1).
- `apps/worker/src/`: `main.ts` (start, register, schedule, graceful stop), `handlers.ts` (one per queue, returns a summary), `run.ts` (log context and the job run log around every handler).
- `packages/core/src/db/`: Prisma client (`client.ts`, internal) and `withScope` (`scope.ts`).
- `packages/core/src/platform/`: shared services: errors, ids, logger, jobs, health; later rights, audit, workflow, numbering, files, notifications, settings.
- `packages/core/src/modules/<domain>/`: `<domain>.service.ts`, `<domain>.schemas.ts`, `<domain>.types.ts`, a `CLAUDE.md` (from `../kit/templates/backend/module-CLAUDE.md`).
- `packages/core/prisma/`: `schema.prisma`, `migrations/` (hand-written SQL), `sql/` (functions, triggers, policies).
- `packages/core/tests/`, `apps/*/tests/`: Vitest.

## 3. API rules

- **Every handler uses `route({ auth, body?, query?, params? }, handler)`.** It sets the request id (`X-Request-Id`) and log context, refuses writes whose `Origin` isn't the portal (`403 ORIGIN_MISMATCH`), parses with zod (`400 VALIDATION_ERROR`, fields prefixed `body.`, `query.`, `params.`), maps `AppError`, and hides anything else behind `500 INTERNAL_ERROR` with the request id as reference. `auth` is `'public'`, `'session'` (the handler gets `session` and the rights context `ctx`), `'session-restricted'` (also a session that may only set up its security) or `'session-any'` (also a locked session: lock screen and sign-out). Return `cookies` from the handler to set them.
- Unknown `/api/v1` paths answer `404 NOT_FOUND` in the same format.

- **Success:** `{ "data": … }`; lists add `meta.pagination` (`page`, `limit`, `total`); long growing lists (audit, notifications, clock events) use `meta.nextCursor`.
- **Errors:** `{ "error": { "code", "message", "details": [] } }`, `details` always present. Throw `AppError(code, status, message, details?)`; anything else is a 500.
- **Status codes:** 400 `VALIDATION_ERROR` (one `details` entry per field: `field`, `code`, `message`) · 401 signed out · 403 a right is missing (the code names it) · 404 not found **or not in the actor's scope** (never confirm another hotel's record exists) · 409 state conflict, duplicate, `VERSION_CONFLICT` · 422 a business rule · 423 `SESSION_LOCKED` (show the lock screen, not sign-in) · 429 rate limits.
- **Hidden fields:** a field the actor may not see is left out of `data` and listed in `meta.hiddenFields` with its replacement text.
- **Safe retries:** creates are `PUT /api/v1/<things>/:id` with a client-made UUID v7; a retry returns the existing record. The route's schema refuses any other id (`newIdParams`, `newId` in `apps/web/server/auth-schemas.ts`; ids of rows created inside a body the same way). Screens make ids with `newId()` from `apps/web/lib/ids.ts`, never `crypto.randomUUID()` (version 4).
- **An id that exists already gets a declared answer** (rule X-19; review 04, decision 7). A create under an id from the page reads first and answers; when two requests arrive at the same moment, or the id belongs to a record the caller's scope hides, the insert is refused by the database. The service turns that into: the record, if this caller made it or may see it; otherwise `404 NOT_FOUND`. Never a 500, and never "this name is taken" for an id. Use `sameIdAgain(error, reread)` (`platform/same-id.ts`) in the `.catch` of the create; `isSameId` tells the id from another unique rule of the table, `isMissingReference` a row that is referred to and does not exist (`db/conflicts.ts`). A new route with `newIdParams` adds its row to `packages/core/tests/rule-same-id.test.ts`, or that test fails.
- **Session lost while working:** `api()` in `apps/web/lib/api.ts` sends the browser to `/lock` or `/login` when a call answers `SESSION_LOCKED` or `UNAUTHENTICATED`, with `next` (come back here) and `unsaved=1` when a change was being sent; those screens then say "not saved". Screens need no handling of their own. Sign-in's own calls (`/auth/…`) and background polls are left alone.
- **Pages keep real status codes.** A page that calls `notFound()` or redirects must answer 404 or 307, so there is no `loading.tsx` around the pages: with one, Next.js starts sending the frame first and the status is 200. `app/(app)/not-found.tsx`, `forbidden.tsx` and `error.tsx` are the portal's own pages (COM-23, slice 2a), all built on `components/errors/error-state.tsx`.
- **What a page answers when it refuses** (rules EP-1, EP-2). A single record the person may not see, or that does not exist: `notFound()` (through `orNotFound`), 404; the page never says which. A page of the menu the person holds no right for, or whose module is off or not live for the hotel they look at: `requirePage()` from `apps/web/server/pages.ts`, which answers 403 with `forbidden()`; `forbidden.tsx` then says "no access" (naming the section, never a record) or "module not enabled". `forbidden()` needs `experimental.authInterrupts` in `next.config.ts`.
- **One list of pages** (rule N-1): `packages/core/src/platform/navigation/pages.ts` (`PAGES`, `CREATE_TYPES`) names each page of the menu with its right and its module. The session overview works the menu out from it on the server (`menu`, `create`, `createIn`), `requirePage()` guards with it, and the shell only draws what it is sent (`ENTRIES` in `components/app-shell.tsx`, `lib/pages.ts` for the names). A new page of the menu is added in those three places; nothing in the client decides by a right.
- **Lists** (rules LS-1 to LS-3, slice 2a; helpers in `packages/core/src/platform/lists.ts`). A list that pages reads its request with `pageRequest`, counts first and takes its page from `pageWithin`: a page beyond the last is answered with the last, and the answer names the page it shows. A list that can be sorted takes `sort` (one name of a fixed set the module exports, `-` in front for descending) through `sortOf`, which refuses anything else with 400; its answer carries `sort`. A search word goes through `likeText`, so `%` and `_` are plain characters. An id from outside is checked with `isUuid` before it reaches a query (pages: `if (!isUuid(id)) notFound()`; a filter that is no id finds nothing). A list that grows without end (a log, a history) is read newest first with a marker (`encodeCursor`, `decodeCursor`) and answers `meta.nextCursor`; the screen reads it with `apiPage()` and `useMore`.
- **Dates and times from a form** (rule DT-1): a day arrives as `YYYY-MM-DD`, a clock time as `HH:mm`, both meant in hotel time; the route's schema refuses anything else, which is also how a mistyped date in a field is refused. A clock time that does not exist on the night the clocks go forward is refused (`VALIDATION_ERROR`, reason `no_such_time`), never moved by an hour.
- **Body size:** a route reads at most `MAX_BODY_BYTES` (256 KiB, `apps/web/server/route.ts`) and answers `413 PAYLOAD_TOO_LARGE` beyond it, before the body is read in full. A route that needs more (file uploads) says so with `maxBodyBytes`.
- **Concurrent edits:** updates send `version`; stale → `409 VERSION_CONFLICT`.
- **A change request changes only what it sends.** In a `PATCH`, a field that is left out stays as it is; a field sent as `null` is removed. The schema marks such fields `.optional()` and the service tells `undefined` from `null` (review 03, F-07; first applied to tasks, rule K-6). Routes written before this rule are brought in line when they are next opened.
- **Long work** (reports, exports, imports): `202` with a job ID; the user is notified when it's ready.
- **Writes go through `/api/v1`.** No Server Actions for writes, so every write has one rule set and one error format. Server components may read through `core` with the same actor context.
- **Prisma errors are not mapped:** check first (unique, foreign key, missing row) and throw an `AppError`. A database rule that fires anyway (trigger, check) raises an UPPER_SNAKE message (e.g. `UNIT_CODE_FIXED`) that `core` maps to its `AppError`.

## 4. Data integrity

- **Audit:** every audited change calls `writeAudit(tx, actor, …)` in its own transaction. The three logs in schema `audit` (entries, sensitive_access, security_events) are append-only for everyone: the app role has INSERT and SELECT, a trigger refuses UPDATE and DELETE for every role, and another refuses TRUNCATE on the three tables (not on a single monthly partition). `entries` and `sensitive_access` carry `unit_id` and are read under row-level security. `security_events` has no hotel and no row-level security: who sees which events is decided in code (`visibleUsersWhere`); sign-in itself reads the log in a scope without units, which is why a database rule for it needs a scope of its own first (open, review 01 F-22). Insert into them with `createMany` (no read-back): a hotel-scoped actor may write a group-level entry but not read one.
- **Process numbers:** `allocateProcessNumber(tx, …)` inside the record's transaction; types only from `PROCESS_TYPES`.
- **Settings:** define with `defineSetting` in `platform/settings/catalogue.ts`, read with `getSetting(tx, DEFINITION, { unitId })`, change with `setSetting` (new row, old rows stay).

- History is never rewritten (spec §2): ledgers and evidence are append-only (the migration revokes `UPDATE` and `DELETE` from `elisapart_app`); corrections are new rows.
- Money and stock change only through one effect helper per ledger, which writes the movement and the balance together, under a lock, inside the caller's transaction.
- **Reads in one transaction run one after another**, with `inOrder([() => …, () => …])` from `db/scope.ts`, never `Promise.all`: a transaction has one connection, so parallel reads only queue there, and pg refuses that from pg 9 on (today the warning "Calling client.query() when the client is already executing a query"). Lint refuses `Promise.all` in core.
- A write that touches several tables runs in one `withScope` transaction; jobs and notifications it causes are enqueued in the same transaction.
- **History, comments and read and understood on a record** (slice 2d; `platform/audit`, `platform/comments`, `platform/acknowledgments` and their `CLAUDE.md`): a record type gets them by an access answer in `platform/registry/access.ts` (the record's own detail check) and the buttons in its header (rule U-14). Comments take more types through `COMMENT_TYPES`. Exports (`platform/exports`) answer 202 with a job; the worker makes the file with the person's rights rebuilt when it runs. Package `write-excel-file` (Excel) since slice 2d.
- **Files on a record** (slice 2c; `packages/core/src/platform/files/CLAUDE.md`): a record type gets files by one place in `platform/files/places.ts` (who may see, add, manage; kinds; retention category) and `<FilesBlock>` on its page. A file has no rights of its own. Bytes go through the storage adapter (`storage.ts`: local folder, memory in tests; S3 with the hosting) and the virus scanner adapter (`scanner.ts`); upload routes read raw bytes with `readBytes` and name their limit.
- **One way in and one way out for a file** (rule X-20; review 04, decision 7; `platform/files/attach.ts`). A file comes onto a record only through `attachFile` (an upload, "use the existing file") and leaves only through `detachLink` (removed by a person, removed because a virus was found). The place's own steps (`onLinked`, `onUnlinked`, `onChanged`) take who acts as a `FileActor`, a person or the system, so they run for both. Never write `file_links` anywhere else. A place with one file (`many: false`) is never offered another record's file. A new place adds its row to `packages/core/tests/rule-file-paths.test.ts`, or that test fails.
- **A read is cut by the right, not by the database scope** (rule X-18; review 04, decision 7; found by three reviews in a row). `withScope(scopeOf(ctx))` lets a person reach every hotel they hold *any* role in. Which rows a list, a count or a record's parts show is decided by the hotels where the reader holds *the right for this read*: `unitsWhere(ctx, right)` (`platform/rights/engine/authorize.ts`) for a unit right, `holdsGroupRight(ctx, right)` for a group right, `scopeFilter` where record scopes (own, department) matter. `authorize(..., { unitId: 'ANY' })` only answers "may they open the page at all"; it never narrows the rows. A record's history names its hotels in `recordAccess` (`historyUnits` is required). A record of another hotel answers `404`, a reader without the right anywhere `403`. A new record type adds its row to `packages/core/tests/rule-reads.test.ts` (a reader who directs hotel A and is only an employee in hotel B), or that test fails.
- **Telling people** (slice 2b; `packages/core/src/platform/notifications/CLAUDE.md`): a module adds its event to `events.ts` (group, texts in German and English, what a push may show) and calls `notify(tx, …)` in the transaction of its change. The worker decides who may see it, writes the Info Board and plans the pushes. Push goes through an adapter (`push-transport.ts`: memory in tests, log without keys, web-push with the VAPID keys), as mail does.
- Status changes write a state-transition row in the same transaction; rights and user changes write an audit row.
- Money in integer cents (`BigInt`); other quantities `Decimal(12,3)`; dates without time as `date`; moments as `timestamptz`; the unit's time zone (Europe/Berlin) for day boundaries.
- No business value in code: limits, windows, prices and reminder offsets are `Setting` rows with the spec's defaults.
- **Two requests at the same moment.** A check that reads first and writes afterwards does not hold alone: back it with a unique index or a conditional write, and turn the database's refusal into the answer the check would have given (`isUniqueViolation` in `packages/core/src/db/conflicts.ts`). A raw database error must never reach the caller as a 500 for something foreseeable. The order is always **lock, then read, then check, then write**: take the row lock that stands for the thing being changed (`lockUnit`, `lockPerson`, `lockOpenSession`) before reading what the check looks at. "Read, check, then lock" lets two requests pass the same check (review 02).
- **One register of record types** (rule X-10; `packages/core/src/platform/registry/record-types.ts`). A table that points at "any record" (`entity_type`, `entity_id`) takes only registered names: `writeAudit`, `recordSensitiveAccess` and `allocateProcessNumber` take a `RecordType` and refuse anything else, and the database has a check on each such column. A new kind of record is added to `RECORD_TYPES`, and a new migration renews the checks with the output of `pnpm --filter @elisapart/core exec tsx scripts/record-types-sql.ts`; `registry.test.ts` fails until the two say the same. A new table with an `entity_type` column is added to `RECORD_TYPE_COLUMNS`.
- **Master data** (`platform/masterdata`): a list of values an admin keeps (functions, categories, types) is a row in `MASTER_LISTS` (`lists.ts`), not an enum and not a table of its own unless it needs more than a name. A module that stores a value on its records names table and column in the list's `uses`, checks the value with `assertValueUsable` when it is chosen, and offers it with `GET /pick/values`. Values are never deleted.
- **One order for locks** (`packages/core/src/platform/locks.ts`; review 03, F-18 and F-19). A transaction that needs more than one takes them in this order: employee (`lockEmployee`), hotel (`lockUnit`), person (`lockPerson`; the lower id first when it needs two), session (`lockOpenSession`), role (`lockRole`), then any single record of its own (a task, a department, a task series, a master list); an approval request (`approval_requests`, `FOR UPDATE`) comes after the lock of the record it is about. Two transactions that keep one order wait for each other and never deadlock. `lockPerson` is `FOR NO KEY UPDATE`, so a row that only refers to a person ("ended by", the user of a security event) does not wait for it. Whoever ends several sessions of one person holds that person's lock (`endSessionsOf` takes it).
- **Never open a second connection inside a transaction.** `withScope`, `authTx`, `buildAuthContext` and `grantsOfAccount` each use a connection of their own; called while a transaction is open, the request holds one connection and waits for another, and ten such requests at once block the pool (found while building the fixes for review 03). Read what you need before the transaction, or with its `tx`.
- **The sweep of 26 Nov 2026** (fix plan for review 03, decision 6): every function in accounts, rights, roles, group structure, support access, sign-in and sessions, and hotels that checks and then writes. What stands for the thing checked, and where the same-moment test is:

  | Functions | Lock, before the first read | Same-moment test |
  |---|---|---|
  | `updateAccount`, `deactivateAccount`, `reactivateAccount`, `resendInvitation`, `sendPasswordResetLink` | The person | `lock-sweep.test.ts` |
  | `assignRole` (and every caller of `assignRoleTx`), `grantRight`, `revokeRight`, `restoreDefaultProfile`, `setFieldVisibility`, `endRoleAssignment`, `changeProfile` | The person; `assignRoleTx` then the role, shared | `lock-sweep.test.ts`, `review-02.test.ts`, `review-03-fixes.test.ts` |
  | `setGroupManager` | The person | `review-03-fixes.test.ts` |
  | `changeHotelDirector` | The hotel, then the person (through `assignRoleTx`) | `review-02.test.ts`, `review-03-fixes.test.ts` |
  | `deactivateRole`, `reactivateRole`, `setRolePermissions` | The role, exclusive | `review-03-fixes.test.ts`, `lock-sweep.test.ts` |
  | `createRole`, `createAccount`, `createHotel` | None: an id or a unique index decides, and the refusal is turned into the declared answer | `review-02.test.ts`, `review-units-races.test.ts` |
  | `grantSupportAccess`, `endSupportAccess`, the expiry job | The support account (a person) | `lock-sweep.test.ts` |
  | `changePassword` | The person, then the session | `review-03-fixes.test.ts` |
  | `endOtherSessions`, `adminEndAllSessions`, `completePasswordReset`, deactivating an account, ending a support access (all through `endSessionsOf`); `removeOwnDevice`, `adminRevokeDevice` | The person | `review-03-fixes.test.ts` |
  | `removePasskey`, `registerPasskey` | The person | none of its own: the lock is the one the tests above prove |
  | `reauthenticateWithPassword`, `reauthenticateWithPasskey` (lock screen, identity check) | The session | `review-02.test.ts` (T-5) |
  | `signInWithPassword` | An advisory lock on the address | `review-auth-findings.test.ts` |
  | `startViewAs` | None: the unique index "one open view per admin" decides (V-10), and its refusal is turned into `VIEW_AS_ALREADY_ACTIVE` | `review-rights-view.test.ts` (A9) |
  | Link tokens (`completeInvitation…`, `completePasswordReset`) | None: the token is used by a conditional write | `review-auth-findings.test.ts` |
  | `updateUnit`, `setModuleRowStage`, `approveGoLive`, `endParallelRuns`, the go-live job | The hotel | `review-units-races.test.ts`, `review-02.test.ts` |
  | `endOwnSession`, `adminEndSession`, `signOut`, `renamePasskey`, `updatePreferences` | None: one row, written without a check that another request could invalidate | – |
  | `createMasterValue`, `updateMasterValue`, `deactivateMasterValue`, `reactivateMasterValue`, `reviewMasterValue` (slice 2a) | The master list (`lockMasterList`, an advisory lock: the app only reads `master_lists`), then the value is read again | `masterdata.test.ts` |
  | `setDepartmentActive` (slice 2a, E-11) | The hotels that have the department switched on (lowest id first), then the department; `setUnitDepartment` takes the department shared when it switches on | `masterdata.test.ts` |
  | `editComment`, `withdrawComment` (slice 2d) | The comment row (`FOR UPDATE`); mentions are checked before the transaction | `comments.test.ts` |
  | `writeComment` (slice 2d) | None: the id decides (the same again returns it) | `comments.test.ts` |
  | `askToConfirm` (slice 2d) | The file row; people's rights are checked before the transaction | `acknowledgments-exports.test.ts` |
  | `confirmAcknowledgment`, `cancelAcknowledgment` (slice 2d) | The acknowledgment row | `acknowledgments-exports.test.ts` |
  | `requestExport` (slice 2d) | An advisory lock on the person ("one export at a time") | `acknowledgments-exports.test.ts` |
  | Build step 2, added with the fix round for review 04 (F-27): | | |
  | `createEmployee`; `updateEmployee`, `setExitDate`, `cancelExit`, `endAssignment`; `linkAccount` | The hotel; the employee; the employee, then the person | `employees.test.ts`, `review-03-employees.test.ts` |
  | `changeAssignment`, `addAssignment` | The employee, then the hotel, then the list of functions, shared (`assertValueUsable`; `changeAssignment` takes it always and reads the row's function again, MD-10) | `review-03-employees.test.ts` (a merge at the same moment, a dozen rounds) |
  | `renameDepartment`; `setUnitDepartment` | The department row; the hotel, then the department, shared, when it switches on | `employees.test.ts`, `masterdata.test.ts` |
  | `setDocumentTypeRules` | The master list, shared, then the type's rules row | – |
  | `startTask`, `completeTask`, `reviewTask`, `cancelTask`, `reopenTask`, `updateTask`, `answerItem` | The task row | `tasks.test.ts`, `tasks-2e.test.ts`, `review-03-tasks.test.ts` |
  | `updateSeries`, `endSeries`; `runRecurringTasks` | The series row; the job takes each series by itself, and a task is made once per series and day (a unique rule decides) | `tasks-2e.test.ts`, `review-04-fixes-tasks.test.ts` |
  | `updateTemplate`, `setTemplateActive` | The template row | `templates.test.ts` |
  | `closeApproval`, `cancelApproval`, deciding an approval | The approval request, after the record it is about | `approvals.test.ts` |
  | `attachFile` (every way a file comes onto a record) | An advisory lock per record and purpose (the place's limit, "one file here") | `rule-file-paths.test.ts` |
  | `uploadContent`, `updateFile`; `removeFromRecord` | The upload, then the file; the link row | `files.test.ts` |
  | `requestPersonExport`; `cancelExport` | The asker's advisory lock, the same as `requestExport`; the export row | `privacy.test.ts`, `rule-same-id.test.ts` |
  | `requestMyData`, `enterDataRequest`; `withdrawMyRequest`, `answerDataRequest`; `setPrivacyContact` | The person asked about; the request row; an advisory lock on the setting | `privacy.test.ts`, `rule-same-id.test.ts` |
  | `saveView` (a personal view); `changeView`, `deleteView` | An advisory lock per person (the limit of views, V-12), and the unique rules decide names and the start view; the view row | `views.test.ts` |
  | `setHold`, `liftHold`, `keepLonger`; `runRetentionScan` | The id decides; the hold row; the row of the due list; an advisory lock: one scan at a time | `retention.test.ts`, `review-04-fixes-files.test.ts` |
  | `executeImport`, `cancelImport` | The import row | `imports-problems.test.ts` |
  | Build step 3, part 1: | | |
  | `changeTerms`, `changeSalary`, `changeBank`; `updateOwnContact`, `changeOwnBank`; `noticeOwnChange` | The employee (`forChange`, `forOwnChange`), then the person's dated rows are read and placed; `changeTerms` then takes the list of working-time models, shared (`usableModel`) | `employees-record.test.ts` (two changes at the same moment), `rule-same-id.test.ts` |
  | `setDepartmentHead`; `endDepartmentHead` | The employee, then the hotel (the id is read again after both); the employee, then the head row | `employees-record.test.ts`, `rule-same-id.test.ts` |
  | `setWorkingTimeModelValues` | The list of working-time models, shared, then the model's values row | `employees-record.test.ts` |
  | Build step 3, part 2: `createPersonnelDocument`, `createOwnDocument`, `fileCertificate`; `updatePersonnelDocument` | The employee (the id is read again after it); the employee, then the document row | `personnel-file.test.ts` (the same id at the same moment), `rule-same-id.test.ts` |
  | `reportProblem`; `changeProblemReport`, `replyToProblemReport` | An advisory lock per reporter (the limit per day, RP-7), and the id decides; the report row | `imports-problems.test.ts`, `rule-same-id.test.ts` |
  | `addLanguage`; `changeLanguage` | An advisory lock on the code; the language row | `languages-account.test.ts` |
  | `changeProcessor`; `changeInterface`, a check's result | The service row; the interface row | `processors-interfaces.test.ts` |
  | `setErrorGroupState`, keeping an error | The error group row | `error-log.test.ts` |
  | `recordBackupRun`, `recordRestoreTest` | None: the id decides, and a row is never changed | `backups.test.ts` |
  | `savePushSubscription` | An advisory lock per account (the limit of devices, PS-3); a unique rule decides the address | `review-04-fixes-notifications.test.ts`, `rule-same-id.test.ts` |
  | `startSession` (a sign-in ends the browser's earlier sessions, S-7) | None: each session is ended by a conditional write ("still open") | `review-04-fixes-notifications.test.ts` |
  | `sendDuePushes`, `sendDueEmails`, `fireDueReminders` (jobs) | The rows they take, skipping what another run holds (`FOR UPDATE SKIP LOCKED`); a reminder in a transaction of its own | `push.test.ts`, `reminders.test.ts`, `review-04-fixes-notifications.test.ts` |

  A new function that checks and then writes gets a row here and a same-moment test.

## 5. Prisma and migrations

- Primary keys `String @id @db.Uuid`, set by `newId()` (UUID v7) or by the client; join tables use composite keys.
- Fields camelCase in Prisma, `@map`ped to snake_case; tables `@@map`ped to snake_case plurals; enums `@@map`ped to snake_case.
- Standard columns: `createdAt`, `createdById`, `updatedAt`, `updatedById`, `version`, `archivedAt`; append-only rows have `createdAt` (and `createdById`) only.
- Index foreign keys and the columns lists filter by.
- **Migrations are hand-written SQL** in `packages/core/prisma/migrations/<YYYYMMDDHHMMSS>_<name>/migration.sql`. Never `prisma migrate dev`. Each migration that adds a tenant table also enables **and forces** row-level security and adds its policy (`app.unit_in_scope(unit_id)`); the tenancy test fails otherwise. If a migration changes a function, trigger or policy, change the matching `prisma/sql` file in the same commit.
- After writing a migration, check it matches the schema: `pnpm --filter @elisapart/core exec dotenv -e ../../.env.development -- prisma migrate diff --from-config-datasource --to-schema prisma/schema.prisma --script` must print an empty migration.
- **Schemas:** `public` (app tables), `audit` (logs; both are in the Prisma schema), `audit_parts` (monthly partitions, no rights for the app role), `pgboss` (jobs). Add `@@schema` to every model and enum.
- **The permission catalogue is code** (`packages/core/src/platform/rights/catalogue/`, from `../docs/plans/architecture-permissions.md`). `pnpm db:migrate` seeds it as the owner into `permissions`, `protected_fields`, the standard `roles` and their `role_permissions`, which the app role can only read. Change the catalogue file and the document together.
- **Times are UTC on every connection.** The Prisma pg adapter reads `timestamptz` as UTC, so the app client forces `TimeZone=UTC` on its connections, and the local and AWS databases run in UTC. Don't open another Prisma client without that option (`src/db/client.ts`); the test "database times" fails if it is missing.
- Two database roles: `elisapart_owner` runs migrations, `setupJobs` and the catalogue seed; `elisapart_app` is what web and worker connect as (not owner, no `BYPASSRLS`).

## 6. Testing

- Vitest. Integration tests run against a real local database whose name contains `test` (the global setup refuses anything else); the setup drops and rebuilds it from the migrations before the suite.
- Test `core` directly (most tests); route handlers by calling the exported function with a `Request`; flows end to end with Playwright on a phone viewport.
- `pnpm e2e` builds the web app, rebuilds the test database, starts the app on port 3918 (`apps/web/scripts/e2e.mjs`), runs `apps/web/e2e/` and stops that server. It is not part of `pnpm test`. Each spec signs in through the screens; fixtures come from `e2e/global-setup.ts`.
- Every text key a page uses must exist in `apps/web/messages/de.json`; the typecheck enforces it (`apps/web/global.d.ts`). Build keys from a value only with a `has()` check and a fallback.
- Every new route and rule gets tests: happy path, validation, permission, **another unit's data**, wrong state, duplicate or retry.
- **"Another unit's data" is tested with a reader of two hotels**: the right in hotel A, only the employee profile in hotel B. A reader of one hotel proves the database scope, not the rule (review 03 F-03 and review 04 F-14 were both found by the second kind).
- **A test's name says what it proves, and the test proves it.** "The same id twice at the same moment" makes the two requests meet: `Promise.all` alone often lets one finish before the other starts, so the test either runs a dozen rounds and is seen to fail before the fix, or holds a lock both need until PostgreSQL reports both waiting (`atTheSameMoment` in `packages/core/tests/helpers.ts`); "nobody else's data" first makes somebody else's data (review 04, section 9).
- **The three rule tests** (`rule-reads`, `rule-same-id`, `rule-file-paths`) each walk a list that is compared with the code (record types, routes with `newIdParams`, file places). A new record type, create route or file place adds its row there in the same commit.
- The tenancy tests (`packages/core/tests/tenancy.test.ts`) must stay green: they prove the app role can't see another hotel's rows.
- **All test files of a package share one test database and run one after another, in no fixed order.** So: a file makes its own data and never counts on another file's; hotel codes are unique across all test files (search the tests before choosing one); only one Central exists (look it up first and create it only when there is none); a file leaves no go-live approval waiting (use a date far ahead and cancel it, or let it take effect); assertions on lists filter to the file's own records. After creating a unit call `clearGrantCache()`.
- **Green alone is not green together.** Before a commit run `pnpm check`, not only the changed file. `pnpm test` and `pnpm lint` run every package even when one fails, and fail at the end.
- **Expected failures.** A test for a known defect asserts the correct behaviour, is marked `it.fails` (browser: `test.fail()`) and carries `// KNOWN-ISSUE: <finding>` on the line above. A marked test goes green when anything in it throws, a broken setup included: when adding a marker, run the test once without it and read the failing check. When the defect is fixed the suite reports the test as unexpectedly passing; remove the marker and the comment in the same commit. `grep -rn "KNOWN-ISSUE:"` over the test folders lists what is open.
- Events written in the same instant carry the same time: sort by time, then id (ids are UUID version 7 and rise within a millisecond).
- **No test depends on today's date or the time of day.** A date a rule compares with "now" is computed, never written out: `dayFromToday(n)` from `@elisapart/core/testing` (in browser flows from `e2e/helpers.ts`) counts on the Berlin calendar, where "now plus n times 24 hours" is a day off around a clock change. Keep such dates days away from a border ("due in a week", not "due today at 23:59"), or pass the test its own `now`. A written-out date is fine where the test also sets the clock it is compared with (review 03, F-06).

## 7. Logging

- pino JSON logs (`logger` from core). Redact authorization headers, cookies, passwords, PINs, tokens, one-time codes. Never log secrets or personal data beyond IDs.
- 4xx `AppError` at `warn`, 5xx at `error`.

## 8. Definition of done

- [ ] `pnpm check` passes (format, types, lint with typescript-eslint strict, logical CSS, tests); no `any`.
- [ ] Zod schemas on every new route, registered in the OpenAPI document.
- [ ] Every query runs in `withScope`; no `systemScope` on a user's behalf.
- [ ] Tests for new routes and rules, including another unit's data; `pnpm test` passes.
- [ ] Migration hand-written, RLS forced on new tenant tables, `migrate diff` empty, applied to dev.
- [ ] Module `CLAUDE.md`, the flow in `../docs/flows/` and `../docs/STATUS.md` updated.
- [ ] `pnpm deps:check` run at the start and end of the step: no deprecated package, no known vulnerability, every package on its latest stable major unless it is in the table in §12.

## 9. Stop and ask before

- Changing `schema.prisma` beyond an approved plan, or any trigger, function or policy.
- Changing roles, permissions, sessions or the rights engine.
- Using `systemScope` anywhere new.
- Adding infrastructure (queues, caches, providers, services in Compose).
- Changing anything the payroll or tax office, owners or the reception phone see without updating their documents.

## 10. Working in this repo

| Task | Command |
|---|---|
| First time | Node 24 (`.nvmrc`), `npm install -g --allow-scripts=pnpm pnpm@12`, `pnpm install`, copy `.env.example` to `.env.development` and `.env.test`, `pnpm db:setup-local`, `pnpm db:migrate` |
| Typecheck · lint · test · all three | `pnpm typecheck` · `pnpm lint` · `pnpm test` · `pnpm check` |
| One package's tests | `pnpm --filter @elisapart/core test` |
| Apply migrations and job queues to dev | `pnpm db:migrate` |
| First Super Admin, or one more hotel | `pnpm cli bootstrap --central ZEN "Name" --hotel POT "Name" --short Potsdam --admin you@example.com "First" "Last"` (prints a single-use link; safe to run again) |
| Report a backup run (the hosting side, after every backup) | `pnpm cli ops backup-run --kind database --state succeeded --started 2026-11-30T05:55:00Z --finished 2026-11-30T06:00:00Z --location "…" --size 734003200` (`--kind files`, `--state failed --error "…"`; in production the same script with the production environment) |
| Rebuild the dev database from scratch | `pnpm db:reset` (dev and test databases only) |
| Format | `pnpm format` (Prettier; `check` runs `format:check`) |
| Right-to-left safe classes | `pnpm lint:css` (no `ml-`, `pr-`, `left-`, `text-right`…; use `ms-`, `pe-`, `start-`, `text-end`) |
| Build | `pnpm build` |
| Outdated, deprecated or vulnerable packages | `pnpm deps:check` |
| Demo database with invented hotels, people and tasks | `pnpm demo:setup` (creates and rebuilds `elisapart_demo`, writes `.env.demo`, prints the accounts and their password), then `pnpm demo` (builds the app into its own folder `.next-demo` and serves it on port 3200; it runs next to `pnpm dev`, and `pnpm e2e` or another build does not disturb it) and `pnpm demo:worker`. The dev database is not touched. `pnpm demo:dev` serves the same demo data on the same port with instant updates, for testing and fixing (run one or the other) |

- **Dev servers:** the project lead runs `pnpm dev` (web) and `pnpm dev:worker`. Never start a watcher in the background or kill anything by port. For a live check: `cd apps/web && npx dotenv -e ../../.env.development -- npx next start -p <spare>` (after a build), keep its PID, kill only that.
- **Commits:** conventional commits (`feat(units): add …`), subject in lower case. Never push or deploy.
- **Restart `pnpm dev` after a migration.** The dev server keeps its database client across hot reloads; started before a migration it does not know new columns, and pages that read them fail with "This page couldn't load" until it is restarted (review 01, F-26).

## 11. Module index

| Module | Owns | Routes | Context |
|---|---|---|---|
| `platform/jobs` | Queues, schedules, `enqueue`, deploy-time setup | – | this file §1 |
| `platform/health` | Liveness and readiness (database, job schema) | `GET /api/v1/health`, `GET /api/v1/health/ready` | – |
| `platform/job-runs` | Job run log (`job_run_logs`, insert-only), written by the worker | – (SA-16 in step 2) | – |
| `platform/context` | Request and job context for logs (AsyncLocalStorage) | – | – |
| `units` | Hotels and Central, branding, module stages, go-live, parallel runs (SA-01, SA-03, SA-17) | `admin/units*`, `admin/rollout`, `admin/settings/:key` | `src/modules/units/CLAUDE.md` |
| `platform/rights` | Permission catalogue (212 keys, each with a level: read, edit, approve), protected fields, standard roles, seed, and the engine: `buildAuthContext`, `authorize`, `scopeFilter`, `protectFields`; who sees which account (`visibility.ts`) | – | `src/platform/rights/CLAUDE.md` |
| `auth` | Sessions, password and passkey sign-in, lock, unlock, step-up, e-mailed links, own security page, session administration, view as user (SA-14), first-admin command | `auth/*`, `session/active-unit`, `account/*`, `admin/users/:id/sessions`, `admin/security-events`, `admin/sessions/:id/end`, `admin/devices/:id/revoke`, `admin/view-as*` | `src/modules/auth/CLAUDE.md` |
| `access` | Accounts, granting (role assignments, individual rights, change profile, field visibility), custom roles, the rights editor view, group structure, support access (SA-04, SA-05, SA-06, SA-22, SA-25) | `admin/users*`, `admin/roles*`, `admin/permissions`, `admin/group-structure*`, `admin/support-grants*` | `src/modules/access/CLAUDE.md` |
| `hr` | Departments (central list, switched on per hotel) and their heads, employees and their assignment to hotels, working conditions, salary, bank details and own changes (ADM-19, ADM-20, COM-20; step 3) | `admin/employees*`, `admin/departments*`, `admin/department-heads*`, `admin/working-time-models/:id`, `admin/personnel-documents/:id`, `admin/units/:id/departments/:did`, `account/employee*`, `documents*` | `src/modules/hr/CLAUDE.md` |
| `tasks` | Tasks for people: create, start, done, review, reopen, cancel, "My tasks" (COM-09 to COM-12); from templates, proof, compliance reminders, checklists, recurring series and the hourly job `tasks.recurring`, "given by me" (slice 2e) | `tasks*`, `task-assignees`, `task-templates`, `task-series*` | `src/modules/tasks/CLAUDE.md` |
| `platform/templates` | Task and checklist templates, central or a hotel's own, locked or adjustable, versions that never change, a hotel's copy (SA-09; slice 2e) | `templates*` | `src/platform/templates/CLAUDE.md` |
| `platform/approvals` | My Approvals (COM-13, COM-14): one table of requests for a decision, the sources (`sources.ts`), open, close, cancel in the source's transaction. A module hands its approvals over with one source entry and three calls (see its notes) | `approvals*` | `src/platform/approvals/CLAUDE.md` |
| `platform/mail` | Mail adapter (file, memory; SES with hosting) and account mail templates | – | `src/modules/auth/CLAUDE.md` |
| `platform/audit` | `writeAudit`, `diffChanges`, `recordSensitiveAccess`, partition maintenance | – | this file §4 |
| `platform/settings` | Setting definitions, lookup and change with history | – (`PUT /admin/settings/:key` with the engine) | this file §4 |
| `platform/numbering` | Process numbers | – | this file §4 |
| `platform/registry` | The register of record types (rule X-10): `RECORD_TYPES`, `assertRecordType`, the SQL of the database checks | – | `src/platform/registry/CLAUDE.md` |
| `platform/masterdata` | Master data: the catalogue of lists (`lists.ts`), central and local values with mapping, synonym check, deactivating and review (SA-08, ADM-79), picking a value (COM-30) | `master-lists*`, `master-values*`, `pick/values` | `src/platform/masterdata/CLAUDE.md` |
| `platform/lists.ts` | What every list shares: `pageRequest`, `pageWithin`, `sortOf`, `likeText`, `isUuid`, `encodeCursor`, `decodeCursor` (rules LS-1 to LS-3) | – | this file §3 |
| `platform/navigation` | The one list of pages and "New" types with their right and module; `navigationFor`, `pageAccess`, `pageForPath` (rule N-1) | – (read by the session overview and `accessToPath`) | this file §3 |
| `platform/languages` | The languages of the portal (SA-23): rows of `locales`, which files exist (the web app says), `textIn` / `languageIn` for core's own texts. A new language is its file in `apps/web/messages/` and its row, nothing else (LG-1) | `languages*` | `src/platform/languages/CLAUDE.md` |
| `platform/privacy` | My data & privacy (COM-21), requests for one's data, the person export (SA-24) with its parts; a module adds its part there, as it adds a search mapper | `account/privacy`, `account/data-requests*`, `admin/users/:id/data-export`, `admin/users/:id/data-requests/:rid`, `admin/users/:id/data-exports/:eid`, `admin/data-requests/:rid/answer`, `settings/privacy-contact` | `src/platform/privacy/CLAUDE.md` |
| `platform/imports` | The import helper (ADM-80): jobs and rows, the CSV reader, check then import, the types (`IMPORT_TYPES`; central list values first) | `imports*` | `src/platform/imports/CLAUDE.md` |
| `platform/problems` | "Report a problem" (COM-22): the report, its reference, the screenshot, who is told | `problem-reports*` | `src/platform/problems/CLAUDE.md` |
| `platform/error-log` | Errors of the portal: kept without personal data by the route wrapper, Next's hook and the worker (`captureError`), grouped, with the reference `E-…`; System status (SA-16): groups, environment, jobs; pruning | `system/status`, `system/errors*`, `errors/reference`, `system/test-error` | `src/platform/error-log/CLAUDE.md` |
| `platform/interfaces` | The interfaces of the portal (SA-12): the list in code, a row per interface, the regular check, outage and "restored" messages, on/off/manual for interfaces that can be off; `interfaceState` for modules | `interfaces*` | `src/platform/interfaces/CLAUDE.md` |
| `platform/processors` | The processor register (SA-28): outside services that receive personal data, documented by two files and the agreement's date; the three core services | `processors*` | `src/platform/processors/CLAUDE.md` |
| `platform/backups` | Backups as the hosting side reports them (`pnpm cli ops backup-run`), restore tests recorded by hand, the hourly watch (overdue backup, restore test due, a processor's review day) | `system/backups`, `system/restore-tests/*` | `src/platform/backups/CLAUDE.md` |

## 12. Packages

No deprecated, end-of-life or outdated packages (Rishi, 17 Nov 2026). Every package is on its latest stable major. The only exceptions are versions held back because something else doesn't support the newer one yet; each is listed here with what unblocks it, and rechecked at every step.

| Package | On | Latest | Held back because | Recheck when |
|---|---|---|---|---|
| typescript | 6.0 | 7.0 | typescript-eslint supports TypeScript below 6.1 only | typescript-eslint supports 7 |
| eslint, @eslint/js | 9.39 (maintained) | 10 | eslint-config-next pulls in eslint-plugin-react, -import and -jsx-a11y, which support ESLint 9 at most | those plugins support 10 |
| prisma, @prisma/* | 7.10 | 8.0 release candidate | 8 is not released yet | Prisma 8 is stable |
| @types/node | 24 | 26 | Matches the Node version we run (24 LTS) | We move to the next Node LTS |
| picomatch (accepted advisory) | 4.0.7 | 4.0.7 | GHSA-fc5q-39xc-vjpf (ReDoS, high) has no patched version. Reached only through lint and test tools; patterns come from our own config, never from users. Ignored by ID in `pnpm-workspace.yaml` (`auditConfig`), so every other advisory still fails the audit | A patched picomatch is released; then remove the entry |
| minimatch (override) | 11.0 | 11.0 | Forced up for GHSA-g3hv-75wg-m249 under typescript-eslint, which still asks for ^10 (`overrides` in `pnpm-workspace.yaml`) | typescript-eslint's range includes 11; then remove the override |
| effect (override) | 3.22 | 3.22 | Forced up for GHSA-7589-6fvf-x4pw (ReDoS, high) under `@prisma/config`, which pins 3.20 (`overrides` in `pnpm-workspace.yaml`). Reached only by the Prisma command line reading our own config | Prisma's own pin includes the fix; then remove the override |

- **Runtime:** Node 24 LTS (`.nvmrc`, `engines`). pnpm 12, installed with npm: corepack can't run pnpm 12 and leaves Node from version 25.
- **New releases wait a day:** pnpm 12 refuses versions published less than a day ago (`minimumReleaseAge`), a guard against hijacked releases. If an install stops on it, wait or pick the previous version; don't switch the guard off.
- **Install scripts** run only for the packages under `allowBuilds` in `pnpm-workspace.yaml`.

## 13. Screens: shared parts

Rules from Rishi's review of the demo screens (24 Nov 2026) and his manual test (25 Nov 2026). A screen never builds its own version of one of these parts. `apps/web/tests/ui-rules.test.ts` checks them in the source and `e2e/layout.spec.ts` in the browser, so a breach fails `pnpm check` or `pnpm e2e`.

| Rule | What | How |
|---|---|---|
| U-1 Dropdowns | Every single-choice dropdown has the same arrow, 12 px from its end edge, and its text never runs under it, in light and dark | A plain `<select>` with `selectClass` (`components/admin/form.tsx`). The arrow comes from one rule in `app/globals.css` and the token `--select-chevron`. Never set `appearance` or draw an arrow on a screen |
| U-2 Pager | Every list that pages shows the same pager: "1–25 of 120", rows per page (10, 25, 50, 100; 25 to start), first, previous, "page 2 of 5", next, last. A list from the server keeps page and size in the address, so back and a shared link land on the same page. From tablet width up the pager stays at the bottom of the screen while the list is longer than the screen; on the phone it sits at the end of the list as two full rows: the range and the rows per page at the two ends, then the steps from edge to edge with "page 2 of 5" between them. Lists scroll with the page, never in a box of their own (one scrollbar, works at every screen size and zoom) | `<Pagination>` (`components/admin/pagination.tsx`) with `hrefFor`, or `onChange` for a list already in the page; `on="page"` when the list is not in a card. Pages read `page` and `limit` with `pagingOf` and write them with `setPaging` (`lib/paging.ts`). A list service caps a page at 100 and starts at 25 |
| U-3 What stays in place | The sidebar and the top bar (with the view banner and the phone menu) never scroll away. From tablet width up, the search, filters or tabs above a list stay under the top bar while the list scrolls, and a table's column headings stay right below them; on the phone filters scroll with the page | `AppShell` (sticky sidebar and top, measures `--shell-top`); wrap a list's search form or tabs in `<ListToolbar>` (measures `--toolbar-height`) and give every `<thead>` `stickyHeadClass` (both in `components/admin/list-toolbar.tsx`). A table in a box that scrolls sideways cannot pin its headings; mark it with a `U-3 exception` comment saying why (today only the rollout matrix). The window scrolls, not an inner box, so the phone's address bar and full-page screenshots keep working |
| U-4 Rows that open | A table row that opens a record or a sheet opens from anywhere in the row, shades on hover and ends with an arrow; a row that opens nothing has no arrow. Selecting text in a row does not open it; ⌘/Ctrl-click opens a new tab | `<ClickableRow href>` or `<ClickableRow onOpen>` with `<RowArrow />` as its last cell (`components/admin/clickable-row.tsx`); the first cell keeps a real link or button to the same target |
| U-5 Create buttons | A screen's create actions ("New task", "Add user") sit at the top right of the page header, the main one last and filled, others outlined; never below the list | `actions` of `<PageHeader>` |
| U-6 Empty lists | The main list of a screen that has no rows shows one block in the middle of its card: an icon that fits the list (a check for "nothing to do", a crossed search for "no match", the list's own icon otherwise), one sentence, a second line where it helps and at most one action. A filtered list offers "Reset filters". The column headings of an empty table are not shown, and neither is the pager. A short list inside one section of a longer page keeps a one-line note | `<ListEmpty>` (`components/admin/list-empty.tsx`; design: ListState · ListEmpty); `on="page"` when the list is not in a card. Give the table `md:table` only when it has rows |
| U-7 Filter rows | In the row above a list the search box comes first and is the widest; the dropdown filters follow it. The same order on every list, so the eye finds the search in the same place | The search `<Input type="search">` is the first control of the `role="search"` form, in a grid whose first column is `minmax(0,2fr)` |
| U-8 Create forms | A create form starts fresh every time it is opened: empty, without the errors or the typing of the last time, and its hotel field stands on the hotel chosen in the top bar (the first hotel when "All hotels" is chosen). A record page is titled with the record's own name (the person, the task), not with the kind of data | Set the form's values in the function that opens the sheet, not only in `useState`: the list stays mounted when the hotel changes or the sheet closes |
| U-9 Sorting | A table is sorted by pressing a column heading; pressed again the order turns round, and an arrow shows the column and the way. A list shown as cards (every list on the phone, My Tasks on every width) offers the same choice as a dropdown "Sort by". The order is in the address (`sort`), so back and a shared link keep it, and the server sorts | `<SortHeading>` and `<SortSelect>` (`components/admin/sort.tsx`); the page reads the address with `sortParam(one('sort'), <THE_LIST>_SORTS)` (`lib/paging.ts`), the screen takes the current order from `list.sort` |
| U-14 Record panels (slice 2d) | A record's history opens from "History" in its header as a drawer (desktop) or full-screen sheet (phone), never as a list in the page: newest first, "Load more", filter by field. Comments open the same way from "Comments (n)" | `<HistoryButton type id />` (`components/history/history-panel.tsx`), `<CommentsButton type id record count />` (`components/comments/comments-panel.tsx`); the type needs an access answer in core `platform/registry/access.ts`; entries read with `useEntryText()` (`components/history/entry-text.ts`) |
| U-10 "More" | A list that grows without end (log of views, history of support access, an account's security log) shows its newest part and a "Load more" button that adds the part before, as long as there is one. Nothing is cut off silently. Lists that page use the pager (U-2) | `useMore(first, firstCursor, load)` and `<More>` (`components/admin/more.tsx`); `load` calls `apiPage()` |
| U-11 Date and time fields | A date is typed or picked as DD.MM.YYYY and a time as HH:MM in 24-hour form, in every language and browser. Short forms ("5.3.27", "930") are completed when the field is left; a text that is no date is said under the field and is never saved or silently dropped. The calendar starts on Monday and works with the arrow keys. Never the browser's own `type="date"`, `type="time"` or `datetime-local` | `<DateField>`, `<TimeField>`, `<DateTimeField>` (`components/ui/date-field.tsx`); rules for typed text in `lib/day-input.ts`. The value is `YYYY-MM-DD` / `HH:mm`, `''`, or the text as typed, which the server refuses |
| U-13 Picker | A person or a value of a list is picked in one way: the field looks like a dropdown and opens a sheet (a dialog on desktop, from the bottom edge on the phone) with a search box, the results with a second line (department, address, "Local"), "Load more" while there are more, and "Nothing found." A tap on a row chooses it. A plain `<select>` stays for short fixed choices (status, hotel, role). Never a dropdown that loads "all people" | `<PickerField>` with a `load(q, cursor)` (`components/ui/picker.tsx`); for a value of a master list `<ValuePickerField listKey unitId>` (`components/masterdata/value-picker.tsx`). The server searches and hands out in parts (rule PK-1: `PickQuery`, `PickPage`, `pickLimit`, `afterName` in `platform/lists.ts`; routes take `pickQuery` from `server/pick-schemas.ts`). `listLoader(items)` only for a list the page already holds |
| U-12 Bottom sheet | What slides up from the bottom edge on the phone (the menu's "More", the picker) is one part: a handle, a title with a close button, its content scrolling inside, at most a row of buttons at the bottom; from tablet width up it is a centred dialog. A tap beside it or Esc closes it | `<BottomSheet>` (`components/ui/bottom-sheet.tsx`) |

When a screen needs a shared part that does not exist yet, build it once in `components/` and add a row here.
