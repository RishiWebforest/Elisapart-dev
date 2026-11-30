// Slice 2b part 1: messages and the Info Board (rules NT-1, NT-2, NT-8, NT-9, NT-10). A change tells
// people in its own transaction; the worker (here: `deliverNotifications`) writes the Info Board rows
// for those who may see the record. Each person reads only their own messages (row-level security).
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  AppError,
  assignRole as giveRole,
  buildAuthContext,
  buildViewAsContext,
  cancelTask,
  clearGrantCache,
  completeTask,
  createMasterValue,
  createTask,
  disconnectDb,
  grantRight,
  infoBoard,
  markAllNotificationsRead,
  markNotificationRead,
  newId,
  reopenTask,
  reviewMasterValue,
  reviewTask,
  updateTask,
  type CreateTaskInput,
} from '../src';
import { withScope } from '../src/db/scope';
import { runWithContext } from '../src/platform/context';
import { stopSenderBoss } from '../src/platform/jobs';
import { notify } from '../src/platform/notifications/notify';
import { renderNotification, fill } from '../src/platform/notifications/events';
import { writeSecurityEvent } from '../src/modules/auth/events';
import { deliverNotifications, ownerPool, ownerQuery } from '../src/testing';
import { assignRole, createUnit, createUser, dayFromToday, system } from './helpers';

let unitA: string;
let unitB: string;
let admin: string;
let directorA: string;
let directorB: string;
let anna: string;
let ben: string;
let dirk: string;
const as = (userId: string) => buildAuthContext(userId);
const owner = ownerPool();
const code = (error: unknown) => (error instanceof AppError ? error.code : `non-app-error: ${String(error).slice(0, 160)}`);
const answer = (promise: Promise<unknown>) =>
  promise.then(
    () => 'ok',
    (error: unknown) => code(error),
  );
const task = (overrides: Partial<CreateTaskInput> = {}): CreateTaskInput => ({
  unitId: unitA,
  title: `Wäsche zählen ${newId().slice(-6)}`,
  description: null,
  assigneeUserId: anna,
  dueOn: dayFromToday(2),
  ...overrides,
});
/** The Info Board of a person, as they read it: pinned and the rest, titles only. */
const titles = async (userId: string) => {
  const board = await infoBoard(await as(userId), { limit: 100 });
  return [...board.pinned, ...board.items].map((item) => item.title);
};
const stamp = () => newId().slice(-8);

beforeAll(async () => {
  unitA = await createUnit('XOA');
  unitB = await createUnit('XOB');
  admin = await createUser();
  await assignRole(admin, 'SA');
  directorA = await createUser();
  await assignRole(directorA, 'LA', unitA);
  directorB = await createUser();
  await assignRole(directorB, 'LA', unitB);
  [anna, ben] = [await createUser(), await createUser()];
  for (const user of [anna, ben]) await assignRole(user, 'EMP', unitA);
  dirk = await createUser();
  await assignRole(dirk, 'EMP', unitB);
  await deliverNotifications();
});
beforeEach(() => clearGrantCache());
afterAll(async () => {
  await owner.end();
  await stopSenderBoss();
  await disconnectDb();
});

describe('notifications: the texts', () => {
  it('fills values and picks branches; renders in the person language, German when unknown', () => {
    expect(fill('Von {actor}{due, select, none {} other { · fällig {due}}}', { actor: 'Ben', due: '01.12.2026' })).toBe(
      'Von Ben · fällig 01.12.2026',
    );
    expect(fill('Von {actor}{due, select, none {} other { · fällig {due}}}', { actor: 'Ben', due: null })).toBe('Von Ben');
    const params = { title: 'Wäsche', actor: 'Ben', due: null };
    expect(renderNotification('tasks.task.assigned', params, 'en')).toEqual({
      title: 'New task: Wäsche',
      line: 'From Ben',
      push: 'New task: Wäsche',
    });
    expect(renderNotification('tasks.task.assigned', params, 'tr').title).toBe('Neue Aufgabe: Wäsche');
    // A message about rights shows only its kind on a locked phone (D-3).
    expect(renderNotification('account.rights.changed', { actor: 'Marlene' }, 'de').push).toBe('Deine Zugriffsrechte wurden geändert');
  });
});

