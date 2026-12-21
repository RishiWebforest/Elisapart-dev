// Build step 3, part 3a (docs/plans/employees.md): onboarding (ON-1 to ON-3) and offboarding (OF-1 to
// OF-5), with the hourly job `hr.tick`.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  AppError,
  buildAuthContext,
  cancelExit,
  changeSalary,
  changeTerms,
  clearGrantCache,
  createDepartment,
  createEmployee,
  createMasterValue,
  createTask,
  deactivateNow,
  disconnectDb,
  finishOnboarding,
  getEmployee,
  linkAccount,
  markOnboardingItem,
  newId,
  offboardingOf,
  onboardingOf,
  runLifecycleTick,
  setExitDate,
  setUnitDepartment,
  setWorkingTimeModelValues,
  type CreateEmployeeInput,
} from '../src';
import { stopSenderBoss } from '../src/platform/jobs';
import { ownerPool, ownerQuery } from '../src/testing';
import { assignRole, createUnit, createUser, dayFromToday, functionValues, system } from './helpers';

const day = dayFromToday;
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
let director: string;
let departmentId: string;
let functionId: string;
let model: string;
let counter = 0;
const sa = () => buildAuthContext(superAdmin);
const la = () => buildAuthContext(director);
const person = (overrides: Partial<CreateEmployeeInput> = {}): CreateEmployeeInput => ({
  employeeNumber: `LC-${tag}-${(counter += 1)}`,
  firstName: 'Olga',
  lastName: `Wechsel ${counter}`,
  email: `olga-${newId()}@example.test`,
  phone: '+49 331 555 4000',
  entryDate: day(-100),
  unitId: unit,
  unitDepartmentId: departmentId,
  functionValueId: functionId,
  ...overrides,
});
/** Runs the waiting fan-out jobs of a record, as the worker would between two runs of the hourly job. */
async function deliver(recordId: string) {
  const { runFanout } = await import('../src/platform/notifications/fanout.service');
  const waiting = await ownerQuery<{ data: unknown }>(
    pool,
    `SELECT data FROM pgboss.job WHERE name = 'notifications.fanout' AND data->>'recordId' = $1 AND state = 'created'`,
    [recordId],
  );
  for (const job of waiting) await runFanout(job.data as never);
}
const jobs = (event: string, recordId: string) =>
  ownerQuery<{ n: number }>(
    pool,
    `SELECT count(*)::int AS n FROM pgboss.job WHERE name = 'notifications.fanout' AND data->>'event' = $1 AND data->>'recordId' = $2`,
    [event, recordId],
  ).then((rows) => rows[0]?.n ?? 0);

beforeAll(async () => {
  functionId = (await functionValues(['Rezeption'])).Rezeption as string;
  unit = await createUnit('WLA');
  superAdmin = await createUser();
  await assignRole(superAdmin, 'SA');
  director = await createUser();
  await assignRole(director, 'LA', unit);
  clearGrantCache();
  const department = await createDepartment(await sa(), newId(), { code: `L${tag}`.toUpperCase().slice(0, 10), name: `Wechsel ${tag}` });
  departmentId = (await setUnitDepartment(await la(), unit, department.id, true)).inUnit?.unitDepartmentId as string;
  model = (await createMasterValue(await sa(), newId(), { listKey: 'working-time-model', label: `Lebenslauf ${tag}` })).id;
  await setWorkingTimeModelValues(await sa(), model, { weeklyMinutes: 2400, workdaysPerWeek: 5, defaultAnnualLeaveDays: 28, version: 0 });
});
beforeEach(() => clearGrantCache());
afterAll(async () => {
  await pool.end();
  await stopSenderBoss();
  await disconnectDb();
});

describe('onboarding (ON-1 to ON-3)', () => {
  it('a new employee starts in onboarding; the checklist comes from the record; finishing needs every item', async () => {
    const employee = await createEmployee(await la(), newId(), person());
    expect(employee.status).toBe('ONBOARDING');
    let list = await onboardingOf(await la(), employee.id);
    expect(list.items.filter((item) => !item.done).map((item) => item.key)).toEqual(
      expect.arrayContaining(['account', 'invitation', 'role', 'working-time', 'leave', 'salary']),
    );
    expect(list.may.finish).toBe(false);
    expect(await answer(finishOnboarding(await la(), employee.id, { version: employee.version }))).toBe('CHECKLIST_INCOMPLETE');

    // The account, its role, the working time with leave.
    const account = await createUser();
    await assignRole(account, 'EMP', unit);
    const linked = await linkAccount(await sa(), employee.id, { version: employee.version, userId: account });
    const terms = await changeTerms(await la(), employee.id, newId(), {
      effectiveFrom: employee.entryDate,
      workingTimeModelId: model,
      jobTicket: false,
      jobBike: false,
    });
    // ON-2: the salary always applies; a document that does not apply is marked with a reason.
    expect(await answer(markOnboardingItem(await la(), employee.id, 'salary', { version: terms.version, reason: 'Später' }))).toBe(
      'VALIDATION_ERROR',
    );
    list = await onboardingOf(await la(), employee.id);
    let version = list.version;
    for (const item of list.items.filter((entry) => entry.key.startsWith('document:'))) {
      list = await markOnboardingItem(await la(), employee.id, item.key, { version, reason: 'Liegt in Papierform vor' });
      version = list.version;
    }
    expect(list.items.filter((item) => !item.done && item.notApplicable === null).map((item) => item.key)).toEqual(['salary']);
    expect(linked.account).not.toBeNull();

    // ON-3: only the salary missing: the Super Admin is told once, also when the job runs twice.
    await runLifecycleTick(undefined, { only: [employee.id] });
    await deliver(employee.id);
    await runLifecycleTick(undefined, { only: [employee.id] });
    expect(await jobs('hr.onboarding.salary-missing', employee.id)).toBe(1);

    await changeSalary(await sa(), employee.id, newId(), { effectiveFrom: employee.entryDate, monthlyGrossCents: 260_000 });
    list = await onboardingOf(await la(), employee.id);
    expect(list.may.finish).toBe(true);
    const done = await finishOnboarding(await la(), employee.id, { version: list.version });
    expect(done.status).toBe('ACTIVE');
    expect(await answer(finishOnboarding(await la(), employee.id, { version: done.version }))).toBe('INVALID_STATE');
    expect((await onboardingOf(await la(), employee.id)).onboardedAt).not.toBeNull();
  });
});

