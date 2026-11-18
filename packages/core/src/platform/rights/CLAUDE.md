# rights (catalogue and tables 18 Nov 2026; engine next in step 1a)

## Owns
Who may do what: the permission catalogue, roles, grants and protected fields. Source: `../../../../../docs/plans/architecture-permissions.md`; tables: area 01 of the data model; plan: `../../../../../docs/plans/foundation.md` B1 and B2.
- `catalogue/<module>.ts`: the 212 permissions (39 sensitive), one file per module, with flags and default profiles. `catalogue/protected-fields.ts`: 21 maskable fields with their reveal rule. `catalogue/roles.ts`: the nine standard roles and the seeded custom role GROUP_MANAGER.
- `seed.ts`: `seedCatalogue(ownerUrl)`, run by `pnpm db:migrate` as the owner. Idempotent.

## Model
- `permissions`, `protected_fields`: seeded, read-only for the app role.
- `roles` (STANDARD rows locked by trigger), `role_permissions`, `role_unit_permissions` (a hotel's exception; unit-owned, RLS).
- `role_assignments`, `permission_overrides`, `support_access_grants`: user-level; scope in `scope_type` + `scope_unit_id` / `scope_unit_group_id`; never deleted, ended or revoked instead.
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
- Checked in core, not in the database: who may grant what (cross-property, central-only keys, no self-grant).

## Errors
| Code | HTTP | When |
|---|---|---|
| `STANDARD_ROLE_LOCKED` | 409 | The app tries to change a standard role or its permissions |
| `RECORD_SCOPE_NOT_ALLOWED` | 422 | A record scope the permission doesn't allow |
| `ROLE_NOT_ALLOWED_FOR_ACCOUNT` | 422 | A role for the wrong account kind |
| `SCOPE_NOT_ALLOWED_FOR_ROLE` | 422 | A group scope on a role that isn't a group role (plan: `GROUP_SCOPE_NOT_ALLOWED`; mapped by the engine) |
| `LAST_SUPER_ADMIN` | 409 | Ending the last group-wide Super Admin |
| `REASON_REQUIRED`, `END_DATE_REQUIRED` | 422 | Sensitive grant without reason or end date |

These are raised by database triggers as message text; the engine maps them to `AppError` when it is built.

## Tests
`packages/core/tests/unit/catalogue.test.ts` (catalogue against the document's counts and rules), `packages/core/tests/rights.test.ts` (database rules, seed, RLS).

## Pitfalls
- Don't add a `unit_id` column to a grant table: the tenancy guard would force RLS onto it, and the engine reads grants before the scope is known.
- The seed never overwrites GROUP_MANAGER's permissions or the salary mask text after creating them: they belong to the Super Admin.