describe('notifications: tasks (NT-9)', () => {
  it('the person a task is given to is told, the one who gave it is not; the message opens the task', async () => {
    const made = await createTask(await as(ben), newId(), task());
    expect(await titles(anna)).not.toContain(`Neue Aufgabe: ${made.title}`);
    await deliverNotifications();
    const board = await infoBoard(await as(anna));
    const item = board.items.find((entry) => entry.title === `Neue Aufgabe: ${made.title}`);
    expect(item).toMatchObject({ href: `/tasks/${made.id}`, read: false, mandatory: false, group: 'tasks' });
    expect(item?.line).toMatch(/^Von .+ · fällig \d\d\.\d\d\.\d{4}$/);
    expect(board.counts.unread).toBeGreaterThan(0);
    expect(await titles(ben)).not.toContain(`Neue Aufgabe: ${made.title}`);
    // Assigning a task to yourself tells nobody.
    const own = await createTask(await as(anna), newId(), task());
    await deliverNotifications();
    expect(await titles(anna)).not.toContain(`Neue Aufgabe: ${own.title}`);
  });

  it('for review, returned, reassigned, cancelled and reopened each tell the right person', async () => {
    const made = await createTask(await as(directorA), newId(), task({ reviewRequired: true, reviewerUserId: ben }));
    const done = await completeTask(await as(anna), made.id, { version: made.version });
    const back = await reviewTask(await as(ben), made.id, { version: done.version, decision: 'RETURN', comment: 'Liste fehlt' });
    await deliverNotifications();
    expect(await titles(ben)).toContain(`Zur Prüfung: ${made.title}`);
    const annas = await infoBoard(await as(anna));
    expect(annas.items.find((item) => item.title === `Zurückgegeben: ${made.title}`)?.line).toMatch(/: Liste fehlt$/);
    // Given to Ben instead: Ben is told; then cancelled: Ben is told.
    const other = await createTask(await as(directorA), newId(), task());
    const moved = await updateTask(await as(directorA), other.id, { version: other.version, assigneeUserId: ben });
    await cancelTask(await as(directorA), other.id, { version: moved.version, reason: 'Doppelt' });
    await deliverNotifications();
    expect(await titles(ben)).toEqual(expect.arrayContaining([`Neue Aufgabe: ${other.title}`, `Abgebrochen: ${other.title}`]));
    // Completed, then reopened: Anna is told with the reason.
    const third = await createTask(await as(directorA), newId(), task());
    const finished = await completeTask(await as(anna), third.id, { version: third.version });
    await reopenTask(await as(directorA), third.id, { version: finished.version, reason: 'Nachzählen' });
    await deliverNotifications();
    expect((await infoBoard(await as(anna))).items.find((item) => item.title === `Wieder geöffnet: ${third.title}`)?.line).toMatch(
      /Nachzählen$/,
    );
    void back;
  });

  it('a change that rolls back tells nobody; a person who may no longer see the record is not told', async () => {
    const id = newId();
    await expect(
      withScope({ kind: 'units', unitIds: [unitA] }, async (tx) => {
        await notify(tx, {
          event: 'tasks.task.assigned',
          recordType: 'Task',
          recordId: id,
          unitId: unitA,
          recipients: { users: [anna] },
          actorUserId: ben,
          params: { title: 'Nie gespeichert', actor: 'Ben', due: null },
        });
        throw new Error('rolled back');
      }),
    ).rejects.toThrow('rolled back');
    expect(await deliverNotifications()).toBe(0);
    // Erik is given a task, then leaves the hotel before the worker runs: he is told nothing.
    const erik = await createUser();
    await assignRole(erik, 'EMP', unitA);
    clearGrantCache();
    const made = await createTask(await as(ben), newId(), task({ assigneeUserId: erik }));
    await system((tx) => tx.roleAssignment.updateMany({ where: { userId: erik }, data: { endedAt: new Date() } }));
    await system((tx) => tx.user.update({ where: { id: erik }, data: { rightsVersion: { increment: 1 } } }));
    clearGrantCache();
    await deliverNotifications();
    expect(
      await ownerQuery(owner, `SELECT id FROM notifications WHERE recipient_user_id = $1 AND entity_id = $2`, [erik, made.id]),
    ).toEqual([]);
  });

  it('a hotel where tasks are in Test tells an employee nothing about them', async () => {
    const unitC = await createUnit('XOC');
    const frieda = await createUser();
    await assignRole(frieda, 'EMP', unitC);
    const directorC = await createUser();
    await assignRole(directorC, 'LA', unitC);
    clearGrantCache();
    const made = await createTask(await as(directorC), newId(), task({ unitId: unitC, assigneeUserId: frieda }));
    await ownerQuery(owner, `INSERT INTO unit_modules (id, unit_id, module, stage) VALUES (gen_random_uuid(), $1, 'tasks', 'TEST')`, [
      unitC,
    ]);
    clearGrantCache();
    await deliverNotifications();
    expect(
      await ownerQuery(owner, `SELECT id FROM notifications WHERE recipient_user_id = $1 AND entity_id = $2`, [frieda, made.id]),
    ).toEqual([]);
  });

  it('the same job run twice writes one message', async () => {
    const made = await createTask(await as(ben), newId(), task());
    const jobs = await ownerQuery<{ data: unknown }>(
      owner,
      `SELECT data FROM pgboss.job WHERE name = 'notifications.fanout' AND state = 'created'`,
    );
    const { runFanout } = await import('../src/platform/notifications/fanout.service');
    for (const job of jobs) await runFanout(job.data as Parameters<typeof runFanout>[0]);
    await deliverNotifications();
    const rows = await ownerQuery(owner, `SELECT id FROM notifications WHERE recipient_user_id = $1 AND entity_id = $2`, [anna, made.id]);
    expect(rows).toHaveLength(1);
  });
});

