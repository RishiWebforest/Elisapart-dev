// Review 05 fixes, F-41: the routes of build steps 3 and 4, each through its own file. Every one answers a
// request it cannot carry out (an empty or wrong body, ids that do not exist) with a declared answer and never
// a server error; a few named limits answer 400 on their field. What every route shares (sign-in, the origin
// check, the error format, a view as another person) is tested once in route.test.ts and review-*-routes.
import { readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import {
  addLocationNote,
  buildAuthContext,
  clearGrantCache,
  createDepartment,
  createEmployee,
  createLocation,
  createMasterValue,
  createPersonnelDocument,
  disconnectDb,
  newId,
  setUnitDepartment,
} from '@elisapart/core';
import { stopSenderBoss } from '@elisapart/core/jobs';
import { assignRole, createUnit, createUserWithPassword, functionValue, system } from '@elisapart/core/testing';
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
  // Review 06, F-26: three folders of step 3 were missing: a document type's personnel marks, the personnel
  // document, and switching a department in a hotel.
  'admin/document-types',
  'admin/personnel-documents',
  'admin/units/[id]/departments',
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
let employeeCookie = '';
let unit = '';
const request = (method: string, path: string, body?: unknown, as = cookie) =>
  new Request(`${ORIGIN}${path}`, {
    method,
    headers: { origin: ORIGIN, 'content-type': 'application/json', cookie: as },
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
/** Review 06, F-26: real records of the hotel, for the requests of someone without the right. */
const real = {
  adminId: '',
  employeeUserId: '',
  departmentId: '',
  unitDepartmentId: '',
  employeeId: '',
  typeId: '',
  // Review 07, F-21: records for the folders the refusal test still missed.
  documentId: '',
  noteId: '',
  modelId: '',
  representationId: '',
};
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
  const staff = await createUserWithPassword(PASSWORD);
  await assignRole(staff.id, 'EMP', unit);
  clearGrantCache();
  real.adminId = admin.id;
  real.employeeUserId = staff.id;
  const sa = await buildAuthContext(admin.id);
  const department = await createDepartment(sa, newId(), { code: `DZ${Date.now().toString(36).slice(-4)}`.toUpperCase(), name: 'Routen' });
  real.departmentId = department.id;
  real.unitDepartmentId = (await setUnitDepartment(sa, unit, department.id, true)).inUnit?.unitDepartmentId as string;
  real.employeeId = (
    await createEmployee(sa, newId(), {
      employeeNumber: `DZ-${Date.now().toString(36)}`,
      firstName: 'Rudi',
      lastName: 'Routen',
      email: `rudi-${newId()}@example.test`,
      phone: '+49 331 555 7070',
      entryDate: '2026-01-01',
      unitId: unit,
      unitDepartmentId: real.unitDepartmentId,
      functionValueId: await functionValue('Rezeption'),
    })
  ).id;
  real.typeId = (
    await system((tx) => tx.masterValue.findFirstOrThrow({ where: { listKey: 'document-type', code: 'abmahnung' }, select: { id: true } }))
  ).id;
  real.documentId = newId();
  await createPersonnelDocument(sa, real.employeeId, real.documentId, { documentTypeId: real.typeId, visibility: 'INTERNAL' });
  const location = newId();
  await createLocation(sa, location, { unitId: unit, kind: 'APARTMENT', number: `R${Date.now().toString(36).slice(-4)}` });
  real.noteId = newId();
  await addLocationNote(sa, location, real.noteId, { body: 'Schlüssel beim Empfang', pinned: false });
  real.modelId = newId();
  await createMasterValue(sa, real.modelId, { listKey: 'working-time-model', label: `Routenmodell ${Date.now().toString(36)}` });
  real.representationId = newId();
  const now = Date.now();
  await system((tx) =>
    tx.representation.create({
      data: {
        id: real.representationId,
        unitId: unit,
        principalUserId: admin.id,
        substituteUserId: staff.id,
        startsAt: new Date(now - 60_000),
        endsAt: new Date(now + 3 * 86_400_000),
        status: 'ACTIVE',
        activatedAt: new Date(now),
      },
    }),
  );
  employeeCookie = await signedIn(staff.email);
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

  it('someone without the right gets a declared refusal in every admin folder, not only an input check (review 06, F-26)', async () => {
    const today = new Date().toISOString().slice(0, 10);
    const later = new Date(Date.now() + 5 * 86_400_000).toISOString();
    const cases: Array<[string, string, string, Record<string, string>, unknown?]> = [
      // The list answers with the reader's own records (none here); another person's record is refused.
      ['admin/employees/[id]', 'GET', `/api/v1/admin/employees/${real.employeeId}`, { id: real.employeeId }],
      ['admin/employees/[id]/offboarding', 'GET', `/api/v1/admin/employees/${real.employeeId}/offboarding`, { id: real.employeeId }],
      [
        'admin/departments/[id]/deactivate',
        'POST',
        `/api/v1/admin/departments/${real.departmentId}/deactivate`,
        { id: real.departmentId },
        { version: 1 },
      ],
      [
        'admin/units/[id]/departments/[did]',
        'PUT',
        `/api/v1/admin/units/${unit}/departments/${real.departmentId}`,
        { id: unit, did: real.departmentId },
        { active: false },
      ],
      [
        'admin/department-heads/[id]',
        'PUT',
        `/api/v1/admin/department-heads/${newId()}`,
        {},
        { unitDepartmentId: real.unitDepartmentId, employeeId: real.employeeId, effectiveFrom: today },
      ],
      [
        'admin/document-types/[id]',
        'PUT',
        `/api/v1/admin/document-types/${real.typeId}`,
        { id: real.typeId },
        { validity: 'NONE', personnel: true, sensitivity: 'NORMAL', version: 1 },
      ],
      [
        'admin/field-rules/[key]',
        'PUT',
        '/api/v1/admin/field-rules/hr.employee.salary',
        { key: 'hr.employee.salary' },
        { unitId: null, de: 'Nein' },
      ],
      [
        'admin/fixed-substitutes/[id]',
        'PUT',
        `/api/v1/admin/fixed-substitutes/${newId()}`,
        {},
        { employeeId: real.employeeId, substituteUserId: real.adminId, validFrom: today, coversTasksAndApprovals: true },
      ],
      [
        'admin/representations/[id]',
        'PUT',
        `/api/v1/admin/representations/${newId()}`,
        {},
        { employeeId: real.employeeId, substituteUserId: real.adminId, startsAt: new Date().toISOString(), endsAt: later },
      ],
      ['admin/locations', 'GET', `/api/v1/admin/locations?unitId=${unit}`, {}],
      // Review 07, F-21: the folders the round of review 06 named but did not cover, and the new extend route.
      [
        'admin/personnel-documents/[id]',
        'PATCH',
        `/api/v1/admin/personnel-documents/${real.documentId}`,
        { id: real.documentId },
        { version: 1, visibility: 'EMPLOYEE_VISIBLE' },
      ],
      [
        'admin/location-notes/[id]',
        'PATCH',
        `/api/v1/admin/location-notes/${real.noteId}`,
        { id: real.noteId },
        { version: 1, pinned: true },
      ],
      [
        'admin/working-time-models/[id]',
        'PUT',
        `/api/v1/admin/working-time-models/${real.modelId}`,
        { id: real.modelId },
        { weeklyMinutes: 2400, workdaysPerWeek: 5, defaultAnnualLeaveDays: 28, version: 0 },
      ],
      [
        'admin/representations/[id]/extend',
        'POST',
        `/api/v1/admin/representations/${real.representationId}/extend`,
        { id: real.representationId },
        { version: 1, endsAt: later },
      ],
    ];
    const seen: string[] = [];
    for (const [route, method, path, given, body] of cases) {
      const file = join(API, route, 'route.ts');
      const routeModule = (await import(file)) as Partial<Record<string, Handler>>;
      const params = { ...given };
      for (const [, name] of route.matchAll(/\[([^\]]+)\]/g))
        if (name && !(name in params)) params[name] = path.split('/').at(-1) as string;
      const response = await (routeModule[method] as Handler)(request(method, path, body, employeeCookie), {
        params: Promise.resolve(params),
      });
      seen.push(`${route} ${response.status} ${(await errorOf(response))?.code ?? ''}`);
    }
    for (const line of seen) expect(line, line).toMatch(/ (403 PERMISSION_DENIED|404 NOT_FOUND|403 RECORD_OUT_OF_SCOPE)$/);
  });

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
