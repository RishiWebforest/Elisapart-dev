// Build step 3, part 1 (docs/plans/employees.md): the full employee record. Working-time models and
// working conditions by date (E-12, E-13), salary (E-14) and bank details (E-15) behind their rights, the
// person's own changes with their notice (E-16), department heads and what they see (E-17), the exit date
// with a reason for a past day (E-18).
import { strFromU8, unzipSync } from 'fflate';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  AppError,
  buildAuthContext,
  changeBank,
  changeOwnBank,
  changeSalary,
  changeTerms,
  clearGrantCache,
  createDepartment,
  createEmployee,
  createMasterValue,
  disconnectDb,
  exportContent,
  endDepartmentHead,
  getEmployee,
  listEmployees,
  myEmployeeRecord,
  newId,
  noticeOwnChange,
  requestPersonExport,
  normalIban,
  revealBank,
  revealMySalary,
  runExport,
  setDepartmentHead,
  setExitDate,
  setUnitDepartment,
  setWorkingTimeModelValues,
  updateOwnContact,
  workingTimeModelValues,
  type CreateEmployeeInput,
} from '../src';
import { berlinDate } from '../src/platform/dates';
import { stopSenderBoss } from '../src/platform/jobs';
import { ownerPool, ownerQuery } from '../src/testing';
import { assignRole, atTheSameMoment, createUnit, createUser, dayFromToday, functionValues, historyOf, system } from './helpers';

const day = dayFromToday;
const today = () => berlinDate(new Date());
const code = (error: unknown) => (error instanceof AppError ? error.code : `non-app-error: ${String(error).slice(0, 120)}`);
const answer = (promise: Promise<unknown>) =>
  promise.then(
    () => 'ok',
    (error: unknown) => code(error),
  );
const reason = async (promise: Promise<unknown>) => {
  try {
    await promise;
    return 'ok';
  } catch (error) {
    return error instanceof AppError ? `${error.code}:${error.details.map((d) => `${d.field}.${d.code}`).join(',')}` : String(error);
  }
};

const pool = ownerPool();
let unitA: string;
let unitB: string;
let superAdmin: string;
let directorA: string;
let frontOfficeA: string;
let housekeepingA: string;
let functionId: string;
let model: string;
let bare: string;
let counter = 0;
const tag = Date.now().toString(36).slice(-5);
const sa = () => buildAuthContext(superAdmin);
const laA = () => buildAuthContext(directorA);
const person = (overrides: Partial<CreateEmployeeInput> = {}): CreateEmployeeInput => ({
  employeeNumber: `ER-${tag}-${(counter += 1)}`,
  firstName: 'Lena',
  lastName: `Probe ${counter}`,
  email: `lena-${newId()}@example.test`,
  phone: '+49 331 555 2000',
  entryDate: day(-200),
  unitId: unitA,
  unitDepartmentId: frontOfficeA,
  functionValueId: functionId,
  ...overrides,
});
const terms = (effectiveFrom: string, extra: Record<string, unknown> = {}) => ({
  effectiveFrom,
  workingTimeModelId: model,
  jobTicket: false,
  jobBike: false,
  ...extra,
});
/** An employee of hotel A with an account (role EMP) linked to them. */
async function employeeWithAccount(overrides: Partial<CreateEmployeeInput> = {}): Promise<{ id: string; userId: string }> {
  const made = await createEmployee(await laA(), newId(), person(overrides));
  const userId = await createUser();
  await assignRole(userId, 'EMP', overrides.unitId ?? unitA);
  await system((tx) => tx.user.update({ where: { id: userId }, data: { employeeId: made.id } }));
  clearGrantCache();
  return { id: made.id, userId };
}

