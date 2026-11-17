# units module (scaffold, 17 Nov 2026; completed in build step 1)

## Owns
Hotels and Central: the tenant itself. Plan: `../../../../../docs/plans/foundation.md` (B1, `0101_units_complete`); model: `../../../../../docs/plans/architecture-data-model/01-identity-tenancy-rights.md` (Unit).
- `units.service.ts`: `listUnitsInScope(tx)`: the units the current scope may see. Create, setup and "fix the code" come in step 1b (SA-01, SA-03).
- Routes: none yet.

## Model
- `units`: `type` HOTEL or CENTRAL, `code` (2–5 upper-case letters today; three from `0101`, decision 11a), `code_fixed_at`, names, address, `federal_state` (public holidays), `timezone` (Europe/Berlin), `status` SETUP/ACTIVE/ARCHIVED, `sort_order`, standard columns.
- Row-level security: a unit is visible when its id is in `app.unit_ids` or the scope is system (`units_scope`). Forced, so the owner role sees nothing without a scope either.

## States and transitions
| From | To | Where | Who (permission) |
|---|---|---|---|
| SETUP | ACTIVE | Setup finished (SA-03), step 1b | `admin.unit_setup` |
| ACTIVE | ARCHIVED | SA-01, step 1b | Super Admin |

## Rules
- The code is unique and, once `code_fixed_at` is set, can never change; `code_fixed_at` can't be cleared (trigger `units_guard_code`, `prisma/sql/units.sql`).
- Only one CENTRAL unit (partial unique index `units_one_central`).

## Errors
| Code | HTTP | When |
|---|---|---|
| `UNIT_CODE_FIXED` | 409 (mapped in step 1b) | Changing the code after it was fixed; raised by the trigger |

## Callers and side effects
- Every tenant table references `units`; `job_run_logs.unit_id` already does.

## Tests
`packages/core/tests/tenancy.test.ts` (isolation, forced RLS on every `unit_id` table, unit rules).

## Pitfalls
- Never read units outside `withScope`: without a scope the query returns no rows, which looks like "no hotels".
