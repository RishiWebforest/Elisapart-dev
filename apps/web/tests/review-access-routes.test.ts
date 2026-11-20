// Review of 20 Nov 2026, access module over HTTP: every access route refuses an employee, the
// boundaries of the request schemas, another hotel's people answer 404, ids that belong to another
// person, retries, and the review findings that are visible at the API (AC1, AC2, PN5).
// A test marked `it.fails` asserts the correct behaviour and fails today because of the defect
// named in the KNOWN-ISSUE line above it. Rules: packages/core/src/modules/access/CLAUDE.md.
import { disconnectDb, newId } from '@elisapart/core';
import { stopSenderBoss } from '@elisapart/core/jobs';
import { assignRole, createUnit, createUser, createUserWithPassword, system } from '@elisapart/core/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PUT as putGroupManager } from '../app/api/v1/admin/group-structure/group-managers/[id]/route';
import { PUT as putHotelDirector } from '../app/api/v1/admin/group-structure/hotel-directors/[id]/route';
import { GET as getGroupStructure } from '../app/api/v1/admin/group-structure/route';
import { GET as listPermissions } from '../app/api/v1/admin/permissions/route';
import { POST as deactivateRole } from '../app/api/v1/admin/roles/[id]/deactivate/route';
import { PUT as putRolePermissions } from '../app/api/v1/admin/roles/[id]/permissions/route';
import { POST as reactivateRole } from '../app/api/v1/admin/roles/[id]/reactivate/route';
import { GET as getRole, PUT as putRole } from '../app/api/v1/admin/roles/[id]/route';
import { GET as listRoles } from '../app/api/v1/admin/roles/route';
import { POST as endGrant } from '../app/api/v1/admin/support-grants/[id]/end/route';
import { PUT as putGrant } from '../app/api/v1/admin/support-grants/[id]/route';
import { GET as listGrants } from '../app/api/v1/admin/support-grants/route';
import { POST as changeProfile } from '../app/api/v1/admin/users/[id]/change-profile/route';
import { POST as deactivate } from '../app/api/v1/admin/users/[id]/deactivate/route';
import { PUT as putFieldVisibility } from '../app/api/v1/admin/users/[id]/field-visibility/[fieldKey]/route';
import { POST as invite } from '../app/api/v1/admin/users/[id]/invitation/route';
import { POST as revoke } from '../app/api/v1/admin/users/[id]/overrides/[oid]/revoke/route';
import { PUT as putOverride } from '../app/api/v1/admin/users/[id]/overrides/[oid]/route';
import { POST as resetLink } from '../app/api/v1/admin/users/[id]/password-reset/route';
import { POST as reactivate } from '../app/api/v1/admin/users/[id]/reactivate/route';
import { POST as restore } from '../app/api/v1/admin/users/[id]/restore-default-profile/route';
import { GET as getRights } from '../app/api/v1/admin/users/[id]/rights/route';
import { POST as endAssignment } from '../app/api/v1/admin/users/[id]/role-assignments/[aid]/end/route';
import { PUT as putAssignment } from '../app/api/v1/admin/users/[id]/role-assignments/[aid]/route';
import { POST as endAllSessions } from '../app/api/v1/admin/users/[id]/sessions/end-all/route';
import { GET as getSessions } from '../app/api/v1/admin/users/[id]/sessions/route';
import { GET as getUser, PATCH as patchUser, PUT as putUser } from '../app/api/v1/admin/users/[id]/route';
import { GET as listUsers } from '../app/api/v1/admin/users/route';
import { POST as passwordSignIn } from '../app/api/v1/auth/password/route';

const ORIGIN = 'http://localhost:3000';
const PASSWORD = 'correct horse battery';
const DAY = 86_400_000;
let unitA: string;
let unitB: string;
let admin: string;
let employeeCookie: string;
let managerCookie: string;
let ownerManagerCookie: string;
let employeeA: string;
let employeeB: string;
let superAdminId: string;
const roles = new Map<string, string>();
const role = (key: string) => roles.get(key) ?? '';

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

