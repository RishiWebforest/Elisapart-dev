// Review 03 (25 Nov 2026): employees and departments, first slice. Cases the module's own tests
// (employees.test.ts) do not cover: a person who works in two hotels seen from each of them, ids of
// another hotel in a request, every change with a stale version, wrong states, the day borders of
// assignments, same-moment requests, the linked account, search and paging.
// A test marked `it.fails` asserts the correct behaviour and fails today because of the defect named
// in the KNOWN-ISSUE line above it (docs/KNOWN-ISSUES.md, "Review 03"). A test named "as built"
// records behaviour that waits for a decision (review 03, section 6).
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  addAssignment,
  AppError,
  buildAuthContext,
  cancelExit,
  changeAssignment,
  clearGrantCache,
  createDepartment,
  createEmployee,
  disconnectDb,
  endAssignment,
  getEmployee,
  grantRight,
  linkAccount,
  listDepartments,
  listEmployees,
  listLinkableAccounts,
  newId,
  renameDepartment,
  setExitDate,
  setUnitDepartment,
  updateEmployee,
  type CreateEmployeeInput,
  type EmployeeDetail,
} from '../src';
import { setDepartmentActive } from '../src/modules/hr/departments.service';
import { stopSenderBoss } from '../src/platform/jobs';
import { createMasterValue, reviewMasterValue } from '../src/platform/masterdata/masterdata.service';
import { ownerPool, ownerQuery } from '../src/testing';
import { assignRole, createUnit, createUser, dayFromToday, functionValues, system, historyOf } from './helpers';

const day = dayFromToday;
const code = (error: unknown) => (error instanceof AppError ? error.code : `non-app-error: ${String(error).slice(0, 160)}`);
const answer = (promise: Promise<unknown>) =>
  promise.then(
    () => 'ok',
    (error: unknown) => code(error),
  );

let unitA: string;
let unitB: string;
let superAdmin: string;
let directorA: string;
let directorB: string;
let frontOffice: string; // central department ids
let housekeeping: string;
let frontOfficeA: string; // unit department ids
let housekeepingA: string;
let frontOfficeB: string;
let counter = 0;
const suffix = Date.now()
  .toString(36)
  .slice(-4)
  .toUpperCase()
  .replace(/[^A-Z0-9]/g, 'X');
const number = () => `R3-${Date.now().toString(36)}-${(counter += 1)}`;

const sa = () => buildAuthContext(superAdmin);
const laA = () => buildAuthContext(directorA);
const laB = () => buildAuthContext(directorB);

const person = (overrides: Partial<CreateEmployeeInput> = {}): CreateEmployeeInput => ({
  employeeNumber: number(),
  firstName: 'Ayşe',
  lastName: 'Demir',
  email: `ayse-${newId()}@example.test`,
  phone: '+49 331 555 1010',
  entryDate: day(-400),
  unitId: unitA,
  unitDepartmentId: frontOfficeA,
  functionValueId: fn('Rezeption'),
  ...overrides,
});

const master = (employee: EmployeeDetail) => ({
  employeeNumber: employee.employeeNumber,
  firstName: employee.firstName,
  lastName: employee.lastName,
  email: employee.email,
  phone: employee.phone,
  entryDate: employee.entryDate,
  version: employee.version,
});

/** A person whose home is hotel A and who also works in hotel B from `from`. */
async function floater(from = day(-300)): Promise<{ employee: EmployeeDetail; home: string; further: string }> {
  const created = await createEmployee(await laA(), newId(), person({ lastName: 'Springer' }));
  const further = newId();
  const employee = await addAssignment(await sa(), created.id, further, {
    unitId: unitB,
    unitDepartmentId: frontOfficeB,
    functionValueId: fn('Springerin'),
    effectiveFrom: from,
  });
  return { employee, home: created.assignments[0]?.id as string, further };
}

const owner = ownerPool();

/** E-10: an employee's function is a value of the list `employee-function`; the ones this file uses, by name. */
let functions: Record<string, string> = {};
const fn = (label: string) => functions[label] as string;

/** Every part of a list to pick from (rule PK-1), one after the other. */
async function everyone<T>(read: (cursor: string | null) => Promise<{ items: T[]; nextCursor: string | null }>): Promise<T[]> {
  const all: T[] = [];
  let cursor: string | null = null;
  do {
    const page = await read(cursor);
    all.push(...page.items);
    cursor = page.nextCursor;
  } while (cursor);
  return all;
}

beforeAll(async () => {
  functions = await functionValues([
    'Anders',
    'Aushilfe',
    'Leitung',
    'Nachtdienst',
    'Rezeption',
    'Springerin',
    'Wieder',
    'Zimmer',
    'Zimmerservice',
    'Früh',
    'Spät',
  ]);
  unitA = await createUnit('RHA');
  unitB = await createUnit('RHB');
  superAdmin = await createUser();
  await assignRole(superAdmin, 'SA');
  directorA = await createUser();
  await assignRole(directorA, 'LA', unitA);
  directorB = await createUser();
  await assignRole(directorB, 'LA', unitB);
  clearGrantCache();
  frontOffice = (await createDepartment(await sa(), newId(), { code: `RF${suffix}`, name: 'Front Office (review 03)' })).id;
  housekeeping = (await createDepartment(await sa(), newId(), { code: `RH${suffix}`, name: 'Housekeeping (review 03)' })).id;
  frontOfficeA = (await setUnitDepartment(await laA(), unitA, frontOffice, true)).inUnit?.unitDepartmentId as string;
  housekeepingA = (await setUnitDepartment(await laA(), unitA, housekeeping, true)).inUnit?.unitDepartmentId as string;
  frontOfficeB = (await setUnitDepartment(await laB(), unitB, frontOffice, true)).inUnit?.unitDepartmentId as string;
});

beforeEach(() => clearGrantCache());

afterAll(async () => {
  await owner.end();
  await stopSenderBoss();
  await disconnectDb();
});

// ── A person in two hotels, seen from each ───────────────────────────────────

