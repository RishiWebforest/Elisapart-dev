// Build step 5, part 1 (docs/plans/roster.md): the routes of the roster and the shift models. Each file answers
// a request it cannot carry out with a declared answer, never a server error; an employee is refused; the
// director makes, changes and removes a draft shift through them, and the same id twice is one shift (X-19).
import { readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import {
  buildAuthContext,
  clearGrantCache,
  createDepartment,
  createEmployee,
  disconnectDb,
  newId,
  setUnitDepartment,
} from '@elisapart/core';
import { stopSenderBoss } from '@elisapart/core/jobs';
import { assignRole, createUnit, createUserWithPassword, dayFromToday, functionValue, moduleLive, system } from '@elisapart/core/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { POST as passwordSignIn } from '../app/api/v1/auth/password/route';
import { POST as removeShift } from '../app/api/v1/admin/roster/shifts/[id]/remove/route';
import { PUT as putShift } from '../app/api/v1/admin/roster/shifts/[id]/route';
import { GET as getWeek } from '../app/api/v1/admin/roster/weeks/route';
import { PUT as putModel } from '../app/api/v1/admin/shift-models/[id]/route';
import { GET as getModels } from '../app/api/v1/admin/shift-models/route';

const ORIGIN = 'http://localhost:3000';
const PASSWORD = 'correct horse battery';
const API = join(import.meta.dirname, '../app/api/v1');
type Handler = (request: Request, context: { params: Promise<Record<string, string>> }) => Promise<Response>;

function routeFiles(dir: string, found: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) routeFiles(path, found);
    else if (entry.name === 'route.ts') found.push(path);
  }
  return found;
}
const files = ['admin/roster', 'admin/shift-models'].flatMap((dir) => routeFiles(join(API, dir))).sort();

