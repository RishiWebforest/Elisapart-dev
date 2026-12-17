// Slice 2b part 2: a person's notification settings, their devices' push and the sending (rules NT-3,
// NT-5, NT-6, NT-7, PS-1, PS-2). Push is faked at its edge (memory transport); the time rules have their
// own table in tests/unit/notification-schedule.test.ts. The quiet period is switched off for this file,
// so "immediately" means now whatever hour the tests run.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  AppError,
  buildAuthContext,
  buildViewAsContext,
  changeNotificationSettings,
  clearGrantCache,
  createTask,
  disconnectDb,
  infoBoard,
  markNotificationRead,
  markPushReceived,
  newId,
  notificationSettings,
  revokePushSubscription,
  savePushSubscription,
  sendDuePushes,
  NOTIFICATION_SETTINGS,
} from '../src';
import { systemScope, withScope } from '../src/db/scope';
import { SYSTEM_ACTOR } from '../src/platform/actor';
import { stopSenderBoss } from '../src/platform/jobs';
import { notify } from '../src/platform/notifications/notify';
import { pushAnswers, sentPushes } from '../src/platform/notifications/push-transport';
import { nextBundleSlot } from '../src/platform/notifications/schedule';
import { scopeOf } from '../src/platform/rights/engine/context';
import { setSetting } from '../src/platform/settings/settings.service';
import { authTx, endSession, startSession } from '../src/modules/auth/session.service';
import { revokeDevice } from '../src/modules/auth/account.service';
import { deliverNotifications, ownerPool, ownerQuery } from '../src/testing';
import { assignRole, createUnit, createUser, dayFromToday } from './helpers';

let unit: string;
let admin: string;
let anna: string;
let ben: string;
let cora: string;
const owner = ownerPool();
const as = (userId: string) => buildAuthContext(userId);
const code = (error: unknown) => (error instanceof AppError ? error.code : `non-app-error: ${String(error).slice(0, 160)}`);
const answer = (promise: Promise<unknown>) =>
  promise.then(
    () => 'ok',
    (error: unknown) => code(error),
  );
const client = { ip: '127.0.0.1', userAgent: 'vitest' };
/** The value, or the test fails here. */
function must<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error('expected a value');
  return value;
}
const signIn = (userId: string) => authTx((tx) => startSession(tx, { user: { id: userId, kind: 'INTERNAL' }, method: 'PASSWORD', client }));
const endpoint = () => `https://fcm.googleapis.com/fcm/send/${newId()}`;
const keys = { p256dh: 'BPublicKeyOfTheDevice', auth: 'authSecret' };
const settingsFrom = new Date(Date.now() - 60_000);

/** Gives Anna a task from Ben and runs the fan-out. */
async function giveAnnaATask(): Promise<{ id: string; title: string }> {
  const made = await createTask(await as(ben), newId(), {
    unitId: unit,
    title: `Wäsche zählen ${newId().slice(-6)}`,
    description: null,
    assigneeUserId: anna,
    dueOn: dayFromToday(2),
  });
  await deliverNotifications();
  return made;
}

/** A message about a person's own account (mandatory group, GENERIC push text). */
async function tellAboutRights(userId: string): Promise<void> {
  await withScope(systemScope('test'), (tx) =>
    notify(tx, {
      event: 'account.rights.changed',
      recordType: 'User',
      recordId: userId,
      unitId: null,
      recipients: { users: [userId] },
      actorUserId: admin,
      params: { actor: 'Marlene' },
      dedupeKey: `test:${newId()}`,
    }),
  );
  await deliverNotifications();
}

const deliveriesOf = (userId: string) =>
  ownerQuery<{
    id: string;
    state: string;
    due_at: Date;
    push_subscription_id: string;
    push_bundle_id: string | null;
    attempts: number;
    last_error: string | null;
  }>(
    owner,
    `SELECT id, state, due_at, push_subscription_id, push_bundle_id, attempts, last_error FROM notification_deliveries WHERE user_id = $1 ORDER BY created_at, id`,
    [userId],
  );
