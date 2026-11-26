// Review 03 (25 Nov 2026): the routes of employees, departments and tasks, and the account
// preferences. Every route file under these folders is found by pattern, so a route added later is
// covered without anyone naming it: signed out, a request from another site, a session that still
// has to set up its passkey. Then validation, the HTTP status of each declared error, and the points
// the review found. A test marked `it.fails` asserts the correct behaviour and fails today because
// of the defect named in the KNOWN-ISSUE line above it (docs/KNOWN-ISSUES.md, "Review 03").
import { disconnectDb, newId } from '@elisapart/core';
import { stopSenderBoss } from '@elisapart/core/jobs';
import { assignRole, createUnit, createUser, createUserWithPassword, functionValues, system } from '@elisapart/core/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PATCH as patchPreferences } from '../app/api/v1/account/preferences/route';
import { PUT as putDepartment, PATCH as patchDepartment } from '../app/api/v1/admin/departments/[id]/route';
import { PUT as putAccountLink } from '../app/api/v1/admin/employees/[id]/account/route';
import { POST as endAssignment } from '../app/api/v1/admin/employees/[id]/assignments/[aid]/end/route';
import { PATCH as patchAssignment, PUT as putAssignment } from '../app/api/v1/admin/employees/[id]/assignments/[aid]/route';
import { POST as cancelExit } from '../app/api/v1/admin/employees/[id]/exit/cancel/route';
import { POST as postExit } from '../app/api/v1/admin/employees/[id]/exit/route';
import { PATCH as patchEmployee, PUT as putEmployee } from '../app/api/v1/admin/employees/[id]/route';
import { GET as listEmployees } from '../app/api/v1/admin/employees/route';
import { PUT as putUnitDepartment } from '../app/api/v1/admin/units/[id]/departments/[did]/route';
import { POST as passwordSignIn } from '../app/api/v1/auth/password/route';
import { POST as cancelTask } from '../app/api/v1/tasks/[id]/cancel/route';
import { POST as completeTask } from '../app/api/v1/tasks/[id]/complete/route';
import { POST as reopenTask } from '../app/api/v1/tasks/[id]/reopen/route';
import { POST as reviewTask } from '../app/api/v1/tasks/[id]/review/route';
import { GET as getTask, PATCH as patchTask, PUT as putTask } from '../app/api/v1/tasks/[id]/route';
import { POST as startTask } from '../app/api/v1/tasks/[id]/start/route';
import { GET as listTasks } from '../app/api/v1/tasks/route';
import { bodyLimit } from '../server/route';

type Handler = (request: Request, context: { params: Promise<Record<string, string>> }) => Promise<Response>;

// Every route file of the new modules, whatever it is called and whichever methods it exports.
const routeFiles = import.meta.glob<Record<string, unknown>>([
  '../app/api/v1/tasks/**/route.ts',
  '../app/api/v1/task-assignees/**/route.ts',
  '../app/api/v1/admin/employees/**/route.ts',
  '../app/api/v1/admin/departments/**/route.ts',
  '../app/api/v1/admin/units/*/departments/**/route.ts',
  '../app/api/v1/account/preferences/route.ts',
]);
const METHODS = ['GET', 'PUT', 'PATCH', 'POST', 'DELETE'] as const;

async function handlers(): Promise<{ name: string; method: string; handler: Handler }[]> {
  const found: { name: string; method: string; handler: Handler }[] = [];
  for (const [file, load] of Object.entries(routeFiles)) {
    const exported = await load();
    for (const method of METHODS) {
      if (typeof exported[method] === 'function') {
        found.push({
          name: `${method} ${file.replace('../app/api/v1', '').replace('/route.ts', '')}`,
          method,
          handler: exported[method] as Handler,
        });
      }
    }
  }
  return found;
}

const ORIGIN = 'http://localhost:3000';
const PASSWORD = 'correct horse battery';
let unitA: string;
let unitB: string;
let admin: { cookie: string; id: string };
let directorA: { cookie: string; id: string };
let anna: { cookie: string; id: string };
let ben: { cookie: string; id: string };
let departmentId: string;
let unitDepartment: string;