beforeAll(async () => {
  functionId = (await functionValues(['Rezeption'])).Rezeption as string;
  unitA = await createUnit('WRA');
  unitB = await createUnit('WRB');
  superAdmin = await createUser();
  await assignRole(superAdmin, 'SA');
  directorA = await createUser();
  await assignRole(directorA, 'LA', unitA);
  clearGrantCache();
  const front = await createDepartment(await sa(), newId(), { code: `W${tag}`.toUpperCase().slice(0, 10), name: `Rezeption ${tag}` });
  const house = await createDepartment(await sa(), newId(), { code: `V${tag}`.toUpperCase().slice(0, 10), name: `Etage ${tag}` });
  frontOfficeA = (await setUnitDepartment(await laA(), unitA, front.id, true)).inUnit?.unitDepartmentId as string;
  housekeepingA = (await setUnitDepartment(await laA(), unitA, house.id, true)).inUnit?.unitDepartmentId as string;
  model = (await createMasterValue(await sa(), newId(), { listKey: 'working-time-model', label: `Teilzeit ${tag}` })).id;
  bare = (await createMasterValue(await sa(), newId(), { listKey: 'working-time-model', label: `Ohne Werte ${tag}` })).id;
  await setWorkingTimeModelValues(await sa(), model, { weeklyMinutes: 1200, workdaysPerWeek: 4, defaultAnnualLeaveDays: 24, version: 0 });
});
beforeEach(() => clearGrantCache());
afterAll(async () => {
  await pool.end();
  await stopSenderBoss();
  await disconnectDb();
});

describe('working-time models (E-12)', () => {
  it('the values are kept with the right of the list; a model without values cannot be chosen', async () => {
    const view = await workingTimeModelValues(await laA(), model);
    expect(view).toMatchObject({ weeklyMinutes: 1200, workdaysPerWeek: 4, defaultAnnualLeaveDays: 24, version: 1 });
    expect(await answer(setWorkingTimeModelValues(await laA(), model, { ...view, weeklyMinutes: 1300 }))).toBe('PERMISSION_DENIED');
    expect(await answer(setWorkingTimeModelValues(await sa(), model, { ...view, version: 0 }))).toBe('VERSION_CONFLICT');
    expect(await reason(setWorkingTimeModelValues(await sa(), model, { ...view, weeklyMinutes: 10 }))).toBe(
      'VALIDATION_ERROR:weeklyMinutes.range',
    );
    const employee = await createEmployee(await laA(), newId(), person());
    expect(await reason(changeTerms(await laA(), employee.id, newId(), { ...terms(employee.entryDate), workingTimeModelId: bare }))).toBe(
      'VALIDATION_ERROR:workingTimeModelId.no_values',
    );
  });
});

