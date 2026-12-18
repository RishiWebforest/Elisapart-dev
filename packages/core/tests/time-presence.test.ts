// Build step 6, part 2 (docs/plans/time-clock-part2.md, rules T-7, T-12 to T-17, T-29 to T-33, X-21): the own phone,
// home office, live statuses, who sees who is working, the live board, the clock reminders and the portal's closing.
// Each test names its rule. Every call carries its own moment in a week some weeks ahead; hotels are kept apart by
// what they test (the board and the colleagues list count every row of their hotel).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  AppError,
  assignPin,
  buildAuthContext,
  clearGrantCache,
  clock,
  clockOwn,
  colleaguesOf,
  createDepartment,
  createEmployee,
  deactivateNow,
  disconnectDb,
  endStatus,
  endStatusFor,
  getEmployee,
  grantRight,
  identify,
  linkAccount,
  liveBoardOf,
  myTime,
  newId,
  publishWeeks,
  registerKioskDevice,
  revokeRight,
  runTimeTick,
  saveShift,
  setDepartmentHead,
  setExitDate,
  setStatus,
  setStatusAtKiosk,
  setStatusFor,
  setUnitDepartment,
  type ClockAction,
  type KioskContext,
} from '../src';
import { berlinDayTime } from '../src/platform/dates';
import { stopSenderBoss } from '../src/platform/jobs';
import { deliveryRules } from '../src/platform/notifications/delivery.service';
import { fireDueReminders } from '../src/platform/notifications/reminders.service';
import { inQuietPeriod, quietPeriodEnd } from '../src/platform/notifications/schedule';
import { closeStaleSessions, endRanOutStatuses } from '../src/modules/time/tick';
import { planClockReminders } from '../src/modules/time/reminders';
import { deliverNotifications } from '../src/testing';
import { holdLine, holdThen } from '../src/testing/hold';
import { assignRole, createUnit, createUser, dayFromToday, functionValues, moduleLive, readerOfTwoHotels, system } from './helpers';

const code = (error: unknown) => {
  if (!(error instanceof AppError)) return `non-app-error: ${String(error).slice(0, 200)}`;
  const detail = error.details?.[0];
  return detail && error.code === 'VALIDATION_ERROR' ? `${error.code}:${detail.field}.${detail.code}` : error.code;
};
const answer = (promise: Promise<unknown>) => promise.then(() => 'ok', code);
const tag = Date.now().toString(36).slice(-5);
const as = (userId: string) => buildAuthContext(userId);
/** The person's context at a moment of the test week (the roles are built on the real clock). */
const at = async (userId: string, now: Date) => ({ ...(await as(userId)), now });

interface Hotel {
  id: string;
  front: string;
  house: string;
  phone: { id: string; unitId: string };
  director: string;
}
let superAdmin: string;
let functionId: string;
let departments: { front: string; house: string };
/** A: the rules; B: a second hotel; C: the live board; E: the colleagues; S: the minute job; T: the time module in Test. */
const hotels: Record<'A' | 'B' | 'C' | 'E' | 'S' | 'T', Hotel> = {} as never;
let counter = 0;
let besprechung: string;

/** A Monday some weeks ahead; the week every case runs in. */
const monday = (() => {
  const day = new Date(`${dayFromToday(42)}T00:00:00Z`);
  day.setUTCDate(day.getUTCDate() - ((day.getUTCDay() + 6) % 7));
  return day.toISOString().slice(0, 10);
})();
const plus = (day: string, days: number) => new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const TUE = plus(monday, 1);
const WED = plus(monday, 2);
const THU = plus(monday, 3);
const FRI = plus(monday, 4);
const SAT = plus(monday, 5);
const time = (day: string, hhmm: string) => berlinDayTime(day, hhmm);

const kiosk = (now: Date, hotel: Hotel = hotels.A): KioskContext => ({ deviceId: hotel.phone.id, unitId: hotel.id, now });

async function makeHotel(code: string, stage: 'PRODUCTION' | 'TEST' = 'PRODUCTION'): Promise<Hotel> {
  const id = await createUnit(code);
  const director = await createUser();
  await assignRole(director, 'LA', id);
  clearGrantCache();
  const sa = await as(superAdmin);
  const front = (await setUnitDepartment(sa, id, departments.front, true)).inUnit?.unitDepartmentId as string;
  const house = (await setUnitDepartment(sa, id, departments.house, true)).inUnit?.unitDepartmentId as string;
  await moduleLive(id, stage === 'PRODUCTION' ? ['roster', 'time'] : ['roster'], superAdmin);
  if (stage === 'TEST') await system((tx) => tx.unitModule.create({ data: { id: newId(), unitId: id, module: 'time', stage: 'TEST' } }));
  const phoneId = newId();
  const sessionCtx = await as(superAdmin);
  // A phone is registered where the time module is not off (Test included).
  await registerKioskDevice(sessionCtx, phoneId, { unitId: id, name: 'Rezeption', idleReturnSeconds: 20, displayLocale: 'de' });
  return { id, front, house, phone: { id: phoneId, unitId: id }, director };
}

interface Person {
  employeeId: string;
  pin: string;
  account: string;
  name: string;
  /** The grant of `time.clock_home_office`, when given. */
  homeOfficeGrant?: string;
}

/** A person of a hotel (its front desk unless named), with a PIN and, unless told otherwise, an account of their own. */
async function person(
  firstName: string,
  hotel: Hotel = hotels.A,
  options: { department?: string; account?: boolean; homeOffice?: boolean } = {},
): Promise<Person> {
  counter += 1;
  const sa = await as(superAdmin);
  const employee = await createEmployee(sa, newId(), {
    employeeNumber: `LS-${tag}-${counter}`,
    firstName,
    lastName: `Status ${tag}`,
    email: `ls-${newId()}@example.test`,
    phone: '+49 331 555 7272',
    entryDate: dayFromToday(-100),
    unitId: hotel.id,
    unitDepartmentId: options.department ?? hotel.front,
    functionValueId: functionId,
  });
  const { pin } = await assignPin(sa, employee.id);
  let account = '';
  let homeOfficeGrant: string | undefined;
  if (options.account !== false) {
    account = await createUser();
    await assignRole(account, 'EMP', hotel.id);
    const fresh = await getEmployee(sa, employee.id);
    await linkAccount(sa, employee.id, { version: fresh.version, userId: account });
    if (options.homeOffice) {
      homeOfficeGrant = newId();
      await grantRight(await as(superAdmin), { stepUpAt: new Date() }, account, homeOfficeGrant, {
        permissionKey: 'time.clock_home_office',
        effect: 'GRANT',
        recordScope: 'ALL',
        scopeType: 'UNIT',
        scopeUnitId: hotel.id,
        reason: 'time-presence test',
      });
    }
    clearGrantCache();
  }
  return { employeeId: employee.id, pin, account, name: `${firstName} Status ${tag}`, homeOfficeGrant };
}

