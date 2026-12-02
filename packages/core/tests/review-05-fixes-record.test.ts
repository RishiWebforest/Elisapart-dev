// Review 05 fixes, part 3a (docs/plans/review-05-fixes.md): the points of the employee record the review only
// reported (F-16, F-33), each shown by a test before its fix, as the plan asks. The probes of the same
// findings are in review-05-b.test.ts.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  addAssignment,
  AppError,
  buildAuthContext,
  changeSalary,
  changeTerms,
  clearGrantCache,
  createDepartment,
  createEmployee,
  createMasterValue,
  disconnectDb,
  getEmployee,
  listEmployees,
  myEmployeeRecord,
  newId,
  normalIban,
  revealMySalary,
  setExitDate,
  setUnitDepartment,
  setWorkingTimeModelValues,
  workingTimeModelValues,
  type CreateEmployeeInput,
} from '../src';
import { stopSenderBoss } from '../src/platform/jobs';
import { ownerPool } from '../src/testing';
import { assignRole, createUnit, createUser, dayFromToday, functionValues, readerOfTwoHotels, system } from './helpers';

const day = dayFromToday;
const reason = async (promise: Promise<unknown>) => {
  try {
    await promise;
    return 'ok';
  } catch (error) {
    return error instanceof AppError ? `${error.code}:${error.details.map((d) => `${d.field}.${d.code}`).join(',')}` : String(error);
  }
};
const pool = ownerPool();
const tag = Date.now().toString(36).slice(-5);
let unitA: string;
let unitB: string;
let superAdmin: string;
let directorA: string;
let staff: string;
let departmentA: string;
let departmentB: string;
let functionId: string;
let model: string;
let counter = 0;
const sa = () => buildAuthContext(superAdmin);
const laA = () => buildAuthContext(directorA);
const person = (overrides: Partial<CreateEmployeeInput> = {}): CreateEmployeeInput => ({
  employeeNumber: `RF-${tag}-${(counter += 1)}`,
  firstName: 'Rita',
  lastName: `Fix ${counter}`,
  email: `rita-${newId()}@example.test`,
  phone: '+49 331 555 3000',
  entryDate: day(-200),
  unitId: unitA,
  unitDepartmentId: departmentA,
  functionValueId: functionId,
  ...overrides,
});

/** An IBAN with correct check digits for any country and account part (ISO 13616). */
function ibanFor(country: string, bban: string): string {
  const digits = `${bban}${country}00`.replace(/[A-Z]/g, (letter) => String(letter.charCodeAt(0) - 55));
  let rest = 0;
  for (const digit of digits) rest = (rest * 10 + Number(digit)) % 97;
  return `${country}${String(98 - rest).padStart(2, '0')}${bban}`;
}

beforeAll(async () => {
  functionId = (await functionValues(['Rezeption'])).Rezeption as string;
  unitA = await createUnit('WFA');
  unitB = await createUnit('WFB');
  superAdmin = await createUser();
  await assignRole(superAdmin, 'SA');
  directorA = await createUser();
  await assignRole(directorA, 'LA', unitA);
  staff = await createUser();
  await assignRole(staff, 'EMP', unitA);
  clearGrantCache();
  const department = await createDepartment(await sa(), newId(), { code: `F${tag}`.toUpperCase().slice(0, 10), name: `Fix ${tag}` });
  departmentA = (await setUnitDepartment(await sa(), unitA, department.id, true)).inUnit?.unitDepartmentId as string;
  departmentB = (await setUnitDepartment(await sa(), unitB, department.id, true)).inUnit?.unitDepartmentId as string;
  model = (await createMasterValue(await sa(), newId(), { listKey: 'working-time-model', label: `Fixmodell ${tag}` })).id;
  await setWorkingTimeModelValues(await sa(), model, { weeklyMinutes: 2400, workdaysPerWeek: 5, defaultAnnualLeaveDays: 26, version: 0 });
});
beforeEach(() => clearGrantCache());
afterAll(async () => {
  await pool.end();
  await stopSenderBoss();
  await disconnectDb();
});

