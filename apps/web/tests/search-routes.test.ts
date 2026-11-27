// The routes of slice 2f part 1: search and the archive. Wiring, validation, who may call them. The
// rules are tested in packages/core/tests/search.test.ts.
import { buildAuthContext, createTask, disconnectDb, newId } from '@elisapart/core';
import { stopSenderBoss } from '@elisapart/core/jobs';
import { assignRole, createUnit, createUserWithPassword, dayFromToday, indexSearch } from '@elisapart/core/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { GET as getArchive } from '../app/api/v1/archive/route';
import { POST as passwordSignIn } from '../app/api/v1/auth/password/route';
import { GET as getSearch } from '../app/api/v1/search/route';

const ORIGIN = 'http://localhost:3000';
const PASSWORD = 'correct horse battery';
let unit: string;
let director: { cookie: string; id: string };
let employee: { cookie: string; id: string };
let office: { cookie: string; id: string };
const tag = `r${newId().slice(-6)}`;

const request = (path: string, cookie?: string) =>
  new Request(`${ORIGIN}${path}`, { headers: { origin: ORIGIN, ...(cookie ? { cookie } : {}) } });

async function signedIn(role: string, unitId: string, kind?: 'PAYROLL_OFFICE') {
  const user = await createUserWithPassword(PASSWORD, kind ? { kind } : undefined);
  await assignRole(user.id, role, unitId);
  const response = await passwordSignIn(
    new Request(`${ORIGIN}/api/v1/auth/password`, {
      method: 'POST',
      headers: { origin: ORIGIN, 'content-type': 'application/json' },
      body: JSON.stringify({ email: user.email, password: PASSWORD }),
    }),
  );
  const cookie = response.headers
    .getSetCookie()
    .map((c) => c.split(';')[0])
    .join('; ');
  return { cookie, id: user.id };
}
const data = async <T>(response: Response) => ((await response.json()) as { data: T }).data;
const errorCode = async (response: Response) => ((await response.json()) as { error: { code: string } }).error.code;

beforeAll(async () => {
  unit = await createUnit('RSX');
  director = await signedIn('LA', unit);
  employee = await signedIn('EMP', unit);
  office = await signedIn('PO', unit, 'PAYROLL_OFFICE');
  await createTask(await buildAuthContext(director.id), newId(), {
    unitId: unit,
    title: `Fensterbank ${tag} streichen`,
    assigneeUserId: employee.id,
    dueOn: dayFromToday(2),
  });
  await indexSearch();
});

afterAll(async () => {
  await stopSenderBoss();
  await disconnectDb();
});

describe('search and archive routes', () => {
  it('search answers hits, refuses short words, bad filters and the offices', async () => {
    const found = await getSearch(request(`/api/v1/search?q=fensterbank%20${tag}`, employee.cookie));
    expect(found.status).toBe(200);
    expect(await data<{ total: number; counts: Record<string, number> }>(found)).toMatchObject({ total: 1, counts: { task: 1 } });
    expect(await errorCode(await getSearch(request('/api/v1/search?q=f', employee.cookie)))).toBe('VALIDATION_ERROR');
    expect((await getSearch(request('/api/v1/search?q=fenster&kind=invoice', employee.cookie))).status).toBe(400);
    expect((await getSearch(request('/api/v1/search?q=fenster&from=2026-02-30', employee.cookie))).status).toBe(400);
    expect(await errorCode(await getSearch(request('/api/v1/search?q=fenster', office.cookie)))).toBe('PERMISSION_DENIED');
    expect((await getSearch(request('/api/v1/search?q=fenster'))).status).toBe(401);
  });

  it('the archive lists, pages and refuses bad years', async () => {
    const list = await getArchive(request('/api/v1/archive?kind=task&limit=10', director.cookie));
    expect(list.status).toBe(200);
    expect((await getArchive(request('/api/v1/archive?year=1999', director.cookie))).status).toBe(400);
    expect(await errorCode(await getArchive(request('/api/v1/archive', office.cookie)))).toBe('PERMISSION_DENIED');
  });
});