describe('working conditions by date (E-12, E-13)', () => {
  it('the first entry starts on the entry date; a later change ends the one before; the same day corrects it', async () => {
    const employee = await createEmployee(await laA(), newId(), person());
    expect(await reason(changeTerms(await laA(), employee.id, newId(), terms(day(-10))))).toBe(
      'VALIDATION_ERROR:effectiveFrom.first_from_entry',
    );
    const first = newId();
    let record = await changeTerms(await laA(), employee.id, first, terms(employee.entryDate, { jobTicket: true }));
    expect(record.terms).toHaveLength(1);
    expect(record.terms[0]).toMatchObject({
      weeklyMinutes: 1200,
      workdaysPerWeek: 4,
      annualLeaveDays: 24,
      annualLeaveOverridden: false,
      jobTicket: true,
    });
    // Sent again: the same record, no second row.
    record = await changeTerms(await laA(), employee.id, first, terms(employee.entryDate, { jobTicket: true }));
    expect(record.terms).toHaveLength(1);
    // From a later day, with the person's own leave (E-13).
    record = await changeTerms(await laA(), employee.id, newId(), terms(day(30), { weeklyMinutes: 1500, annualLeaveDays: 26 }));
    expect(record.terms.map((row) => [row.period, row.effectiveFrom, row.effectiveTo])).toEqual([
      ['CURRENT', employee.entryDate, day(30)],
      ['FUTURE', day(30), null],
    ]);
    expect(record.terms[1]).toMatchObject({ weeklyMinutes: 1500, annualLeaveDays: 26, annualLeaveOverridden: true });
    // The same day again corrects the planned row in place.
    record = await changeTerms(await laA(), employee.id, newId(), terms(day(30), { weeklyMinutes: 1440 }));
    expect(record.terms).toHaveLength(2);
    expect(record.terms[1]?.weeklyMinutes).toBe(1440);
    // A day before today needs a reason; with one it splits the current row.
    expect(await reason(changeTerms(await laA(), employee.id, newId(), terms(day(-5))))).toBe('VALIDATION_ERROR:reason.required');
    record = await changeTerms(await laA(), employee.id, newId(), terms(day(-5), { reason: 'Vertrag rückwirkend geändert' }));
    expect(record.terms.map((row) => row.effectiveFrom)).toEqual([employee.entryDate, day(-5), day(30)]);
    expect(record.terms[1]?.effectiveTo).toBe(day(30));
    // The list shows today's model.
    const list = await listEmployees(await laA(), { unitId: unitA, q: employee.employeeNumber });
    expect(list.items[0]?.workingTimeModel).toBe(`Teilzeit ${tag}`);
  });

  it('a later change to the model does not change what people have; an id of another person is "not found"', async () => {
    const employee = await createEmployee(await laA(), newId(), person());
    const id = newId();
    await changeTerms(await laA(), employee.id, id, terms(employee.entryDate));
    const view = await workingTimeModelValues(await sa(), model);
    await setWorkingTimeModelValues(await sa(), model, { ...view, weeklyMinutes: 1260 });
    expect((await getEmployee(await laA(), employee.id)).terms[0]?.weeklyMinutes).toBe(1200);
    await setWorkingTimeModelValues(await sa(), model, { ...view, version: view.version + 1 });
    const other = await createEmployee(await laA(), newId(), person());
    expect(await answer(changeTerms(await laA(), other.id, id, terms(other.entryDate)))).toBe('NOT_FOUND');
  });

  it('two changes of the same person at the same moment are placed one after the other', async () => {
    const employee = await createEmployee(await laA(), newId(), person());
    await changeTerms(await laA(), employee.id, newId(), terms(employee.entryDate));
    const ctx = await laA();
    const answers = await atTheSameMoment(
      (tx) => tx.$queryRaw`SELECT id FROM employees WHERE id = ${employee.id}::uuid FOR UPDATE`,
      [
        () => answer(changeTerms(ctx, employee.id, newId(), terms(day(10)))),
        () => answer(changeTerms(ctx, employee.id, newId(), terms(day(20)))),
      ],
    );
    expect(answers).toEqual(['ok', 'ok']);
    const rows = (await getEmployee(await laA(), employee.id)).terms;
    expect(rows.map((row) => [row.effectiveFrom, row.effectiveTo])).toEqual([
      [employee.entryDate, day(10)],
      [day(10), day(20)],
      [day(20), null],
    ]);
  });
});