async function give(userId: string, key: string, scope: { unitId: string } | 'GROUP_WIDE', sensitive = false) {
  await system((tx) =>
    tx.permissionOverride.create({
      data: {
        id: newId(),
        userId,
        permissionKey: key,
        effect: 'GRANT',
        recordScope: 'ALL',
        scopeType: scope === 'GROUP_WIDE' ? 'GROUP_WIDE' : 'UNIT',
        scopeUnitId: scope === 'GROUP_WIDE' ? null : scope.unitId,
        reason: 'review test',
        validTo: sensitive ? new Date(Date.now() + 30 * DAY) : null,
        grantedById: userId,
      },
    }),
  );
}

async function signIn(prepare: (id: string) => Promise<void>) {
  const user = await createUserWithPassword(PASSWORD);
  await prepare(user.id);
  const response = await passwordSignIn(request('POST', '/api/v1/auth/password', { body: { email: user.email, password: PASSWORD } }));
  return {
    id: user.id,
    cookie: response.headers
      .getSetCookie()
      .map((c) => c.split(';')[0])
      .join('; '),
  };
}

/** User and rights management in one hotel, by individual rights (a hotel director has neither). */
async function asHotelManager(id: string, unitId: string) {
  await assignRole(id, 'EMP', unitId);
  await give(id, 'admin.users_view', { unitId });
  await give(id, 'admin.users_manage', { unitId }, true);
  await give(id, 'admin.rights_manage', { unitId }, true);
  await give(id, 'admin.sessions_manage', { unitId });
}

const params = <T extends Record<string, string>>(value: T) => ({ params: Promise.resolve(value) });
const errorCode = async (response: Response) =>
  ((await response.json()) as { error?: { code: string } }).error?.code ?? `status ${response.status}`;
const data = async <T>(response: Response) => ((await response.json()) as { data: T }).data;
const inDays = (days: number) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Berlin' }).format(new Date(Date.now() + days * DAY));

beforeAll(async () => {
  unitA = await createUnit('RWA');
  unitB = await createUnit('RWB');
  for (const r of await system((tx) => tx.role.findMany({ select: { id: true, key: true } }))) roles.set(r.key, r.id);
  const sa = await signIn((id) => assignRole(id, 'SA'));
  admin = sa.cookie;
  superAdminId = sa.id;
  employeeCookie = (await signIn((id) => assignRole(id, 'EMP', unitA))).cookie;
  managerCookie = (await signIn((id) => asHotelManager(id, unitA))).cookie;
  ownerManagerCookie = (
    await signIn(async (id) => {
      await asHotelManager(id, unitA);
      await assignRole(id, 'OWN');
    })
  ).cookie;
  employeeA = await createUser();
  await assignRole(employeeA, 'EMP', unitA);
  employeeB = await createUser();
  await assignRole(employeeB, 'EMP', unitB);
});

afterAll(async () => {
  await stopSenderBoss();
  await disconnectDb();
});

