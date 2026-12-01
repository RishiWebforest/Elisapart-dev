// Employees and departments, first slice (docs/plans/demo-employees-tasks.md, rules E-1 to E-7).
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  addAssignment,
  AppError,
  buildAuthContext,
  buildViewAsContext,
  cancelExit,
  changeAssignment,
  clearGrantCache,
  createDepartment,
  createEmployee,
  disconnectDb,
  endAssignment,
  getEmployee,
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
} from '../src';
import { stopSenderBoss } from '../src/platform/jobs';
import { ownerPool, ownerQuery } from '../src/testing';
import { assignRole, createUnit, createUser, dayFromToday, functionValues, system, historyOf } from './helpers';

const day = dayFromToday;
const code = (error: unknown) => (error instanceof AppError ? error.code : `non-app-error: ${String(error).slice(0, 120)}`);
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
let frontOffice: string; // department id (central)
let housekeeping: string;
let frontOfficeA: string; // unit department ids
let housekeepingA: string;
let frontOfficeB: string;
let counter = 0;
const number = () => `HRT-${Date.now().toString(36)}-${(counter += 1)}`;

const sa = () => buildAuthContext(superAdmin);
const laA = () => buildAuthContext(directorA);
const laB = () => buildAuthContext(directorB);

const person = (overrides: Partial<CreateEmployeeInput> = {}): CreateEmployeeInput => ({
  employeeNumber: number(),
  firstName: 'Jonas',
  lastName: 'Richter',
  email: `jonas-${newId()}@example.test`,
  phone: '+49 331 555 1004',
  entryDate: day(-400),
  unitId: unitA,
  unitDepartmentId: frontOfficeA,
  functionValueId: fn('Rezeption'),
  ...overrides,
});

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
  functions = await functionValues(['Housekeeping', 'Nachtrezeption', 'Rezeption', 'Springer']);
  unitA = await createUnit('HRA');
  unitB = await createUnit('HRB');
  superAdmin = await createUser();
  await assignRole(superAdmin, 'SA');
  directorA = await createUser();
  await assignRole(directorA, 'LA', unitA);
  directorB = await createUser();
  await assignRole(directorB, 'LA', unitB);
  clearGrantCache();
  const suffix = Date.now()
    .toString(36)
    .slice(-4)
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, 'X');
  frontOffice = (await createDepartment(await sa(), newId(), { code: `F${suffix}`, name: 'Front Office (test)' })).id;
  housekeeping = (await createDepartment(await sa(), newId(), { code: `H${suffix}`, name: 'Housekeeping (test)' })).id;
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

