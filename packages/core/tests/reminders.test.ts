// Slice 2b part 3: reminders (RM-1, RM-2), the e-mail channel for the office accounts (NT-4) and the
// central rules of SA-11 (SA-1), with the test push.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  AppError,
  buildAuthContext,
  cancelTask,
  changeNotificationRules,
  clearGrantCache,
  completeTask,
  createTask,
  disconnectDb,
  fireDueReminders,
  infoBoard,
  newId,
  notificationRules,
  sendDueEmails,
  sendTestPush,
  updateTask,
  NOTIFICATION_SETTINGS,
  type CreateTaskInput,
} from '../src';
import { systemScope, withScope } from '../src/db/scope';
import { berlinDate, berlinDayTime, nextDay } from '../src/platform/dates';
import { SYSTEM_ACTOR } from '../src/platform/actor';
import { stopSenderBoss } from '../src/platform/jobs';
import { sentMail } from '../src/platform/mail/transport';
import { planDeliveries } from '../src/platform/notifications/delivery.service';
import { eventType } from '../src/platform/notifications/events';
import { setSetting } from '../src/platform/settings/settings.service';
import { deliverNotifications, ownerPool, ownerQuery } from '../src/testing';
import { assignRole, createUnit, createUser, dayFromToday } from './helpers';

let unit: string;
let admin: string;
let anna: string;
let ben: string;
let lena: string;
const owner = ownerPool();
const as = (userId: string) => buildAuthContext(userId);
const code = (error: unknown) => (error instanceof AppError ? error.code : `non-app-error: ${String(error).slice(0, 160)}`);
const answer = (promise: Promise<unknown>) =>
  promise.then(
    () => 'ok',
    (error: unknown) => code(error),
  );
function must<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error('expected a value');
  return value;
}
const task = (overrides: Partial<CreateTaskInput> = {}): CreateTaskInput => ({
  unitId: unit,
  title: `Minibar zählen ${newId().slice(-6)}`,
  description: null,
  assigneeUserId: anna,
  dueOn: dayFromToday(3),
  ...overrides,
});
type ReminderRow = {
  id: string;
  purpose: string;
  position: number;
  fire_at: Date;
  state: string;
  generation: number;
  recipient_user_id: string;
  cancel_reason: string | null;
};
const remindersOf = (taskId: string) =>
  ownerQuery<ReminderRow>(
    owner,
    `SELECT id, purpose, position, fire_at, state, generation, recipient_user_id, cancel_reason FROM reminders WHERE entity_id = $1 ORDER BY generation, position`,
    [taskId],
  );
const titles = async (userId: string) => {
  const board = await infoBoard(await as(userId), { limit: 100 });
  return [...board.pinned, ...board.items].map((item) => item.title);
};

beforeAll(async () => {
  unit = await createUnit('XRM');
  admin = await createUser();
  await assignRole(admin, 'SA');
  [anna, ben] = [await createUser(), await createUser()];
  for (const user of [anna, ben]) await assignRole(user, 'EMP', unit);
  lena = await createUser();
  await assignRole(lena, 'LA', unit);
  await deliverNotifications();
});
beforeEach(() => clearGrantCache());
afterAll(async () => {
  await owner.end();
  await stopSenderBoss();
  await disconnectDb();
});

