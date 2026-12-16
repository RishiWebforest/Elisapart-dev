// Build step 5, part 1 (docs/plans/roster.md, rules R-1 to R-7): shift models and the draft of a week.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  AppError,
  buildAuthContext,
  clearGrantCache,
  createDepartment,
  createEmployee,
  createMasterValue,
  disconnectDb,
  grantRight,
  listShiftModels,
  mondayOf,
  newId,
  recordHistoryPage,
  removeShift,
  rosterWeek,
  saveShift,
  setDepartmentHead,
  setShiftModelValues,
  setUnitDepartment,
  type ShiftInput,
} from '../src';
import { stopSenderBoss } from '../src/platform/jobs';
import { holdLine, holdThen } from '../src/testing/hold';
import { assignRole, createUnit, createUser, dayFromToday, functionValues, moduleLive, readerOfTwoHotels, system } from './helpers';

const day = dayFromToday;
const code = (error: unknown) => {
  if (!(error instanceof AppError)) return `non-app-error: ${String(error).slice(0, 200)}`;
  const detail = error.details?.[0];
  return detail && error.code === 'VALIDATION_ERROR' ? `${error.code}:${detail.field}.${detail.code}` : error.code;
};
const answer = (promise: Promise<unknown>) => promise.then(() => 'ok', code);
const tag = Date.now().toString(36).slice(-5);
const as = (userId: string) => buildAuthContext(userId);
let unitA: string;
let unitB: string;
let superAdmin: string;
let director: string;
let staff: string;
let depFront: string;
let depHouse: string;
let depB: string;
let functionId: string;
let counter = 0;
const sa = () => as(superAdmin);

async function person(unitId = unitA, unitDepartmentId = depFront, entry = day(-100)) {
  counter += 1;
  return (
    await createEmployee(await sa(), newId(), {
      employeeNumber: `RD-${tag}-${counter}`,
      firstName: 'Rolf',
      lastName: `Dienst ${counter}`,
      email: `rolf-${newId()}@example.test`,
      phone: '+49 331 555 8080',
      entryDate: entry,
      unitId,
      unitDepartmentId,
      functionValueId: functionId,
    })
  ).id;
}
const shift = (employeeId: string, overrides: Partial<ShiftInput> = {}): ShiftInput => ({
  unitId: unitA,
  employeeId,
  shiftDate: day(8),
  startTime: '06:30',
  endTime: '14:30',
  endsNextDay: false,
  ...overrides,
});
const starter = async (label: string) =>
  (await system((tx) => tx.masterValue.findFirstOrThrow({ where: { listKey: 'shift-model', unitId: null, label }, select: { id: true } })))
    .id;

beforeAll(async () => {
  functionId = (await functionValues(['Rezeption'])).Rezeption as string;
  unitA = await createUnit('RSA');
  unitB = await createUnit('RSB');
  superAdmin = await createUser();
  await assignRole(superAdmin, 'SA');
  director = await createUser();
  await assignRole(director, 'LA', unitA);
  staff = await createUser();
  await assignRole(staff, 'EMP', unitA);
  clearGrantCache();
  for (const unit of [unitA, unitB]) await moduleLive(unit, ['roster', 'time'], superAdmin);
  const front = await createDepartment(await sa(), newId(), { code: `RF${tag}`.toUpperCase().slice(0, 10), name: `Front ${tag}` });
  const house = await createDepartment(await sa(), newId(), { code: `RH${tag}`.toUpperCase().slice(0, 10), name: `Haus ${tag}` });
  depFront = (await setUnitDepartment(await sa(), unitA, front.id, true)).inUnit?.unitDepartmentId as string;
  depHouse = (await setUnitDepartment(await sa(), unitA, house.id, true)).inUnit?.unitDepartmentId as string;
  depB = (await setUnitDepartment(await sa(), unitB, front.id, true)).inUnit?.unitDepartmentId as string;
});
beforeEach(() => clearGrantCache());
afterAll(async () => {
  await stopSenderBoss();
  await disconnectDb();
});

