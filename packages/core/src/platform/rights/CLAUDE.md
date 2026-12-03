# rights (catalogue, tables and engine, 18 Nov 2026)

## Owns

Who may do what: the permission catalogue, roles, grants and protected fields. Source: `../../../../../docs/plans/architecture-permissions.md`; tables: area 01 of the data model; plan: `../../../../../docs/plans/foundation.md` B1 and B2.

- `catalogue/<module>.ts`: the 212 permissions (39 sensitive), one file per module, with flags and default profiles. `catalogue/protected-fields.ts`: 21 maskable fields with their reveal rule. `catalogue/roles.ts`: the nine standard roles and the seeded custom role GROUP_MANAGER.
- `catalogue/levels.ts`: `levelOf(key)`: READ, EDIT or APPROVE for every permission (decision D-7). Keys not named there are EDIT; the file lists the READ and APPROVE ones per module.
- `visibility.ts`: which accounts an administrator may see through a right (`managedUnits`, `visibleUsersWhere`, `assertUserVisible`; `openAssignment`, `openGrant`, `withinUnits` for filters); used by session administration and the access module. Rules V-1 and V-2 under "Rules".
- `seed.ts`: `seedCatalogue(ownerUrl)`, run by `pnpm db:migrate` as the owner. Idempotent.
- `engine/`: the authorisation order of the permissions document, §d.
  - `compute.ts`: `computeEffectiveGrants(inputs)`, a pure function: roles with hotel exceptions, individual grants, further sources (representation, from step 3), denies, support limits, prerequisites. It also records `groupWideKeys`: the unit-level rights that come from a group-wide source. `intersectGrants(admin, viewed)` for view as user: a right both hold, with the reach they share; "all records" includes own, department and summary, so the result is the viewed person's rights, never more than the admin's. A right the admin holds only for their own records or department is not part of the view (V-8); a summary is, when both hold it.
  - `load.ts`: reads a person's active grant rows in system scope (the request's scope isn't known before) and computes. For a support account it keeps only rows that come from a support access (and denies): a role or right that reached the account any other way gives nothing (P-9).
  - `context.ts`: `buildAuthContext(userId)` (refuses unknown, system, deactivated and inactive support accounts; for a support account it sets `supportAccessGrantId` from the running grant), `buildViewAsContext(admin, view)` (the viewed person's context with `intersectGrants` and `viewAs` set; called by `modules/auth` `contextForSession`), `scopeOf(ctx)` for `withScope`, `actorOf(ctx, unitId?)` for audit (for a support account with access in several hotels an entry names the access of its own hotel, R-16); grants cached 60 s under (user, rights version, Berlin date), and never past the earliest end among them (R-18).
  - `context.ts` also: `grantsOfAccount(userId, now)` and `coversOwnRecords(grants, unitId, keys)` for "who can be given this?" (tasks, K-2): another person's grants from the same computation and cache as their own context. Call `grantsOfAccount` before a transaction is opened, never inside one.
  - `authorize.ts`: `authorize(tx, ctx, key, target)` (unit, module stage, permission, record rule; refuses every write during a view as user), `can` (the same check for showing parts of a screen; during a view it answers for the viewed person and must not decide a change), `scopeFilter(tx, ctx, key, entityRule)` for lists; `nothing(rule)` is its "may list nothing" condition (R-15).
  - `fields.ts`: `protectFields(tx, ctx, rows, protections)` returns the rows without hidden values and the `meta.hiddenFields` list; `canReveal`, `mayEditField`. In a view as another person "the subject sees their own value" does not apply: the value shows only if the viewing admin may reveal it, and the access log names the admin and the view (V-9).

## Model

- `permissions`, `protected_fields`: seeded, read-only for the app role.
- `roles` (STANDARD rows locked by trigger), `role_permissions`, `role_unit_permissions` (a hotel's exception; unit-owned, RLS).
- `role_assignments` (with `acting`, a label, since 19 Nov 2026), `permission_overrides`, `support_access_grants`: user-level; scope in `scope_type` + `scope_unit_id` / `scope_unit_group_id`; never deleted, ended or revoked instead.
- `field_mask_rules`: central row (unit null, readable by all, writable at group level) or one per unit.
- `view_as_sessions`: one active per admin.

## Rules

- A standard role's permissions are the catalogue defaults of its profile; they change only by changing the catalogue (and the document) and deploying.
- A record scope must be in the permission's `allowed_record_scopes` (`RECORD_SCOPE_NOT_ALLOWED`).
- A role is only for its `allowed_account_kinds` (`ROLE_NOT_ALLOWED_FOR_ACCOUNT`); scopes beyond one unit only for roles with `allows_group_scopes` (`SCOPE_NOT_ALLOWED_FOR_ROLE`) and with a reason.
- S-1 (review 01, F-08; decided 20 Nov 2026): a Super Admin "remains" with a group-wide Super Admin role that runs now, has no end date and is not ended, on an account whose status is ACTIVE (an invited account has never signed in). The last one that remains can't be ended, given an end date or deactivated (`LAST_SUPER_ADMIN`). Triggers `app.keep_last_super_admin` (role assignments) and `app.keep_last_super_admin_account` (users) hold the rule and take one transaction lock, so two changes at the same moment are checked one after the other; `lastingSuperAdmin(now)` in `modules/access/granting.service.ts` is the same filter for the services.
- An individual GRANT of a sensitive permission needs a reason and an end date (`REASON_REQUIRED`, `END_DATE_REQUIRED`); a DENY needs a reason.
- Every change to a person's grants, and every change to a role they hold, bumps `users.rights_version` (the permission cache key).
- A protected field's reveal rule may need several permissions together (payroll amounts also need `hr.salary_view`) or a record scope (MAX amounts need `max.view` with ALL).
- R-19 (decided 20 Nov 2026): a change for a unit outside the person's area, or for a unit that does not exist, is `NOT_FOUND` (404), like reading one record. Only a list asked for another unit answers `UNIT_OUT_OF_SCOPE` (403). The hotel switcher keeps its own 403.
- R-17: a hand-given sensitive right without an end date does not count (it can only exist from before the right became sensitive). `pnpm db:migrate` prints how many there are.
- V-1 (review 01, F-01): for records without a hotel (accounts, sessions) a right reaches "the whole group" only when the right itself comes from a group-wide grant and counts in every unit (`managedUnits(...).all`). Another group-wide grant, such as the owner profile or one group-level right, does not widen a right held in single hotels. Never use `grants.groupLevel` for this.
- V-2 (F-09, decided 20 Nov 2026): an account is in a hotel manager's area only if everything it holds lies in the manager's hotels: role assignments and individually granted rights, running or planned (not ended, not run out, not revoked). An account that holds anything wider, or nothing at all, is visible only with `all`.
- Checked in core, not in the database: who may grant what (cross-property, central-only keys, no self-grant, no sensitive right the grantor lacks). These checks and every write to the grant tables are in `modules/access` (`../../modules/access/CLAUDE.md`).

## Errors

| Code                                   | HTTP | When                                                                                                    |
| -------------------------------------- | ---- | ------------------------------------------------------------------------------------------------------- |
| `STANDARD_ROLE_LOCKED`                 | 409  | The app tries to change a standard role or its permissions                                              |
| `RECORD_SCOPE_NOT_ALLOWED`             | 422  | A record scope the permission doesn't allow                                                             |
| `ROLE_NOT_ALLOWED_FOR_ACCOUNT`         | 422  | A role for the wrong account kind                                                                       |
| `SCOPE_NOT_ALLOWED_FOR_ROLE`           | 422  | A group scope on a role that isn't a group role (plan: `GROUP_SCOPE_NOT_ALLOWED`; mapped by the engine) |
| `LAST_SUPER_ADMIN`                     | 409  | Ending the last group-wide Super Admin                                                                  |
| `REASON_REQUIRED`, `END_DATE_REQUIRED` | 422  | Sensitive grant without reason or end date                                                              |

These are raised by database triggers as message text; the engine maps them to `AppError` when it is built.

## Tests

`packages/core/tests/unit/catalogue.test.ts` (catalogue against the document's counts and rules), `tests/unit/engine-compute.test.ts` (grant computation, and 300 random grant sets proving a list and its detail check agree), `tests/rights.test.ts` (database rules, seed, RLS), `tests/engine.test.ts` (scopes over time, dates, module stages, refusals, protected fields), `tests/access.test.ts` (levels; granting through the services). From review 01: `tests/review-rights-engine.test.ts`, `review-rights-view.test.ts`, `review-rights-seed.test.ts`, `unit/review-rights-compute.test.ts`; visibility in `review-access.test.ts` (AC1, AC3) and `review-auth-findings.test.ts` (A10).

## Pitfalls

- Module stages: `platform` and `admin` are always available. `hr` and `tasks` have stages but are never OFF (decision D-2); a unit without their row counts them as live, so tests that build a context by hand pass `stages: new Map()`.
- The order of refusals is unit, module, permission, record. A test that expects `PERMISSION_DENIED` on a switchable module gets `MODULE_DISABLED` first unless the module is live in that unit.
- DEPARTMENT grants pass for nobody until step 3 fills `ctx.headedDepartments`.
- Never write `{ OR: [] }` for "no rows": Prisma drops an empty OR once it sits inside an AND, and the list shows everything. Use `nothing(rule)` or `{ <field>: { in: [] } }`. A module adds its own conditions with `{ AND: [await scopeFilter(...), mine] }`.
- `loadEffectiveGrants` uses system scope by design. Don't copy that pattern: it reads grant rows and unit ids only.

- Don't add a `unit_id` column to a grant table: the tenancy guard would force RLS onto it, and the engine reads grants before the scope is known.
- The seed never overwrites GROUP_MANAGER's permissions or the salary mask text after creating them: they belong to the Super Admin.

## Review 06 fixes, part 2 (2 Dec 2026; F-11)

`worksInUnit` counts a role until its end (`valid_to`, or `ended_at` set for a later day), not only while it has none, and roles that follow each other without a gap as one stretch over the period. The rights engine already counted planned ends this way; the two now agree.

Review 06 fixes, part 4 (F-12): the apartments right carried over by the review 05 round from a module-wide technology grant that reached only some records is taken back by the migration `review_06_fixes`; a hotel's exception on the old key is moved in the system scope. Probe M2.

## Review 07 fixes, part 3 (2 Dec 2026; F-20)

R-18 holds for rights passed on in a representation too: `loadEffectiveGrants` counts the end of each running representation, and the end of the represented person's own rights, among the ends a cached result may not outlive (`representationSources` answers them as `until`). Before, a substitute kept the rights up to a minute after the end. Test: `review-07-fixes.test.ts`.

## Review 08 fixes, part 4 (3 Dec 2026; F-23)

The grants record the rights version of each person the account stands in for (`actingForVersions`, from `representationSources`); a cached copy is used only while those versions are unchanged, so a right taken from the person stood in for stops passing to the substitute at once. Probe P-CA. The explicit yes of 3 Dec 2026 (fix plan, decision 4).