const request = (method: string, path: string, options: { body?: unknown; cookie?: string; origin?: string; raw?: string } = {}) =>
  new Request(`${ORIGIN}${path}`, {
    method,
    headers: {
      origin: options.origin ?? ORIGIN,
      'content-type': 'application/json',
      ...(options.cookie ? { cookie: options.cookie } : {}),
    },
    body: method === 'GET' ? undefined : (options.raw ?? (options.body === undefined ? undefined : JSON.stringify(options.body))),
  });

const cookieOf = (response: Response) =>
  response.headers
    .getSetCookie()
    .map((c) => c.split(';')[0])
    .join('; ');

async function signedIn(role: string, unit?: string, overrides: Parameters<typeof createUserWithPassword>[1] = {}) {
  const user = await createUserWithPassword(PASSWORD, overrides);
  await assignRole(user.id, role, unit);
  const response = await passwordSignIn(request('POST', '/api/v1/auth/password', { body: { email: user.email, password: PASSWORD } }));
  return { cookie: cookieOf(response), id: user.id, email: user.email };
}

const params = <T extends Record<string, string>>(value: T) => ({ params: Promise.resolve(value) });
const anyParams = () => params({ id: newId(), aid: newId(), did: newId() });
const answerOf = async (response: Response) => {
  const body = (await response.json()) as { error?: { code: string; details?: { field: string }[] } };
  return [response.status, body.error?.code ?? 'ok'] as const;
};
const fieldsOf = async (response: Response) =>
  ((await response.json()) as { error: { details: { field: string }[] } }).error.details.map((d) => d.field).sort();
const data = async <T>(response: Response) => ((await response.json()) as { data: T }).data;

const person = (overrides: Record<string, unknown> = {}) => ({
  employeeNumber: `R3-${newId()}`.slice(0, 20),
  firstName: 'Marlene',
  lastName: 'Vogt',
  email: `marlene-${newId()}@example.test`,
  phone: '+49 331 555 1001',
  entryDate: '2025-01-01',
  unitId: unitA,
  unitDepartmentId: unitDepartment,
  functionValueId: fn('Rezeption'),
  ...overrides,
});
const in30Days = new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10);
const task = (overrides: Record<string, unknown> = {}) => ({
  unitId: unitA,
  title: 'Frühstücksraum vorbereiten',
  assigneeUserId: anna.id,
  dueOn: in30Days,
  ...overrides,
});

async function createEmployee(overrides: Record<string, unknown> = {}) {
  const id = newId();
  const response = await putEmployee(
    request('PUT', `/api/v1/admin/employees/${id}`, { cookie: directorA.cookie, body: person(overrides) }),
    params({ id }),
  );
  expect(response.status).toBe(201);
  return data<{ id: string; version: number; assignments: { id: string; version: number }[] }>(response);
}

async function createTask(cookie: string, overrides: Record<string, unknown> = {}) {
  const id = newId();
  const response = await putTask(request('PUT', `/api/v1/tasks/${id}`, { cookie, body: task(overrides) }), params({ id }));
  expect(response.status).toBe(201);
  return data<{ id: string; version: number; dueOn: string | null; dueTime: string | null; description: string | null }>(response);
}

/** E-10: an employee's function is a value of the list `employee-function`; the ones this file uses, by name. */
let functions: Record<string, string> = {};
const fn = (label: string) => functions[label] as string;

