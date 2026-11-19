// The user, rights and role routes of slice 1b-2: wiring, validation, rights and the identity check
// through the route wrapper. The rules themselves are tested in packages/core/tests/access.test.ts.
import { disconnectDb, newId } from '@elisapart/core';
import { stopSenderBoss } from '@elisapart/core/jobs';
import { assignRole, createUnit, createUser, createUserWithPassword, system } from '@elisapart/core/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { GET as listPermissions } from '../app/api/v1/admin/permissions/route';
import { POST as deactivateRole } from '../app/api/v1/admin/roles/[id]/deactivate/route';
import { PUT as putRolePermissions } from '../app/api/v1/admin/roles/[id]/permissions/route';
import { GET as getRole, PUT as putRole } from '../app/api/v1/admin/roles/[id]/route';
import { GET as listRoles } from '../app/api/v1/admin/roles/route';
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
import { GET as getUser, PATCH as patchUser, PUT as putUser } from '../app/api/v1/admin/users/[id]/route';
import { GET as listUsers } from '../app/api/v1/admin/users/route';
import { POST as passwordSignIn } from '../app/api/v1/auth/password/route';
import { POST as stepUp } from '../app/api/v1/auth/step-up/password/route';

const ORIGIN = 'http://localhost:3000';
const PASSWORD = 'correct horse battery';
let unitA: string;
let admin: string;
let director: string;
let employee: string;
const roles = new Map<string, string>();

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
const inDays = (days: number) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Berlin' }).format(new Date(Date.now() + days * 86_400_000));
const role = (key: string) => roles.get(key) ?? '';

beforeAll(async () => {
  unitA = await createUnit('HAA');
  admin = await cookieFor('SA');
  director = await cookieFor('LA', unitA);
  employee = await createUser();
  await assignRole(employee, 'EMP', unitA);
  for (const r of await system((tx) => tx.role.findMany({ select: { id: true, key: true } }))) roles.set(r.key, r.id);
});
afterAll(async () => {
  await stopSenderBoss();
  await disconnectDb();
});

describe('account routes', () => {
  it('lists, creates, reads and corrects an account', async () => {
    const list = await listUsers(request('GET', `/api/v1/admin/users?unitId=${unitA}&roleId=${role('EMP')}&limit=5`, { cookie: admin }));
    expect(list.status).toBe(200);
    const listed = (await list.json()) as { data: { accounts: { id: string }[] }; meta: { pagination: { limit: number; total: number } } };
    expect(listed.meta.pagination.limit).toBe(5);
    expect(listed.data.accounts.map((a) => a.id)).toContain(employee);

    const id = newId();
    const body = {
      kind: 'INTERNAL',
      email: `Route-${id}@Example.test`,
      firstName: 'Ayşe',
      lastName: 'Demir',
      assignments: [{ id: newId(), roleId: role('DH'), scopeType: 'UNIT', scopeUnitId: unitA }],
    };
    const created = await putUser(request('PUT', `/api/v1/admin/users/${id}`, { cookie: admin, body }), params({ id }));
    expect(created.status).toBe(201);
    const account = await data<{ email: string; status: string; version: number; roles: { roleKey: string }[] }>(created);
    expect(account).toMatchObject({ email: `route-${id}@example.test`, status: 'INVITED' });
    expect(account.roles.map((r) => r.roleKey)).toEqual(['DH']);

    const read = await getUser(request('GET', `/api/v1/admin/users/${id}`, { cookie: admin }), params({ id }));
    expect((await data<{ displayName: string }>(read)).displayName).toBe('Ayşe Demir');
    const patched = await patchUser(
      request('PATCH', `/api/v1/admin/users/${id}`, { cookie: admin, body: { version: account.version, lastName: 'Demir-Kaya' } }),
      params({ id }),
    );
    expect((await data<{ displayName: string }>(patched)).displayName).toBe('Ayşe Demir-Kaya');

    // A second invitation right away is refused; the account can be deactivated and brought back.
    expect(await errorCode(await invite(request('POST', `/api/v1/admin/users/${id}/invitation`, { cookie: admin }), params({ id })))).toBe(
      'RESEND_TOO_SOON',
    );
    expect(
      await errorCode(await resetLink(request('POST', `/api/v1/admin/users/${id}/password-reset`, { cookie: admin }), params({ id }))),
    ).toBe('INVALID_STATE');
    const off = await deactivate(
      request('POST', `/api/v1/admin/users/${id}/deactivate`, { cookie: admin, body: { reason: 'Test' } }),
      params({ id }),
    );
    expect((await data<{ status: string }>(off)).status).toBe('DEACTIVATED');
    const on = await reactivate(
      request('POST', `/api/v1/admin/users/${id}/reactivate`, { cookie: admin, body: { reason: 'Test' } }),
      params({ id }),
    );
    expect((await data<{ status: string }>(on)).status).toBe('INVITED');
  });

  it('refuses a malformed address, kind or reason before reaching core', async () => {
    const id = newId();
    const put = (body: unknown) => putUser(request('PUT', `/api/v1/admin/users/${id}`, { cookie: admin, body }), params({ id }));
    expect((await put({ kind: 'INTERNAL', email: 'not-an-address', firstName: 'A', lastName: 'B' })).status).toBe(400);
    expect((await put({ kind: 'SYSTEM', email: 'a@example.test', firstName: 'A', lastName: 'B' })).status).toBe(400);
    expect((await put({ kind: 'INTERNAL', firstName: 'A', lastName: 'B' })).status).toBe(400);
    const noReason = await deactivate(
      request('POST', `/api/v1/admin/users/${employee}/deactivate`, { cookie: admin, body: { reason: '' } }),
      params({ id: employee }),
    );
    expect(noReason.status).toBe(400);
  });

  it('a hotel director has no user list, no roles list and cannot create accounts', async () => {
    expect((await listUsers(request('GET', '/api/v1/admin/users', { cookie: director }))).status).toBe(403);
    expect((await listRoles(request('GET', '/api/v1/admin/roles', { cookie: director }))).status).toBe(403);
    expect((await listPermissions(request('GET', '/api/v1/admin/permissions', { cookie: director }))).status).toBe(403);
    const id = newId();
    const create = await putUser(
      request('PUT', `/api/v1/admin/users/${id}`, {
        cookie: director,
        body: { kind: 'INTERNAL', email: `d-${id}@example.test`, firstName: 'A', lastName: 'B' },
      }),
      params({ id }),
    );
    expect(await errorCode(create)).toBe('PERMISSION_DENIED');
    expect(
      (await getRights(request('GET', `/api/v1/admin/users/${employee}/rights`, { cookie: director }), params({ id: employee }))).status,
    ).toBe(403);
  });
});

