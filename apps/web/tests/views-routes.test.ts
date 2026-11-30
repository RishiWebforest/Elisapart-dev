// The routes of slice 2f part 2: saved views. Wiring, validation, who may call them. The rules are
// tested in packages/core/tests/views.test.ts.
import { disconnectDb, newId } from '@elisapart/core';
import { stopSenderBoss } from '@elisapart/core/jobs';
import { assignRole, createUnit, createUserWithPassword } from '@elisapart/core/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { POST as passwordSignIn } from '../app/api/v1/auth/password/route';
import { DELETE as deleteView, PATCH as patchView, PUT as putView } from '../app/api/v1/saved-views/[id]/route';
import { GET as listViews } from '../app/api/v1/saved-views/route';

const ORIGIN = 'http://localhost:3000';
const PASSWORD = 'correct horse battery';
let unit: string;
let director: { cookie: string; id: string };
let employee: { cookie: string; id: string };

const request = (method: string, path: string, cookie?: string, body?: unknown) =>
  new Request(`${ORIGIN}${path}`, {
    method,
    headers: { origin: ORIGIN, 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

async function signedIn(role: string, unitId: string) {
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
  unit = await createUnit('RSV');
  director = await signedIn('LA', unit);
  employee = await signedIn('EMP', unit);
});

afterAll(async () => {
  await stopSenderBoss();
  await disconnectDb();
});

describe('saved view routes', () => {
  it('saved, changed, listed and deleted; refused for an unknown list, a non-v7 id and a publish without the right', async () => {
    const id = newId();
    const body = { listKey: 'employees', name: 'Rezeption', settings: { filters: { status: 'ACTIVE' }, sort: 'name', limit: 25 } };
    const made = await putView(request('PUT', `/api/v1/saved-views/${id}`, director.cookie, body), params({ id }));
    expect(made.status).toBe(201);
    const view = await data<{ version: number }>(made);
    const changed = await patchView(
      request('PATCH', `/api/v1/saved-views/${id}`, director.cookie, { version: view.version, isStart: true }),
      params({ id }),
    );
    expect(changed.status).toBe(200);
    const listed = await data<{ opening: string | null }>(
      await listViews(request('GET', '/api/v1/saved-views?list=employees', director.cookie)),
    );
    expect(listed.opening).toBe(id);
    expect((await listViews(request('GET', '/api/v1/saved-views?list=invoices', director.cookie))).status).toBe(400);
    const old = crypto.randomUUID();
    expect((await putView(request('PUT', `/api/v1/saved-views/${old}`, director.cookie, body), params({ id: old }))).status).toBe(400);
    const published = newId();
    expect(
      await errorCode(
        await putView(
          request('PUT', `/api/v1/saved-views/${published}`, director.cookie, { ...body, name: 'x', kind: 'HOTEL_DEFAULT', unitId: unit }),
          params({ id: published }),
        ),
      ),
    ).toBe('PERMISSION_DENIED');
    expect(await errorCode(await listViews(request('GET', '/api/v1/saved-views?list=employees', employee.cookie)))).toBe(
      'PERMISSION_DENIED',
    );
    const after = await data<{ version: number }>(changed);
    expect(
      (await deleteView(request('DELETE', `/api/v1/saved-views/${id}`, director.cookie, { version: after.version }), params({ id })))
        .status,
    ).toBe(200);
  });
});
