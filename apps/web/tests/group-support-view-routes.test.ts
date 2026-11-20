// The routes of slice 1b-3 (group structure, support access, view as user): wiring, validation and
// what the route wrapper does during a view. The rules themselves are tested in
// packages/core/tests/group-support-view.test.ts.
import { disconnectDb, newId, type SessionOverview } from '@elisapart/core';
import { stopSenderBoss } from '@elisapart/core/jobs';
import { assignRole, createUnit, createUser, createUserWithPassword, system } from '@elisapart/core/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { POST as postPassword } from '../app/api/v1/account/password/route';
import { PUT as putGroupManager } from '../app/api/v1/admin/group-structure/group-managers/[id]/route';
import { PUT as putHotelDirector } from '../app/api/v1/admin/group-structure/hotel-directors/[id]/route';
import { GET as getGroupStructure } from '../app/api/v1/admin/group-structure/route';
import { POST as endGrant } from '../app/api/v1/admin/support-grants/[id]/end/route';
import { PUT as putGrant } from '../app/api/v1/admin/support-grants/[id]/route';
import { GET as listGrants } from '../app/api/v1/admin/support-grants/route';
import { POST as deactivate } from '../app/api/v1/admin/users/[id]/deactivate/route';
import { GET as listUsers } from '../app/api/v1/admin/users/route';
import { POST as endView } from '../app/api/v1/admin/view-as/end/route';
import { GET as viewLog, POST as startView } from '../app/api/v1/admin/view-as/route';
import { POST as logout } from '../app/api/v1/auth/logout/route';
import { POST as passwordSignIn } from '../app/api/v1/auth/password/route';
import { GET as getSession } from '../app/api/v1/auth/session/route';

const ORIGIN = 'http://localhost:3000';
const PASSWORD = 'correct horse battery';
let unitA: string;
let unitB: string;
let admin: string;
let director: string;
let employee: string;

const request = (method: string, path: string, options: { body?: unknown; cookie?: string } = {}) =>
  new Request(`${ORIGIN}${path}`, {
    method,
    headers: {
      origin: ORIGIN,
      'content-type': 'application/json',
      ...(options.cookie ? { cookie: options.cookie } : {}),
    },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });

async function cookieFor(role: string, unit?: string) {
  const user = await createUserWithPassword(PASSWORD);
  await assignRole(user.id, role, unit);
  const response = await passwordSignIn(request('POST', '/api/v1/auth/password', { body: { email: user.email, password: PASSWORD } }));
  return response.headers
    .getSetCookie()
    .map((c) => c.split(';')[0])
    .join('; ');
}

const params = <T extends Record<string, string>>(value: T) => ({ params: Promise.resolve(value) });
const errorCode = async (response: Response) => ((await response.json()) as { error: { code: string } }).error.code;
const data = async <T>(response: Response) => ((await response.json()) as { data: T }).data;
const inHours = (hours: number) => new Date(Date.now() + hours * 3_600_000).toISOString();

beforeAll(async () => {
  unitA = await createUnit('JAA');
  unitB = await createUnit('JBB');
  admin = await cookieFor('SA');
  director = await cookieFor('LA', unitA);
  employee = await createUser();
  await assignRole(employee, 'EMP', unitA);
});
afterAll(async () => {
  await stopSenderBoss();
  await disconnectDb();
});

