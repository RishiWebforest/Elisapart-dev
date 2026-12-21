// Build step 6, part 4, slice 4a-2 (docs/plans/time-clock-part4.md, T-46 to T-48; D-8 to D-10): home office given and
// taken away through the rights engine, the hotel's confirmation deadline, the models in use, ADM-18's and SA-20's reads.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  accessToPath,
  AppError,
  buildAuthContext,
  changeTerms,
  clearGrantCache,
  createDepartment,
  createEmployee,
  createMasterValue,
  disconnectDb,
  grantRight,
  hotelTimeSettings,
  mondayOf,
  newId,
  publishWeeks,
  recordHistoryPage,
  saveShift,
  setHomeOffice,
  setHotelDeadline,
  setUnitDepartment,
  setWorkingTimeModelValues,
  timeStandards,
} from '../src';
import { stopSenderBoss } from '../src/platform/jobs';
import { unitsWhere } from '../src/platform/rights/engine/authorize';
import { assignRole, createUnit, createUser, dayFromToday, functionValues, moduleLive, system } from './helpers';

const code = (error: unknown) => (error instanceof AppError ? error.code : `non-app-error: ${String(error).slice(0, 200)}`);
const answer = (promise: Promise<unknown>) => promise.then(() => 'ok', code);
const as = (userId: string) => buildAuthContext(userId);
const tag = Date.now().toString(36).slice(-5);
let unitA: string;
let unitB: string;
let superAdmin: string;
let director: string;
let directorB: string;
let functionId: string;
let department: string;
let model: string;
let counter = 0;

/** A person of hotel A on the working-time model, with an account unless told otherwise. */
async function person(firstName: string, account = true): Promise<{ employeeId: string; userId: string | null }> {
  counter += 1;
  const made = await createEmployee(await as(superAdmin), newId(), {
    employeeNumber: `TS-${tag}-${counter}`,
    firstName,
    lastName: `Einstellung ${tag}`,
    email: `ts-${newId()}@example.test`,
    phone: '+49 331 555 4848',
    entryDate: dayFromToday(-60),
    unitId: unitA,
    unitDepartmentId: department,
    functionValueId: functionId,
  });
  await changeTerms(await as(superAdmin), made.id, newId(), {
    effectiveFrom: dayFromToday(-60),
    workingTimeModelId: model,
    jobTicket: false,
    jobBike: false,
  });
  if (!account) return { employeeId: made.id, userId: null };
  const userId = await createUser();
  await assignRole(userId, 'EMP', unitA);
  await system((tx) => tx.user.update({ where: { id: userId }, data: { employeeId: made.id } }));
  clearGrantCache();
  return { employeeId: made.id, userId };
}

beforeAll(async () => {
  functionId = (await functionValues(['Rezeption'])).Rezeption as string;
  unitA = await createUnit('FSA');
  unitB = await createUnit('FSB');
  superAdmin = await createUser();
  await assignRole(superAdmin, 'SA');
  director = await createUser();
  await assignRole(director, 'LA', unitA);
  directorB = await createUser();
  await assignRole(directorB, 'LA', unitB);
  clearGrantCache();
  for (const unit of [unitA, unitB]) await moduleLive(unit, ['roster', 'time'], superAdmin);
  const made = await createDepartment(await as(superAdmin), newId(), { code: `FS${tag}`.toUpperCase().slice(0, 10), name: `Einst ${tag}` });
  department = (await setUnitDepartment(await as(superAdmin), unitA, made.id, true)).inUnit?.unitDepartmentId as string;
  model = (await createMasterValue(await as(superAdmin), newId(), { listKey: 'working-time-model', label: `Modell ${tag}` })).id;
  await setWorkingTimeModelValues(await as(superAdmin), model, {
    weeklyMinutes: 2400,
    workdaysPerWeek: 5,
    defaultAnnualLeaveDays: 28,
    version: 0,
  });
});

afterAll(async () => {
  await stopSenderBoss();
  await disconnectDb();
});