describe('task reminders (RM-2)', () => {
  it('a task with a time: at the due moment and 24 hours later; without a time: on the day at 08:00 and a day later', async () => {
    const day = dayFromToday(3);
    const timed = await createTask(await as(lena), newId(), task({ dueOn: day, dueTime: '10:30' }));
    const due = berlinDayTime(day, '10:30');
    expect((await remindersOf(timed.id)).map((row) => [row.purpose, row.fire_at.toISOString(), row.state, row.recipient_user_id])).toEqual([
      ['due', due.toISOString(), 'SCHEDULED', anna],
      ['overdue', new Date(due.getTime() + 24 * 3_600_000).toISOString(), 'SCHEDULED', anna],
    ]);
    const allDay = await createTask(await as(lena), newId(), task({ dueOn: day }));
    const eight = berlinDayTime(day, '08:00');
    expect((await remindersOf(allDay.id)).map((row) => [row.purpose, row.fire_at.toISOString()])).toEqual([
      ['due', eight.toISOString()],
      ['overdue', new Date(eight.getTime() + 24 * 3_600_000).toISOString()],
    ]);
    // No due date: no reminders.
    const none = await createTask(await as(lena), newId(), task({ dueOn: null }));
    expect(await remindersOf(none.id)).toEqual([]);
  });

  it('a time in the quiet period waits until it ends; a time already past is never made', async () => {
    const day = dayFromToday(4);
    const night = await createTask(await as(lena), newId(), task({ dueOn: day, dueTime: '02:30' }));
    expect((await remindersOf(night.id)).map((row) => row.fire_at.toISOString())).toEqual([
      berlinDayTime(day, '06:00').toISOString(),
      berlinDayTime(nextDay(day), '06:00').toISOString(),
    ]);
    // Due two days ago (all day): both moments are past, so none is made.
    const late = await createTask(await as(lena), newId(), task({ dueOn: dayFromToday(-2) }));
    expect(await remindersOf(late.id)).toEqual([]);
  });

  it('a new due date supersedes the series; done, handed in and cancelled end it; a new person gets a new series', async () => {
    const made = await createTask(await as(lena), newId(), task());
    const moved = await updateTask(await as(lena), made.id, { version: made.version, dueOn: dayFromToday(5) });
    let rows = await remindersOf(made.id);
    expect(rows.map((row) => [row.generation, row.state])).toEqual([
      [1, 'SUPERSEDED'],
      [1, 'SUPERSEDED'],
      [2, 'SCHEDULED'],
      [2, 'SCHEDULED'],
    ]);
    // The same date again changes nothing.
    const same = await updateTask(await as(lena), made.id, { version: moved.version, title: `${made.title} (neu)` });
    expect((await remindersOf(made.id)).length).toBe(4);
    const given = await updateTask(await as(lena), made.id, { version: same.version, assigneeUserId: ben });
    rows = await remindersOf(made.id);
    expect(rows.filter((row) => row.state === 'SCHEDULED').map((row) => [row.generation, row.recipient_user_id])).toEqual([
      [3, ben],
      [3, ben],
    ]);
    await completeTask(await as(ben), made.id, { version: given.version });
    rows = await remindersOf(made.id);
    expect(rows.filter((row) => row.generation === 3).map((row) => [row.state, row.cancel_reason])).toEqual([
      ['CANCELLED', 'done'],
      ['CANCELLED', 'done'],
    ]);
    const other = await createTask(await as(lena), newId(), task());
    await cancelTask(await as(lena), other.id, { version: other.version, reason: 'Doppelt' });
    expect((await remindersOf(other.id)).map((row) => row.cancel_reason)).toEqual(['cancelled', 'cancelled']);
  });

  it('firing: the person is told once on the Info Board; a reminder no longer relevant is skipped', async () => {
    const made = await createTask(await as(lena), newId(), task({ dueOn: dayFromToday(2), dueTime: '09:00' }));
    const [due, overdue] = await remindersOf(made.id);
    // Two ticks at the same moment: one message.
    const [one, two] = await Promise.all([
      fireDueReminders({ now: must(due).fire_at, only: { entityType: 'Task', entityId: made.id } }),
      fireDueReminders({ now: must(due).fire_at, only: { entityType: 'Task', entityId: made.id } }),
    ]);
    expect(one.sent + two.sent).toBeGreaterThanOrEqual(1);
    await deliverNotifications();
    expect((await titles(anna)).filter((title) => title === `Fällig: ${made.title}`)).toHaveLength(1);
    expect((await remindersOf(made.id))[0]?.state).toBe('SENT');
    // Done meanwhile without the service (as if the change came another way): the tick asks the task and skips.
    await ownerQuery(owner, `UPDATE tasks SET status = 'COMPLETED', completed_at = now() WHERE id = $1`, [made.id]);
    await fireDueReminders({ now: must(overdue).fire_at, only: { entityType: 'Task', entityId: made.id } });
    const after = await remindersOf(made.id);
    expect(after[1]).toMatchObject({ state: 'SKIPPED', cancel_reason: 'task no longer open' });
    await deliverNotifications();
    expect(await titles(anna)).not.toContain(`Überfällig: ${made.title}`);
  });
});