describe('shift models (decision 9, R-1)', () => {
  it('the three starter models are central values with their times', async () => {
    const list = await listShiftModels(await as(director), unitA);
    const names = list.models.filter((m) => !m.local).map((m) => [m.label, m.startTime, m.endTime]);
    expect(names).toEqual(
      expect.arrayContaining([
        ['Früh', '06:30', '14:30'],
        ['Spät', '14:00', '22:00'],
        ['Housekeeping', '08:00', '16:00'],
      ]),
    );
    expect(list.may).toEqual({ add: true, editLocal: true, editCentral: false, apply: true });
  });

  it("a hotel's own model gets its times from its keeper; a central one only from Central", async () => {
    const local = await createMasterValue(await as(director), newId(), {
      listKey: 'shift-model',
      label: `Mittel ${tag}`,
      unitId: unitA,
      centralMappingId: await starter('Früh'),
    });
    const values = {
      startTime: '10:00',
      endTime: '18:00',
      endsNextDay: false,
      colour: 'violet' as const,
      defaultUnitDepartmentId: depFront,
      parameters: { Pause: '30 min' },
    };
    const set = await setShiftModelValues(await as(director), local.id, { ...values, version: 0 });
    expect([set.startTime, set.endTime, set.colour, set.version]).toEqual(['10:00', '18:00', 'violet', 1]);
    expect(await answer(setShiftModelValues(await as(director), local.id, { ...values, endTime: '19:00', version: 0 }))).toBe(
      'VERSION_CONFLICT',
    );
    expect(await answer(setShiftModelValues(await as(director), local.id, { ...values, endTime: '09:00', version: 1 }))).toBe(
      'VALIDATION_ERROR:endTime.before_start',
    );
    expect(await answer(setShiftModelValues(await as(director), local.id, { ...values, defaultUnitDepartmentId: depB, version: 1 }))).toBe(
      'VALIDATION_ERROR:defaultUnitDepartmentId.not_in_hotel',
    );
    const night = { ...values, startTime: '22:00', endTime: '06:30', endsNextDay: true, defaultUnitDepartmentId: null };
    expect(await answer(setShiftModelValues(await as(director), await starter('Spät'), { ...night, version: 1 }))).toBe(
      'PERMISSION_DENIED',
    );
    expect(await answer(setShiftModelValues(await as(staff), local.id, { ...values, version: 1 }))).toBe('PERMISSION_DENIED');
    const history = await recordHistoryPage(await as(director), 'MasterValue', local.id);
    expect(JSON.stringify(history.entries)).toContain('10:00–18:00');
  });
});