beforeAll(async () => {
  functions = await functionValues(['Früher', 'Rezeption', 'Zweite Stelle']);
  unitA = await createUnit('RRA');
  unitB = await createUnit('RRB');
  admin = await signedIn('SA');
  directorA = await signedIn('LA', unitA);
  anna = await signedIn('EMP', unitA);
  ben = await signedIn('EMP', unitA);
  departmentId = newId();
  const created = await putDepartment(
    request('PUT', `/api/v1/admin/departments/${departmentId}`, {
      cookie: admin.cookie,
      body: { code: `RR${Date.now().toString(36).slice(-5)}`, name: 'Front Office (review 03 routes)' },
    }),
    params({ id: departmentId }),
  );
  expect(created.status).toBe(201);
  const switched = await putUnitDepartment(
    request('PUT', `/api/v1/admin/units/${unitA}/departments/${departmentId}`, { cookie: directorA.cookie, body: { active: true } }),
    params({ id: unitA, did: departmentId }),
  );
  unitDepartment = (await data<{ inUnit: { unitDepartmentId: string } }>(switched)).inUnit.unitDepartmentId;
});

afterAll(async () => {
  await stopSenderBoss();
  await disconnectDb();
});

// ── Every route: signed out, another site, a session without its passkey ─────

describe('review 03, routes: every route of employees, departments, tasks and preferences', () => {
  it('finds the route files (a guard for the pattern)', async () => {
    const all = await handlers();
    expect(all.length).toBeGreaterThanOrEqual(24);
    expect(all.map((h) => h.name)).toEqual(
      expect.arrayContaining(['GET /tasks', 'POST /tasks/[id]/cancel', 'PUT /admin/employees/[id]/account']),
    );
  });

  it('a signed-out caller is refused with 401 on every method of every route, before anything is read', async () => {
    const wrong: string[] = [];
    for (const { name, method, handler } of await handlers()) {
      const response = await handler(request(method, '/api/v1/x?unitId=not-an-id', { raw: 'not json' }), anyParams());
      const [status, code] = await answerOf(response);
      if (status !== 401 || code !== 'UNAUTHENTICATED') wrong.push(`${name}: ${status} ${code}`);
    }
    expect(wrong).toEqual([]);
  });

  it('a changing request that comes from another site is refused on every route, also with a valid session', async () => {
    const wrong: string[] = [];
    for (const { name, method, handler } of await handlers()) {
      if (method === 'GET') continue;
      for (const origin of ['https://evil.example', 'null']) {
        const response = await handler(request(method, '/api/v1/x', { cookie: admin.cookie, origin, body: {} }), anyParams());
        const [status, code] = await answerOf(response);
        if (status !== 403 || code !== 'ORIGIN_MISMATCH') wrong.push(`${name} from ${origin}: ${status} ${code}`);
      }
    }
    expect(wrong).toEqual([]);
  });

  it('a session that still has to register its passkey reaches none of the routes', async () => {
    const office = await signedIn('PO', unitA, { kind: 'PAYROLL_OFFICE', passkeyRequired: true });
    const wrong: string[] = [];
    for (const { name, method, handler } of await handlers()) {
      const response = await handler(request(method, '/api/v1/x', { cookie: office.cookie, body: {} }), anyParams());
      const [status, code] = await answerOf(response);
      if (status !== 403 || code !== 'PASSKEY_REQUIRED') wrong.push(`${name}: ${status} ${code}`);
    }
    expect(wrong).toEqual([]);
  });

  it('external offices and owners with a full session are refused by right on employees and tasks', async () => {
    for (const [role, kind] of [
      ['PO', 'PAYROLL_OFFICE'],
      ['TO', 'TAX_OFFICE'],
      ['OWN', 'OWNER_INVESTOR'],
    ] as const) {
      const external = await signedIn(role, unitA, { kind });
      const id = newId();
      expect(await answerOf(await listEmployees(request('GET', '/api/v1/admin/employees', { cookie: external.cookie }))), role).toEqual([
        403,
        'PERMISSION_DENIED',
      ]);
      expect(await answerOf(await listTasks(request('GET', '/api/v1/tasks', { cookie: external.cookie }))), role).toEqual([
        403,
        'PERMISSION_DENIED',
      ]);
      const created = await putTask(request('PUT', `/api/v1/tasks/${id}`, { cookie: external.cookie, body: task() }), params({ id }));
      expect((await answerOf(created))[0], role).toBe(403);
    }
  });
});

