# auth module (18 Nov 2026: sessions, password, passkeys, e-mail links, own security page, session administration; 19 Nov 2026: view as user; screens COM-01…04, SA-07, SA-14)

## Owns

Signing in and the session that follows. Plan: `../../../../../docs/plans/foundation.md` (rules A-1…A-24, S-1…S-6; routes in B4). Tables: area 01 of the data model (users, credentials, devices, sessions, `audit.security_events`).

- `session.service.ts`: `startSession`, `authenticateSession` (expiry, idle lock, restricted sessions), `endSession`, `signOut`, `requireStepUp`, and the two helpers every re-authentication uses (`markReauthenticated`, `countFailedReauthentication`). `authTx` is the scope for sign-in work: no units, central settings readable.
- `password.service.ts`: `signInWithPassword`, `reauthenticateWithPassword` (unlock and step-up), `assertMaySignIn`.
- `passkey.service.ts`: sign-in without a user name, unlock and step-up with the person's own passkeys, registration (`storePasskey` is shared with invitations). `relyingParty()` reads `APP_ORIGIN` / `WEBAUTHN_RP_ID`.
- `tokens.service.ts`: reset and invitation links (`requestPasswordReset`, `checkAccountToken`, `completePasswordReset`, `completeInvitationWith…`), `sendAccountMail` (the `mail.send` job), `setPassword`, `endSessionsOf`.
- `account.service.ts`: the own security page (COM-04) and `cleanupAuth` (nightly job).
- `admin-sessions.service.ts`: other people's sessions, devices and the security log (SA-07). Who sees whom is `platform/rights/visibility.ts`. Creating, deactivating and inviting accounts is in `modules/access` (SA-04); it uses this module's `endSessionsOf`, `requireStepUp` and the `mail.send` job.
- `bootstrap.ts` + `scripts/cli.ts`: `pnpm cli bootstrap` creates Central, a hotel and an invited Super Admin.
- `overview.ts`: `sessionOverview` (what the app shell needs; for a locked session only the first name, when it locked, the lock minutes and whether a passkey can unlock it), `setActiveUnit` (hotel switcher), `signInSettings` (the setting values the sign-in screens put in their texts; needs no session).
- Screens (`apps/web/app/`): `login/` (COM-01), `login/reset/` (COM-02, also the invitation landing), `lock/` (COM-03), `(app)/account/security/` (COM-04), `(app)/settings/users/[id]/sessions/` (SA-07). Server pages get the session from `apps/web/server/session.ts` (`requirePageSession`).
- `view-as.service.ts` (SA-14, rules V-1…V-6): `contextForSession` (the rights context of a request: the person's own, or the viewed person's while a view runs), `activeView`, `viewAsPage`, `listViewLog`, `startViewAs`, `endViewAs`, `endedView`, `timeoutViewAs` (job `view-as.timeout`). `view-as.close.ts`: `closeView`, used by ending a view, the time limit and `endSession`.
- `events.ts`: `writeSecurityEvent`. `crypto.ts`: random secrets, SHA-256, Argon2id.
- Routes (`apps/web/app/api/v1/`): `auth/password`, `auth/passkey/{options,verify}`, `auth/logout`, `auth/session`, `auth/unlock/{password,passkey/…}`, `auth/step-up/{password,passkey/…}`, `auth/password-reset/{request,complete}`, `auth/account-tokens/check`, `auth/invitation/{complete,passkey/…}`, `session/active-unit`, `account/{security,password,preferences}`, `account/passkeys[/…]`, `account/sessions/…`, `account/devices/:id`, `admin/users/:id/sessions[/end-all]`, `admin/security-events`, `admin/sessions/:id/end`, `admin/devices/:id/revoke`, `admin/view-as` (GET log, POST start), `admin/view-as/end` (POST). Screen: `(app)/settings/view-as/` (SA-14); the banner is in `components/app-shell.tsx`.

## Model

