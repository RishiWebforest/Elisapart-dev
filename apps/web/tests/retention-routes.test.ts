// The routes of slice 2f part 3: retention. Wiring, validation, who may call them. The rules are tested
// in packages/core/tests/retention.test.ts.
import { disconnectDb, newId } from '@elisapart/core';
import { stopSenderBoss } from '@elisapart/core/jobs';
import { assignRole, createUnit, createUserWithPassword, dayFromToday } from '@elisapart/core/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { POST as passwordSignIn } from '../app/api/v1/auth/password/route';
import { POST as liftHold } from '../app/api/v1/legal-holds/[id]/lift/route';
import { PUT as putHold } from '../app/api/v1/legal-holds/[id]/route';
import { GET as getDue } from '../app/api/v1/retention/due/route';
import { PUT as putPeriod } from '../app/api/v1/retention/periods/[category]/route';
import { GET as getRetention } from '../app/api/v1/retention/route';

const ORIGIN = 'http://localhost:3000';
const PASSWORD = 'correct horse battery';
let unit: string;
let admin: { cookie: string; id: string };
let director: { cookie: string; id: string };

const request = (method: string, path: string, cookie?: string, body?: unknown) =>
  new Request(`${ORIGIN}${path}`, {
    method,
    headers: { origin: ORIGIN, 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

async function signedIn(role: string, unitId?: string) {
  const user = await createUserWithPassword(PASSWORD);
  await assignRole(user.id, role, unitId);
  const response = await passwordSignIn(request('POST', '/api/v1/auth/password', undefined, { email: user.email, password: PASSWORD }));
  const cookie = response.headers
    .getSetCookie()
    .map((c) => c.split(';')[0])
    .join('; ');
  return { cookie, id: user.id };
}
const params = <T extends Record<string, string>>(value: T) => ({ params: Promise.resolve(value) });
const data = async <T>(response: Response) => ((await response.json()) as { data: T }).data;
const errorCode = async (response: Response) => ((await response.json()) as { error: { code: string } }).error.code;

beforeAll(async () => {
  unit = await createUnit('RRT');
  admin = await signedIn('SA');
  director = await signedIn('LA', unit);
});

afterAll(async () => {
  await stopSenderBoss();
  await disconnectDb();
});

describe('retention routes', () => {
  it('overview, period, hold and lift for the Super Admin; refused for a hotel director and bad input', async () => {
    expect((await getRetention(request('GET', '/api/v1/retention', admin.cookie))).status).toBe(200);
    expect(await errorCode(await getRetention(request('GET', '/api/v1/retention', director.cookie)))).toBe('PERMISSION_DENIED');
    const below = await putPeriod(
      request('PUT', '/api/v1/retention/periods/comments', admin.cookie, { years: 1, effectiveFrom: dayFromToday(1) }),
      params({ category: 'comments' }),
    );
    expect(await errorCode(below)).toBe('RETENTION_BELOW_MINIMUM');
    expect(
      (
        await putPeriod(
          request('PUT', '/api/v1/retention/periods/unknown', admin.cookie, { years: 5, effectiveFrom: dayFromToday(1) }),
          params({ category: 'unknown' }),
        )
      ).status,
    ).toBe(404);
    const id = newId();
    const year = new Date().getUTCFullYear();
    const held = await putHold(
      request('PUT', `/api/v1/legal-holds/${id}`, admin.cookie, {
        unitId: unit,
        categories: ['comments'],
        periodFrom: `${year}-01-01`,
        periodTo: `${year}-12-31`,
        reason: 'Prüfung',
        until: null,
      }),
      params({ id }),
    );
    expect(held.status).toBe(201);
    const version = (await data<{ holds: { id: string; version: number }[] }>(held)).holds.find((hold) => hold.id === id)?.version;
    expect(
      (await liftHold(request('POST', `/api/v1/legal-holds/${id}/lift`, admin.cookie, { version, reason: 'Fertig' }), params({ id })))
        .status,
    ).toBe(200);
    expect((await getDue(request('GET', '/api/v1/retention/due?state=DUE', admin.cookie))).status).toBe(200);
    expect((await getDue(request('GET', '/api/v1/retention/due?state=DONE', admin.cookie))).status).toBe(400);
  });
});