// ── Validation ───────────────────────────────────────────────────────────────

describe('review 03, routes: validation', () => {
  it('tasks: each wrong field is refused with 400 and named', async () => {
    const cases: [string, Record<string, unknown>][] = [
      ['body.title', { title: '   ' }],
      ['body.title', { title: 'x'.repeat(161) }],
      ['body.description', { description: 'x'.repeat(2001) }],
      ['body.assigneeUserId', { assigneeUserId: 'anna' }],
      ['body.unitId', { unitId: 'RRA' }],
      ['body.dueOn', { dueOn: '2026-02-30' }],
      ['body.dueOn', { dueOn: '2026-13-01' }],
      ['body.dueOn', { dueOn: '01.12.2026' }],
      ['body.dueTime', { dueTime: '24:00' }],
      ['body.dueTime', { dueTime: '7:05' }],
      ['body.dueTime', { dueTime: '12:60' }],
      ['body.reviewRequired', { reviewRequired: 'yes' }],
      ['body.reviewerUserId', { reviewRequired: true, reviewerUserId: 'cara' }],
    ];
    for (const [field, overrides] of cases) {
      const id = newId();
      const response = await putTask(
        request('PUT', `/api/v1/tasks/${id}`, { cookie: directorA.cookie, body: task(overrides) }),
        params({ id }),
      );
      expect([response.status, await fieldsOf(response)], JSON.stringify(overrides).slice(0, 60)).toEqual([400, [field]]);
    }
    // The longest values that are allowed are accepted.
    await createTask(directorA.cookie, { title: 'x'.repeat(160), description: 'y'.repeat(2000), dueTime: '23:59' });
    await createTask(directorA.cookie, { dueTime: '00:00' });
  });

  it('tasks: version, reason, decision, list parameters, ids and a body that is not JSON', async () => {
    const made = await createTask(directorA.cookie);
    const id = made.id;
    for (const version of [0, -1, 1.5, '1', null]) {
      const response = await startTask(
        request('POST', `/api/v1/tasks/${id}/start`, { cookie: anna.cookie, body: { version } }),
        params({ id }),
      );
      expect([response.status, await fieldsOf(response)], `version ${String(version)}`).toEqual([400, ['body.version']]);
    }
    for (const reason of ['', '   ', 'x'.repeat(501)]) {
      for (const handler of [cancelTask, reopenTask]) {
        const response = await handler(
          request('POST', `/api/v1/tasks/${id}/x`, { cookie: directorA.cookie, body: { version: 1, reason } }),
          params({ id }),
        );
        expect([response.status, await fieldsOf(response)]).toEqual([400, ['body.reason']]);
      }
    }
    const decision = await reviewTask(
      request('POST', `/api/v1/tasks/${id}/review`, { cookie: directorA.cookie, body: { version: 1, decision: 'MAYBE' } }),
      params({ id }),
    );
    expect([decision.status, await fieldsOf(decision)]).toEqual([400, ['body.decision']]);
    for (const query of ['limit=0', 'limit=101', 'page=0', 'page=10001', 'page=abc', 'unitId=RRA', 'scope=everyone']) {
      expect((await listTasks(request('GET', `/api/v1/tasks?${query}`, { cookie: directorA.cookie }))).status, query).toBe(400);
    }
    for (const bad of ['42', '-'.repeat(36), 'a'.repeat(36), `${id} `]) {
      expect((await getTask(request('GET', '/api/v1/tasks/x', { cookie: directorA.cookie }), params({ id: bad }))).status, bad).toBe(400);
    }
    const notJson = await completeTask(
      request('POST', `/api/v1/tasks/${id}/complete`, { cookie: anna.cookie, raw: '{version: 1' }),
      params({ id }),
    );
    expect(await answerOf(notJson)).toEqual([400, 'VALIDATION_ERROR']);
    const noBody = await completeTask(request('POST', `/api/v1/tasks/${id}/complete`, { cookie: anna.cookie }), params({ id }));
    expect(await answerOf(noBody)).toEqual([400, 'VALIDATION_ERROR']);
    // Nothing of all this changed the task.
    expect(
      (await data<{ version: number; status: string }>(await getTask(request('GET', '/x', { cookie: anna.cookie }), params({ id }))))
        .status,
    ).toBe('OPEN');
  });

  it('employees and departments: each wrong field is refused with 400 and named', async () => {
    const cases: [string, Record<string, unknown>][] = [
      ['body.employeeNumber', { employeeNumber: '  ' }],
      ['body.employeeNumber', { employeeNumber: 'x'.repeat(21) }],
      ['body.firstName', { firstName: ' ' }],
      ['body.lastName', { lastName: 'x'.repeat(81) }],
      ['body.email', { email: 'marlene@' }],
      ['body.phone', { phone: '12' }],
      ['body.addressCountry', { addressCountry: 'DEU' }],
      ['body.addressPostalCode', { addressPostalCode: 'x'.repeat(13) }],
      ['body.entryDate', { entryDate: '2025-02-30' }],
      ['body.entryDate', { entryDate: '2025-1-1' }],
      ['body.unitId', { unitId: 'RRA' }],
      ['body.unitDepartmentId', { unitDepartmentId: null }],
      ['body.functionValueId', { functionValueId: '' }],
      ['body.functionValueId', { functionValueId: 'Rezeption' }],
    ];
    for (const [field, overrides] of cases) {
      const id = newId();
      const response = await putEmployee(
        request('PUT', `/api/v1/admin/employees/${id}`, { cookie: directorA.cookie, body: person(overrides) }),
        params({ id }),
      );
      expect([response.status, await fieldsOf(response)], JSON.stringify(overrides).slice(0, 60)).toEqual([400, [field]]);
    }
    for (const body of [
      { code: 'A', name: 'Zu kurz' },
      { code: 'ÄB', name: 'Umlaut' },
      { code: '1AB', name: 'Ziffer vorn' },
      { code: 'ABCDEFGHIJK', name: 'Zu lang' },
      { code: 'OK1', name: '   ' },
    ]) {
      const id = newId();
      const response = await putDepartment(
        request('PUT', `/api/v1/admin/departments/${id}`, { cookie: admin.cookie, body }),
        params({ id }),
      );
      expect(response.status, JSON.stringify(body)).toBe(400);
    }
    for (const query of ['limit=101', 'page=0', 'status=RETIRED', 'departmentId=front', 'showDeactivated=yes', `q=${'x'.repeat(101)}`]) {
      expect((await listEmployees(request('GET', `/api/v1/admin/employees?${query}`, { cookie: directorA.cookie }))).status, query).toBe(
        400,
      );
    }
  });

  // Fixed with slice 2a (rule DT-1, review 03 F-15).
  it('a date the database cannot hold is refused with 400, not with a server error', async () => {
    const id = newId();
    const response = await putEmployee(
      request('PUT', `/api/v1/admin/employees/${id}`, { cookie: directorA.cookie, body: person({ entryDate: '0000-06-15' }) }),
      params({ id }),
    );
    expect(response.status).toBe(400);
  });
});

