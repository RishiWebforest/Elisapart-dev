// Review 05, probes of part B (docs/reviews/2026-12-01-review-05-review-04-fixes-and-build-steps-3-4.md, appendix):
// each probe states the correct behaviour and is marked as an expected failure until its fix (decision 12).
// Review 05, temporary probes B1 to B10 (not product tests): the employee record (working-time models,
// department heads, bank details, working conditions, the audit search over personnel documents, salary
// reasons). Each asserts the CORRECT behaviour, so it fails when the suspected defect exists. Each prints one
// observation line and checks a control first ("control ..."), so a failed set-up is not mistaken for the defect.
// S1a#4 is not probed here: it is a screen flow (the core does as told); see the review report.
import { createHash } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  AppError,
  MASTER_LISTS,
  addAssignment,
  announceUpload,
  buildAuthContext,
  changeAssignment,
  changeBank,
  changeOwnBank,
  changeSalary,
  changeTerms,
  clearGrantCache,
  createDepartment,
  createEmployee,
  createMasterValue,
  createPersonnelDocument,
  deactivateNow,
  disconnectDb,
  endAssignment,
  getEmployee,
  getMasterValue,
  listDepartments,
  listEmployees,
  listMasterValues,
  newId,
  normalIban,
  personnelDocument,
  searchAudit,
  setDepartmentHead,
  setExitDate,
  setUnitDepartment,
  setWorkingTimeModelValues,
  updateEmployee,
  uploadContent,
  type AnnounceInput,
  type CreateEmployeeInput,
} from '../src';
import { berlinDate } from '../src/platform/dates';
import { stopSenderBoss } from '../src/platform/jobs';
import { ownerPool, ownerQuery } from '../src/testing';
import { assignRole, createUnit, createUser, dayFromToday, functionValues, historyOf, system } from './helpers';