describe('an employee is refused on every access route', () => {
  it('answers 403 everywhere', async () => {
    const c = employeeCookie;
    const id = employeeB;
    const any = newId();
    const calls: [string, () => Promise<Response>][] = [
      ['GET users', () => listUsers(request('GET', '/api/v1/admin/users', { cookie: c }))],
      ['GET user', () => getUser(request('GET', `/api/v1/admin/users/${id}`, { cookie: c }), params({ id }))],
      [
        'PUT user',
        () =>
          putUser(
            request('PUT', `/api/v1/admin/users/${any}`, {
              cookie: c,
              body: { kind: 'INTERNAL', email: `e-${any}@example.test`, firstName: 'A', lastName: 'B' },
            }),
            params({ id: any }),
          ),
      ],
      [
        'PATCH user',
        () => patchUser(request('PATCH', `/api/v1/admin/users/${id}`, { cookie: c, body: { version: 1, firstName: 'X' } }), params({ id })),
      ],
      [
        'deactivate',
        () => deactivate(request('POST', `/api/v1/admin/users/${id}/deactivate`, { cookie: c, body: { reason: 'x' } }), params({ id })),
      ],
      [
        'reactivate',
        () => reactivate(request('POST', `/api/v1/admin/users/${id}/reactivate`, { cookie: c, body: { reason: 'x' } }), params({ id })),
      ],
      ['invitation', () => invite(request('POST', `/api/v1/admin/users/${id}/invitation`, { cookie: c }), params({ id }))],
      ['password-reset', () => resetLink(request('POST', `/api/v1/admin/users/${id}/password-reset`, { cookie: c }), params({ id }))],
      ['rights', () => getRights(request('GET', `/api/v1/admin/users/${id}/rights`, { cookie: c }), params({ id }))],
      ['sessions', () => getSessions(request('GET', `/api/v1/admin/users/${id}/sessions`, { cookie: c }), params({ id }))],
      ['end-all', () => endAllSessions(request('POST', `/api/v1/admin/users/${id}/sessions/end-all`, { cookie: c }), params({ id }))],
      [
        'PUT role-assignment',
        () =>
          putAssignment(
            request('PUT', `/api/v1/admin/users/${id}/role-assignments/${any}`, {
              cookie: c,
              body: { roleId: role('EMP'), scopeType: 'UNIT', scopeUnitId: unitA },
            }),
            params({ id, aid: any }),
          ),
      ],
      [
        'end role-assignment',
        () =>
          endAssignment(request('POST', `/api/v1/admin/users/${id}/role-assignments/${any}/end`, { cookie: c }), params({ id, aid: any })),
      ],
      [
        'change-profile',
        () =>
          changeProfile(
            request('POST', `/api/v1/admin/users/${id}/change-profile`, { cookie: c, body: { fromAssignmentId: any, roleId: role('DH') } }),
            params({ id }),
          ),
      ],
      [
        'PUT override',
        () =>
          putOverride(
            request('PUT', `/api/v1/admin/users/${id}/overrides/${any}`, {
              cookie: c,
              body: { permissionKey: 'roster.view_draft', effect: 'GRANT', scopeType: 'UNIT', scopeUnitId: unitA },
            }),
            params({ id, oid: any }),
          ),
      ],
      [
        'revoke override',
        () => revoke(request('POST', `/api/v1/admin/users/${id}/overrides/${any}/revoke`, { cookie: c }), params({ id, oid: any })),
      ],
      [
        'restore',
        () =>
          restore(
            request('POST', `/api/v1/admin/users/${id}/restore-default-profile`, { cookie: c, body: { reason: 'x' } }),
            params({ id }),
          ),
      ],
      [
        'field-visibility',
        () =>
          putFieldVisibility(
            request('PUT', `/api/v1/admin/users/${id}/field-visibility/hr.employee.bank`, {
              cookie: c,
              body: { visible: false, unitId: unitA },
            }),
            params({ id, fieldKey: 'hr.employee.bank' }),
          ),
      ],
      ['permissions', () => listPermissions(request('GET', '/api/v1/admin/permissions', { cookie: c }))],
      ['GET roles', () => listRoles(request('GET', '/api/v1/admin/roles', { cookie: c }))],
      ['GET role', () => getRole(request('GET', `/api/v1/admin/roles/${role('LA')}`, { cookie: c }), params({ id: role('LA') }))],
      [
        'PUT role',
        () =>
          putRole(
            request('PUT', `/api/v1/admin/roles/${any}`, {
              cookie: c,
              body: { name: 'X', basedOnRoleId: role('AST'), permissionKeys: [] },
            }),
            params({ id: any }),
          ),
      ],
      [
        'PUT role permissions',
        () =>
          putRolePermissions(
            request('PUT', `/api/v1/admin/roles/${role('GROUP_MANAGER')}/permissions`, {
              cookie: c,
              body: { version: 1, permissionKeys: [] },
            }),
            params({ id: role('GROUP_MANAGER') }),
          ),
      ],
      [
        'deactivate role',
        () =>
          deactivateRole(
            request('POST', `/api/v1/admin/roles/${role('GROUP_MANAGER')}/deactivate`, { cookie: c }),
            params({ id: role('GROUP_MANAGER') }),
          ),
      ],
      [
        'reactivate role',
        () =>
          reactivateRole(
            request('POST', `/api/v1/admin/roles/${role('GROUP_MANAGER')}/reactivate`, { cookie: c }),
            params({ id: role('GROUP_MANAGER') }),
          ),
      ],
      ['group structure', () => getGroupStructure(request('GET', '/api/v1/admin/group-structure', { cookie: c }))],
      [
        'group manager',
        () =>
          putGroupManager(
            request('PUT', `/api/v1/admin/group-structure/group-managers/${id}`, {
              cookie: c,
              body: { allHotels: false, unitIds: [unitA] },
            }),
            params({ id }),
          ),
      ],
      [
        'hotel director',
        () =>
          putHotelDirector(
            request('PUT', `/api/v1/admin/group-structure/hotel-directors/${unitA}`, { cookie: c, body: { userId: id, acting: false } }),
            params({ id: unitA }),
          ),
      ],
      ['support grants', () => listGrants(request('GET', '/api/v1/admin/support-grants', { cookie: c }))],
      [
        'PUT support grant',
        () =>
          putGrant(
            request('PUT', `/api/v1/admin/support-grants/${any}`, {
              cookie: c,
              body: {
                supportUserId: id,
                unitId: unitA,
                areas: ['roster-time'],
                endsAt: new Date(Date.now() + 3_600_000).toISOString(),
                reason: 'x',
              },
            }),
            params({ id: any }),
          ),
      ],
      ['end support grant', () => endGrant(request('POST', `/api/v1/admin/support-grants/${any}/end`, { cookie: c }), params({ id: any }))],
    ];
    const statuses: Record<string, number> = {};
    for (const [name, call] of calls) statuses[name] = (await call()).status;
    expect(statuses).toEqual(Object.fromEntries(calls.map(([name]) => [name, 403])));
  });
});