// ── The HTTP status of each declared error ───────────────────────────────────

describe('review 03, routes: the declared errors and their HTTP status', () => {
  it('employees: number taken 409, department of another hotel 422, stale version 409, wrong state 409, exit before entry 400', async () => {
    const employeeNumber = `R3D-${Date.now().toString(36)}`;
    const made = await createEmployee({ employeeNumber });
    const taken = await putEmployee(
      request('PUT', '/x', { cookie: directorA.cookie, body: person({ employeeNumber }) }),
      params({ id: newId() }),
    );
    expect(await answerOf(taken)).toEqual([409, 'EMPLOYEE_NUMBER_TAKEN']);
    const staleEdit = await patchEmployee(
      request('PATCH', '/x', { cookie: directorA.cookie, body: { ...person(), unitId: undefined, version: 99 } }),
      params({ id: made.id }),
    );
    expect(await answerOf(staleEdit)).toEqual([409, 'VERSION_CONFLICT']);

    const otherDepartment = newId();
    const wrongDepartment = await putEmployee(
      request('PUT', '/x', { cookie: directorA.cookie, body: person({ unitDepartmentId: otherDepartment }) }),
      params({ id: newId() }),
    );
    expect(await answerOf(wrongDepartment)).toEqual([422, 'DEPARTMENT_NOT_IN_HOTEL']);

    const id = made.id;
    const noExit = await cancelExit(request('POST', '/x', { cookie: directorA.cookie, body: { version: made.version } }), params({ id }));
    expect(await answerOf(noExit)).toEqual([409, 'INVALID_STATE']);
    const early = await postExit(
      request('POST', '/x', { cookie: directorA.cookie, body: { version: made.version, exitDate: '2024-12-31' } }),
      params({ id }),
    );
    expect(await answerOf(early)).toEqual([400, 'VALIDATION_ERROR']);
    const stale = await postExit(
      request('POST', '/x', { cookie: directorA.cookie, body: { version: made.version + 5, exitDate: in30Days } }),
      params({ id }),
    );
    expect(await answerOf(stale)).toEqual([409, 'VERSION_CONFLICT']);
  });

  it('assignments and the account link: missing right 403, overlap 409, end of the home hotel 409, not internal 422, linked already 409', async () => {
    const made = await createEmployee();
    const home = made.assignments[0] as { id: string; version: number };
    const id = made.id;
    const add = { unitId: unitA, unitDepartmentId: unitDepartment, functionValueId: fn('Zweite Stelle'), effectiveFrom: in30Days };
    const byDirector = await putAssignment(request('PUT', '/x', { cookie: directorA.cookie, body: add }), params({ id, aid: newId() }));
    expect(await answerOf(byDirector)).toEqual([403, 'PERMISSION_DENIED']);
    const sameHotel = await putAssignment(request('PUT', '/x', { cookie: admin.cookie, body: add }), params({ id, aid: newId() }));
    expect(await answerOf(sameHotel)).toEqual([409, 'PERIOD_OVERLAP']);
    const endHome = await endAssignment(
      request('POST', '/x', { cookie: directorA.cookie, body: { version: home.version, effectiveTo: in30Days } }),
      params({ id, aid: home.id }),
    );
    expect(await answerOf(endHome)).toEqual([409, 'INVALID_STATE']);
    const before = await patchAssignment(
      request('PATCH', '/x', {
        cookie: directorA.cookie,
        body: { version: home.version, effectiveFrom: '2024-06-01', unitDepartmentId: unitDepartment, functionValueId: fn('Früher') },
      }),
      params({ id, aid: home.id }),
    );
    expect(await answerOf(before)).toEqual([400, 'VALIDATION_ERROR']);
    const unknownRow = await endAssignment(
      request('POST', '/x', { cookie: directorA.cookie, body: { version: 1, effectiveTo: in30Days } }),
      params({ id, aid: newId() }),
    );
    expect(await answerOf(unknownRow)).toEqual([404, 'NOT_FOUND']);

    const office = await createUser({ kind: 'PAYROLL_OFFICE' });
    await assignRole(office, 'PO', unitA);
    const external = await putAccountLink(
      request('PUT', '/x', { cookie: admin.cookie, body: { version: made.version, userId: office } }),
      params({ id }),
    );
    expect(await answerOf(external)).toEqual([422, 'ACCOUNT_NOT_INTERNAL']);
    const linked = await putAccountLink(
      request('PUT', '/x', { cookie: admin.cookie, body: { version: made.version, userId: anna.id } }),
      params({ id }),
    );
    expect(linked.status).toBe(200);
    const second = await createEmployee();
    const twice = await putAccountLink(
      request('PUT', '/x', { cookie: admin.cookie, body: { version: second.version, userId: anna.id } }),
      params({ id: second.id }),
    );
    expect(await answerOf(twice)).toEqual([409, 'ACCOUNT_ALREADY_LINKED']);
    const unknown = await putAccountLink(
      request('PUT', '/x', { cookie: admin.cookie, body: { version: second.version, userId: newId() } }),
      params({ id: second.id }),
    );
    expect(await answerOf(unknown)).toEqual([404, 'NOT_FOUND']);
  });

  it('departments: code taken 409, in use 409, another hotel 404, stale version 409, no central right 403', async () => {
    const code = `RS${Date.now().toString(36).slice(-5)}`;
    const first = newId();
    expect(
      (await putDepartment(request('PUT', '/x', { cookie: admin.cookie, body: { code, name: 'Spa' } }), params({ id: first }))).status,
    ).toBe(201);
    const duplicate = await putDepartment(
      request('PUT', '/x', { cookie: admin.cookie, body: { code: code.toLowerCase(), name: 'Spa 2' } }),
      params({ id: newId() }),
    );
    expect(await answerOf(duplicate)).toEqual([409, 'DEPARTMENT_CODE_TAKEN']);
    const byDirector = await putDepartment(
      request('PUT', '/x', { cookie: directorA.cookie, body: { code: `${code}X`.slice(0, 10), name: 'Eigen' } }),
      params({ id: newId() }),
    );
    expect(await answerOf(byDirector)).toEqual([403, 'PERMISSION_DENIED']);
    const stale = await patchDepartment(
      request('PATCH', '/x', { cookie: admin.cookie, body: { version: 7, name: 'Wellness' } }),
      params({ id: first }),
    );
    expect(await answerOf(stale)).toEqual([409, 'VERSION_CONFLICT']);
    await createEmployee();
    const inUse = await putUnitDepartment(
      request('PUT', '/x', { cookie: directorA.cookie, body: { active: false } }),
      params({ id: unitA, did: departmentId }),
    );
    expect(await answerOf(inUse)).toEqual([409, 'DEPARTMENT_IN_USE']);
    const otherHotel = await putUnitDepartment(
      request('PUT', '/x', { cookie: directorA.cookie, body: { active: true } }),
      params({ id: unitB, did: departmentId }),
    );
    expect(await answerOf(otherHotel)).toEqual([404, 'NOT_FOUND']);
  });

  it("tasks: not this person's action 403, own work 403, wrong state 409, stale version 409, unknown task 404", async () => {
    const made = await createTask(ben.cookie, { reviewRequired: true, reviewerUserId: directorA.id });
    const id = made.id;
    const post = (handler: Handler, cookie: string, body: unknown) => handler(request('POST', '/x', { cookie, body }), params({ id }));
    expect(await answerOf(await post(startTask, ben.cookie, { version: made.version }))).toEqual([403, 'RECORD_OUT_OF_SCOPE']);
    expect(await answerOf(await post(reviewTask, directorA.cookie, { version: made.version, decision: 'APPROVE' }))).toEqual([
      409,
      'INVALID_STATE',
    ]);
    expect(await answerOf(await post(startTask, anna.cookie, { version: made.version + 3 }))).toEqual([409, 'VERSION_CONFLICT']);
    const handedIn = await data<{ version: number }>(await post(completeTask, anna.cookie, { version: made.version }));
    expect(await answerOf(await post(reviewTask, anna.cookie, { version: handedIn.version, decision: 'APPROVE' }))).toEqual([
      403,
      'RECORD_OUT_OF_SCOPE',
    ]);
    const noComment = await post(reviewTask, directorA.cookie, { version: handedIn.version, decision: 'RETURN', comment: '   ' });
    expect(await answerOf(noComment)).toEqual([400, 'VALIDATION_ERROR']);
    expect(await answerOf(await post(reopenTask, ben.cookie, { version: handedIn.version, reason: 'zu früh' }))).toEqual([
      409,
      'INVALID_STATE',
    ]);
    const unknown = await startTask(request('POST', '/x', { cookie: anna.cookie, body: { version: 1 } }), params({ id: newId() }));
    expect(await answerOf(unknown)).toEqual([404, 'NOT_FOUND']);
  });

  it('PATCH /tasks/:id with only the fields that change keeps the due day, the time and the description', async () => {
    const made = await createTask(ben.cookie, { description: 'Bis zum Frühstück', dueTime: '06:30' });
    const response = await patchTask(
      request('PATCH', '/x', { cookie: ben.cookie, body: { version: made.version, title: 'Neuer Titel', assigneeUserId: anna.id } }),
      params({ id: made.id }),
    );
    const changed = await data<{ dueOn: string | null; dueTime: string | null; description: string | null }>(response);
    expect([changed.dueOn, changed.dueTime, changed.description]).toEqual([in30Days, '06:30', 'Bis zum Frühstück']);
  });
});