// The runner hides console output of tests that pass; the observation of a probe that passes must show too.
const out = (line: string) => {
  if (process.env.PROBE_LOG) process.stderr.write(`[probe] ${line}\n`);
};
const pool = ownerPool();
const as = (userId: string, now?: Date) => buildAuthContext(userId, now ? { now } : {});
const code = (error: unknown) => {
  if (error instanceof AppError) {
    const details = error.details?.map((d) => `${d.field}.${d.code}`).join(',');
    return details ? `${error.code}:${details}` : error.code;
  }
  const e = error as { name?: string; code?: string; message?: string };
  const db = e.message?.match(/Code: `(\w+)`. Message: `([^`]*)`/);
  return `non-app-error: ${e.name} ${e.code ?? ''} ${db ? `${db[1]} ${db[2]}` : (e.message ?? String(error)).slice(0, 200)}`;
};
const answer = (promise: Promise<unknown>) =>
  promise.then(
    () => 'ok',
    (error: unknown) => code(error),
  );
const sha = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const tag = Date.now().toString(36).slice(-5);
const today = () => berlinDate(new Date());
const day = dayFromToday;
const IBAN_X = 'DE89 3704 0044 0532 0130 00'; // last4 3000
const IBAN_Y = 'DE02 1203 0000 0000 2020 51'; // last4 2051

let unitA: string; // ZSA
let unitB: string; // ZSB
let unitC: string; // ZSC: the audit-search hotel (B8)
let depA: string; // a plain department of A for "other" people
let depB: string;
let depC: string;
let functionId: string;
let superAdmin: string;
let directorA: string; // LA in A
let directorC: string; // LA in C
let model: string; // a central working-time model with values
let counter = 0;
const sa = (now?: Date) => as(superAdmin, now);
const person = (overrides: Partial<CreateEmployeeInput> = {}): CreateEmployeeInput => ({
  employeeNumber: `ZS5-${tag}-${(counter += 1)}`,
  firstName: 'Probe',
  lastName: `Mensch ${counter}`,
  email: `zs5-${newId()}@example.test`,
  phone: '+49 331 555 9100',
  entryDate: day(-100),
  unitId: unitA,
  unitDepartmentId: depA,
  functionValueId: functionId,
  ...overrides,
});
let depCounter = 0;
/** A new department switched on in the hotel: its central id and its row in the hotel. */
async function department(unitId: string): Promise<{ departmentId: string; unitDepartmentId: string }> {
  depCounter += 1;
  const made = await createDepartment(await sa(), newId(), {
    code: `S${depCounter}${tag}`.toUpperCase().slice(0, 10),
    name: `Abteilung S${depCounter} ${tag}`,
  });
  const row = await setUnitDepartment(await sa(), unitId, made.id, true);
  const unitDepartmentId = row.inUnit?.unitDepartmentId;
  if (!unitDepartmentId) throw new Error('setup: department not switched on');
  return { departmentId: made.id, unitDepartmentId };
}
async function link(userId: string, employeeId: string) {
  await system((tx) => tx.user.update({ where: { id: userId }, data: { employeeId } }));
  clearGrantCache();
}
/** An employee with an account linked to them, holding the given roles. */
async function employeeWithAccount(overrides: Partial<CreateEmployeeInput>, roles: [string, string][]) {
  const made = await createEmployee(await sa(), newId(), person(overrides));
  const userId = await createUser();
  for (const [role, unitId] of roles) await assignRole(userId, role, unitId);
  await link(userId, made.id);
  return { id: made.id, userId };
}
async function sensitiveCount(userId: string, fieldKey: string, employeeId: string) {
  const rows = await ownerQuery<{ n: number }>(
    pool,
    `SELECT count(*)::int AS n FROM audit.sensitive_access WHERE user_id = $1 AND field_key = $2 AND (entity_id = $3 OR subject_employee_id = $3)`,
    [userId, fieldKey, employeeId],
  );
  return rows[0]?.n ?? 0;
}

beforeAll(async () => {
  functionId = (await functionValues(['Rezeption'])).Rezeption as string;
  unitA = await createUnit('ZSA');
  unitB = await createUnit('ZSB');
  unitC = await createUnit('ZSC');
  const central = await system((tx) => tx.unit.findFirst({ where: { type: 'CENTRAL' }, select: { id: true } }));
  if (!central) await createUnit('ZSZ', 'CENTRAL');
  superAdmin = await createUser();
  await assignRole(superAdmin, 'SA');
  directorA = await createUser();
  await assignRole(directorA, 'LA', unitA);
  directorC = await createUser();
  await assignRole(directorC, 'LA', unitC);
  clearGrantCache();
  depA = (await department(unitA)).unitDepartmentId;
  depB = (await department(unitB)).unitDepartmentId;
  depC = (await department(unitC)).unitDepartmentId;
  model = (await createMasterValue(await sa(), newId(), { listKey: 'working-time-model', label: `ZS Modell ${tag}` })).id;
  await setWorkingTimeModelValues(await sa(), model, { weeklyMinutes: 1200, workdaysPerWeek: 4, defaultAnnualLeaveDays: 24, version: 0 });
  if (!normalIban(IBAN_X) || !normalIban(IBAN_Y)) throw new Error('setup: test IBANs invalid');
});
beforeEach(() => clearGrantCache());
afterAll(async () => {
  await pool.end();
  await stopSenderBoss();
  await disconnectDb();
});

// ── B1 (FR-A#0 and S2#0, the same defect) ────────────────────────────────

describe('B1 a hotel director and the working-time models', () => {
  // FR-A#0, S2#0
  // KNOWN-ISSUE: review 05, F-13 (probe B1); the fix takes this mark off.
  it.fails('B1 the director lists, opens and adds a hotel model of working-time models', async () => {
    const la = await as(directorA);
    const holds = `LA holds master_data_local=${Boolean(la.grants.units.get(unitA)?.get('admin.master_data_local'))} master_data_central=${Boolean(la.grants.group.get('admin.master_data_central'))}`;
    // Controls: the Super Admin lists the same list; the director lists and adds to another list with a hotel table.
    const saList = await answer(listMasterValues(await sa(), 'working-time-model', { unitId: unitA }));
    const laFunctions = await answer(listMasterValues(la, 'employee-function', { unitId: unitA }));
    const laAddFunction = await answer(
      createMasterValue(await as(directorA), newId(), {
        listKey: 'employee-function',
        label: `ZS Funktion ${tag}`,
        unitId: unitA,
        centralMappingId: functionId,
      }),
    );
    // Probes.
    const list = await answer(listMasterValues(await as(directorA), 'working-time-model', { unitId: unitA }));
    const open = await answer(getMasterValue(await as(directorA), model));
    const localId = newId();
    const add = await answer(
      createMasterValue(await as(directorA), localId, {
        listKey: 'working-time-model',
        label: `ZS Hausmodell ${tag}`,
        unitId: unitA,
        centralMappingId: model,
      }),
    );
    const saved = await system((tx) => tx.masterValue.count({ where: { id: localId } }));
    // Every generic list read by a keeper of one hotel.
    const failing: string[] = [];
    for (const def of MASTER_LISTS.filter((l) => l.storage === 'GENERIC')) {
      const result = await answer(listMasterValues(await as(directorA), def.key, { unitId: unitA }));
      if (result !== 'ok') failing.push(`${def.key}=${result.slice(0, 90)}`);
    }
    const obs = `${holds} | control SA list=${saList} LA employee-function list=${laFunctions} LA add local function=${laAddFunction} | probe LA working-time-model list=${list} open central model=${open} add local model=${add} savedRows=${saved} | lists failing for a hotel keeper=${JSON.stringify(failing)}`;
    out(`B1 ${obs}`);
    expect(saList === 'ok' && laFunctions === 'ok' && laAddFunction === 'ok', `control ${obs}`).toBe(true);
    expect({ list, open, add, saved, failing }, `B1 ${obs}`).toEqual({ list: 'ok', open: 'ok', add: 'ok', saved: 1, failing: [] });
  });
});

// ── B2 (S2#1) ────────────────────────────────────────────────────────────

describe('B2 a person who moved to another department and the head of the old one', () => {
  // S2#1
  // KNOWN-ISSUE: review 05, F-12 (probe B2); the fix takes this mark off.
  it.fails('B2 the head of Housekeeping still sees a person moved to Reception from today', async () => {
    const house = await department(unitA);
    const front = await department(unitA);
    const head = await employeeWithAccount({ unitDepartmentId: house.unitDepartmentId }, [
      ['EMP', unitA],
      ['DH', unitA],
    ]);
    await setDepartmentHead(await sa(), newId(), { unitDepartmentId: house.unitDepartmentId, employeeId: head.id, effectiveFrom: today() });
    const stays = await createEmployee(await sa(), newId(), person({ unitDepartmentId: house.unitDepartmentId }));
    const neverHere = await createEmployee(await sa(), newId(), person({ unitDepartmentId: front.unitDepartmentId }));
    const mover = await createEmployee(await sa(), newId(), person({ unitDepartmentId: house.unitDepartmentId }));
    const before = await answer(getEmployee(await as(head.userId), mover.id));
    const home = mover.assignments.find((row) => row.isHome);
    if (!home) throw new Error('setup: no home assignment');
    await changeAssignment(await sa(), mover.id, home.id, {
      version: home.version,
      effectiveFrom: today(),
      unitDepartmentId: front.unitDepartmentId,
      functionValueId: functionId,
    });
    const rows = await system((tx) =>
      tx.employeeUnit.findMany({
        where: { employeeId: mover.id },
        orderBy: { effectiveFrom: 'asc' },
        select: { isHome: true, effectiveTo: true, unitDepartmentId: true },
      }),
    );
    clearGrantCache();
    const headCtx = await as(head.userId);
    const controlStays = await answer(getEmployee(headCtx, stays.id));
    const controlNever = await answer(getEmployee(headCtx, neverHere.id));
    const probe = await answer(getEmployee(headCtx, mover.id));
    const listed = (await listEmployees(await as(head.userId), { unitId: unitA, limit: 100 })).items;
    const row = listed.find((item) => item.id === mover.id);
    const obs = `moverRows=${JSON.stringify(rows.map((r) => ({ home: r.isHome, to: r.effectiveTo?.toISOString().slice(0, 10) ?? null, dep: r.unitDepartmentId === house.unitDepartmentId ? 'house' : 'front' })))} | control head sees own-dept person=${controlStays} other-dept person=${controlNever} mover before move=${before} | probe head opens mover after move=${probe} listedForHead=${Boolean(row)}${row ? `(departmentName=${row.departmentName})` : ''}`;
    out(`B2 ${obs}`);
    expect(controlStays === 'ok' && controlNever === 'NOT_FOUND' && before === 'ok', `control ${obs}`).toBe(true);
    expect({ probe, listed: Boolean(row) }, `B2 ${obs}`).toEqual({ probe: 'NOT_FOUND', listed: false });
  });
});

// ── B3 (S2#2) ────────────────────────────────────────────────────────────

describe('B3 a headship that never ends', () => {
  // S2#2 (part: the person leaves the hotel)
  // KNOWN-ISSUE: review 05, F-12 (probe B3a); the fix takes this mark off.
  it.fails('B3a the head ends their assignment in the hotel and keeps the department reach', async () => {
    const house = await department(unitA);
    const member = await createEmployee(await sa(), newId(), person({ unitDepartmentId: house.unitDepartmentId }));
    const made = await createEmployee(await sa(), newId(), person({ unitId: unitB, unitDepartmentId: depB }));
    const assignmentId = newId();
    await addAssignment(await sa(), made.id, assignmentId, {
      unitId: unitA,
      unitDepartmentId: depA,
      functionValueId: functionId,
      effectiveFrom: day(-10),
    });
    const userId = await createUser();
    await assignRole(userId, 'EMP', unitB);
    await assignRole(userId, 'DH', unitA);
    await link(userId, made.id);
    await setDepartmentHead(await sa(), newId(), { unitDepartmentId: house.unitDepartmentId, employeeId: made.id, effectiveFrom: today() });
    clearGrantCache();
    const beforeCtx = await as(userId);
    const controlHeaded = beforeCtx.headedDepartments.get(unitA) ?? [];
    const controlSees = await answer(getEmployee(beforeCtx, member.id));
    const row = (await getEmployee(await sa(), made.id)).assignments.find((a) => a.id === assignmentId);
    if (!row) throw new Error('setup: no assignment in A');
    await endAssignment(await sa(), made.id, assignmentId, { version: row.version, effectiveTo: today() });
    clearGrantCache();
    const afterCtx = await as(userId);
    const headed = afterCtx.headedDepartments.get(unitA) ?? [];
    const sees = await answer(getEmployee(afterCtx, member.id));
    const heads = (await listDepartments(await sa(), unitA)).items.find((item) => item.id === house.departmentId)?.inUnit?.head;
    const obs = `control before end: headedInA=${controlHeaded.length} seesMember=${controlSees} | after the A assignment ended today: headedInA=${headed.length} seesMember=${sees} departmentsTab.head=${heads ? `${heads.name} to ${heads.effectiveTo}` : 'none'}`;
    out(`B3a ${obs}`);
    expect(controlHeaded.length === 1 && controlSees === 'ok', `control ${obs}`).toBe(true);
    expect({ headed: headed.length, sees }, `B3a ${obs}`).toEqual({ headed: 0, sees: 'NOT_FOUND' });
  });

  // S2#2 (part: the person is deactivated)
  // KNOWN-ISSUE: review 05, F-12 (probe B3b); the fix takes this mark off.
  it.fails('B3b a deactivated head is still named on the Departments tab', async () => {
    const house = await department(unitA);
    const head = await employeeWithAccount({ unitDepartmentId: depA }, [
      ['EMP', unitA],
      ['DH', unitA],
    ]);
    await setDepartmentHead(await sa(), newId(), { unitDepartmentId: house.unitDepartmentId, employeeId: head.id, effectiveFrom: today() });
    const before = (await listDepartments(await sa(), unitA)).items.find((item) => item.id === house.departmentId)?.inUnit?.head ?? null;
    const detail = await getEmployee(await sa(), head.id);
    await deactivateNow(await sa(), head.id, { version: detail.version, reason: 'Review 05 probe' });
    const status = (await getEmployee(await sa(), head.id)).status;
    const after = (await listDepartments(await sa(), unitA)).items.find((item) => item.id === house.departmentId)?.inUnit?.head ?? null;
    const rows = await system((tx) => tx.departmentHead.findMany({ where: { employeeId: head.id }, select: { effectiveTo: true } }));
    const obs = `control head before=${before?.employeeId === head.id} | status after deactivateNow=${status} departmentsTab.head=${after ? `${after.name} (to ${after.effectiveTo})` : 'none'} headRows.effectiveTo=${JSON.stringify(rows.map((r) => r.effectiveTo?.toISOString().slice(0, 10) ?? null))}`;
    out(`B3b ${obs}`);
    expect(before?.employeeId === head.id && status === 'DEACTIVATED', `control ${obs}`).toBe(true);
    expect(after, `B3b ${obs}`).toBeNull();
  });

  // S2#2 (part: the department is switched off and on again)
  // KNOWN-ISSUE: review 05, F-12 (probe B3c); the fix takes this mark off.
  it.fails('B3c a department switched off and on again brings its old head back', async () => {
    const headed = await department(unitA);
    const busy = await department(unitA);
    await createEmployee(await sa(), newId(), person({ unitDepartmentId: busy.unitDepartmentId }));
    const head = await employeeWithAccount({ unitDepartmentId: depA }, [
      ['EMP', unitA],
      ['DH', unitA],
    ]);
    await setDepartmentHead(await sa(), newId(), {
      unitDepartmentId: headed.unitDepartmentId,
      employeeId: head.id,
      effectiveFrom: today(),
    });
    const controlBusyOff = await answer(setUnitDepartment(await sa(), unitA, busy.departmentId, false));
    const off = await answer(setUnitDepartment(await sa(), unitA, headed.departmentId, false));
    clearGrantCache();
    const whileOff = (await as(head.userId)).headedDepartments.get(unitA) ?? [];
    const on = await answer(setUnitDepartment(await sa(), unitA, headed.departmentId, true));
    const after = (await listDepartments(await sa(), unitA)).items.find((item) => item.id === headed.departmentId)?.inUnit?.head ?? null;
    clearGrantCache();
    const headedAfter = (await as(head.userId)).headedDepartments.get(unitA) ?? [];
    const obs = `control switch off a department with a member=${controlBusyOff} | switch off headed department=${off} headedWhileOff=${whileOff.length} switch on again=${on} departmentsTab.head after=${after ? after.name : 'none'} headedAfter=${headedAfter.length}`;
    out(`B3c ${obs}`);
    expect(controlBusyOff, `control ${obs}`).toBe('DEPARTMENT_IN_USE');
    expect(off !== 'ok' || (after === null && whileOff.length === 0 && headedAfter.length === 0), `B3c ${obs}`).toBe(true);
  });
});

// ── B4 (S1a#1) ───────────────────────────────────────────────────────────

describe('B4 the bank account holder and the access log', () => {
  // S1a#1
  // KNOWN-ISSUE: review 05, F-14 (probe B4); the fix takes this mark off.
  it.fails('B4 the holder shown on the record is written to the access log', async () => {
    const made = await createEmployee(await sa(), newId(), person());
    await changeSalary(await sa(), made.id, newId(), { effectiveFrom: made.entryDate, monthlyGrossCents: 301_000 });
    const holder = `Kontoinhaber ${tag}`;
    await changeBank(await sa(), made.id, newId(), { accountHolder: holder, iban: IBAN_X });
    const salaryBefore = await sensitiveCount(superAdmin, 'hr.employee.salary', made.id);
    const bankBefore = await sensitiveCount(superAdmin, 'hr.employee.bank', made.id);
    const detail = await getEmployee(await sa(), made.id);
    const salaryAfter = await sensitiveCount(superAdmin, 'hr.employee.salary', made.id);
    const bankAfter = await sensitiveCount(superAdmin, 'hr.employee.bank', made.id);
    const obs = `getEmployee(SA): salary.current=${detail.salary.current?.monthlyGrossCents} salaryLog +${salaryAfter - salaryBefore} | bank.holder=${JSON.stringify(detail.bank?.holder)} bankLog +${bankAfter - bankBefore}`;
    out(`B4 ${obs}`);
    expect(detail.salary.current?.monthlyGrossCents === 301_000 && salaryAfter - salaryBefore >= 1, `control ${obs}`).toBe(true);
    expect(detail.bank?.holder, `setup ${obs}`).toBe(holder);
    expect(bankAfter - bankBefore, `B4 ${obs}`).toBeGreaterThanOrEqual(1);
  });
});

// ── B5 (S1a#2) ───────────────────────────────────────────────────────────

describe('B5 a planned bank row and the person own later change', () => {
  const state: { employeeId?: string; todayBank?: string; laterBank?: string; todayJson?: string } = {};
  beforeAll(async () => {
    const me = await employeeWithAccount({}, [['EMP', unitA]]);
    state.employeeId = me.id;
    await changeBank(await sa(), me.id, newId(), { effectiveFrom: day(10), accountHolder: 'Admin Plan', iban: IBAN_X });
    await changeOwnBank(await as(me.userId), newId(), { accountHolder: 'Selbst', iban: IBAN_Y });
    const now = await getEmployee(await sa(), me.id);
    state.todayBank = now.bank?.last4;
    state.todayJson = JSON.stringify({ bank: now.bank });
    const later = new Date(Date.now() + 10 * 86_400_000 + 3_600_000);
    state.laterBank = (await getEmployee(await sa(later), me.id)).bank?.last4;
  });

  // S1a#2 (part: the older plan overrides the newer own change)
  // KNOWN-ISSUE: review 05, F-14 (probe B5a); the fix takes this mark off.
  it.fails('B5a on the planned day the record shows the admin plan, not the person own newer account', async () => {
    const obs = `admin planned IBAN …3000 from +10; person changed own to …2051 today | today bank.last4=${state.todayBank} | at +10 days bank.last4=${state.laterBank}`;
    out(`B5a ${obs}`);
    expect(state.todayBank, `control ${obs}`).toBe('2051');
    expect(state.laterBank, `B5a ${obs}`).toBe('2051');
  });

  // S1a#2 (part: a planned bank change is shown nowhere)
  // KNOWN-ISSUE: review 05, F-14 (probe B5b); the fix takes this mark off.
  it.fails('B5b the planned bank change is visible on the record before its day', async () => {
    const plannedShown = (state.todayJson ?? '').includes('3000');
    const obs = `today's record bank part=${state.todayJson} plannedShown=${plannedShown}`;
    out(`B5b ${obs}`);
    expect(state.todayBank, `control ${obs}`).toBe('2051');
    expect(plannedShown, `B5b ${obs}`).toBe(true);
  });
});

