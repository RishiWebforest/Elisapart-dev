# access module (users, rights, roles, group structure and support access; slices 1b-2 and 1b-3, 19 Nov 2026)

## Owns

The screens that decide who can sign in and what they may do: SA-04 Users & accounts, SA-05 Rights editor, SA-06 Roles & profiles, SA-22 Group structure, SA-25 Support access. Plans: `../../../../../docs/plans/foundation.md` (B3 rules U-1…U-7, G-1…G-18, P-1…P-5) and `../../../../../docs/plans/foundation-1b.md` (U-8, U-9, G-19…G-22, P-6, decisions D-6…D-11). View as user (SA-14) is in `modules/auth`; `seenRights` here feeds its "what the person sees" list. The tables and the engine belong to `platform/rights` (`../../platform/rights/CLAUDE.md`); sign-in and sessions to `modules/auth`.

- `accounts.service.ts`: `listAccounts` (SA-04, filters in the address; `sort` from `ACCOUNT_SORTS`: `name`, `status`, `lastSignIn`, people who never signed in last; a page beyond the last is the last; rules LS-1, LS-2), `getAccount`, `createAccount` (with first roles, U-8), `updateAccount`, `deactivateAccount`, `reactivateAccount`, `resendInvitation`, `sendPasswordResetLink`.
- `granting.service.ts`: `assignRole`, `endRoleAssignment`, `changeProfile` (G-22), `grantRight` and `revokeRight` (individual rights), `grantUnitRightTx` and `revokeUnitRightTx` (step 6 part 4: a right a module gives on its own screen with its own right, checked by the caller; one hotel, never sensitive or central-only; the rules, history and message of a grant; used for home office on ADM-18), `restoreDefaultProfile` (G-12), `setFieldVisibility` (G-21). `assignRoleTx` is the one place a role assignment is created; account creation calls it in its own transaction.
- `rights-view.service.ts`: `userRights` (everything SA-05 shows), `permissionCatalogue` / `listPermissions`.
- `roles.service.ts`: `listRoles`, `getRole`, `createRole`, `setRolePermissions`, `deactivateRole`, `reactivateRole`; `fieldsOnEditor()` (the protected fields the screens list).
- `summary.ts`: `summariseRights` (Read / Edit / Approve per module row, pure), `RIGHTS_ROWS` (the 18 module rows plus `platform` and `admin`), `seenRights(ctx)` (the same summary for a request context, per unit).
- `group.service.ts`: `groupStructure` (SA-22: owners, group managers, hotel directors per hotel, holders of the central areas), `setGroupManager` ("Add group manager", "Edit hotel set"), `changeHotelDirector` (G-16). All writes go through `assignRoleTx` and `endAssignmentTx`.
- `support.service.ts`: `supportAreas` (what a grant can cover), `supportAccess` (SA-25: every running and planned access and the newest 20 of the history, with `nextCursor`), `supportHistory` (the next part of the history, rule LS-3; route `support-grants/history`), `grantSupportAccess`, `endSupportAccess`, `expireSupportAccess` (job `support.expire`).
- Routes (`apps/web/app/api/v1/admin/`): `users` (GET), `users/:id` (GET, PUT create, PATCH), `users/:id/deactivate`, `reactivate`, `invitation`, `password-reset` (POST), `users/:id/rights` (GET), `users/:id/role-assignments/:aid` (PUT) and `…/end` (POST), `users/:id/change-profile` (POST), `users/:id/overrides/:oid` (PUT) and `…/revoke` (POST), `users/:id/restore-default-profile` (POST), `users/:id/field-visibility/:fieldKey` (PUT), `permissions` (GET), `roles` (GET), `roles/:id` (GET, PUT create), `roles/:id/permissions` (PUT), `roles/:id/deactivate`, `reactivate` (POST), `group-structure` (GET), `group-structure/group-managers/:userId` (PUT), `group-structure/hotel-directors/:unitId` (PUT), `support-grants` (GET), `support-grants/:id` (PUT create), `support-grants/:id/end` (POST).
- Screens: `apps/web/app/(app)/settings/users/` (SA-04; SA-05 under `[id]/rights`, SA-07 under `[id]/sessions`), `settings/roles/` (SA-06), `settings/group/` (SA-22), `settings/support/` (SA-25); shared parts in `apps/web/components/admin/` (`step-up.tsx`, `access.tsx`, `badge.tsx`, `form.tsx` with `useSave`, `users-tabs.tsx`).