// ── Account preferences, and the body limit ──────────────────────────────────

describe('review 03, routes: language, appearance and the body limit', () => {
  it('language and appearance: only offered values; the answer sets the cookies; nothing else can be written', async () => {
    const user = await signedIn('EMP', unitA);
    const patch = (body: unknown) => patchPreferences(request('PATCH', '/api/v1/account/preferences', { cookie: user.cookie, body }));
    for (const body of [{ theme: 'PINK' }, { theme: 'dark' }, { locale: 'x' }, { locale: 'de"; Path=/; x=' }, { defaultUnitId: 'RRA' }]) {
      expect((await patch(body)).status, JSON.stringify(body)).toBeGreaterThanOrEqual(400);
      expect((await patch(body)).status, JSON.stringify(body)).toBeLessThan(500);
    }
    const dark = await patch({ theme: 'DARK' });
    expect(dark.status).toBe(200);
    expect(dark.headers.getSetCookie().join(';')).toMatch(/ep_theme=dark/);
    const english = await patch({ locale: 'en' });
    expect(english.headers.getSetCookie().join(';')).toMatch(/ep_locale=en/);
    // A start hotel outside the own area is refused.
    expect((await patch({ defaultUnitId: unitB })).status).toBeGreaterThanOrEqual(400);
    const stored = await system(async (tx) => ({
      locale: (await tx.user.findUniqueOrThrow({ where: { id: user.id }, select: { locale: true } })).locale,
      ...(await tx.userPreference.findUniqueOrThrow({ where: { userId: user.id }, select: { theme: true, defaultUnitId: true } })),
    }));
    expect(stored).toEqual({ theme: 'DARK', locale: 'en', defaultUnitId: null });
  });

  // KNOWN-ISSUE: sign-in sets the language cookie but not the appearance cookie: on a device that has none, a saved dark or light choice is painted in the system's appearance first, on every full page load
  it.fails('sign-in sets the appearance cookie from the saved choice, as it does for the language', async () => {
    const user = await createUserWithPassword(PASSWORD);
    await assignRole(user.id, 'EMP', unitA);
    await system(async (tx) => {
      await tx.user.update({ where: { id: user.id }, data: { locale: 'en' } });
      await tx.userPreference.upsert({ where: { userId: user.id }, create: { userId: user.id, theme: 'DARK' }, update: { theme: 'DARK' } });
    });
    const response = await passwordSignIn(request('POST', '/api/v1/auth/password', { body: { email: user.email, password: PASSWORD } }));
    const cookies = response.headers.getSetCookie().join(';');
    expect(cookies).toMatch(/ep_locale=en/);
    expect(cookies).toMatch(/ep_theme=dark/);
  });

  // KNOWN-ISSUE: a configured body limit between 0 and 1 becomes 0, and every request with a body is refused
  it.fails('a configured body limit that rounds to nothing falls back to the default', () => {
    expect(bodyLimit('abc')).toBe(262_144);
    expect(bodyLimit('')).toBe(262_144);
    expect(bodyLimit('-5')).toBe(262_144);
    expect(bodyLimit('1000')).toBe(1000);
    expect(bodyLimit('0.5')).toBe(262_144);
  });
});