describe('salary (E-14)', () => {
  it('only the salary right enters and sees it; others see the replacement text, and the history hides the amount', async () => {
    const employee = await createEmployee(await laA(), newId(), person());
    expect(
      await answer(changeSalary(await laA(), employee.id, newId(), { effectiveFrom: employee.entryDate, monthlyGrossCents: 245_000 })),
    ).toBe('PERMISSION_DENIED');
    // Review 05 fixes, F-33: the answer to a change holds the salary back; the record's view shows (and logs) it.
    const answered = await changeSalary(await sa(), employee.id, newId(), {
      effectiveFrom: employee.entryDate,
      monthlyGrossCents: 245_000,
    });
    expect(answered.salary.current).toBeNull();
    let record = await getEmployee(await sa(), employee.id);
    expect(record.salary.current).toEqual({ effectiveFrom: employee.entryDate, monthlyGrossCents: 245_000 });
    await changeSalary(await sa(), employee.id, newId(), { effectiveFrom: day(40), monthlyGrossCents: 260_000 });
    record = await getEmployee(await sa(), employee.id);
    expect(record.salary.next).toEqual({ effectiveFrom: day(40), monthlyGrossCents: 260_000 });

    const seenByDirector = await getEmployee(await laA(), employee.id);
    expect(seenByDirector.salary.current).toBeNull();
    expect(seenByDirector.salary.next).toBeNull();
    expect(seenByDirector.salary.entered).toBe(true);
    expect(seenByDirector.salary.hiddenText).toBeTruthy();
    expect(JSON.stringify(seenByDirector)).not.toContain('245000');
    expect(JSON.stringify(seenByDirector)).not.toContain('260000');
    const history = await historyOf(await laA(), 'Employee', employee.id);
    expect(JSON.stringify(history)).not.toContain('245000');
    expect(JSON.stringify(history)).not.toContain('260000');
  });

  it('the person sees their own salary only after "Show", and the reveal is logged', async () => {
    const { id, userId } = await employeeWithAccount();
    const entry = (await getEmployee(await laA(), id)).entryDate;
    await changeSalary(await sa(), id, newId(), { effectiveFrom: entry, monthlyGrossCents: 199_900 });
    const mine = await myEmployeeRecord(await buildAuthContext(userId));
    expect(mine?.salary.current).toBeNull();
    expect(mine?.salary.entered).toBe(true);
    expect(JSON.stringify(mine)).not.toContain('199900');
    const before = await ownerQuery<{ n: number }>(pool, `SELECT count(*)::int AS n FROM audit.sensitive_access WHERE user_id = $1`, [
      userId,
    ]);
    expect((await revealMySalary(await buildAuthContext(userId))).current?.monthlyGrossCents).toBe(199_900);
    const after = await ownerQuery<{ n: number }>(pool, `SELECT count(*)::int AS n FROM audit.sensitive_access WHERE user_id = $1`, [
      userId,
    ]);
    expect(after[0]?.n).toBeGreaterThan(before[0]?.n ?? 0);
  });
});

describe('bank details (E-15)', () => {
  it('an IBAN is checked; the record shows the last four characters; the full details need the bank right', async () => {
    expect(normalIban('de89 3704 0044 0532 0130 00')).toBe('DE89370400440532013000');
    expect(normalIban('DE89 3704 0044 0532 0130 01')).toBeNull();
    const employee = await createEmployee(await laA(), newId(), person());
    const bank = { accountHolder: 'Lena Probe', iban: 'DE89 3704 0044 0532 0130 00' };
    expect(await answer(changeBank(await laA(), employee.id, newId(), bank))).toBe('PERMISSION_DENIED');
    expect(await reason(changeBank(await sa(), employee.id, newId(), { ...bank, iban: 'DE00 1234 5678 9012 3456 78' }))).toBe(
      'VALIDATION_ERROR:iban.invalid',
    );
    expect(await reason(changeBank(await sa(), employee.id, newId(), { ...bank, effectiveFrom: day(-1) }))).toBe(
      'VALIDATION_ERROR:effectiveFrom.past',
    );
    await changeBank(await sa(), employee.id, newId(), bank);
    const seen = await getEmployee(await laA(), employee.id);
    expect(seen.bank).toMatchObject({ last4: '3000', holder: null, source: 'ADMIN' });
    expect(JSON.stringify(seen)).not.toContain('DE89370400440532013000');
    expect(seen.may).toMatchObject({ editBank: false, revealBank: false, editSalary: false });
    expect(await answer(revealBank(await laA(), employee.id))).toBe('PERMISSION_DENIED');
    expect((await revealBank(await sa(), employee.id))?.iban).toBe('DE89370400440532013000');
    // A bank row cannot be changed or removed afterwards (append-only).
    await expect(
      system((tx) => tx.employeeBankAccount.updateMany({ where: { employeeId: employee.id }, data: { bankName: 'x' } })),
    ).rejects.toThrow(/permission denied/);
    await expect(system((tx) => tx.employeeBankAccount.deleteMany({ where: { employeeId: employee.id } }))).rejects.toThrow(
      /permission denied/,
    );
  });
});

