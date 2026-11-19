// The hotel and rollout routes of slice 1b-1: wiring, validation and rights through the route wrapper.
// The rules themselves are tested in packages/core/tests/units-admin.test.ts.
import { disconnectDb, newId } from '@elisapart/core';
import { stopSenderBoss } from '@elisapart/core/jobs';
import { assignRole, createUnit, createUserWithPassword } from '@elisapart/core/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PATCH as patchRow } from '../app/api/v1/admin/units/[id]/modules/[row]/route';
import { GET as getUnit, PATCH as patchUnit, PUT as putUnit } from '../app/api/v1/admin/units/[id]/route';
import { GET as listUnits } from '../app/api/v1/admin/units/route';
import { GET as getRollout } from '../app/api/v1/admin/rollout/route';
import { PUT as putSetting } from '../app/api/v1/admin/settings/[key]/route';
import { POST as passwordSignIn } from '../app/api/v1/auth/password/route';

const ORIGIN = 'http://localhost:3000';
const PASSWORD = 'correct horse battery';
let unitA: string;
let admin: string;
let director: string;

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

beforeAll(async () => {
  unitA = await createUnit('VAA');
  admin = await cookieFor('SA');
  director = await cookieFor('LA', unitA);
});
afterAll(async () => {
  await stopSenderBoss();
  await disconnectDb();
});

describe('hotel routes', () => {
  it('lists, creates and reads a hotel', async () => {
    const list = await listUnits(request('GET', '/api/v1/admin/units', { cookie: admin }));
    expect(list.status).toBe(200);
    const id = newId();
    const created = await putUnit(
      request('PUT', `/api/v1/admin/units/${id}`, { cookie: admin, body: { code: 'VNH', name: 'Test Route Hotel', shortName: 'Route' } }),
      params({ id }),
    );
    expect(created.status).toBe(201);
    const read = await getUnit(request('GET', `/api/v1/admin/units/${id}`, { cookie: admin }), params({ id }));
    expect(((await read.json()) as { data: { code: string } }).data.code).toBe('VNH');
  });

  it('refuses a malformed code, colour or stage before reaching core', async () => {
    const id = newId();
    const bad = await putUnit(
      request('PUT', `/api/v1/admin/units/${id}`, { cookie: admin, body: { code: 'vn1', name: 'x', shortName: 'x' } }),
      params({ id }),
    );
    expect(bad.status).toBe(400);
    const colour = await patchUnit(
      request('PATCH', `/api/v1/admin/units/${unitA}`, {
        cookie: admin,
        body: { version: 1, colours: { primary: 'red', accent: '#000000' } },
      }),
      params({ id: unitA }),
    );
    expect(colour.status).toBe(400);
    const stage = await patchRow(
      request('PATCH', `/api/v1/admin/units/${unitA}/modules/max`, { cookie: admin, body: { from: 'OFF', to: 'LIVE' } }),
      params({ id: unitA, row: 'max' }),
    );
    expect(stage.status).toBe(400);
  });

  it('a hotel director may read their hotel but not switch modules or create hotels', async () => {
    expect((await getUnit(request('GET', `/api/v1/admin/units/${unitA}`, { cookie: director }), params({ id: unitA }))).status).toBe(200);
    const row = await patchRow(
      request('PATCH', `/api/v1/admin/units/${unitA}/modules/max`, { cookie: director, body: { from: 'OFF', to: 'TEST' } }),
      params({ id: unitA, row: 'max' }),
    );
    expect(row.status).toBe(403);
    const id = newId();
    const create = await putUnit(
      request('PUT', `/api/v1/admin/units/${id}`, { cookie: director, body: { code: 'VDX', name: 'x', shortName: 'x' } }),
      params({ id }),
    );
    expect(await errorCode(create)).toBe('PERMISSION_DENIED');
  });

  it('the rollout view answers', async () => {
    expect((await getRollout(request('GET', '/api/v1/admin/rollout', { cookie: admin }))).status).toBe(200);
  });
});

describe('PUT /api/v1/admin/settings/:key', () => {
  it("a hotel director sets their hotel's absence display; a wrong value is refused", async () => {
    const ok = await putSetting(
      request('PUT', '/api/v1/admin/settings/absence.colleagueDisplay', { cookie: director, body: { unitId: unitA, value: 'ABSENT' } }),
      params({ key: 'absence.colleagueDisplay' }),
    );
    expect(await ok.json()).toEqual({ data: { key: 'absence.colleagueDisplay', unitId: unitA, value: 'ABSENT' } });
    const wrong = await putSetting(
      request('PUT', '/api/v1/admin/settings/absence.colleagueDisplay', { cookie: director, body: { unitId: unitA, value: 'HIDDEN' } }),
      params({ key: 'absence.colleagueDisplay' }),
    );
    expect(await errorCode(wrong)).toBe('VALIDATION_ERROR');
    const central = await putSetting(
      request('PUT', '/api/v1/admin/settings/absence.colleagueDisplay', { cookie: director, body: { value: 'ABSENT' } }),
      params({ key: 'absence.colleagueDisplay' }),
    );
    expect(await errorCode(central)).toBe('PERMISSION_DENIED');
    const unknown = await putSetting(
      request('PUT', '/api/v1/admin/settings/nothing.here', { cookie: admin, body: { value: 1 } }),
      params({ key: 'nothing.here' }),
    );
    expect(await errorCode(unknown)).toBe('NOT_FOUND');
  });
});