## Model

No tables of its own. It writes `users`, `role_assignments`, `permission_overrides`, `roles`, `role_permissions`, `support_access_grants` and reads `field_mask_rules`, `units`.

- An account's hotels come only from its role assignments (U-6). Scopes offered: one unit, all hotels ("all current and future hotels"), group-wide. Unit groups are not used (D-10).
- Days on the screens are Berlin days. "Valid until 27.03." is stored as the start of the 28th in Berlin (`berlinDayEnd`); "from" a later day is that day's start (`berlinDayStart`), today means now.
- Permission levels (read, edit, approve) are in `platform/rights/catalogue/levels.ts` (D-7). The summary cell of a level is ALL (every ordinary right of that level), PARTIAL, NONE, or DEPARTMENT / OWN / SUMMARY when no right reaches all records. Rights on one's own data (`…_own`) always count as OWN.
- `role_assignments.acting` (D-9): a label for "acting" (kommissarisch); the rights are the same. Set by `changeHotelDirector`, or by `acting` on a role assignment.
- Group structure has no data of its own: an owner is a holder of the OWN profile, a group manager a holder of the seeded role GROUP_MANAGER, a hotel director a holder of LA in one hotel, the central areas are held by the group-wide Super Admins. Unit groups stay unused (D-10).
- A support grant is one `support_access_grants` row plus what it gives: a role assignment (SUP) and one individual right per read permission, all with source SUPPORT_GRANT, `source_id` = the grant, and the grant's start and end. The areas of a grant are not stored; they are read back from those rights. `included_sensitive_keys` holds the sensitive rights that were named.
- Support areas (`supportAreas`): one per module row with its read-level, non-sensitive, unit-level rights (not `…_own`), and `hr-payroll-data` with the read rights of `hr` and `payroll`, sensitive ones listed apart.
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

Support access (`admin.support_access_manage`, group level):

| From | To | Where | Who |
|---|---|---|---|
| – | PLANNED or ACTIVE | `grantSupportAccess` (start now or later) | holder of the right, after an identity check |
| PLANNED, ACTIVE | ENDED | `endSupportAccess`: rights closed, the support account signed out | holder of the right |
| ACTIVE | EXPIRED | the end time passes (rights stop by their dates); `expireSupportAccess` closes the row and ends the sessions within a minute | System |

## Rules

