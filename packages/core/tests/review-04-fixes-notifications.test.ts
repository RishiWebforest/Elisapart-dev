// The fix round for review 04, part 4: notifications, sessions, the worker (F-04, F-05, F-06, F-22). The
// probes P15 and P24 are in `review-04-misc.test.ts`; here are the tests the plan named for the mediums
// without a probe, and for the rules PS-3, S-7, NT-11 and NT-12.
//
// Messages are written with a chosen moment (`planDeliveries`), so the tests do not depend on the hour
// they run at: "at once" is yesterday noon, "held" is yesterday in the quiet period.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AppError,
  buildAuthContext,
  changeNotificationSettings,
  clearGrantCache,
  createTask,
  disconnectDb,
  newId,
  NOTIFICATION_SETTINGS,
  runFanout,
  runNotificationTick,
  savePushSubscription,
  sendDueEmails,
  sendDueFor,
  sendDuePushes,
} from '../src';
import { systemScope, withScope } from '../src/db/scope';
import { authTx, startSession } from '../src/modules/auth/session.service';
import { SYSTEM_ACTOR } from '../src/platform/actor';
import { stopSenderBoss } from '../src/platform/jobs';
import { logger } from '../src/platform/logger';
import { sentMail } from '../src/platform/mail/transport';
import { planDeliveries } from '../src/platform/notifications/delivery.service';
import { eventType } from '../src/platform/notifications/events';
import { isPushAddress } from '../src/platform/notifications/preferences.service';
import { pushAnswers, pushLoad, sentPushes } from '../src/platform/notifications/push-transport';
import { fireDueReminders } from '../src/platform/notifications/reminders.service';
import { setSetting } from '../src/platform/settings/settings.service';
import { ownerPool, ownerQuery } from '../src/testing';
import { assignRole, createUnit, createUser, dayFromToday } from './helpers';

let unit: string;
let director: string;
const owner = ownerPool();
const as = (userId: string) => buildAuthContext(userId);
const answer = (promise: Promise<unknown>) =>
  promise.then(
    () => 'ok',
    (error: unknown) => (error instanceof AppError ? error.code : `not an AppError: ${String(error).slice(0, 200)}`),
  );
const client = { ip: '127.0.0.1', userAgent: 'vitest' };
const keys = { p256dh: 'BPublicKeyOfTheDevice', auth: 'authSecret' };
const endpoint = () => `https://fcm.googleapis.com/fcm/send/${newId()}`;
const DEFAULT_HOSTS = NOTIFICATION_SETTINGS.pushAllowedHosts.default;

/** Yesterday noon (UTC): in the past and outside the quiet period. */
const atOnce = () => new Date(new Date(Date.now() - 86_400_000).setUTCHours(12, 0, 0, 0));
/** Yesterday 00:30 UTC: in Berlin 01:30 or 02:30, inside the quiet period (00:00 to 06:00). */
const inQuietHours = () => new Date(new Date(Date.now() - 86_400_000).setUTCHours(0, 30, 0, 0));

async function person(role = 'EMP'): Promise<string> {
  const id = await createUser();
  await assignRole(id, role, role === 'SA' ? undefined : unit);
  clearGrantCache();
  return id;
}
/** A sign-in in a browser: `from` is what the browser still holds (its device cookie, its session cookie). */
const signIn = (userId: string, from: { deviceKey?: string; sessionToken?: string } = {}) =>
  authTx((tx) =>
    startSession(tx, {
      user: { id: userId, kind: 'INTERNAL' },
      method: 'PASSWORD',
      deviceKey: from.deviceKey ?? null,
      previousSessionToken: from.sessionToken ?? null,
      client,
    }),
  );
const sessionRow = async (sessionId: string) =>
  (
    await ownerQuery<{ ended: boolean; reason: string | null }>(
      owner,
      `SELECT ended_at IS NOT NULL AS ended, end_reason::text AS reason FROM sessions WHERE id = $1`,
      [sessionId],
    )
  )[0];