/** Saves the shifts in the hotel and publishes their weeks; returns each shift's key and version. */
async function publishShifts(
  hotel: Hotel,
  employeeId: string,
  shifts: { day: string; start: string; end: string; homeOffice?: boolean; department?: string }[],
): Promise<{ id: string; version: number; key: string }[]> {
  const ctx = await as(hotel.director);
  const saved: { id: string; version: number; key: string }[] = [];
  for (const s of shifts) {
    const made = await saveShift(ctx, newId(), {
      unitId: hotel.id,
      employeeId,
      shiftDate: s.day,
      startTime: s.start,
      endTime: s.end,
      endsNextDay: false,
      isHomeOffice: s.homeOffice ?? false,
      unitDepartmentId: s.department ?? null,
    });
    saved.push({ id: made.shift.id, version: made.shift.version, key: made.shift.shiftKey });
  }
  await publish(hotel);
  return saved;
}
async function publish(hotel: Hotel) {
  const weeks = await system((tx) => tx.rosterWeek.findMany({ where: { unitId: hotel.id, weekStart: new Date(`${monday}T00:00:00Z`) } }));
  await publishWeeks(await as(hotel.director), newId(), {
    unitId: hotel.id,
    weeks: weeks.map((w) => ({ weekId: w.id, version: w.version })),
  });
}

/** Types the PIN on the hotel's reception phone and presses one button, at one moment. */
async function press(p: Person, action: ClockAction, now: Date, hotel: Hotel = hotels.A) {
  const seen = await identify(kiosk(now, hotel), p.pin);
  return clock(kiosk(now, hotel), newId(), { ticket: seen.ticket, action });
}

const own = async (p: Person, action: Parameters<typeof clockOwn>[2]['action'], now: Date, hotel: Hotel = hotels.A, id = newId()) =>
  clockOwn(await at(p.account, now), id, { unitId: hotel.id, action });

async function recordsOf(employeeId: string) {
  return system((tx) =>
    tx.timeRecord.findMany({ where: { employeeId }, orderBy: [{ startAt: 'asc' }, { versionNo: 'asc' }], include: { pauses: true } }),
  );
}
const statusesOf = (employeeId: string) =>
  system((tx) => tx.presenceStatusEntry.findMany({ where: { employeeId }, orderBy: [{ startsAt: 'asc' }, { id: 'asc' }] }));
const remindersOf = (shiftKey: string) =>
  system((tx) => tx.reminder.findMany({ where: { entityType: 'Shift', entityId: shiftKey }, orderBy: [{ generation: 'asc' }] }));

beforeAll(async () => {
  functionId = (await functionValues(['Rezeption'])).Rezeption as string;
  superAdmin = await createUser();
  await assignRole(superAdmin, 'SA');
  clearGrantCache();
  const sa = await as(superAdmin);
  departments = {
    front: (await createDepartment(sa, newId(), { code: `LF${tag}`.toUpperCase().slice(0, 10), name: `Front ${tag}` })).id,
    house: (await createDepartment(sa, newId(), { code: `LH${tag}`.toUpperCase().slice(0, 10), name: `Haus ${tag}` })).id,
  };
  hotels.A = await makeHotel('LSA');
  hotels.B = await makeHotel('LSB');
  hotels.C = await makeHotel('LSC');
  hotels.E = await makeHotel('LSE');
  hotels.S = await makeHotel('LSF');
  hotels.T = await makeHotel('LSG', 'TEST');
  clearGrantCache();
  besprechung = (
    await system((tx) => tx.masterValue.findFirstOrThrow({ where: { listKey: 'presence-status', code: 'besprechung', unitId: null } }))
  ).id;
});

afterAll(async () => {
  await stopSenderBoss();
  await disconnectDb();
});

describe('T-7: pauses on the own phone', () => {
  it('a pause starts and ends on the own phone (source OWN_PHONE); the same press twice is one; work start and end stay at reception', async () => {
    const p = await person('Paula');
    await publishShifts(hotels.A, p.employeeId, [{ day: WED, start: '08:00', end: '16:00' }]);
    await press(p, 'WORK_START', time(WED, '08:00'));
    const id = newId();
    const started = await own(p, 'PAUSE_START', time(WED, '10:00'), hotels.A, id);
    expect(started).toMatchObject({ state: 'PAUSE', sinceAt: time(WED, '10:00') });
    // X-19: the same id again answers the first press.
    expect(await own(p, 'PAUSE_START', time(WED, '10:01'), hotels.A, id)).toEqual(started);
    expect(await answer(own(p, 'WORK_END', time(WED, '10:05')))).toBe('CLOCK_IN_REQUIRES_RECEPTION_DEVICE');
    expect(await answer(own(p, 'WORK_START', time(WED, '10:05')))).toBe('CLOCK_IN_REQUIRES_RECEPTION_DEVICE');
    // Home-office end ends only a home-office session.
    expect(await answer(own(p, 'HOME_OFFICE_END', time(WED, '10:05')))).toBe('CLOCK_IN_REQUIRES_RECEPTION_DEVICE');
    expect(await own(p, 'PAUSE_END', time(WED, '10:30'))).toMatchObject({ state: 'IN_SERVICE', pauseMinutes: 30 });
    expect(await answer(own(p, 'PAUSE_END', time(WED, '10:31')))).toBe('NO_PAUSE_OPEN');
    const end = await press(p, 'WORK_END', time(WED, '16:00'));
    expect(end).toMatchObject({ state: 'OFF', pauseMinutes: 30, workedMinutes: 450 });
    const last = (await recordsOf(p.employeeId)).at(-1);
    expect(last?.pauses.map((x) => [x.startSource, x.endSource])).toEqual([['OWN_PHONE', 'OWN_PHONE']]);
    const events = await system((tx) => tx.clockEvent.findMany({ where: { employeeId: p.employeeId }, orderBy: { occurredAt: 'asc' } }));
    expect(events.map((e) => [e.eventType, e.source, e.createdById])).toEqual([
      ['WORK_START', 'KIOSK', null],
      ['PAUSE_START', 'OWN_PHONE', p.account],
      ['PAUSE_END', 'OWN_PHONE', p.account],
      ['WORK_END', 'KIOSK', null],
    ]);
  });

  it('refused without time.clock_own, without an employee record, for another hotel, and out of service', async () => {
    const p = await person('Pia');
    expect(await answer(own(p, 'PAUSE_START', time(WED, '09:00')))).toBe('NOT_IN_SERVICE');
    await press(p, 'WORK_START', time(WED, '08:00'));
    // R-19: a hotel outside the person's area answers like a record that is not theirs.
    expect(await answer(own(p, 'PAUSE_START', time(WED, '09:00'), hotels.B))).toBe('NOT_FOUND');
    // A director holds the right for all records but has no employee record to clock.
    expect(
      await answer(clockOwn(await at(hotels.A.director, time(WED, '09:00')), newId(), { unitId: hotels.A.id, action: 'PAUSE_START' })),
    ).toBe('PERMISSION_DENIED');
    await grantRight(await as(superAdmin), { stepUpAt: new Date() }, p.account, newId(), {
      permissionKey: 'time.clock_own',
      effect: 'DENY',
      recordScope: 'ALL',
      scopeType: 'UNIT',
      scopeUnitId: hotels.A.id,
      reason: 'time-presence test: no own phone',
    });
    clearGrantCache();
    expect(await answer(own(p, 'PAUSE_START', time(WED, '09:00')))).toBe('PERMISSION_DENIED');
    // The reception phone still works for them.
    expect(await press(p, 'PAUSE_START', time(WED, '09:00'))).toMatchObject({ state: 'PAUSE' });
  });
});