describe('offboarding (OF-1 to OF-5)', () => {
  async function leaver(exitInDays: number) {
    const employee = await createEmployee(await la(), newId(), person({ entryDate: day(-200) }));
    const account = await createUser();
    await assignRole(account, 'EMP', unit);
    const linked = await linkAccount(await sa(), employee.id, { version: employee.version, userId: account });
    await createTask(await la(), newId(), { unitId: unit, title: `Übergabe ${tag}`, assigneeUserId: account, dueOn: day(3) });
    // Review 05 fixes, decision 7: an exit whose deactivation day has passed needs the Super Admin.
    const leaving = await setExitDate(exitInDays < -14 ? await sa() : await la(), employee.id, {
      version: linked.version,
      exitDate: day(exitInDays),
      ...(exitInDays < 0 ? { reason: 'Nachgetragen' } : {}),
    });
    return { employee: leaving, account };
  }

  it('shows the open checks and the day of deactivation; tells who manages offboarding once per lead time', async () => {
    const { employee } = await leaver(5);
    const view = await offboardingOf(await la(), employee.id);
    expect(view.exitDate).toBe(day(5));
    expect(view.deactivationOn).toBe(day(19));
    expect(view.checks.find((check) => check.key === 'tasks')?.count).toBe(1);
    expect(view.checks.find((check) => check.key === 'roles')?.count).toBe(1);
    expect(view.checks.find((check) => check.key === 'day-account')).toMatchObject({ count: null, laterStep: 6 });
    expect(view.may.deactivateNow).toBe(false);
    expect((await offboardingOf(await sa(), employee.id)).may.deactivateNow).toBe(true);
    await runLifecycleTick(undefined, { only: [employee.id] });
    await deliver(employee.id);
    await runLifecycleTick(undefined, { only: [employee.id] });
    // Both lead times (28 and 7 days) have come: one message each, not one per run.
    expect(await jobs('hr.offboarding.alert', employee.id)).toBe(2);
    // The alert goes to everyone who manages offboarding: in the full suite every Super Admin another file
    // made (over 200), one rights build each, so under load the fan-out takes longer than the default.
  }, 60_000);

  it('the job deactivates the person after the exit and the delay: account and roles; nothing is deleted', async () => {
    const { employee, account } = await leaver(-20);
    const ran = await runLifecycleTick(undefined, { only: [employee.id] });
    expect(ran.deactivated).toBeGreaterThanOrEqual(1);
    expect((await getEmployee(await sa(), employee.id)).status).toBe('DEACTIVATED');
    const user = await system((tx) =>
      tx.user.findUniqueOrThrow({ where: { id: account }, select: { status: true, deactivationReason: true } }),
    );
    expect(user).toEqual({ status: 'DEACTIVATED', deactivationReason: 'OFFBOARDING' });
    const roles = await system((tx) => tx.roleAssignment.count({ where: { userId: account, endedAt: null } }));
    expect(roles).toBe(0);
    // Review 06, F-24: "nothing is deleted": the record, the account and the ended roles are all still there.
    const kept = await system(async (tx) => ({
      employee: await tx.employee.count({ where: { id: employee.id } }),
      account: await tx.user.count({ where: { id: account } }),
      endedRoles: await tx.roleAssignment.count({ where: { userId: account, endedAt: { not: null } } }),
    }));
    expect(kept).toEqual({ employee: 1, account: 1, endedRoles: 1 });
    // OF-5: after the deactivation the exit cannot be taken back here.
    const after = await getEmployee(await sa(), employee.id);
    expect(await answer(cancelExit(await sa(), employee.id, { version: after.version }))).toBe('INVALID_STATE');
    expect((await runLifecycleTick(undefined, { only: [employee.id] })).deactivated).toBe(0);
  });

  it('the Super Admin deactivates at once with a reason; a hotel director may not', async () => {
    const { employee } = await leaver(30);
    expect(await answer(deactivateNow(await la(), employee.id, { version: employee.version, reason: 'Sofort' }))).toBe('PERMISSION_DENIED');
    expect(await answer(deactivateNow(await sa(), employee.id, { version: employee.version, reason: ' ' }))).toBe('VALIDATION_ERROR');
    const done = await deactivateNow(await sa(), employee.id, { version: employee.version, reason: 'Fristlose Kündigung' });
    expect(done.status).toBe('DEACTIVATED');
  });
});