/** A device with push for the person: its own sign-in (a browser not seen before) and its own address. */
async function deviceWithPush(userId: string, address = endpoint()) {
  const session = await signIn(userId);
  const id = newId();
  await savePushSubscription(await as(userId), session.sessionId, id, { endpoint: address, ...keys });
  return { session, subscriptionId: id, endpoint: address };
}
/** A message for the person, written at `now`; the deliveries are planned as the fan-out would. */
async function tell(
  userId: string,
  now: Date,
  about: { event?: string; recordType?: string; recordId?: string; params?: object; emailOffices?: boolean } = {},
) {
  const key = about.event ?? 'account.rights.changed';
  const base = eventType(key);
  if (!base) throw new Error(`no event ${key}`);
  const id = newId();
  await ownerQuery(
    owner,
    `INSERT INTO notifications (id, recipient_user_id, event_type_key, entity_type, entity_id, params, mandatory, emergency, dedupe_key, created_at)
     VALUES ($1, $2, $3, $4, $5, $6::jsonb, false, false, $7, now())`,
    [
      id,
      userId,
      key,
      about.recordType ?? 'User',
      about.recordId ?? userId,
      JSON.stringify(about.params ?? { actor: 'Marlene' }),
      `test:${id}`,
    ],
  );
  await withScope(systemScope('test'), (tx) =>
    planDeliveries(tx, { notificationId: id, userId, event: { ...base, emailOffices: about.emailOffices ?? base.emailOffices }, now }),
  );
  return id;
}
const deliveriesOf = (userId: string) =>
  ownerQuery<{ id: string; channel: string; state: string; attempts: number; last_error: string | null; due_at: Date }>(
    owner,
    `SELECT id, channel::text, state::text, attempts, last_error, due_at FROM notification_deliveries WHERE user_id = $1 ORDER BY created_at, id`,
    [userId],
  );
const setFor = async <T>(definition: Parameters<typeof setSetting<T>>[2], value: T) =>
  withScope(systemScope('test'), (tx) => setSetting(tx, SYSTEM_ACTOR, definition, value, { reason: 'review 04 fix tests' }));

beforeAll(async () => {
  unit = await createUnit('DWA');
  director = await person('LA');
});
beforeEach(() => {
  clearGrantCache();
  sentPushes.length = 0;
  sentMail.length = 0;
  pushAnswers.clear();
  pushLoad.now = 0;
  pushLoad.peak = 0;
});
afterAll(async () => {
  await owner.end();
  await stopSenderBoss();
  await disconnectDb();
});