describe('T-12: home office on the own phone', () => {
  it('with the right and a home-office shift: starts, pauses and ends on the own phone, late counted like any start', async () => {
    const p = await person('Hanna', hotels.A, { homeOffice: true });
    await publishShifts(hotels.A, p.employeeId, [{ day: WED, start: '09:00', end: '17:00', homeOffice: true }]);
    const view = await myTime(await at(p.account, time(WED, '09:12')));
    expect(view.homeOffice).toEqual([expect.objectContaining({ unitId: hotels.A.id, canStart: true, reason: null })]);
    expect(await own(p, 'HOME_OFFICE_START', time(WED, '09:12'))).toMatchObject({
      state: 'IN_SERVICE',
      lateMinutes: 12,
      lateBeyondTolerance: true,
      noShiftPlanned: false,
    });
    const inSession = await myTime(await at(p.account, time(WED, '10:12')));
    expect(inSession.sessions).toEqual([
      expect.objectContaining({ status: 'HOME_OFFICE', where: 'HOME_OFFICE', isHomeOffice: true, workedMinutes: 60 }),
    ]);
    expect(inSession.homeOffice[0]).toMatchObject({ canStart: false, reason: 'IN_SERVICE' });
    await own(p, 'PAUSE_START', time(WED, '12:00'));
    await own(p, 'PAUSE_END', time(WED, '12:30'));
    expect(await own(p, 'HOME_OFFICE_END', time(WED, '17:00'))).toMatchObject({ state: 'OFF', pauseMinutes: 30, workedMinutes: 438 });
    const last = (await recordsOf(p.employeeId)).at(-1);
    expect(last).toMatchObject({
      isHomeOffice: true,
      startSource: 'HOME_OFFICE_PHONE',
      endSource: 'HOME_OFFICE_PHONE',
      createdById: p.account,
    });
  });

  it('refused without a home-office shift, before its window, and once the right is taken away; reception ends any session', async () => {
    const p = await person('Hugo', hotels.A, { homeOffice: true });
    await publishShifts(hotels.A, p.employeeId, [
      { day: WED, start: '09:00', end: '17:00', homeOffice: true },
      { day: THU, start: '08:00', end: '16:00' },
      { day: FRI, start: '09:00', end: '17:00', homeOffice: true },
    ]);
    // The window opens `time.clock.matchWindowMinutes` (180) before the start.
    expect(await answer(own(p, 'HOME_OFFICE_START', time(WED, '05:59')))).toBe('NOT_ROSTERED_HOME_OFFICE');
    expect((await myTime(await at(p.account, time(WED, '05:59')))).homeOffice[0]).toMatchObject({
      canStart: false,
      reason: 'TOO_EARLY',
      from: time(WED, '06:00'),
    });
    await own(p, 'HOME_OFFICE_START', time(WED, '06:00'));
    // The reception phone may end a home-office session.
    expect(await press(p, 'WORK_END', time(WED, '12:00'))).toMatchObject({ state: 'OFF' });
    // Thursday's shift is at reception: no home office, and its session is not ended on the own phone.
    expect(await answer(own(p, 'HOME_OFFICE_START', time(THU, '08:00')))).toBe('NOT_ROSTERED_HOME_OFFICE');
    expect((await myTime(await at(p.account, time(THU, '07:00')))).homeOffice[0]).toMatchObject({ canStart: false, reason: 'NO_SHIFT' });
    await press(p, 'WORK_START', time(THU, '08:00'));
    expect(await answer(own(p, 'HOME_OFFICE_END', time(THU, '16:00')))).toBe('CLOCK_IN_REQUIRES_RECEPTION_DEVICE');
    await press(p, 'WORK_END', time(THU, '16:00'));
    // Review 09, condition 6: the right is asked at the moment of clocking; Friday's shift was published while it held.
    await revokeRight(await as(superAdmin), p.account, p.homeOfficeGrant as string, { reason: 'test' });
    clearGrantCache();
    expect(await answer(own(p, 'HOME_OFFICE_START', time(FRI, '09:00')))).toBe('HOME_OFFICE_NOT_AUTHORISED');
    expect((await myTime(await at(p.account, time(FRI, '09:00')))).homeOffice).toEqual([]);
    // Someone who never had the right.
    const q = await person('Quirin');
    expect(await answer(own(q, 'HOME_OFFICE_START', time(FRI, '09:00')))).toBe('HOME_OFFICE_NOT_AUTHORISED');
  });
});