describe('request boundaries', () => {
  const put = (body: Record<string, unknown>, id = newId()) =>
    putUser(request('PUT', `/api/v1/admin/users/${id}`, { cookie: admin, body }), params({ id }));
  const base = (id: string) => ({ kind: 'INTERNAL', email: `b-${id}@example.test`, firstName: 'Anna', lastName: 'Berg' });

  it('e-mail addresses and names', async () => {
    const id = newId();
    expect((await put({ ...base(id), email: 'no-at-sign' })).status).toBe(400);
    expect((await put({ ...base(id), email: 'two words@example.test' })).status).toBe(400);
    expect((await put({ ...base(id), email: `${'a'.repeat(250)}@example.test` })).status).toBe(400);
    expect((await put({ ...base(id), firstName: '' })).status).toBe(400);
    expect((await put({ ...base(id), firstName: '    ' })).status).toBe(400);
    expect((await put({ ...base(id), lastName: 'x'.repeat(81) })).status).toBe(400);
    expect((await put({ ...base(id), organisationName: 'x'.repeat(121) })).status).toBe(400);
    expect((await put({ ...base(id), locale: 'fr' })).status).toBe(400);
    const ok = await put({ ...base(id), email: `  Mixed-${id}@Example.TEST `, lastName: 'y'.repeat(80) }, id);
    expect(ok.status).toBe(201);
    expect((await data<{ email: string }>(ok)).email).toBe(`mixed-${id}@example.test`);
    // The same address in other case: taken.
    expect(await errorCode(await put({ ...base(id), email: `MIXED-${id}@example.test` }))).toBe('EMAIL_TAKEN');
  });

  it('reasons, versions and dates', async () => {
    const person = await createUser();
    await assignRole(person, 'EMP', unitA);
    const off = (reason: string) =>
      deactivate(request('POST', `/api/v1/admin/users/${person}/deactivate`, { cookie: admin, body: { reason } }), params({ id: person }));
    expect((await off('   ')).status).toBe(400);
    expect((await off('r'.repeat(501))).status).toBe(400);
    expect((await off('r'.repeat(500))).status).toBe(200);
    expect(
      (
        await patchUser(
          request('PATCH', `/api/v1/admin/users/${person}`, { cookie: admin, body: { version: 0, firstName: 'X' } }),
          params({ id: person }),
        )
      ).status,
    ).toBe(400);
    const oid = newId();
    const override = (body: Record<string, unknown>, o = newId()) =>
      putOverride(request('PUT', `/api/v1/admin/users/${person}/overrides/${o}`, { cookie: admin, body }), params({ id: person, oid: o }));
    const right = { permissionKey: 'roster.view_draft', effect: 'GRANT', scopeType: 'UNIT', scopeUnitId: unitA };
    expect(await errorCode(await override({ ...right, validFrom: inDays(5), validTo: inDays(2) }))).toBe('VALIDATION_ERROR');
    expect(await errorCode(await override({ ...right, validFrom: inDays(-1) }))).toBe('VALIDATION_ERROR');
    expect((await override({ ...right, validFrom: '2026-02-30' })).status).toBe(400);
    expect((await override({ ...right, validTo: '20.11.2026' })).status).toBe(400);
    expect((await override({ ...right, reason: 'r'.repeat(501) })).status).toBe(400);
    expect(await errorCode(await override({ ...right, permissionKey: 'roster.does_not_exist' }))).toBe('VALIDATION_ERROR');
    expect(await errorCode(await override({ ...right, recordScope: 'SUMMARY', permissionKey: 'roster.publish' }))).toBe('VALIDATION_ERROR');
    expect((await override({ ...right, scopeType: 'UNIT_GROUP' })).status).toBe(400);
    expect((await override({ ...right, validFrom: inDays(0), validTo: inDays(0) }, oid)).status).toBe(201);
    // An unknown role, and a hotel id that does not exist.
    const assign = (body: Record<string, unknown>) => {
      const aid = newId();
      return putAssignment(
        request('PUT', `/api/v1/admin/users/${person}/role-assignments/${aid}`, { cookie: admin, body }),
        params({ id: person, aid }),
      );
    };
    expect(await errorCode(await assign({ roleId: newId(), scopeType: 'UNIT', scopeUnitId: unitA }))).toBe('VALIDATION_ERROR');
    const unknownUnit = await assign({ roleId: role('DH'), scopeType: 'UNIT', scopeUnitId: newId() });
    // Recorded for the report: the status and code an unknown hotel gets.
    expect([400, 403, 404]).toContain(unknownUnit.status);
  });

  it('pages, limits and filters of the user list', async () => {
    const list = (query: string) => listUsers(request('GET', `/api/v1/admin/users?${query}`, { cookie: admin }));
    expect((await list('limit=0')).status).toBe(400);
    expect((await list('limit=101')).status).toBe(400);
    expect((await list('limit=abc')).status).toBe(400);
    expect((await list('page=0')).status).toBe(400);
    expect((await list('filter=EVERYONE')).status).toBe(400);
    expect((await list('roleId=LA')).status).toBe(400);
    expect((await list(`q=${'q'.repeat(101)}`)).status).toBe(400);
    const beyond = await list('page=10000&limit=100');
    expect(beyond.status).toBe(200);
    const body = (await beyond.json()) as { data: { accounts: unknown[] }; meta: { pagination: { page: number; total: number } } };
    expect(body.data.accounts).toEqual([]);
    expect(body.meta.pagination.page).toBe(10000);
    expect(body.meta.pagination.total).toBeGreaterThan(0);
    const external = await data<{ accounts: { kind: string }[] }>(await list('filter=EXTERNAL&limit=100'));
    expect(external.accounts.every((a) => a.kind !== 'INTERNAL')).toBe(true);
  });
});

