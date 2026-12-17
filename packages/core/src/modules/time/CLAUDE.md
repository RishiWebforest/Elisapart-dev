# Module: time (the time clock, build step 6)

Plan: `../../../../../../docs/plans/time-clock.md` (approved 16 Dec 2026, all 13 decisions as recommended; the explicit yes under `AGENT.md` §9 is its decision 13). Flow: `../../../../../../docs/flows/02-time-clock-and-corrections.md`. Built in four parts; part 1 (the reception phone, PINs and clocking) is built (17 Dec 2026), in slices: 1a data and services, 1b routes, 1c screens (1c-1 the phone's, 1c-2 the admin's), 1d the browser flow and the hotel's guide (`docs/reception-phone-guide.md` in the workspace).

## What it owns

| Table | Belongs to | Notes |
|---|---|---|
| `kiosk_devices` | A hotel (row-level security) | A registered reception phone: name, status (`ACTIVE`, `REPLACED`, `REVOKED`), the hash of its key (`token_hash`, a protected field, never selected for an answer), idle return, language, the PIN failure count and pause. Never deleted |
| `kiosk_pins` | The group (no `unit_id`: a person may clock in several hotels) | One active PIN per person and per digest (partial unique indexes). The digest is HMAC-SHA-256 with `KIOSK_PIN_PEPPER`; only the revocation is written after the insert, once (trigger `app.kiosk_pin_update`, `KIOSK_PIN_LOCKED`). Never deleted |
| `clock_events` | The phone's hotel (row-level security) | Every button pressed, append-only, unique by the id the phone made (`client_event_id`, X-19). Work start and end only from `KIOSK`, `HOME_OFFICE_PHONE` or `SYSTEM` (check) |
| `time_records` | The hotel where the work was done (row-level security) | One row per version of a worked session (`record_key`, `version_no`); the current version is the highest (view `time_record_current`, without voided ones). Append-only. A record keeps its person and hotel across versions (trigger `app.time_record_same_record`) |
| `time_record_pauses` | As its record | The pauses of one version row, copied forward with each new version; inside the session (trigger `app.time_pause_in_session`) |

`app.kiosk_device_for_token(hash)` finds a phone by its key before its hotel is known (decision 13): it switches the scope to system for its one query and back, and answers the phone's id, hotel and status only. It is the only such function; do not add another without asking (`AGENT.md` §9).

## Rules (part 1)