describe('T-13, T-14, T-33: statuses', () => {
  it('set, replaced, ended, ended by work end; only in service; the fields of each kind', async () => {
    const p = await person('Selma');
    const ctx = (hhmm: string) => at(p.account, time(WED, hhmm));
    const outOfHouse = { unitId: hotels.A.id, kind: 'OUT_OF_HOUSE' as const, note: 'Metro', expectedReturnAt: time(WED, '11:30') };
    expect(await answer(setStatus(await ctx('07:00'), newId(), outOfHouse))).toBe('NOT_IN_SERVICE');
    await press(p, 'WORK_START', time(WED, '08:00'));
    const first = newId();
    const set = await setStatus(await ctx('09:00'), first, outOfHouse);
    // Decision 6: "leadership only" unless the person chooses "all".
    expect(set).toMatchObject({ kind: 'OUT_OF_HOUSE', note: 'Metro', visibility: 'LEADERSHIP_ONLY', setVia: 'EMPLOYEE', endedAt: null });
    expect(await setStatus(await ctx('09:01'), first, outOfHouse)).toEqual(set);
    const wrong = async (input: Record<string, unknown>) =>
      answer(setStatus(await ctx('09:00'), newId(), { ...outOfHouse, ...input } as never));
    expect(await wrong({ note: 'x'.repeat(201) })).toBe('VALIDATION_ERROR:note.length');
    expect(await wrong({ expectedReturnAt: time(WED, '08:59') })).toBe('VALIDATION_ERROR:expectedReturnAt.after_now');
    expect(await wrong({ labelValueId: besprechung })).toBe('VALIDATION_ERROR:labelValueId.not_used');
    expect(await wrong({ kind: 'TEMPORARY', note: null, expectedReturnAt: null })).toBe('VALIDATION_ERROR:labelValueId.required');
    expect(await wrong({ kind: 'TEMPORARY', labelValueId: besprechung, expectedReturnAt: null })).toBe('VALIDATION_ERROR:note.not_used');
    expect(await wrong({ kind: 'TEMPORARY', labelValueId: newId(), note: null, expectedReturnAt: null })).toBe(
      'VALIDATION_ERROR:labelValueId.not_in_list',
    );

    const temporary = await setStatus(await ctx('10:00'), newId(), {
      unitId: hotels.A.id,
      kind: 'TEMPORARY',
      labelValueId: besprechung,
      endsAt: time(WED, '11:00'),
    });
    expect(temporary).toMatchObject({ kind: 'TEMPORARY', label: 'Besprechung', endsAt: time(WED, '11:00') });
    expect(await endStatus(await ctx('10:30'), temporary.id)).toMatchObject({ endReason: 'ENDED', endedAt: time(WED, '10:30') });
    // Ending twice answers the entry as it is.
    expect(await endStatus(await ctx('10:31'), temporary.id)).toMatchObject({ endReason: 'ENDED', endedAt: time(WED, '10:30') });
    await setStatus(await ctx('12:00'), newId(), { ...outOfHouse, expectedReturnAt: null, visibility: 'ALL_EMPLOYEES' });
    await press(p, 'WORK_END', time(WED, '13:00'));
    expect((await statusesOf(p.employeeId)).map((s) => [s.kind, s.endReason, s.endedAt?.getTime(), s.endedById])).toEqual([
      ['OUT_OF_HOUSE', 'REPLACED', time(WED, '10:00').getTime(), p.account],
      ['TEMPORARY', 'ENDED', time(WED, '10:30').getTime(), p.account],
      ['OUT_OF_HOUSE', 'WORK_END', time(WED, '13:00').getTime(), p.account],
    ]);
    // Somebody else's entry is not found.
    const other = await person('Olga');
    expect(await answer(endStatus(await at(other.account, time(WED, '13:00')), first))).toBe('NOT_FOUND');
  });

  it('T-32: a temporary status runs out at its end; a new one or the minute job writes it as run out', async () => {
    const p = await person('Rita');
    await press(p, 'WORK_START', time(WED, '08:00'));
    const meeting = { unitId: hotels.A.id, kind: 'TEMPORARY' as const, labelValueId: besprechung };
    await setStatus(await at(p.account, time(WED, '10:00')), newId(), { ...meeting, endsAt: time(WED, '10:30') });
    expect((await myTime(await at(p.account, time(WED, '10:15')))).sessions[0]).toMatchObject({ status: 'TEMPORARY' });
    // Past its end it no longer counts, written or not.
    expect((await myTime(await at(p.account, time(WED, '10:45')))).sessions[0]).toMatchObject({ status: 'IN_SERVICE', statusEntry: null });
    await setStatus(await at(p.account, time(WED, '10:50')), newId(), { ...meeting, endsAt: time(WED, '11:30') });
    expect(await endRanOutStatuses(time(WED, '11:40'), [hotels.A.id])).toMatchObject({ statusesRanOut: expect.any(Number) });
    expect((await statusesOf(p.employeeId)).map((s) => [s.endReason, s.endedAt?.getTime(), s.endedById])).toEqual([
      ['RAN_OUT', time(WED, '10:30').getTime(), null],
      ['RAN_OUT', time(WED, '11:30').getTime(), null],
    ]);
  });

  it('T-14: who holds time.status_set_manual sets and ends a status for someone in service; others are refused', async () => {
    const p = await person('Mara');
    const colleague = await person('Kai');
    const director = await at(hotels.A.director, time(WED, '09:00'));
    const input = { employeeId: p.employeeId, unitId: hotels.A.id, kind: 'OUT_OF_HOUSE' as const, note: 'Bank' };
    expect(await answer(setStatusFor(director, newId(), input))).toBe('NOT_IN_SERVICE');
    await press(p, 'WORK_START', time(WED, '08:00'));
    const set = await setStatusFor(director, newId(), input);
    expect(set).toMatchObject({ setVia: 'ADMIN', visibility: 'LEADERSHIP_ONLY' });
    expect(await answer(setStatusFor(await at(colleague.account, time(WED, '09:00')), newId(), input))).toBe('PERMISSION_DENIED');
    expect(await answer(setStatusFor(await at(hotels.B.director, time(WED, '09:00')), newId(), input))).toBe('NOT_FOUND');
    expect(await answer(endStatusFor(await at(colleague.account, time(WED, '09:30')), set.id))).toBe('PERMISSION_DENIED');
    expect(await endStatusFor(await at(hotels.A.director, time(WED, '09:30')), set.id)).toMatchObject({ endReason: 'ENDED' });
    const [row] = await statusesOf(p.employeeId);
    expect(row).toMatchObject({ setById: hotels.A.director, endedById: hotels.A.director });
  });

  it('T-33: the reception phone sets a status with quick choices; an expired ticket and a wrong choice are refused', async () => {
    const p = await person('Timo');
    const seenOff = await identify(kiosk(time(WED, '07:00')), p.pin);
    expect(await answer(setStatusAtKiosk(kiosk(time(WED, '07:00')), newId(), { ticket: seenOff.ticket, kind: 'OUT_OF_HOUSE' }))).toBe(
      'NOT_IN_SERVICE',
    );
    await press(p, 'WORK_START', time(WED, '08:00'));
    const seen = await identify(kiosk(time(WED, '09:00')), p.pin);
    const set = await setStatusAtKiosk(kiosk(time(WED, '09:00')), newId(), {
      ticket: seen.ticket,
      kind: 'OUT_OF_HOUSE',
      returnInMinutes: 60,
      visibility: 'ALL_EMPLOYEES',
    });
    expect(set).toMatchObject({ setVia: 'KIOSK', expectedReturnAt: time(WED, '10:00'), note: null, visibility: 'ALL_EMPLOYEES' });
    const temporary = await setStatusAtKiosk(kiosk(time(WED, '09:00')), newId(), {
      ticket: seen.ticket,
      kind: 'TEMPORARY',
      labelValueId: besprechung,
      endsInMinutes: 30,
    });
    expect(temporary).toMatchObject({ kind: 'TEMPORARY', endsAt: time(WED, '09:30') });
    expect(
      await answer(setStatusAtKiosk(kiosk(time(WED, '09:00')), newId(), { ticket: seen.ticket, kind: 'OUT_OF_HOUSE', returnInMinutes: 0 })),
    ).toBe('VALIDATION_ERROR:returnIn.range');
    // The ticket lasts the idle return (20 s) plus 10 s.
    const late = new Date(time(WED, '09:00').getTime() + 31_000);
    expect(await answer(setStatusAtKiosk(kiosk(late), newId(), { ticket: seen.ticket, kind: 'OUT_OF_HOUSE' }))).toBe(
      'KIOSK_TICKET_EXPIRED',
    );
    const [first] = await statusesOf(p.employeeId);
    expect(first).toMatchObject({ kioskDeviceId: hotels.A.phone.id, setById: p.account, endReason: 'REPLACED' });
  });
});