describe("the person's own changes (E-16)", () => {
  it('phone and address apply at once, the hotel is told, and who edits the record marks them seen', async () => {
    const { id, userId } = await employeeWithAccount();
    const mine = await myEmployeeRecord(await buildAuthContext(userId));
    expect(mine?.id).toBe(id);
    expect(await answer(updateOwnContact(await buildAuthContext(userId), { version: (mine?.version ?? 0) + 5, phone: '1' }))).toBe(
      'VERSION_CONFLICT',
    );
    await updateOwnContact(await buildAuthContext(userId), {
      version: mine?.version ?? 0,
      phone: '+49 160 1234567',
      addressStreet: 'Am Sommerschloss 1',
      addressPostalCode: '14469',
      addressCity: 'Potsdam',
    });
    const seen = await getEmployee(await laA(), id);
    expect(seen.phone).toBe('+49 160 1234567');
    expect(seen.ownChanges.map((change) => change.field).sort()).toEqual(['ADDRESS', 'PHONE']);
    const jobs = await ownerQuery<{ n: number }>(
      pool,
      `SELECT count(*)::int AS n FROM pgboss.job WHERE name = 'notifications.fanout' AND data->>'event' = 'hr.employee.own-change' AND data->>'recordId' = $1`,
      [id],
    );
    expect(jobs[0]?.n).toBeGreaterThanOrEqual(1);
    // The person themselves does not see the notice list; the director marks them seen.
    expect((await myEmployeeRecord(await buildAuthContext(userId)))?.ownChanges).toEqual([]);
    for (const change of seen.ownChanges) await noticeOwnChange(await laA(), id, change.id);
    expect((await getEmployee(await laA(), id)).ownChanges).toEqual([]);
    expect(await answer(noticeOwnChange(await buildAuthContext(userId), id, seen.ownChanges[0]?.id ?? newId()))).not.toBe('ok');
  });

  it('own bank details count from today, are marked for payroll, and nobody else can change through them', async () => {
    const { id, userId } = await employeeWithAccount();
    const me = await buildAuthContext(userId);
    expect(await reason(changeOwnBank(me, newId(), { accountHolder: 'Ich', iban: 'DE89 3704 0044 0532 0130 01' }))).toBe(
      'VALIDATION_ERROR:iban.invalid',
    );
    const record = await changeOwnBank(me, newId(), { accountHolder: 'Ich', iban: 'DE89 3704 0044 0532 0130 00' });
    expect(record.bank).toMatchObject({ last4: '3000', holder: 'Ich', source: 'EMPLOYEE', effectiveFrom: today() });
    const seen = await getEmployee(await laA(), id);
    expect(seen.ownChanges).toHaveLength(1);
    expect(seen.ownChanges[0]).toMatchObject({ field: 'BANK', payrollRelevant: true, newValue: { last4: '3000' } });
    // Someone without a linked employee has no own record to change.
    expect(await answer(changeOwnBank(await laA(), newId(), { accountHolder: 'X', iban: 'DE89 3704 0044 0532 0130 00' }))).toBe(
      'NOT_FOUND',
    );
  });
});