describe('S-7: a sign-in takes over the browser (F-05)', () => {
  it('two people sign in one after the other in one browser: the first session is ended, and its push stops', async () => {
    const jonas = await person();
    const fatima = await person();
    await changeNotificationSettings(await as(jonas), { pushMode: 'IMMEDIATE' });
    const first = await signIn(jonas);
    await savePushSubscription(await as(jonas), first.sessionId, newId(), { endpoint: endpoint(), ...keys });

    // Control: while Jonas is signed in there, his push arrives.
    await tell(jonas, atOnce());
    expect((await sendDuePushes({ userId: jonas })).sent).toBe(1);
    sentPushes.length = 0;

    // Fatima signs in without Jonas having signed out: the browser still sends his two cookies.
    const second = await signIn(fatima, { deviceKey: first.deviceKey, sessionToken: first.sessionToken });
    expect(await sessionRow(first.sessionId)).toEqual({ ended: true, reason: 'REPLACED_BY_SIGN_IN' });
    expect(await sessionRow(second.sessionId)).toEqual({ ended: false, reason: null });
    const log = await ownerQuery<{ detail: { reason?: string } }>(
      owner,
      `SELECT detail FROM audit.security_events WHERE session_id = $1 AND type = 'SESSION_ENDED'`,
      [first.sessionId],
    );
    expect(log.map((row) => row.detail.reason)).toEqual(['REPLACED_BY_SIGN_IN']);

    // A new message for Jonas: nothing reaches the browser Fatima works in.
    await tell(jonas, atOnce());
    expect(await sendDuePushes({ userId: jonas })).toMatchObject({ pushes: 0, sent: 0 });
    expect(sentPushes).toHaveLength(0);
    expect((await deliveriesOf(jonas)).at(-1)).toMatchObject({ state: 'SKIPPED', last_error: 'no open session on the device' });
  });

  it('the browser proves itself with a session of its own: the other account’s open sessions there end; other browsers stay', async () => {
    const jonas = await person();
    const fatima = await person();
    const here = await signIn(jonas);
    const hereAgain = await signIn(jonas, { deviceKey: here.deviceKey });
    const phone = await signIn(jonas);
    // `hereAgain` did not present the first session's cookie, and it is the same person: both stay open.
    expect((await sessionRow(here.sessionId))?.ended).toBe(false);
    const fatimaElsewhere = await signIn(fatima);

    // Review 05 fixes, F-38: the device cookie alone could be copied and sent from elsewhere; it ends nobody's
    // session (this test expected the opposite before).
    await signIn(fatima, { deviceKey: here.deviceKey });
    expect((await sessionRow(here.sessionId))?.ended).toBe(false);
    // With a session cookie of that very browser, the browser is taken over.
    await signIn(fatima, { deviceKey: here.deviceKey, sessionToken: hereAgain.sessionToken });
    expect(await sessionRow(here.sessionId)).toEqual({ ended: true, reason: 'REPLACED_BY_SIGN_IN' });
    expect(await sessionRow(hereAgain.sessionId)).toEqual({ ended: true, reason: 'REPLACED_BY_SIGN_IN' });
    expect((await sessionRow(phone.sessionId))?.ended).toBe(false);
    expect((await sessionRow(fatimaElsewhere.sessionId))?.ended).toBe(false);
  });

  it('the same person signs in again in the same browser: the session whose cookie was sent ends, another browser’s stays', async () => {
    const jonas = await person();
    const first = await signIn(jonas);
    const phone = await signIn(jonas);
    const second = await signIn(jonas, { deviceKey: first.deviceKey, sessionToken: first.sessionToken });
    expect(await sessionRow(first.sessionId)).toEqual({ ended: true, reason: 'REPLACED_BY_SIGN_IN' });
    expect((await sessionRow(second.sessionId))?.ended).toBe(false);
    expect((await sessionRow(phone.sessionId))?.ended).toBe(false);
    // A cookie that names no session, or one that ended long ago, changes nothing.
    const third = await signIn(jonas, { deviceKey: second.deviceKey, sessionToken: 'not-a-session' });
    expect((await sessionRow(second.sessionId))?.ended).toBe(false);
    expect((await sessionRow(third.sessionId))?.ended).toBe(false);
  });
});