describe('notifications: your account and security (mandatory)', () => {
  it('several changes of rights in one request are one message, pinned until read; a sensitive right is its own', async () => {
    const person = await createUser();
    await assignRole(person, 'EMP', unitA);
    const ctx = await as(admin);
    const stepUp = { stepUpAt: new Date() };
    const assistant = await system((tx) => tx.role.findFirstOrThrow({ where: { key: 'AST' }, select: { id: true } }));
    await runWithContext({ requestId: newId() }, async () => {
      await giveRole(ctx, stepUp, person, newId(), { roleId: assistant.id, scopeType: 'UNIT', scopeUnitId: unitB });
      await grantRight(ctx, stepUp, person, newId(), {
        permissionKey: 'tasks.manage',
        effect: 'GRANT',
        scopeType: 'UNIT',
        scopeUnitId: unitB,
      });
    });
    // Another request: a sensitive right, told on its own with its end date.
    const until = dayFromToday(10);
    await runWithContext({ requestId: newId() }, () =>
      grantRight(ctx, stepUp, person, newId(), {
        permissionKey: 'hr.salary_view',
        effect: 'GRANT',
        scopeType: 'UNIT',
        scopeUnitId: unitA,
        validTo: until,
        reason: 'Vertretung Lohn',
      }),
    );
    await deliverNotifications();
    const board = await infoBoard(await as(person));
    expect(board.pinned.map((item) => item.title)).toEqual([
      'Du darfst jetzt vertrauliche Daten sehen',
      'Deine Zugriffsrechte wurden geändert',
    ]);
    expect(board.pinned[0]?.line).toContain(`bis ${until.split('-').reverse().join('.')}`);
    expect(board.pinned[1]).toMatchObject({ mandatory: true, href: null, group: 'account' });
    expect(board.counts.mandatory).toBe(2);
    // Read: no longer pinned, still on the board.
    await markNotificationRead(await as(person), board.pinned[1]?.id as string);
    const after = await infoBoard(await as(person));
    expect(after.pinned.map((item) => item.title)).toEqual(['Du darfst jetzt vertrauliche Daten sehen']);
    expect(after.items.map((item) => item.title)).toContain('Deine Zugriffsrechte wurden geändert');
  });

  it('a suspicious sign-in tells the admins who may see the account, once per hour, never the account itself', async () => {
    const person = await createUser();
    await assignRole(person, 'EMP', unitA);
    for (let n = 0; n < 3; n += 1)
      await system((tx) => writeSecurityEvent(tx, { type: 'ACCOUNT_TEMP_LOCKED', userId: person, suspicious: true, at: new Date() }));
    await deliverNotifications();
    const name = (await system((tx) => tx.user.findUniqueOrThrow({ where: { id: person } }))).displayName;
    // By the account the message points at: another test file's account can have the same made-up name.
    const about = async (userId: string) => {
      const board = await infoBoard(await as(userId), { limit: 100 });
      return [...board.pinned, ...board.items].filter((item) => item.href === `/settings/users/${person}/sessions`);
    };
    const forAdmin = await about(admin);
    expect(forAdmin.map((item) => item.title)).toEqual([`Auffällige Anmeldung: ${name}`]);
    expect(await about(directorA)).toHaveLength(1);
    // A hotel director of another hotel does not see the account: nothing for him.
    expect(await about(directorB)).toHaveLength(0);
    expect(await about(person)).toHaveLength(0);
  });
});

describe('notifications: master data', () => {
  it('Central decides on a local value: the hotel admins and whoever added it are told, each once', async () => {
    const central = await createMasterValue(await as(admin), newId(), { listKey: 'employee-function', label: `Zentral ${stamp()}` });
    const local = await createMasterValue(await as(directorA), newId(), {
      listKey: 'employee-function',
      label: `Lokal ${stamp()}`,
      unitId: unitA,
      centralMappingId: central.id,
    });
    await reviewMasterValue(await as(admin), local.id, { version: local.version, outcome: 'KEEP_LOCAL', note: 'Passt so.' });
    await deliverNotifications();
    const mine = (await infoBoard(await as(directorA))).items.filter((item) => item.title === `Lokaler Wert geprüft: ${local.label}`);
    expect(mine).toHaveLength(1);
    expect(mine[0]?.line).toBe('Als lokaler Wert bestätigt · Passt so.');
    expect(mine[0]?.href).toBe(`/admin/master-data?q=${encodeURIComponent(local.label)}`);
    // Another hotel is not told; nor is Central, who decided.
    expect(await titles(directorB)).not.toContain(`Lokaler Wert geprüft: ${local.label}`);
    expect(await titles(admin)).not.toContain(`Lokaler Wert geprüft: ${local.label}`);
  });
});

