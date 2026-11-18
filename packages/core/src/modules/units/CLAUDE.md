# units module (scaffold 17 Nov 2026; tables completed 18 Nov 2026; services and screens in step 1b)

## Owns

Hotels and Central: the tenant itself. Plan: `../../../../../docs/plans/foundation.md` (B1, `0101_units_complete`); model: `../../../../../docs/plans/architecture-data-model/01-identity-tenancy-rights.md` (Unit).

- `units.service.ts`: `listUnitsInScope(tx)`: the units the current scope may see. Create, setup and "fix the code" come in step 1b (SA-01, SA-03).
- Routes: none yet.

## Model

- `units`: `type` HOTEL or CENTRAL, `code` (exactly three upper-case letters, decision 11a), `code_fixed_at`, names, address, `federal_state` (public holidays), `timezone` (Europe/Berlin), `status` SETUP/ACTIVE/ARCHIVED, `sort_order`, standard columns.
- `unit_brandings` (one per unit; hex colours), `unit_modules` (stage per unit and module; `platform`, `admin`, `hr`, `tasks` are always on and have no row), `unit_module_participants` (pilot users), `module_parallel_runs`, `go_live_records` (append-only): unit-owned, forced RLS.
- `unit_groups` (tree), `unit_group_members` (`member_unit_id`, dated): group level, no RLS; core filters.
- Row-level security: a unit is visible when its id is in `app.unit_ids` or the scope is system (`units_scope`). Forced, so the owner role sees nothing without a scope either.

## States and transitions

| From   | To       | Where                           | Who (permission)   |
| ------ | -------- | ------------------------------- | ------------------ |
| SETUP  | ACTIVE   | Setup finished (SA-03), step 1b | `admin.unit_setup` |
| ACTIVE | ARCHIVED | SA-01, step 1b                  | Super Admin        |

## Rules

- The code is unique and, once `code_fixed_at` is set, can never change; `code_fixed_at` can't be cleared (trigger `units_guard_code`, `prisma/sql/units.sql`).
- Only one CENTRAL unit (partial unique index `units_one_central`).
- A module is in PRODUCTION only with a go-live record of the same unit (check + composite FK). Go-live records are never changed; a withdrawal is a stage change.
- Parallel runs of one module in one unit never overlap (exclusion constraint).
- Group hierarchy: no cycles (trigger `unit_groups_no_cycle`), names unique among siblings, a unit in a group at most once at any moment (exclusion constraint).

## Errors

| Code               | HTTP                    | When                                                        |
| ------------------ | ----------------------- | ----------------------------------------------------------- |
| `UNIT_CODE_FIXED`  | 409 (mapped in step 1b) | Changing the code after it was fixed; raised by the trigger |
| `UNIT_GROUP_CYCLE` | 409 (mapped in step 1b) | Moving a group below itself; raised by the trigger          |

## Callers and side effects

- Every tenant table references `units`; `job_run_logs.unit_id` already does.

## Tests

`packages/core/tests/tenancy.test.ts` (isolation, forced RLS on every `unit_id` table, unit rules), `packages/core/tests/units.test.ts` (stages, go-live, parallel runs, groups, branding).

## Pitfalls

- Never read units outside `withScope`: without a scope the query returns no rows, which looks like "no hotels".