describe('review 03, employees: a person who works in two hotels', () => {
  it('the second hotel sees the person and its own assignment only, and changes neither master data nor exit nor the account', async () => {
    const { employee, home, further } = await floater();
    const seen = await getEmployee(await laB(), employee.id);
    expect(seen.assignments.map((a) => a.id)).toEqual([further]);
    expect(seen.may).toEqual({
      edit: false,
      exit: false,
      addHotel: false,
      linkAccount: false,
      editSalary: false,
      editBank: false,
      revealBank: false,
      // Review 05 fixes, F-36: the Representation tab (true: offered, it says the home hotel keeps it).
      representation: true,
      // Review 05 fixes, F-34: the personnel file tab is for who views personnel files in the home hotel.
      personnelFile: false,
    });
    expect(await answer(updateEmployee(await laB(), employee.id, { ...master(seen), lastName: 'Geändert' }))).toBe('RECORD_OUT_OF_SCOPE');
    expect(await answer(setExitDate(await laB(), employee.id, { version: seen.version, exitDate: day(30) }))).toBe('RECORD_OUT_OF_SCOPE');
    expect(await answer(linkAccount(await laB(), employee.id, { version: seen.version, userId: null }))).toBe('RECORD_OUT_OF_SCOPE');
    // The home hotel's row is not there for the second hotel: "not found", whatever is asked of it.
    const homeRow = employee.assignments.find((a) => a.id === home);
    const change = {
      version: homeRow?.version as number,
      effectiveFrom: day(1),
      unitDepartmentId: frontOfficeB,
      functionValueId: fn('Leitung'),
    };
    expect(await answer(changeAssignment(await laB(), employee.id, home, change))).toBe('NOT_FOUND');
    expect(await answer(endAssignment(await laB(), employee.id, home, { version: homeRow?.version as number, effectiveTo: day(1) }))).toBe(
      'NOT_FOUND',
    );
    expect((await getEmployee(await sa(), employee.id)).lastName).toBe('Springer');
  });

  it('each hotel changes and ends its own assignment; the home hotel does not see the other one', async () => {
    const { employee, home, further } = await floater();
    const fromA = await getEmployee(await laA(), employee.id);
    expect(fromA.assignments.map((a) => a.id)).toEqual([home]);
    const row = employee.assignments.find((a) => a.id === further);
    expect(await answer(endAssignment(await laA(), employee.id, further, { version: row?.version as number, effectiveTo: day(1) }))).toBe(
      'NOT_FOUND',
    );
    const changed = await changeAssignment(await laB(), employee.id, further, {
      version: row?.version as number,
      effectiveFrom: row?.effectiveFrom as string,
      unitDepartmentId: frontOfficeB,
      functionValueId: fn('Nachtdienst'),
    });
    const mine = changed.assignments.find((a) => a.id === further);
    expect(mine?.functionTitle).toBe('Nachtdienst');
    const ended = await endAssignment(await laB(), employee.id, further, { version: mine?.version as number, effectiveTo: day(10) });
    expect(ended.assignments.find((a) => a.id === further)?.effectiveTo).toBe(day(10));
  });

  it("the history a hotel reads holds its own entries only, never the other hotel's", async () => {
    const { employee } = await floater();
    await updateEmployee(await laA(), employee.id, { ...master(await getEmployee(await laA(), employee.id)), phone: '+49 331 555 2020' });
    const fromB = await getEmployee(await laB(), employee.id);
    expect((await historyOf(await laB(), 'Employee', fromB.id as string)).length).toBeGreaterThan(0);
    expect((await historyOf(await laB(), 'Employee', fromB.id as string)).every((entry) => entry.entity === 'EmployeeUnit')).toBe(true);
    const fromA = await getEmployee(await laA(), employee.id);
    expect(
      (await historyOf(await laA(), 'Employee', fromA.id as string)).some((entry) => entry.changes.some((c) => c.field === 'phone')),
    ).toBe(true);
    expect(
      (await historyOf(await laA(), 'Employee', fromA.id as string)).some((entry) =>
        entry.changes.some((c) => c.field === 'hotel' && c.new === unitB),
      ),
    ).toBe(false);
  });

  // Turned round with the fix (decision 2 of the review, decided 26 Nov 2026): the test recorded the behaviour
  // "as built", a hotel seeing the whole record for ever. A hotel sees a person while an assignment there
  // runs or is planned; the home hotel always.
  it('E-1: a hotel the person has left no longer opens the record; the home hotel does, and a hotel whose assignment is planned does', async () => {
    const { employee, further } = await floater();
    const row = employee.assignments.find((a) => a.id === further);
    // Still running until the end of the month: the second hotel sees the person up to the last day.
    const ending = await endAssignment(await sa(), employee.id, further, { version: row?.version as number, effectiveTo: day(10) });
    expect((await getEmployee(await laB(), employee.id)).assignments.map((a) => a.period)).toEqual(['CURRENT']);
    await system((tx) => tx.employeeUnit.update({ where: { id: further }, data: { effectiveTo: new Date(`${day(-30)}T00:00:00.000Z`) } }));
    expect(ending.id).toBe(employee.id);
    expect(await answer(getEmployee(await laB(), employee.id))).toBe('NOT_FOUND');
    expect((await listEmployees(await laB(), { q: employee.employeeNumber })).items).toEqual([]);
    // The home hotel keeps the person, and does not get the other hotel's ended row.
    const home = await getEmployee(await laA(), employee.id);
    expect(home.assignments.map((a) => a.unitId)).toEqual([unitA]);
    const later = await floater(day(60));
    const beforeStart = await getEmployee(await laB(), later.employee.id);
    expect([beforeStart.phone, beforeStart.assignments[0]?.period]).toEqual([later.employee.phone, 'FUTURE']);
  });

  it('no assignment starts before the entry date after the entry date was corrected by the home hotel of a person who works in two hotels', async () => {
    const { employee } = await floater(day(-300));
    const seen = await getEmployee(await laA(), employee.id);
    await answer(updateEmployee(await laA(), employee.id, { ...master(seen), entryDate: day(-200) }));
    const after = await getEmployee(await sa(), employee.id);
    expect(after.assignments.filter((a) => a.effectiveFrom < after.entryDate).map((a) => a.unitShortName)).toEqual([]);
  });

  it('no assignment starts before the entry date after the entry date was moved past a change of department', async () => {
    const created = await createEmployee(await laA(), newId(), person());
    const row = created.assignments[0];
    const changed = await changeAssignment(await laA(), created.id, row?.id as string, {
      version: row?.version as number,
      effectiveFrom: day(-100),
      unitDepartmentId: housekeepingA,
      functionValueId: fn('Zimmerservice'),
    });
    await answer(updateEmployee(await laA(), created.id, { ...master(changed), entryDate: day(-50) }));
    const after = await getEmployee(await laA(), created.id);
    expect(after.assignments.filter((a) => a.effectiveFrom < after.entryDate).map((a) => a.effectiveFrom)).toEqual([]);
  });
});

// ── Ids of another hotel in a request ────────────────────────────────────────