describe('review 05 fixes, the employee record: reported points (F-16, F-33)', () => {
  it('F-33: an IBAN of the wrong length for its country is refused, even with correct check digits', () => {
    expect(normalIban(ibanFor('DE', '370400440532013000'))).not.toBeNull();
    expect(normalIban(ibanFor('DE', '3704004405320130001'))).toBeNull();
    expect(normalIban(ibanFor('AT', '1904300234573201'))).not.toBeNull();
    expect(normalIban(ibanFor('ZZ', '1904300234573201'))).toBeNull();
  });

  it('F-33: workdays and leave with more decimals than are kept are refused, not rounded', async () => {
    const employee = await createEmployee(await sa(), newId(), person());
    const base = { effectiveFrom: employee.entryDate, workingTimeModelId: model, jobTicket: false, jobBike: false };
    expect(await reason(changeTerms(await sa(), employee.id, newId(), { ...base, workdaysPerWeek: 4.25 }))).toBe(
      'VALIDATION_ERROR:workdaysPerWeek.decimals',
    );
    expect(await reason(changeTerms(await sa(), employee.id, newId(), { ...base, annualLeaveDays: 24.555 }))).toBe(
      'VALIDATION_ERROR:annualLeaveDays.decimals',
    );
    expect(await reason(changeTerms(await sa(), employee.id, newId(), { ...base, workdaysPerWeek: 4.5, annualLeaveDays: 24.5 }))).toBe(
      'ok',
    );
  });

  it("F-33: the person's own record leaves out the office's notes; a salary that starts later is shown with its day", async () => {
    const employee = await createEmployee(await sa(), newId(), person());
    const userId = await createUser();
    await assignRole(userId, 'EMP', unitA);
    await system((tx) => tx.user.update({ where: { id: userId }, data: { employeeId: employee.id } }));
    clearGrantCache();
    await changeTerms(await sa(), employee.id, newId(), {
      effectiveFrom: employee.entryDate,
      workingTimeModelId: model,
      jobTicket: false,
      jobBike: false,
    });
    await changeTerms(await sa(), employee.id, newId(), {
      effectiveFrom: day(-10),
      workingTimeModelId: model,
      jobTicket: false,
      jobBike: false,
      reason: 'Nachgetragen nach Rücksprache',
    });
    expect((await getEmployee(await sa(), employee.id)).terms.map((row) => row.changeNote)).toContain('Nachgetragen nach Rücksprache');
    const own = await myEmployeeRecord(await buildAuthContext(userId));
    expect(own?.terms.every((row) => row.changeNote === null)).toBe(true);
    // Someone who starts in 20 days: their first salary starts then.
    const starter = await createEmployee(await sa(), newId(), person({ entryDate: day(20) }));
    const starterUser = await createUser();
    await assignRole(starterUser, 'EMP', unitA);
    await system((tx) => tx.user.update({ where: { id: starterUser }, data: { employeeId: starter.id } }));
    clearGrantCache();
    await changeSalary(await sa(), starter.id, newId(), { effectiveFrom: day(20), monthlyGrossCents: 310_000 });
    expect(await revealMySalary(await buildAuthContext(starterUser))).toEqual({
      current: null,
      next: { effectiveFrom: day(20), monthlyGrossCents: 310_000 },
    });
  });

  it("F-33: a model's values are read with a right of the list; two first saves at once give one model", async () => {
    expect(await reason(workingTimeModelValues(await buildAuthContext(staff), model))).toBe(
      'PERMISSION_DENIED:permission.admin.master_data_local',
    );
    const fresh = (await createMasterValue(await sa(), newId(), { listKey: 'working-time-model', label: `Doppelt ${tag}` })).id;
    const values = { weeklyMinutes: 1800, workdaysPerWeek: 4, defaultAnnualLeaveDays: 20, version: 0 };
    const ctx = await sa();
    const answers = await Promise.all([
      reason(setWorkingTimeModelValues(ctx, fresh, values)),
      reason(setWorkingTimeModelValues(ctx, fresh, values)),
    ]);
    expect(answers.sort()).toEqual(['VERSION_CONFLICT:', 'ok']);
  });

  it('F-33: the employee list filters by the model of today', async () => {
    const withModel = await createEmployee(await sa(), newId(), person());
    await changeTerms(await sa(), withModel.id, newId(), {
      effectiveFrom: withModel.entryDate,
      workingTimeModelId: model,
      jobTicket: false,
      jobBike: false,
    });
    const without = await createEmployee(await sa(), newId(), person());
    const found = (await listEmployees(await sa(), { unitId: unitA, workingTimeModelId: model, limit: 100 })).items.map((row) => row.id);
    expect(found).toContain(withModel.id);
    expect(found).not.toContain(without.id);
    expect((await listEmployees(await sa(), { unitId: unitA, workingTimeModelId: 'kein-modell' })).items).toEqual([]);
  });

  it('F-16: the exit date is checked against the assignments of every hotel, also those the director cannot see', async () => {
    const employee = await createEmployee(await laA(), newId(), person());
    await addAssignment(await sa(), employee.id, newId(), {
      unitId: unitB,
      unitDepartmentId: departmentB,
      functionValueId: functionId,
      effectiveFrom: day(30),
    });
    const seen = await getEmployee(await laA(), employee.id);
    expect(seen.assignments.map((row) => row.unitId)).toEqual([unitA]);
    expect(await reason(setExitDate(await laA(), employee.id, { version: seen.version, exitDate: day(10) }))).toBe(
      'VALIDATION_ERROR:exitDate.before_assignment',
    );
    // Review 06, F-26: a reader of two hotels, director of A who also works in B: still only A's assignment,
    // and the same refusal.
    const twoHotels = await readerOfTwoHotels(unitA, unitB);
    clearGrantCache();
    const fromBoth = await getEmployee(await buildAuthContext(twoHotels), employee.id);
    expect(fromBoth.assignments.map((row) => row.unitId)).toEqual([unitA]);
    expect(
      await reason(setExitDate(await buildAuthContext(twoHotels), employee.id, { version: fromBoth.version, exitDate: day(10) })),
    ).toBe('VALIDATION_ERROR:exitDate.before_assignment');
  });

  it('E-19 (decision 17): a person who also works in a hotel the director cannot see counts both hotels, naming only the own', async () => {
    const employee = await createEmployee(await laA(), newId(), person());
    await addAssignment(await sa(), employee.id, newId(), {
      unitId: unitB,
      unitDepartmentId: departmentB,
      functionValueId: functionId,
      effectiveFrom: day(-5),
    });
    const row = (await listEmployees(await laA(), { unitId: unitA, limit: 100 })).items.find((item) => item.id === employee.id);
    expect(row?.hotels.map((h) => h.unitId)).toEqual([unitA]);
    expect(row?.hotelCount).toBe(2);
  });
});