describe('T-15, T-29: who sees who is working (EMP-08)', () => {
  it('statuses by T-29; the note for all or for leadership: a colleague, the person, the heads, the director', async () => {
    const E = hotels.E;
    const laura = await person('Laura', E);
    const jonas = await person('Jonas', E);
    const mia = await person('Mia', E, { department: E.house });
    const tom = await person('Tom', E);
    const ole = await person('Ole', E, { department: E.house });
    const headFront = await person('Frida', E);
    const headHouse = await person('Hans', E, { department: E.house });
    for (const [head, dep] of [
      [headFront, E.front],
      [headHouse, E.house],
    ] as const)
      await setDepartmentHead(await as(superAdmin), newId(), {
        unitDepartmentId: dep,
        employeeId: head.employeeId,
        effectiveFrom: dayFromToday(0),
      });
    clearGrantCache();
    for (const p of [laura, jonas, mia, tom, ole]) await press(p, 'WORK_START', time(WED, '08:00'), E);
    await press(mia, 'PAUSE_START', time(WED, '09:20'), E);
    await setStatus(await at(laura.account, time(WED, '09:30')), newId(), {
      unitId: E.id,
      kind: 'OUT_OF_HOUSE',
      note: 'Arzt',
      expectedReturnAt: time(WED, '11:00'),
    });
    await setStatus(await at(ole.account, time(WED, '09:35')), newId(), {
      unitId: E.id,
      kind: 'OUT_OF_HOUSE',
      note: 'Metro',
      expectedReturnAt: time(WED, '11:30'),
      visibility: 'ALL_EMPLOYEES',
    });
    await setStatus(await at(tom.account, time(WED, '09:40')), newId(), {
      unitId: E.id,
      kind: 'TEMPORARY',
      labelValueId: besprechung,
      endsAt: time(WED, '11:00'),
    });
    const read = async (userId: string) => colleaguesOf(await at(userId, time(WED, '10:00')), E.id);
    const asJonas = await read(jonas.account);
    const row = (view: Awaited<ReturnType<typeof read>>, p: Person) => view.rows.find((r) => r.employeeId === p.employeeId);
    expect(asJonas.rows.map((r) => r.employeeId).sort()).toEqual([laura, jonas, mia, tom, ole].map((p) => p.employeeId).sort());
    expect(row(asJonas, mia)).toMatchObject({ status: 'PAUSE', group: 'PAUSE', sinceAt: time(WED, '09:20') });
    expect(row(asJonas, tom)).toMatchObject({ status: 'TEMPORARY', group: 'IN_SERVICE', label: 'Besprechung', endsAt: time(WED, '11:00') });
    expect(row(asJonas, jonas)).toMatchObject({ status: 'IN_SERVICE', where: 'RECEPTION', deviceName: 'Rezeption', isMe: true });
    expect(row(asJonas, laura)).toMatchObject({
      status: 'OUT_OF_HOUSE',
      note: null,
      expectedReturnAt: null,
      noteHidden: true,
      visibility: 'LEADERSHIP_ONLY',
    });
    expect(row(asJonas, ole)).toMatchObject({
      status: 'OUT_OF_HOUSE',
      note: 'Metro',
      expectedReturnAt: time(WED, '11:30'),
      visibility: 'ALL_EMPLOYEES',
    });
    expect(row(asJonas, tom)?.visibility).toBeNull();
    expect(asJonas.counts).toEqual({ IN_SERVICE: 2, PAUSE: 1, HOME_OFFICE: 0, OUT_OF_HOUSE: 2 });
    expect(JSON.stringify(asJonas)).not.toContain('Arzt');
    // The person, the head of their department and the director see the note; the head of another department does not.
    for (const reader of [laura.account, headFront.account, E.director])
      expect(row(await read(reader), laura), reader).toMatchObject({
        note: 'Arzt',
        expectedReturnAt: time(WED, '11:00'),
        noteHidden: false,
      });
    expect(row(await read(headHouse.account), laura)).toMatchObject({ note: null, noteHidden: true });
    // Readers of two hotels (AGENT.md §6): the director of another hotel who works in E sees E's colleagues as an
    // employee does, never the note.
    const twoHotels = await readerOfTwoHotels(hotels.B.id, E.id);
    clearGrantCache();
    expect(row(await read(twoHotels), laura)).toMatchObject({ noteHidden: true, note: null });
    // Somebody of another hotel only: not in their area.
    expect(await answer(read(hotels.B.director))).toBe('UNIT_OUT_OF_SCOPE');

    // Work ends; people who are off are not listed. Nobody in: the next shift today.
    for (const p of [laura, jonas, mia, tom, ole]) await press(p, 'WORK_END', time(WED, '16:00'), E);
    await publishShifts(E, jonas.employeeId, [{ day: THU, start: '06:30', end: '14:30' }]);
    const empty = await colleaguesOf(await at(laura.account, time(THU, '05:00')), E.id);
    expect(empty.rows).toEqual([]);
    expect(empty.nextShift).toMatchObject({ employeeId: jonas.employeeId, name: jonas.name, startAt: time(THU, '06:30') });
    expect((await statusesOf(laura.employeeId))[0]).toMatchObject({ endReason: 'WORK_END' });
  });
});