describe('departments', () => {
  it('the central list is changed only with the central right, a hotel switches its own departments', async () => {
    await expect(createDepartment(await laA(), newId(), { code: 'ZZLA', name: 'Not allowed' })).rejects.toMatchObject({
      code: 'PERMISSION_DENIED',
    });
    await expect(setUnitDepartment(await laA(), unitB, frontOffice, false)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    const list = await listDepartments(await laA(), unitA);
    expect(list.may).toEqual({ manageCentral: false, manageLocal: true, takeOut: false });
    expect(list.items.find((d) => d.id === frontOffice)?.inUnit?.active).toBe(true);
  });

  it('a code exists once; the same request sent twice returns the department', async () => {
    const id = newId();
    const first = await createDepartment(await sa(), id, { code: 'TDUP', name: 'Technik (test)' });
    expect((await createDepartment(await sa(), id, { code: 'TDUP', name: 'Technik (test)' })).id).toBe(first.id);
    await expect(createDepartment(await sa(), newId(), { code: 'tdup', name: 'Again' })).rejects.toMatchObject({
      code: 'DEPARTMENT_CODE_TAKEN',
    });
    const answers = await Promise.all([
      answer(createDepartment(await sa(), newId(), { code: 'TRACE', name: 'One' })),
      answer(createDepartment(await sa(), newId(), { code: 'TRACE', name: 'Two' })),
    ]);
    expect(answers.sort()).toEqual(['DEPARTMENT_CODE_TAKEN', 'ok']);
  });

  it('renaming needs the current version', async () => {
    const department = await createDepartment(await sa(), newId(), { code: 'TREN', name: 'Before' });
    const renamed = await renameDepartment(await sa(), department.id, { version: department.version, name: 'After' });
    expect(renamed.name).toBe('After');
    await expect(renameDepartment(await sa(), department.id, { version: department.version, name: 'Stale' })).rejects.toMatchObject({
      code: 'VERSION_CONFLICT',
    });
  });

  it('E-7: a department with employees cannot be switched off for the hotel', async () => {
    const department = await createDepartment(await sa(), newId(), { code: 'TUSE', name: 'In use (test)', unitId: unitA });
    const unitDepartmentId = department.inUnit?.unitDepartmentId as string;
    await createEmployee(await laA(), newId(), person({ unitDepartmentId }));
    await expect(setUnitDepartment(await laA(), unitA, department.id, false)).rejects.toMatchObject({ code: 'DEPARTMENT_IN_USE' });
    const empty = await createDepartment(await sa(), newId(), { code: 'TEMPTY', name: 'Empty (test)', unitId: unitA });
    expect((await setUnitDepartment(await laA(), unitA, empty.id, false)).inUnit?.active).toBe(false);
  });
});

describe('employees: create, read, hotels', () => {
  it('a hotel director creates an employee in the own hotel and finds it in the list', async () => {
    const input = person({ lastName: 'Erstling' });
    const created = await createEmployee(await laA(), newId(), input);
    // Step 3, part 3 (ON-1): a new employee starts in onboarding.
    expect(created).toMatchObject({ status: 'ONBOARDING', employeeNumber: input.employeeNumber, account: null });
    expect(created.assignments).toHaveLength(1);
    expect(created.assignments[0]).toMatchObject({
      unitId: unitA,
      isHome: true,
      period: 'CURRENT',
      functionValueId: fn('Rezeption'),
      functionTitle: 'Rezeption',
    });
    expect((await historyOf(await laA(), 'Employee', created.id as string))[0]).toMatchObject({ action: 'CREATE' });
    const list = await listEmployees(await laA(), { unitId: unitA, q: 'Erstling' });
    expect(list.items.map((row) => row.id)).toEqual([created.id]);
    expect(list.items[0]).toMatchObject({ departmentName: 'Front Office (test)', functionTitle: 'Rezeption' });
    expect(list.may.create).toBe(true);
    expect(list.suggestedNumber).toMatch(/^\d+$/);
  });

  it("E-1: another hotel's director neither lists nor opens nor changes the record", async () => {
    const created = await createEmployee(await laA(), newId(), person({ lastName: 'Fremdhotel' }));
    expect((await listEmployees(await laB(), { q: 'Fremdhotel' })).items).toEqual([]);
    await expect(getEmployee(await laB(), created.id)).rejects.toMatchObject({ code: 'NOT_FOUND', status: 404 });
    const change = { ...person(), employeeNumber: created.employeeNumber, version: created.version };
    await expect(updateEmployee(await laB(), created.id, change)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(setExitDate(await laB(), created.id, { version: created.version, exitDate: day(30) })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    await expect(listEmployees(await laB(), { unitId: unitA })).rejects.toMatchObject({ code: 'UNIT_OUT_OF_SCOPE' });
    await expect(createEmployee(await laB(), newId(), person())).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('E-1: an employee sees only the own record, and only once the account is linked', async () => {
    const account = await createUser();
    await assignRole(account, 'EMP', unitA);
    const mine = await createEmployee(await laA(), newId(), person({ lastName: 'Selbst' }));
    const other = await createEmployee(await laA(), newId(), person({ lastName: 'Kollegin' }));
    expect((await listEmployees(await buildAuthContext(account))).items).toEqual([]);
    await linkAccount(await sa(), mine.id, { version: mine.version, userId: account });
    clearGrantCache();
    const self = await buildAuthContext(account);
    expect((await listEmployees(self)).items.map((row) => row.id)).toEqual([mine.id]);
    expect((await getEmployee(self, mine.id)).may).toEqual({
      ...{ edit: false, exit: false, addHotel: false, linkAccount: false, editSalary: false, editBank: false },
      revealBank: true,
      representation: false,
      // Review 05 fixes, F-34: the personnel file tab is for who views personnel files in the home hotel.
      personnelFile: false,
    });
    await expect(getEmployee(self, other.id)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(createEmployee(self, newId(), person())).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
    const change = { ...person(), employeeNumber: mine.employeeNumber, version: mine.version + 1 };
    await expect(updateEmployee(self, mine.id, change)).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
  });

  it('someone without any employee right is refused, not told "not found"', async () => {
    const outsider = await createUser({ kind: 'TAX_OFFICE' });
    await assignRole(outsider, 'TO', unitA);
    const created = await createEmployee(await laA(), newId(), person());
    await expect(listEmployees(await buildAuthContext(outsider))).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
    await expect(getEmployee(await buildAuthContext(outsider), created.id)).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
  });

  it('E-2: the number exists once, also for two requests at the same moment; a repeated request returns the record', async () => {
    const input = person();
    const id = newId();
    const first = await createEmployee(await laA(), id, input);
    expect((await createEmployee(await laA(), id, input)).id).toBe(first.id);
    await expect(createEmployee(await laA(), newId(), person({ employeeNumber: input.employeeNumber }))).rejects.toMatchObject({
      code: 'EMPLOYEE_NUMBER_TAKEN',
    });
    for (let round = 0; round < 5; round += 1) {
      const shared = number();
      const answers = await Promise.all([
        answer(createEmployee(await laA(), newId(), person({ employeeNumber: shared }))),
        answer(createEmployee(await sa(), newId(), person({ employeeNumber: shared, unitId: unitB, unitDepartmentId: frontOfficeB }))),
      ]);
      expect(answers.sort()).toEqual(['EMPLOYEE_NUMBER_TAKEN', 'ok']);
    }
  });

  it("a repeated create with another hotel's record id changes nothing and shows nothing", async () => {
    const created = await createEmployee(await laA(), newId(), person());
    const attempt = person({ unitId: unitB, unitDepartmentId: frontOfficeB, lastName: 'Ueberschrieben' });
    await expect(createEmployee(await laB(), created.id, attempt)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect((await getEmployee(await laA(), created.id)).lastName).toBe('Richter');
  });

  it("E-4: the department must be switched on in that hotel; another hotel's department is refused", async () => {
    await expect(createEmployee(await laA(), newId(), person({ unitDepartmentId: frontOfficeB }))).rejects.toMatchObject({
      code: 'DEPARTMENT_NOT_IN_HOTEL',
    });
    await expect(createEmployee(await laA(), newId(), person({ unitDepartmentId: newId() }))).rejects.toMatchObject({
      code: 'DEPARTMENT_NOT_IN_HOTEL',
    });
  });

  it('filters: department, status, deactivated hidden unless asked for', async () => {
    const marker = `Filter${Date.now().toString(36)}`;
    const inHousekeeping = await createEmployee(await laA(), newId(), person({ lastName: marker, unitDepartmentId: housekeepingA }));
    const leaving = await createEmployee(await laA(), newId(), person({ lastName: marker }));
    const gone = await createEmployee(await laA(), newId(), person({ lastName: marker }));
    await setExitDate(await laA(), leaving.id, { version: leaving.version, exitDate: day(20) });
    await ownerQuery(owner, `UPDATE employees SET lifecycle_status = 'DEACTIVATED' WHERE id = $1`, [gone.id]);
    const ids = async (query: Parameters<typeof listEmployees>[1]) =>
      (await listEmployees(await laA(), { q: marker, ...query })).items.map((r) => r.id);
    expect((await ids({})).sort()).toEqual([inHousekeeping.id, leaving.id].sort());
    expect(await ids({ departmentId: housekeeping })).toEqual([inHousekeeping.id]);
    expect(await ids({ status: 'EXIT_SCHEDULED' })).toEqual([leaving.id]);
    expect((await ids({ showDeactivated: true })).sort()).toEqual([inHousekeeping.id, leaving.id, gone.id].sort());
  });
});

describe('employees: master data and exit', () => {
  it('a change needs the current version and is written to the history', async () => {
    const created = await createEmployee(await laA(), newId(), person());
    const input = { ...person(), employeeNumber: created.employeeNumber, phone: '+49 331 555 2000', entryDate: created.entryDate };
    const updated = await updateEmployee(await laA(), created.id, { ...input, version: created.version });
    expect(updated.phone).toBe('+49 331 555 2000');
    expect((await historyOf(await laA(), 'Employee', updated.id as string))[0]).toMatchObject({ action: 'UPDATE' });
    expect((await historyOf(await laA(), 'Employee', updated.id as string))[0]?.changes.map((c) => c.field)).toContain('phone');
    await expect(updateEmployee(await laA(), created.id, { ...input, version: created.version })).rejects.toMatchObject({
      code: 'VERSION_CONFLICT',
    });
  });

  it('of two changes from the same version at the same moment one is refused', async () => {
    const created = await createEmployee(await laA(), newId(), person());
    const input = { ...person(), employeeNumber: created.employeeNumber, entryDate: created.entryDate, version: created.version };
    const answers = await Promise.all([
      answer(updateEmployee(await laA(), created.id, { ...input, phone: '1' })),
      answer(updateEmployee(await sa(), created.id, { ...input, phone: '2' })),
    ]);
    expect(answers.sort()).toEqual(['VERSION_CONFLICT', 'ok']);
  });

  it('a corrected number must still be free', async () => {
    const a = await createEmployee(await laA(), newId(), person());
    const b = await createEmployee(await laA(), newId(), person());
    const input = { ...person(), employeeNumber: a.employeeNumber, entryDate: b.entryDate, version: b.version };
    await expect(updateEmployee(await laA(), b.id, input)).rejects.toMatchObject({ code: 'EMPLOYEE_NUMBER_TAKEN' });
  });

  it('E-5: exit date: not before the entry, makes "exit scheduled", can be taken back', async () => {
    const created = await createEmployee(await laA(), newId(), person());
    await expect(setExitDate(await laA(), created.id, { version: created.version, exitDate: day(-500) })).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
    });
    await expect(cancelExit(await laA(), created.id, { version: created.version })).rejects.toMatchObject({ code: 'INVALID_STATE' });
    const leaving = await setExitDate(await laA(), created.id, { version: created.version, exitDate: day(30) });
    expect(leaving).toMatchObject({ status: 'EXIT_SCHEDULED', exitDate: day(30) });
    const back = await cancelExit(await laA(), created.id, { version: leaving.version });
    // OF-5: back to where the person was: onboarding, which was never finished here.
    expect(back).toMatchObject({ status: 'ONBOARDING', exitDate: null });
    expect((await historyOf(await laA(), 'Employee', back.id as string)).slice(0, 2).map((h) => h.action)).toEqual([
      'STATUS_CHANGE',
      'STATUS_CHANGE',
    ]);
  });
});

describe('employees: assignments to hotels', () => {
  it('a change of department from a later day ends the running row and starts a new one', async () => {
    const created = await createEmployee(await laA(), newId(), person());
    const [row] = created.assignments;
    const changed = await changeAssignment(await laA(), created.id, row?.id as string, {
      version: row?.version as number,
      effectiveFrom: day(10),
      unitDepartmentId: housekeepingA,
      functionValueId: fn('Housekeeping'),
    });
    expect(changed.assignments.map((a) => [a.departmentName, a.period, a.effectiveTo, a.isHome])).toEqual([
      ['Front Office (test)', 'CURRENT', day(10), true],
      ['Housekeeping (test)', 'FUTURE', null, true],
    ]);
    // The row that has an end is no longer the one to change.
    await expect(
      changeAssignment(await laA(), created.id, row?.id as string, {
        version: (row?.version as number) + 1,
        effectiveFrom: day(20),
        unitDepartmentId: frontOfficeA,
        functionValueId: fn('Rezeption'),
      }),
    ).rejects.toMatchObject({ code: 'INVALID_STATE' });
  });

  it('a change on the first day of the row corrects it in place; an earlier day is refused', async () => {
    const created = await createEmployee(await laA(), newId(), person());
    const [row] = created.assignments;
    const input = { version: row?.version as number, unitDepartmentId: frontOfficeA, functionValueId: fn('Nachtrezeption') };
    await expect(
      changeAssignment(await laA(), created.id, row?.id as string, { ...input, effectiveFrom: day(-900) }),
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    const corrected = await changeAssignment(await laA(), created.id, row?.id as string, { ...input, effectiveFrom: created.entryDate });
    expect(corrected.assignments).toHaveLength(1);
    expect(corrected.assignments[0]?.functionTitle).toBe('Nachtrezeption');
  });

  it('E-3: a further hotel needs the transfer right; the same hotel twice is refused, also at the same moment', async () => {
    const created = await createEmployee(await laA(), newId(), person());
    const extra = { unitId: unitB, unitDepartmentId: frontOfficeB, functionValueId: fn('Springer'), effectiveFrom: day(-10) };
    // A hotel director does not hold "hotel change or extra assignment".
    await expect(addAssignment(await laA(), created.id, newId(), extra)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    const answers = await Promise.all([
      answer(addAssignment(await sa(), created.id, newId(), extra)),
      answer(addAssignment(await sa(), created.id, newId(), extra)),
    ]);
    expect(answers.sort()).toEqual(['PERIOD_OVERLAP', 'ok']);
    const detail = await getEmployee(await sa(), created.id);
    expect(detail.assignments.map((a) => [a.unitId, a.isHome])).toEqual([
      [unitA, true],
      [unitB, false],
    ]);
    // The other hotel's director now sees the person, but only the own hotel's assignment, and cannot change master data.
    const seenFromB = await getEmployee(await laB(), created.id);
    expect(seenFromB.assignments.map((a) => a.unitId)).toEqual([unitB]);
    expect(seenFromB.may.edit).toBe(false);
    const change = { ...person(), employeeNumber: created.employeeNumber, version: seenFromB.version };
    await expect(updateEmployee(await laB(), created.id, change)).rejects.toMatchObject({ code: 'RECORD_OUT_OF_SCOPE' });
  });

  it('the database refuses a second home hotel, whoever writes it', async () => {
    const created = await createEmployee(await laA(), newId(), person());
    await expect(
      ownerQuery(
        owner,
        `INSERT INTO employee_units (id, unit_id, employee_id, effective_from, is_home, unit_department_id, function_value_id)
         VALUES ($1, $2, $3, current_date, true, $4, $5)`,
        [newId(), unitB, created.id, frontOfficeB, fn('Rezeption')],
      ),
    ).rejects.toThrow(/employee_units_one_home/);
  });

  it('E-8, E-9: each hotel gets its own part of a shared person and its own buttons; the entry date cannot pass an assignment of any hotel', async () => {
    const created = await createEmployee(await laA(), newId(), person({ entryDate: day(-200) }));
    await addAssignment(await sa(), created.id, newId(), {
      unitId: unitB,
      unitDepartmentId: frontOfficeB,
      functionValueId: fn('Springer'),
      effectiveFrom: day(-100),
    });
    // The home hotel: its own row, with buttons; nothing of the other hotel.
    const fromA = await getEmployee(await laA(), created.id);
    expect(fromA.assignments.map((a) => [a.unitId, a.mayEdit])).toEqual([[unitA, true]]);
    // The second hotel: its own row, with buttons (the server asks for the right in that row's hotel);
    // master data is the home hotel's to change.
    const fromB = await getEmployee(await laB(), created.id);
    expect(fromB.assignments.map((a) => [a.unitId, a.mayEdit])).toEqual([[unitB, true]]);
    expect(fromB.may.edit).toBe(false);
    expect((await historyOf(await laB(), 'Employee', fromB.id as string)).every((entry) => entry.entity !== 'Employee')).toBe(true);
    // E-9: the home hotel does not see the second hotel's row, and still cannot move the entry date past its start.
    const master = { ...person(), entryDate: day(-50), employeeNumber: fromA.employeeNumber, version: fromA.version };
    await expect(updateEmployee(await laA(), created.id, master)).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
      details: [{ field: 'entryDate', code: 'after_assignment' }],
    });
    // Earlier is fine; with two assignments none of them moves along.
    const earlier = await updateEmployee(await laA(), created.id, { ...master, entryDate: day(-300) });
    expect([earlier.entryDate, earlier.assignments[0]?.effectiveFrom]).toEqual([day(-300), day(-200)]);
  });

  it('a further hotel can be ended; the home hotel cannot', async () => {
    const created = await createEmployee(await laA(), newId(), person());
    const extraId = newId();
    const withExtra = await addAssignment(await sa(), created.id, extraId, {
      unitId: unitB,
      unitDepartmentId: frontOfficeB,
      functionValueId: fn('Springer'),
      effectiveFrom: day(-10),
    });
    const home = withExtra.assignments.find((a) => a.isHome);
    const extra = withExtra.assignments.find((a) => a.id === extraId);
    await expect(
      endAssignment(await sa(), created.id, home?.id as string, { version: home?.version as number, effectiveTo: day(5) }),
    ).rejects.toMatchObject({ code: 'INVALID_STATE' });
    await expect(
      endAssignment(await laB(), created.id, extraId, { version: extra?.version as number, effectiveTo: day(-20) }),
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    const ended = await endAssignment(await laB(), created.id, extraId, { version: extra?.version as number, effectiveTo: day(-1) });
    expect(ended.assignments.find((a) => a.id === extraId)).toMatchObject({ period: 'ENDED', effectiveTo: day(-1) });
    // E-1: the end lies in the past, so the hotel that was left no longer sees the person. The change was
    // kept, its answer showed the result once and said so; the home hotel keeps the record.
    expect(ended.gone).toBe(true);
    await expect(getEmployee(await laB(), created.id)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect((await getEmployee(await laA(), created.id)).assignments.map((a) => a.unitId)).toEqual([unitA]);
  });
});

describe('employees: the linked account', () => {
  it('E-6: only an internal account, each side once; the link can be removed', async () => {
    const a = await createEmployee(await laA(), newId(), person());
    const b = await createEmployee(await laA(), newId(), person());
    const account = await createUser();
    await assignRole(account, 'EMP', unitA);
    // The list of free accounts is sorted by name and cut off: a name that sorts first, whatever other tests left behind.
    await system((tx) => tx.user.update({ where: { id: account }, data: { displayName: ` 0 ${account}` } }));
    const external = await createUser({ kind: 'PAYROLL_OFFICE' });
    await assignRole(external, 'PO', unitA);
    clearGrantCache();
    // A hotel director may edit the employee but does not manage accounts.
    await expect(linkAccount(await laA(), a.id, { version: a.version, userId: account })).rejects.toMatchObject({
      code: 'PERMISSION_DENIED',
    });
    await expect(linkAccount(await sa(), a.id, { version: a.version, userId: external })).rejects.toMatchObject({
      code: 'ACCOUNT_NOT_INTERNAL',
    });
    expect((await everyone(async (cursor) => listLinkableAccounts(await sa(), a.id, { cursor }))).map((u) => u.userId)).toContain(account);
    const linked = await linkAccount(await sa(), a.id, { version: a.version, userId: account });
    expect(linked.account).toMatchObject({ userId: account, canOpen: true });
    expect((await historyOf(await sa(), 'Employee', linked.id as string))[0]).toMatchObject({ action: 'LINK' });
    expect((await everyone(async (cursor) => listLinkableAccounts(await sa(), b.id, { cursor }))).map((u) => u.userId)).not.toContain(
      account,
    );
    await expect(linkAccount(await sa(), b.id, { version: b.version, userId: account })).rejects.toMatchObject({
      code: 'ACCOUNT_ALREADY_LINKED',
    });
    expect((await buildAuthContext(account)).principal.employeeId).toBe(a.id);
    const unlinked = await linkAccount(await sa(), a.id, { version: linked.version, userId: null });
    expect(unlinked.account).toBeNull();
    expect((await buildAuthContext(account)).principal.employeeId).toBeNull();
  });
});

describe('employees: view as another person', () => {
  it('nothing is changed in a view, whatever the viewed person may do', async () => {
    const created = await createEmployee(await laA(), newId(), person());
    const admin = await sa();
    const view = await buildViewAsContext(admin, { id: newId(), targetUserId: directorA });
    expect((await getEmployee(view, created.id)).id).toBe(created.id);
    await expect(setExitDate(view, created.id, { version: created.version, exitDate: day(30) })).rejects.toMatchObject({
      code: 'VIEW_AS_READ_ONLY',
    });
    await expect(createEmployee(view, newId(), person())).rejects.toMatchObject({ code: 'VIEW_AS_READ_ONLY' });
    await expect(setUnitDepartment(view, unitA, housekeeping, false)).rejects.toMatchObject({ code: 'VIEW_AS_READ_ONLY' });
  });
});

describe('employees: the tables', () => {
  it("row-level security hides another hotel's assignments and departments from the app role", async () => {
    const created = await createEmployee(await laA(), newId(), person());
    const rows = await system((tx) => tx.employeeUnit.count({ where: { employeeId: created.id } }));
    expect(rows).toBe(1);
    const seen = await getEmployee(await sa(), created.id);
    expect(seen.assignments).toHaveLength(1);
    await expect(getEmployee(await laB(), created.id)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect((await listDepartments(await laB(), unitB)).items.find((d) => d.id === housekeeping)?.inUnit).toBeNull();
  });
});
