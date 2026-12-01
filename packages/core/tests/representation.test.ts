// Build step 3, part 3b (docs/plans/employees.md): representation. A fixed substitute per person and hotel
// (RE-1); a representation by hand and by its times (RE-2); the substitute holds the person's delegable
// rights while it runs, never hr, payroll, admin or sensitive ones (RE-3); takes over the person's open
// tasks one by one (RE-4); the return summary when something happened (RS-1, RS-2).
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  acknowledgeReturnSummary,
  AppError,
  buildAuthContext,
  clearGrantCache,
  createDepartment,
  createEmployee,
  createTask,
  disconnectDb,
  endRepresentation,
  linkAccount,
  myRepresentations,
  myReturnSummary,
  newId,
  representationOf,
  runRepresentationTick,
  setFixedSubstitute,
  setUnitDepartment,
  startRepresentation,
  takeOverTask,
} from '../src';
import { berlinDate } from '../src/platform/dates';
import { stopSenderBoss } from '../src/platform/jobs';
import { ownerPool } from '../src/testing';
import { assignRole, createUnit, createUser, dayFromToday, functionValues, system } from './helpers';

const code = (error: unknown) => (error instanceof AppError ? error.code : `non-app-error: ${String(error).slice(0, 160)}`);
const answer = (promise: Promise<unknown>) =>
  promise.then(
    () => 'ok',
    (error: unknown) => code(error),
  );
const pool = ownerPool();
const tag = Date.now().toString(36).slice(-5);
let unit: string;
let other: string;
let superAdmin: string;
let director: string;
let principalEmployee: string;
let principal: string;
let substitute: string;
let outsider: string;
const sa = () => buildAuthContext(superAdmin);
const la = () => buildAuthContext(director);
const as = (userId: string, now?: Date) => buildAuthContext(userId, now ? { now } : {});
const today = () => berlinDate(new Date());

beforeAll(async () => {
  const functionId = (await functionValues(['Rezeption'])).Rezeption as string;
  unit = await createUnit('WRP');
  other = await createUnit('WRQ');
  superAdmin = await createUser();
  await assignRole(superAdmin, 'SA');
  director = await createUser();
  await assignRole(director, 'LA', unit);
  clearGrantCache();
  const department = await createDepartment(await sa(), newId(), { code: `R${tag}`.toUpperCase().slice(0, 10), name: `Vertretung ${tag}` });
  const unitDepartmentId = (await setUnitDepartment(await la(), unit, department.id, true)).inUnit?.unitDepartmentId as string;
  // The person who goes away: an assistant director of the hotel (more rights than the substitute).
  const employee = await createEmployee(await la(), newId(), {
    employeeNumber: `RP-${tag}`,
    firstName: 'Jonas',
    lastName: `Weg ${tag}`,
    email: `jonas-${newId()}@example.test`,
    phone: '+49 331 555 5000',
    entryDate: dayFromToday(-100),
    unitId: unit,
    unitDepartmentId,
    functionValueId: functionId,
  });
  principalEmployee = employee.id;
  principal = await createUser();
  await assignRole(principal, 'LA', unit);
  await linkAccount(await sa(), employee.id, { version: employee.version, userId: principal });
  substitute = await createUser();
  await assignRole(substitute, 'EMP', unit);
  outsider = await createUser();
  await assignRole(outsider, 'EMP', other);
  clearGrantCache();
});
beforeEach(() => clearGrantCache());
afterAll(async () => {
  await pool.end();
  await stopSenderBoss();
  await disconnectDb();
});

describe('the fixed substitute (RE-1)', () => {
  it('works in the hotel; one at a time; the same id twice is one entry', async () => {
    const input = { employeeId: principalEmployee, substituteUserId: outsider, validFrom: today(), coversTasksAndApprovals: true };
    expect(await answer(setFixedSubstitute(await la(), newId(), input))).toBe('SUBSTITUTE_NOT_IN_HOTEL');
    expect(await answer(setFixedSubstitute(await as(substitute), newId(), { ...input, substituteUserId: substitute }))).toBe('NOT_FOUND');
    const id = newId();
    const page = await setFixedSubstitute(await la(), id, { ...input, substituteUserId: substitute });
    expect(page.fixed).toMatchObject({ id, substitute: { userId: substitute }, validFrom: today(), validTo: null });
    expect((await setFixedSubstitute(await la(), id, { ...input, substituteUserId: substitute })).fixed?.id).toBe(id);
    // Review 05 fixes: nobody names themselves (decision 5c); a second entry from the same day corrects the
    // first, which is withdrawn (F-36); this line expected PERIOD_OVERLAP before.
    expect(await answer(setFixedSubstitute(await la(), newId(), { ...input, substituteUserId: director }))).toBe('VALIDATION_ERROR');
    const colleague = await createUser();
    await assignRole(colleague, 'EMP', unit);
    clearGrantCache();
    const corrected = await setFixedSubstitute(await la(), newId(), { ...input, substituteUserId: colleague });
    expect(corrected.fixed?.substitute.userId).toBe(colleague);
    const first = await system((tx) => tx.fixedSubstitute.findUniqueOrThrow({ where: { id }, select: { withdrawnAt: true } }));
    expect(first.withdrawnAt).not.toBeNull();
    // Corrected back, for the tests below.
    expect((await setFixedSubstitute(await la(), newId(), { ...input, substituteUserId: substitute })).fixed?.substitute.userId).toBe(
      substitute,
    );
    expect(page.excluded).toContain('rights-administration');
  });
});