describe("review 03, employees: another hotel's ids in a request", () => {
  it('a director cannot create a person in another hotel, nor with the department of another hotel, nor list or switch its departments', async () => {
    expect(await answer(createEmployee(await laA(), newId(), person({ unitId: unitB, unitDepartmentId: frontOfficeB })))).toBe('NOT_FOUND');
    expect(await answer(createEmployee(await laA(), newId(), person({ unitDepartmentId: frontOfficeB })))).toBe('DEPARTMENT_NOT_IN_HOTEL');
    expect(await answer(createEmployee(await laA(), newId(), person({ unitId: newId() })))).toBe('NOT_FOUND');
    expect(await answer(listEmployees(await laA(), { unitId: unitB }))).toBe('UNIT_OUT_OF_SCOPE');
    expect(await answer(listDepartments(await laA(), unitB))).toBe('UNIT_OUT_OF_SCOPE');
    expect(await answer(setUnitDepartment(await laA(), unitB, housekeeping, true))).toBe('NOT_FOUND');
    const inB = await listDepartments(await laB(), unitB);
    expect(inB.items.find((d) => d.id === housekeeping)?.inUnit).toBeNull();
  });

  it('a change of department to another hotel\'s department is refused; every change on another hotel\'s person answers "not found"', async () => {
    const created = await createEmployee(await laA(), newId(), person());
    const row = created.assignments[0];
    const change = {
      version: row?.version as number,
      effectiveFrom: day(1),
      unitDepartmentId: frontOfficeB,
      functionValueId: fn('Rezeption'),
    };
    expect(await answer(changeAssignment(await laA(), created.id, row?.id as string, change))).toBe('DEPARTMENT_NOT_IN_HOTEL');
    const b = await laB();
    expect(await answer(getEmployee(b, created.id))).toBe('NOT_FOUND');
    expect(await answer(updateEmployee(b, created.id, master(created)))).toBe('NOT_FOUND');
    expect(await answer(setExitDate(b, created.id, { version: created.version, exitDate: day(10) }))).toBe('NOT_FOUND');
    expect(await answer(cancelExit(b, created.id, { version: created.version }))).toBe('NOT_FOUND');
    expect(await answer(changeAssignment(b, created.id, row?.id as string, change))).toBe('NOT_FOUND');
    expect(await answer(endAssignment(b, created.id, row?.id as string, { version: row?.version as number, effectiveTo: day(1) }))).toBe(
      'NOT_FOUND',
    );
    expect(await answer(linkAccount(b, created.id, { version: created.version, userId: null }))).toBe('NOT_FOUND');
    expect(await answer(listLinkableAccounts(b, created.id))).toBe('NOT_FOUND');
    // Hotel B cannot pull the person over either: adding a hotel needs to see the person first.
    const add = { unitId: unitB, unitDepartmentId: frontOfficeB, functionValueId: fn('Rezeption'), effectiveFrom: day(1) };
    expect(await answer(addAssignment(b, created.id, newId(), add))).toBe('NOT_FOUND');
    const after = await getEmployee(await laA(), created.id);
    expect([after.version, after.assignments.length]).toEqual([created.version, 1]);
  });

  it("search, filters and the numbers above the list never reach another hotel's people", async () => {
    const unique = `Zzyzx${Date.now().toString(36)}`;
    const created = await createEmployee(await laA(), newId(), person({ lastName: unique }));
    for (const q of [unique, created.employeeNumber, unique.slice(0, 4).toLowerCase()]) {
      const list = await listEmployees(await laB(), { q });
      expect([list.items.length, list.pagination.total], q).toEqual([0, 0]);
    }
    const byDepartment = await listEmployees(await laB(), { departmentId: frontOffice, limit: 100 });
    expect(byDepartment.items.map((e) => e.id)).not.toContain(created.id);
    const before = (await listEmployees(await laB())).counts;
    await createEmployee(await laA(), newId(), person());
    expect((await listEmployees(await laB())).counts).toEqual(before);
    expect((await listEmployees(await laA(), { q: unique })).items.map((e) => e.id)).toEqual([created.id]);
  });

  it('someone who may view employees in one hotel and holds only an employee role in the other sees nothing of the other hotel on a shared person', async () => {
    const created = await createEmployee(
      await laB(),
      newId(),
      person({ unitId: unitB, unitDepartmentId: frontOfficeB, lastName: 'Pendler' }),
    );
    await updateEmployee(await laB(), created.id, { ...master(created), phone: '+49 3327 555 7' });
    const inA = newId();
    await addAssignment(await sa(), created.id, inA, {
      unitId: unitA,
      unitDepartmentId: frontOfficeA,
      functionValueId: fn('Aushilfe'),
      effectiveFrom: day(-10),
    });
    const reader = await createUser();
    await assignRole(reader, 'LA', unitA);
    await assignRole(reader, 'EMP', unitB);
    clearGrantCache();
    const seen = await getEmployee(await buildAuthContext(reader), created.id);
    expect(seen.assignments.map((a) => a.unitShortName)).toEqual(['RHA']);
    expect(
      (await historyOf(await buildAuthContext(reader), 'Employee', seen.id as string))
        .filter((entry) => entry.entity === 'Employee')
        .map((entry) => entry.action),
    ).toEqual([]);
  });

  // Fixed with slice 2a (review 03, F-11).
  it('the department filter lists the people who are in the department today, not those who were', async () => {
    const tag = `Wechsel${Date.now().toString(36)}`;
    const created = await createEmployee(await laA(), newId(), person({ lastName: tag }));
    const row = created.assignments[0];
    await changeAssignment(await laA(), created.id, row?.id as string, {
      version: row?.version as number,
      effectiveFrom: day(-30),
      unitDepartmentId: housekeepingA,
      functionValueId: fn('Zimmerservice'),
    });
    expect((await listEmployees(await laA(), { departmentId: housekeeping, q: tag })).items.map((e) => e.id)).toEqual([created.id]);
    expect((await listEmployees(await laA(), { departmentId: frontOffice, q: tag })).items.map((e) => e.id)).toEqual([]);
  });

  // Fixed with slice 2a (rule LS-2, review 03 F-15): an id that is not one names nobody.
  it('an id that only looks like one is answered "not found"; as a department filter it finds nobody', async () => {
    expect(await answer(getEmployee(await laA(), 'a'.repeat(36)))).toBe('NOT_FOUND');
    expect((await listEmployees(await laA(), { departmentId: '-'.repeat(36) })).items).toEqual([]);
  });

  // Rule LS-2: a page past the end, also one of 20 digits, is answered with the last page.
  it('a page number far past the end is answered with the last page', async () => {
    await createEmployee(await laA(), newId(), person());
    const first = await listEmployees(await laA(), { limit: 100 });
    const pages = Math.max(1, Math.ceil(first.pagination.total / 100));
    for (const page of [100_000_000, 1e20]) {
      const list = await listEmployees(await laA(), { page, limit: 100 });
      expect(list.pagination.page, `page ${page}`).toBe(pages);
      expect(list.items.length).toBeGreaterThan(0);
    }
  });

  // Rule LS-1: the list is sorted on the server by one of its columns; anything else is refused.
  it('the list sorts by name, number and status, both ways, and refuses any other order', async () => {
    const tag = `Sort${Date.now().toString(36)}`;
    for (const firstName of ['Berta', 'Anton', 'Cäsar']) await createEmployee(await laA(), newId(), person({ firstName, lastName: tag }));
    const names = async (sort?: string) => (await listEmployees(await laA(), { q: tag, sort })).items.map((e) => e.firstName);
    expect(await names()).toEqual(['Anton', 'Berta', 'Cäsar']);
    expect(await names('-name')).toEqual(['Cäsar', 'Berta', 'Anton']);
    const numbers = (await listEmployees(await laA(), { q: tag, sort: '-number' })).items.map((e) => e.employeeNumber);
    expect(numbers).toEqual([...numbers].sort().reverse());
    expect((await listEmployees(await laA(), { q: tag, sort: 'status' })).sort).toBe('status');
    for (const sort of ['salary', 'name;drop', '--name', 'lastName'])
      await expect(listEmployees(await laA(), { sort }), sort).rejects.toMatchObject({ code: 'VALIDATION_ERROR', status: 400 });
  });

  // Fixed with slice 2a (review 03, F-12).
  it('the signs % and _ in the search are plain characters', async () => {
    await createEmployee(await laA(), newId(), person());
    for (const q of ['%', '_', 'A%e']) expect((await listEmployees(await laA(), { q })).pagination.total, q).toBe(0);
    // A name with the sign in it: found by it, and the sign does not stand for "anything" (it would then find
    // the second name too).
    const withSign = await createEmployee(await laA(), newId(), person({ lastName: `Rabatt 50% ${suffix}` }));
    await createEmployee(await laA(), newId(), person({ lastName: `Rabatt 500 ${suffix}` }));
    expect((await listEmployees(await laA(), { q: `50% ${suffix}` })).items.map((e) => e.id)).toEqual([withSign.id]);
    expect((await listEmployees(await laA(), { q: `Rabatt 50_ ${suffix}` })).items).toEqual([]);
    expect((await listEmployees(await laA(), { q: `Rabatt 50` })).pagination.total).toBeGreaterThanOrEqual(2);
  });
});