describe('group structure routes', () => {
  it('shows the structure to those who may see accounts', async () => {
    const response = await getGroupStructure(request('GET', '/api/v1/admin/group-structure', { cookie: admin }));
    expect(response.status).toBe(200);
    const view = await data<{ hotels: { unit: { id: string }; directors: unknown[] }[]; may: { manage: boolean } }>(response);
    expect(view.hotels.find((h) => h.unit.id === unitA)?.directors).toHaveLength(1);
    expect(view.may.manage).toBe(true);
    expect((await getGroupStructure(request('GET', '/api/v1/admin/group-structure', { cookie: director }))).status).toBe(403);
    expect((await getGroupStructure(request('GET', '/api/v1/admin/group-structure'))).status).toBe(401);
  });

  it('adds a group manager and changes a hotel director', async () => {
    const person = await createUser();
    const path = `/api/v1/admin/group-structure/group-managers/${person}`;
    const invalid = await putGroupManager(
      request('PUT', path, { cookie: admin, body: { allHotels: false, unitIds: ['nope'] } }),
      params({ id: person }),
    );
    expect(invalid.status).toBe(400);
    const none = await putGroupManager(
      request('PUT', path, { cookie: admin, body: { allHotels: false, unitIds: [] } }),
      params({ id: person }),
    );
    expect(none.status).toBe(400);
    const added = await putGroupManager(
      request('PUT', path, { cookie: admin, body: { allHotels: false, unitIds: [unitA, unitB] } }),
      params({ id: person }),
    );
    expect(added.status).toBe(200);
    expect((await data<{ started: unknown[] }>(added)).started).toHaveLength(2);
    const forbidden = await putGroupManager(
      request('PUT', path, { cookie: director, body: { allHotels: false, unitIds: [unitA] } }),
      params({ id: person }),
    );
    expect(forbidden.status).toBe(403);

    const next = await createUser();
    const change = await putHotelDirector(
      request('PUT', `/api/v1/admin/group-structure/hotel-directors/${unitB}`, { cookie: admin, body: { userId: next, acting: true } }),
      params({ id: unitB }),
    );
    expect(change.status).toBe(200);
    const unknown = newId();
    const missing = await putHotelDirector(
      request('PUT', `/api/v1/admin/group-structure/hotel-directors/${unknown}`, { cookie: admin, body: { userId: next, acting: false } }),
      params({ id: unknown }),
    );
    expect(missing.status).toBe(404);
    const past = await putHotelDirector(
      request('PUT', `/api/v1/admin/group-structure/hotel-directors/${unitB}`, {
        cookie: admin,
        body: { userId: next, acting: false, effectiveFrom: '2020-01-01' },
      }),
      params({ id: unitB }),
    );
    expect(past.status).toBe(400);
  });
});

describe('support access routes', () => {
  it('grants, lists and ends support access', async () => {
    const support = await createUser({ kind: 'SUPPORT' });
    const id = newId();
    const body = { supportUserId: support, unitId: unitA, areas: ['roster-time'], endsAt: inHours(2), reason: 'Check the week copy' };
    const path = `/api/v1/admin/support-grants/${id}`;

    const noReason = await putGrant(request('PUT', path, { cookie: admin, body: { ...body, reason: '' } }), params({ id }));
    expect(noReason.status).toBe(400);
    const tooLong = await putGrant(request('PUT', path, { cookie: admin, body: { ...body, endsAt: inHours(100) } }), params({ id }));
    expect(tooLong.status).toBe(422);
    expect(await errorCode(tooLong)).toBe('SUPPORT_DURATION_TOO_LONG');
    const unconfirmed = await putGrant(
      request('PUT', path, { cookie: admin, body: { ...body, areas: ['hr-payroll-data'], includedSensitiveKeys: ['hr.salary_view'] } }),
      params({ id }),
    );
    expect(await errorCode(unconfirmed)).toBe('SECOND_CONFIRMATION_REQUIRED');
    expect((await putGrant(request('PUT', path, { cookie: director, body }), params({ id }))).status).toBe(403);

    const created = await putGrant(request('PUT', path, { cookie: admin, body }), params({ id }));
    expect(created.status).toBe(201);
    expect((await data<{ state: string }>(created)).state).toBe('ACTIVE');
    const list = await listGrants(request('GET', '/api/v1/admin/support-grants', { cookie: admin }));
    expect((await data<{ grants: { id: string }[] }>(list)).grants.some((g) => g.id === id)).toBe(true);
    expect((await listGrants(request('GET', '/api/v1/admin/support-grants', { cookie: director }))).status).toBe(403);

    const ended = await endGrant(request('POST', `${path}/end`, { cookie: admin }), params({ id }));
    expect(ended.status).toBe(200);
    expect((await data<{ state: string }>(ended)).state).toBe('ENDED');
    const again = await endGrant(request('POST', `${path}/end`, { cookie: admin }), params({ id }));
    expect(again.status).toBe(409);
  });
});

