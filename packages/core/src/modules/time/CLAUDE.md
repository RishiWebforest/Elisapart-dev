# Module: time (the time clock, build step 6)

Plan: `../../../../../../docs/plans/time-clock.md` (approved 16 Dec 2026, all 13 decisions as recommended; the explicit yes under `AGENT.md` §9 is its decision 13). Flow: `../../../../../../docs/flows/02-time-clock-and-corrections.md`. Built in four parts; part 1 (the reception phone, PINs and clocking) is built (17 Dec 2026), in slices: 1a data and services, 1b routes, 1c screens (1c-1 the phone's, 1c-2 the admin's), 1d the browser flow and the hotel's guide (`docs/reception-phone-guide.md` in the workspace). Part 2 (the own phone, live status and reminders; plan `../../../../../../docs/plans/time-clock-part2.md`, approved 17 Dec 2026) is built (17 Dec 2026), in slices 2a (data and services), 2b (routes), 2c-1 (the staff screens), 2c-2 (the admin screens) and 2d (the browser flow and the hotel's guide, section "Status setzen").

## What it owns

| Table | Belongs to | Notes |
|---|---|---|
| `kiosk_devices` | A hotel (row-level security) | A registered reception phone: name, status (`ACTIVE`, `REPLACED`, `REVOKED`), the hash of its key (`token_hash`, a protected field, never selected for an answer), idle return, language, the PIN failure count and pause. Never deleted |
| `kiosk_pins` | The group (no `unit_id`: a person may clock in several hotels) | One active PIN per person and per digest (partial unique indexes). The digest is HMAC-SHA-256 with `KIOSK_PIN_PEPPER`; only the revocation is written after the insert, once (trigger `app.kiosk_pin_update`, `KIOSK_PIN_LOCKED`). Never deleted |
| `clock_events` | The phone's hotel (row-level security) | Every button pressed, append-only, unique by the id the phone made (`client_event_id`, X-19). Work start and end only from `KIOSK`, `HOME_OFFICE_PHONE` or `SYSTEM` (check) |
| `time_records` | The hotel where the work was done (row-level security) | One row per version of a worked session (`record_key`, `version_no`); the current version is the highest (view `time_record_current`, without voided ones). Append-only. A record keeps its person and hotel across versions (trigger `app.time_record_same_record`) |
| `time_record_pauses` | As its record | The pauses of one version row, copied forward with each new version; inside the session (trigger `app.time_pause_in_session`) |
| `presence_status_entries` (part 2) | The session's hotel (row-level security) | A live status: out of house (note up to 200 characters, expected return, visibility `ALL_EMPLOYEES` or `LEADERSHIP_ONLY`) or temporary (a label from the master list `presence-status`, its text copied, an optional end). Names its session (`time_record_key`), who set it and how (`set_via` `EMPLOYEE`, `ADMIN`, `KIOSK`, the phone). One open entry per person and hotel (partial unique index where `ended_at` is null, as T-8). Only the end is written, once and together (`ended_at`, `ended_by_id` (null: the portal), `end_reason` `ENDED`, `REPLACED`, `WORK_END`, `RAN_OUT`); `label_value_id` may change (a master data merge moves it); anything else raises `PRESENCE_ENTRY_LOCKED` (trigger `app.presence_entry_update`). Never deleted. No audit entries: the table is the history |

