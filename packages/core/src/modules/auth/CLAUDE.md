# auth module (sessions and password sign-in, 18 Nov 2026; passkeys, e-mail links, account pages next)

## Owns

Signing in and the session that follows. Plan: `../../../../../docs/plans/foundation.md` (rules A-1…A-24, S-1…S-6; routes in B4). Tables: area 01 of the data model (users, credentials, devices, sessions, `audit.security_events`).

- `session.service.ts`: `startSession`, `authenticateSession` (expiry, idle lock, restricted sessions), `endSession`, `signOut`, `requireStepUp`, and the two helpers every re-authentication uses (`markReauthenticated`, `countFailedReauthentication`). `authTx` is the scope for sign-in work: no units, central settings readable.
- `password.service.ts`: `signInWithPassword`, `reauthenticateWithPassword` (unlock and step-up), `assertMaySignIn`.
- `overview.ts`: `sessionOverview` (what the app shell needs), `setActiveUnit` (hotel switcher).
- `events.ts`: `writeSecurityEvent`. `crypto.ts`: random secrets, SHA-256, Argon2id.
- Routes (`apps/web/app/api/v1/`): `POST auth/password`, `POST auth/logout`, `GET auth/session`, `POST auth/unlock/password`, `POST auth/step-up/password`, `PUT session/active-unit`.

## Model

- `sessions`: the cookie holds a random token; the row holds its SHA-256. `last_activity_at` moves on user requests only; `locked_at`, `failed_unlock_attempts`, `step_up_at`, `absolute_expires_at`, `ended_at` + `end_reason`.
- `devices`: one per browser and user, recognised by the device cookie's hash.
- `password_credentials.hash`: Argon2id (19 MiB, 2 passes). Never selected for an API response.
- `audit.security_events`: append-only; `occurred_at` is the time of the action (pass `at: now`), not the database clock.

## States and transitions

| From           | To     | Where                                                                                                                   | Who            |
| -------------- | ------ | ----------------------------------------------------------------------------------------------------------------------- | -------------- |
| –              | ACTIVE | `startSession` after a correct password (later passkey, link)                                                           | the user       |
| ACTIVE         | LOCKED | `authenticateSession`, idle ≥ `auth.session.lockAfterMinutes`                                                           | System         |
| LOCKED         | ACTIVE | `reauthenticateWithPassword` (later passkey)                                                                            | the user       |
| ACTIVE, LOCKED | ENDED  | sign-out (LOGOUT), expiry (EXPIRED), too many unlock attempts (UNLOCK_FAILED), account not active (ACCOUNT_DEACTIVATED) | user or System |

## Rules

- A wrong address and a wrong password get the same answer and take the same time (`burnPasswordCheck`). Attempts are counted per address entered, from the security events, so unknown addresses are counted and blocked the same way.
- After `auth.login.maxFailedAttempts` failures the address is blocked for `auth.login.tempLockMinutes`; attempts during the block are not counted, so hammering cannot extend it. A known account also gets `users.locked_until`.
- "Not active" and "support access not active" are said only after a correct password.
- Requests with `X-Activity: background` do not count as activity.
- A locked session accepts only routes with `auth: 'session-any'`; a restricted session (external account that needs a passkey, signed in by password) only `'session-restricted'` and `'session-any'`.
- Wrong attempts on the lock screen or a step-up: `auth.unlock.maxFailedAttempts`, then the session ends.
- A failure that must be recorded returns its error from the transaction and throws after the commit; throwing inside would roll the record back.

## Errors

| Code                                             | HTTP | When                                                                                |
| ------------------------------------------------ | ---- | ----------------------------------------------------------------------------------- |
| `UNAUTHENTICATED`                                | 401  | No, unknown, ended or expired session (the route wrapper clears the cookie)         |
| `SESSION_LOCKED`                                 | 423  | Locked session on a normal route: show the lock screen                              |
| `PASSKEY_REQUIRED`                               | 403  | Restricted session on a normal route                                                |
| `INVALID_CREDENTIALS`                            | 422  | Wrong address or password; `details[0]` = `attemptsLeft`                            |
| `LOGIN_TEMPORARILY_LOCKED`                       | 429  | Address blocked; `details[0]` = `retryAfter` in seconds                             |
| `ACCOUNT_DEACTIVATED`, `SUPPORT_ACCESS_INACTIVE` | 403  | After correct credentials only                                                      |
| `UNLOCK_ATTEMPTS_EXHAUSTED`                      | 401  | Third wrong attempt on the lock screen; the session has ended                       |
| `STEP_UP_REQUIRED`                               | 403  | A critical action without a check in the last `auth.stepUp.validMinutes`            |
| `UNIT_OUT_OF_SCOPE`                              | 403  | Switching to a hotel outside the person's area, or "All Hotels" with fewer than two |

## Tests

`packages/core/tests/auth-password.test.ts`, `apps/web/tests/auth-routes.test.ts`.

## Pitfalls

- Every function takes `now`; tests move time with it. Don't call `new Date()` inside the rules.
- Cookie names carry the `__Host-` prefix on HTTPS only (`apps/web/server/cookies.ts`); on `http://localhost` they are `ep_session` and `ep_device`.