describe('T-30: the live board (ADM-07)', () => {
  it('in service, planned, missing start with its reminder, missing end, no shift, late; done for the day drop off', async () => {
    const C = hotels.C;
    const a = await person('Anna', C);
    const b = await person('Ben', C);
    const c = await person('Cleo', C);
    const d = await person('Dirk', C);
    const e = await person('Emil', C);
    const f = await person('Fiete', C);
    const [aShift] = await publishShifts(C, a.employeeId, [{ day: WED, start: '08:00', end: '16:00' }]);
    await publishShifts(C, b.employeeId, [{ day: WED, start: '08:00', end: '12:00' }]);
    await publishShifts(C, c.employeeId, [{ day: WED, start: '06:00', end: '07:00' }]);
    await publishShifts(C, e.employeeId, [{ day: WED, start: '10:00', end: '18:00' }]);
    await publishShifts(C, f.employeeId, [{ day: WED, start: '08:00', end: '16:00' }]);
    await press(c, 'WORK_START', time(WED, '06:00'), C);
    await press(c, 'WORK_END', time(WED, '07:00'), C);
    await press(b, 'WORK_START', time(WED, '07:58'), C);
    // The minute job at 08:10 reminds Anna and Fiete (Ben and Cleo clocked); Anna's fires a minute later.
    expect(await planClockReminders(time(WED, '08:10'), [C.id])).toEqual({ remindersPlanned: 2 });
    await fireDueReminders({ now: time(WED, '08:11'), only: { entityType: 'Shift', entityId: aShift?.key as string } });
    await press(f, 'WORK_START', time(WED, '08:20'), C);
    await press(d, 'WORK_START', time(WED, '08:30'), C);

    const board = await liveBoardOf(await at(C.director, time(WED, '09:00')), C.id);
    const row = (p: Person) => board.rows.find((r) => r.employeeId === p.employeeId);
    expect(board.rows.map((r) => r.employeeId).sort()).toEqual([a, b, d, e, f].map((p) => p.employeeId).sort());
    expect(row(a)).toMatchObject({ state: 'MISSING_START', remindedAt: time(WED, '08:11'), shift: { startAt: time(WED, '08:00') } });
    expect(row(b)).toMatchObject({ state: 'IN_SERVICE', missingEnd: false, lateBeyondTolerance: false });
    expect(row(d)).toMatchObject({ state: 'IN_SERVICE', noShiftPlanned: true, shift: null });
    expect(row(e)).toMatchObject({ state: 'PLANNED', shift: { startAt: time(WED, '10:00') } });
    expect(row(f)).toMatchObject({ state: 'IN_SERVICE', lateMinutes: 20, lateBeyondTolerance: true });
    expect(board.counts).toEqual({ IN_SERVICE: 3, PAUSE: 0, HOME_OFFICE: 0, OUT_OF_HOUSE: 0, planned: 1, missingStart: 1, missingEnd: 0 });
    // Slice 2c-2: the number to call (the director sees every record of the hotel), "Status manuell setzen", and the
    // settings the page names.
    expect(board.rows.every((r) => r.phone === '+49 331 555 7272')).toBe(true);
    expect(board).toMatchObject({ mayStatus: true, settings: { missingStartMinutes: 10, missingEndMinutes: 30, maxOpenHours: 16 } });
    // 30 minutes after Ben's planned end he is still in.
    const later = await liveBoardOf(await at(C.director, time(WED, '12:30')), C.id);
    expect(later.rows.find((r) => r.employeeId === b.employeeId)).toMatchObject({ missingEnd: true });
    expect(later.counts.missingEnd).toBe(1);
  });

  it('for who sees the whole hotel only: not an employee, a department head, or the director of another hotel who works here', async () => {
    const C = hotels.C;
    const staff = await person('Stefan', C);
    const head = await person('Helga', C);
    await setDepartmentHead(await as(superAdmin), newId(), {
      unitDepartmentId: C.front,
      employeeId: head.employeeId,
      effectiveFrom: dayFromToday(0),
    });
    const twoHotels = await readerOfTwoHotels(hotels.B.id, C.id);
    clearGrantCache();
    const now = time(WED, '09:00');
    expect(await answer(liveBoardOf(await at(staff.account, now), C.id))).toBe('PERMISSION_DENIED');
    expect(await answer(liveBoardOf(await at(head.account, now), C.id))).toBe('PERMISSION_DENIED');
    expect(await answer(liveBoardOf(await at(twoHotels, now), C.id))).toBe('PERMISSION_DENIED');
    expect(await answer(colleaguesOf(await at(twoHotels, now), C.id))).toBe('ok');
    expect(await answer(liveBoardOf(await at(twoHotels, now), hotels.B.id))).toBe('ok');
    expect(await answer(liveBoardOf(await at(hotels.A.director, now), C.id))).toBe('UNIT_OUT_OF_SCOPE');
    // Slice 2c-2: someone given the details for the whole hotel, without the right to the people's records or to set a
    // status, opens the board with no number to call (E-1) and no "Status manuell setzen" (T-14).
    const watcher = await createUser();
    await assignRole(watcher, 'EMP', C.id);
    await grantRight(await as(superAdmin), { stepUpAt: new Date() }, watcher, newId(), {
      permissionKey: 'time.live_status_details_view',
      effect: 'GRANT',
      recordScope: 'ALL',
      scopeType: 'UNIT',
      scopeUnitId: C.id,
      reason: 'time-presence test',
    });
    clearGrantCache();
    const seen = await liveBoardOf(await at(watcher, now), C.id);
    const full = await liveBoardOf(await at(C.director, now), C.id);
    expect(seen.rows.map((r) => r.employeeId)).toEqual(full.rows.map((r) => r.employeeId));
    expect(full.rows.some((r) => r.phone !== null)).toBe(true);
    expect(seen.rows.every((r) => r.phone === null)).toBe(true);
    expect(seen.mayStatus).toBe(false);
  });
});