describe('PS-3: push addresses and devices (F-04)', () => {
  it('only the address of a known push service: https, a host of the list, never an IP address', () => {
    const ok = (address: string) => isPushAddress(address, DEFAULT_HOSTS);
    for (const address of [
      'https://fcm.googleapis.com/fcm/send/abc',
      'https://updates.push.services.mozilla.com/wpush/v2/abc',
      'https://web.push.apple.com/abc',
      'https://db5p.notify.windows.com/w/?token=abc',
      'https://FCM.googleapis.com/fcm/send/abc',
    ])
      expect(ok(address), address).toBe(true);
    for (const address of [
      'http://fcm.googleapis.com/fcm/send/abc',
      'https://127.0.0.1/x',
      'https://10.0.0.12:8443/x',
      'https://localhost/x',
      'https://[::1]/x',
      'https://[fd00::12]/x',
      // Other spellings of 127.0.0.1.
      'https://2130706433/x',
      'https://0x7f.0.0.1/x',
      'https://127.1/x',
      // A known host with another port, or with a name and password in front.
      'https://fcm.googleapis.com:8443/fcm/send/abc',
      'https://user:secret@fcm.googleapis.com/fcm/send/abc',
      'https://fcm.googleapis.com@10.0.0.12/x',
      // Names that only look like a known host.
      'https://fcm.googleapis.com.intern.example/x',
      'https://evilfcm.googleapis.com/x',
      'https://push.apple.com/x',
      'https://xpush.apple.com/x',
      'https://push.example.test/x',
      'not an address',
      '',
    ])
      expect(ok(address), address).toBe(false);
    // The list decides: a host taken off it is refused, one put on it is accepted.
    expect(isPushAddress('https://push.intern.example/x', ['push.intern.example'])).toBe(true);
    expect(isPushAddress('https://fcm.googleapis.com/x', ['push.intern.example'])).toBe(false);
  });

  it('at most `maxDevicesPerAccount` devices with push; the same device again takes no new place; at the same moment only one gets the last place', async () => {
    await setFor(NOTIFICATION_SETTINGS.pushMaxDevicesPerAccount, 2);
    try {
      const anna = await person();
      const one = await deviceWithPush(anna);
      await deviceWithPush(anna);
      const third = await signIn(anna);
      expect(await answer(savePushSubscription(await as(anna), third.sessionId, newId(), { endpoint: endpoint(), ...keys }))).toBe(
        'PUSH_DEVICE_LIMIT',
      );
      // A device that has push already: the same address again, and a new address for it.
      expect(await savePushSubscription(await as(anna), one.session.sessionId, newId(), { endpoint: one.endpoint, ...keys })).toEqual({
        id: one.subscriptionId,
        created: false,
      });
      expect(await answer(savePushSubscription(await as(anna), one.session.sessionId, newId(), { endpoint: endpoint(), ...keys }))).toBe(
        'ok',
      );
      // Another person is not counted.
      const ben = await person();
      await deviceWithPush(ben);

      // The last place, asked for by two devices at the same moment, a dozen times.
      for (let round = 0; round < 12; round += 1) {
        const cora = await person();
        await deviceWithPush(cora);
        const [a, b] = [await signIn(cora), await signIn(cora)];
        const ctx = await as(cora);
        const both = await Promise.all(
          [a, b].map((session) => answer(savePushSubscription(ctx, session.sessionId, newId(), { endpoint: endpoint(), ...keys }))),
        );
        expect(both.sort(), `round ${round}`).toEqual(['PUSH_DEVICE_LIMIT', 'ok']);
      }
    } finally {
      await setFor(NOTIFICATION_SETTINGS.pushMaxDevicesPerAccount, NOTIFICATION_SETTINGS.pushMaxDevicesPerAccount.default);
    }
  });

  it('pushes go out several at a time', async () => {
    const anna = await person();
    await changeNotificationSettings(await as(anna), { pushMode: 'IMMEDIATE' });
    for (let n = 0; n < 6; n += 1) pushAnswers.set((await deviceWithPush(anna)).endpoint, 'slow');
    await tell(anna, atOnce());
    const result = await sendDuePushes({ userId: anna });
    expect(result).toMatchObject({ pushes: 6, sent: 6 });
    expect(pushLoad.peak).toBeGreaterThan(1);
    expect(pushLoad.peak).toBeLessThanOrEqual(8);
  });

  it('an address that failed `revokeAfterFailures` times in a row is taken out; a success in between starts the count again', async () => {
    await setFor(NOTIFICATION_SETTINGS.pushRevokeAfterFailures, 2);
    try {
      const anna = await person();
      await changeNotificationSettings(await as(anna), { pushMode: 'IMMEDIATE' });
      const device = await deviceWithPush(anna);
      const state = async () =>
        (
          await ownerQuery<{ failures: number; revoked: boolean; reason: string | null }>(
            owner,
            `SELECT failure_count AS failures, revoked_at IS NOT NULL AS revoked, revoke_reason AS reason FROM push_subscriptions WHERE id = $1`,
            [device.subscriptionId],
          )
        )[0];
      pushAnswers.set(device.endpoint, 'fail');
      await tell(anna, atOnce());
      expect((await sendDuePushes({ userId: anna })).retry).toBe(1);
      expect(await state()).toEqual({ failures: 1, revoked: false, reason: null });
      // It works again: the count starts over.
      pushAnswers.clear();
      await tell(anna, atOnce());
      await sendDuePushes({ userId: anna, now: new Date(Date.now() + 10 * 60_000) });
      expect(await state()).toEqual({ failures: 0, revoked: false, reason: null });
      // Two failures in a row.
      pushAnswers.set(device.endpoint, 'fail');
      await tell(anna, atOnce());
      await sendDuePushes({ userId: anna });
      expect((await state())?.revoked).toBe(false);
      await tell(anna, atOnce());
      await sendDuePushes({ userId: anna, now: new Date(Date.now() + 10 * 60_000) });
      // Review 05 fixes, F-38: a short outage takes nothing out; only an address that has not worked for a
      // day is taken out (this test expected it after two failures within minutes before).
      expect(await state()).toEqual({ failures: 2, revoked: false, reason: null });
      await tell(anna, atOnce());
      expect((await sendDuePushes({ userId: anna, now: new Date(Date.now() + 25 * 3_600_000) })).failed).toBeGreaterThanOrEqual(1);
      expect(await state()).toEqual({ failures: 3, revoked: true, reason: 'failed 3 times in a row' });
      // Nothing more is planned for it.
      const before = (await deliveriesOf(anna)).length;
      await tell(anna, atOnce());
      expect((await deliveriesOf(anna)).length).toBe(before);
    } finally {
      await setFor(NOTIFICATION_SETTINGS.pushRevokeAfterFailures, NOTIFICATION_SETTINGS.pushRevokeAfterFailures.default);
    }
  });
});