describe('the draft of a week (R-1 to R-7)', () => {
  it('a roster admin plans shifts from a model or by hand; several a day and overlaps are allowed', async () => {
    const p = await person();
    const early = await starter('Früh');
    const first = await saveShift(await as(director), newId(), shift(p, { shiftModelValueId: early }));
    expect([first.shift.shiftModelName, first.shift.plannedMinutes, first.shift.unitDepartmentId, first.shift.colour]).toEqual([
      'Früh',
      480,
      depFront,
      'blue',
    ]);
    const overlap = await saveShift(await as(director), newId(), shift(p, { startTime: '12:00', endTime: '20:00' }));
    expect(overlap.shift.shiftModelName).toBeNull();
    const night = await saveShift(await as(director), newId(), shift(p, { startTime: '22:00', endTime: '06:00', endsNextDay: true }));
    expect(night.shift.plannedMinutes).toBe(480);
    const view = await rosterWeek(await as(director), unitA, mondayOf(day(8)));
    expect(view.shifts.filter((s) => s.employeeId === p)).toHaveLength(3);
    expect(view.people.find((row) => row.employeeId === p)?.inHotel.filter(Boolean).length).toBe(7);
    expect(view.may).toEqual({ edit: true, publish: true, print: true });
    expect(view.week?.version).toBeGreaterThanOrEqual(4);
  });

  it('refuses what the rules refuse: no right, not in the hotel that day, wrong department, a model of another hotel, bad times', async () => {
    const p = await person();
    expect(await answer(saveShift(await as(staff), newId(), shift(p)))).toBe('PERMISSION_DENIED');
    const elsewhere = await person(unitB, depB);
    expect(await answer(saveShift(await as(director), newId(), shift(elsewhere)))).toBe('VALIDATION_ERROR:employeeId.not_in_hotel');
    const later = await person(unitA, depFront, day(20));
    expect(await answer(saveShift(await as(director), newId(), shift(later, { shiftDate: day(8) })))).toBe(
      'VALIDATION_ERROR:employeeId.not_in_hotel',
    );
    expect(await answer(saveShift(await as(director), newId(), shift(p, { unitDepartmentId: depB })))).toBe(
      'VALIDATION_ERROR:unitDepartmentId.not_in_hotel',
    );
    const other = await createMasterValue(await sa(), newId(), {
      listKey: 'shift-model',
      label: `Fremd ${tag}`,
      unitId: unitB,
      centralMappingId: await starter('Früh'),
    });
    expect(await answer(saveShift(await as(director), newId(), shift(p, { shiftModelValueId: other.id })))).toBe(
      'VALIDATION_ERROR:shiftModelValueId.not_in_list',
    );
    expect(await answer(saveShift(await as(director), newId(), shift(p, { startTime: '14:00', endTime: '08:00' })))).toBe(
      'VALIDATION_ERROR:endTime.before_start',
    );
    expect(await answer(saveShift(await as(director), newId(), shift(p, { startTime: '25:00' })))).toBe(
      'VALIDATION_ERROR:startTime.invalid',
    );
  });

  it('a home-office day needs the person to hold the home-office right in the hotel (decision 6)', async () => {
    const p = await person();
    expect(await answer(saveShift(await as(director), newId(), shift(p, { isHomeOffice: true })))).toBe(
      'VALIDATION_ERROR:isHomeOffice.not_authorised',
    );
    const account = await createUser();
    await assignRole(account, 'EMP', unitA);
    await system((tx) => tx.user.update({ where: { id: account }, data: { employeeId: p } }));
    await grantRight(await sa(), { stepUpAt: new Date() }, account, newId(), {
      permissionKey: 'time.clock_home_office',
      effect: 'GRANT',
      scopeType: 'UNIT',
      scopeUnitId: unitA,
      recordScope: 'ALL',
      reason: 'Homeoffice vereinbart',
    });
    clearGrantCache();
    expect((await saveShift(await as(director), newId(), shift(p, { isHomeOffice: true }))).shift.isHomeOffice).toBe(true);
  });

  it('the same id again is one shift; a change needs the version read; a removed shift is in the history', async () => {
    const p = await person();
    const id = newId();
    const first = await saveShift(await as(director), id, shift(p));
    const again = await saveShift(await as(director), id, shift(p, { startTime: '07:00' }));
    expect(again.shift).toEqual(first.shift);
    const changed = await saveShift(await as(director), id, shift(p, { startTime: '07:00', version: first.shift.version }));
    expect(changed.shift.startTime).toBe('07:00');
    expect(await answer(saveShift(await as(director), id, shift(p, { startTime: '08:00', version: first.shift.version })))).toBe(
      'VERSION_CONFLICT',
    );
    expect(await answer(removeShift(await as(director), id, { version: first.shift.version }))).toBe('VERSION_CONFLICT');
    await removeShift(await as(director), id, { version: changed.shift.version });
    expect(await answer(removeShift(await as(director), id, { version: changed.shift.version }))).toBe('NOT_FOUND');
    const weekId = (
      await system((tx) =>
        tx.rosterWeek.findFirstOrThrow({
          where: { unitId: unitA, weekStart: new Date(`${mondayOf(day(8))}T00:00:00Z`) },
          select: { id: true },
        }),
      )
    ).id;
    const history = JSON.stringify((await recordHistoryPage(await as(director), 'RosterWeek', weekId)).entries);
    expect(history).toContain('07:00–14:30');
  });

  it('a week that has ended is read-only (R-6); a week runs Monday to Sunday', async () => {
    const p = await person();
    expect(await answer(saveShift(await as(director), newId(), shift(p, { shiftDate: day(-10) })))).toBe('INVALID_STATE');
    const past = await rosterWeek(await as(director), unitA, mondayOf(day(-10)));
    expect([past.past, past.may.edit]).toEqual([true, false]);
    expect(await answer(rosterWeek(await as(director), unitA, day(1) === mondayOf(day(1)) ? day(2) : day(1)))).toBe(
      'VALIDATION_ERROR:weekStart.not_monday',
    );
  });

  // Review 09 fixes, part 5 (F-13): the hold holds both people, so both saves wait and are let go together into the
  // first shift of a week that does not exist yet.
  it('two first shifts of a new week at the same moment make one week', async () => {
    const people = [await person(), await person()];
    const shiftDate = day(15);
    const ctx = await as(director);
    let answers: string[] = [];
    const held = await holdThen(
      ['SELECT 1 FROM employees WHERE id = ANY($1::uuid[]) FOR NO KEY UPDATE', [people]],
      async () => {
        answers = await Promise.all(people.map((p) => answer(saveShift(ctx, newId(), shift(p, { shiftDate })))));
      },
      null,
      2,
    );
    const weeks = await system((tx) =>
      tx.rosterWeek.count({ where: { unitId: unitA, weekStart: new Date(`${mondayOf(shiftDate)}T00:00:00Z`) } }),
    );
    expect({ waited: held.waited, answers, weeks }, holdLine(held)).toEqual({ waited: true, answers: ['ok', 'ok'], weeks: 1 });
  });
});