describe('T-46: home-office permission on ADM-18', () => {
  it('the director gives it, the person may clock from home, then it is taken away with a reason; the shift stays counted', async () => {
    const p = await person('Hanna');
    const given = await setHomeOffice(await as(director), p.employeeId, { unitId: unitA, allowed: true });
    expect(given).toMatchObject({ hasAccount: true, publishedHomeOfficeShifts: 0 });
    expect(given.allowedSince).not.toBeNull();
    // The engine's right, in that hotel only.
    const ctx = await as(p.userId as string);
    expect(unitsWhere(ctx, 'time.clock_home_office').unitIds).toEqual([unitA]);
    // The same state twice answers the line.
    expect((await setHomeOffice(await as(director), p.employeeId, { unitId: unitA, allowed: true })).allowedSince).toEqual(
      given.allowedSince,
    );
    // A home-office shift next week, published.
    const day = dayFromToday(8);
    await saveShift(await as(director), newId(), {
      unitId: unitA,
      employeeId: p.employeeId,
      shiftDate: day,
      startTime: '09:00',
      endTime: '17:00',
      endsNextDay: false,
      isHomeOffice: true,
      unitDepartmentId: null,
    });
    const weeks = await system((tx) =>
      tx.rosterWeek.findMany({ where: { unitId: unitA, weekStart: new Date(`${mondayOf(day)}T00:00:00Z`) } }),
    );
    await publishWeeks(await as(director), newId(), { unitId: unitA, weeks: weeks.map((w) => ({ weekId: w.id, version: w.version })) });
    expect(await answer(setHomeOffice(await as(director), p.employeeId, { unitId: unitA, allowed: false }))).toBe('REASON_REQUIRED');
    const taken = await setHomeOffice(await as(director), p.employeeId, { unitId: unitA, allowed: false, reason: 'Projekt beendet' });
    expect(taken).toMatchObject({ allowedSince: null, publishedHomeOfficeShifts: 1 });
    clearGrantCache();
    expect(unitsWhere(await as(p.userId as string), 'time.clock_home_office').unitIds).toEqual([]);
    // The engine's history of the account names both.
    const history = await recordHistoryPage(await as(superAdmin), 'User', p.userId as string);
    expect(JSON.stringify(history)).toContain('time.clock_home_office');
  });

  it('refuses another hotel, a person without account, someone outside the hotel, oneself and an employee', async () => {
    const p = await person('Ida');
    const none = await person('Jana', false);
    expect(await answer(setHomeOffice(await as(directorB), p.employeeId, { unitId: unitB, allowed: true }))).toBe('NOT_FOUND');
    expect(await answer(setHomeOffice(await as(directorB), p.employeeId, { unitId: unitA, allowed: true }))).not.toBe('ok');
    expect(await answer(setHomeOffice(await as(director), none.employeeId, { unitId: unitA, allowed: true }))).toBe('INVALID_STATE');
    expect(await answer(setHomeOffice(await as(p.userId as string), p.employeeId, { unitId: unitA, allowed: true }))).toBe(
      'PERMISSION_DENIED',
    );
    const self = await person('Karla');
    await assignRole(self.userId as string, 'LA', unitA);
    clearGrantCache();
    expect(await answer(setHomeOffice(await as(self.userId as string), self.employeeId, { unitId: unitA, allowed: true }))).toBe(
      'SELF_GRANT_NOT_ALLOWED',
    );
  });
});

describe('T-47: the hotel confirmation deadline', () => {
  it('stricter than Central only; back to Central; the card says which counts', async () => {
    const ctx = await as(director);
    const before = await hotelTimeSettings(ctx, unitA, 2026);
    expect(before.deadline).toMatchObject({ central: { mode: 'BEFORE_SHIFT_START', hours: 24 }, hotel: null });
    const own = await setHotelDeadline(await as(director), { unitId: unitA, mode: 'HOURS_BEFORE_SHIFT', hours: 48 });
    expect(own).toMatchObject({ hotel: { mode: 'HOURS_BEFORE_SHIFT', hours: 48 }, effective: { mode: 'HOURS_BEFORE_SHIFT', hours: 48 } });
    expect(await answer(setHotelDeadline(await as(director), { unitId: unitA, mode: 'HOURS_BEFORE_SHIFT', hours: 12 }))).toBe(
      'SETTING_POLICY_VIOLATION',
    );
    expect(await answer(setHotelDeadline(await as(director), { unitId: unitA, mode: 'HOURS_BEFORE_SHIFT' }))).toBe('VALIDATION_ERROR');
    const back = await setHotelDeadline(await as(director), { unitId: unitA, central: true });
    expect(back).toMatchObject({ hotel: null, effective: { mode: 'BEFORE_SHIFT_START', hours: 24 } });
    expect(await answer(setHotelDeadline(await as(directorB), { unitId: unitA, central: true }))).not.toBe('ok');
  });
});

