# access module (users, rights and roles administration; slice 1b-2, 19 Nov 2026)

## Owns

The screens that decide who can sign in and what they may do: SA-04 Users & accounts, SA-05 Rights editor, SA-06 Roles & profiles. Plans: `../../../../../docs/plans/foundation.md` (B3 rules U-1…U-7, G-1…G-18) and `../../../../../docs/plans/foundation-1b.md` (U-8, U-9, G-19…G-22, decisions D-6…D-8). The tables and the engine belong to `platform/rights` (`../../platform/rights/CLAUDE.md`); sign-in and sessions to `modules/auth`.

- `accounts.service.ts`: `listAccounts` (SA-04, filters in the address), `getAccount`, `createAccount` (with first roles, U-8), `updateAccount`, `deactivateAccount`, `reactivateAccount`, `resendInvitation`, `sendPasswordResetLink`.
- `granting.service.ts`: `assignRole`, `endRoleAssignment`, `changeProfile` (G-22), `grantRight` and `revokeRight` (individual rights), `restoreDefaultProfile` (G-12), `setFieldVisibility` (G-21). `assignRoleTx` is the one place a role assignment is created; account creation calls it in its own transaction.
- `rights-view.service.ts`: `userRights` (everything SA-05 shows), `permissionCatalogue` / `listPermissions`.
- `roles.service.ts`: `listRoles`, `getRole`, `createRole`, `setRolePermissions`, `deactivateRole`, `reactivateRole`; `fieldsOnEditor()` (the protected fields the screens list).
- `summary.ts`: `summariseRights` (Read / Edit / Approve per module row, pure), `RIGHTS_ROWS` (the 18 module rows plus `platform` and `admin`).
- Routes (`apps/web/app/api/v1/admin/`): `users` (GET), `users/:id` (GET, PUT create, PATCH), `users/:id/deactivate`, `reactivate`, `invitation`, `password-reset` (POST), `users/:id/rights` (GET), `users/:id/role-assignments/:aid` (PUT) and `…/end` (POST), `users/:id/change-profile` (POST), `users/:id/overrides/:oid` (PUT) and `…/revoke` (POST), `users/:id/restore-default-profile` (POST), `users/:id/field-visibility/:fieldKey` (PUT), `permissions` (GET), `roles` (GET), `roles/:id` (GET, PUT create), `roles/:id/permissions` (PUT), `roles/:id/deactivate`, `reactivate` (POST).
- Screens: `apps/web/app/(app)/settings/users/` (SA-04; SA-05 under `[id]/rights`, SA-07 under `[id]/sessions`), `settings/roles/` (SA-06); shared parts in `apps/web/components/admin/` (`step-up.tsx`, `access.tsx`, `badge.tsx`).

## Model

No tables of its own. It writes `users`, `role_assignments`, `permission_overrides`, `roles`, `role_permissions` and reads `support_access_grants`, `field_mask_rules`, `units`.

- An account's hotels come only from its role assignments (U-6). Scopes offered: one unit, all hotels ("all current and future hotels"), group-wide. Unit groups are not used (D-10).
- Days on the screens are Berlin days. "Valid until 27.03." is stored as the start of the 28th in Berlin (`berlinDayEnd`); "from" a later day is that day's start (`berlinDayStart`), today means now.
- Permission levels (read, edit, approve) are in `platform/rights/catalogue/levels.ts` (D-7). The summary cell of a level is ALL (every ordinary right of that level), PARTIAL, NONE, or DEPARTMENT / OWN / SUMMARY when no right reaches all records. Rights on one's own data (`…_own`) always count as OWN.
- Text keys: permission names are `permissions.<key with . and _ as ->`, field names `fields.<key likewise, lower case>`, row names `modules.<row key>`.

## States and transitions

Account:

| From | To | Where | Who (permission) |
|---|---|---|---|
| – | INVITED | `createAccount` (SA-04 "Add user", "Add external account"); invitation queued | `admin.users_manage` (+ the granting rules for each first role) |
| INVITED | ACTIVE | the person completes the invitation (auth module) | the person |
| INVITED, ACTIVE | DEACTIVATED | `deactivateAccount`, with a reason; sessions end, open links stop working | `admin.users_manage` |
| DEACTIVATED | ACTIVE or INVITED | `reactivateAccount`, with a reason; INVITED (new invitation) when the account has no passkey and no password | `admin.users_manage` |

Custom role: active → inactive (`deactivateRole`) → active (`reactivateRole`), both `admin.roles_manage`. Individual right: active or planned → revoked (`revokeRight`, `restoreDefaultProfile`) or expired (its end date).

## Rules