describe('view as user routes', () => {
  it('during a view every change is refused, except ending it', async () => {
    const viewer = await cookieFor('SA');
    const other = await createUser();
    await assignRole(other, 'EMP', unitA);
    const start = (body: unknown, cookie = viewer) => startView(request('POST', '/api/v1/admin/view-as', { cookie, body }));

    const noReason = await start({ targetUserId: employee });
    expect(noReason.status).toBe(422);
    expect(await errorCode(noReason)).toBe('REASON_REQUIRED');
    expect((await start({ targetUserId: employee, reason: 'x' }, director)).status).toBe(403);

    const started = await start({ targetUserId: employee, reason: 'Question about the menu' });
    expect(started.status).toBe(201);
    const view = await data<{ id: string }>(started);

    // The shell now gets the person's hotels and rights.
    const overview = await data<SessionOverview>(await getSession(request('GET', '/api/v1/auth/session', { cookie: viewer })));
    expect(overview.viewAs?.id).toBe(view.id);
    expect(overview.units?.map((u) => u.id)).toEqual([unitA]);
    expect(overview.permissions?.group).toEqual([]);

    // Reading follows the person's rights; an employee has no user administration.
    const list = await listUsers(request('GET', '/api/v1/admin/users', { cookie: viewer }));
    expect(list.status).toBe(403);
    expect(await errorCode(list)).toBe('PERMISSION_DENIED');
    // Writing is refused before anything else, also on the admin's own account.
    const write = await deactivate(
      request('POST', `/api/v1/admin/users/${other}/deactivate`, { cookie: viewer, body: { reason: 'x' } }),
      params({ id: other }),
    );
    expect(write.status).toBe(403);
    expect(await errorCode(write)).toBe('VIEW_AS_READ_ONLY');
    const ownPassword = await postPassword(
      request('POST', '/api/v1/account/password', {
        cookie: viewer,
        body: { currentPassword: PASSWORD, password: 'x', passwordRepeat: 'x' },
      }),
    );
    expect(await errorCode(ownPassword)).toBe('VIEW_AS_READ_ONLY');
    // A second view answers with its own error.
    const second = await start({ targetUserId: other, reason: 'x' });
    expect(second.status).toBe(409);
    expect(await errorCode(second)).toBe('VIEW_AS_ALREADY_ACTIVE');

    const ended = await endView(request('POST', '/api/v1/admin/view-as/end', { cookie: viewer }));
    expect(ended.status).toBe(200);
    expect((await data<{ endReason: string }>(ended)).endReason).toBe('ENDED_BY_ADMIN');
    expect((await endView(request('POST', '/api/v1/admin/view-as/end', { cookie: viewer }))).status).toBe(404);

    // Afterwards the admin is back in their own portal, and the view is in the log.
    expect((await listUsers(request('GET', '/api/v1/admin/users', { cookie: viewer }))).status).toBe(200);
    const log = await viewLog(request('GET', '/api/v1/admin/view-as?limit=5', { cookie: viewer }));
    expect((await data<{ id: string }[]>(log)).some((entry) => entry.id === view.id)).toBe(true);
    expect((await viewLog(request('GET', '/api/v1/admin/view-as', { cookie: director }))).status).toBe(403);
  });

  it('signing out works during a view and ends it', async () => {
    const viewer = await cookieFor('SA');
    const started = await startView(
      request('POST', '/api/v1/admin/view-as', { cookie: viewer, body: { targetUserId: employee, reason: 'Sign-out' } }),
    );
    expect(started.status).toBe(201);
    const out = await logout(request('POST', '/api/v1/auth/logout', { cookie: viewer, body: {} }));
    expect(out.status).toBeLessThan(300);
    expect((await getSession(request('GET', '/api/v1/auth/session', { cookie: viewer }))).status).toBe(401);
  });
});