const setMode = async (userId: string, pushMode: 'IMMEDIATE' | 'BUNDLED') => changeNotificationSettings(await as(userId), { pushMode });
/** Sends what is due for a person now; a moment in the future for bundles. */
const send = (userId: string, now?: Date) => sendDuePushes({ userId, now });

let annaSession: { sessionId: string };
let annaDevice: string;

beforeAll(async () => {
  unit = await createUnit('XPU');
  admin = await createUser();
  await assignRole(admin, 'SA');
  [anna, ben, cora] = [await createUser(), await createUser(), await createUser()];
  for (const user of [anna, ben, cora]) await assignRole(user, 'EMP', unit);
  // No quiet period in this file (start = end); restored in afterAll.
  await withScope(systemScope('test'), async (tx) => {
    await setSetting(tx, SYSTEM_ACTOR, NOTIFICATION_SETTINGS.quietStart, '00:00', { effectiveFrom: settingsFrom, reason: 'push tests' });
    await setSetting(tx, SYSTEM_ACTOR, NOTIFICATION_SETTINGS.quietEnd, '00:00', { effectiveFrom: settingsFrom, reason: 'push tests' });
  });
  annaSession = await signIn(anna);
  const [row] = await ownerQuery<{ device_id: string }>(owner, 'SELECT device_id FROM sessions WHERE id = $1', [annaSession.sessionId]);
  annaDevice = must(row).device_id;
  await deliverNotifications();
});
beforeEach(() => {
  clearGrantCache();
  sentPushes.length = 0;
  pushAnswers.clear();
});
afterAll(async () => {
  // Settings keep their history: the defaults come back as a new row.
  await withScope(systemScope('test'), async (tx) => {
    await setSetting(tx, SYSTEM_ACTOR, NOTIFICATION_SETTINGS.quietStart, NOTIFICATION_SETTINGS.quietStart.default, {
      reason: 'push tests done',
    });
    await setSetting(tx, SYSTEM_ACTOR, NOTIFICATION_SETTINGS.quietEnd, NOTIFICATION_SETTINGS.quietEnd.default, {
      reason: 'push tests done',
    });
  });
  await owner.end();
  await stopSenderBoss();
  await disconnectDb();
});

describe('notification settings (COM-08, NT-3)', () => {
  it('start bundled with every group on; a mandatory group cannot be switched off; an unknown one is refused', async () => {
    const view = await notificationSettings(await as(cora));
    expect(view.pushMode).toBe('BUNDLED');
    expect(view.groups).toEqual([
      { key: 'tasks', mandatory: false, push: true },
      { key: 'account', mandatory: true, push: true },
      // Slice 2c: whoever may upload files is reminded about their validity dates.
      { key: 'files', mandatory: false, push: true },
      // Slice 2d: whoever reads comments can be mentioned.
      { key: 'comments', mandatory: false, push: true },
      { key: 'acknowledgments', mandatory: true, push: true },
      // Step 5, part 2: whoever reads the roster gets its information.
      { key: 'roster', mandatory: false, push: true },
      // Step 6, part 2: whoever clocks their own time gets the clock reminders.
      { key: 'time', mandatory: false, push: true },
    ]);
    expect(view.quietPeriod).toEqual({ start: '00:00', end: '00:00' });
    expect(view.bundle).toMatchObject({ intervalMinutes: 180, anchor: '06:00' });
    expect(await answer(changeNotificationSettings(await as(cora), { groups: { account: false } }))).toBe('INVALID_STATE');
    expect(await answer(changeNotificationSettings(await as(cora), { groups: { security: false } }))).toBe('VALIDATION_ERROR');
    const changed = await changeNotificationSettings(await as(cora), { pushMode: 'IMMEDIATE', groups: { tasks: false } });
    expect(changed.pushMode).toBe('IMMEDIATE');
    expect(changed.groups.find((group) => group.key === 'tasks')?.push).toBe(false);
    const back = await changeNotificationSettings(await as(cora), { groups: { tasks: true } });
    expect(back).toMatchObject({
      pushMode: 'IMMEDIATE',
      groups: [
        { key: 'tasks', push: true },
        { key: 'account', push: true },
        { key: 'files', push: true },
        { key: 'comments', push: true },
        { key: 'acknowledgments', push: true },
        { key: 'roster', push: true },
        { key: 'time', push: true },
      ],
    });
  });

  it('an admin who manages sessions also has the security group; nothing changes in a view as another person', async () => {
    const adminCtx = await as(admin);
    expect((await notificationSettings(adminCtx)).groups.map((group) => group.key)).toEqual([
      'tasks',
      'account',
      'security',
      'masterdata',
      'files',
      'comments',
      'acknowledgments',
      'roster',
      'time',
    ]);
    const view = await buildViewAsContext(adminCtx, { id: newId(), targetUserId: cora });
    expect(await answer(changeNotificationSettings(view, { pushMode: 'BUNDLED' }))).toBe('VIEW_AS_READ_ONLY');
    expect(await answer(savePushSubscription(view, annaSession.sessionId, newId(), { endpoint: endpoint(), ...keys }))).toBe(
      'VIEW_AS_READ_ONLY',
    );
  });
});