describe("ADM-18 and SA-20's reads", () => {
  it('ADM-18 and its menu entry open with the settings right alone (slice 4c-1)', async () => {
    const account = await createUser();
    await assignRole(account, 'EMP', unitA);
    await grantRight(await as(superAdmin), { stepUpAt: new Date() }, account, newId(), {
      permissionKey: 'time.settings_unit',
      effect: 'GRANT',
      scopeType: 'UNIT',
      scopeUnitId: unitA,
      recordScope: 'ALL',
      reason: 'Zeit-Einstellungen des Hotels',
    });
    clearGrantCache();
    const ctx = await as(account);
    expect(await accessToPath(ctx, '/admin/time/settings', unitA)).toMatchObject({ page: 'time-settings', access: 'ok' });
    expect(await accessToPath(ctx, '/admin/time', unitA)).toMatchObject({ page: 'time-admin', access: 'ok' });
  });

  it("ADM-18: the models in use with their people, home office per person, the year's holidays; read only for an employee: refused", async () => {
    await person('Lena');
    const view = await hotelTimeSettings(await as(director), unitA, 2026);
    const mine = view.models.find((m) => m.valueId === model);
    expect(mine).toMatchObject({ weeklyMinutes: 2400, workdaysPerWeek: 5, defaultAnnualLeaveDays: 28 });
    expect(mine?.people).toBeGreaterThanOrEqual(1);
    expect(view.homeOffice.map((l) => l.firstName)).toContain('Lena');
    expect(view.holidays.statutory).toEqual([]);
    expect(view.may.edit).toBe(true);
    const employee = await person('Mia');
    expect(await answer(hotelTimeSettings(await as(employee.userId as string), unitA, 2026))).toBe('PERMISSION_DENIED');
  });

  it('SA-20 opens for who holds the central standards right, under "Rules" (slice 4c-2)', async () => {
    expect(await accessToPath(await as(superAdmin), '/settings/time', null)).toMatchObject({
      page: 'time-standards',
      entry: 'rules',
      access: 'ok',
    });
    expect((await accessToPath(await as(director), '/settings/time', unitA)).access).toBe('no-access');
  });

  it('SA-20: the central values with bounds and policy, and the hotels that differ', async () => {
    await setHotelDeadline(await as(directorB), { unitId: unitB, mode: 'HOURS_BEFORE_SHIFT', hours: 48 });
    const view = await timeStandards(await as(superAdmin));
    const mode = view.roster.find((s) => s.key === 'roster.ack.deadlineMode');
    expect(mode).toMatchObject({ policy: 'UNIT_STRICTER_ONLY', options: ['BEFORE_SHIFT_START', 'HOURS_BEFORE_SHIFT'] });
    expect(mode?.hotels).toContainEqual(expect.objectContaining({ unitId: unitB, value: 'HOURS_BEFORE_SHIFT' }));
    const tries = view.timeTracking.find((s) => s.key === 'auth.kiosk.maxPinFailures');
    expect(tries).toMatchObject({ policy: 'UNIT_STRICTER_ONLY', min: 3, max: 10 });
    const window = view.timeTracking.find((s) => s.key === 'time.clock.matchWindowMinutes');
    expect(window).toMatchObject({ policy: 'UNIT_ANY', min: 15, max: 720 });
    expect(view.timeTracking.map((s) => s.key)).toEqual(
      expect.arrayContaining(['time.offline.maxAgeHours', 'time.offline.maxSkewMinutes']),
    );
    expect(view.may.edit).toBe(true);
    expect(await answer(timeStandards(await as(director)))).toBe('PERMISSION_DENIED');
  });

  it('SA-20 lists a hotel whose stored value is outside the bounds as not valid, and still opens', async () => {
    const odd = await createUnit('FSX');
    clearGrantCache();
    await system((tx) =>
      tx.setting.create({
        data: {
          id: newId(),
          key: 'auth.kiosk.maxPinFailures',
          unitId: odd,
          value: 20,
          effectiveFrom: new Date(Date.now() - 60_000),
          createdById: superAdmin,
        },
      }),
    );
    const view = await timeStandards(await as(superAdmin));
    const tries = view.timeTracking.find((s) => s.key === 'auth.kiosk.maxPinFailures');
    expect(tries?.hotels).toContainEqual({ unitId: odd, name: 'Test FSX', value: 20, invalid: true });
  });
});