describe('T-16: the clock reminders', () => {
  const S = () => hotels.S;
  it('10 minutes after the start, not before; once; skipped when the person clocks first; sent otherwise; a moved shift anew', async () => {
    const p1 = await person('Erna', S());
    const p2 = await person('Fritz', S());
    const p3 = await person('Gerd', S());
    const [s1] = await publishShifts(S(), p1.employeeId, [{ day: WED, start: '10:00', end: '14:00' }]);
    const [s2] = await publishShifts(S(), p2.employeeId, [{ day: WED, start: '10:00', end: '14:00' }]);
    const [s3] = await publishShifts(S(), p3.employeeId, [{ day: WED, start: '10:00', end: '14:00' }]);
    const keys = [s1, s2, s3].map((s) => s?.key as string);
    await planClockReminders(time(WED, '10:09'), [S().id]);
    for (const key of keys) expect(await remindersOf(key)).toEqual([]);
    await planClockReminders(time(WED, '10:10'), [S().id]);
    await planClockReminders(time(WED, '10:10'), [S().id]);
    for (const key of keys)
      expect((await remindersOf(key)).map((r) => [r.purpose, r.state, r.fireAt.getTime(), r.anchorAt.getTime()])).toEqual([
        ['missing-start', 'SCHEDULED', time(WED, '10:10').getTime(), time(WED, '10:00').getTime()],
      ]);
    await press(p1, 'WORK_START', time(WED, '10:11'), S());
    // Gerd's shift moves to 11:00 and is published again before the reminder fires.
    const [moved] = await system((tx) => tx.shift.findMany({ where: { shiftKey: s3?.key } }));
    await saveShift(await as(S().director), moved?.id as string, {
      unitId: S().id,
      employeeId: p3.employeeId,
      shiftDate: WED,
      startTime: '11:00',
      endTime: '14:00',
      endsNextDay: false,
      version: moved?.version,
    });
    await publish(S());
    for (const key of keys) await fireDueReminders({ now: time(WED, '10:12'), only: { entityType: 'Shift', entityId: key } });
    expect((await remindersOf(keys[0] as string)).map((r) => [r.state, r.cancelReason])).toEqual([['SKIPPED', 'clocked in']]);
    expect((await remindersOf(keys[1] as string)).map((r) => r.state)).toEqual(['SENT']);
    expect((await remindersOf(keys[2] as string)).map((r) => [r.state, r.cancelReason])).toEqual([['SKIPPED', 'the shift was moved']]);
    await planClockReminders(time(WED, '11:10'), [S().id]);
    expect((await remindersOf(keys[2] as string)).map((r) => [r.state, r.anchorAt.getTime(), r.generation])).toEqual([
      ['SKIPPED', time(WED, '10:00').getTime(), 1],
      ['SCHEDULED', time(WED, '11:00').getTime(), 2],
    ]);
    await deliverNotifications();
    const told = await system((tx) =>
      tx.notification.findMany({ where: { recipientUserId: p2.account, eventTypeKey: { startsWith: 'time.' } } }),
    );
    expect(told.map((n) => [n.eventTypeKey, n.entityType, n.entityId, (n.params as Record<string, string>).time])).toEqual([
      ['time.clock.missing-start', 'Shift', keys[1], '10:00'],
    ]);
    // Clocked out, so the later minute jobs of this hotel find no session of hers left open.
    await press(p1, 'WORK_END', time(WED, '14:00'), S());
  });

  it('inside the quiet period the reminder waits for its end, and is dropped if the person clocked meanwhile', async () => {
    const early = await person('Ida', S());
    const late = await person('Jan', S());
    const [a] = await publishShifts(S(), early.employeeId, [{ day: THU, start: '05:00', end: '09:00' }]);
    const [b] = await publishShifts(S(), late.employeeId, [{ day: THU, start: '05:00', end: '09:00' }]);
    await planClockReminders(time(THU, '05:10'), [S().id]);
    const { quiet } = await system((tx) => deliveryRules(tx, time(THU, '05:10')));
    const expected = inQuietPeriod(time(THU, '05:10'), quiet) ? quietPeriodEnd(time(THU, '05:10'), quiet) : time(THU, '05:10');
    expect((await remindersOf(a?.key as string))[0]?.fireAt).toEqual(expected);
    await press(early, 'WORK_START', time(THU, '05:30'), S());
    for (const shift of [a, b]) await fireDueReminders({ now: expected, only: { entityType: 'Shift', entityId: shift?.key as string } });
    expect((await remindersOf(a?.key as string)).map((r) => r.state)).toEqual(['SKIPPED']);
    expect((await remindersOf(b?.key as string)).map((r) => r.state)).toEqual(['SENT']);
    await press(early, 'WORK_END', time(THU, '09:00'), S());
  });

  it('no reminder for a leaver whose shift stays published, a deactivated person, a person without an account, a hotel in Test', async () => {
    const leaver = await person('Lars', S());
    const gone = await person('Gina', S());
    const noAccount = await person('Nora', S(), { account: false });
    const tested = await person('Theo', hotels.T);
    const shifts = [
      ...(await publishShifts(S(), leaver.employeeId, [{ day: FRI, start: '10:00', end: '14:00' }])),
      ...(await publishShifts(S(), gone.employeeId, [{ day: FRI, start: '10:00', end: '14:00' }])),
      ...(await publishShifts(S(), noAccount.employeeId, [{ day: FRI, start: '10:00', end: '14:00' }])),
      ...(await publishShifts(hotels.T, tested.employeeId, [{ day: FRI, start: '10:00', end: '14:00' }])),
    ];
    const sa = await as(superAdmin);
    await setExitDate(sa, leaver.employeeId, { version: (await getEmployee(sa, leaver.employeeId)).version, exitDate: THU });
    await deactivateNow(sa, gone.employeeId, { version: (await getEmployee(sa, gone.employeeId)).version, reason: 'test' });
    expect(await planClockReminders(time(FRI, '10:10'), [S().id, hotels.T.id])).toEqual({ remindersPlanned: 0 });
    for (const shift of shifts) expect(await remindersOf(shift.key)).toEqual([]);
  });

  it('a missing end 30 minutes after the planned end of a session still open; skipped after the clock-out', async () => {
    const open = await person('Olaf', S());
    const done = await person('Dora', S());
    const later = await person('Lena', S());
    const [o] = await publishShifts(S(), open.employeeId, [{ day: TUE, start: '08:00', end: '12:00' }]);
    const [d] = await publishShifts(S(), done.employeeId, [{ day: TUE, start: '08:00', end: '12:00' }]);
    const [l] = await publishShifts(S(), later.employeeId, [{ day: TUE, start: '08:00', end: '12:00' }]);
    for (const p of [open, done, later]) await press(p, 'WORK_START', time(TUE, '08:00'), S());
    await press(done, 'WORK_END', time(TUE, '12:20'), S());
    await planClockReminders(time(TUE, '12:29'), [S().id]);
    expect(await remindersOf(o?.key as string)).toEqual([]);
    await planClockReminders(time(TUE, '12:30'), [S().id]);
    expect((await remindersOf(o?.key as string)).map((r) => [r.purpose, r.anchorAt.getTime()])).toEqual([
      ['missing-end', time(TUE, '12:00').getTime()],
    ]);
    expect(await remindersOf(d?.key as string)).toEqual([]);
    await press(later, 'WORK_END', time(TUE, '12:35'), S());
    for (const shift of [o, l])
      await fireDueReminders({ now: time(TUE, '12:36'), only: { entityType: 'Shift', entityId: shift?.key as string } });
    expect((await remindersOf(o?.key as string)).map((r) => r.state)).toEqual(['SENT']);
    expect((await remindersOf(l?.key as string)).map((r) => [r.state, r.cancelReason])).toEqual([['SKIPPED', 'clocked out']]);
    await press(open, 'WORK_END', time(TUE, '13:00'), S());
  });
});