describe('push subscriptions (PS-1)', () => {
  it('belong to the device of the session; the same again returns it; a new one on the device replaces the old', async () => {
    const ctx = await as(anna);
    const first = endpoint();
    const id = newId();
    expect(await savePushSubscription(ctx, annaSession.sessionId, id, { endpoint: first, ...keys })).toEqual({ id, created: true });
    expect(await savePushSubscription(ctx, annaSession.sessionId, newId(), { endpoint: first, ...keys })).toEqual({ id, created: false });
    expect((await notificationSettings(ctx, annaSession.sessionId)).device.subscriptionId).toBe(id);
    const second = newId();
    await savePushSubscription(ctx, annaSession.sessionId, second, { endpoint: endpoint(), ...keys });
    const rows = await ownerQuery<{ id: string; revoked_at: Date | null; revoke_reason: string | null; device_id: string }>(
      owner,
      'SELECT id, revoked_at, revoke_reason, device_id FROM push_subscriptions WHERE user_id = $1 ORDER BY created_at',
      [anna],
    );
    expect(rows.map((row) => [row.id, row.revoke_reason, row.device_id])).toEqual([
      [id, 'replaced', annaDevice],
      [second, null, annaDevice],
    ]);
    expect((await notificationSettings(ctx, annaSession.sessionId)).device.subscriptionId).toBe(second);
  });

  it('refuses an address that is not a push service, a browser registered for another account, and another person’s device', async () => {
    const ctx = await as(anna);
    expect(
      await answer(savePushSubscription(ctx, annaSession.sessionId, newId(), { endpoint: 'http://fcm.googleapis.com/x', ...keys })),
    ).toBe('VALIDATION_ERROR');
    const [mine] = await ownerQuery<{ id: string; endpoint: string }>(
      owner,
      'SELECT id, endpoint FROM push_subscriptions WHERE user_id = $1 AND revoked_at IS NULL',
      [anna],
    );
    const benSession = await signIn(ben);
    expect(
      await answer(savePushSubscription(await as(ben), benSession.sessionId, newId(), { endpoint: must(mine).endpoint, ...keys })),
    ).toBe('PUSH_DEVICE_TAKEN');
    // Anna's session is not Ben's: "not found".
    expect(await answer(savePushSubscription(await as(ben), annaSession.sessionId, newId(), { endpoint: endpoint(), ...keys }))).toBe(
      'NOT_FOUND',
    );
    expect(await answer(revokePushSubscription(await as(ben), must(mine).id))).toBe('NOT_FOUND');
    // Row-level security: Ben's scope does not see Anna's devices or deliveries.
    const benCtx = await as(ben);
    const seen = await withScope(scopeOf(benCtx), async (tx) => [
      await tx.pushSubscription.count({ where: { userId: anna } }),
      await tx.notificationDelivery.count({ where: { userId: anna } }),
      await tx.notificationPreference.count({ where: { userId: cora } }),
    ]);
    expect(seen).toEqual([0, 0, 0]);
  });
});