describe('the Info Board (COM-07, NT-8)', () => {
  it('each person reads only their own messages; another person message is not found and not markable', async () => {
    const made = await createTask(await as(ben), newId(), task());
    await deliverNotifications();
    const annas = await infoBoard(await as(anna));
    const item = annas.items.find((entry) => entry.title === `Neue Aufgabe: ${made.title}`);
    expect(item).toBeDefined();
    expect(await answer(markNotificationRead(await as(dirk), item?.id as string))).toBe('NOT_FOUND');
    expect(await answer(markNotificationRead(await as(ben), item?.id as string))).toBe('NOT_FOUND');
    expect(await answer(markNotificationRead(await as(anna), 'not-an-id'))).toBe('NOT_FOUND');
    // Row-level security, written past the service: Ben's scope sees no row of Anna's.
    const benCtx = await as(ben);
    const { scopeOf } = await import('../src/platform/rights/engine/context');
    expect(await withScope(scopeOf(benCtx), (tx) => tx.notification.count({ where: { recipientUserId: anna } }))).toBe(0);
    expect(
      await withScope(scopeOf(benCtx), (tx) => tx.notification.updateMany({ where: { id: item?.id }, data: { readAt: new Date() } })),
    ).toEqual({
      count: 0,
    });
    // Opening it marks it read; a second time keeps the first time.
    const read = await markNotificationRead(await as(anna), item?.id as string);
    expect(read.read).toBe(true);
    expect((await markNotificationRead(await as(anna), item?.id as string)).read).toBe(true);
  });

  it('"mark all as read" leaves a message that came after the screen was shown unread', async () => {
    const person = await createUser();
    await assignRole(person, 'EMP', unitA);
    clearGrantCache();
    const first = await createTask(await as(ben), newId(), task({ assigneeUserId: person }));
    await deliverNotifications();
    const shown = await infoBoard(await as(person));
    // NT-12: up to the newest message the screen had, by its id.
    const newestShown = shown.items[0]?.id as string;
    await new Promise((done) => setTimeout(done, 5));
    const second = await createTask(await as(ben), newId(), task({ assigneeUserId: person }));
    await deliverNotifications();
    expect((await markAllNotificationsRead(await as(person), newestShown)).marked).toBe(1);
    const board = await infoBoard(await as(person));
    expect(board.items.find((item) => item.title.endsWith(first.title))?.read).toBe(true);
    expect(board.items.find((item) => item.title.endsWith(second.title))?.read).toBe(false);
    expect(board.counts.unread).toBe(1);
  });

  it('newest first, in parts with "more"; nothing is marked read during a view as the person', async () => {
    const person = await createUser();
    await assignRole(person, 'EMP', unitA);
    clearGrantCache();
    for (let n = 0; n < 5; n += 1) await createTask(await as(ben), newId(), task({ assigneeUserId: person, title: `Teil ${n}` }));
    await deliverNotifications();
    const first = await infoBoard(await as(person), { limit: 3 });
    expect(first.items.map((item) => item.title)).toEqual(['Neue Aufgabe: Teil 4', 'Neue Aufgabe: Teil 3', 'Neue Aufgabe: Teil 2']);
    const rest = await infoBoard(await as(person), { limit: 3, cursor: first.nextCursor });
    expect(rest.items.map((item) => item.title)).toEqual(['Neue Aufgabe: Teil 1', 'Neue Aufgabe: Teil 0']);
    expect(rest.nextCursor).toBeNull();
    // Marlene views as the person: she sees the board, marks nothing.
    const view = await buildViewAsContext(await as(admin), { id: newId(), targetUserId: person });
    expect((await infoBoard(view)).counts.unread).toBe(5);
    expect(await answer(markNotificationRead(view, first.items[0]?.id as string))).toBe('VIEW_AS_READ_ONLY');
    expect(await answer(markAllNotificationsRead(view, first.items[0]?.id as string))).toBe('VIEW_AS_READ_ONLY');
    // Only up to a message of one's own.
    expect(await answer(markAllNotificationsRead(await as(person), newId()))).toBe('NOT_FOUND');
  });
});