describe('who reads a draft (R-2; readers of two hotels, AGENT.md §6)', () => {
  it('an employee reads no draft; a department head only their department; a director of B who works in A no draft of A', async () => {
    const front = await person(unitA, depFront);
    const house = await person(unitA, depHouse);
    const ctx = await as(director);
    await saveShift(ctx, newId(), shift(front, { shiftDate: day(22) }));
    await saveShift(ctx, newId(), shift(house, { shiftDate: day(22), unitDepartmentId: depHouse }));
    const monday = mondayOf(day(22));
    expect(await answer(rosterWeek(await as(staff), unitA, monday))).toBe('PERMISSION_DENIED');
    // A department head of Front: only Front's people and shifts.
    const head = await person(unitA, depFront);
    const headAccount = await createUser();
    await assignRole(headAccount, 'EMP', unitA);
    await system((tx) => tx.user.update({ where: { id: headAccount }, data: { employeeId: head } }));
    await setDepartmentHead(await sa(), newId(), { unitDepartmentId: depFront, employeeId: head, effectiveFrom: day(0) });
    clearGrantCache();
    const asHead = await rosterWeek(await as(headAccount), unitA, monday);
    expect(asHead.departments.map((d) => d.id)).toEqual([depFront]);
    expect(asHead.people.some((row) => row.employeeId === house)).toBe(false);
    expect(asHead.shifts.every((s) => s.unitDepartmentId === depFront)).toBe(true);
    expect(asHead.may.edit).toBe(false);
    // The reader of two hotels: directs B, works in A. A's draft is not theirs; B's is, like a director of B alone.
    const twoHotels = await readerOfTwoHotels(unitB, unitA);
    const oneHotel = await createUser();
    await assignRole(oneHotel, 'LA', unitB);
    clearGrantCache();
    expect(await answer(rosterWeek(await as(twoHotels), unitA, monday))).toBe('PERMISSION_DENIED');
    // R-19: a week (a list of a hotel) asked for a hotel outside the reader's area.
    expect(await answer(rosterWeek(await as(oneHotel), unitA, monday))).toBe('UNIT_OUT_OF_SCOPE');
    expect(await answer(saveShift(await as(twoHotels), newId(), shift(front, { shiftDate: day(22) })))).toBe('PERMISSION_DENIED');
    expect(await answer(rosterWeek(await as(twoHotels), unitB, monday))).toBe('ok');
    expect(await answer(rosterWeek(await as(oneHotel), unitB, monday))).toBe('ok');
  });
});