// ── B7 (S1a#5) ───────────────────────────────────────────────────────────

describe('B7 a corrected entry date and the dated rows', () => {
  async function withRows() {
    const made = await createEmployee(await sa(), newId(), person());
    await changeTerms(await sa(), made.id, newId(), {
      effectiveFrom: made.entryDate,
      workingTimeModelId: model,
      jobTicket: false,
      jobBike: false,
    });
    await changeSalary(await sa(), made.id, newId(), { effectiveFrom: made.entryDate, monthlyGrossCents: 280_000 });
    return getEmployee(await sa(), made.id);
  }
  const firsts = async (employeeId: string) => {
    const terms = await system((tx) => tx.employeeTerms.findFirst({ where: { employeeId }, orderBy: { effectiveFrom: 'asc' } }));
    const salary = await system((tx) => tx.employeeSalary.findFirst({ where: { employeeId }, orderBy: { effectiveFrom: 'asc' } }));
    return {
      terms: terms?.effectiveFrom.toISOString().slice(0, 10) ?? null,
      salary: salary?.effectiveFrom.toISOString().slice(0, 10) ?? null,
    };
  };
  const master = (detail: Awaited<ReturnType<typeof getEmployee>>, entryDate: string) => ({
    version: detail.version,
    employeeNumber: detail.employeeNumber,
    firstName: detail.firstName,
    lastName: detail.lastName,
    email: detail.email,
    phone: detail.phone,
    entryDate,
  });

  // S1a#5 (part: earlier)
  // KNOWN-ISSUE: review 05, F-16 (probe B7a); the fix takes this mark off.
  it.fails('B7a an earlier entry date leaves days without working conditions and salary', async () => {
    const detail = await withRows();
    const target = day(-130);
    const result = await answer(updateEmployee(await sa(), detail.id, master(detail, target)));
    const after = await getEmployee(await sa(), detail.id);
    const rows = await firsts(detail.id);
    const obs = `update entry ${detail.entryDate} -> ${target}: ${result} | control assignment.from=${after.assignments[0]?.effectiveFrom} entryDate=${after.entryDate} | first terms from=${rows.terms} first salary from=${rows.salary}`;
    out(`B7a ${obs}`);
    expect(result === 'ok' && after.entryDate === target && after.assignments[0]?.effectiveFrom === target, `control ${obs}`).toBe(true);
    expect(rows, `B7a ${obs}`).toEqual({ terms: target, salary: target });
  });

  // S1a#5 (part: later)
  // KNOWN-ISSUE: review 05, F-16 (probe B7b); the fix takes this mark off.
  it.fails('B7b a later entry date leaves working conditions and salary before the entry', async () => {
    const detail = await withRows();
    const target = day(-90);
    const result = await answer(updateEmployee(await sa(), detail.id, master(detail, target)));
    const after = await getEmployee(await sa(), detail.id);
    const rows = await firsts(detail.id);
    const obs = `update entry ${detail.entryDate} -> ${target}: ${result} | assignment.from=${after.assignments[0]?.effectiveFrom} entryDate=${after.entryDate} | first terms from=${rows.terms} first salary from=${rows.salary}`;
    out(`B7b ${obs}`);
    // Control: the single assignment moves along (E-9), so the change itself is one the server accepts.
    expect(result !== 'ok' || after.assignments[0]?.effectiveFrom === target, `control ${obs}`).toBe(true);
    const beforeEntry = result === 'ok' && ((rows.terms ?? target) < target || (rows.salary ?? target) < target);
    expect(beforeEntry, `B7b ${obs}`).toBe(false);
  });
});