// Review 02, decision 3 (rule V-11): nothing pressed on a screen that shows a view ever acts. A
// changing request whose view has run out, or has ended meanwhile, is refused with VIEW_AS_ENDED.
describe('a button pressed after the view has ended (V-11)', () => {
  async function adminInView() {
    const user = await createUserWithPassword(PASSWORD);
    await assignRole(user.id, 'SA');
    const signIn = await passwordSignIn(request('POST', '/api/v1/auth/password', { body: { email: user.email, password: PASSWORD } }));
    const cookie = signIn.headers
      .getSetCookie()
      .map((c) => c.split(';')[0])
      .join('; ');
    const started = await startView(request('POST', '/api/v1/admin/view-as', { cookie, body: { targetUserId: employee, reason: 'V-11' } }));
    expect(started.status).toBe(201);
    return { id: user.id, cookie, viewId: (await data<{ id: string }>(started)).id };
  }
  /** "Deactivate" for a throwaway account, as a page in the given view would send it. */
  async function deactivateAs(cookie: string, viewId?: string) {
    const victim = await createUser();
    await assignRole(victim, 'EMP', unitA);
    const response = await deactivate(
      new Request(`${ORIGIN}/api/v1/admin/users/${victim}/deactivate`, {
        method: 'POST',
        headers: { origin: ORIGIN, 'content-type': 'application/json', cookie, ...(viewId ? { 'x-view-as': viewId } : {}) },
        body: JSON.stringify({ reason: 'V-11' }),
      }),
      params({ id: victim }),
    );
    const status = (await system((tx) => tx.user.findUniqueOrThrow({ where: { id: victim }, select: { status: true } }))).status;
    return { http: response.status, code: response.ok ? null : await errorCode(response), status };
  }

  it('the first changing request after the time limit is refused and changes nothing', async () => {
    const admin2 = await adminInView();
    await system((tx) =>
      tx.viewAsSession.updateMany({ where: { id: admin2.viewId }, data: { startedAt: new Date(Date.now() - 61 * 60_000) } }),
    );
    expect(await deactivateAs(admin2.cookie, admin2.viewId)).toEqual({ http: 409, code: 'VIEW_AS_ENDED', status: 'ACTIVE' });
  });

  it('the same without the page naming its view: the request that finds the view run out is refused', async () => {
    const admin2 = await adminInView();
    await system((tx) =>
      tx.viewAsSession.updateMany({ where: { id: admin2.viewId }, data: { startedAt: new Date(Date.now() - 61 * 60_000) } }),
    );
    expect(await deactivateAs(admin2.cookie)).toEqual({ http: 409, code: 'VIEW_AS_ENDED', status: 'ACTIVE' });
  });

  it('a page that still shows a view which was ended elsewhere cannot change anything; the admin’s own pages can', async () => {
    const admin2 = await adminInView();
    const ended = await endView(request('POST', '/api/v1/admin/view-as/end', { cookie: admin2.cookie, body: {} }));
    expect(ended.status).toBe(200);
    // The stale page of the view:
    expect(await deactivateAs(admin2.cookie, admin2.viewId)).toEqual({ http: 409, code: 'VIEW_AS_ENDED', status: 'ACTIVE' });
    // A page loaded after the view ended names no view and acts as the admin.
    expect(await deactivateAs(admin2.cookie)).toMatchObject({ http: 200, status: 'DEACTIVATED' });
  });

  it('during a running view the answer stays "read only"', async () => {
    const admin2 = await adminInView();
    expect(await deactivateAs(admin2.cookie, admin2.viewId)).toEqual({ http: 403, code: 'VIEW_AS_READ_ONLY', status: 'ACTIVE' });
  });
});