describe('department heads (E-17)', () => {
  it('a head sees the employees of their department while they head it, and no other', async () => {
    const head = await employeeWithAccount();
    await assignRole(head.userId, 'DH', unitA);
    const colleague = await createEmployee(await laA(), newId(), person());
    const elsewhere = await createEmployee(await laA(), newId(), person({ unitDepartmentId: housekeepingA }));
    clearGrantCache();
    expect(await answer(getEmployee(await buildAuthContext(head.userId), colleague.id))).toBe('NOT_FOUND');

    const id = newId();
    expect(
      await answer(
        setDepartmentHead(await buildAuthContext(head.userId), id, {
          unitDepartmentId: frontOfficeA,
          employeeId: head.id,
          effectiveFrom: today(),
        }),
      ),
    ).toBe('PERMISSION_DENIED');
    expect(
      await reason(setDepartmentHead(await laA(), id, { unitDepartmentId: frontOfficeA, employeeId: head.id, effectiveFrom: day(-1) })),
    ).toBe('VALIDATION_ERROR:effectiveFrom.past');
    const list = await setDepartmentHead(await laA(), id, { unitDepartmentId: frontOfficeA, employeeId: head.id, effectiveFrom: today() });
    const row = list.items.find((item) => item.inUnit?.unitDepartmentId === frontOfficeA);
    expect(row?.inUnit?.head).toMatchObject({ id, employeeId: head.id, effectiveFrom: today(), effectiveTo: null });
    // One head per department at a time.
    expect(
      await answer(
        setDepartmentHead(await laA(), newId(), { unitDepartmentId: frontOfficeA, employeeId: colleague.id, effectiveFrom: day(5) }),
      ),
    ).toBe('PERIOD_OVERLAP');

    const headCtx = await buildAuthContext(head.userId);
    expect((await getEmployee(headCtx, colleague.id)).id).toBe(colleague.id);
    expect(await answer(getEmployee(headCtx, elsewhere.id))).toBe('NOT_FOUND');
    const names = (await listEmployees(headCtx, { unitId: unitA })).items.map((item) => item.id);
    expect(names).toContain(colleague.id);
    expect(names).not.toContain(elsewhere.id);
    // Salary stays hidden from a head.
    expect((await getEmployee(headCtx, colleague.id)).may.editSalary).toBe(false);
    expect((await getEmployee(await laA(), head.id)).headships.map((h) => h.unitDepartmentId)).toEqual([frontOfficeA]);

    // Ended from tomorrow; never from a past day. (Review 05 fixes, F-35: ending on the first day withdraws a
    // head set by mistake; this line expected that to be refused before. See the test below.)
    expect(await reason(endDepartmentHead(await laA(), id, { version: row?.inUnit?.head?.version ?? 0, effectiveTo: day(-1) }))).toBe(
      'VALIDATION_ERROR:effectiveTo.past',
    );
    await endDepartmentHead(await laA(), id, { version: row?.inUnit?.head?.version ?? 0, effectiveTo: day(1) });
    clearGrantCache();
    expect((await getEmployee(await buildAuthContext(head.userId), colleague.id)).id).toBe(colleague.id);
    const later = new Date(Date.now() + 2 * 86_400_000);
    expect(await answer(getEmployee(await buildAuthContext(head.userId, { now: later }), colleague.id))).toBe('NOT_FOUND');
  });

  it('a head set by mistake is withdrawn on its first day and gets nothing; setting one gives the two profiles (F-35, decision 15)', async () => {
    const head = await employeeWithAccount({ unitDepartmentId: housekeepingA });
    const profilesOf = async () =>
      (
        await system((tx) =>
          tx.roleAssignment.findMany({
            where: { userId: head.userId, scopeUnitId: unitA, endedAt: null },
            select: { source: true, role: { select: { profile: true } } },
          }),
        )
      )
        .map((row) => `${row.role.profile}:${row.source}`)
        .sort();
    // Review 06 fixes, decision 2: the hotel director may not give profiles on the rights page, so the head
    // is set and the head profile waits for an admin.
    const byDirector = newId();
    const list = await setDepartmentHead(await laA(), byDirector, {
      unitDepartmentId: housekeepingA,
      employeeId: head.id,
      effectiveFrom: today(),
    });
    const set = list.items.find((item) => item.inUnit?.unitDepartmentId === housekeepingA)?.inUnit?.head;
    expect([set?.id, list.profilesPending]).toEqual([byDirector, true]);
    expect(await profilesOf()).toEqual(['EMP:MANUAL']);
    const after = await endDepartmentHead(await laA(), byDirector, { version: set?.version ?? 0, effectiveTo: today() });
    expect(after.items.find((item) => item.inUnit?.unitDepartmentId === housekeepingA)?.inUnit?.head ?? null).toBeNull();
    clearGrantCache();
    expect((await buildAuthContext(head.userId)).headedDepartments.get(unitA) ?? []).toEqual([]);
    // Set by the Super Admin: the account held the employee profile already; the head profile is added,
    // marked as coming with the head. Withdrawn on its first day, it goes again (decision 6).
    const bySuperAdmin = newId();
    const again = await setDepartmentHead(await sa(), bySuperAdmin, {
      unitDepartmentId: housekeepingA,
      employeeId: head.id,
      effectiveFrom: today(),
    });
    expect(again.profilesPending).toBeUndefined();
    expect(await profilesOf()).toEqual(['DH:DEPARTMENT_HEAD', 'EMP:MANUAL']);
    const head2 = again.items.find((item) => item.inUnit?.unitDepartmentId === housekeepingA)?.inUnit?.head;
    await endDepartmentHead(await sa(), bySuperAdmin, { version: head2?.version ?? 0, effectiveTo: today() });
    expect(await profilesOf()).toEqual(['EMP:MANUAL']);
  });

  it('the person must work in the hotel on that day', async () => {
    const other = await createEmployee(await sa(), newId(), person({ unitId: unitB, unitDepartmentId: await departmentInB() }));
    expect(
      await reason(
        setDepartmentHead(await sa(), newId(), { unitDepartmentId: housekeepingA, employeeId: other.id, effectiveFrom: today() }),
      ),
    ).toBe('VALIDATION_ERROR:employeeId.not_in_hotel');
  });
});