describe('NT-11: the steps of the every-minute job (F-06)', () => {
  const withEnv = async <T>(name: string, value: string, run: () => Promise<T>): Promise<T> => {
    const before = process.env[name];
    process.env[name] = value;
    try {
      return await run();
    } finally {
      if (before === undefined) Reflect.deleteProperty(process.env, name);
      else process.env[name] = before;
    }
  };
  const office = async () => createUser({ kind: 'PAYROLL_OFFICE' });

  it('push is not set up: the step is skipped and named; the reminders and the e-mails to the offices go out', async () => {
    const payroll = await office();
    await tell(payroll, atOnce(), { emailOffices: true });
    // As in staging and production without push keys: asking for the push service fails on purpose.
    const run = await withEnv('PUSH_TRANSPORT', 'webpush', () => runNotificationTick());
    expect(run.push).toEqual({ skipped: expect.stringContaining('VAPID') });
    expect(run.reminders).toMatchObject({ failed: 0 });
    expect((run.email as { sent: number }).sent).toBeGreaterThanOrEqual(1);
    expect(sentMail.map((mail) => mail.subject)).toContain('ELISAPART: Deine Zugriffsrechte wurden geändert');
    expect((await deliveriesOf(payroll))[0]).toMatchObject({ channel: 'EMAIL', state: 'SENT', attempts: 1 });

    // The job for one person's messages follows the same rule.
    await tell(payroll, atOnce(), { emailOffices: true });
    const one = await withEnv('PUSH_TRANSPORT', 'webpush', () => sendDueFor(payroll));
    expect(one.push).toEqual({ skipped: expect.stringContaining('VAPID') });
    expect(one.email).toMatchObject({ sent: 1 });
  });

  it('a step that throws: it is named and kept as an error, and the steps after it run', async () => {
    const payroll = await office();
    await tell(payroll, atOnce(), { emailOffices: true });
    // The reminders step fails at its very end (its closing log line throws), after a reminder was due.
    const anna = await person();
    const made = await createTask(await as(director), newId(), {
      unitId: unit,
      title: `Zählen ${newId().slice(-6)}`,
      assigneeUserId: anna,
      dueOn: dayFromToday(1),
    });
    await ownerQuery(owner, `UPDATE reminders SET fire_at = now() - interval '1 minute' WHERE entity_id = $1`, [made.id]);
    const kept = async () =>
      (
        await ownerQuery<{ n: number }>(
          owner,
          `SELECT coalesce(sum(event_count), 0)::int AS n FROM error_groups WHERE route = 'notifications.tick:reminders' AND title LIKE '%log line%'`,
        )
      )[0]?.n ?? 0;
    const before = await kept();
    const spy = vi.spyOn(logger, 'debug').mockImplementation((...args: unknown[]) => {
      if (args[1] === 'reminders fired') throw new Error('the log line failed');
    });
    try {
      const run = await runNotificationTick();
      expect(run.reminders).toEqual({ failed: 'the log line failed' });
      expect(run.push).toMatchObject({ failed: 0 });
      expect((run.email as { sent: number }).sent).toBeGreaterThanOrEqual(1);
    } finally {
      spy.mockRestore();
    }
    expect(await kept()).toBe(before + 1);
    expect((await deliveriesOf(payroll))[0]).toMatchObject({ channel: 'EMAIL', state: 'SENT' });
  });

  it('the mail service is not there, or refuses: the e-mail is still due and goes out later; it is marked sent only after it was taken', async () => {
    const payroll = await office();
    await tell(payroll, atOnce(), { emailOffices: true });
    const row = async () => (await deliveriesOf(payroll))[0];

    // Not set up: nothing is claimed, the e-mail waits as it was.
    await expect(withEnv('MAIL_TRANSPORT', 'ses', () => sendDueEmails({ userId: payroll }))).rejects.toThrow('MAIL_TRANSPORT');
    expect(await row()).toMatchObject({ state: 'PENDING', attempts: 0 });
    const tick = await withEnv('MAIL_TRANSPORT', 'ses', () => runNotificationTick());
    expect(tick.email).toEqual({ skipped: expect.stringContaining('MAIL_TRANSPORT') });
    expect(await row()).toMatchObject({ state: 'PENDING', attempts: 0 });

    // The service refuses the message: not sent, due again a minute later, with the reason.
    const refuse = vi.spyOn(sentMail, 'push').mockImplementation(() => {
      throw new Error('mail service: 503');
    });
    const start = new Date();
    try {
      expect(await sendDueEmails({ userId: payroll, now: start })).toMatchObject({ sent: 0, retry: 1 });
    } finally {
      refuse.mockRestore();
    }
    const waiting = await row();
    expect(waiting).toMatchObject({ state: 'PENDING', attempts: 1, last_error: 'mail service: 503' });
    expect(waiting?.due_at.getTime()).toBe(start.getTime() + 60_000);
    // Not before its time.
    expect(await sendDueEmails({ userId: payroll, now: start })).toMatchObject({ sent: 0 });
    expect(sentMail).toHaveLength(0);
    // Then it goes out, and only now it says "sent".
    expect(await sendDueEmails({ userId: payroll, now: new Date(start.getTime() + 61_000) })).toMatchObject({ sent: 1 });
    expect(sentMail).toHaveLength(1);
    expect(await row()).toMatchObject({ state: 'SENT', attempts: 2, last_error: null });
  });

  it('a run that died while an e-mail was on its way leaves it due: it goes out with a later run', async () => {
    const payroll = await office();
    await tell(payroll, atOnce(), { emailOffices: true });
    // What a run leaves behind when it stops between taking the e-mail and the mail service's answer: the
    // e-mail taken (its time moved ten minutes on, one try counted), and nothing else. Written here as the
    // claim writes it; the process cannot be stopped inside a test.
    const start = new Date();
    await withScope(systemScope('test'), (tx) =>
      tx.notificationDelivery.updateMany({
        where: { userId: payroll, channel: 'EMAIL' },
        data: { dueAt: new Date(start.getTime() + 10 * 60_000), attempts: { increment: 1 } },
      }),
    );
    expect((await deliveriesOf(payroll))[0]).toMatchObject({ state: 'PENDING', attempts: 1 });
    // No other run takes it while it may still be on its way; afterwards it is sent.
    expect(await sendDueEmails({ userId: payroll, now: new Date(start.getTime() + 5 * 60_000) })).toMatchObject({ sent: 0 });
    expect(sentMail).toHaveLength(0);
    expect(await sendDueEmails({ userId: payroll, now: new Date(start.getTime() + 11 * 60_000) })).toMatchObject({ sent: 1 });
    expect((await deliveriesOf(payroll))[0]).toMatchObject({ state: 'SENT' });
  });

  it('one reminder that cannot be fired does not take the others of its minute with it', async () => {
    const anna = await person();
    const tasks = [];
    for (let n = 0; n < 3; n += 1)
      tasks.push(
        await createTask(await as(director), newId(), {
          unitId: unit,
          title: `Erinnern ${n} ${newId().slice(-6)}`,
          assigneeUserId: anna,
          dueOn: dayFromToday(1),
        }),
      );
    const ids = tasks.map((task) => task.id);
    const reminders = await ownerQuery<{ id: string; entity_id: string; fire_at: Date }>(
      owner,
      `SELECT id, entity_id, fire_at FROM reminders WHERE entity_id = ANY($1::uuid[]) AND purpose = 'due' ORDER BY fire_at, id`,
      [ids],
    );
    expect(reminders).toHaveLength(3);
    const broken = reminders.find((row) => row.entity_id === ids[1]);
    const when = new Date(Math.max(...reminders.map((row) => row.fire_at.getTime())) + 1000);
    const stateOf = async (id: string) =>
      (
        await ownerQuery<{ state: string; reason: string | null; fire_at: Date }>(
          owner,
          `SELECT state::text, cancel_reason AS reason, fire_at FROM reminders WHERE id = $1`,
          [id],
        )
      )[0];
    // The database refuses to mark this one reminder as sent: a real failure in the middle of the batch.
    await owner.query(`
      CREATE FUNCTION review_04_test_reminder() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.id = '${broken?.id}'::uuid AND NEW.state = 'SENT' THEN RAISE EXCEPTION 'this reminder cannot be marked'; END IF;
        RETURN NEW;
      END $$;
      CREATE TRIGGER review_04_test_reminder BEFORE UPDATE ON reminders FOR EACH ROW EXECUTE FUNCTION review_04_test_reminder();`);
    try {
      const run = await fireDueReminders({ now: when, only: { entityType: 'Task', entityId: ids } });
      expect(run).toMatchObject({ failed: 1 });
      expect(run.sent).toBeGreaterThanOrEqual(2);
      for (const row of reminders.filter((entry) => entry.id !== broken?.id)) expect((await stateOf(row.id))?.state).toBe('SENT');
      // The one that failed is marked with its reason; it is not first in line again a minute later.
      expect(await stateOf(broken?.id ?? '')).toMatchObject({
        state: 'SKIPPED',
        reason: expect.stringMatching(/^failed: .*this reminder cannot be marked/),
      });
      const again = await fireDueReminders({ now: new Date(when.getTime() + 60_000), only: { entityType: 'Task', entityId: ids } });
      expect(again).toMatchObject({ failed: 0 });
    } finally {
      await owner.query(`DROP TRIGGER review_04_test_reminder ON reminders; DROP FUNCTION review_04_test_reminder();`);
    }
  });

  it('one recipient whose message cannot be written does not take the recipients after them with it', async () => {
    // Three people who may all see the account the message is about (they manage sessions).
    const [first, broken, last] = [await person('SA'), await person('SA'), await person('SA')];
    const job = {
      event: 'account.rights.changed',
      recordType: 'User' as const,
      recordId: director,
      unitId: null,
      recipients: { users: [first, broken, last] },
      actorUserId: null,
      params: { actor: 'Marlene' },
      dedupeKey: `r4-fanout:${newId()}`,
      at: new Date().toISOString(),
    };
    const got = async (userId: string) =>
      (
        await ownerQuery<{ n: number }>(
          owner,
          `SELECT count(*)::int AS n FROM notifications WHERE recipient_user_id = $1 AND dedupe_key = $2`,
          [userId, job.dedupeKey],
        )
      )[0]?.n ?? 0;
    // The database refuses the row of the one in the middle: a real failure for one recipient.
    await owner.query(`
      CREATE FUNCTION review_04_test_recipient() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.recipient_user_id = '${broken}'::uuid THEN RAISE EXCEPTION 'this recipient cannot be written'; END IF;
        RETURN NEW;
      END $$;
      CREATE TRIGGER review_04_test_recipient BEFORE INSERT ON notifications FOR EACH ROW EXECUTE FUNCTION review_04_test_recipient();`);
    try {
      // The job fails, so it is tried again and seen; the two others have their message all the same.
      await expect(runFanout(job as never)).rejects.toThrow('this recipient cannot be written');
      expect([await got(first), await got(broken), await got(last)]).toEqual([1, 0, 1]);
    } finally {
      await owner.query(`DROP TRIGGER review_04_test_recipient ON notifications; DROP FUNCTION review_04_test_recipient();`);
    }
    // Tried again once the cause is gone: the missing one is written, nobody gets it twice.
    expect(await runFanout(job as never)).toMatchObject({ recipients: 3, written: 1 });
    expect([await got(first), await got(broken), await got(last)]).toEqual([1, 1, 1]);
  });
});