// ── B8 (S1b#3) ───────────────────────────────────────────────────────────

describe('B8 the audit search and internal disciplinary personnel documents', () => {
  // S1b#3
  // KNOWN-ISSUE: review 05, F-17 (probe B8); the fix takes this mark off.
  it.fails('B8 a director without the disciplinary right finds the internal warning in the audit search', async () => {
    const employee = await createEmployee(await sa(), newId(), person({ unitId: unitC, unitDepartmentId: depC }));
    const types = await system((tx) =>
      tx.masterValue.findMany({ where: { listKey: 'document-type', unitId: null, code: 'abmahnung' }, select: { id: true } }),
    );
    const typeId = types[0]?.id;
    if (!typeId) throw new Error('setup: type abmahnung missing');
    const docId = newId();
    await createPersonnelDocument(await sa(), employee.id, docId, { documentTypeId: typeId, visibility: 'INTERNAL' });
    const bytes = Buffer.from(`%PDF-1.7\n% Abmahnung ${tag} ${newId()}\n%%EOF\n`);
    const fileName = `Abmahnung-${employee.lastName.replace(/\s/g, '-')}-${tag}.pdf`;
    const ctx = await sa();
    const uploadId = newId();
    const target: AnnounceInput['target'] = { recordType: 'PersonnelDocument', recordId: docId, purpose: 'file' };
    const announced = await announceUpload(ctx, uploadId, {
      fileName,
      sizeBytes: bytes.length,
      sha256: sha(bytes),
      target,
      onDuplicate: 'new',
      documentTypeId: typeId,
    });
    if (announced.status !== 'ready') throw new Error(`setup: upload answered ${announced.status}`);
    await uploadContent(ctx, uploadId, bytes);

    const la = await as(directorC);
    const laHolds = `LA holds audit_view_unit=${Boolean(la.grants.units.get(unitC)?.get('platform.audit_view_unit'))} internal_view=${Boolean(la.grants.units.get(unitC)?.get('hr.personnel_file_internal_view'))} disciplinary_view=${Boolean(la.grants.units.get(unitC)?.get('hr.disciplinary_view'))}`;
    const controlOpen = await answer(personnelDocument(await as(directorC), docId));
    const entries: Awaited<ReturnType<typeof searchAudit>>['entries'] = [];
    let cursor: string | null = null;
    let search = 'ok';
    try {
      for (let page = 0; page < 20; page += 1) {
        const result = await searchAudit(await as(directorC), { unit: unitC }, cursor);
        entries.push(...result.entries);
        cursor = result.nextCursor;
        if (!cursor) break;
      }
    } catch (error) {
      search = code(error);
    }
    const employeeCreate = entries.some((e) => e.rootId === employee.id && e.action === 'CREATE');
    const aboutDoc = entries.filter((e) => e.entityId === docId || e.rootId === docId);
    const shownChanges = aboutDoc.flatMap((e) =>
      e.changes
        .filter((c) => !c.hidden)
        .map(
          (c) =>
            `${e.action}:${c.field}=${JSON.stringify(c.new)}${typeof c.new === 'string' && e.names[c.new] ? `(${e.names[c.new]})` : ''}`,
        ),
    );
    const obs = `${laHolds} | control LA opens the document=${controlOpen} search=${search} sees employee CREATE=${employeeCreate} | entries about the document=${aboutDoc.length} shown changes=${JSON.stringify(shownChanges)} recordLabels=${JSON.stringify(aboutDoc.map((e) => e.record.label))}`;
    out(`B8 ${obs}`);
    expect(controlOpen === 'NOT_FOUND' && search === 'ok' && employeeCreate, `control ${obs}`).toBe(true);
    expect(shownChanges, `B8 ${obs}`).toEqual([]);
  });
});

