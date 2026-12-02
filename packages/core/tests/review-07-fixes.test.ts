// Review 07 fixes (docs/plans/review-07-fixes.md): the points the review only reported (R), each shown by a
// test before its fix, as the plan asks. A point that does not reproduce is written down in the plan's status
// block and not changed. The probes of the review itself are in review-07-a.test.ts and review-07-b.test.ts.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  AppError,
  buildAuthContext,
  clearGrantCache,
  createDepartment,
  createEmployee,
  disconnectDb,
  getEmployee,
  grantRight,
  linkAccount,
  newId,
  setDepartmentHead,
  setExitDate,
  setUnitDepartment,
  type CreateEmployeeInput,
} from '../src';
import { withScope, systemScope } from '../src/db/scope';
import { SYSTEM_ACTOR } from '../src/platform/actor';
import { stopSenderBoss } from '../src/platform/jobs';
import { HR_SETTINGS } from '../src/platform/settings/catalogue';
import { getSetting, setSetting } from '../src/platform/settings/settings.service';
import { assignRole, createUnit, createUser, dayFromToday, functionValues } from './helpers';

const day = dayFromToday;
const code = (error: unknown) => (error instanceof AppError ? error.code : `non-app-error: ${String(error).slice(0, 160)}`);
const answer = (promise: Promise<unknown>) => promise.then(() => 'ok', code);
const tag = Date.now().toString(36).slice(-5);
const fresh = { stepUpAt: new Date() };
let unitA: string;
let unitB: string;
let depA: string;
let functionId: string;
let superAdmin: string;
let directorA: string;
let counter = 0;
const as = (userId: string) => buildAuthContext(userId);
const sa = () => as(superAdmin);
const person = (overrides: Partial<CreateEmployeeInput> = {}): CreateEmployeeInput => ({
  employeeNumber: `R7-${tag}-${(counter += 1)}`,
  firstName: 'Rita',
  lastName: `Sommer ${counter}`,
  email: `rita-${newId()}@example.test`,
  phone: '+49 331 555 7171',
  entryDate: day(-200),
  unitId: unitA,
  unitDepartmentId: depA,
  functionValueId: functionId,
  ...overrides,
});
const versionOf = async (id: string) => (await getEmployee(await sa(), id)).version;

async function withAccount(roles: Array<[string, string]>) {
  const employee = await createEmployee(await sa(), newId(), person());
  const userId = await createUser();
  for (const [role, unit] of roles) await assignRole(userId, role, unit);
  await linkAccount(await sa(), employee.id, { version: employee.version, userId });
  clearGrantCache();
  return { id: employee.id, userId };
}

async function grant(userId: string, key: string, unitId: string) {
  await grantRight(await sa(), fresh, userId, newId(), {
    permissionKey: key,
    effect: 'GRANT',
    scopeType: 'UNIT',
    scopeUnitId: unitId,
    recordScope: 'ALL',
    validTo: day(20),
    reason: 'Review 07 fixes test',
  });
  clearGrantCache();
}

const delay = () => withScope(systemScope('test: deactivation delay'), (tx) => getSetting(tx, HR_SETTINGS.deactivationDelayDays));
const setDelay = (days: number) =>
  withScope(systemScope('test: deactivation delay'), (tx) => setSetting(tx, SYSTEM_ACTOR, HR_SETTINGS.deactivationDelayDays, days));

beforeAll(async () => {
  functionId = (await functionValues(['Rezeption'])).Rezeption as string;
  unitA = await createUnit('RXA');
  unitB = await createUnit('RXB');
  superAdmin = await createUser();
  await assignRole(superAdmin, 'SA');
  directorA = await createUser();
  await assignRole(directorA, 'LA', unitA);
  clearGrantCache();
  const department = await createDepartment(await sa(), newId(), { code: `R${tag}`.toUpperCase().slice(0, 10), name: `Sommer ${tag}` });
  depA = (await setUnitDepartment(await sa(), unitA, department.id, true)).inUnit?.unitDepartmentId as string;
  await setUnitDepartment(await sa(), unitB, department.id, true);
});
beforeEach(() => clearGrantCache());
afterAll(async () => {
  await stopSenderBoss();
  await disconnectDb();
});

describe('review 07 fixes, part 1: the reported exit points of F-15', () => {
  it('an exit date before the first day of a planned head is refused, as a head after the exit is', async () => {
    const p = await withAccount([['EMP', unitA]]);
    await setDepartmentHead(await sa(), newId(), { unitDepartmentId: depA, employeeId: p.id, effectiveFrom: day(10) });
    expect(await answer(setExitDate(await sa(), p.id, { version: await versionOf(p.id), exitDate: day(5) }))).toBe('INVALID_STATE');
    // Control: the twin, a head planned after the exit, is refused already.
    const q = await withAccount([['EMP', unitA]]);
    await setExitDate(await sa(), q.id, { version: await versionOf(q.id), exitDate: day(5) });
    expect(await answer(setDepartmentHead(await sa(), newId(), { unitDepartmentId: depA, employeeId: q.id, effectiveFrom: day(10) }))).toBe(
      'INVALID_STATE',
    );
  });

  it('nobody sets their own exit date in the past, as nobody deactivates themselves', async () => {
    const self = await withAccount([['LA', unitA]]);
    await grant(self.userId, 'admin.users_manage', unitA);
    expect(
      await answer(setExitDate(await as(self.userId), self.id, { version: await versionOf(self.id), exitDate: day(-3), reason: 'Selbst' })),
    ).toBe('INVALID_STATE');
    // Control: the same person sets a colleague's past exit.
    const other = await withAccount([['EMP', unitA]]);
    expect(
      await answer(
        setExitDate(await as(self.userId), other.id, { version: await versionOf(other.id), exitDate: day(-3), reason: 'Ausgeschieden' }),
      ),
    ).toBe('ok');
  });

  it('with a delay of 0 days, an exit dated today needs the right of "deactivate now"', async () => {
    const before = await delay();
    await setDelay(0);
    try {
      const p = await withAccount([['EMP', unitA]]);
      // The director manages offboarding in A but not accounts (`admin.users_manage` is the Super Admin's).
      expect(await answer(setExitDate(await as(directorA), p.id, { version: await versionOf(p.id), exitDate: day(0) }))).toBe(
        'PERMISSION_DENIED',
      );
      // Control: tomorrow is an ordinary exit date.
      expect(await answer(setExitDate(await as(directorA), p.id, { version: await versionOf(p.id), exitDate: day(1) }))).toBe('ok');
    } finally {
      await setDelay(before);
    }
  });
});