describe('e-mail for the office accounts (NT-4)', () => {
  it('an office account gets an e-mail in its language with a link; an employee gets none', async () => {
    const office = await createUser({ kind: 'PAYROLL_OFFICE' });
    const event = { ...must(eventType('account.rights.changed')), emailOffices: true };
    // Yesterday at noon: in the past and outside the quiet period, whatever the hour the test runs.
    const write = async (userId: string) => {
      const id = newId();
      await ownerQuery(
        owner,
        `INSERT INTO notifications (id, recipient_user_id, event_type_key, entity_type, entity_id, params, mandatory, emergency, dedupe_key, created_at)
         VALUES ($1, $2, 'account.rights.changed', 'User', $2, '{"actor":"Marlene"}', true, false, $3, now())`,
        [id, userId, `test:${id}`],
      );
      await withScope(systemScope('test'), (tx) =>
        planDeliveries(tx, {
          notificationId: id,
          userId,
          event,
          now: new Date(new Date(Date.now() - 86_400_000).setUTCHours(12, 0, 0, 0)),
        }),
      );
    };
    await write(office);
    await write(anna);
    sentMail.length = 0;
    const result = await sendDueEmails({ userId: office });
    expect(result.sent).toBe(1);
    expect(sentMail).toHaveLength(1);
    expect(sentMail[0]?.subject).toBe('ELISAPART: Deine Zugriffsrechte wurden geändert');
    expect(sentMail[0]?.text).toContain('/inbox');
    expect(await sendDueEmails({ userId: anna })).toMatchObject({ sent: 0 });
    const rows = await ownerQuery<{ channel: string }>(owner, `SELECT channel FROM notification_deliveries WHERE user_id = $1`, [anna]);
    expect(rows.filter((row) => row.channel === 'EMAIL')).toHaveLength(0);
  });
});

describe('SA-11 central rules (SA-1)', () => {
  it('only holders of admin.settings_central read and change them; from today or a later day, with history', async () => {
    expect(await answer(notificationRules(await as(lena)))).toBe('PERMISSION_DENIED');
    const ctx = await as(admin);
    const view = await notificationRules(ctx);
    expect(view.values).toMatchObject({
      quietStart: '00:00',
      quietEnd: '06:00',
      bundleIntervalMinutes: 180,
      taskAllDayAt: '08:00',
      taskOverdueHours: 24,
    });
    // Slice 2d: "Read and understood" cannot be switched off either; slice 2e: nor "Approvals".
    // Slice 2f: the weekly retention message is the first of the group "System" (mandatory).
    expect(view.mandatory).toEqual(['account', 'acknowledgments', 'approvals', 'system']);
    const today = berlinDate(new Date());
    expect(await answer(changeNotificationRules(ctx, { values: { quietStart: '23:00' }, effectiveFrom: dayFromToday(-1) }))).toBe(
      'VALIDATION_ERROR',
    );
    expect(await answer(changeNotificationRules(ctx, { values: { taskOverdueHours: 0 }, effectiveFrom: today }))).toBe('VALIDATION_ERROR');
    expect(await answer(changeNotificationRules(await as(lena), { values: { taskOverdueHours: 12 }, effectiveFrom: today }))).toBe(
      'PERMISSION_DENIED',
    );
    const later = await changeNotificationRules(ctx, { values: { taskOverdueHours: 12 }, effectiveFrom: dayFromToday(3), reason: 'Test' });
    expect(later.values.taskOverdueHours).toBe(24);
    expect(later.upcoming).toEqual([{ from: dayFromToday(3), values: { taskOverdueHours: 12 } }]);
    expect(later.history[0]).toMatchObject({ key: 'taskOverdueHours', value: 12, reason: 'Test' });
    const now = await changeNotificationRules(ctx, { values: { bundleIntervalMinutes: 120 }, effectiveFrom: today });
    expect(now.values.bundleIntervalMinutes).toBe(120);
    // Back to the defaults, as new rows (settings keep their history).
    await withScope(systemScope('test'), async (tx) => {
      await setSetting(tx, SYSTEM_ACTOR, NOTIFICATION_SETTINGS.bundleIntervalMinutes, 180, { reason: 'reminder tests done' });
      await setSetting(tx, SYSTEM_ACTOR, NOTIFICATION_SETTINGS.taskOverdueHours, 24, {
        reason: 'reminder tests done',
        effectiveFrom: new Date(Date.now() + 10 * 86_400_000),
      });
    });
  });

  it('"send me a test push" reaches the admin’s own Info Board', async () => {
    await sendTestPush(await as(admin));
    await deliverNotifications();
    expect(await titles(admin)).toContain('Test-Push von Elisapart');
    expect(await answer(sendTestPush(await as(anna)))).toBe('PERMISSION_DENIED');
  });
});
