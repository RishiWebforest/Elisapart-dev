# rights (catalogue, tables and engine, 18 Nov 2026)

## Owns

Who may do what: the permission catalogue, roles, grants and protected fields. Source: `../../../../../docs/plans/architecture-permissions.md`; tables: area 01 of the data model; plan: `../../../../../docs/plans/foundation.md` B1 and B2.

- `catalogue/<module>.ts`: the 212 permissions (39 sensitive), one file per module, with flags and default profiles. `catalogue/protected-fields.ts`: 21 maskable fields with their reveal rule. `catalogue/roles.ts`: the nine standard roles and the seeded custom role GROUP_MANAGER.
- `catalogue/levels.ts`: `levelOf(key)`: READ, EDIT or APPROVE for every permission (decision D-7). Keys not named there are EDIT; the file lists the READ and APPROVE ones per module.
- `visibility.ts`: which accounts an administrator may see through a right (`managedUnits`, `visibleUsersWhere`, `assertUserVisible`); used by session administration and the access module.
- `seed.ts`: `seedCatalogue(ownerUrl)`, run by `pnpm db:migrate` as the owner. Idempotent.
- `engine/`: the authorisation order of the permissions document, §d.
  - `compute.ts`: `computeEffectiveGrants(inputs)`, a pure function: roles with hotel exceptions, individual grants, further sources (representation, from step 3), denies, support limits, prerequisites. `intersectGrants(admin, viewed)` for view as user: a right both hold, with the reach they share; "all records" includes own, department and summary, so the result is the viewed person's rights, never more than the admin's.
  - `load.ts`: reads a person's active grant rows in system scope (the request's scope isn't known before) and computes.
  - `context.ts`: `buildAuthContext(userId)` (refuses unknown, system, deactivated and inactive support accounts; for a support account it sets `supportAccessGrantId` from the running grant), `buildViewAsContext(admin, view)` (the viewed person's context with `intersectGrants` and `viewAs` set; called by `modules/auth` `contextForSession`), `scopeOf(ctx)` for `withScope`, `actorOf(ctx)` for audit; grants cached 60 s under (user, rights version, Berlin date).
  - `authorize.ts`: `authorize(tx, ctx, key, target)` (unit, module stage, permission, record rule; refuses every write during a view as user), `can` (the same check for showing parts of a screen; during a view it answers for the viewed person and must not decide a change), `scopeFilter(tx, ctx, key, entityRule)` for lists.
  - `fields.ts`: `protectFields(tx, ctx, rows, protections)` returns the rows without hidden values and the `meta.hiddenFields` list; `canReveal`, `mayEditField`.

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
- The last active group-wide Super Admin assignment can't be ended (`LAST_SUPER_ADMIN`).
- An individual GRANT of a sensitive permission needs a reason and an end date (`REASON_REQUIRED`, `END_DATE_REQUIRED`); a DENY needs a reason.
- Every change to a person's grants, and every change to a role they hold, bumps `users.rights_version` (the permission cache key).
- A protected field's reveal rule may need several permissions together (payroll amounts also need `hr.salary_view`) or a record scope (MAX amounts need `max.view` with ALL).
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

`packages/core/tests/unit/catalogue.test.ts` (catalogue against the document's counts and rules), `tests/unit/engine-compute.test.ts` (grant computation, and 300 random grant sets proving a list and its detail check agree), `tests/rights.test.ts` (database rules, seed, RLS), `tests/engine.test.ts` (scopes over time, dates, module stages, refusals, protected fields), `tests/access.test.ts` (levels; granting through the services).

## Pitfalls

- Module stages: `platform` and `admin` are always available. `hr` and `tasks` have stages but are never OFF (decision D-2); a unit without their row counts them as live, so tests that build a context by hand pass `stages: new Map()`.
- The order of refusals is unit, module, permission, record. A test that expects `PERMISSION_DENIED` on a switchable module gets `MODULE_DISABLED` first unless the module is live in that unit.
- DEPARTMENT grants pass for nobody until step 3 fills `ctx.headedDepartments`.
- `loadEffectiveGrants` uses system scope by design. Don't copy that pattern: it reads grant rows and unit ids only.

- Don't add a `unit_id` column to a grant table: the tenancy guard would force RLS onto it, and the engine reads grants before the scope is known.
- The seed never overwrites GROUP_MANAGER's permissions or the salary mask text after creating them: they belong to the Super Admin.