describe('sending (NT-6, NT-7, PS-2)', () => {
  it('"immediately": one push with the task title that opens the task; the device reports it received', async () => {
    await setMode(anna, 'IMMEDIATE');
    const made = await giveAnnaATask();
    const [delivery] = (await deliveriesOf(anna)).filter((row) => row.state === 'PENDING');
    expect(delivery).toBeDefined();
    const result = await send(anna);
    expect(result).toMatchObject({ pushes: 1, sent: 1 });
    expect(sentPushes).toHaveLength(1);
    expect(must(sentPushes[0]).message).toMatchObject({
      title: 'Elisapart',
      body: `Neue Aufgabe: ${made.title}`,
      url: `/tasks/${made.id}`,
    });
    expect(must(sentPushes[0]).message.deliveryIds).toEqual([must(delivery).id]);
    // Sending again sends nothing.
    expect((await send(anna)).pushes).toBe(0);
    // PS-2: only the person's own sent deliveries become "delivered".
    expect(await markPushReceived(ben, [must(delivery).id])).toEqual({ delivered: 0 });
    expect(await markPushReceived(anna, [must(delivery).id])).toEqual({ delivered: 1 });
    expect((await deliveriesOf(anna)).find((row) => row.id === must(delivery).id)?.state).toBe('DELIVERED');
  });

  it('a message about the account shows only its kind on a locked phone (D-3)', async () => {
    await setMode(anna, 'IMMEDIATE');
    await tellAboutRights(anna);
    await send(anna);
    expect(sentPushes.map((push) => push.message.body)).toEqual(['Deine Zugriffsrechte wurden geändert']);
    expect(must(sentPushes[0]).message.url).toBe('/inbox');
  });

  it('"bundled": the messages wait for the next slot and go out as one push; the slot sends once', async () => {
    await setMode(anna, 'BUNDLED');
    const before = new Date();
    await giveAnnaATask();
    await giveAnnaATask();
    const waiting = (await deliveriesOf(anna)).filter((row) => row.state === 'QUEUED_BUNDLE');
    expect(waiting).toHaveLength(2);
    const slot = must(waiting[0]).due_at;
    expect([
      nextBundleSlot(before, { intervalMinutes: 180, anchor: '06:00' }).getTime(),
      nextBundleSlot(new Date(), { intervalMinutes: 180, anchor: '06:00' }).getTime(),
    ]).toContain(slot.getTime());
    // Nothing before the slot; the Info Board says what waits.
    expect((await send(anna)).pushes).toBe(0);
    const board = await infoBoard(await as(anna));
    expect(board.push).toEqual({ mode: 'BUNDLED', waiting: 2, at: slot.toISOString() });
    // Two runs at the slot at once: one push.
    const [one, two] = await Promise.all([send(anna, slot), send(anna, slot)]);
    expect(one.pushes + two.pushes).toBe(1);
    expect(sentPushes.map((push) => push.message.body)).toEqual(['2 neue Nachrichten']);
    expect(must(sentPushes[0]).message.url).toBe('/inbox');
    const [bundle] = await ownerQuery<{ id: string; item_count: number; slot_at: Date }>(
      owner,
      'SELECT id, item_count, slot_at FROM push_bundles WHERE user_id = $1',
      [anna],
    );
    expect(bundle).toMatchObject({ item_count: 2, slot_at: slot });
    expect(waiting.map((row) => row.id).sort()).toEqual(
      (await deliveriesOf(anna))
        .filter((row) => row.push_bundle_id === must(bundle).id)
        .map((row) => row.id)
        .sort(),
    );
    expect((await infoBoard(await as(anna))).push.waiting).toBe(0);
  });

  it('a group switched off reaches the Info Board only; a message read before its push is not pushed', async () => {
    await changeNotificationSettings(await as(anna), { pushMode: 'IMMEDIATE', groups: { tasks: false } });
    const count = (await deliveriesOf(anna)).length;
    const quiet = await giveAnnaATask();
    expect((await deliveriesOf(anna)).length).toBe(count);
    const board = await infoBoard(await as(anna));
    expect(board.items.some((item) => item.title === `Neue Aufgabe: ${quiet.title}`)).toBe(true);
    await changeNotificationSettings(await as(anna), { groups: { tasks: true } });

    const read = await giveAnnaATask();
    const item = (await infoBoard(await as(anna))).items.find((entry) => entry.title === `Neue Aufgabe: ${read.title}`);
    await markNotificationRead(await as(anna), must(item).id);
    await send(anna);
    expect(sentPushes).toHaveLength(0);
    expect((await deliveriesOf(anna)).at(-1)).toMatchObject({ state: 'SKIPPED', last_error: 'already read' });
  });
});