describe("another hotel's people and other people's ids", () => {
  it('every read and write on a hotel B person answers 404 to the hotel A manager', async () => {
    const c = managerCookie;
    const id = employeeB;
    const assignment = await system((tx) => tx.roleAssignment.findFirstOrThrow({ where: { userId: id } }));
    const any = newId();
    const calls: [string, () => Promise<Response>][] = [
      ['GET user', () => getUser(request('GET', `/api/v1/admin/users/${id}`, { cookie: c }), params({ id }))],
      ['rights', () => getRights(request('GET', `/api/v1/admin/users/${id}/rights`, { cookie: c }), params({ id }))],
      ['sessions', () => getSessions(request('GET', `/api/v1/admin/users/${id}/sessions`, { cookie: c }), params({ id }))],
      [
        'PATCH user',
        () => patchUser(request('PATCH', `/api/v1/admin/users/${id}`, { cookie: c, body: { version: 1, firstName: 'X' } }), params({ id })),
      ],
      [
        'deactivate',
        () => deactivate(request('POST', `/api/v1/admin/users/${id}/deactivate`, { cookie: c, body: { reason: 'x' } }), params({ id })),
      ],
      [
        'reactivate',
        () => reactivate(request('POST', `/api/v1/admin/users/${id}/reactivate`, { cookie: c, body: { reason: 'x' } }), params({ id })),
      ],
      ['invitation', () => invite(request('POST', `/api/v1/admin/users/${id}/invitation`, { cookie: c }), params({ id }))],
      ['password-reset', () => resetLink(request('POST', `/api/v1/admin/users/${id}/password-reset`, { cookie: c }), params({ id }))],
      ['end-all', () => endAllSessions(request('POST', `/api/v1/admin/users/${id}/sessions/end-all`, { cookie: c }), params({ id }))],
      [
        'PUT role-assignment',
        () =>
          putAssignment(
            request('PUT', `/api/v1/admin/users/${id}/role-assignments/${any}`, {
              cookie: c,
              body: { roleId: role('EMP'), scopeType: 'UNIT', scopeUnitId: unitA },
            }),
            params({ id, aid: any }),
          ),
      ],
      [
        'end role-assignment',
        () =>
          endAssignment(
            request('POST', `/api/v1/admin/users/${id}/role-assignments/${assignment.id}/end`, { cookie: c }),
            params({ id, aid: assignment.id }),
          ),
      ],
      [
        'PUT override',
        () =>
          putOverride(
            request('PUT', `/api/v1/admin/users/${id}/overrides/${any}`, {
              cookie: c,
              body: { permissionKey: 'roster.view_draft', effect: 'GRANT', scopeType: 'UNIT', scopeUnitId: unitA },
            }),
            params({ id, oid: any }),
          ),
      ],
      [
        'change-profile',
        () =>
          changeProfile(
            request('POST', `/api/v1/admin/users/${id}/change-profile`, {
              cookie: c,
              body: { fromAssignmentId: assignment.id, roleId: role('DH') },
            }),
            params({ id }),
          ),
      ],
      [
        'restore',
        () =>
          restore(
            request('POST', `/api/v1/admin/users/${id}/restore-default-profile`, { cookie: c, body: { reason: 'x' } }),
            params({ id }),
          ),
      ],
      [
        'field-visibility',
        () =>
          putFieldVisibility(
            request('PUT', `/api/v1/admin/users/${id}/field-visibility/hr.employee.bank`, {
              cookie: c,
              body: { visible: false, unitId: unitA },
            }),
            params({ id, fieldKey: 'hr.employee.bank' }),
          ),
      ],
      [
        'group manager',
        () =>
          putGroupManager(
            request('PUT', `/api/v1/admin/group-structure/group-managers/${id}`, {
              cookie: c,
              body: { allHotels: false, unitIds: [unitA] },
            }),
            params({ id }),
          ),
      ],
      [
        'hotel director of hotel B',
        () =>
          putHotelDirector(
            request('PUT', `/api/v1/admin/group-structure/hotel-directors/${unitB}`, {
              cookie: c,
              body: { userId: employeeA, acting: false },
            }),
            params({ id: unitB }),
          ),
      ],
    ];
    const statuses: Record<string, number> = {};
    for (const [name, call] of calls) statuses[name] = (await call()).status;
    expect(statuses).toEqual(Object.fromEntries(calls.map(([name]) => [name, 404])));
  });

  it('an assignment or right id of another person than the one in the address answers 404', async () => {
    const first = await createUser();
    const second = await createUser();
    await assignRole(first, 'EMP', unitA);
    await assignRole(second, 'EMP', unitA);
    const aid = newId();
    expect(
      (
        await putAssignment(
          request('PUT', `/api/v1/admin/users/${first}/role-assignments/${aid}`, {
            cookie: admin,
            body: { roleId: role('DH'), scopeType: 'UNIT', scopeUnitId: unitA },
          }),
          params({ id: first, aid }),
        )
      ).status,
    ).toBe(201);
    const oid = newId();
    expect(
      (
        await putOverride(
          request('PUT', `/api/v1/admin/users/${first}/overrides/${oid}`, {
            cookie: admin,
            body: { permissionKey: 'roster.view_draft', effect: 'GRANT', scopeType: 'UNIT', scopeUnitId: unitA },
          }),
          params({ id: first, oid }),
        )
      ).status,
    ).toBe(201);
    expect(
      (
        await endAssignment(
          request('POST', `/api/v1/admin/users/${second}/role-assignments/${aid}/end`, { cookie: admin }),
          params({ id: second, aid }),
        )
      ).status,
    ).toBe(404);
    expect(
      (
        await revoke(
          request('POST', `/api/v1/admin/users/${second}/overrides/${oid}/revoke`, { cookie: admin }),
          params({ id: second, oid }),
        )
      ).status,
    ).toBe(404);
    expect(
      (
        await putAssignment(
          request('PUT', `/api/v1/admin/users/${second}/role-assignments/${aid}`, {
            cookie: admin,
            body: { roleId: role('DH'), scopeType: 'UNIT', scopeUnitId: unitA },
          }),
          params({ id: second, aid }),
        )
      ).status,
    ).toBe(404);
    expect(
      (
        await changeProfile(
          request('POST', `/api/v1/admin/users/${second}/change-profile`, {
            cookie: admin,
            body: { fromAssignmentId: aid, roleId: role('AST') },
          }),
          params({ id: second }),
        )
      ).status,
    ).toBe(404);
  });
});

