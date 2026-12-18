# platform/notifications: messages, push and reminders (slice 2b, from 26 Nov 2026)

Plan: `../../../../../../docs/plans/shared-services-2b.md` (rules NT-1 to NT-10, PS-1, PS-2, RM-1 to RM-3, SA-1). Screens: COM-07 Info Board (`/inbox`), COM-08 Notification settings, SA-11 Notifications & reminders.

## How a module tells someone

One call, in the transaction of its change (NT-1):

```ts
await notify(tx, { event: 'tasks.task.assigned', recordType: 'Task', recordId, unitId, recipients: { users: [id] }, actorUserId, params });
```

- The event must be in `events.ts` (key, group, module, push text kind, the texts in German and English). Add a new event there.
- `recipients`: `{ users }`, `{ holders: { right, unitId } }` (everyone holding a right in a hotel) or `{ accountAdmins: userId }` (admins who manage that account's sessions).
- `params`: only what the text needs, never a value a recipient may not see (X-12). Texts are filled in the reader's language when read (`renderNotification`).
- `dedupeKey`: one message per person per key; the default is event, record and request.
- The call only queues the job `notifications.fanout`. A change that rolls back tells nobody (X-14).

## The worker's half (`fanout.service.ts`)

`runFanout` resolves the recipients and, for each: skips the person who caused it (unless the event says `toSelf`), an account that is not active, one whose rights cannot be built, and anyone who may not see the record (X-11: `canSee`, the record's own check, e.g. `getTask` with the recipient's context; a hotel where the module is not usable for them fails that check). Then it writes the Info Board row (system scope, `createdAt` = the time of the change) and the deliveries (`delivery.service.ts`).

`deliverNotifications()` in `testing` runs the waiting jobs in tests. `pnpm e2e` starts a worker for this queue alone (`WORKER_QUEUES`), after Playwright's setup has rebuilt the database.

## Push (part 2b-2)

- **Settings** (`NOTIFICATION_SETTINGS` in `platform/settings/catalogue.ts`, central only): quiet period 00:00–06:00, default push mode `BUNDLED`, bundle interval 180 minutes from 06:00, Info Board keep days 90, and the reminder values of part 2b-3.
- **A person's choice** (`preferences.service.ts`, COM-08): `notification_preferences` (push mode, groups switched off), made on the first change; until then the central default. `groupsFor` decides which groups a person sees (tasks and account for everyone, security alerts for holders of `admin.sessions_manage`, master data for its admins, time ("Zeit": the clock reminders and the portal's closing of a session) for holders of `time.clock_own`).
- **Devices** (PS-1): `savePushSubscription` ties a browser's push address to the device of the current session; the same address again returns the row; a new one on the device ends the old (`replaced`). An address held by another account answers `PUSH_DEVICE_TAKEN` (409); the page then asks the browser for a fresh address.
- **When** (`schedule.ts`, pure, Berlin wall clock): `planPush` gives `PENDING` (now), `HELD_QUIET_HOURS` (until the quiet period ends) or `QUEUED_BUNDLE` (the next slot; a slot in the quiet period gives way to its end). Only `breaksQuietHours` events go through at night (none in 2b).
- **What** (`delivery.service.ts`): one `PUSH` delivery per device that allows push, none for a group switched off; a delivery due now queues `notifications.push` for the person.
- **Sending** (`send.service.ts`, jobs `notifications.push` and the minute tick `notifications.tick`): claims due deliveries with `FOR UPDATE SKIP LOCKED`, checks PS-1 at that moment (account active, device not removed, an open session of the account on the device; signed out = skipped, the device keeps its permission), skips what was read meanwhile, sends one push per device (one message with its text, several as "n new messages"; a bundle row per person and slot), then records the answer outside the transaction: 404/410 ends the subscription, a failure retries after 1 and 5 minutes, then `FAILED`. At most once: a run that dies after the claim sends nothing for those rows.
- **Adapter** (`push-transport.ts`): `memory` (tests: `sentPushes`, `pushAnswers`), `log` (development without keys), `webpush` with `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` (`pnpm push:keys <env file>`). Staging and production refuse to start sending without keys. The package `web-push` is loaded only when sending.
- **Receipt** (PS-2): the service worker posts `/push/received`; `markPushReceived` turns the person's own `SENT` rows into `DELIVERED`.
- **The app** (web): `/sw.js` (a route, so every release is a new worker and the page offers "New version available"), `app/manifest.ts`, icons in `public/icons/`, `/offline` (COM-23, cached by the worker; no person's page is cached), `lib/pwa.ts`, `lib/push.ts`, `components/app/`.

## Reminders, e-mail and the central rules (part 2b-3)

- **Reminders** (`reminders.service.ts`, RM-1): `scheduleReminders(tx, series, now)` supersedes the record's planned rows and writes a new generation; a moment in the quiet period moves to its end; a moment already past is not made. `cancelReminders` ends them with a reason. The minute tick runs `fireDueReminders`: rows due are locked (`SKIP LOCKED`), the record's module answers whether the reminder is still relevant (`sourceFor`: Task → `modules/tasks/task-reminders.ts`; Shift → `modules/time/reminders.ts`, build step 6 part 2), then `notify` (key `reminder:<id>`, no actor) and `SENT`, or `SKIPPED` with the reason. `planReminderOnce` (the clock reminders) plans one single reminder per record, purpose and moment (`anchorAt`): nothing if that one exists, else the next generation; a moment already past fires now, one in the quiet period at its end.
- **Task reminders** (RM-2, D-5): at the due moment, or for a task without a time on its day at `reminder.task.allDayAt` (08:00); the second `reminder.task.overdueHours` (24) after the first; never more. Planned on create, a new due date, a new person, returned from review and reopen; ended on done, handed in and cancelled.
- **Standard template** (RM-3): `reminder.standard.offsetsDays` [7, 1, 0], changed on SA-11; no module uses it yet.
- **E-mail** (NT-4, D-6): an event with `emailOffices` gives the payroll and tax office accounts an `EMAIL` delivery (held by the quiet period, never bundled); `sendDueEmails` sends it through the mail transport in the account's language with a link to the record. No event of 2b has `emailOffices`; payroll (step 9) adds the first.
- **SA-11** (`rules.service.ts`, SA-1): `notificationRules`, `changeNotificationRules` (holders of `admin.settings_central`; from today or a later day, one setting row per changed value, the history and planned changes shown), `sendTestPush` (`system.push.test` to oneself). Menu entry "Rules" (`/settings/notifications`).

## Tables and their protection

`notifications`, `notification_deliveries`, `push_subscriptions`, `push_bundles`, `notification_preferences` belong to one person: row-level security on the person (`app.is_me`, the scope's `userId`; the explicit yes of 26 Nov 2026). `scopeOf(ctx)` carries the person; in a view as another person that is the viewed person. `reminders` belongs to the hotel of its record. `notification_event_types` is written from `events.ts` by `seedCatalogue`; the app only reads it. Messages are never deleted by the app.

## Rules

| Rule | Where | Error |
|---|---|---|
| NT-2: nobody about their own action; only active accounts; only who may see the record; the same key once | `runFanout` | – |
| NT-8: opening marks read; "mark all as read" up to the newest message the screen showed; another person's message is "not found"; nothing is marked in a view as another person | `markNotificationRead`, `markAllNotificationsRead` | `NOT_FOUND` 404, `VIEW_AS_READ_ONLY` 403 |
| D-9: mandatory messages (groups `account`, `system`) are pinned on top until read | `infoBoard` | – |
| NT-10: a suspicious sign-in tells the account's session admins once per account and hour | `writeSecurityEvent` (modules/auth/events.ts) | – |
| NT-3: a mandatory group cannot be switched off; a group the person does not have is refused | `changeNotificationSettings` | `INVALID_STATE` 409, `VALIDATION_ERROR` 400 |
| NT-5, NT-6: quiet period and bundles | `planPush`, `sendDuePushes` | – |
| NT-7: the push shows only the event's push text (GENERIC events: only their kind) | `sendDuePushes` (`messageOf`) | – |
| PS-1: push only to a device with an open session of the account; `https://` addresses only; one address per account | `savePushSubscription`, `sendDuePushes` | `VALIDATION_ERROR` 400, `PUSH_DEVICE_TAKEN` 409, `NOT_FOUND` 404 |
| PS-2: received on the device | `markPushReceived` | – |
| PS-3 (review 04, F-04): a push address is taken only when it is `https` on the standard port, without a name and password, and its host is on `notifications.push.allowedHosts` (never an IP address in any spelling); at most `notifications.push.maxDevicesPerAccount` devices with push per account, counted under a lock per account; pushes go out eight at a time with a wait of 5 seconds each; an address that failed `notifications.push.revokeAfterFailures` times in a row is taken out (a success starts the count again) | `isPushAddress`, `savePushSubscription`, `sendDuePushes`, `record` | `VALIDATION_ERROR` 400, `PUSH_DEVICE_LIMIT` 409 (detail code: the limit) |
| NT-11 (review 04, F-06): the every-minute job's steps (reminders, pushes, e-mails) each run whatever the others do; a step whose service is not set up (`NotSetUpError` from `pushTransport()` or `mailTransport()`) is skipped and named in the run's result; a step that fails is kept as an error (`notifications.tick:<step>`) and named; the job for one person's messages follows the same rule. A reminder is fired in a transaction of its own, tried twice, then marked "skipped" with `failed: …`. A recipient whose row cannot be written does not stop the fan-out for the others (the job still fails afterwards and is tried again). An e-mail is marked sent after the mail service took it: claiming only moves its time ten minutes on | `runNotificationTick`, `sendDueFor`, `fireDueReminders`, `runFanout`, `sendDueEmails` | – |
| NT-12 (review 04, F-22): "mark all as read" takes the id of the newest message the screen had (`upTo`): ids follow the order messages are written in, so a message written later about an earlier change stays unread; a message that waited (quiet hours, a bundle) is sent only if the person can still open its record (`skipWithoutAccess`, asked as the fan-out asks, outside a transaction); a subject is one line | `markAllNotificationsRead`, `sendDuePushes`, `sendDueEmails`, `subjectOf` | `NOT_FOUND` 404 |
| RM-1, RM-2: a series per record, superseded on a change, checked when it fires | `scheduleReminders`, `fireDueReminders`, `planTaskReminders` | – |
| SA-1: central values from today or a later day; `admin.settings_central` | `changeNotificationRules` | `VALIDATION_ERROR` 400, `PERMISSION_DENIED` 403 |

## Events of 2b and where they are raised

| Event | Raised in |
|---|---|
| `tasks.task.assigned`, `for-review`, `returned`, `cancelled`, `reopened` | `modules/tasks/tasks.service.ts` (`tell`) |
| `account.rights.changed`, `account.rights.sensitive-granted` (G-18) | `modules/access/granting.service.ts` (`tellRightsChanged`, in `assignRoleTx`, `endAssignmentTx`, `grantRightTx`, `revokeTx`): one message per person and request |
| `account.sessions.ended` | `adminEndAllSessions` |
| `account.support.started`, `account.support.ended` | `modules/access/support.service.ts` (`tellSupport`) |
| `security.sign-in.suspicious` | `writeSecurityEvent` |
| `masterdata.value.reviewed` | `reviewMasterValue` (hotel's `admin.master_data_local` holders and whoever added the value, once each) |
| `time.kiosk.pin-paused` (review 10 D-1) | `identify` (modules/time), to holders of `admin.kiosk_devices_manage` in the phone's hotel |
| `time.correction.complete` (step 6 part 3, T-34) | `openAutomaticCorrections` (modules/time), to the person's active account; record `CorrectionRequest` |
| `time.correction.decided` (T-20, T-22) | `decideCorrection`, to the person; `outcome`, `reason`, `max` (`yes`: the approval costs a MAX point) |
| `time.record.changed` (T-24) | `editRecord`, to the person; record `TimeRecord` by its key |
| `tasks.task.due`, `tasks.task.overdue`, `system.push.test` | `fireDueReminders` (task reminders), `sendTestPush` (SA-11) |

## Tests

`packages/core/tests/notifications.test.ts`, `packages/core/tests/push.test.ts`, `packages/core/tests/unit/notification-schedule.test.ts` (the time table, both daylight-saving nights), `apps/web/e2e/info-board.spec.ts`, `packages/core/tests/reminders.test.ts`, `apps/web/e2e/app-and-push.spec.ts`, `apps/web/e2e/rules.spec.ts`; review 04: `packages/core/tests/review-04-fixes-notifications.test.ts` (PS-3, S-7, NT-11, NT-12; a failure of one reminder or one recipient is made by a trigger the test adds and removes), `apps/web/tests/review-04-fixes-routes.test.ts`. Tests register push with an address of a real push service's host (`https://fcm.googleapis.com/fcm/send/…`); nothing is sent there (memory transport).

## Review 05 fixes (1 Dec 2026)

- A reminder's answer may name its own `recipients` (instead of the row's recipient) and `also` with `alsoParams` (a second message, key `reminder:<id>:also`): used by the validity reminders of personnel documents (F-20).
- Events `account.rights.sensitive-ending` (RE-5, from the job `hr.tick`) and the value `bank: replaced` of `hr.employee.own-change` (decision 10).
- F-31: the device limit for push counts only devices where the account still has an open session; an address left in a shared browser after someone else signed in there receives nothing (PS-1) and takes no place.
- F-38: sending checks the push host against `notifications.push.allowedHosts` again (an address of a host taken off the list is taken out); an address is taken out after `revokeAfterFailures` failures only once it has not worked for a day, and the person is told (`account.push.device-removed`); a waiting message whose check fails in an unexpected way is kept as an error and held back, the others go on.

## Review 06 fixes (2 Dec 2026)

- Event `hr.department.head-profiles` (part 1, F-01): a department head was set by someone who may not give the head's profiles; it goes to the holders of `admin.rights_manage` in the hotel, record type User (the head's account), with `href` to the person's rights page. The fan-out lets it reach who may manage that account's rights (`assertUserVisible` with `admin.rights_manage`), not only who manages its sessions.
- Part 4: a held or bundled message whose access check fails in an unexpected way is held back for the rest of the run (`unchecked` in `sendDuePushes` and `sendDueEmails`) and asked again on the next run; never sent unchecked (F-14, NT-12). Only the newest push addresses up to `notifications.push.maxDevicesPerAccount`, on devices with an open session, are reached, so signing out and in on more browsers passes no limit (F-21). An address is taken out once it has failed for a day counted from `push_subscriptions.first_failure_at`, the first failure after the last success (F-22). Probes M4, P1.
- Part 5 (F-17): a message value `right` that is a key of the catalogue is shown by its name in the reader's language (`PERMISSION_NAMES`, a copy of the web's texts generated by `pnpm --filter @elisapart/core gen:permission-names`; `apps/web/tests/permission-names.test.ts` fails when they differ).

