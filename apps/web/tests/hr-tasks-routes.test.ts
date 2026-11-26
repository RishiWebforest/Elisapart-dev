// The routes of the first slices of employees and tasks: wiring, validation, the id rule for creates
// and the answers for missing rights. The rules themselves are tested in
// packages/core/tests/employees.test.ts and tasks.test.ts.
import { disconnectDb, newId } from '@elisapart/core';
import { stopSenderBoss } from '@elisapart/core/jobs';
import { assignRole, createUnit, createUserWithPassword, dayFromToday, functionValues } from '@elisapart/core/testing';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PUT as putDepartment } from '../app/api/v1/admin/departments/[id]/route';
import { GET as listDepartments } from '../app/api/v1/admin/departments/route';
import { POST as postExit } from '../app/api/v1/admin/employees/[id]/exit/route';
import { GET as getEmployee, PATCH as patchEmployee, PUT as putEmployee } from '../app/api/v1/admin/employees/[id]/route';
import { GET as listEmployees } from '../app/api/v1/admin/employees/route';
import { PUT as putUnitDepartment } from '../app/api/v1/admin/units/[id]/departments/[did]/route';
import { POST as passwordSignIn } from '../app/api/v1/auth/password/route';
import { GET as listAssignees } from '../app/api/v1/task-assignees/route';
import { POST as completeTask } from '../app/api/v1/tasks/[id]/complete/route';
import { POST as reviewTask } from '../app/api/v1/tasks/[id]/review/route';
import { GET as getTask, PUT as putTask } from '../app/api/v1/tasks/[id]/route';
import { GET as listTasks } from '../app/api/v1/tasks/route';

const ORIGIN = 'http://localhost:3000';
const PASSWORD = 'correct horse battery';
let unitA: string;
let unitB: string;
let admin: string;
let directorA: string;
let directorB: string;
let employee: { cookie: string; id: string };
let unitDepartment: string;

const request = (method: string, path: string, options: { body?: unknown; cookie?: string } = {}) =>
  new Request(`${ORIGIN}${path}`, {
    method,
    headers: { origin: ORIGIN, 'content-type': 'application/json', ...(options.cookie ? { cookie: options.cookie } : {}) },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });

async function signedIn(role: string, unit?: string) {
  const user = await createUserWithPassword(PASSWORD);
  await assignRole(user.id, role, unit);
  const response = await passwordSignIn(request('POST', '/api/v1/auth/password', { body: { email: user.email, password: PASSWORD } }));
  const cookie = response.headers
    .getSetCookie()
    .map((c) => c.split(';')[0])
    .join('; ');
  return { cookie, id: user.id };
}

const params = <T extends Record<string, string>>(value: T) => ({ params: Promise.resolve(value) });
const errorCode = async (response: Response) => ((await response.json()) as { error: { code: string } }).error.code;
const data = async <T>(response: Response) => ((await response.json()) as { data: T }).data;

const person = (overrides: Record<string, unknown> = {}) => ({
  employeeNumber: `RT-${newId()}`.slice(0, 20),
  firstName: 'Jonas',
  lastName: 'Richter',
  email: `jonas-${newId()}@example.test`,
  phone: '+49 331 555 1004',
  entryDate: '2025-01-01',
  unitId: unitA,
  unitDepartmentId: unitDepartment,
  functionValueId: fn('Rezeption'),
  ...overrides,
});

/** E-10: an employee's function is a value of the list `employee-function`; the ones this file uses, by name. */
let functions: Record<string, string> = {};
const fn = (label: string) => functions[label] as string;

beforeAll(async () => {
  functions = await functionValues(['Rezeption']);
  unitA = await createUnit('HTA');
  unitB = await createUnit('HTB');
  admin = (await signedIn('SA')).cookie;
  directorA = (await signedIn('LA', unitA)).cookie;
  directorB = (await signedIn('LA', unitB)).cookie;
  employee = await signedIn('EMP', unitA);
  const departmentId = newId();
  const created = await putDepartment(
    request('PUT', `/api/v1/admin/departments/${departmentId}`, {
      cookie: admin,
      body: { code: `R${Date.now().toString(36).slice(-5)}`, name: 'Front Office (routes)' },
    }),
    params({ id: departmentId }),
  );
  expect(created.status).toBe(201);
  const switched = await putUnitDepartment(
    request('PUT', `/api/v1/admin/units/${unitA}/departments/${departmentId}`, { cookie: directorA, body: { active: true } }),
    params({ id: unitA, did: departmentId }),
  );
  unitDepartment = (await data<{ inUnit: { unitDepartmentId: string } }>(switched)).inUnit.unitDepartmentId;
});
afterAll(async () => {
  await stopSenderBoss();
  await disconnectDb();
});