describe('rights routes', () => {
  it('reads the rights of a person and the catalogue', async () => {
    const rights = await getRights(request('GET', `/api/v1/admin/users/${employee}/rights`, { cookie: admin }), params({ id: employee }));
    const view = await data<{ account: { id: string }; scopes: { rows: { rowKey: string }[] }[]; fields: { key: string }[] }>(rights);
    expect(view.account.id).toBe(employee);
    expect(view.scopes[0]?.rows.map((r) => r.rowKey)).toContain('tasks');
    expect(view.fields.map((f) => f.key)).toEqual(['hr.employee.salary', 'hr.employee.bank']);
    const catalogue = await data<{ key: string; level: string }[]>(
      await listPermissions(request('GET', '/api/v1/admin/permissions', { cookie: admin })),
    );
    expect(catalogue).toHaveLength(212);
    expect(catalogue.find((p) => p.key === 'roster.publish')?.level).toBe('APPROVE');
  });

  it('an ordinary right is granted and revoked; a sensitive one asks for the identity check first', async () => {
    const oid = newId();
    const path = `/api/v1/admin/users/${employee}/overrides/${oid}`;
    const ordinary = { permissionKey: 'roster.view_draft', effect: 'GRANT', scopeType: 'UNIT', scopeUnitId: unitA, validTo: inDays(5) };
    const granted = await putOverride(request('PUT', path, { cookie: admin, body: ordinary }), params({ id: employee, oid }));
    expect(granted.status).toBe(201);
    const revoked = await revoke(
      request('POST', `${path}/revoke`, { cookie: admin, body: { reason: 'Done' } }),
      params({ id: employee, oid }),
    );
    expect((await data<{ revokedAt: string | null }>(revoked)).revokedAt).not.toBeNull();

    const malformed = await putOverride(
      request('PUT', path, { cookie: admin, body: { ...ordinary, permissionKey: 'Roster Publish' } }),
      params({ id: employee, oid: newId() }),
    );
    expect(malformed.status).toBe(400);

    // The sign-in itself counts as a fresh check; a new session of the same admin after that time would not.
    const sensitive = {
      permissionKey: 'hr.salary_view',
      effect: 'GRANT',
      scopeType: 'UNIT',
      scopeUnitId: unitA,
      validTo: inDays(5),
      reason: 'Cover',
    };
    await system((tx) => tx.session.updateMany({ where: { endedAt: null }, data: { stepUpAt: null } }));
    const sid = newId();
    const refused = await putOverride(
      request('PUT', `/api/v1/admin/users/${employee}/overrides/${sid}`, { cookie: admin, body: sensitive }),
      params({ id: employee, oid: sid }),
    );
    expect(await errorCode(refused)).toBe('STEP_UP_REQUIRED');
    expect((await stepUp(request('POST', '/api/v1/auth/step-up/password', { cookie: admin, body: { password: PASSWORD } }))).status).toBe(
      200,
    );
    const allowed = await putOverride(
      request('PUT', `/api/v1/admin/users/${employee}/overrides/${sid}`, { cookie: admin, body: sensitive }),
      params({ id: employee, oid: sid }),
    );
    expect(allowed.status).toBe(201);

    const restored = await restore(
      request('POST', `/api/v1/admin/users/${employee}/restore-default-profile`, {
        cookie: admin,
        body: { reason: 'Back to the profile' },
      }),
      params({ id: employee }),
    );
    expect(await data<{ revoked: number }>(restored)).toEqual({ revoked: 1 });
  });

  it('assigns a role, changes the profile, ends it, and sets a field right', async () => {
    const person = await createUser();
    const aid = newId();
    const assigned = await putAssignment(
      request('PUT', `/api/v1/admin/users/${person}/role-assignments/${aid}`, {
        cookie: admin,
        body: { roleId: role('EMP'), scopeType: 'UNIT', scopeUnitId: unitA },
      }),
      params({ id: person, aid }),
    );
    expect(assigned.status).toBe(201);
    const changed = await changeProfile(
      request('POST', `/api/v1/admin/users/${person}/change-profile`, {
        cookie: admin,
        body: { fromAssignmentId: aid, roleId: role('DH') },
      }),
      params({ id: person }),
    );
    const { started } = await data<{ started: { id: string } }>(changed);
    const visible = await putFieldVisibility(
      request('PUT', `/api/v1/admin/users/${person}/field-visibility/hr.employee.bank`, {
        cookie: admin,
        body: { visible: true, unitId: unitA, validTo: inDays(3), reason: 'Bank change' },
      }),
      params({ id: person, fieldKey: 'hr.employee.bank' }),
    );
    expect(await data(visible)).toEqual({ fieldKey: 'hr.employee.bank', unitId: unitA, visible: true });
    const ended = await endAssignment(
      request('POST', `/api/v1/admin/users/${person}/role-assignments/${started.id}/end`, { cookie: admin, body: { reason: 'Test' } }),
      params({ id: person, aid: started.id }),
    );
    expect((await data<{ endedAt: string | null }>(ended)).endedAt).not.toBeNull();
    // A hotel director may not give roles.
    const denied = await putAssignment(
      request('PUT', `/api/v1/admin/users/${person}/role-assignments/${newId()}`, {
        cookie: director,
        body: { roleId: role('EMP'), scopeType: 'UNIT', scopeUnitId: unitA },
      }),
      params({ id: person, aid: newId() }),
    );
    expect(denied.status).toBe(403);
  });
});