## Review 07 fixes, part 2 (2 Dec 2026)

- F-15: `notificationHref` opens an `hr.*` message at its `href` (none: nothing). A message that waited (quiet hours, a bundle) is checked with its event and values (`canSeeRecord(ctx, { recordType, recordId, event, params })`), so an event with its own rule in `canSee` keeps it when it waited: `hr.department.head-profiles` is asked under `admin.rights_manage`, and only while its head (`params.headId`) is not withdrawn. Waiting messages are grouped by person, record and event.

## Review 07 fixes, part 4 (2 Dec 2026)

- Events `acknowledgments.version-replaced` (F-06: a new version of an internal or disciplinary personnel document ended the requests made for the old one; to whoever made them, with the record's link) and `hr.employee.bank-replaced` (F-20: an office bank entry replaced by another one with the same start; to whoever entered it).
- F-19: an address taken again (`savePushSubscription`) starts without its old first failure, and one that was switched off or taken out counts as new for the limit (`created_at` is set again). A waiting message whose access check fails in an unexpected way counts a try each run and is `FAILED` after `MAX_ATTEMPTS` ("the access check failed every time") instead of waiting for ever.
- Tests: `review-07-fixes.test.ts`.

## Review 10 fixes, part 4 (18 Dec 2026)

- F-03 (decision 4): an event may say `askAgainBeforeSending` (the clock reminders `time.clock.missing-start` and `missing-end`). Its push is never bundled (planned as `IMMEDIATE`; the quiet period still holds it), and right before the claim `sendDuePushes` asks the reminder's module again, for every due one, waited or not (`reminderStillApplies` in `reminders.service.ts`, the reminder found by the message's key `reminder:<id>`, then the source's `check`). One that no longer applies (the person clocked meanwhile) is `SKIPPED` with `no longer applies: <reason>`; a check that fails in an unexpected way is logged and held back for the run. Probe P10-RB.
- F-15 (R-4): `quietPeriodEnd` (`nextClock` in `schedule.ts`) counts the second pass of October's repeated hour, so a moment in the second pass ends the quiet period that night, not a day late. Probe P10-QP.