// ── Rights ───────────────────────────────────────────────────────────────────

describe('review 03, employees: who may change what', () => {
  it('an employee reads the own record and changes nothing on it; external offices are refused', async () => {
    const created = await createEmployee(await laA(), newId(), person());
    const account = await createUser();
    await assignRole(account, 'EMP', unitA);
    const linked = await linkAccount(await sa(), created.id, { version: created.version, userId: account });
    clearGrantCache();
    const me = () => buildAuthContext(account);
    const own = await getEmployee(await me(), created.id);
    expect(own.may).toEqual({
      edit: false,
      exit: false,
      addHotel: false,
      linkAccount: false,
      editSalary: false,
      editBank: false,
      revealBank: true,
      representation: false,
      // Review 05 fixes, F-34: the personnel file tab is for who views personnel files in the home hotel.
      personnelFile: false,
    });
    const row = own.assignments[0];
    expect(await answer(updateEmployee(await me(), created.id, { ...master(own), phone: '+49 000' }))).toBe('PERMISSION_DENIED');
    expect(await answer(setExitDate(await me(), created.id, { version: own.version, exitDate: day(5) }))).toBe('PERMISSION_DENIED');
    expect(await answer(linkAccount(await me(), created.id, { version: own.version, userId: null }))).toBe('PERMISSION_DENIED');
    expect(
      await answer(
        changeAssignment(await me(), created.id, row?.id as string, {
          version: row?.version as number,
          effectiveFrom: day(1),
          unitDepartmentId: housekeepingA,
          functionValueId: fn('Leitung'),
        }),
      ),
    ).toBe('PERMISSION_DENIED');
    expect(await answer(createEmployee(await me(), newId(), person()))).toBe('PERMISSION_DENIED');
    expect(await answer(listLinkableAccounts(await me(), created.id))).toBe('PERMISSION_DENIED');
    expect((await getEmployee(await sa(), created.id)).version).toBe(linked.version);
    for (const [kind, role] of [
      ['PAYROLL_OFFICE', 'PO'],
      ['TAX_OFFICE', 'TO'],
      ['OWNER_INVESTOR', 'OWN'],
    ] as const) {
      const external = await createUser({ kind });
      await assignRole(external, role, unitA);
      const ctx = await buildAuthContext(external);
      expect(await answer(listEmployees(ctx)), kind).toBe('PERMISSION_DENIED');
      expect(await answer(getEmployee(ctx, created.id)), kind).toBe('PERMISSION_DENIED');
      expect(await answer(listDepartments(ctx, unitA)), kind).toBe('PERMISSION_DENIED');
    }
  });

  it('a hotel director neither adds a hotel nor links an account (both are central rights), and the detail offers neither', async () => {
    const created = await createEmployee(await laA(), newId(), person());
    expect(created.may).toMatchObject({ edit: true, exit: true, addHotel: false, linkAccount: false });
    const add = { unitId: unitA, unitDepartmentId: housekeepingA, functionValueId: fn('Zimmer'), effectiveFrom: day(1) };
    expect(await answer(addAssignment(await laA(), created.id, newId(), add))).toBe('PERMISSION_DENIED');
    const account = await createUser();
    await assignRole(account, 'EMP', unitA);
    expect(await answer(linkAccount(await laA(), created.id, { version: created.version, userId: account }))).toBe('PERMISSION_DENIED');
    expect(await answer(listLinkableAccounts(await laA(), created.id))).toBe('PERMISSION_DENIED');
  });

  it('a user manager of one hotel removes the link only for an account in the own area', async () => {
    const manager = await createUser();
    await assignRole(manager, 'LA', unitA);
    await grantRight(await sa(), { stepUpAt: new Date() }, manager, newId(), {
      permissionKey: 'admin.users_manage',
      effect: 'GRANT',
      recordScope: 'ALL',
      scopeType: 'UNIT',
      scopeUnitId: unitA,
      validTo: day(30),
      reason: 'review 03',
    });
    clearGrantCache();
    // An account with a role in both hotels is outside the area of a one-hotel user manager (review 01, V-1).
    const account = await createUser();
    await assignRole(account, 'EMP', unitA);
    await assignRole(account, 'EMP', unitB);
    const created = await createEmployee(await laA(), newId(), person());
    const linked = await linkAccount(await sa(), created.id, { version: created.version, userId: account });
    const ctx = await buildAuthContext(manager);
    // Control: the same manager cannot link that account to another employee.
    const other = await createEmployee(await laA(), newId(), person());
    await linkAccount(await sa(), created.id, { version: linked.version, userId: null });
    expect(await answer(linkAccount(ctx, other.id, { version: other.version, userId: account }))).toBe('NOT_FOUND');
    const again = await getEmployee(await sa(), created.id);
    const relinked = await linkAccount(await sa(), created.id, { version: again.version, userId: account });
    expect(await answer(linkAccount(ctx, created.id, { version: relinked.version, userId: null }))).not.toBe('ok');
  });

  it('a deactivated account is not linked to an employee', async () => {
    const created = await createEmployee(await laA(), newId(), person());
    const account = await createUser();
    await assignRole(account, 'EMP', unitA);
    await system((tx) => tx.user.update({ where: { id: account }, data: { status: 'DEACTIVATED', deactivatedAt: new Date() } }));
    expect((await everyone(async (cursor) => listLinkableAccounts(await sa(), created.id, { cursor }))).map((a) => a.userId)).not.toContain(
      account,
    );
    expect(await answer(linkAccount(await sa(), created.id, { version: created.version, userId: account }))).not.toBe('ok');
  });
});