- Who sees whom: `platform/rights/visibility.ts` (rules V-1, V-2 in `platform/rights/CLAUDE.md`). A holder of the right in some hotels sees the accounts for which everything they hold, roles and individual rights, running or planned, lies in those hotels; all other accounts only with the right held group-wide. V-3: the roles screen names and counts only holders the reader may see as accounts (`loadRoles`; the `ROLE_IN_USE` rule counts all), and the rights editor lists only the rows that lie in the reader's hotels.
- G-1, G-2: granting needs `admin.rights_manage` in the unit of the grant; a scope beyond one unit, a central-only right, or a role that contains central-only rights needs `admin.rights_cross_property` (`CROSS_PROPERTY_CENTRAL_ONLY`).
- G-3: an individual sensitive right needs a reason, an end date, a grantor who holds it in that scope, and a fresh identity check. A role that contains sensitive rights needs the same two last things (so nobody hands out a profile stronger than their own).
- G-4: a deny needs a reason; it beats every grant. G-5: nobody changes their own rights (`SELF_GRANT_NOT_ALLOWED`).
- G-8: a right is granted with reach ALL unless the request names another one the right allows. A group-level right (flag G) can only be granted group-wide.
- G-9 with S-1 (`platform/rights/CLAUDE.md`): the last Super Admin who remains keeps the role and the account (`LAST_SUPER_ADMIN`). A Super Admin whose role has an end date, or whose account is only invited, does not count as remaining. `endRoleAssignment`, `changeProfile` and `deactivateAccount` check it and also turn the database's refusal into the same answer (two changes at the same moment).
- T-1 (review 01, F-05): correcting an account's address makes its open invitation and reset links invalid; an invited person gets a new invitation at the new address.
- G-19: a custom role holds no sensitive right (ones it already has, like the seeded GROUP_MANAGER's, may stay). A right's reach in a custom role is the base profile's where the base holds it, otherwise ALL.
- G-20: a role held by someone without an end date can't be deactivated (`ROLE_IN_USE`); that counts holders who start on a future day and holders whose account is deactivated. A holder whose role has an end, given at the start or set later with "ends on", does not block (review 02, F-04). Deactivated, it takes no new people (`ROLE_INACTIVE`); existing assignments keep working until their end.
- G-21: "Visible" grants the field's reveal rights in one hotel, "Hidden" revokes the hand-given ones; visibility that comes from the profile can't be hidden here (`INVALID_STATE`).
- Review 02, F-05 and F-06: `changeProfile` and `endRoleAssignment` lock the person's row before they read the role they change, like `deactivateAccount` does by its update (one order of locks, no deadlock); two accounts corrected to the same address at once answer `EMAIL_TAKEN`; the same "create role" request sent twice returns the role; `changeHotelDirector` locks the hotel first, so two directors named at once leave one. The creator of an account gets it back on a repeated request only while it never held any role or right.
- G-26 (review 03, F-05; decided 26 Nov 2026): a role that already has an end, set by an earlier profile change or with "ends on", cannot get a profile change (`INVALID_STATE` 409). The new role would start beside the one already planned, or run on past the end that was set. The planned role is changed instead. A date in the past is still refused first (`VALIDATION_ERROR`).
- Locks (review 03, F-18 and F-19; `platform/locks.ts`, the table in `AGENT.md` §4): every change to one person's account, roles or rights takes `lockPerson` before its first read, also before "was this request sent already?"; giving a role then takes `lockRole` shared, and deactivating, reactivating or changing a custom role takes it exclusive; `setGroupManager` locks the person before it reads the current hotel set; support access is given and ended under the support account's lock.
- G-22: change profile ends the old assignment and starts the new one at the same instant, in the same scope. The new one keeps the old one's end date and its "acting" label; a planned role is replaced from its planned day, not from today.
- Review 01, F-13 and F-19: account and role edits are written only if the version is still the one they started from (`VERSION_CONFLICT`); changes to one person's roles and rights lock that person's row first (`lockPerson`); the same right with the same reach in the same place twice is `INVALID_STATE`; role names are compared without case against the German and English names of every role; an owner's additional right needs a reason; two creates of the same account, address or role name at the same moment answer the account, `EMAIL_TAKEN` or `ROLE_NAME_TAKEN` (`db/conflicts.ts`); the creator of an account that holds nothing yet gets it back on a repeated request.
- U-8: account creation is all or nothing with its first roles. Payroll and tax office accounts need at least one unit and get `passkey_required` from `auth.external.passkeyRequired`.
- U-4, U-5: deactivate and reactivate need a reason; one's own account can't be deactivated; a second invitation waits `auth.token.resendCooldownSeconds`.
- An ended individual right stays listed for `admin.rights.expiredVisibleDays` (30).
- G-16: "Change hotel director" ends every LA assignment in that hotel on the chosen day and starts the new one then. Giving up one's own directorship this way is allowed; naming oneself is not (G-5), with one exception decided on 19 Nov 2026: a group-wide Super Admin may name themselves acting director (the role gives them nothing new). Permanent, or anyone else: `SELF_GRANT_NOT_ALLOWED`.
- G-23 (review 01, F-17, decided 20 Nov 2026): `setGroupManager` and `changeHotelDirector` need `admin.group_hierarchy_manage` (group level; by default only the Super Admin) in addition to the granting rules, and `groupStructure().may.manage` says so. A hotel director with rights management in their own hotel can therefore no longer hand over the directorship on this screen; an owner's additional right goes through the rights editor's route and its rules.
- Group manager: after `setGroupManager` the person holds GROUP_MANAGER in exactly the chosen hotels. "All current and future hotels" is one ALL_HOTELS assignment (needs `admin.rights_cross_property` and a reason); Central is always chosen separately. To take the role away completely, end the assignments in the rights editor.
- P-1, P-6: support access is for one unit, needs a reason, an end within `support.maxDurationHours` (72) of the start, at least one area and a fresh identity check. A start in the past means now.
- P-2: a sensitive right must belong to a ticked area, be named in `includedSensitiveKeys` and again in `confirmations`; the grantor must hold it in that unit.
- P-7 (review 01, F-02): a support account holds roles and rights only through a support access. `assignRoleTx`, `grantRightTx` and `setFieldVisibility` refuse a support account (`ROLE_NOT_ALLOWED_FOR_ACCOUNT`), which also covers a first role at creation and "change profile". P-8: a role whose source is a support access (`SUPPORT_GRANT`) cannot be ended or changed on its own (`INVALID_STATE`); end the access. Only that source: roles from the first-admin command, onboarding or an import are ended and changed like roles given by hand (review 02, F-01). P-9 is in the engine's loader: whatever else such an account holds counts for nothing.
- P-4: ending signs the support account out at once, unless another access of theirs is still running. P-5: a support account's context carries `supportAccessGrantId`, so audit entries and log lines name the grant.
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
| `ROLE_NOT_ALLOWED_FOR_ACCOUNT`, `GROUP_SCOPE_NOT_ALLOWED` | 422 | A role for the wrong kind of account; any role or right by hand for a support account; all hotels for a role that isn't a group role |
| `ROLE_INACTIVE`, `ROLE_IN_USE`, `ROLE_NAME_TAKEN`, `STANDARD_ROLE_LOCKED` | 409 | Assigning a deactivated role; deactivating one held without an end; a second role of the same name; changing a standard profile |
| `SENSITIVE_NOT_IN_ROLE` | 422 | A sensitive right in a custom role |
| `LAST_SUPER_ADMIN` | 409 | Ending or deactivating the last group-wide Super Admin |
| `RESEND_TOO_SOON` | 429 | A second invitation within the waiting time |
| `VALIDATION_ERROR` | 400 | Unknown right or role, a reach the right doesn't allow, a date in the past, an end before the start, an office without units; no hotel for a group manager; no or an unknown support area, a sensitive right outside the ticked areas |
| `SUPPORT_DURATION_TOO_LONG` | 422 | Support access longer than `support.maxDurationHours`; `details[0].code` = the hours |
| `SECOND_CONFIRMATION_REQUIRED` | 422 | A sensitive right in a support grant without its second confirmation; one detail per right |
| `NOT_AVAILABLE_FOR_UNIT_TYPE` | 422 | A hotel director for Central |
| `NOT_FOUND` | 404 | A hotel outside the actor's area (hotel director); an unknown support grant |

## Callers and side effects

- `mail.send` jobs: INVITATION on create, resend and reactivate without credentials; PASSWORD_RESET on "send reset link". Queued in the same transaction.
- Security events ACCOUNT_DEACTIVATED, ACCOUNT_REACTIVATED, PASSWORD_RESET_REQUESTED.
- The app shell shows "Users & Rights" to holders of `admin.users_view`.
- Job `support.expire` (every minute, `apps/worker`). Security events SUPPORT_ACCESS_STARTED and SUPPORT_ACCESS_ENDED on the support account.

## Tests

`packages/core/tests/access.test.ts` (24: levels and Berlin days, accounts, roles for a person, individual rights, a unit-level rights manager, the editor view and field rights, roles), `apps/web/tests/access-routes.test.ts` (7: routes, validation, the identity check over HTTP), `apps/web/e2e/users.spec.ts` (3 browser flows). Slice 1b-3: `packages/core/tests/group-support-view.test.ts` (18: group structure, support access, view as user), `apps/web/tests/group-support-view-routes.test.ts` (5), `apps/web/e2e/view-support-group.spec.ts` (3 browser flows).

## Pitfalls

- The views read at the context's time (`ctx.now`). In a test, build the reader's context after creating the people, or their fresh assignments don't count yet.
- `targetGrants` runs in the reader's scope: it only sees the person's units that the reader may see. Don't use it to decide what the person may do.
- A hotel director has neither `admin.users_view` nor `admin.rights_manage` by default: without an individual grant these screens are Super Admin only.
- Field ids starting with `right-` or `left-` trip the logical-CSS check; the sheets use `grant-…`.
- `changeHotelDirector` reads the hotel before it checks the rights, under row-level security, so a hotel outside the actor's area answers 404; inside it, a missing group structure right answers 403.
- The group structure shows only accounts the reader may see (`visibleUsersWhere`): someone with rights in one hotel sees that hotel's director, and no owners or group managers.
- Don't end or change the rights of a support grant one by one: end the grant (the services refuse it since review 01). The engine ignores rights whose grant is not running.
- No database rule stops a hand-written role row for a support account: the services refuse it and the engine ignores it. The review's tests write such a row directly to prove the second barrier.
- Date-and-time fields on SA-25 hold hotel time (`toFieldValue`, `fromFieldValue` in `apps/web/lib/format.ts`), not the browser's.
- Not built here: hotel exceptions on roles, unit groups, notifications to the person (step 2).

## Review 05 fixes (1 Dec 2026; F-39)

"Create role" takes one transaction lock for making roles, and "create account" one on the address, before "is this id there?": the second of two identical requests at the same moment returns the record of the first, never "name taken" or "e-mail taken" for its own record.

## Review 05 fixes, part 5 (1 Dec 2026): the rights page

- A right "taken away" (a running deny for all the person's records) does not count on the profile's line in the scopes it reaches, as in the engine: the columns are worked out without it, and the line's detail lists it struck through with "taken away" (`RightLine.takenAway`, `summariseRights(held, groupScope, takenAway)`).
- A department scope names its departments: `UserRightsView.headedDepartments` (the engine's `loadHeadedDepartments`, with names); the page writes "Potsdam · Housekeeping" on a line whose rights reach "the department".
- Bank details: the field row says "only the last 4 digits" (`FieldRight.lastFourShown`, from `shownWhenHidden: 'LAST_FOUR'` in the catalogue; rule E-15).
- The text instead of a hidden field (G-14): `setReplacementText` (`field-rules.service.ts`, route `PUT /admin/field-rules/:key`) with `admin.field_rules_manage` (group level): the central text (German required) or a hotel's own; an empty German text for a hotel takes its own away, so the central one shows. The row is locked; an old `version` or two first texts for one hotel at once answer `VERSION_CONFLICT`. Written to the history as a change of a setting (`Setting`, `CONFIG_CHANGE`). Edited in the sheet "Edit field right" on SA-05 (`may.fieldRules`, `FieldRight.texts`). Errors: `NOT_FOUND` (a field without a replacement text, an unknown hotel), `VALIDATION_ERROR` (`de.required`, `too_long`), `PERMISSION_DENIED`, `VERSION_CONFLICT`.
- Tests: `review-05-fixes-rights-page.test.ts`; browser flow in `users.spec.ts`.

## Review 06 fixes, part 1 (2 Dec 2026)

`assignRoleTx` takes `options.source` (`DEPARTMENT_HEAD` with the head row as `sourceId`): setting a department head gives its profiles through this function, with every granting rule (review 06, F-01; `hr/heads.ts`). A refusal there leaves the head set and the profile waiting. The fan-out lets `hr.department.head-profiles` (record type User) reach who may manage that account's rights.

Review 06 fixes, part 3 (F-16, R1): a replacement text that is shown is changed only with its `version` (`VERSION_CONFLICT` without one); a hotel whose own text was taken away starts afresh.

Review 06 fixes, part 5 (F-17, RE-5): a role with sensitive rights given for a time needs `admin.delegation_sensitive_grant`, as a single sensitive right for a time does (`assignRoleTx`). The pages Roles, Group structure and Support access answer "no access" (403) when the reader passes the menu's guard but lacks the page's own right (`orNoAccess`).

## Review 07 fixes, part 4 (2 Dec 2026; F-11, decision 8)

- An end on a later day for a role with sensitive rights (ending a role from a day, "Change profile", a hotel director changed for a later day) needs `admin.delegation_sensitive_grant` in that scope, as giving one with an end does (`endAssignmentTx`). Ending it now needs only the rights right.
- `runSensitiveGrantReminders` also reminds a role with sensitive rights that ends within `rights.sensitiveGrant.remindHoursBefore` hours (its `valid_to`, or an `ended_at` set for later), once (`role_assignments.expiry_reminder_sent_at`, migration `review_07_fixes`), to the holder, who gave it and who set its end; event `account.rights.sensitive-ending` with the role's name. Only the Super Admin's and the payroll office's profiles hold sensitive rights today.
- Tests: probe P-R1 (`review-07-a.test.ts`); `review-07-fixes.test.ts`.

## Review 08 fixes, part 4 (3 Dec 2026)

- F-21: `deactivateAccount` locks the person and the people of their representations, highest id first (lowest id first since review 09; `lockPersonAndSubstitutes` in `hr/representation.service.ts`), so two people who stand in for each other, deactivated at once, take each other's accounts in one order. `runSensitiveGrantReminders` locks the person before it marks the role.
- F-22 (X-21): `setGroupManager` and `changeHotelDirector` end a last role through the one way representations and fixed substitutes end (`endRepresentationsWhereGone`), as `endRoleAssignment` does, when the role ends now.
- Tests: probes P-MR, P-GS; `review-08-fixes.test.ts` (part 4: the reminder mark with `holdThen`).

## Review 09 fixes, part 4 (16 Dec 2026)

- F-04 (decision 5): `changeHotelDirector` gives the new role before it asks who is gone (`endWhereGone`), so a director whose own role only changes between acting and permanent holds a role throughout and keeps their representations, fixed substitutes and taken-over tasks; no return summary is written. A director replaced by someone else is still gone. Probe P9-AD.
- F-09 (decision 7), the person's lock lowest id first:
  - `changeHotelDirector` locks the directors before and the new one, lowest id first, after the hotel and before any role is ended or given (ending one writes that person's account row through the rights-version trigger; giving one locks the new director).
  - `setRolePermissions` locks everyone who ever held the role, lowest id first, before the role (exclusive): a change of the role's rights writes all their account rows through the trigger on `role_permissions`, and giving the role takes the person, then the role. Review 09 suspected the pair; reproduced with the hold (a deadlock), then fixed.
  - `runSensitiveGrantReminders` reads the rights and roles it will remind of, then locks all their people lowest id first, before it marks any (one transaction marks several people's rows; the right's mark used to come before the person's lock: probe P9-SG).
- Tests: probes P9-AD, P9-SG (`review-09-c.test.ts`); `review-09-fixes.test.ts` (part 4: Group structure, the custom role, each with `holdThen`).