// ── B9 (S1b#4) ───────────────────────────────────────────────────────────

describe('B9 the reason of a salary change', () => {
  // S1b#4
  // KNOWN-ISSUE: review 05, F-17 (probe B9); the fix takes this mark off.
  it.fails('B9 a director without the salary right reads and finds the reason of a salary change', async () => {
    const made = await createEmployee(await sa(), newId(), person());
    await changeSalary(await sa(), made.id, newId(), { effectiveFrom: made.entryDate, monthlyGrossCents: 300_000 });
    const reasonText = `Korrektur auf 3.400 EUR ${tag}`;
    await changeSalary(await sa(), made.id, newId(), { effectiveFrom: day(-5), monthlyGrossCents: 340_000, reason: reasonText });
    const la = await as(directorA);
    const laHolds = `LA holds salary_view=${Boolean(la.grants.units.get(unitA)?.get('hr.salary_view'))}`;
    const history = await historyOf(la, 'Employee', made.id);
    const entry = history.find(
      (e) => e.changes.some((c) => c.field === 'salary') && e.changes.some((c) => c.field === 'salaryFrom' && c.new === day(-5)),
    );
    const salaryChange = entry?.changes.find((c) => c.field === 'salary');
    let found = 'n/a';
    try {
      const result = await searchAudit(await as(directorA), { unit: unitA, q: '3.400 EUR' });
      found = String(result.entries.some((e) => e.rootId === made.id && e.reason === reasonText));
    } catch (error) {
      found = code(error);
    }
    const obs = `${laHolds} | history entry found=${Boolean(entry)} salary change hidden=${salaryChange?.hidden === true} new=${JSON.stringify(salaryChange?.new)} | entry.reason=${JSON.stringify(entry?.reason)} | audit search q="3.400 EUR" finds the entry=${found}`;
    out(`B9 ${obs}`);
    expect(Boolean(entry) && salaryChange?.hidden === true && salaryChange?.new === null, `control ${obs}`).toBe(true);
    expect({ reason: entry?.reason ?? null, found }, `B9 ${obs}`).toEqual({ reason: null, found: 'false' });
  });
});