| Rule | Where | Error |
|---|---|---|
| T-1: a phone is registered by who holds `admin.kiosk_devices_manage` in the hotel (Super Admin and hotel director by profile), in a hotel whose time module is not switched off; the key is answered once (the same id again answers the phone without a key) | `registerKioskDevice` | `PERMISSION_DENIED` 403, `NOT_FOUND` 404 (another hotel, R-19), `MODULE_DISABLED` 409, `VALIDATION_ERROR` 400 (`name.length`, `idleReturnSeconds.range`, `displayLocale.unknown`) |
| T-2: replacing names the old phone, which stops at once (`REPLACED`); revoking stops a phone (`REVOKED`); several phones per hotel, each named; renaming with the version; a replaced or revoked phone is not changed | `registerKioskDevice`, `revokeKioskDevice`, `updateKioskDevice` | `INVALID_STATE` 409, `VERSION_CONFLICT` 409, `NOT_FOUND` 404 |
| A key of a phone that is not active, or no key, finds nothing; the phone's other requests answer `DEVICE_NOT_REGISTERED` | `kioskDeviceForKey`, `identify`, `clock` | `DEVICE_NOT_REGISTERED` 401 |
| The reception phone works where the hotel's time module is not switched off (Test, Pilot and Live: the hotel tries it with its own people) | `assertTimeClockOn` | `MODULE_DISABLED` 409 |
| T-3: a PIN is drawn by the portal (`auth.kiosk.pinLength` digits), not active for anyone else in the group and never the person's previous one; shown once to who holds `hr.kiosk_pin_assign` in a hotel of the person (a running or planned assignment: a PIN can be given before the first day); a new one revokes the old (`REASSIGNED`); nobody reads a PIN back | `assignPin`, `pinStateOf` | `PERMISSION_DENIED` 403, `NOT_FOUND` 404, `INVALID_STATE` 409 (deactivated; no free PIN after 50 draws) |
| T-4: the deactivation revokes the PIN (`OFFBOARDED`; `revokePinOf` in `shared.ts`, called by `hr` `deactivate`); a deactivated person's PIN counts as unknown, and a ticket given before does nothing | `deactivate`, `identify`, `clock` | `PIN_NOT_RECOGNISED` 401 |
| T-5: a wrong PIN counts on the phone; at `auth.kiosk.maxPinFailures` in a row the pad pauses for `auth.kiosk.pinPauseSeconds` (security event `KIOSK_PIN_PAUSED`, suspicious; each wrong PIN `KIOSK_PIN_FAILED`); a right PIN resets the count; during the pause even a right PIN waits. The count is kept although the call fails (the outcome leaves the transaction, the error is thrown after it) | `identify` | `PIN_NOT_RECOGNISED` 401, `PIN_LOCKED` 429 (`details[0].message`: until when) |
| T-6: a PIN works on a hotel's phone for a person who works there on the work date (`whoWorks`), or who is still in service there (a last clock-out after the exit day) | `identify`, `clock` (work start) | `NOT_ASSIGNED_TO_HOTEL` 403 |
| The right PIN gives a ticket: the phone, the person and an end (the idle return plus 10 seconds for the network), signed with a key derived from `KIOSK_PIN_PEPPER`. A ticket of another phone, run out or changed, is refused | `identify`, `clock` | `KIOSK_TICKET_EXPIRED` 401 |
| T-8: one open session per person and hotel (the person's lock); work start while in service, a pause start while in pause, work end or a pause while not in service, a pause end without a pause: refused with what is true now (`details[0].message`: since when); the same press id twice is one press; another person's press id answers "not found" | `clock` | `ALREADY_IN_SERVICE`, `ALREADY_IN_PAUSE`, `NOT_IN_SERVICE`, `NO_PAUSE_OPEN` 409; `NOT_FOUND` 404 |
| T-9 (decision 5): a clock-in belongs to the person's published shift in the hotel (each week's latest publication) whose start is nearest, from `time.clock.matchWindowMinutes` before its start until its end; without one it is "no shift planned". The work date is that shift's day (a night shift clocked in after midnight belongs to the day before), else the Berlin date of the start. Times are kept to the second and counted down to whole minutes, never rounded to a step; an early start counts as worked | `matchShift`, `clock` | – |
| A record's department: the matched shift's department as last published, else the person's department in the hotel that day (review 09, section 12, condition 4) | `clock` | – |
| T-10: lateness is the whole minutes after the planned start; up to `time.lateness.toleranceMinutes` nothing; from the next minute `late_beyond_tolerance`. The tolerance of the day is kept on the record | `clock` | – |
| T-11: work end with a pause still open closes the pause at the same moment (end source `SYSTEM`, marked `FORGOTTEN_PAUSE`, the record too); the correction comes with part 3 | `clock` | – |

Each press writes its clock event and a new version of the record (`version_reason` `CLOCK_EVENT`, `caused_by_clock_event_id`), the pauses copied forward.

## Routes (slice 1b)

| Route | Who | Service |
|---|---|---|
| `POST /kiosk/devices/:id` | Signed in on the phone, `admin.kiosk_devices_manage` in the hotel | `registerKioskDevice`; the first time it sets the phone's key (`ep_kiosk`, http-only, 400 days, sent again with each kiosk answer) and the phone's language, and ends the admin's session on the phone (`signOut`). The same id again answers the phone (200) and sets nothing |
| `GET /admin/kiosk-devices?unitId=` | `admin.kiosk_devices_manage` | `listKioskDevices` |
| `PUT /admin/kiosk-devices/:id`, `POST /admin/kiosk-devices/:id/revoke` | `admin.kiosk_devices_manage` | `updateKioskDevice`, `revokeKioskDevice` (with the version) |
| `POST /kiosk/identify` | The phone's key | `identify` |
| `POST /kiosk/actions/:clientEventId` | The phone's key and a ticket | `clock` (the id is a UUID version 7 the phone made, X-4) |
| `GET`, `POST /admin/employees/:id/kiosk-pin` | `hr.kiosk_pin_assign` in a hotel of the person | `pinStateOf`; `assignPin` (201, the PIN once) |
| `GET /admin/kiosk-pins?unitId=` | `hr.kiosk_pin_assign` in the hotel | `listPinStates` (slice 1c-2): the hotel's people with a running or planned assignment, not deactivated, as far as the reader sees them (E-1), each with whether a PIN is active and since when. Not paged (a hotel's staff) |