describe('role routes', () => {
  it('lists roles, creates a custom one, changes and deactivates it', async () => {
    const list = await data<{ standard: unknown[]; custom: unknown[] }>(
      await listRoles(request('GET', '/api/v1/admin/roles', { cookie: admin })),
    );
    expect(list.standard).toHaveLength(9);
    const id = newId();
    const body = { name: `Route role ${id.slice(-6)}`, basedOnRoleId: role('AST'), permissionKeys: ['technology.ticket_view'] };
    const created = await putRole(request('PUT', `/api/v1/admin/roles/${id}`, { cookie: admin, body }), params({ id }));
    expect(created.status).toBe(201);
    const { version } = await data<{ version: number }>(created);

    const sensitive = await putRolePermissions(
      request('PUT', `/api/v1/admin/roles/${id}/permissions`, { cookie: admin, body: { version, permissionKeys: ['hr.bank_view'] } }),
      params({ id }),
    );
    expect(await errorCode(sensitive)).toBe('SENSITIVE_NOT_IN_ROLE');
    const changed = await putRolePermissions(
      request('PUT', `/api/v1/admin/roles/${id}/permissions`, {
        cookie: admin,
        body: { version, permissionKeys: ['technology.ticket_view', 'technology.ticket_review'] },
      }),
      params({ id }),
    );
    expect((await data<{ permissions: unknown[] }>(changed)).permissions).toHaveLength(2);
    const read = await data<{ rows: { rowKey: string; approve: string }[] }>(
      await getRole(request('GET', `/api/v1/admin/roles/${id}`, { cookie: admin }), params({ id })),
    );
    expect(read.rows.find((r) => r.rowKey === 'technology')?.approve).toBe('ALL');
    const off = await deactivateRole(request('POST', `/api/v1/admin/roles/${id}/deactivate`, { cookie: admin }), params({ id }));
    expect((await data<{ active: boolean }>(off)).active).toBe(false);
    const standard = await deactivateRole(
      request('POST', `/api/v1/admin/roles/${role('LA')}/deactivate`, { cookie: admin }),
      params({ id: role('LA') }),
    );
    expect(await errorCode(standard)).toBe('STANDARD_ROLE_LOCKED');
  });
});