The index `time_records_open_idx` (hotel, start, where the end is empty) serves the live reads and the minute job.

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
| T-5 (review 10 F-01, decision 2): a PIN not good on this phone (unknown, deactivated, or of someone who does not work in this hotel that day) counts as wrong and answers as unknown; wrong PINs are counted within `auth.kiosk.pinFailWindowMinutes` from the first (`pin_fail_window_from`), and a right PIN in between does not reset the count; at `auth.kiosk.maxPinFailures` the pad pauses for `auth.kiosk.pinPauseSeconds` (security event `KIOSK_PIN_PAUSED`, suspicious; each wrong PIN `KIOSK_PIN_FAILED`) and whoever holds `admin.kiosk_devices_manage` in the hotel is told (`time.kiosk.pin-paused`, decision D-1); during the pause even a right PIN waits. The security log lists a phone's events to who manages sessions in its hotel. The count is kept although the call fails (the outcome leaves the transaction, the error is thrown after it) | `identify` | `PIN_NOT_RECOGNISED` 401, `PIN_LOCKED` 429 (`details[0].message`: until when) |
| T-6: a PIN works on a hotel's phone for a person who works there on the work date (`whoWorks`), or who is still in service there (a last clock-out after the exit day); any other PIN answers as unknown and counts (T-5) | `identify`, `clock` (work start) | `PIN_NOT_RECOGNISED` 401; `NOT_ASSIGNED_TO_HOTEL` 403 (a work start whose work date the ticket's day did not cover) |
| The right PIN gives a ticket: the phone, the person, the PIN and an end (the idle return plus 10 seconds for the network), signed with a key derived from `KIOSK_PIN_PEPPER`. A ticket of another phone, run out or changed, is refused. A press checks under the person's lock that the phone is still active (read with a share lock, so a revoke at the same moment wins or waits) and that the ticket's PIN is still the person's active one (`assertKioskPress`, review 10 F-06) | `identify`, `clock`, `setStatusAtKiosk` | `KIOSK_TICKET_EXPIRED` 401, `DEVICE_NOT_REGISTERED` 401, `PIN_NOT_RECOGNISED` 401 |
| T-8: one open session per person and hotel (the person's lock); work start while in service, a pause start while in pause, work end or a pause while not in service, a pause end without a pause: refused with what is true now (`details[0].message`: since when); the same press id twice is one press; another person's press id answers "not found" | `clock` | `ALREADY_IN_SERVICE`, `ALREADY_IN_PAUSE`, `NOT_IN_SERVICE`, `NO_PAUSE_OPEN` 409; `NOT_FOUND` 404 |
| T-9 (decision 5): a clock-in belongs to the person's published shift in the hotel (each week's latest publication) whose start is nearest, from `time.clock.matchWindowMinutes` before its start until its end; without one it is "no shift planned". The work date is that shift's day (a night shift clocked in after midnight belongs to the day before), else the Berlin date of the start. Times are kept to the second and counted down to whole minutes, never rounded to a step; an early start counts as worked | `matchShift`, `clock` | – |
| A record's department: the matched shift's department as last published, else the person's department in the hotel that day (review 09, section 12, condition 4). An open record follows its shift's department as last published (the live reads and the PIN screen read it from the shift); the version that closes it takes it, and a closed record keeps it (review 10 F-12, decision 7) | `clock`, `openSessionsIn`, `applyPress` | – |
| T-10: lateness is the whole minutes after the planned start; up to `time.lateness.toleranceMinutes` nothing; from the next minute `late_beyond_tolerance`. The tolerance of the day is kept on the record. A shift that already has a session counts no lateness for a later one, which still belongs to the shift (review 10 F-02, decision 3) | `clock` | – |
| T-11: work end with a pause still open closes the pause at the same moment (end source `SYSTEM`, marked `FORGOTTEN_PAUSE`, the record too); the correction comes with part 3 | `clock` | – |

Each press writes its clock event and a new version of the record (`version_reason` `CLOCK_EVENT`, `caused_by_clock_event_id`), the pauses copied forward.

## Rules (part 2, slice 2a)

Every press goes through one writer, `applyPress` (X-21), which takes who is pressing: the reception phone (`KIOSK`, with the phone), the own phone (`OWN_PHONE`, the account), home office on the own phone (`HOME_OFFICE_PHONE`), or the portal (`SYSTEM` with a reason and its moment). `clock` (the phone, with the ticket), `clockOwn` (signed in) and `closeStaleSession` (the minute job) check their own way in, then call it. Work start and end come only from `KIOSK`, `HOME_OFFICE_PHONE` or `SYSTEM`.