describe('retries and duplicates', () => {
  it('PUT create twice with the same id returns the account; a different body with the same id changes nothing', async () => {
    const id = newId();
    const body = { kind: 'INTERNAL', email: `retry-${id}@example.test`, firstName: 'Re', lastName: 'Try' };
    const first = await putUser(request('PUT', `/api/v1/admin/users/${id}`, { cookie: admin, body }), params({ id }));
    const second = await putUser(request('PUT', `/api/v1/admin/users/${id}`, { cookie: admin, body }), params({ id }));
    expect([first.status, second.status]).toEqual([201, 201]);
    const other = await putUser(
      request('PUT', `/api/v1/admin/users/${id}`, {
        cookie: admin,
        body: { ...body, email: `other-${id}@example.test`, lastName: 'Anders' },
      }),
      params({ id }),
    );
    // Recorded: the retry answers with the stored account, the new body is ignored.
    expect(await data<{ email: string; lastName: string }>(other)).toMatchObject({ email: `retry-${id}@example.test`, lastName: 'Try' });
  });

  it('the same role twice in one hotel is 409; a sensitive right without a reason is 422', async () => {
    const person = await createUser();
    await assignRole(person, 'EMP', unitA);
    const assign = () => {
      const aid = newId();
      return putAssignment(
        request('PUT', `/api/v1/admin/users/${person}/role-assignments/${aid}`, {
          cookie: admin,
          body: { roleId: role('EMP'), scopeType: 'UNIT', scopeUnitId: unitA },
        }),
        params({ id: person, aid }),
      );
    };
    expect(await errorCode(await assign())).toBe('INVALID_STATE');
    const oid = newId();
    const sensitive = await putOverride(
      request('PUT', `/api/v1/admin/users/${person}/overrides/${oid}`, {
        cookie: admin,
        body: { permissionKey: 'hr.salary_view', effect: 'GRANT', scopeType: 'UNIT', scopeUnitId: unitA, validTo: inDays(3) },
      }),
      params({ id: person, oid }),
    );
    expect([sensitive.status, await errorCode(sensitive)]).toEqual([422, 'REASON_REQUIRED']);
  });

  it('roles over HTTP: a hotel manager may not create one; a sensitive right or a standard profile is refused', async () => {
    const id = newId();
    const body = { name: `HTTP ${id.slice(-6)}`, basedOnRoleId: role('AST'), permissionKeys: ['hr.salary_view'] };
    expect(
      await errorCode(await putRole(request('PUT', `/api/v1/admin/roles/${id}`, { cookie: managerCookie, body }), params({ id }))),
    ).toBe('PERMISSION_DENIED');
    expect(await errorCode(await putRole(request('PUT', `/api/v1/admin/roles/${id}`, { cookie: admin, body }), params({ id })))).toBe(
      'SENSITIVE_NOT_IN_ROLE',
    );
    expect(
      await errorCode(
        await putRolePermissions(
          request('PUT', `/api/v1/admin/roles/${role('EMP')}/permissions`, { cookie: admin, body: { version: 1, permissionKeys: [] } }),
          params({ id: role('EMP') }),
        ),
      ),
    ).toBe('STANDARD_ROLE_LOCKED');
  });

  it('support access over HTTP: non-support account, too long, end twice, unknown', async () => {
    const put = (body: Record<string, unknown>, id = newId()) =>
      putGrant(request('PUT', `/api/v1/admin/support-grants/${id}`, { cookie: admin, body }), params({ id }));
    const support = await createUser({ kind: 'SUPPORT' });
    const base = {
      supportUserId: support,
      unitId: unitA,
      areas: ['roster-time'],
      endsAt: new Date(Date.now() + 3_600_000).toISOString(),
      reason: 'Check',
    };
    expect(await errorCode(await put({ ...base, supportUserId: employeeA }))).toBe('ROLE_NOT_ALLOWED_FOR_ACCOUNT');
    expect(await errorCode(await put({ ...base, endsAt: new Date(Date.now() + 73 * 3_600_000).toISOString() }))).toBe(
      'SUPPORT_DURATION_TOO_LONG',
    );
    expect((await put({ ...base, endsAt: 'tomorrow' })).status).toBe(400);
    const id = newId();
    expect((await put(base, id)).status).toBe(201);
    expect((await endGrant(request('POST', `/api/v1/admin/support-grants/${id}/end`, { cookie: admin }), params({ id }))).status).toBe(200);
    expect(
      await errorCode(await endGrant(request('POST', `/api/v1/admin/support-grants/${id}/end`, { cookie: admin }), params({ id }))),
    ).toBe('INVALID_STATE');
    const unknown = newId();
    expect(
      (await endGrant(request('POST', `/api/v1/admin/support-grants/${unknown}/end`, { cookie: admin }), params({ id: unknown }))).status,
    ).toBe(404);
  });
});

