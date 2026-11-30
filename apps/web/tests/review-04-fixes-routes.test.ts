// The fix round for review 04, through the routes: a sign-in takes over the browser (S-7; the sign-in
// routes hand over the session cookie the browser still sent), a push address must be a push service's
// (PS-3), "mark all as read" goes by the newest message the screen had (NT-12). The rules themselves are
// tested in packages/core/tests/review-04-fixes-notifications.test.ts.
import { buildAuthContext, clearGrantCache, createTask, disconnectDb, newId } from '@elisapart/core';
import { stopSenderBoss } from '@elisapart/core/jobs';
import {
  assignRole,
  createUnit,
  createUserWithPassword,
  dayFromToday,
  deliverNotifications,
  ownerPool,
  ownerQuery,
} from '@elisapart/core/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { PUT as putPush } from '../app/api/v1/account/push-subscriptions/[id]/route';
import { POST as passwordSignIn } from '../app/api/v1/auth/password/route';
import { POST as readAll } from '../app/api/v1/notifications/read-all/route';
import { GET as getBoard } from '../app/api/v1/notifications/route';

const ORIGIN = 'http://localhost:3000';
const PASSWORD = 'correct horse battery';
const pool = ownerPool();
let unit: string;

const request = (method: string, path: string, cookie?: string, body?: unknown) =>
  new Request(`${ORIGIN}${path}`, {
    method,
    headers: { origin: ORIGIN, 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const cookiesOf = (response: Response) =>
  response.headers
    .getSetCookie()
    .map((c) => c.split(';')[0])
    .join('; ');
const params = <T extends Record<string, string>>(value: T) => ({ params: Promise.resolve(value) });
const errorOf = async (response: Response) => ((await response.json()) as { error: { code: string } }).error.code;
async function account(role: string) {
  const user = await createUserWithPassword(PASSWORD);
  await assignRole(user.id, role, unit);
  clearGrantCache();
  return user;
}
/** Signs in; `browser` is the cookie header the browser sends along (what an earlier sign-in left there). */
async function signIn(user: { email: string }, browser?: string) {
  const response = await passwordSignIn(request('POST', '/api/v1/auth/password', browser, { email: user.email, password: PASSWORD }));
  expect(response.status).toBe(200);
  return cookiesOf(response);
}
const sessionsOf = (userId: string) =>
  ownerQuery<{ ended: boolean; reason: string | null }>(
    pool,
    `SELECT ended_at IS NOT NULL AS ended, end_reason::text AS reason FROM sessions WHERE user_id = $1 ORDER BY started_at, id`,
    [userId],
  );

beforeAll(async () => {
  unit = await createUnit('DXA');
});
beforeEach(() => clearGrantCache());
afterAll(async () => {
  await pool.end();
  await stopSenderBoss();
  await disconnectDb();
});

describe('S-7: signing in where someone else is still signed in', () => {
  it('ends the earlier session of that browser; the earlier person’s cookie no longer opens anything', async () => {
    const jonas = await account('EMP');
    const fatima = await account('EMP');
    const first = await signIn(jonas);
    expect((await getBoard(request('GET', '/api/v1/notifications', first))).status).toBe(200);

    // Fatima signs in in the same browser: it sends Jonas's cookies with her sign-in.
    const second = await signIn(fatima, first);
    expect(await sessionsOf(jonas.id)).toEqual([{ ended: true, reason: 'REPLACED_BY_SIGN_IN' }]);
    expect(await sessionsOf(fatima.id)).toEqual([{ ended: false, reason: null }]);
    expect((await getBoard(request('GET', '/api/v1/notifications', first))).status).toBe(401);
    expect((await getBoard(request('GET', '/api/v1/notifications', second))).status).toBe(200);

    // In a browser of her own, Fatima's sign-in ends nobody's session.
    const third = await signIn(jonas);
    await signIn(fatima);
    expect((await getBoard(request('GET', '/api/v1/notifications', third))).status).toBe(200);
  });
});

describe('PS-3: the address a device registers for push', () => {
  it('an address inside our own network, or of an unknown host, is refused; a push service’s is taken', async () => {
    const anna = await account('EMP');
    const cookie = await signIn(anna);
    const put = (endpoint: string) => {
      const id = newId();
      return putPush(
        request('PUT', `/api/v1/account/push-subscriptions/${id}`, cookie, { endpoint, keys: { p256dh: 'BKey', auth: 'secret' } }),
        params({ id }),
      );
    };
    for (const endpoint of ['https://10.0.0.12:8443/x', 'https://127.0.0.1/x', 'https://localhost/x', 'https://push.example.test/x']) {
      const refused = await put(endpoint);
      expect([endpoint, refused.status, await errorOf(refused)]).toEqual([endpoint, 400, 'VALIDATION_ERROR']);
    }
    expect((await put(`https://fcm.googleapis.com/fcm/send/${newId()}`)).status).toBe(201);
  });
});

describe('NT-12: "mark all as read"', () => {
  it('marks up to the newest message the screen had, named by its id; a message written afterwards stays unread', async () => {
    const lena = await account('LA');
    const anna = await account('EMP');
    const cookie = await signIn(anna);
    const give = async (title: string) => {
      await createTask(await buildAuthContext(lena.id), newId(), { unitId: unit, title, assigneeUserId: anna.id, dueOn: dayFromToday(2) });
      await deliverNotifications();
    };
    await give('Erste');
    await give('Zweite');
    type Board = { data: { items: { id: string; title: string; read: boolean }[]; counts: { unread: number } } };
    const board = async () => ((await (await getBoard(request('GET', '/api/v1/notifications', cookie))).json()) as Board).data;
    const shown = await board();
    expect(shown.counts.unread).toBe(2);
    const newest = shown.items
      .map((item) => item.id)
      .sort()
      .at(-1) as string;
    await give('Dritte');

    // The time of a message is no longer taken, and an id that is not one of the person's own is not found.
    const byTime = await readAll(request('POST', '/api/v1/notifications/read-all', cookie, { before: new Date().toISOString() }));
    expect([byTime.status, await errorOf(byTime)]).toEqual([400, 'VALIDATION_ERROR']);
    const unknown = await readAll(request('POST', '/api/v1/notifications/read-all', cookie, { upTo: newId() }));
    expect([unknown.status, await errorOf(unknown)]).toEqual([404, 'NOT_FOUND']);
    expect((await board()).counts.unread).toBe(3);

    const marked = await readAll(request('POST', '/api/v1/notifications/read-all', cookie, { upTo: newest }));
    expect(((await marked.json()) as { data: { marked: number } }).data.marked).toBe(2);
    const after = await board();
    expect(after.counts.unread).toBe(1);
    expect(after.items.filter((item) => !item.read).map((item) => item.title)).toEqual(['Neue Aufgabe: Dritte']);
  });
});
