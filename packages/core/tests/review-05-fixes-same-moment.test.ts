// Review 05 fixes, F-41: the same-moment tests the lock table of AGENT.md names for onboarding, offboarding and
// representation. Each sends two requests while the lock they both need is held, then lets them go together.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  AppError,
  buildAuthContext,
  clearGrantCache,
  createDepartment,
  createEmployee,
  createTask,
  deactivateNow,
  disconnectDb,
  linkAccount,
  newId,
  setUnitDepartment,
  startRepresentation,
  takeOverTask,
  type CreateEmployeeInput,
} from '../src';
import { stopSenderBoss } from '../src/platform/jobs';
import { ownerPool } from '../src/testing';
import { assignRole, atTheSameMoment, createUnit, createUser, dayFromToday, functionValues, system } from './helpers';

const code = (error: unknown) => (error instanceof AppError ? error.code : `non-app-error: ${String(error).slice(0, 160)}`);
const answer = (promise: Promise<unknown>) =>
  promise.then(
    () => 'ok',
    (error: unknown) => code(error),
  );
const pool = ownerPool();
const tag = Date.now().toString(36).slice(-5);
let unit: string;
let superAdmin: string;
let departmentId: string;
let functionId: string;
let counter = 0;
const as = (userId: string) => buildAuthContext(userId);
const person = (overrides: Partial<CreateEmployeeInput> = {}): CreateEmployeeInput => ({
  employeeNumber: `SM-${tag}-${(counter += 1)}`,
  firstName: 'Sina',
  lastName: `Moment ${counter}`,
  email: `sina-${newId()}@example.test`,
  phone: '+49 331 555 5000',
  entryDate: dayFromToday(-100),
  unitId: unit,
  unitDepartmentId: departmentId,
  functionValueId: functionId,
  ...overrides,
});

/** An employee of the hotel with an account (hotel director) linked to them. */
async function withAccount() {
  const employee = await createEmployee(await as(superAdmin), newId(), person());
  const user = await createUser();
  await assignRole(user, 'LA', unit);
  await linkAccount(await as(superAdmin), employee.id, { version: employee.version, userId: user });
  clearGrantCache();
  return { employee, user };
}

beforeAll(async () => {
  functionId = (await functionValues(['Rezeption'])).Rezeption as string;
  unit = await createUnit('WMA');
  superAdmin = await createUser();
  await assignRole(superAdmin, 'SA');
  clearGrantCache();
  const department = await createDepartment(await as(superAdmin), newId(), {
    code: `M${tag}`.toUpperCase().slice(0, 10),
    name: `Moment ${tag}`,
  });
  departmentId = (await setUnitDepartment(await as(superAdmin), unit, department.id, true)).inUnit?.unitDepartmentId as string;
});
beforeEach(() => clearGrantCache());
afterAll(async () => {
  await pool.end();
  await stopSenderBoss();
  await disconnectDb();
});

describe('review 05 fixes: requests at the same moment (the lock table of AGENT.md)', () => {
  it('"deactivate now" twice at the same moment: one deactivates, the other is told', async () => {
    const { employee } = await withAccount();
    const { version } = await system((tx) => tx.employee.findUniqueOrThrow({ where: { id: employee.id }, select: { version: true } }));
    const ctx = await as(superAdmin);
    const answers = await atTheSameMoment(
      (tx) => tx.$queryRaw`SELECT id FROM employees WHERE id = ${employee.id}::uuid FOR UPDATE`,
      [
        () => answer(deactivateNow(ctx, employee.id, { version, reason: 'Gleichzeitig 1' })),
        () => answer(deactivateNow(ctx, employee.id, { version, reason: 'Gleichzeitig 2' })),
      ],
    );
    expect(answers.filter((a) => a === 'ok')).toHaveLength(1);
    expect(answers.filter((a) => a !== 'ok')[0]).toMatch(/^(VERSION_CONFLICT|INVALID_STATE)$/);
  });

  it('two representations of one person at the same moment: one starts, the other overlaps', async () => {
    const { employee } = await withAccount();
    const substitute = await createUser();
    await assignRole(substitute, 'EMP', unit);
    clearGrantCache();
    const ctx = await as(superAdmin);
    const input = {
      employeeId: employee.id,
      substituteUserId: substitute,
      startsAt: new Date().toISOString(),
      endsAt: new Date(Date.now() + 10 * 86_400_000).toISOString(),
    };
    const answers = await atTheSameMoment(
      (tx) => tx.$queryRaw`SELECT id FROM users WHERE id = ${substitute}::uuid FOR UPDATE`,
      [() => answer(startRepresentation(ctx, newId(), input)), () => answer(startRepresentation(ctx, newId(), input))],
    );
    expect([...answers].sort()).toEqual(['PERIOD_OVERLAP', 'ok']);
    const running = await system((tx) => tx.representation.count({ where: { substituteUserId: substitute, status: 'ACTIVE' } }));
    expect(running).toBe(1);
  });

  it('"take over" of one task twice at the same moment: the task moves once', async () => {
    const { employee, user } = await withAccount();
    const substitute = await createUser();
    await assignRole(substitute, 'EMP', unit);
    clearGrantCache();
    const representationId = newId();
    await startRepresentation(await as(superAdmin), representationId, {
      employeeId: employee.id,
      substituteUserId: substitute,
      startsAt: new Date().toISOString(),
      endsAt: new Date(Date.now() + 10 * 86_400_000).toISOString(),
    });
    const task = await createTask(await as(superAdmin), newId(), {
      unitId: unit,
      title: `Moment ${tag}`,
      assigneeUserId: user,
      dueOn: dayFromToday(2),
    });
    clearGrantCache();
    const ctx = await as(substitute);
    const answers = await atTheSameMoment(
      (tx) => tx.$queryRaw`SELECT id FROM tasks WHERE id = ${task.id}::uuid FOR UPDATE`,
      [() => answer(takeOverTask(ctx, representationId, task.id)), () => answer(takeOverTask(ctx, representationId, task.id))],
    );
    expect([...answers].sort()).toEqual(['INVALID_STATE', 'ok']);
    const items = await system((tx) => tx.representationItem.count({ where: { representationId, entityId: task.id } }));
    expect(items).toBe(1);
  });
});