describe('a representation (RE-2 to RE-4, RS-1, RS-2)', () => {
  it('gives the substitute the delegable rights while it runs; tasks are taken over; the person reads a summary', async () => {
    const before = await as(substitute);
    expect(before.grants.units.get(unit)?.get('tasks.manage')).toBeUndefined();
    const task = await createTask(await la(), newId(), {
      unitId: unit,
      title: `Bestellung ${tag}`,
      assigneeUserId: principal,
      dueOn: dayFromToday(2),
    });

    const id = newId();
    const page = await startRepresentation(await la(), id, {
      employeeId: principalEmployee,
      startsAt: new Date().toISOString(),
      endsAt: new Date(Date.now() + 30 * 86_400_000).toISOString(),
    });
    expect(page.representations[0]).toMatchObject({ id, status: 'ACTIVE', substitute: { userId: substitute } });
    // Review 05, F-41: no clearing of the rights cache here: starting raises the substitute's rights version,
    // which is what renews their rights on the next request.
    const during = await as(substitute);
    expect(during.grants.units.get(unit)?.get('tasks.manage')).toMatchObject({ actingFor: principal });
    // Never the areas of AUTH-17.
    for (const key of ['hr.employee_edit', 'hr.salary_view', 'admin.substitutes_manage', 'admin.users_manage']) {
      expect(during.grants.units.get(unit)?.get(key), key).toBeUndefined();
    }

    const mine = await myRepresentations(during);
    expect(mine[0]?.tasks.map((row) => row.id)).toContain(task.id);
    await takeOverTask(during, id, task.id);
    expect(await answer(takeOverTask(during, id, task.id))).toBe('INVALID_STATE');
    expect(await answer(takeOverTask(await as(outsider), id, task.id))).toBe('NOT_FOUND');
    const moved = await system((tx) => tx.task.findUniqueOrThrow({ where: { id: task.id }, select: { assigneeUserId: true } }));
    expect(moved.assigneeUserId).toBe(substitute);

    const current = (await representationOf(await la(), principalEmployee)).representations.find((row) => row.id === id);
    await endRepresentation(await la(), id, { version: current?.version ?? 1 });
    // Ending raises it again: the next request has the substitute's own rights only.
    expect((await as(substitute)).grants.units.get(unit)?.get('tasks.manage')).toBeUndefined();
    // The taken-over task stays with the substitute (AUTH-20).
    expect(
      (await system((tx) => tx.task.findUniqueOrThrow({ where: { id: task.id }, select: { assigneeUserId: true } }))).assigneeUserId,
    ).toBe(substitute);

    const summary = await myReturnSummary(await as(principal));
    expect(summary?.takenOver.map((item) => item.id)).toEqual([task.id]);
    expect(await myReturnSummary(await as(substitute))).toBeNull();
    await acknowledgeReturnSummary(await as(principal), summary?.id as string);
    expect(await myReturnSummary(await as(principal))).toBeNull();
  });

  it('starts and ends at its times; without anything taken over there is no summary; a reminder comes once', async () => {
    const id = newId();
    const start = new Date(Date.now() + 3_600_000);
    const end = new Date(Date.now() + 3 * 3_600_000);
    const page = await startRepresentation(await la(), id, {
      employeeId: principalEmployee,
      startsAt: start.toISOString(),
      endsAt: end.toISOString(),
    });
    expect(page.representations.find((row) => row.id === id)?.status).toBe('SCHEDULED');
    expect((await runRepresentationTick(new Date(Date.now() + 2 * 3_600_000))).started).toBe(1);
    expect((await runRepresentationTick(new Date(Date.now() + 2 * 3_600_000))).started).toBe(0);
    expect((await runRepresentationTick(new Date(Date.now() + 4 * 3_600_000))).ended).toBe(1);
    expect(await myReturnSummary(await as(principal))).toBeNull();

    // RS-2: a summary shown and not confirmed is reminded once.
    const summaryId = newId();
    await system((tx) =>
      tx.returnSummary.create({
        data: {
          id: summaryId,
          userId: principal,
          periodFrom: new Date(Date.now() - 86_400_000),
          periodTo: new Date(),
          representationIds: [id],
          content: { substitute: 'Test', takenOver: [], actions: [] },
          firstShownAt: new Date(Date.now() - 2 * 86_400_000),
        },
      }),
    );
    expect((await runRepresentationTick()).reminded).toBe(1);
    expect((await runRepresentationTick()).reminded).toBe(0);
  });
});