describe('employee and department routes', () => {
  it('a signed-out caller is refused on every route', async () => {
    const id = newId();
    expect((await listEmployees(request('GET', '/api/v1/admin/employees'))).status).toBe(401);
    expect((await getEmployee(request('GET', `/api/v1/admin/employees/${id}`), params({ id }))).status).toBe(401);
    expect((await putEmployee(request('PUT', `/api/v1/admin/employees/${id}`, { body: person() }), params({ id }))).status).toBe(401);
    expect((await listDepartments(request('GET', '/api/v1/admin/departments'))).status).toBe(401);
  });

  it('create: 201 with the record, the list holds it, a create needs a version 7 id and valid fields', async () => {
    const id = newId();
    const created = await putEmployee(
      request('PUT', `/api/v1/admin/employees/${id}`, { cookie: directorA, body: person({ lastName: 'Routentest' }) }),
      params({ id }),
    );
    expect(created.status).toBe(201);
    const list = await listEmployees(request('GET', `/api/v1/admin/employees?unitId=${unitA}&q=Routentest`, { cookie: directorA }));
    const body = (await list.json()) as { data: { items: { id: string }[] }; meta: { pagination: { total: number } } };
    expect(body.data.items.map((row) => row.id)).toEqual([id]);
    expect(body.meta.pagination.total).toBe(1);

    const v4 = randomUUID();
    const refused = await putEmployee(
      request('PUT', `/api/v1/admin/employees/${v4}`, { cookie: directorA, body: person() }),
      params({ id: v4 }),
    );
    expect([refused.status, await errorCode(refused)]).toEqual([400, 'VALIDATION_ERROR']);
    const other = newId();
    const invalid = await putEmployee(
      request('PUT', `/api/v1/admin/employees/${other}`, {
        cookie: directorA,
        body: person({ email: 'not-an-address', entryDate: '01.01.2025', phone: '' }),
      }),
      params({ id: other }),
    );
    const details = ((await invalid.json()) as { error: { details: { field: string }[] } }).error.details.map((d) => d.field).sort();
    expect(details).toEqual(['body.email', 'body.entryDate', 'body.phone']);
  });

  it("another hotel's director and an employee get the answers of the rules", async () => {
    const id = newId();
    await putEmployee(request('PUT', `/api/v1/admin/employees/${id}`, { cookie: directorA, body: person() }), params({ id }));
    const foreign = await getEmployee(request('GET', `/api/v1/admin/employees/${id}`, { cookie: directorB }), params({ id }));
    expect([foreign.status, await errorCode(foreign)]).toEqual([404, 'NOT_FOUND']);
    const exit = await postExit(
      request('POST', `/api/v1/admin/employees/${id}/exit`, { cookie: directorB, body: { version: 1, exitDate: '2027-01-31' } }),
      params({ id }),
    );
    expect(exit.status).toBe(404);
    const stale = await patchEmployee(
      request('PATCH', `/api/v1/admin/employees/${id}`, { cookie: directorA, body: { ...person(), unitId: undefined, version: 99 } }),
      params({ id }),
    );
    expect([stale.status, await errorCode(stale)]).toEqual([409, 'VERSION_CONFLICT']);
    const newOne = newId();
    const byEmployee = await putEmployee(
      request('PUT', `/api/v1/admin/employees/${newOne}`, { cookie: employee.cookie, body: person() }),
      params({ id: newOne }),
    );
    expect([byEmployee.status, await errorCode(byEmployee)]).toEqual([403, 'PERMISSION_DENIED']);
    const wrongHotel = await listEmployees(request('GET', `/api/v1/admin/employees?unitId=${unitA}`, { cookie: directorB }));
    expect([wrongHotel.status, await errorCode(wrongHotel)]).toEqual([403, 'UNIT_OUT_OF_SCOPE']);
  });
});