// ── B10 (S1a#8) ──────────────────────────────────────────────────────────

describe('B10 changes after the exit date and for a deactivated person', () => {
  const terms = (effectiveFrom: string) => ({ effectiveFrom, workingTimeModelId: model, jobTicket: true, jobBike: false });

  // S1a#8 (part: after the exit date)
  // KNOWN-ISSUE: review 05, F-33 (probe B10a); the fix takes this mark off.
  it.fails('B10a a salary and working conditions starting after the exit date', async () => {
    const made = await createEmployee(await sa(), newId(), person());
    await changeSalary(await sa(), made.id, newId(), { effectiveFrom: made.entryDate, monthlyGrossCents: 250_000 });
    await changeTerms(await sa(), made.id, newId(), terms(made.entryDate));
    const detail = await getEmployee(await sa(), made.id);
    await setExitDate(await sa(), made.id, { version: detail.version, exitDate: day(20) });
    const controlSalary = await answer(changeSalary(await sa(), made.id, newId(), { effectiveFrom: day(10), monthlyGrossCents: 260_000 }));
    const salary = await answer(changeSalary(await sa(), made.id, newId(), { effectiveFrom: day(40), monthlyGrossCents: 270_000 }));
    const termsAfter = await answer(changeTerms(await sa(), made.id, newId(), terms(day(40))));
    const obs = `exit +20 | control salary from +10=${controlSalary} | salary from +40=${salary} terms from +40=${termsAfter}`;
    out(`B10a ${obs}`);
    expect(controlSalary, `control ${obs}`).toBe('ok');
    expect({ salary: salary.split(':')[0], terms: termsAfter.split(':')[0] }, `B10a ${obs}`).toEqual({
      salary: 'VALIDATION_ERROR',
      terms: 'VALIDATION_ERROR',
    });
  });

  // S1a#8 (part: deactivated)
  // KNOWN-ISSUE: review 05, F-33 (probe B10b); the fix takes this mark off.
  it.fails('B10b salary, working conditions and bank details changed for a deactivated person', async () => {
    const made = await createEmployee(await sa(), newId(), person());
    await changeSalary(await sa(), made.id, newId(), { effectiveFrom: made.entryDate, monthlyGrossCents: 250_000 });
    await changeTerms(await sa(), made.id, newId(), terms(made.entryDate));
    const controlBank = await answer(changeBank(await sa(), made.id, newId(), { accountHolder: 'Vorher', iban: IBAN_X }));
    const detail = await getEmployee(await sa(), made.id);
    await deactivateNow(await sa(), made.id, { version: detail.version, reason: 'Review 05 probe' });
    const status = (await getEmployee(await sa(), made.id)).status;
    const controlAdd = await answer(
      addAssignment(await sa(), made.id, newId(), {
        unitId: unitB,
        unitDepartmentId: depB,
        functionValueId: functionId,
        effectiveFrom: today(),
      }),
    );
    const salary = await answer(changeSalary(await sa(), made.id, newId(), { effectiveFrom: day(1), monthlyGrossCents: 999_900 }));
    const termsResult = await answer(changeTerms(await sa(), made.id, newId(), terms(day(1))));
    const bank = await answer(changeBank(await sa(), made.id, newId(), { accountHolder: 'Nachher', iban: IBAN_Y }));
    const obs = `control bank before=${controlBank} status=${status} addAssignment after deactivation=${controlAdd} | salary=${salary} terms=${termsResult} bank=${bank}`;
    out(`B10b ${obs}`);
    expect(controlBank === 'ok' && status === 'DEACTIVATED' && controlAdd.startsWith('INVALID_STATE'), `control ${obs}`).toBe(true);
    expect({ salary: salary === 'ok', terms: termsResult === 'ok', bank: bank === 'ok' }, `B10b ${obs}`).toEqual({
      salary: false,
      terms: false,
      bank: false,
    });
  });
});