- `sessions`: the cookie holds a random token; the row holds its SHA-256. `last_activity_at` moves on user requests only; `locked_at`, `failed_unlock_attempts`, `step_up_at`, `absolute_expires_at`, `ended_at` + `end_reason`.
- `devices`: one per browser and user, recognised by the device cookie's hash.
- `password_credentials.hash`: Argon2id (19 MiB, 2 passes). Never selected for an API response.
- `passkey_credentials`: public key, signature counter, name; revoked rows stay. `auth_challenges`: single use, five minutes, bound to a purpose (and a session for unlock and step-up).
- `account_tokens`: SHA-256 of a link's secret, purpose, expiry, used time.
- `view_as_sessions`: one row per view (admin, viewed person, the admin's sign-in session, reason, start, end, end reason); one open row per admin (unique index). `sessions.view_as_session_id` points at the open one.
- `audit.security_events`: append-only; `occurred_at` is the time of the action (pass `at: now`), not the database clock.

## States and transitions

| From            | To     | Where                                                                                                                                                                                                                                     | Who                   |
| --------------- | ------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------- |
| –               | ACTIVE | `startSession` after a correct password or passkey, or a reset or invitation link (method RECOVERY_LINK)                                                                                                                                  | the user              |
| ACTIVE          | LOCKED | `authenticateSession`, idle ≥ `auth.session.lockAfterMinutes`                                                                                                                                                                             | System                |
| LOCKED          | ACTIVE | `reauthenticateWithPassword`, `reauthenticateWithPasskey`                                                                                                                                                                                 | the user              |
| ACTIVE, LOCKED  | ENDED  | sign-out (LOGOUT), expiry (EXPIRED), too many unlock attempts (UNLOCK_FAILED), account not active (ACCOUNT_DEACTIVATED), reset (PASSWORD_RESET), by the user or an admin (ENDED_BY_USER, ENDED_BY_ADMIN), device removed (DEVICE_REMOVED) | user, admin or System |
| account INVITED | ACTIVE | first sign-in from the invitation link                                                                                                                                                                                                    | the invited person    |

View as user: – → running (`startViewAs`: `admin.view_as`, a reason, a fresh identity check) → ended by the admin (`endViewAs`, ENDED_BY_ADMIN), by the time limit `viewAs.maxDurationMinutes` (`timeoutViewAs`, TIMEOUT), or with the sign-in session or when the viewed person can no longer sign in (SESSION_ENDED).

## Rules

- A wrong address and a wrong password get the same answer and take the same time (`burnPasswordCheck`). Attempts are counted per address entered, from the security events, so unknown addresses are counted and blocked the same way.
- After `auth.login.maxFailedAttempts` failures the address is blocked for `auth.login.tempLockMinutes`; attempts during the block are not counted, so hammering cannot extend it. A known account also gets `users.locked_until`, which stops passkey sign-in too.
- "Not active" and "support access not active" are said only after correct credentials.
- Links, T-1 and T-2 (review 01, F-05): a link is used up in one step (`useToken`: "mark as used where not used yet"), so of two completions at the same moment one fails with `LINK_INVALID_OR_EXPIRED`. `setPassword` closes every open reset link of the account; `invalidateAccountTokens` closes all links when an administrator corrects the address.
- Change password, T-3 (F-06): a wrong current password is logged (`LOGIN_FAILED` with `detail.at = PASSWORD_CHANGE`; there is no event type of its own), counted against `auth.unlock.maxFailedAttempts` like a wrong password on the lock screen, and at the limit the session ends. The call still answers `CURRENT_PASSWORD_WRONG`; with the right password on an ended session it answers `UNAUTHENTICATED`.
- View as user, V-11 (review 02, decided 20 Nov 2026): nothing pressed on a screen that shows a view ever acts. The route wrapper refuses a changing request with `VIEW_AS_ENDED` (409) when the session or the page still names a view and none is running: the view ran out on this very request (V-7 closed it), or the page is a stale one (it names its view in the `x-view-as` header, set by the app shell through `setShownView` in `apps/web/lib/api.ts`). The browser then opens the overview with "view ended". Starting and ending a view are not affected.
- The session overview (`overview.ts`) carries the menu since slice 2a: `menu` and `create` (keys of `PAGES` and `CREATE_TYPES` in `platform/navigation`), `createIn` (per "New" type the hotels where it can be started) and `taskCount` (rule N-2, from `countDueTasks`). `accessToPath(ctx, path, unitId)` is the guard's question: `ok`, `module` (with the module's state) or `no-access`. During a view as another person all of it is that person's.
- The display filter (rule N-3, decision D-3 of slice 2a): `user_preferences.display_filter`, `PERSONAL` or `ADMIN` (start value `ADMIN`, which hides nothing; `DEPARTMENT_HEAD` is offered from step 3). `updatePreferences` stores it, the overview carries it as `user.displayFilter`, and in a view as another person it is always `ADMIN`. It changes what the menu and Home show, never a right: nothing in core reads it to decide anything.
- My profile (COM-20, slice 2g part 1; PR-1 to PR-5): `accountProfile` (account data, roles per hotel, preferences; read only), screen `(app)/account/`. `updatePreferences` also takes `largeText` and locks the person first (`lockPerson`, X-13). A new session starts in the start hotel (`startSession` reads `defaultUnitId` unless `startAllHotels`) and returns `display` (theme, larger text) so sign-in sets the `ep_theme` and `ep_text` cookies with `ep_locale`. The overview treats an active hotel the person no longer has as "All hotels". The language must be one the web app offers (switched on, with a file); the route checks it.
- `userSessions` hands out the newest 50 security events and `eventsNextCursor`; older ones come from `listSecurityEvents` with that marker (rule LS-3). Both need `admin.sessions_manage`.
- The person before the session (review 03, F-19; `platform/locks.ts`): `changePassword` takes `lockPerson` first and `lockOpenSession` second, and `endSessionsOf` takes `lockPerson` itself, so a password changed in two windows, or one that meets an admin's "end all sessions", wait for each other instead of ending in a deadlock. `removePasskey`, `registerPasskey` and removing a device lock the person as well.
- Checks inside a session, T-5 (review 02, F-02): `changePassword`, `reauthenticateWithPassword` and `reauthenticateWithPasskey` call `lockOpenSession` first. It locks the session's row and answers `UNAUTHENTICATED` when the session has ended. Lock, look, count, test: guesses sent at the same moment are handled one after the other, only as many as `auth.unlock.maxFailedAttempts` allows are tested, and after the end every guess gets the same answer. A new check inside a session must start the same way.
- Sign-in, T-4 (F-07): `signInWithPassword` takes a transaction lock on the address first, so attempts for one address run one after the other and never more than `auth.login.maxFailedAttempts` are tested. In `$queryRaw`, cast a `void` result to text (`pg_advisory_xact_lock(...)::text`): Prisma can't read `void`.
- View as user, V-7 (review 01, F-11): `contextForSession` checks on every request that the view may still run: inside `viewAs.maxDurationMinutes`, the admin still holds `admin.view_as`, the viewed person is still an allowed target. If not, it closes the view at once (reason TIMEOUT, or SESSION_ENDED with the cause in the security event) and the request runs as the admin. The job `view-as.timeout` only tidies up views nobody looks at any more. V-10: two starts at the same moment: the second answers `VIEW_AS_ALREADY_ACTIVE` (the unique index decides; `db/conflicts.ts`).
- P-10 (review 01, F-02): a support account gets a session only while a support access runs, also from a reset or invitation link. The link still does its work (password or passkey saved, account active, link used up), then the call fails with `SUPPORT_ACCESS_INACTIVE` after the transaction; COM-02 shows "saved, sign in when your access starts".
- Pages (review 01, F-03): `requirePageSession()` sends a restricted session to the security page; only the frame `(app)/layout.tsx` and the security page pass `{ restricted: 'allowed' }`. `pageContext` refuses a restricted session too. Neither reads a request header: `x-pathname` (always overwritten by `proxy.ts`, prefetch requests included) only says where to return to after sign-in or unlock. A new page must call `requirePageSession()` without that option.
- Requests with `X-Activity: background` do not count as activity.
- A locked session accepts only routes with `auth: 'session-any'`; a restricted session (external account that needs a passkey, signed in by password or link) only `'session-restricted'` and `'session-any'`. It becomes a full session when the person registers a passkey in it.
- Wrong attempts on the lock screen or a step-up: `auth.unlock.maxFailedAttempts`, then the session ends. Someone else's passkey counts as a wrong attempt.
- Signing in counts as a fresh check: the step-up window starts with the session.
- Passkeys: user verification is always required; a challenge works once; a signature counter that goes backwards is refused and logged as suspicious; the same passkey cannot be registered twice.
- Links: the secret is created by the mail job at sending time and travels in the URL fragment (`/login/reset#token=…`), so neither the job row nor a server log holds it. A link works once; a newer one of the same kind replaces it; "forgot password" answers the same for unknown addresses and allows one request per address within the cooldown.
- S-7 (review 04, F-05): a sign-in takes over the browser. `startSession` ends the session whose cookie the browser still sent (`previousSessionToken`, handed over by all five sign-in routes) and the open sessions of other accounts in the same browser (found by the device cookie's fingerprint, `devices_key_hash_idx`), with the end reason `REPLACED_BY_SIGN_IN`; the security log shows "Session ended: another sign-in in this browser". The same person's sessions in other browsers stay. With the session gone, no push of the earlier person reaches that browser (PS-1).
- A completed reset ends every session of the person; a password change ends every other one unless `endOtherSessions: false` is sent (the dialog's box, on by default). Both send the "password changed" mail.
- Session rows for COM-04 and SA-07 carry `browser` and `platform` recognised from the user agent; the screens phrase them in the reader's language. `userSessions` also returns the person (`user`: id, name, kind) for the page heading.
- Removing the last passkey is refused only where the account needs one (`passkey_required`).
- Who sees whose sessions: a holder of `admin.sessions_manage` sees accounts whose only role assignments are in the units where they hold that right. Accounts with a wider assignment, or none, and log entries without an account are group level. Hidden accounts answer `NOT_FOUND`.
- An admin can end sessions and remove devices, never read or set a password; each such action writes an audit entry.
- A failure that must be recorded returns its error from the transaction and throws after the commit; throwing inside would roll the record back.
- View as user: only active staff accounts can be viewed, never the admin themselves, a Super Admin or an external account (V-2). During a view the request context is the viewed person's, with only the rights the admin holds too (V-4, `intersectGrants`: a right one of them holds for all records counts with the other one's reach, so a Super Admin sees an employee's "own records" rights as the employee does), and `ctx.viewAs` set. Buttons show as the person has them (`can` answers for the viewed person); pressing one is refused. The route wrapper refuses every write with `VIEW_AS_READ_ONLY`, also on the admin's own security settings; `authorize` refuses writes as well. Still allowed: ending the view, signing out, the lock screen. Start and end write a security event (VIEW_AS_STARTED, VIEW_AS_ENDED with the duration) and a row in `audit.sensitive_access`; log lines and sensitive-access rows of the view carry `viewAsSessionId`.
- `sessionOverview` during a view gives the viewed person's hotels, rights and modules plus `viewAs` (name, start, end); `user` stays the admin.

## Errors

| Code                                             | HTTP | When                                                                                              |
| ------------------------------------------------ | ---- | ------------------------------------------------------------------------------------------------- |
| `UNAUTHENTICATED`                                | 401  | No, unknown, ended or expired session (the route wrapper clears the cookie)                       |
| `SESSION_LOCKED`                                 | 423  | Locked session on a normal route: show the lock screen                                            |
| `PASSKEY_REQUIRED`                               | 403  | Restricted session on a normal route                                                              |
| `INVALID_CREDENTIALS`                            | 422  | Wrong address or password; `details[0]` = `attemptsLeft`                                          |
| `LOGIN_TEMPORARILY_LOCKED`                       | 429  | Address blocked; `details[0]` = `retryAfter` in seconds                                           |
| `ACCOUNT_DEACTIVATED`, `SUPPORT_ACCESS_INACTIVE` | 403  | After correct credentials only                                                                    |
| `UNLOCK_ATTEMPTS_EXHAUSTED`                      | 401  | Third wrong attempt on the lock screen; the session has ended                                     |
| `STEP_UP_REQUIRED`                               | 403  | A critical action without a check in the last `auth.stepUp.validMinutes`                          |
| `PASSKEY_VERIFICATION_FAILED`                    | 422  | Unknown, removed or wrong passkey, wrong site, no user verification, counter anomaly              |
| `CHALLENGE_EXPIRED`                              | 422  | Challenge used, older than five minutes, or made for another session                              |
| `CREDENTIAL_EXISTS`                              | 409  | The passkey is already registered                                                                 |
| `LAST_PASSKEY_REQUIRED`                          | 409  | Removing the last passkey of an account that needs one                                            |
| `LINK_INVALID_OR_EXPIRED`                        | 422  | Unknown, used, replaced or expired link                                                           |
| `RESEND_TOO_SOON`                                | 429  | A second reset request for the address within the cooldown; `details[0]` = `retryAfter`           |
| `CURRENT_PASSWORD_WRONG`                         | 422  | Password change with a wrong current password                                                     |
| `VALIDATION_ERROR`                               | 400  | New password: `too_short`, `mismatch`; a language that is not switched on                         |
| `UNIT_OUT_OF_SCOPE`                              | 403  | Switching to, or starting in, a hotel outside the person's area; "All Hotels" with fewer than two |
| `NOT_FOUND`                                      | 404  | A passkey, session or device that isn't the person's own; an account the admin may not see; ending a view when none runs |
| `VIEW_AS_TARGET_NOT_ALLOWED`                     | 422  | Viewing oneself, a Super Admin, an external or a deactivated account                              |
| `VIEW_AS_ALREADY_ACTIVE`                         | 409  | Starting a second view                                                                            |
| `VIEW_AS_READ_ONLY`                              | 403  | Any change while viewing as another person                                                        |
| `REASON_REQUIRED`                                | 422  | Starting a view without a reason                                                                  |

## Callers and side effects

- The route wrapper (`apps/web/server/route.ts`) calls `authenticateSession` and `contextForSession` for every non-public route; pages use `pageContext(session)` (`apps/web/server/session.ts`). Never call `buildAuthContext(session.userId)` in a page or route: it would ignore a running view. A route that must work during a view with the admin's own rights sets `duringView: 'own'` (start and end of a view only).
- Jobs: `mail.send` (queued in the transaction that needs it), `auth.cleanup` (nightly), `view-as.timeout` (every minute).
- Mail: `platform/mail` (file transport in development, memory in tests, SES with hosting).

## Tests

`packages/core/tests/auth-password.test.ts`, `auth-passkey.test.ts` (software authenticator in `src/testing/virtual-authenticator.ts`), `auth-links.test.ts`, `auth-account.test.ts`; `apps/web/tests/auth-routes.test.ts`; view as user: `packages/core/tests/group-support-view.test.ts`, `apps/web/tests/group-support-view-routes.test.ts`, `apps/web/e2e/view-support-group.spec.ts`. In the browser: `apps/web/e2e/sign-in.spec.ts` (`pnpm e2e`; passkeys through Chromium's virtual authenticator).

## Pitfalls

- Every function takes `now`; tests move time with it. Don't call `new Date()` inside the rules.
- Cookie names carry the `__Host-` prefix on HTTPS only (`apps/web/server/cookies.ts`); on `http://localhost` they are `ep_session` and `ep_device`.
- The relying-party id is the domain: changing `APP_ORIGIN` / `WEBAUTHN_RP_ID` after people have registered invalidates every passkey. Fix production's and staging's before the first registration.
- Mail in development goes to files in `.mail/` at the repository root. Message bodies are never logged.
- `can` is for showing or hiding parts of a screen only. During a view it says what the viewed person may do, also for writes; never use it to decide whether a change happens. That is `authorize`, which refuses every write during a view, as the route wrapper does before it.
- The web tests run one file after another (`fileParallelism: false`): they share one database, and `access-routes.test.ts` resets the identity check of every open session.
- A context built before a role assignment was created does not see it (`ctx.now` is the request time). In tests, build the context after the fixtures.

## Review 05 fixes (1 Dec 2026; F-38)

S-7 as corrected: a sign-in ends the other accounts' open sessions in the browser only when the browser also sends a session cookie of that very device (`browserProven`); the device cookie alone could be copied and sent from elsewhere. The session whose cookie was sent ends as before. The lock order of a sign-in was read again: the report's point could not be reproduced by a test, so nothing was changed (plan rule).
- Part 5 (older open points): "forgot password" takes a lock on the address first, so two requests at the same moment queue one mail; the support-account check at sign-in and at a link's completion reads the grants in its own transaction (`assertMaySignIn(user, now, tx)`, `supportWaits(tx, …)`), and starting a view with a hotel builds the viewed person's rights before its transaction: no second connection inside a transaction any more. On one's own sessions page the "end all" dialog says this window stays signed in; deactivating one's own account answers with the detail `own_account` and a plain sentence. The sign-in texts take their numbers from the server only.
- Part 5 (the open point of 1 Dec, with F-31): a shared browser keeps its device cookie when the next person signs in there and the browser shows it is that browser (it also sends a session cookie of that device, open or ended; `browserShown` in `session.service.ts`). That person gets a device row of their own under the same key (unique per person and key), so the person before is not "a new device" when they come back. A device cookie alone still gets a new key (F-38), and so does a key of the person's own device that was taken back. After a sign-out the session cookie is gone, so the next sign-in gets a new key (left in `KNOWN-ISSUES.md`). Narrowed by review 06 (below): only an open session of another account counts. Test: `review-05-fixes-small.test.ts`.

## Review 06 fixes, part 2 (2 Dec 2026; F-04, F-10)

- Decision 4: only an **open** session of **another** account on that device proves a shared browser. `endReplacedSessions` ends the other accounts' sessions only with such a session cookie, and `browserShown` keeps the device cookie for the next person only then (one ended by this very sign-in counts). One's own session, or an ended one, proves nothing: the device cookie of a colleague copied once no longer lets a person sign that colleague out, and after a sign-out the next person gets a new cookie.
- `startSession` takes `lockPerson` first (the order of a password change, "end all sessions" and removing a device), so a sign-in that meets one of them waits instead of ending in a deadlock, and two sign-ins of one person run one after the other.
- Tests: probes S1a, S1b, S2a, S2b, M3.

## Review 07 fixes, part 3 (2 Dec 2026; F-16)

`signInWithPassword` and `signInWithPasskey` take the person's lock before they write the password or passkey row (the failed-attempts reset; the passkey's counter), the order of a password change and of removing a passkey. Both pairs deadlocked when they came at the same moment. Test: `review-07-fixes.test.ts`.

## Review 07 fixes, part 4 (2 Dec 2026; F-20)

Starting a view with a hotel turns only "this person's rights cannot be built" (an `AppError`) into "not a hotel of this person"; any other failure (the database) goes up as it is. Test: `review-07-fixes-view.test.ts` (it replaces the rights builder for one account).

## Review 08 fixes, part 4 (3 Dec 2026)

F-21: `completePasswordReset` locks the person before it writes the password row, the order of a password sign-in (review 07, F-16). Probe P-PW (changed: the real reset is the call, the holder plays the sign-in).

## Review 09 fixes, part 4 (16 Dec 2026; F-09, decision 7)

- A wrong password takes the person's lock before it writes the password row (the failed attempt), as a correct one does: at the limit it also writes the account (`locked_until`), and against a password change (the person, then the password row) the two met in a deadlock. Review 08 had reported it and the round dropped it.
- `completeInvitationWithPassword` takes the person's lock before it uses the link and writes the password, as `completePasswordReset` does: the invitation's mail (`sendAccountMail`) takes the person, then closes the earlier link, and the two met in a deadlock.
- Tests: `review-09-fixes.test.ts` (part 4, each with `holdThen`).