// ── Versions, states, day borders ────────────────────────────────────────────

describe('review 03, employees: versions, states and day borders', () => {
  it('every change needs the current version of what it changes; a stale one changes nothing', async () => {
    const { employee, further } = await floater();
    const stale = employee.version - 1;
    const row = employee.assignments.find((a) => a.id === further);
    const c = await sa();
    expect(await answer(updateEmployee(c, employee.id, { ...master(employee), version: stale, phone: '+49 1' }))).toBe('VERSION_CONFLICT');
    expect(await answer(setExitDate(c, employee.id, { version: stale, exitDate: day(20) }))).toBe('VERSION_CONFLICT');
    expect(await answer(cancelExit(c, employee.id, { version: stale }))).toBe('VERSION_CONFLICT');
    expect(await answer(linkAccount(c, employee.id, { version: stale, userId: null }))).toBe('VERSION_CONFLICT');
    const change = { effectiveFrom: day(5), unitDepartmentId: frontOfficeB, functionValueId: fn('Anders') };
    expect(await answer(changeAssignment(c, employee.id, further, { ...change, version: (row?.version as number) + 1 }))).toBe(
      'VERSION_CONFLICT',
    );
    expect(await answer(endAssignment(c, employee.id, further, { version: (row?.version as number) + 1, effectiveTo: day(5) }))).toBe(
      'VERSION_CONFLICT',
    );
    const after = await getEmployee(c, employee.id);
    expect([after.version, after.phone, after.status, after.assignments.length]).toEqual([
      employee.version,
      employee.phone,
      'ONBOARDING',
      2,
    ]);
  });

  it('wrong states: cancel without an exit, an assignment that has an end, a deactivated person', async () => {
    const { employee, further } = await floater();
    const c = await sa();
    expect(await answer(cancelExit(c, employee.id, { version: employee.version }))).toBe('INVALID_STATE');
    const row = employee.assignments.find((a) => a.id === further);
    const ended = await endAssignment(c, employee.id, further, { version: row?.version as number, effectiveTo: day(10) });
    const endedRow = ended.assignments.find((a) => a.id === further);
    expect(await answer(endAssignment(c, employee.id, further, { version: endedRow?.version as number, effectiveTo: day(20) }))).toBe(
      'INVALID_STATE',
    );
    const change = {
      version: endedRow?.version as number,
      effectiveFrom: day(5),
      unitDepartmentId: frontOfficeB,
      functionValueId: fn('Anders'),
    };
    expect(await answer(changeAssignment(c, employee.id, further, change))).toBe('INVALID_STATE');
    await ownerQuery(owner, `UPDATE employees SET lifecycle_status = 'DEACTIVATED' WHERE id = $1`, [employee.id]);
    expect(await answer(setExitDate(c, employee.id, { version: employee.version, exitDate: day(20) }))).toBe('INVALID_STATE');
    expect(await answer(cancelExit(c, employee.id, { version: employee.version }))).toBe('INVALID_STATE');
    const add = { unitId: unitB, unitDepartmentId: frontOfficeB, functionValueId: fn('Wieder'), effectiveFrom: day(30) };
    expect(await answer(addAssignment(c, employee.id, newId(), add))).toBe('INVALID_STATE');
  });

  it('exit date: the entry day itself is accepted, the day before is not; a second exit date replaces the first; the database holds the rule too', async () => {
    const created = await createEmployee(await laA(), newId(), person({ entryDate: day(-10) }));
    expect(
      await answer(setExitDate(await laA(), created.id, { version: created.version, exitDate: day(-11), reason: 'Nachgetragen' })),
    ).toBe('VALIDATION_ERROR');
    // E-18 (step 3): a day in the past needs a reason.
    expect(await answer(setExitDate(await laA(), created.id, { version: created.version, exitDate: day(-10) }))).toBe('VALIDATION_ERROR');
    // Review 06 fixes, decision 3: any day in the past is "deactivate now" within the delay and needs its right.
    expect(
      await answer(setExitDate(await laA(), created.id, { version: created.version, exitDate: day(-10), reason: 'Nachgetragen' })),
    ).toBe('PERMISSION_DENIED');
    const first = await setExitDate(await sa(), created.id, { version: created.version, exitDate: day(-10), reason: 'Nachgetragen' });
    expect([first.status, first.exitDate]).toEqual(['EXIT_SCHEDULED', day(-10)]);
    const second = await setExitDate(await laA(), created.id, { version: first.version, exitDate: day(40) });
    expect([second.status, second.exitDate]).toEqual(['EXIT_SCHEDULED', day(40)]);
    expect(await answer(updateEmployee(await laA(), created.id, { ...master(second), entryDate: day(41) }))).toBe('VALIDATION_ERROR');
    const back = await cancelExit(await laA(), created.id, { version: second.version });
    expect([back.status, back.exitDate]).toEqual(['ONBOARDING', null]);
    await expect(ownerQuery(owner, `UPDATE employees SET exit_date = entry_date - 1 WHERE id = $1`, [created.id])).rejects.toThrow(
      /employees_exit_after_entry/,
    );
    await expect(ownerQuery(owner, `UPDATE employees SET lifecycle_status = 'EXIT_SCHEDULED' WHERE id = $1`, [created.id])).rejects.toThrow(
      /employees_exit_status/,
    );
  });

  it('a further hotel: not before the entry date; ends after its first day at the earliest; the same hotel again from the end day on, not a day earlier', async () => {
    const created = await createEmployee(await laA(), newId(), person({ entryDate: day(-100) }));
    const c = await sa();
    const add = (effectiveFrom: string) => ({
      unitId: unitB,
      unitDepartmentId: frontOfficeB,
      functionValueId: fn('Aushilfe'),
      effectiveFrom,
    });
    expect(await answer(addAssignment(c, created.id, newId(), add(day(-101))))).toBe('VALIDATION_ERROR');
    const firstId = newId();
    const added = await addAssignment(c, created.id, firstId, add(day(-100)));
    const row = added.assignments.find((a) => a.id === firstId);
    expect(await answer(endAssignment(c, created.id, firstId, { version: row?.version as number, effectiveTo: day(-100) }))).toBe(
      'VALIDATION_ERROR',
    );
    const ended = await endAssignment(c, created.id, firstId, { version: row?.version as number, effectiveTo: day(-50) });
    expect(ended.assignments.find((a) => a.id === firstId)?.period).toBe('ENDED');
    expect(await answer(addAssignment(c, created.id, newId(), add(day(-51))))).toBe('PERIOD_OVERLAP');
    const secondId = newId();
    const again = await addAssignment(c, created.id, secondId, add(day(-50)));
    expect(again.assignments.filter((a) => a.unitId === unitB).map((a) => a.period)).toEqual(['ENDED', 'CURRENT']);
    // The same request again returns the record and adds nothing.
    expect((await addAssignment(c, created.id, secondId, add(day(-50)))).assignments.length).toBe(again.assignments.length);
  });

  it('a change of department from a date: two rows that meet on that day, the home hotel stays the home hotel, the day before the start is refused', async () => {
    const created = await createEmployee(await laA(), newId(), person({ entryDate: day(-100) }));
    const row = created.assignments[0];
    const input = { version: row?.version as number, unitDepartmentId: housekeepingA, functionValueId: fn('Zimmerservice') };
    expect(await answer(changeAssignment(await laA(), created.id, row?.id as string, { ...input, effectiveFrom: day(-101) }))).toBe(
      'VALIDATION_ERROR',
    );
    const changed = await changeAssignment(await laA(), created.id, row?.id as string, { ...input, effectiveFrom: day(7) });
    expect(changed.assignments.map((a) => [a.effectiveFrom, a.effectiveTo, a.isHome, a.period])).toEqual([
      [day(-100), day(7), true, 'CURRENT'],
      [day(7), null, true, 'FUTURE'],
    ]);
    // Nothing to change: the same department and function again write nothing.
    const next = changed.assignments[1];
    const same = await changeAssignment(await laA(), created.id, next?.id as string, {
      version: next?.version as number,
      effectiveFrom: day(20),
      unitDepartmentId: housekeepingA,
      functionValueId: fn('Zimmerservice'),
    });
    expect(same.assignments.length).toBe(2);
  });
});