describe('failures and the device rule (PS-1)', () => {
  it('a failure is retried after 1 and 5 minutes, then FAILED; "gone" ends the subscription', async () => {
    await setMode(anna, 'IMMEDIATE');
    const [subscription] = await ownerQuery<{ id: string; endpoint: string }>(
      owner,
      'SELECT id, endpoint FROM push_subscriptions WHERE user_id = $1 AND revoked_at IS NULL',
      [anna],
    );
    pushAnswers.set(must(subscription).endpoint, 'fail');
    await giveAnnaATask();
    const start = new Date();
    expect((await send(anna, start)).retry).toBe(1);
    let last = must((await deliveriesOf(anna)).at(-1));
    expect(last).toMatchObject({ state: 'PENDING', attempts: 1 });
    expect(last.due_at.getTime()).toBe(start.getTime() + 60_000);
    expect((await send(anna, new Date(start.getTime() + 60_000))).retry).toBe(1);
    last = must((await deliveriesOf(anna)).at(-1));
    expect(last.due_at.getTime()).toBe(start.getTime() + 6 * 60_000);
    expect((await send(anna, new Date(start.getTime() + 6 * 60_000))).failed).toBe(1);
    expect((await deliveriesOf(anna)).at(-1)).toMatchObject({ state: 'FAILED', attempts: 3, last_error: 'push service: 500' });

    pushAnswers.set(must(subscription).endpoint, 'gone');
    await giveAnnaATask();
    expect((await send(anna)).gone).toBe(1);
    const [after] = await ownerQuery<{ revoke_reason: string | null }>(
      owner,
      'SELECT revoke_reason FROM push_subscriptions WHERE id = $1',
      [must(subscription).id],
    );
    expect(must(after).revoke_reason).toBe('gone');
    // No device left that allows push: a new message has no push delivery.
    const count = (await deliveriesOf(anna)).length;
    await giveAnnaATask();
    expect((await deliveriesOf(anna)).length).toBe(count);
  });

  it('signed out on the device: no push, the device keeps its permission; the device removed: the subscription ends', async () => {
    await setMode(anna, 'IMMEDIATE');
    const session = await signIn(anna);
    const subscriptionId = newId();
    await savePushSubscription(await as(anna), session.sessionId, subscriptionId, { endpoint: endpoint(), ...keys });
    const [row] = await ownerQuery<{ device_id: string }>(owner, 'SELECT device_id FROM sessions WHERE id = $1', [session.sessionId]);
    await authTx((tx) => endSession(tx, session.sessionId, 'LOGOUT', { client }));
    await giveAnnaATask();
    await send(anna);
    expect(sentPushes).toHaveLength(0);
    expect((await deliveriesOf(anna)).at(-1)).toMatchObject({ state: 'SKIPPED', last_error: 'no open session on the device' });
    let [subscription] = await ownerQuery<{ revoked_at: Date | null }>(owner, 'SELECT revoked_at FROM push_subscriptions WHERE id = $1', [
      subscriptionId,
    ]);
    expect(must(subscription).revoked_at).toBeNull();

    await authTx((tx) => revokeDevice(tx, must(row).device_id, admin, client, new Date()));
    await giveAnnaATask();
    await send(anna);
    expect(sentPushes).toHaveLength(0);
    [subscription] = await ownerQuery<{ revoked_at: Date | null }>(owner, 'SELECT revoked_at FROM push_subscriptions WHERE id = $1', [
      subscriptionId,
    ]);
    expect(must(subscription).revoked_at).not.toBeNull();
  });
});