- Who sees whom: `platform/rights/visibility.ts`. A holder of the right in some hotels sees the accounts whose only role assignments are in those hotels; everyone else's accounts only at group level.
- G-1, G-2: granting needs `admin.rights_manage` in the unit of the grant; a scope beyond one unit, a central-only right, or a role that contains central-only rights needs `admin.rights_cross_property` (`CROSS_PROPERTY_CENTRAL_ONLY`).
- G-3: an individual sensitive right needs a reason, an end date, a grantor who holds it in that scope, and a fresh identity check. A role that contains sensitive rights needs the same two last things (so nobody hands out a profile stronger than their own).
- G-4: a deny needs a reason; it beats every grant. G-5: nobody changes their own rights (`SELF_GRANT_NOT_ALLOWED`).
- G-8: a right is granted with reach ALL unless the request names another one the right allows. A group-level right (flag G) can only be granted group-wide.
- G-9: the last group-wide Super Admin who can sign in keeps the assignment and the account (`LAST_SUPER_ADMIN`; the database trigger is the safety net).
- G-19: a custom role holds no sensitive right (ones it already has, like the seeded GROUP_MANAGER's, may stay). A right's reach in a custom role is the base profile's where the base holds it, otherwise ALL.
- G-20: a role held by someone without an end date can't be deactivated (`ROLE_IN_USE`). Deactivated, it takes no new people (`ROLE_INACTIVE`); existing assignments keep working until their end.
- G-21: "Visible" grants the field's reveal rights in one hotel, "Hidden" revokes the hand-given ones; visibility that comes from the profile can't be hidden here (`INVALID_STATE`).
- G-22: change profile ends the old assignment and starts the new one at the same instant, in the same scope.
- U-8: account creation is all or nothing with its first roles. Payroll and tax office accounts need at least one unit and get `passkey_required` from `auth.external.passkeyRequired`.
- U-4, U-5: deactivate and reactivate need a reason; one's own account can't be deactivated; a second invitation waits `auth.token.resendCooldownSeconds`.
- An ended individual right stays listed for `admin.rights.expiredVisibleDays` (30).
- Every change writes an audit entry under the person (`root` = User); grant tables bump `users.rights_version` by trigger.

## Errors

| Code | HTTP | When |
|---|---|---|
| `EMAIL_TAKEN` | 409 | Another account has the address |
| `VERSION_CONFLICT` | 409 | Stale account or role `version` |
| `INVALID_STATE` | 409 | Deactivating a deactivated or one's own account; reactivating or inviting in the wrong state; the same role twice in a scope; hiding a field the profile shows |
| `REASON_REQUIRED`, `END_DATE_REQUIRED` | 422 | A sensitive grant, a deny, a group scope, deactivate, reactivate, restore without what it needs |
| `STEP_UP_REQUIRED` | 403 | A sensitive grant without a fresh identity check |
| `SELF_GRANT_NOT_ALLOWED` | 403 | Changing one's own rights |
| `CROSS_PROPERTY_CENTRAL_ONLY` | 403 | Beyond one unit, or a central-only right, without `admin.rights_cross_property` |
| `PERMISSION_DENIED` | 403 | Missing right; granting a sensitive right the grantor doesn't hold |
| `ROLE_NOT_ALLOWED_FOR_ACCOUNT`, `GROUP_SCOPE_NOT_ALLOWED` | 422 | A role for the wrong kind of account; all hotels for a role that isn't a group role |
| `ROLE_INACTIVE`, `ROLE_IN_USE`, `ROLE_NAME_TAKEN`, `STANDARD_ROLE_LOCKED` | 409 | Assigning a deactivated role; deactivating one held without an end; a second role of the same name; changing a standard profile |
| `SENSITIVE_NOT_IN_ROLE` | 422 | A sensitive right in a custom role |
| `LAST_SUPER_ADMIN` | 409 | Ending or deactivating the last group-wide Super Admin |
| `RESEND_TOO_SOON` | 429 | A second invitation within the waiting time |
| `VALIDATION_ERROR` | 400 | Unknown right or role, a reach the right doesn't allow, a date in the past, an end before the start, an office without units |

## Callers and side effects

- `mail.send` jobs: INVITATION on create, resend and reactivate without credentials; PASSWORD_RESET on "send reset link". Queued in the same transaction.
- Security events ACCOUNT_DEACTIVATED, ACCOUNT_REACTIVATED, PASSWORD_RESET_REQUESTED.
- The app shell shows "Users & Rights" to holders of `admin.users_view`.

## Tests

`packages/core/tests/access.test.ts` (24: levels and Berlin days, accounts, roles for a person, individual rights, a unit-level rights manager, the editor view and field rights, roles), `apps/web/tests/access-routes.test.ts` (7: routes, validation, the identity check over HTTP), `apps/web/e2e/users.spec.ts` (3 browser flows).

## Pitfalls

- The views read at the context's time (`ctx.now`). In a test, build the reader's context after creating the people, or their fresh assignments don't count yet.
- `targetGrants` runs in the reader's scope: it only sees the person's units that the reader may see. Don't use it to decide what the person may do.
- A hotel director has neither `admin.users_view` nor `admin.rights_manage` by default: without an individual grant these screens are Super Admin only.
- Field ids starting with `right-` or `left-` trip the logical-CSS check; the sheets use `grant-…`.
- Not built here: hotel exceptions on roles, unit groups, department scopes and partial masks (step 3), editing the replacement text (it is seeded; a settings screen comes later), notifications to the person (step 2).