describe('T-17: the portal closes a forgotten session', () => {
  const S = () => hotels.S;
  it('at the planned end once the reminder and the grace have passed (review 10 D-2), with a pause open; the status ends; the person is told; the next clock-in works', async () => {
    const p = await person('Sven', S());
    await publishShifts(S(), p.employeeId, [{ day: FRI, start: '08:00', end: '16:00' }]);
    await press(p, 'WORK_START', time(FRI, '08:00'), S());
    await setStatus(await at(p.account, time(FRI, '11:00')), newId(), { unitId: S().id, kind: 'OUT_OF_HOUSE', note: 'Lager' });
    await press(p, 'PAUSE_START', time(FRI, '12:00'), S());
    // 16:00 + 30 minutes (the reminder) + 120 (the grace): not before 18:30.
    await closeStaleSessions(time(FRI, '18:30'), [S().id]);
    expect((await recordsOf(p.employeeId)).at(-1)?.endAt).toBeNull();
    await closeStaleSessions(time(FRI, '18:31'), [S().id]);
    const last = (await recordsOf(p.employeeId)).at(-1);
    expect(last).toMatchObject({
      endAt: time(FRI, '16:00'),
      endSource: 'SYSTEM',
      autoClosed: 'STALE_SESSION',
      versionReason: 'STALE_SESSION_AUTO_CLOSE',
      pauseMinutes: 240,
      workedMinutes: 240,
    });
    expect(last?.pauses.map((x) => [x.endAt?.getTime(), x.endSource, x.autoClosed])).toEqual([
      [time(FRI, '16:00').getTime(), 'SYSTEM', 'STALE_SESSION'],
    ]);
    const event = await system((tx) => tx.clockEvent.findFirst({ where: { employeeId: p.employeeId, source: 'SYSTEM' } }));
    expect(event).toMatchObject({ eventType: 'WORK_END', systemReason: 'STALE_SESSION_AUTO_CLOSE', occurredAt: time(FRI, '16:00') });
    expect((await statusesOf(p.employeeId)).map((s) => [s.endReason, s.endedAt?.getTime(), s.endedById])).toEqual([
      ['WORK_END', time(FRI, '16:00').getTime(), null],
    ]);
    await deliverNotifications();
    const told = await system((tx) =>
      tx.notification.findMany({ where: { recipientUserId: p.account, eventTypeKey: 'time.session.auto-closed' } }),
    );
    expect(told.map((n) => [n.entityType, n.entityId, (n.params as Record<string, string>).time])).toEqual([
      ['TimeRecord', last?.recordKey, '16:00'],
    ]);
    expect(await press(p, 'WORK_START', time(SAT, '08:00'), S())).toMatchObject({ state: 'IN_SERVICE' });
    await press(p, 'WORK_END', time(SAT, '09:00'), S());
  });

  it('without a shift at its start plus 16 hours; with one 2½ hours after its planned end; never before the last press', async () => {
    const free = await person('Uwe', S());
    const after = await person('Vera', S());
    await publishShifts(S(), after.employeeId, [{ day: THU, start: '08:00', end: '12:00' }]);
    await press(free, 'WORK_START', time(THU, '07:00'), S());
    await press(after, 'WORK_START', time(THU, '08:00'), S());
    await press(after, 'PAUSE_START', time(THU, '13:00'), S());
    await press(after, 'PAUSE_END', time(THU, '14:00'), S());
    await closeStaleSessions(time(THU, '14:30'), [S().id]);
    expect((await recordsOf(after.employeeId)).at(-1)?.endAt).toBeNull();
    await closeStaleSessions(time(THU, '14:31'), [S().id]);
    expect((await recordsOf(after.employeeId)).at(-1)).toMatchObject({ endAt: time(THU, '14:00'), autoClosed: 'STALE_SESSION' });
    expect((await recordsOf(free.employeeId)).at(-1)?.endAt).toBeNull();
    await closeStaleSessions(time(THU, '23:01'), [S().id]);
    expect((await recordsOf(free.employeeId)).at(-1)).toMatchObject({ endAt: time(THU, '23:00'), autoClosed: 'STALE_SESSION' });
  });

  it('the minute job: a part that fails does not stop the others', async () => {
    const summary = await runTimeTick(time(SAT, '12:00'), {
      only: [S().id],
      parts: {
        broken: async () => {
          throw new Error('boom');
        },
        statuses: endRanOutStatuses,
      },
    });
    expect(summary).toMatchObject({ brokenFailed: 'boom', statusesRanOut: expect.any(Number) });
  });
});

describe('at the same moment', () => {
  it('a pause on the own phone and work end at reception: one after the other, each answers what is true then', async () => {
    const p = await person('Wanda');
    await press(p, 'WORK_START', time(THU, '08:00'));
    const now = time(THU, '12:00');
    const seen = await identify(kiosk(now), p.pin);
    const results: string[] = [];
    const run = () =>
      Promise.all([
        answer(own(p, 'PAUSE_START', now)),
        answer(clock(kiosk(now), newId(), { ticket: seen.ticket, action: 'WORK_END' })),
      ]).then((both) => results.push(...both));
    const held = await holdThen(['SELECT 1 FROM employees WHERE id = $1 FOR NO KEY UPDATE', [p.employeeId]], run, null, 2);
    expect(held.waited, holdLine(held)).toBe(true);
    // Either the pause came first (and work end closed it as forgotten), or work end did (no session for the pause).
    expect([['ok', 'ok'].join(), ['NOT_IN_SERVICE', 'ok'].join()]).toContain([...results].sort().join());
    const versions = await recordsOf(p.employeeId);
    expect(versions.filter((v) => v.endAt !== null)).toHaveLength(1);
    expect(versions.at(-1)?.endAt).toEqual(now);
  });

  it('two statuses at once: both answer, one stays open', async () => {
    const p = await person('Xaver');
    await press(p, 'WORK_START', time(THU, '08:00'));
    const ctx = await at(p.account, time(THU, '09:00'));
    const run = () =>
      Promise.all([
        setStatus(ctx, newId(), { unitId: hotels.A.id, kind: 'OUT_OF_HOUSE', note: 'eins' }),
        setStatus(ctx, newId(), { unitId: hotels.A.id, kind: 'TEMPORARY', labelValueId: besprechung }),
      ]);
    const held = await holdThen(['SELECT 1 FROM employees WHERE id = $1 FOR NO KEY UPDATE', [p.employeeId]], run, null, 2);
    expect(held.waited, holdLine(held)).toBe(true);
    expect(held.call).toBe('ok');
    const rows = await statusesOf(p.employeeId);
    expect(rows.map((r) => r.endReason).sort()).toEqual(['REPLACED', null].sort());
  });

  it('a status set while the minute job closes the session: no status stays open without a session', async () => {
    const B = hotels.B;
    const p = await person('Yvonne', B);
    await press(p, 'WORK_START', time(THU, '06:00'), B);
    const now = time(FRI, '00:00');
    const ctx = await at(p.account, now);
    const results: string[] = [];
    const run = () =>
      Promise.all([answer(setStatus(ctx, newId(), { unitId: B.id, kind: 'OUT_OF_HOUSE' })), answer(closeStaleSessions(now, [B.id]))]).then(
        (both) => results.push(...both),
      );
    const held = await holdThen(['SELECT 1 FROM employees WHERE id = $1 FOR NO KEY UPDATE', [p.employeeId]], run, null, 2);
    expect(held.waited, holdLine(held)).toBe(true);
    expect([['ok', 'ok'].join(), ['NOT_IN_SERVICE', 'ok'].join()]).toContain([...results].sort().join());
    expect((await recordsOf(p.employeeId)).at(-1)?.endAt).toEqual(time(THU, '22:00'));
    expect((await statusesOf(p.employeeId)).filter((s) => s.endedAt === null)).toEqual([]);
  });
});