describe('review findings at the API', () => {
  // KNOWN-ISSUE: a group-wide grant of any key makes a one-hotel user manager see every account (AC1)
  it.fails("AC1: a hotel A user manager who is also an owner group-wide cannot change a Super Admin's address", async () => {
    const { version } = await system((tx) => tx.user.findUniqueOrThrow({ where: { id: superAdminId } }));
    const response = await patchUser(
      request('PATCH', `/api/v1/admin/users/${superAdminId}`, {
        cookie: ownerManagerCookie,
        body: { version, email: `attacker-${newId()}@example.test` },
      }),
      params({ id: superAdminId }),
    );
    expect(response.status).toBe(404);
  });

  // KNOWN-ISSUE: a group-wide grant of any key makes a one-hotel user manager see every account (AC1)
  it.fails('AC1: the same person does not get the Super Admin in the user list', async () => {
    const list = await data<{ accounts: { id: string }[] }>(
      await listUsers(request('GET', '/api/v1/admin/users?limit=100', { cookie: ownerManagerCookie })),
    );
    expect(list.accounts.map((a) => a.id)).not.toContain(superAdminId);
  });

  // KNOWN-ISSUE: support role assignable as an ordinary role, without an end date (AC2)
  it.fails('AC2: PUT role-assignment of the support role to a support account is refused', async () => {
    const support = await createUser({ kind: 'SUPPORT' });
    const aid = newId();
    const response = await putAssignment(
      request('PUT', `/api/v1/admin/users/${support}/role-assignments/${aid}`, {
        cookie: admin,
        body: { roleId: role('SUP'), scopeType: 'UNIT', scopeUnitId: unitA },
      }),
      params({ id: support, aid }),
    );
    expect(response.status).toBeGreaterThanOrEqual(400);
  });

  // KNOWN-ISSUE: an owner's additional right needs a reason only on the screen (PN5)
  it.fails("PN5: an owner's additional right without a reason is refused with 422", async () => {
    const ownerAccount = await createUser({ kind: 'OWNER_INVESTOR' });
    await assignRole(ownerAccount, 'OWN');
    const oid = newId();
    const response = await putOverride(
      request('PUT', `/api/v1/admin/users/${ownerAccount}/overrides/${oid}`, {
        cookie: admin,
        body: { permissionKey: 'roster.view_draft', effect: 'GRANT', scopeType: 'UNIT', scopeUnitId: unitA, validTo: inDays(5) },
      }),
      params({ id: ownerAccount, oid }),
    );
    expect([response.status, await errorCode(response)]).toEqual([422, 'REASON_REQUIRED']);
  });
});