// ── Same-moment requests ─────────────────────────────────────────────────────

describe('review 03, employees: requests at the same moment', () => {
  it('two different changes to one person from the same version: one counts, the other is told the record changed', async () => {
    for (let round = 0; round < 6; round += 1) {
      const created = await createEmployee(await laA(), newId(), person());
      const answers = await Promise.all([
        answer(updateEmployee(await laA(), created.id, { ...master(created), phone: '+49 331 1' })),
        answer(setExitDate(await sa(), created.id, { version: created.version, exitDate: day(30) })),
      ]);
      expect(answers.sort(), `round ${round}`).toEqual(['VERSION_CONFLICT', 'ok']);
    }
  });

  it('two changes of department for the same assignment at once: one counts, and there is never a third row', async () => {
    for (let round = 0; round < 6; round += 1) {
      const created = await createEmployee(await laA(), newId(), person());
      const row = created.assignments[0];
      const change = (functionTitle: string) => ({
        version: row?.version as number,
        effectiveFrom: day(3),
        unitDepartmentId: housekeepingA,
        functionValueId: fn(functionTitle),
      });
      const answers = await Promise.all([
        answer(changeAssignment(await laA(), created.id, row?.id as string, change('Früh'))),
        answer(changeAssignment(await sa(), created.id, row?.id as string, change('Spät'))),
      ]);
      expect(answers.sort(), `round ${round}`).toEqual(['VERSION_CONFLICT', 'ok']);
      expect((await getEmployee(await laA(), created.id)).assignments.length).toBe(2);
    }
  });

  it('one account linked to two employees at once, and two accounts to one employee at once: one link each', async () => {
    for (let round = 0; round < 5; round += 1) {
      const [first, second] = await Promise.all([
        createEmployee(await laA(), newId(), person()),
        createEmployee(await laA(), newId(), person()),
      ]);
      const [accountA, accountB] = await Promise.all([createUser(), createUser()]);
      for (const user of [accountA, accountB]) await assignRole(user, 'EMP', unitA);
      const oneAccount = await Promise.all([
        answer(linkAccount(await sa(), first.id, { version: first.version, userId: accountA })),
        answer(linkAccount(await sa(), second.id, { version: second.version, userId: accountA })),
      ]);
      expect(oneAccount.sort(), `round ${round}, one account`).toEqual(['ACCOUNT_ALREADY_LINKED', 'ok']);
      const fresh = await createEmployee(await laA(), newId(), person());
      const oneEmployee = await Promise.all([
        answer(linkAccount(await sa(), fresh.id, { version: fresh.version, userId: accountB })),
        answer(linkAccount(await sa(), fresh.id, { version: fresh.version, userId: (await createUserIn(unitA)) as string })),
      ]);
      expect(
        oneEmployee.filter((a) => a === 'ok'),
        `round ${round}, one employee: ${oneEmployee.join(', ')}`,
      ).toHaveLength(1);
      expect(oneEmployee.every((a) => ['ok', 'VERSION_CONFLICT', 'ACCOUNT_ALREADY_LINKED'].includes(a))).toBe(true);
    }
  });

  it('a department switched off for the hotel while someone is put into it: either the switch or the person, never both', async () => {
    for (let round = 0; round < 8; round += 1) {
      const departmentId = (await createDepartment(await sa(), newId(), { code: `RX${round}${suffix}`, name: `Probe ${round}` })).id;
      const unitDepartmentId = (await setUnitDepartment(await laA(), unitA, departmentId, true)).inUnit?.unitDepartmentId as string;
      const answers = await Promise.all([
        answer(setUnitDepartment(await laA(), unitA, departmentId, false)),
        answer(createEmployee(await sa(), newId(), person({ unitDepartmentId }))),
      ]);
      expect(
        [
          ['DEPARTMENT_IN_USE', 'ok'],
          ['ok', 'DEPARTMENT_NOT_IN_HOTEL'],
        ].map((pair) => pair.join()),
        `round ${round}`,
      ).toContain(answers.join());
    }
  });

  it('the same department code and the same switch at the same moment: one department, one row, no database error', async () => {
    for (let round = 0; round < 5; round += 1) {
      const codeOf = `RY${round}${suffix}`;
      const answers = await Promise.all([
        answer(createDepartment(await sa(), newId(), { code: codeOf, name: 'Doppelt' })),
        answer(createDepartment(await sa(), newId(), { code: codeOf, name: 'Doppelt' })),
      ]);
      expect(answers.sort(), `round ${round}`).toEqual(['DEPARTMENT_CODE_TAKEN', 'ok']);
      const made = (await listDepartments(await sa(), unitB)).items.find((d) => d.code === codeOf);
      const switched = await Promise.all([
        answer(setUnitDepartment(await laB(), unitB, made?.id as string, true)),
        answer(setUnitDepartment(await sa(), unitB, made?.id as string, true)),
      ]);
      expect(switched, `round ${round}`).toEqual(['ok', 'ok']);
      const rows = await ownerQuery<{ count: string }>(
        owner,
        `SELECT count(*) AS count FROM unit_departments WHERE unit_id = $1 AND department_id = $2`,
        [unitB, made?.id],
      );
      expect(Number(rows[0]?.count)).toBe(1);
    }
  });
});

