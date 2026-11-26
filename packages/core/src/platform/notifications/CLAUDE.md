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

`runFanout` resolves the recipients and, for each: skips the person who caused it (unless the event says `toSelf`), an account that is not active, one whose rights cannot be built, and anyone who may not see the record (X-11: `canSee`, the record's own check, e.g. `getTask` with the recipient's context; a hotel where the module is not usable for them fails that check). Then it writes the Info Board row (system scope, `createdAt` = the time of the change) and, from part 2b-2, the deliveries (`delivery.service.ts`).

`deliverNotifications()` in `testing` runs the waiting jobs in tests. `pnpm e2e` starts a worker for this queue alone (`WORKER_QUEUES`), after Playwright's setup has rebuilt the database.

## Tables and their protection

`notifications`, `notification_deliveries`, `push_subscriptions`, `push_bundles`, `notification_preferences` belong to one person: row-level security on the person (`app.is_me`, the scope's `userId`; the explicit yes of 26 Nov 2026). `scopeOf(ctx)` carries the person; in a view as another person that is the viewed person. `reminders` belongs to the hotel of its record. `notification_event_types` is written from `events.ts` by `seedCatalogue`; the app only reads it. Messages are never deleted by the app.

## Rules

| Rule | Where | Error |
|---|---|---|
| NT-2: nobody about their own action; only active accounts; only who may see the record; the same key once | `runFanout` | – |
| NT-8: opening marks read; "mark all as read" up to the newest message the screen showed; another person's message is "not found"; nothing is marked in a view as another person | `markNotificationRead`, `markAllNotificationsRead` | `NOT_FOUND` 404, `VIEW_AS_READ_ONLY` 403 |
| D-9: mandatory messages (groups `account`, `system`) are pinned on top until read | `infoBoard` | – |
| NT-10: a suspicious sign-in tells the account's session admins once per account and hour | `writeSecurityEvent` (modules/auth/events.ts) | – |

## Events of 2b and where they are raised

| Event | Raised in |
|---|---|
| `tasks.task.assigned`, `for-review`, `returned`, `cancelled`, `reopened` | `modules/tasks/tasks.service.ts` (`tell`) |
| `account.rights.changed`, `account.rights.sensitive-granted` (G-18) | `modules/access/granting.service.ts` (`tellRightsChanged`, in `assignRoleTx`, `endAssignmentTx`, `grantRightTx`, `revokeTx`): one message per person and request |
| `account.sessions.ended` | `adminEndAllSessions` |
| `account.support.started`, `account.support.ended` | `modules/access/support.service.ts` (`tellSupport`) |
| `security.sign-in.suspicious` | `writeSecurityEvent` |
| `masterdata.value.reviewed` | `reviewMasterValue` (hotel's `admin.master_data_local` holders and whoever added the value, once each) |
| `tasks.task.due`, `tasks.task.overdue`, `system.push.test` | part 2b-3 |

## Tests

`packages/core/tests/notifications.test.ts`, `apps/web/e2e/info-board.spec.ts`.
