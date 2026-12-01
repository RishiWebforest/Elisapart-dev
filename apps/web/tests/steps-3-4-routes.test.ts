// Review 05 fixes, F-41: the routes of build steps 3 and 4, each through its own file. Every one answers a
// request it cannot carry out (an empty or wrong body, ids that do not exist) with a declared answer and never
// a server error; a few named limits answer 400 on their field. What every route shares (sign-in, the origin
// check, the error format, a view as another person) is tested once in route.test.ts and review-*-routes.
import { readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { clearGrantCache, disconnectDb, newId } from '@elisapart/core';
import { stopSenderBoss } from '@elisapart/core/jobs';
import { assignRole, createUnit, createUserWithPassword } from '@elisapart/core/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { POST as passwordSignIn } from '../app/api/v1/auth/password/route';

const ORIGIN = 'http://localhost:3000';
const PASSWORD = 'correct horse battery';
const API = join(import.meta.dirname, '../app/api/v1');
const STEP_DIRS = [
  'account/employee',
  'account/representations',
  'account/return-summary',
  'admin/department-heads',
  'admin/departments',
  'admin/employees',
  // Review 05 fixes, part 5: the text instead of a hidden field.
  'admin/field-rules',
  'admin/fixed-substitutes',
  'admin/location-notes',
  'admin/locations',
  'admin/representations',
  'admin/working-time-models',
  'documents',
  'locations',
];
const WRITES = ['PUT', 'POST', 'PATCH'] as const;
type Handler = (request: Request, context: { params: Promise<Record<string, string>> }) => Promise<Response>;

function routeFiles(dir: string, found: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) routeFiles(path, found);
    else if (entry.name === 'route.ts') found.push(path);
  }
  return found;
}
const files = STEP_DIRS.flatMap((dir) => {
  try {
    return routeFiles(join(API, dir));
  } catch {
    return [];
  }
}).sort();

let cookie = '';
let unit = '';
const request = (method: string, path: string, body?: unknown) =>
  new Request(`${ORIGIN}${path}`, {
    method,
    headers: { origin: ORIGIN, 'content-type': 'application/json', cookie },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
/** The address's parameters, each a new id (or a word for a key). */
const paramsOf = (route: string) =>
  Object.fromEntries([...route.matchAll(/\[([^\]]+)\]/g)].map(([, name]) => [name as string, name === 'key' ? 'account' : newId()]));
const pathOf = (route: string, params: Record<string, string>) =>
  `/api/v1/${route.replace(/\[([^\]]+)\]/g, (_, name: string) => params[name] ?? '')}`;
const errorOf = async (response: Response) =>
  ((await response.json().catch(() => ({}))) as { error?: { code?: string; details?: { field: string }[] } }).error;

beforeAll(async () => {
  unit = await createUnit('DZQ');
  const admin = await createUserWithPassword(PASSWORD);
  await assignRole(admin.id, 'SA');
  clearGrantCache();
  const response = await passwordSignIn(
    new Request(`${ORIGIN}/api/v1/auth/password`, {
      method: 'POST',
      headers: { origin: ORIGIN, 'content-type': 'application/json' },
      body: JSON.stringify({ email: admin.email, password: PASSWORD }),
    }),
  );
  expect(response.status).toBe(200);
  cookie = response.headers
    .getSetCookie()
    .map((c) => c.split(';')[0])
    .join('; ');
});
afterAll(async () => {
  await stopSenderBoss();
  await disconnectDb();
});

describe('the routes of build steps 3 and 4', () => {
  it('are found (each file below gets its own test)', () => {
    expect(files.length).toBeGreaterThanOrEqual(40);
  });

  for (const file of files) {
    const route = relative(API, file).replace(/\/route\.ts$/, '');
    it(`${route}: a request it cannot carry out gets a declared answer, never a server error`, async () => {
      const routeModule = (await import(file)) as Partial<Record<string, Handler>>;
      const methods = (['GET', ...WRITES] as const).filter((method) => typeof routeModule[method] === 'function');
      expect(methods.length).toBeGreaterThan(0);
      for (const method of methods) {
        const params = paramsOf(route);
        const handler = routeModule[method] as Handler;
        const query = method === 'GET' && route.endsWith('locations') ? `?unitId=${unit}` : '';
        const answers = [
          await handler(request(method, `${pathOf(route, params)}${query}`, method === 'GET' ? undefined : {}), {
            params: Promise.resolve(params),
          }),
          ...(method === 'GET'
            ? []
            : [
                await handler(request(method, pathOf(route, params), { version: 'eins', name: 'x'.repeat(5000), unitId: 'kein-hotel' }), {
                  params: Promise.resolve(params),
                }),
              ]),
        ];
        for (const response of answers) {
          expect(response.status, `${method} ${route}`).toBeLessThan(500);
          if (method !== 'GET') expect([400, 404, 409, 422], `${method} ${route}`).toContain(response.status);
        }
      }
    });
  }

  it('named limits answer 400 on their field', async () => {
    const { PUT: putLocation } = await import('../app/api/v1/admin/locations/[id]/route');
    const location = newId();
    const tooLong = await putLocation(
      request('PUT', `/api/v1/admin/locations/${location}`, { unitId: unit, kind: 'APARTMENT', number: '1'.repeat(500) }),
      {
        params: Promise.resolve({ id: location }),
      },
    );
    expect(tooLong.status).toBe(400);

    const { PUT: putSalary } = await import('../app/api/v1/admin/employees/[id]/salary/[sid]/route');
    const ids = { id: newId(), sid: newId() };
    const salary = await putSalary(
      request('PUT', `/api/v1/admin/employees/${ids.id}/salary/${ids.sid}`, { effectiveFrom: '2026-12-01', monthlyGrossCents: 10 ** 13 }),
      { params: Promise.resolve(ids) },
    );
    expect(salary.status).toBe(400);

    const { PUT: putRepresentation } = await import('../app/api/v1/admin/representations/[id]/route');
    const representation = newId();
    const withoutEnd = await putRepresentation(
      request('PUT', `/api/v1/admin/representations/${representation}`, { employeeId: newId(), startsAt: new Date().toISOString() }),
      { params: Promise.resolve({ id: representation }) },
    );
    expect(withoutEnd.status).toBe(400);
    expect((await errorOf(withoutEnd))?.details?.map((d) => d.field)).toContain('endsAt');
  });
});