async function createUserIn(unitId: string): Promise<string> {
  const user = await createUser();
  await assignRole(user, 'EMP', unitId);
  return user;
}

// ── Departments ──────────────────────────────────────────────────────────────

describe('review 03, departments', () => {
  it('switching off: refused while someone belongs to it today or from a later day, allowed once every member has ended', async () => {
    const departmentId = (await createDepartment(await sa(), newId(), { code: `RZ${suffix}`, name: 'Wäscherei (review 03)' })).id;
    const unitDepartmentId = (await setUnitDepartment(await laA(), unitA, departmentId, true)).inUnit?.unitDepartmentId as string;
    const created = await createEmployee(await laA(), newId(), person({ entryDate: day(30), unitDepartmentId }));
    expect(await answer(setUnitDepartment(await laA(), unitA, departmentId, false))).toBe('DEPARTMENT_IN_USE');
    // Counted "today" for the list: someone who starts in 30 days is not there yet.
    expect((await listDepartments(await laA(), unitA)).items.find((d) => d.id === departmentId)?.inUnit?.employees).toBe(0);
    const row = created.assignments[0];
    await changeAssignment(await laA(), created.id, row?.id as string, {
      version: row?.version as number,
      effectiveFrom: day(30),
      unitDepartmentId: frontOfficeA,
      functionValueId: fn('Rezeption'),
    });
    const off = await setUnitDepartment(await laA(), unitA, departmentId, false);
    expect(off.inUnit?.active).toBe(false);
    expect(await answer(createEmployee(await laA(), newId(), person({ unitDepartmentId })))).toBe('DEPARTMENT_NOT_IN_HOTEL');
    // Switching off again, and a department that does not exist.
    expect((await setUnitDepartment(await laA(), unitA, departmentId, false)).inUnit?.active).toBe(false);
    expect(await answer(setUnitDepartment(await laA(), unitA, newId(), true))).toBe('NOT_FOUND');
  });

  it('the central list: a hotel director neither adds nor renames; an unknown department and a stale version are refused', async () => {
    expect(await answer(createDepartment(await laA(), newId(), { code: `RQ${suffix}`, name: 'Lokal' }))).toBe('PERMISSION_DENIED');
    const list = await listDepartments(await sa(), unitA);
    const department = list.items.find((d) => d.id === housekeeping);
    expect(await answer(renameDepartment(await laA(), housekeeping, { version: department?.version as number, name: 'Umbenannt' }))).toBe(
      'PERMISSION_DENIED',
    );
    expect(await answer(renameDepartment(await sa(), newId(), { version: 1, name: 'Nichts' }))).toBe('NOT_FOUND');
    expect(await answer(renameDepartment(await sa(), housekeeping, { version: (department?.version as number) + 1, name: 'Zu neu' }))).toBe(
      'VERSION_CONFLICT',
    );
    expect((await listDepartments(await sa(), unitA)).items.find((d) => d.id === housekeeping)?.name).toBe(department?.name);
    // An employee may read the list of the own hotel (it holds no personal data), not change it.
    const employee = await createUserIn(unitA);
    const forEmployee = await listDepartments(await buildAuthContext(employee), unitA);
    expect(forEmployee.may).toEqual({ manageCentral: false, manageLocal: false, takeOut: false });
    expect(await answer(setUnitDepartment(await buildAuthContext(employee), unitA, housekeeping, false))).toBe('PERMISSION_DENIED');
  });
});

// ── Paging ───────────────────────────────────────────────────────────────────

describe('review 03, employees: paging', () => {
  it('the pages hold every person once in the order of the names; a page past the end is the last page (LS-2)', async () => {
    const tag = `Seite${Date.now().toString(36)}`;
    const names = ['Adler', 'Bauer', 'Conrad', 'Dietz', 'Engel'].map((name) => `${tag}${name}`);
    for (const lastName of [...names].reverse()) await createEmployee(await laA(), newId(), person({ lastName }));
    const seen: string[] = [];
    for (const page of [1, 2, 3]) {
      const list = await listEmployees(await laA(), { q: tag, page, limit: 2 });
      expect(list.pagination).toEqual({ page, limit: 2, total: 5 });
      seen.push(...list.items.map((e) => e.lastName));
    }
    expect(seen).toEqual(names);
    const beyond = await listEmployees(await laA(), { q: tag, page: 4, limit: 2 });
    expect(beyond.pagination).toEqual({ page: 3, limit: 2, total: 5 });
    expect(beyond.items.map((e) => e.lastName)).toEqual(names.slice(4));
    expect((await listEmployees(await laA(), { limit: 5000 })).pagination.limit).toBe(100);
  });
});