The kiosk routes go through `kioskRoute()` (`apps/web/server/route.ts`): it reads the `ep_kiosk` cookie only, never a session, and finds the phone with `kioskDeviceForKey`; the handler gets `device` and `kiosk` (`kioskContextOf`, the phone's hotel at this moment). No key, or the key of a replaced or revoked phone, answers `DEVICE_NOT_REGISTERED` 401 and removes the cookie. `route()` never reads the kiosk cookie, so the key opens no other route (`apps/web/tests/kiosk-routes.test.ts` calls every session route with the key alone: all 401).

## Screens (slice 1c)

| Screen | Address | Reads |
|---|---|---|
| KIO-01, KIO-02 (one page: the ticket stays in the page's memory) | `/kiosk` | `kioskDeviceForKey` (the phone, its hotel, name, idle return, language, pad length); then the kiosk routes |
| KIO-03 | `/kiosk/setup` | Without a key: sign in first (T-1, no pairing code). Signed in: `kioskSetupOf` (the hotels where the admin may register a phone, time module not OFF, with their active phones). Registered: "Aktiv", then `/kiosk` |
| ADM-18 (cards "Rezeptionsgeräte" and "PIN-Verwaltung") | `/admin/time/settings`, menu entry `time-settings` ("Zeit & Abwesenheiten"; module `time`, either right) | `listKioskDevices`, `listPinStates`; each card only with its own right in the active hotel |
| ADM-20's PIN card | `/admin/employees/:id` (data tab) | `pinCardOf`: null (no card) unless the reader holds `hr.kiosk_pin_assign` in a hotel of the person whose time module is not OFF; `mayAssign` not during a view as another person nor for a deactivated person |

The onboarding item `kiosk-pin` ("Stempel-PIN vergeben", `hr` `checklistOf`): only where the home hotel's time module is not OFF; done while a PIN is active; may be marked "does not apply" (someone who never clocks in at reception).

## Settings

`auth.kiosk.pinLength` (4, central), `auth.kiosk.maxPinFailures` (5, per hotel), `auth.kiosk.pinPauseSeconds` (60, per hotel), `time.lateness.toleranceMinutes` (10, central), `time.clock.matchWindowMinutes` (180, per hotel). Read for the phone's hotel at the phone's time.

## Secrets

`KIOSK_PIN_PEPPER` (environment, at least 32 characters, `secrets.ts`): the PIN digests and the tickets. Without it a PIN cannot be given or checked (`NotSetUpError`). Changing it makes every PIN unknown; `pepper_key_id` (`k1`) is kept with each PIN for a later change of the secret. The phone's key is made like a session token (`auth/crypto.ts`).

## Locks

- `identify`: the phone's row (`FOR UPDATE`), then reads.
- `clock`: the person (`lockEmployee`), then the person's record rows. A clock never takes a week or a shift.
- `assignPin`: the person, then their PIN rows: the order of the deactivation (`hr` `deactivate` → `revokePinOf`).
- Replacing a phone: the old phone's row, then the new row.

## Readers

The phone's routes run in the phone's hotel only (scope: that one hotel, no person): `identify` and `clock` see that hotel's records, shifts and assignments, and the group's people and PINs. "One open session per person" is therefore per hotel: a person in service in another hotel can start here (a check across hotels would need a new read across hotels, `AGENT.md` §9). Decided by Rishi, 17 Dec 2026, for now. `listKioskDevices` needs the right in the hotel (rule X-18, row in `rule-reads.test.ts`).

## Record types

`KioskDevice` (its history: registered, renamed, replaced, revoked). `TimeRecord` joins with part 3, with its history and its reads. A PIN given or revoked is written on the employee (`Employee`, field `kioskPin`, never the PIN).

## Not built yet

Parts 2 to 4: the own phone, statuses and the live board, reminders and the stale session, corrections and MAX facts, offline and holidays.

## Tests

`tests/time-clock.test.ts` (T-1 to T-11, the clock table, the exit day, two work starts at the same moment with `holdThen`); rows in `rule-reads.test.ts` (KioskDevice), `registry.test.ts` and `rule-same-id.test.ts` (`kiosk/devices/:id`); `tests/time-clock-admin.test.ts` (ADM-18's PIN list, ADM-20's PIN card, the onboarding item, the menu entry); `apps/web/tests/kiosk-routes.test.ts` (the routes: registering ends the session and sets the key, the key opens nothing else, a session opens no kiosk route, the PIN and the buttons, the same press twice at once, the pause after wrong PINs, a revoked phone, the PIN card, ADM-18's PIN list); browser flow `apps/web/e2e/time-clock.spec.ts` (a PIN given on ADM-18, the phone registered on KIO-03, a wrong PIN, then start, pause, pause end and end with the PIN typed again before each press, the record checked, the phone revoked on ADM-18 and refused at once).