let director = '';
let employee = '';
let unit = '';
let employeeId = '';
let unitDepartmentId = '';
const request = (method: string, path: string, body: unknown, cookie: string) =>
  new Request(`${ORIGIN}${path}`, {
    method,
    headers: { origin: ORIGIN, 'content-type': 'application/json', cookie },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
async function signedIn(email: string): Promise<string> {
  const response = await passwordSignIn(
    new Request(`${ORIGIN}/api/v1/auth/password`, {
      method: 'POST',
      headers: { origin: ORIGIN, 'content-type': 'application/json' },
      body: JSON.stringify({ email, password: PASSWORD }),
    }),
  );
  expect(response.status).toBe(200);
  return response.headers
    .getSetCookie()
    .map((c) => c.split(';')[0])
    .join('; ');
}
const params = (id: string) => ({ params: Promise.resolve({ id }) });
const none = { params: Promise.resolve({}) };
const errorOf = async (response: Response) => ((await response.json()) as { error?: { code?: string } }).error?.code;
/** A Monday at least a week ahead: never a past week. */
const monday = (() => {
  const day = new Date(`${dayFromToday(10)}T00:00:00Z`);
  day.setUTCDate(day.getUTCDate() - ((day.getUTCDay() + 6) % 7));
  return day.toISOString().slice(0, 10);
})();

beforeAll(async () => {
  unit = await createUnit('RWR');
  const admin = await createUserWithPassword(PASSWORD);
  await assignRole(admin.id, 'SA');
  const la = await createUserWithPassword(PASSWORD);
  await assignRole(la.id, 'LA', unit);
  const staff = await createUserWithPassword(PASSWORD);
  await assignRole(staff.id, 'EMP', unit);
  clearGrantCache();
  await moduleLive(unit, ['roster', 'time'], admin.id);
  const sa = await buildAuthContext(admin.id);
  const department = await createDepartment(sa, newId(), { code: `RR${Date.now().toString(36).slice(-4)}`.toUpperCase(), name: 'Empfang' });
  unitDepartmentId = (await setUnitDepartment(sa, unit, department.id, true)).inUnit?.unitDepartmentId as string;
  employeeId = (
    await createEmployee(sa, newId(), {
      employeeNumber: `RR-${Date.now().toString(36)}`,
      firstName: 'Romy',
      lastName: 'Route',
      email: `romy-${newId()}@example.test`,
      phone: '+49 331 555 7171',
      entryDate: '2026-01-01',
      unitId: unit,
      unitDepartmentId,
      functionValueId: await functionValue('Rezeption'),
    })
  ).id;
  director = await signedIn(la.email);
  employee = await signedIn(staff.email);
});
afterAll(async () => {
  await stopSenderBoss();
  await disconnectDb();
});

describe('the roster routes', () => {
  it('are found', () => {
    expect(files.map((file) => relative(API, file))).toEqual([
      'admin/roster/shifts/[id]/remove/route.ts',
      'admin/roster/shifts/[id]/route.ts',
      'admin/roster/weeks/route.ts',
      'admin/shift-models/[id]/route.ts',
      'admin/shift-models/route.ts',
    ]);
  });

  for (const file of files) {
    const route = relative(API, file).replace(/\/route\.ts$/, '');
    it(`${route}: a request it cannot carry out gets a declared answer, never a server error`, async () => {
      const routeModule = (await import(file)) as Partial<Record<string, Handler>>;
      for (const method of (['GET', 'PUT', 'POST'] as const).filter((m) => typeof routeModule[m] === 'function')) {
        const handler = routeModule[method] as Handler;
        const path = `/api/v1/${route.replace('[id]', newId())}`;
        const answers = [
          await handler(request(method, path, method === 'GET' ? undefined : {}, director), params(newId())),
          await handler(
            request(
              method,
              method === 'GET' ? `${path}?unitId=kein&weekStart=2026-13-40` : path,
              method === 'GET' ? undefined : { version: 'eins' },
              director,
            ),
            params(newId()),
          ),
        ];
        for (const response of answers) {
          expect(response.status, `${method} ${route}`).toBeLessThan(500);
          expect([400, 403, 404, 409, 422], `${method} ${route}`).toContain(response.status);
        }
      }
    });
  }

  it('an employee is refused the draft and the models; the director reads them', async () => {
    const week = `/api/v1/admin/roster/weeks?unitId=${unit}&weekStart=${monday}`;
    const refused = await getWeek(request('GET', week, undefined, employee), none);
    expect(refused.status).toBe(403);
    expect((await getModels(request('GET', `/api/v1/admin/shift-models?unitId=${unit}`, undefined, employee), none)).status).toBe(403);
    const answer = await getWeek(request('GET', week, undefined, director), none);
    expect(answer.status).toBe(200);
    const view = ((await answer.json()) as { data: { people: { employeeId: string }[]; may: { edit: boolean } } }).data;
    expect(view.people.map((p) => p.employeeId)).toContain(employeeId);
    expect(view.may.edit).toBe(true);
    // A week that does not start on a Monday is not a week.
    const tuesday = new Date(Date.parse(`${monday}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
    expect(
      (await getWeek(request('GET', `/api/v1/admin/roster/weeks?unitId=${unit}&weekStart=${tuesday}`, undefined, director), none)).status,
    ).toBe(400);
  });

  it('the director makes a shift (the same id twice is one), changes it with its version and removes it; the employee may not', async () => {
    const id = newId();
    const body = {
      unitId: unit,
      employeeId,
      shiftDate: monday,
      startTime: '06:30',
      endTime: '14:30',
      endsNextDay: false,
      unitDepartmentId,
    };
    expect((await putShift(request('PUT', `/api/v1/admin/roster/shifts/${id}`, body, employee), params(id))).status).toBe(403);
    const first = await putShift(request('PUT', `/api/v1/admin/roster/shifts/${id}`, body, director), params(id));
    expect(first.status).toBe(200);
    const again = await putShift(request('PUT', `/api/v1/admin/roster/shifts/${id}`, body, director), params(id));
    expect(again.status).toBe(200);
    expect(await system((tx) => tx.shift.count({ where: { unitId: unit } }))).toBe(1);
    const { shift } = ((await first.json()) as { data: { shift: { version: number } } }).data;
    const changed = await putShift(
      request('PUT', `/api/v1/admin/roster/shifts/${id}`, { ...body, endTime: '15:00', version: shift.version }, director),
      params(id),
    );
    expect(changed.status).toBe(200);
    const stale = await putShift(
      request('PUT', `/api/v1/admin/roster/shifts/${id}`, { ...body, endTime: '15:30', version: shift.version }, director),
      params(id),
    );
    expect(stale.status).toBe(409);
    expect(await errorOf(stale)).toBe('VERSION_CONFLICT');
    const latest = ((await changed.json()) as { data: { shift: { version: number } } }).data.shift.version;
    expect(
      (await removeShift(request('POST', `/api/v1/admin/roster/shifts/${id}/remove`, { version: latest }, employee), params(id))).status,
    ).toBe(403);
    expect(
      (await removeShift(request('POST', `/api/v1/admin/roster/shifts/${id}/remove`, { version: latest }, director), params(id))).status,
    ).toBe(200);
    expect(await system((tx) => tx.shift.count({ where: { unitId: unit } }))).toBe(0);
  });

  it('the director sets the times of a model; a central model is refused to a hotel', async () => {
    const list = await getModels(request('GET', `/api/v1/admin/shift-models?unitId=${unit}`, undefined, director), none);
    expect(list.status).toBe(200);
    const { models } = ((await list.json()) as { data: { models: { id: string; local: boolean; version: number }[] } }).data;
    const central = models.find((model) => !model.local);
    expect(central).toBeDefined();
    const values = {
      startTime: '07:00',
      endTime: '15:00',
      endsNextDay: false,
      colour: 'green',
      defaultUnitDepartmentId: null,
      parameters: {},
      version: central?.version ?? 0,
    };
    const refused = await putModel(
      request('PUT', `/api/v1/admin/shift-models/${central?.id}`, values, director),
      params(central?.id ?? ''),
    );
    expect(refused.status).toBe(403);
    const wrongColour = await putModel(
      request('PUT', `/api/v1/admin/shift-models/${central?.id}`, { ...values, colour: 'pink' }, director),
      params(central?.id ?? ''),
    );
    expect(wrongColour.status).toBe(400);
  });
});