// ── Review 04 (F-23) and the small points of review 03 (F-21), each first seen failing ───────────

describe('review 04 and review 03 F-21: small points around employees', () => {
  const give = async (userId: string, permissionKey: string, unitId: string | null) => {
    await grantRight(await sa(), { stepUpAt: new Date() }, userId, newId(), {
      permissionKey,
      effect: 'GRANT',
      recordScope: 'ALL',
      scopeType: unitId ? 'UNIT' : 'GROUP_WIDE',
      scopeUnitId: unitId,
      validTo: day(30),
      reason: 'review 04',
    } as never);
    clearGrantCache();
  };

  it('a change of department alone never puts a person back on a function a merge has just moved them off (MD-10; same moment, a dozen rounds)', async () => {
    const leftOnMerged: string[] = [];
    for (let round = 0; round < 12; round += 1) {
      const local = await createMasterValue(await laA(), newId(), {
        listKey: 'employee-function',
        label: `Etagendienst ${suffix} ${round}`,
        unitId: unitA,
        centralMappingId: fn('Zimmer'),
      });
      const created = await createEmployee(await laA(), newId(), person({ functionValueId: local.id }));
      const row = created.assignments[0];
      const [changed, merged] = await Promise.all([
        answer(
          changeAssignment(await laA(), created.id, row?.id as string, {
            version: row?.version as number,
            effectiveFrom: day(0),
            unitDepartmentId: housekeepingA,
            functionValueId: local.id,
          }),
        ),
        answer(reviewMasterValue(await sa(), local.id, { version: local.version, outcome: 'MERGE', note: 'Wie zentral.' })),
      ]);
      expect(merged, `round ${round}`).toBe('ok');
      expect(['ok', 'VERSION_CONFLICT', 'VALIDATION_ERROR'], `round ${round}: ${changed}`).toContain(changed);
      const rows = await ownerQuery<{ function_value_id: string }>(
        owner,
        `SELECT function_value_id FROM employee_units WHERE employee_id = $1`,
        [created.id],
      );
      // Every row of the person carries the central value now: none is left on the merged one.
      if (rows.some((entry) => entry.function_value_id === local.id)) leftOnMerged.push(`round ${round}: ${changed}`);
    }
    expect(leftOnMerged).toEqual([]);
  }, 120_000);

  it('"take out of the list" is offered to who the server lets do it: who keeps the departments and sees the employees of every hotel', async () => {
    // Keeps the central lists, sees employees in hotel A only.
    const keeper = await createUser();
    await assignRole(keeper, 'LA', unitA);
    await give(keeper, 'admin.master_data_central', null);
    const department = await createDepartment(await sa(), newId(), { code: `RT${suffix}`, name: `Technik (review 04) ${suffix}` });
    const seen = await listDepartments(await buildAuthContext(keeper), unitA);
    expect(seen.may).toMatchObject({ manageCentral: true, takeOut: false });
    const row = seen.items.find((entry) => entry.id === department.id);
    expect(
      await answer(setDepartmentActive(await buildAuthContext(keeper), department.id, { version: row?.version as number, active: false })),
    ).toBe('PERMISSION_DENIED');
    expect((await listDepartments(await sa(), unitA)).may).toMatchObject({ manageCentral: true, takeOut: true });
    expect(await answer(setDepartmentActive(await sa(), department.id, { version: row?.version as number, active: false }))).toBe('ok');
  });

  it('the first "switch on" of a department in a hotel is written to the history under the hotel’s own row (review 03, F-21)', async () => {
    const department = await createDepartment(await sa(), newId(), { code: `RS${suffix}`, name: `Spa (review 04) ${suffix}` });
    const switched = await setUnitDepartment(await laA(), unitA, department.id, true);
    const entries = await ownerQuery<{ entity_id: string }>(
      owner,
      `SELECT entity_id FROM audit.entries WHERE entity_type = 'UnitDepartment' AND root_entity_id = $1 ORDER BY occurred_at`,
      [department.id],
    );
    expect(entries.map((entry) => entry.entity_id)).toEqual([switched.inUnit?.unitDepartmentId]);
  });

  it('an assignment id that belongs to another person is "not found", not "period overlap"; the same request twice at once is one assignment (review 03, F-21)', async () => {
    const other = await floater();
    const created = await createEmployee(await laA(), newId(), person());
    const add = { unitId: unitB, unitDepartmentId: frontOfficeB, functionValueId: fn('Springerin'), effectiveFrom: day(1) };
    expect(await answer(addAssignment(await sa(), created.id, other.further, add))).toBe('NOT_FOUND');
    expect((await getEmployee(await sa(), created.id)).assignments).toHaveLength(1);
    // The same request sent twice at the same moment.
    for (let round = 0; round < 6; round += 1) {
      const person2 = await createEmployee(await laA(), newId(), person());
      const id = newId();
      const ctx = await sa();
      const both = await Promise.all([answer(addAssignment(ctx, person2.id, id, add)), answer(addAssignment(ctx, person2.id, id, add))]);
      expect(both, `round ${round}`).toEqual(['ok', 'ok']);
      expect((await getEmployee(await sa(), person2.id)).assignments).toHaveLength(2);
    }
  });

  it('"Add hotel" needs what the screen asks for: the transfer right in the new hotel and the edit right in the home hotel (review 03, F-21)', async () => {
    // Sees the employees of hotel A (no edit there) and may transfer into hotel B.
    const mover = await createUser();
    await assignRole(mover, 'EMP', unitA);
    await give(mover, 'hr.employee_view', unitA);
    await give(mover, 'hr.unit_transfer', unitB);
    const created = await createEmployee(await laA(), newId(), person());
    const ctx = await buildAuthContext(mover);
    expect((await getEmployee(ctx, created.id)).may.addHotel).toBe(false);
    const add = { unitId: unitB, unitDepartmentId: frontOfficeB, functionValueId: fn('Springerin'), effectiveFrom: day(1) };
    expect(await answer(addAssignment(ctx, created.id, newId(), add))).toBe('PERMISSION_DENIED');
    expect((await getEmployee(await sa(), created.id)).assignments).toHaveLength(1);
    // With the edit right at home as well, it goes through.
    await give(mover, 'hr.employee_edit', unitA);
    const withEdit = await buildAuthContext(mover);
    expect((await getEmployee(withEdit, created.id)).may.addHotel).toBe(true);
    expect(await answer(addAssignment(withEdit, created.id, newId(), add))).toBe('ok');
  });
});