| Rule | Where | Error |
|---|---|---|
| T-7: pause start and end on the own phone with `time.clock_own` in the session's hotel (source `OWN_PHONE`, `created_by_id` the account); work start and end on the own phone are refused (home office excepted, T-12); a hotel outside the person's area answers "not found" (R-19); someone without an employee record is refused; the same press id twice is one press | `clockOwn` | `PERMISSION_DENIED` 403, `CLOCK_IN_REQUIRES_RECEPTION_DEVICE` 422, `NOT_FOUND` 404, the T-8 codes 409 |
| T-12: home-office start on the own phone needs `time.clock_home_office` in the hotel at the moment of clocking (review 09 condition 6) and a home-office shift of the person in the latest publication, from `time.clock.matchWindowMinutes` before its start until its end; only home-office shifts match. The record is `is_home_office`, source `HOME_OFFICE_PHONE`, lateness as any start. Home-office end on the own phone ends only a home-office session (it needs `time.clock_own` only, so a right taken away during the session still lets it end); the reception phone ends any session | `clockOwn`, `applyPress` | `HOME_OFFICE_NOT_AUTHORISED` 403, `NOT_ROSTERED_HOME_OFFICE` 422, `CLOCK_IN_REQUIRES_RECEPTION_DEVICE` 422 |
| T-13: a person sets out of house or a temporary status with `time.status_set_own`, only while in service in that hotel; a new status ends the one before (`REPLACED`); the person ends theirs (`ENDED`; ending twice answers the entry); work end ends it at the same moment (`WORK_END`, by the person's account, or null when the portal closes); visibility "leadership only" unless "all" is chosen. A field of the other kind is refused, not dropped | `setStatus`, `endStatus`, `applyPress` | `VALIDATION_ERROR` 400 (`kind.unknown`, `labelValueId.not_used`/`required`, `endsAt.not_used`/`after_now`, `note.length`/`not_used`, `expectedReturnAt.after_now`/`not_used`, `visibility.unknown`/`not_used`, the list's own codes for the label), `NOT_IN_SERVICE` 409, `NOT_FOUND` 404 |
| T-14: who holds `time.status_set_manual` in the hotel sets or ends either status for someone in service there (`set_via` `ADMIN`) | `setStatusFor`, `endStatusFor` | `PERMISSION_DENIED` 403, `NOT_FOUND` 404 (another hotel), `NOT_IN_SERVICE` 409 |
| T-33: "Status setzen" on the reception phone after the PIN, with quick choices (back in / ends in 1 to 1,440 minutes), no note; a field of the other kind is refused (review 10 F-08); the PIN is the authority, as for a press (no right asked); the person's account, if any, is named as who set it | `setStatusAtKiosk` | `VALIDATION_ERROR` 400 (`returnIn.range`, `endsIn.range`, `returnInMinutes.not_used`, `endsInMinutes.not_used`), `KIOSK_TICKET_EXPIRED` 401, `NOT_IN_SERVICE` 409 |
| T-32: a temporary status past its end counts as ended at once (every read takes the caller's moment); the next change or the minute job writes it as `RAN_OUT` at its end time, ended by nobody | `endOpenStatus`, `endRanOutStatuses` | – |
| T-29: the live status: Pause while a pause is open; else the open status (out of house, or the temporary label, which stays in the In-Dienst or Home-Office group); else Home-Office in a home-office session; else Im Dienst | `liveOf` | – |
| T-15: who holds `time.live_status_view` in a hotel sees the people in service there (name, status, since when, where: the phone's name or Home-Office); people who are off are not listed; when nobody is in, the next shift today. The out-of-house note and return show when the entry is for all (not in a view as another person), to the person, and with `time.live_status_details_view` (heads: their departments; protected field `time.status.outOfHouseNote`). An out-of-house row names its `visibility` (who the person let see the note) | `colleaguesOf` | `UNIT_OUT_OF_SCOPE` 403 |
| T-30: the live board of one hotel, for who holds `time.live_status_details_view` there for the whole hotel: everyone in service; everyone with a published shift today who works there that day and has not clocked (`PLANNED`, from start plus `missingStartMinutes` `MISSING_START`, with when the reminder was sent); sessions past their planned end plus `missingEndMinutes` (`missingEnd`); no shift planned and lateness marked; people done for the day drop off; counts. Slice 2c-2: each row's `phone` (the number on the record, only where the reader may see the record, E-1), `mayStatus` (`time.status_set_manual` in the hotel, never during a view as another person) and the three `settings` the page names | `liveBoardOf` | `PERMISSION_DENIED` 403 (also a department head), `UNIT_OUT_OF_SCOPE` 403 |
| T-16: the minute job plans one reminder per shift and planned moment to the person's active account: "missing start" `missingStartMinutes` after a start within the last two hours without a clock-in; "missing end" `missingEndMinutes` after the end of a session still open and matched to the shift. Inside the quiet period it is planned at its end. Only where the time module is Live or in Pilot. When it fires, it is skipped (with the reason) unless it still applies: the shift still published at that time, the person still working there that day with an active account, the module usable for them, not clocked (start) or still in that session (end) | `planClockReminders`, `TIME_CLOCK_REMINDERS` | – |
| T-17 (review 10 F-10, decision 6, D-2): a forgotten session is closed by the minute job through `applyPress` (`SYSTEM`, `STALE_SESSION_AUTO_CLOSE`): one with a planned end (as last published) once that end plus `time.reminders.missingEndMinutes` plus `time.session.closeGraceMinutes` has passed, at the planned end; one without a shift once it is `time.session.maxOpenHours` old, at its start plus the limit; never before its last press. A clock-out by hand later than the planned end plus those minutes marks the record `LATE_CLOCK_OUT` (part 3 offers a correction); an open pause closes with it (`SYSTEM`, `STALE_SESSION`); the record is marked `STALE_SESSION`; an open status ends (`WORK_END`). The person's active account is told (`time.session.auto-closed`). Wherever the phone works (any stage but OFF) | `closeStaleSessions` | – |

The minute job `time.tick` (`runTimeTick`, every minute) runs its three parts (statuses, stale sessions, reminders) each by itself: a part that fails is logged (`time.tick:<part>` in the error log) and the others still run. Each person or reminder is one transaction of its own, in the system scope.

Messages (group `time`, not mandatory, offered to who holds `time.clock_own` or `admin.kiosk_devices_manage`): `time.kiosk.pin-paused` on `KioskDevice` (review 10 D-1; the fan-out keeps who manages the phones of its hotel, `kioskDeviceAccess`); `time.clock.missing-start` and `time.clock.missing-end` on `Shift` (by its key), `time.session.auto-closed` on `TimeRecord` (by its record key). The fan-out sends them only to the person, where they clock their own time and the module is usable for them (`clockMessageAccess`). The link opens `/time`.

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

Part 2 (slice 2b):

| Route | Who | Service |
|---|---|---|
| `GET /time/me` | Signed in (an empty view for someone who clocks nowhere) | `myTime` |
| `POST /time/actions/:clientEventId` | `time.clock_own`; home-office start also `time.clock_home_office` | `clockOwn` (`{ unitId, action }`; the id a UUID version 7 the page made) |
| `PUT /time/status/:id`, `POST /time/status/:id/end` | `time.status_set_own` | `setStatus` (`{ unitId, kind, labelValueId?, note?, expectedReturnAt?, visibility?, endsAt? }`), `endStatus` |
| `GET /time/colleagues?unitId=` | `time.live_status_view` | `colleaguesOf` |
| `GET /admin/time/live?unitId=` | `time.live_status_details_view` for the whole hotel | `liveBoardOf` |
| `PUT /admin/time/status/:id`, `POST /admin/time/status/:id/end` | `time.status_set_manual` | `setStatusFor` (`{ employeeId, … }`), `endStatusFor` |
| `POST /kiosk/status/:id` | The phone's key and a ticket | `setStatusAtKiosk` (`{ ticket, kind, labelValueId?, returnInMinutes?, visibility?, endsInMinutes? }`) |

Input shapes are in `apps/web/server/time-schemas.ts`; what a person can get wrong is checked by the services. The three routes that make a status under a page's id have rows in `rule-same-id.test.ts`; the routes are tested in `apps/web/tests/time-routes.test.ts`.

The kiosk routes go through `kioskRoute()` (`apps/web/server/route.ts`): it reads the `ep_kiosk` cookie only, never a session, and finds the phone with `kioskDeviceForKey`; the handler gets `device` and `kiosk` (`kioskContextOf`, the phone's hotel at this moment). No key, or the key of a replaced or revoked phone, answers `DEVICE_NOT_REGISTERED` 401 and removes the cookie. `route()` never reads the kiosk cookie, so the key opens no other route (`apps/web/tests/kiosk-routes.test.ts` calls every session route with the key alone: all 401).

## Screens (slice 1c)

| Screen | Address | Reads |
|---|---|---|
| KIO-01, KIO-02 (one page: the ticket stays in the page's memory) | `/kiosk` | `kioskDeviceForKey` (the phone, its hotel, name, idle return, language, pad length); then the kiosk routes |
| KIO-03 | `/kiosk/setup` | Without a key: sign in first (T-1, no pairing code). Signed in: `kioskSetupOf` (the hotels where the admin may register a phone, time module not OFF, with their active phones). Registered: "Aktiv", then `/kiosk` |
| ADM-18 (cards "Rezeptionsgeräte" and "PIN-Verwaltung") | `/admin/time/settings`, page `time-settings` (module `time`, either right; since part 2 the tab "Einstellungen" of the entry "Zeit & Abwesenheiten") | `listKioskDevices`, `listPinStates`; each card only with its own right in the active hotel |
| ADM-20's PIN card | `/admin/employees/:id` (data tab) | `pinCardOf`: null (no card) unless the reader holds `hr.kiosk_pin_assign` in a hotel of the person whose time module is not OFF; `mayAssign` not during a view as another person nor for a deactivated person |

Part 2 (slice 2c-1):

| Screen | Address | Reads |
|---|---|---|
| EMP-04 Zeit & Status | `/time`, page `time-status` (hidden, entry `roster-time`; module `time`, `time.clock_own`) | `myTime` (with `mayStatus`: "Status setzen" shows only to who may set their own status in one of the hotels); presses through `POST /time/actions/:id` (the id made by the page, sent again unchanged after a lost answer), statuses through `PUT /time/status/:id` (the sheet `components/time/status-sheet.tsx`; a time typed as HH:MM means its next occurrence, `nextClockTime`) and `POST /time/status/:id/end` |
| EMP-08 Kollegen | `/time/colleagues`, page `time-colleagues` (hidden, entry `roster-time`, before `time-status` in the list; `time.live_status_view`) | `colleaguesOf` for the hotel in the top bar; with "All hotels" the first hotel where the page opens, `?hotel=` another one |
| KIO-02 "Status setzen" | `/kiosk` after the PIN | `kioskStatusLabels` (the list's active central values and the phone's hotel's own, loaded with the page); quick choices without typing (decision 4), `POST /kiosk/status/:id` |

Part 2 (slice 2c-2):

| Screen | Address | Reads |
|---|---|---|
| "Zeit & Abwesenheiten" | `/admin/time`, menu entry `time-admin` (module `time`; the board's right for the whole hotel, or either right of ADM-18) | Nothing: it sends the reader to the first tab they may open in the hotel looked at (the live board, else the settings) |
| ADM-07 Live-Status | `/admin/time/live`, page `time-live` (hidden, entry `time-admin`; `time.live_status_details_view` with the mark `wholeUnit`: the scope "all records", so not a department head) | `liveBoardOf` for the hotel in the top bar; with "All hotels" the first hotel where the board opens, `?hotel=` another one. Warnings for a missing clock-in (with the reminder's time) and a missing clock-out (with the reminder's time and the portal's closing after `maxOpenHours`), each with "Anrufen" where there is a number; four tiles (`KpiTile`, rule U-15); the table (phone: cards); a row opens its details with "Außer Haus setzen", "Vorübergehenden Status setzen", "Status beenden" and "Anrufen"; "Status manuell setzen" picks a person in service and the kind, then the status sheet of EMP-04 with the person (`PUT /admin/time/status/:id`); "Nur Abweichungen zeigen" keeps a missing start or end, lateness beyond tolerance and sessions without a planned shift |
| ADM-18 | `/admin/time/settings`, page `time-settings` (now hidden, entry `time-admin`) | As in part 1, under the tab row |
| DH-01 "Heute" (T-31) | `/department` | The page adds `colleaguesOf` for today's people where the head sees colleagues (`accessToPath('/time/colleagues')`): "Im Dienst seit 07:58", "Außer Haus seit 09:35 (Metro), zurück gegen 11:30" (the note only where `colleaguesOf` reveals it: the head's departments, OQ-62). The roster module does not read the time module (the time module reads the roster) |

"Zeit & Abwesenheiten" has the tab row Live-Status · Einstellungen (`components/time/time-admin-tabs.tsx`, `timeAdminTabsFor` in `server/time-tabs.ts`; "Zeiterfassung" and "Korrekturen" join with part 3). ADM-07 asks the server again every minute while visible.

"Dienstplan & Zeit" has the tab row Dienstplan · Zeit & Status · Kollegen (`components/time/time-tabs.tsx`; each tab only where `accessToPath` answers `ok` for the hotel in the top bar, `server/time-tabs.ts`; no row with fewer than two tabs). The menu entry stays marked on `/time` (`also` in the shell). EMP-04 and EMP-08 ask the server again every minute while visible (`useRefreshEvery`, D-20). `LiveStatusDot` (`components/time/live-status-dot.tsx`, Figma 28:63) draws every live status, the reception phone's included.

The onboarding item `kiosk-pin` ("Stempel-PIN vergeben", `hr` `checklistOf`): only where the home hotel's time module is not OFF; done while a PIN is active; may be marked "does not apply" (someone who never clocks in at reception).

## Settings

`auth.kiosk.pinLength` (4, central), `auth.kiosk.maxPinFailures` (5, per hotel, at most 10), `auth.kiosk.pinPauseSeconds` (60, per hotel, at least 60), `auth.kiosk.pinFailWindowMinutes` (10, central; review 10), `time.lateness.toleranceMinutes` (10, central), `time.clock.matchWindowMinutes` (180, per hotel). Read for the phone's hotel at the phone's time. Part 2 (central): `time.reminders.missingStartMinutes` (10), `time.reminders.missingEndMinutes` (30), `time.session.maxOpenHours` (16, sessions without a shift), `time.session.closeGraceMinutes` (120; review 10 D-2).

Master list `presence-status` (central, generic, hotels may add their own): Besprechung, Schulung, Außentermin, seeded once.

## Secrets

`KIOSK_PIN_PEPPER` (environment, at least 32 characters, `secrets.ts`): the PIN digests and the tickets. Without it a PIN cannot be given or checked (`NotSetUpError`). Changing it makes every PIN unknown; `pepper_key_id` (`k1`) is kept with each PIN for a later change of the secret. The phone's key is made like a session token (`auth/crypto.ts`).

## Locks

- `identify`: the phone's row (`FOR UPDATE`), then reads.
- A press from the phone (`clock`, `setStatusAtKiosk`): the person, then the phone's row (`FOR SHARE`, `assertKioskPress`).
- `clock`: the person (`lockEmployee`), then the person's record rows. A clock never takes a week or a shift.
- `assignPin`: the person, then their PIN rows: the order of the deactivation (`hr` `deactivate` → `revokePinOf`).
- Replacing a phone: the old phone's row, then the new row.
- `clockOwn`, `setStatus`, `setStatusFor`, `setStatusAtKiosk`: the person (`lockEmployee`), then the session's record rows, then the person's status rows: the order of a press, which ends a status at work end. `endStatus` and `endStatusFor` read the entry for its person, lock the person, then read the entry again.
- The minute job: one person (the stale close: the person's lock, then the session read again and still stale) or one reminder per transaction. It reads the candidates first in a transaction of its own and never holds two people at once.

## Readers

The phone's routes run in the phone's hotel only (scope: that one hotel, no person): `identify` and `clock` see that hotel's records, shifts and assignments, and the group's people and PINs. "One open session per person" is therefore per hotel: a person in service in another hotel can start here (a check across hotels would need a new read across hotels, `AGENT.md` §9). Decided by Rishi, 17 Dec 2026, for now. `listKioskDevices` needs the right in the hotel (rule X-18, row in `rule-reads.test.ts`).

## Record types

`KioskDevice` (its history: registered, renamed, replaced, revoked). `TimeRecord` (part 2, by its record key: the auto-closed message; its history and its reads join with part 3). `PresenceStatusEntry` (its own table is its history). `Shift` (a published shift by its key: the clock reminders; no history of its own). A PIN given or revoked is written on the employee (`Employee`, field `kioskPin`, never the PIN).

The live reads (`openSessionsIn`, `colleaguesOf`, `liveBoardOf`, `myTime`) are a query in TypeScript, not a database view: whether a temporary status has run out depends on the caller's moment.

## Not built yet

Parts 3 and 4: records, corrections and MAX facts (with ADM-07's "Dienst beenden (Zeitkorrektur)"), offline and holidays. The tile and rows "Krank" on ADM-07 and DH-01's sick and vacation line come with step 7.

## Tests

`tests/time-presence.test.ts` (part 2: T-7, T-12 to T-17, T-29 to T-33, the board's numbers, `mayStatus` and settings with a reader who may not see the records; the readers of two departments and two hotels; the minute job with a failing part; three same-moment cases with `holdThen`: an own-phone pause against work end at reception, two statuses, a status against the stale close); `tests/time-clock.test.ts` (T-1 to T-11, the clock table, the exit day, two work starts at the same moment with `holdThen`); rows in `rule-reads.test.ts` (KioskDevice; part 2: TimeRecord, PresenceStatusEntry, Shift), `rule-second-way.test.ts` (part 2: the writers of presses and statuses), `registry.test.ts` and `rule-same-id.test.ts` (`kiosk/devices/:id`); `tests/time-clock-admin.test.ts` (ADM-18's PIN list, ADM-20's PIN card, the onboarding item, the menu entry; part 2: EMP-04 and EMP-08 in the page list, `mayStatus`, the reception phone's status labels; ADM-07 and the entry "Zeit & Abwesenheiten" in the page list); `apps/web/tests/format.test.ts` (`nextClockTime`, `formatHoursTenths`); `apps/web/tests/kiosk-routes.test.ts` (the routes: registering ends the session and sets the key, the key opens nothing else, a session opens no kiosk route, the PIN and the buttons, the same press twice at once, the pause after wrong PINs, a revoked phone, the PIN card, ADM-18's PIN list); browser flow `apps/web/e2e/time-clock.spec.ts` (a PIN given on ADM-18, the phone registered on KIO-03, a wrong PIN, then start, pause, pause end and end with the PIN typed again before each press, the record checked, the phone revoked on ADM-18 and refused at once); part 2's browser flows `apps/web/e2e/time-presence.spec.ts` (Laura starts at the reception phone, pauses and ends the pause on her own phone and sets "Außer Haus" for the management only; a colleague sees her without the note on EMP-08, the head of her department with it on DH-01; the director sees her on ADM-07 beside a colleague who has not clocked in, filters the deviations, opens her row and ends the status; "Status setzen" at the reception phone, then work end ends it; she drops off both lists; the statuses and the record checked. Home office: a person with the right and a home-office shift starts and ends on the own phone, the board shows it, the record checked). The setup goes through the routes the screens use.