describe('NT-12: messages that waited, and subjects (F-22)', () => {
  it('a push held for the quiet hours is sent only if the person can still open the record', async () => {
    const anna = await person();
    const ben = await person();
    await changeNotificationSettings(await as(anna), { pushMode: 'IMMEDIATE' });
    await deviceWithPush(anna);
    const lena = await as(director);
    const task = (title: string) => createTask(lena, newId(), { unitId: unit, title, assigneeUserId: anna, dueOn: dayFromToday(2) });
    const kept = await task(`Bleibt ${newId().slice(-6)}`);
    const lost = await task(`Geht ${newId().slice(-6)}`);
    const about = (made: { id: string; title: string }) => ({
      event: 'tasks.task.assigned',
      recordType: 'Task',
      recordId: made.id,
      params: { title: made.title, actor: 'Lena', due: 'none' },
    });
    await tell(anna, inQuietHours(), about(kept));
    await tell(anna, inQuietHours(), about(lost));
    expect((await deliveriesOf(anna)).map((row) => row.state)).toEqual(['HELD_QUIET_HOURS', 'HELD_QUIET_HOURS']);
    // Before the quiet hours end, the second task goes to someone else: Anna can no longer open it.
    await ownerQuery(owner, `UPDATE tasks SET assignee_user_id = $2 WHERE id = $1`, [lost.id, ben]);

    const result = await sendDuePushes({ userId: anna });
    expect(result).toMatchObject({ pushes: 1, sent: 1 });
    expect(sentPushes).toHaveLength(1);
    expect(sentPushes[0]?.message.body).toContain(kept.title);
    expect(JSON.stringify(sentPushes)).not.toContain(lost.title);
    expect((await deliveriesOf(anna)).map((row) => [row.state, row.last_error])).toEqual([
      ['SENT', null],
      ['SKIPPED', 'no access to the record any more'],
    ]);
  });

  it('the subject of an office e-mail is one line, whatever the record’s text holds', async () => {
    const payroll = await createUser({ kind: 'PAYROLL_OFFICE' });
    const made = await createTask(await as(director), newId(), {
      unitId: unit,
      title: `Abrechnung ${newId().slice(-6)}`,
      assigneeUserId: director,
      dueOn: dayFromToday(2),
    });
    // The office account is told about its own account; the title comes from a text with line breaks.
    await tell(payroll, atOnce(), {
      event: 'tasks.task.assigned',
      params: { title: `Abrechnung\r\nBcc: fremd@example.test\n${made.title}`, actor: 'Lena', due: 'none' },
      emailOffices: true,
    });
    expect(await sendDueEmails({ userId: payroll })).toMatchObject({ sent: 1 });
    expect(sentMail).toHaveLength(1);
    expect(sentMail[0]?.subject).not.toMatch(/[\r\n]/);
    expect(sentMail[0]?.subject).toBe(`ELISAPART: Neue Aufgabe: Abrechnung Bcc: fremd@example.test ${made.title}`);
  });
});