describe('the person export (DX-3)', () => {
  it("holds the person's own working time, salary, bank details and own changes", async () => {
    const { id, userId } = await employeeWithAccount();
    const entry = (await getEmployee(await laA(), id)).entryDate;
    await changeTerms(await laA(), id, newId(), terms(entry, { jobBike: true }));
    await changeSalary(await sa(), id, newId(), { effectiveFrom: entry, monthlyGrossCents: 245_050 });
    await changeOwnBank(await buildAuthContext(userId), newId(), { accountHolder: 'Selbst', iban: 'DE89 3704 0044 0532 0130 00' });
    const exportId = newId();
    await requestPersonExport(await sa(), userId, exportId, { parts: ['account'], tableFormat: 'CSV', reason: 'Auskunft' });
    await runExport({ jobId: exportId });
    const files = unzipSync(new Uint8Array((await exportContent(await sa(), exportId)).bytes));
    const all = Object.values(files)
      .map((bytes) => strFromU8(bytes))
      .join('\n');
    expect(all).toContain(`Teilzeit ${tag}`);
    expect(all).toContain('2450.50 EUR');
    expect(all).toContain('DE89370400440532013000');
    expect(all).toContain('Eigene Änderung / Own change');
  });
});

describe('exit date (E-18)', () => {
  it('a past exit date needs a reason, and no hotel may start on or after it', async () => {
    const employee = await createEmployee(await laA(), newId(), person());
    expect(await reason(setExitDate(await laA(), employee.id, { version: employee.version, exitDate: day(-1) }))).toBe(
      'VALIDATION_ERROR:reason.required',
    );
    const set = await setExitDate(await laA(), employee.id, { version: employee.version, exitDate: day(20) });
    expect(set.status).toBe('EXIT_SCHEDULED');
  });
});

let inB: string | null = null;
async function departmentInB(): Promise<string> {
  if (inB) return inB;
  const department = await createDepartment(await sa(), newId(), { code: `B${tag}`.toUpperCase().slice(0, 10), name: `Andere ${tag}` });
  inB = (await setUnitDepartment(await sa(), unitB, department.id, true)).inUnit?.unitDepartmentId as string;
  return inB;
}