describe('task routes', () => {
  // Computed, never written out: a fixed date turns from "upcoming" into "today" and "overdue" as the clock passes it.
  const inAWeek = dayFromToday(7);
  const task = (overrides: Record<string, unknown> = {}) => ({
    unitId: unitA,
    title: 'Schlüsselkasten prüfen',
    assigneeUserId: employee.id,
    dueOn: inAWeek,
    ...overrides,
  });

  it('a signed-out caller is refused', async () => {
    const id = newId();
    expect((await listTasks(request('GET', '/api/v1/tasks'))).status).toBe(401);
    expect((await putTask(request('PUT', `/api/v1/tasks/${id}`, { body: task() }), params({ id }))).status).toBe(401);
    expect((await listAssignees(request('GET', `/api/v1/task-assignees?unitId=${unitA}`))).status).toBe(401);
  });

  it('create, read, hand in, review: status codes and bodies', async () => {
    const id = newId();
    const created = await putTask(
      request('PUT', `/api/v1/tasks/${id}`, { cookie: directorA, body: task({ reviewRequired: true }) }),
      params({ id }),
    );
    expect(created.status).toBe(201);
    const made = await data<{ number: string; version: number }>(created);
    expect(made.number).toMatch(/^HTA-TSK-\d{4}-\d{5}$/);

    const mine = await listTasks(request('GET', '/api/v1/tasks?tab=upcoming', { cookie: employee.cookie }));
    expect((await data<{ items: { id: string }[] }>(mine)).items.map((t) => t.id)).toContain(id);

    const handedIn = await completeTask(
      request('POST', `/api/v1/tasks/${id}/complete`, { cookie: employee.cookie, body: { version: made.version } }),
      params({ id }),
    );
    const waiting = await data<{ status: string; version: number }>(handedIn);
    expect(waiting.status).toBe('FOR_REVIEW');
    const own = await reviewTask(
      request('POST', `/api/v1/tasks/${id}/review`, { cookie: employee.cookie, body: { version: waiting.version, decision: 'APPROVE' } }),
      params({ id }),
    );
    expect([own.status, await errorCode(own)]).toEqual([403, 'RECORD_OUT_OF_SCOPE']);
    const noComment = await reviewTask(
      request('POST', `/api/v1/tasks/${id}/review`, { cookie: directorA, body: { version: waiting.version, decision: 'RETURN' } }),
      params({ id }),
    );
    expect([noComment.status, await errorCode(noComment)]).toEqual([400, 'VALIDATION_ERROR']);
    const approved = await reviewTask(
      request('POST', `/api/v1/tasks/${id}/review`, { cookie: directorA, body: { version: waiting.version, decision: 'APPROVE' } }),
      params({ id }),
    );
    expect((await data<{ status: string }>(approved)).status).toBe('COMPLETED');
  });

  it("validation, the id rule, another hotel's caller and an unknown tab", async () => {
    const id = newId();
    const empty = await putTask(
      request('PUT', `/api/v1/tasks/${id}`, { cookie: directorA, body: task({ title: '  ', dueOn: 'tomorrow', dueTime: '25:00' }) }),
      params({ id }),
    );
    const fields = ((await empty.json()) as { error: { details: { field: string }[] } }).error.details.map((d) => d.field).sort();
    expect(fields).toEqual(['body.dueOn', 'body.dueTime', 'body.title']);
    const timedId = newId();
    const timed = await putTask(
      request('PUT', `/api/v1/tasks/${timedId}`, { cookie: directorA, body: task({ dueTime: '14:30' }) }),
      params({ id: timedId }),
    );
    expect(await data<{ dueOn: string; dueTime: string }>(timed)).toMatchObject({ dueOn: inAWeek, dueTime: '14:30' });
    const v4 = randomUUID();
    expect((await putTask(request('PUT', `/api/v1/tasks/${v4}`, { cookie: directorA, body: task() }), params({ id: v4 }))).status).toBe(
      400,
    );

    const real = newId();
    await putTask(request('PUT', `/api/v1/tasks/${real}`, { cookie: directorA, body: task() }), params({ id: real }));
    const foreign = await getTask(request('GET', `/api/v1/tasks/${real}`, { cookie: directorB }), params({ id: real }));
    expect([foreign.status, await errorCode(foreign)]).toEqual([404, 'NOT_FOUND']);
    const people = await listAssignees(request('GET', `/api/v1/task-assignees?unitId=${unitA}`, { cookie: directorB }));
    expect([people.status, await errorCode(people)]).toEqual([403, 'UNIT_OUT_OF_SCOPE']);
    // The people to pick from come in parts with a marker (rule PK-1); the request check names what is wrong.
    const offered = await listAssignees(request('GET', `/api/v1/task-assignees?unitId=${unitA}&limit=1`, { cookie: directorA }));
    const offeredBody = (await offered.json()) as { data: { userId: string }[]; meta: { nextCursor: string | null } };
    expect(offeredBody.data).toHaveLength(1);
    expect(offeredBody.meta.nextCursor).toEqual(expect.any(String));
    const next = await listAssignees(
      request('GET', `/api/v1/task-assignees?unitId=${unitA}&limit=1&cursor=${offeredBody.meta.nextCursor}`, { cookie: directorA }),
    );
    expect(((await next.json()) as typeof offeredBody).data[0]?.userId).not.toBe(offeredBody.data[0]?.userId);
    for (const query of ['limit=0', 'limit=51', 'cursor=abc', `q=${'q'.repeat(101)}`])
      expect(
        (await listAssignees(request('GET', `/api/v1/task-assignees?unitId=${unitA}&${query}`, { cookie: directorA }))).status,
        query,
      ).toBe(400);
    expect((await listTasks(request('GET', '/api/v1/tasks?tab=everything', { cookie: directorA }))).status).toBe(400);
    const stranger = newId();
    const outside = await putTask(
      request('PUT', `/api/v1/tasks/${stranger}`, { cookie: directorA, body: task({ assigneeUserId: (await signedIn('EMP', unitB)).id }) }),
      params({ id: stranger }),
    );
    expect([outside.status, await errorCode(outside)]).toEqual([422, 'ASSIGNEE_NOT_IN_HOTEL']);
  });
});
