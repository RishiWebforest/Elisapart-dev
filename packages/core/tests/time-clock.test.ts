// Build step 6, part 1 (docs/plans/time-clock.md, rules T-1 to T-11, review 09 section 12): the reception phone,
// PINs and clocking. Each test names its rule; the clock table runs one person per case against a published week some
// weeks ahead, with the phone's clock set to the moment of the case.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  AppError,
  assignPin,
  buildAuthContext,
  clearGrantCache,
  clock,
  createDepartment,
  createEmployee,
  deactivateNow,
  disconnectDb,
  getEmployee,
  identify,
  kioskDeviceForKey,
  listKioskDevices,
  newId,
  pinStateOf,
  publishWeeks,
  registerKioskDevice,
  revokeKioskDevice,
  saveShift,
  setExitDate,
  setUnitDepartment,
  updateKioskDevice,
  type ClockAction,
  type KioskContext,
} from '../src';
import { berlinDayTime } from '../src/platform/dates';
import { stopSenderBoss } from '../src/platform/jobs';
import { holdLine, holdThen } from '../src/testing/hold';
import { assignRole, createUnit, createUser, dayFromToday, functionValues, moduleLive, system } from './helpers';
import { unusedPin } from '../src/testing';

const code = (error: unknown) => {
  if (!(error instanceof AppError)) return `non-app-error: ${String(error).slice(0, 200)}`;
  const detail = error.details?.[0];
  return detail && error.code === 'VALIDATION_ERROR' ? `${error.code}:${detail.field}.${detail.code}` : error.code;
};
const answer = (promise: Promise<unknown>) => promise.then(() => 'ok', code);
const tag = Date.now().toString(36).slice(-5);
const as = (userId: string) => buildAuthContext(userId);
const MINUTE = 60_000;
let unitA: string;
let unitB: string;
let unitOff: string;
let superAdmin: string;
let director: string;
let directorB: string;
let depA: string;
let depB: string;
let functionId: string;
let counter = 0;
let phone: { id: string; unitId: string };

/** A Monday some weeks ahead; the week of the clock table. */
const monday = (() => {
  const day = new Date(`${dayFromToday(35)}T00:00:00Z`);
  day.setUTCDate(day.getUTCDate() - ((day.getUTCDay() + 6) % 7));
  return day.toISOString().slice(0, 10);
})();
const plus = (day: string, days: number) => new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const WED = plus(monday, 2);
const THU = plus(monday, 3);
const time = (day: string, hhmm: string, seconds = 0) => new Date(berlinDayTime(day, hhmm).getTime() + seconds * 1000);

const kiosk = (now: Date, device = phone): KioskContext => ({ deviceId: device.id, unitId: device.unitId, now });

/** A person working in hotel A (or B, or both) with a PIN. */
async function person(firstName: string, units: ('A' | 'B')[] = ['A']) {
  counter += 1;
  const sa = await as(superAdmin);
  const [first, ...more] = units;
  const employee = await createEmployee(sa, newId(), {
    employeeNumber: `TC-${tag}-${counter}`,
    firstName,
    lastName: `Uhr ${tag}`,
    email: `tc-${newId()}@example.test`,
    phone: '+49 331 555 7171',
    entryDate: dayFromToday(-100),
    unitId: first === 'B' ? unitB : unitA,
    unitDepartmentId: first === 'B' ? depB : depA,
    functionValueId: functionId,
  });
  for (const other of more)
    await system((tx) =>
      tx.employeeUnit.create({
        data: {
          id: newId(),
          employeeId: employee.id,
          unitId: other === 'B' ? unitB : unitA,
          unitDepartmentId: other === 'B' ? depB : depA,
          functionValueId: functionId,
          effectiveFrom: new Date(`${dayFromToday(-100)}T00:00:00Z`),
          isHome: false,
        },
      }),
    );
  const { pin } = await assignPin(sa, employee.id);
  return { employeeId: employee.id, pin, name: `${firstName} Uhr ${tag}` };
}

/** Saves the shifts in hotel A and publishes their week. */
async function publishShifts(employeeId: string, shifts: { day: string; start: string; end: string; nextDay?: boolean }[]) {
  const ctx = await as(director);
  for (const s of shifts)
    await saveShift(ctx, newId(), {
      unitId: unitA,
      employeeId,
      shiftDate: s.day,
      startTime: s.start,
      endTime: s.end,
      endsNextDay: s.nextDay ?? false,
    });
  const weeks = await system((tx) =>
    tx.rosterWeek.findMany({
      where: { unitId: unitA, weekStart: { in: [...new Set(shifts.map((s) => weekOf(s.day)))].map((d) => new Date(`${d}T00:00:00Z`)) } },
    }),
  );
  await publishWeeks(await as(director), newId(), { unitId: unitA, weeks: weeks.map((w) => ({ weekId: w.id, version: w.version })) });
}
const weekOf = (day: string) => {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return d.toISOString().slice(0, 10);
};

/** Types the PIN and presses one button, at one moment. */
async function press(pin: string, action: ClockAction, now: Date, device = phone) {
  const seen = await identify(kiosk(now, device), pin);
  return clock(kiosk(now, device), newId(), { ticket: seen.ticket, action });
}

async function newPhone(name: string, unitId = unitA) {
  const id = newId();
  const { key } = await registerKioskDevice(await as(superAdmin), id, { unitId, name, idleReturnSeconds: 20, displayLocale: 'de' });
  return { id, unitId, key: key as string };
}

async function recordsOf(employeeId: string) {
  return system((tx) =>
    tx.timeRecord.findMany({ where: { employeeId }, orderBy: [{ startAt: 'asc' }, { versionNo: 'asc' }], include: { pauses: true } }),
  );
}

beforeAll(async () => {
  functionId = (await functionValues(['Rezeption'])).Rezeption as string;
  unitA = await createUnit('UHA');
  unitB = await createUnit('UHB');
  unitOff = await createUnit('UHC');
  superAdmin = await createUser();
  await assignRole(superAdmin, 'SA');
  director = await createUser();
  await assignRole(director, 'LA', unitA);
  directorB = await createUser();
  await assignRole(directorB, 'LA', unitB);
  clearGrantCache();
  for (const unit of [unitA, unitB]) await moduleLive(unit, ['roster', 'time'], superAdmin);
  const department = await createDepartment(await as(superAdmin), newId(), {
    code: `UH${tag}`.toUpperCase().slice(0, 10),
    name: `Uhr ${tag}`,
  });
  depA = (await setUnitDepartment(await as(superAdmin), unitA, department.id, true)).inUnit?.unitDepartmentId as string;
  depB = (await setUnitDepartment(await as(superAdmin), unitB, department.id, true)).inUnit?.unitDepartmentId as string;
  phone = await newPhone('Rezeption');
});

afterAll(async () => {
  await stopSenderBoss();
  await disconnectDb();
});

describe('T-1, T-2: the reception phone', () => {
  it('only who manages reception phones in the hotel registers one; the key opens only its own phone', async () => {
    // A hotel's director holds the right by profile; an employee does not, nor the director of another hotel.
    const employee = await createUser();
    await assignRole(employee, 'EMP', unitA);
    clearGrantCache();
    const refused = { unitId: unitA, name: 'Nope', idleReturnSeconds: 20, displayLocale: 'de' };
    expect(await answer(registerKioskDevice(await as(employee), newId(), refused))).toBe('PERMISSION_DENIED');
    // R-19: a change for another hotel answers like a record that is not theirs.
    expect(await answer(registerKioskDevice(await as(directorB), newId(), refused))).toBe('NOT_FOUND');
    expect((await registerKioskDevice(await as(director), newId(), { ...refused, name: 'Vom Direktor' })).key).not.toBeNull();
    const id = newId();
    const input = { unitId: unitA, name: '  Hinterausgang  ', idleReturnSeconds: 30, displayLocale: 'en' };
    const made = await registerKioskDevice(await as(superAdmin), id, input);
    expect(made.key).toMatch(/^[A-Za-z0-9_-]{40,}$/);
    expect(made.device).toMatchObject({
      id,
      unitId: unitA,
      name: 'Hinterausgang',
      status: 'ACTIVE',
      idleReturnSeconds: 30,
      displayLocale: 'en',
    });
    expect(JSON.stringify(made.device)).not.toMatch(/hash|token/i);
    // X-19: the same id again answers the phone, never a second key.
    expect((await registerKioskDevice(await as(superAdmin), id, input)).key).toBeNull();
    const session = await kioskDeviceForKey(made.key, new Date());
    expect(session).toMatchObject({ deviceId: id, unitId: unitA, name: 'Hinterausgang', idleReturnSeconds: 30, displayLocale: 'en' });
    expect(await kioskDeviceForKey(`${made.key}x`, new Date())).toBeNull();
    expect(await kioskDeviceForKey('', new Date())).toBeNull();
    // Only the hash is kept.
    const row = await system((tx) => tx.kioskDevice.findUniqueOrThrow({ where: { id }, select: { tokenHash: true } }));
    expect(Buffer.from(row.tokenHash).toString('utf8')).not.toContain(made.key as string);
  });

  it('a hotel without the time module gets no reception phone; checks on name, idle return and language', async () => {
    const sa = await as(superAdmin);
    expect(
      await answer(registerKioskDevice(sa, newId(), { unitId: unitOff, name: 'Aus', idleReturnSeconds: 20, displayLocale: 'de' })),
    ).toBe('MODULE_DISABLED');
    expect(await answer(registerKioskDevice(sa, newId(), { unitId: unitA, name: ' ', idleReturnSeconds: 20, displayLocale: 'de' }))).toBe(
      'VALIDATION_ERROR:name.length',
    );
    expect(await answer(registerKioskDevice(sa, newId(), { unitId: unitA, name: 'X', idleReturnSeconds: 4, displayLocale: 'de' }))).toBe(
      'VALIDATION_ERROR:idleReturnSeconds.range',
    );
    expect(await answer(registerKioskDevice(sa, newId(), { unitId: unitA, name: 'X', idleReturnSeconds: 20, displayLocale: 'fr' }))).toBe(
      'VALIDATION_ERROR:displayLocale.unknown',
    );
  });

  it('replacing stops the old phone at once; revoking stops a phone; both are in the history and the list', async () => {
    const sa = await as(superAdmin);
    const old = await newPhone('Alt');
    const replacement = newId();
    const made = await registerKioskDevice(sa, replacement, {
      unitId: unitA,
      name: 'Neu',
      idleReturnSeconds: 20,
      displayLocale: 'de',
      replacesDeviceId: old.id,
    });
    expect(made.device.replacesDeviceId).toBe(old.id);
    expect(await kioskDeviceForKey(old.key, new Date())).toBeNull();
    expect(
      await answer(
        registerKioskDevice(sa, newId(), {
          unitId: unitA,
          name: 'Noch',
          idleReturnSeconds: 20,
          displayLocale: 'de',
          replacesDeviceId: old.id,
        }),
      ),
    ).toBe('INVALID_STATE');
    // The old phone's own requests stop too.
    const someone = await person('Rita');
    expect(await answer(identify(kiosk(new Date(), old), someone.pin))).toBe('DEVICE_NOT_REGISTERED');
    const listed = await listKioskDevices(sa, unitA);
    expect(listed.find((d) => d.id === old.id)?.status).toBe('REPLACED');
    // Revoke: the version decides; twice answers the phone as it is.
    const view = listed.find((d) => d.id === replacement) as { version: number };
    expect(await answer(revokeKioskDevice(sa, replacement, { version: view.version + 1 }))).toBe('VERSION_CONFLICT');
    expect((await revokeKioskDevice(sa, replacement, { version: view.version })).status).toBe('REVOKED');
    expect((await revokeKioskDevice(sa, replacement, { version: 0 })).status).toBe('REVOKED');
    expect(await kioskDeviceForKey(made.key, new Date())).toBeNull();
    expect(
      await answer(
        updateKioskDevice(sa, replacement, { name: 'Wieder', idleReturnSeconds: 20, displayLocale: 'de', version: view.version + 1 }),
      ),
    ).toBe('INVALID_STATE');
    const entries = await system((tx) =>
      tx.auditEntry.findMany({
        where: { entityType: 'KioskDevice', entityId: { in: [old.id, replacement] } },
        select: { entityId: true, action: true },
      }),
    );
    expect(
      entries
        .filter((e) => e.entityId === old.id)
        .map((e) => e.action)
        .sort(),
    ).toEqual(['CREATE', 'STATUS_CHANGE']);
    expect(
      entries
        .filter((e) => e.entityId === replacement)
        .map((e) => e.action)
        .sort(),
    ).toEqual(['CREATE', 'STATUS_CHANGE']);
    const events = await system((tx) => tx.securityEvent.findMany({ where: { kioskDeviceId: replacement }, select: { type: true } }));
    expect(events.map((e) => e.type)).toEqual(['KIOSK_REPLACED']);
  });

  it("a phone is renamed with its version; another hotel's director does not see it", async () => {
    const sa = await as(superAdmin);
    const p = await newPhone('Umbenennen');
    const [row] = (await listKioskDevices(sa, unitA)).filter((d) => d.id === p.id);
    const renamed = await updateKioskDevice(sa, p.id, {
      name: 'Empfang 2',
      idleReturnSeconds: 45,
      displayLocale: 'de',
      version: row?.version ?? 0,
    });
    expect(renamed).toMatchObject({ name: 'Empfang 2', idleReturnSeconds: 45, version: (row?.version ?? 0) + 1 });
    expect(
      await answer(updateKioskDevice(sa, p.id, { name: 'Alt', idleReturnSeconds: 45, displayLocale: 'de', version: row?.version ?? 0 })),
    ).toBe('VERSION_CONFLICT');
    expect(
      await answer(
        updateKioskDevice(await as(directorB), p.id, { name: 'B', idleReturnSeconds: 45, displayLocale: 'de', version: renamed.version }),
      ),
    ).toBe('NOT_FOUND');
    expect(await answer(listKioskDevices(await as(directorB), unitA))).toBe('UNIT_OUT_OF_SCOPE');
  });
});

describe('T-3, T-4: PINs', () => {
  it('a PIN is drawn by the portal, shown once, replaced by a new one; nobody reads it back', async () => {
    const p = await person('Paula');
    expect(p.pin).toMatch(/^[0-9]{4}$/);
    const state = await pinStateOf(await as(director), p.employeeId);
    expect(state).toMatchObject({ active: true });
    expect(JSON.stringify(state)).not.toContain(p.pin);
    // The director of the person's hotel gives a new one, never the same; the old one is unknown from then on.
    const again = await assignPin(await as(director), p.employeeId);
    expect(again.pin).not.toBe(p.pin);
    const device = await newPhone('PIN-Test');
    expect(await answer(identify(kiosk(new Date(), device), p.pin))).toBe('PIN_NOT_RECOGNISED');
    expect((await identify(kiosk(new Date(), device), again.pin)).name).toBe(p.name);
    const rows = await system((tx) => tx.kioskPin.findMany({ where: { employeeId: p.employeeId }, orderBy: { assignedAt: 'asc' } }));
    expect(rows.map((r) => [r.revokeReason, r.pinDigest.length])).toEqual([
      ['REASSIGNED', 32],
      [null, 32],
    ]);
    // A director of another hotel does not see the person; nor an employee.
    expect(await answer(assignPin(await as(directorB), p.employeeId))).toBe('NOT_FOUND');
    const employee = await createUser();
    await assignRole(employee, 'EMP', unitA);
    clearGrantCache();
    expect(await answer(assignPin(await as(employee), p.employeeId))).toMatch(/NOT_FOUND|PERMISSION_DENIED/);
    // Only the revocation is written after the insert, once (the database holds it).
    const revoked = rows[0]?.id as string;
    expect(
      await system((tx) => tx.kioskPin.update({ where: { id: revoked }, data: { revokeReason: 'COMPROMISED' } })).then(
        () => 'changed',
        (error: unknown) => (/KIOSK_PIN_LOCKED/.test(String(error)) ? 'refused' : String(error)),
      ),
    ).toBe('refused');
  });

  it('T-4: deactivating a person ends their PIN; a ticket given before does nothing', async () => {
    const p = await person('Dora');
    const now = new Date();
    const seen = await identify(kiosk(now), p.pin);
    const sa = await as(superAdmin);
    const detail = await getEmployee(sa, p.employeeId);
    await deactivateNow(sa, p.employeeId, { version: detail.version, reason: 'Test T-4' });
    const row = await system((tx) => tx.kioskPin.findFirstOrThrow({ where: { employeeId: p.employeeId } }));
    expect(row.revokeReason).toBe('OFFBOARDED');
    expect(await answer(clock(kiosk(now), newId(), { ticket: seen.ticket, action: 'WORK_START' }))).toBe('PIN_NOT_RECOGNISED');
    const device = await newPhone('Nach dem Austritt');
    expect(await answer(identify(kiosk(new Date(), device), p.pin))).toBe('PIN_NOT_RECOGNISED');
    expect(await answer(assignPin(sa, p.employeeId))).toMatch(/INVALID_STATE|NOT_FOUND/);
  });
});

describe('T-5, T-6: typing the PIN', () => {
  it('five wrong PINs within the window pause the pad for a minute; a right PIN in between does not reset the count (review 10 decision 2)', async () => {
    const device = await newPhone('Zähler');
    const p = await person('Fritz');
    const wrong = await unusedPin();
    const now = new Date();
    for (let i = 0; i < 3; i += 1) expect(await answer(identify(kiosk(now, device), wrong))).toBe('PIN_NOT_RECOGNISED');
    expect((await identify(kiosk(now, device), p.pin)).name).toBe(p.name);
    expect(await answer(identify(kiosk(now, device), '12'))).toBe('PIN_NOT_RECOGNISED');
    expect(await answer(identify(kiosk(now, device), wrong))).toBe('PIN_LOCKED');
    // Paused: even the right PIN waits.
    expect(await answer(identify(kiosk(new Date(now.getTime() + 30_000), device), p.pin))).toBe('PIN_LOCKED');
    expect((await identify(kiosk(new Date(now.getTime() + 61_000), device), p.pin)).name).toBe(p.name);
    const events = await system((tx) =>
      tx.securityEvent.findMany({ where: { kioskDeviceId: device.id }, select: { type: true, suspicious: true } }),
    );
    expect(events.filter((e) => e.type === 'KIOSK_PIN_FAILED')).toHaveLength(5);
    expect(events.filter((e) => e.type === 'KIOSK_PIN_PAUSED').map((e) => e.suspicious)).toEqual([true]);
  });

  it("T-6: a PIN works on a hotel's phone only for who works there on the day; elsewhere it answers as unknown (review 10 decision 2)", async () => {
    const onlyB = await person('Berta', ['B']);
    const both = await person('Beide', ['A', 'B']);
    const now = new Date();
    expect(await answer(identify(kiosk(now), onlyB.pin))).toBe('PIN_NOT_RECOGNISED');
    const phoneB = await newPhone('Empfang B', unitB);
    expect((await identify(kiosk(now, phoneB), onlyB.pin)).name).toBe(onlyB.name);
    expect((await identify(kiosk(now), both.pin)).name).toBe(both.name);
    expect((await identify(kiosk(now, phoneB), both.pin)).name).toBe(both.name);
    // A ticket of one phone does nothing on another.
    const seen = await identify(kiosk(now, phoneB), both.pin);
    expect(await answer(clock(kiosk(now), newId(), { ticket: seen.ticket, action: 'WORK_START' }))).toBe('KIOSK_TICKET_EXPIRED');
  });
});

describe('T-8: the buttons', () => {
  it('start, pause, pause end, end; each refused with what is true now; the same id twice is one press', async () => {
    const p = await person('Jonas');
    const start = time(WED, '07:00');
    const seen = await identify(kiosk(start), p.pin);
    expect(seen).toMatchObject({ state: 'OFF', plannedShift: null, name: p.name });
    expect(seen.ticketUntil.getTime()).toBe(start.getTime() + 30_000);
    const id = newId();
    const first = await clock(kiosk(start), id, { ticket: seen.ticket, action: 'WORK_START' });
    expect(first).toMatchObject({ state: 'IN_SERVICE', noShiftPlanned: true, lateMinutes: 0 });
    // X-19: the same press again answers the same, and is one event.
    expect(await clock(kiosk(start), id, { ticket: seen.ticket, action: 'WORK_START' })).toEqual(first);
    expect(await system((tx) => tx.clockEvent.count({ where: { employeeId: p.employeeId } }))).toBe(1);
    const again = await answer(press(p.pin, 'WORK_START', new Date(start.getTime() + MINUTE)));
    expect(again).toBe('ALREADY_IN_SERVICE');
    expect(await answer(press(p.pin, 'PAUSE_END', new Date(start.getTime() + MINUTE)))).toBe('NO_PAUSE_OPEN');
    expect((await press(p.pin, 'PAUSE_START', time(WED, '10:00'))).state).toBe('PAUSE');
    expect(await answer(press(p.pin, 'PAUSE_START', time(WED, '10:05')))).toBe('ALREADY_IN_PAUSE');
    expect((await identify(kiosk(time(WED, '10:06')), p.pin)).state).toBe('PAUSE');
    expect((await press(p.pin, 'PAUSE_END', time(WED, '10:30'))).state).toBe('IN_SERVICE');
    const end = await press(p.pin, 'WORK_END', time(WED, '15:00', 59));
    expect(end).toMatchObject({ state: 'OFF', pauseMinutes: 30, workedMinutes: 450, pauseClosed: false });
    expect(await answer(press(p.pin, 'WORK_END', time(WED, '15:05')))).toBe('NOT_IN_SERVICE');
    // Every press made a new version; the pauses were copied forward.
    const rows = await recordsOf(p.employeeId);
    expect(rows.map((r) => [r.versionNo, r.endAt !== null, r.pauses.length])).toEqual([
      [1, false, 0],
      [2, false, 1],
      [3, false, 1],
      [4, true, 1],
    ]);
    expect(new Set(rows.map((r) => r.recordKey)).size).toBe(1);
    // The id of another person's press is not theirs.
    const other = await person('Olga');
    const ticket = (await identify(kiosk(time(WED, '16:00')), other.pin)).ticket;
    expect(await answer(clock(kiosk(time(WED, '16:00')), id, { ticket, action: 'WORK_START' }))).toBe('NOT_FOUND');
    // A ticket runs out with the phone's return to its pad.
    expect(await answer(clock(kiosk(time(WED, '16:01')), newId(), { ticket, action: 'WORK_START' }))).toBe('KIOSK_TICKET_EXPIRED');
    expect(await answer(clock(kiosk(time(WED, '16:00')), newId(), { ticket: `${ticket}x`, action: 'WORK_START' }))).toBe(
      'KIOSK_TICKET_EXPIRED',
    );
  });

  it('T-11: work end with a pause still open closes the pause at the same moment, marked', async () => {
    const p = await person('Pia');
    await press(p.pin, 'WORK_START', time(WED, '06:00'));
    await press(p.pin, 'PAUSE_START', time(WED, '11:00'));
    const end = await press(p.pin, 'WORK_END', time(WED, '12:00'));
    expect(end).toMatchObject({ state: 'OFF', pauseClosed: true, pauseMinutes: 60, workedMinutes: 300 });
    const last = (await recordsOf(p.employeeId)).at(-1);
    expect(last?.autoClosed).toBe('FORGOTTEN_PAUSE');
    expect(last?.pauses.map((x) => [x.endAt?.getTime(), x.endSource, x.autoClosed])).toEqual([
      [time(WED, '12:00').getTime(), 'SYSTEM', 'FORGOTTEN_PAUSE'],
    ]);
  });

  it('T-8: two work starts of one person at the same moment make one session', async () => {
    const p = await person('Zwei');
    const now = time(WED, '08:00');
    const a = await identify(kiosk(now), p.pin);
    const b = await identify(kiosk(now), p.pin);
    const results: string[] = [];
    const run = () =>
      Promise.all([
        answer(clock(kiosk(now), newId(), { ticket: a.ticket, action: 'WORK_START' })),
        answer(clock(kiosk(now), newId(), { ticket: b.ticket, action: 'WORK_START' })),
      ]).then((both) => results.push(...both));
    const held = await holdThen(['SELECT 1 FROM employees WHERE id = $1 FOR NO KEY UPDATE', [p.employeeId]], run, null, 2);
    expect(held.waited, holdLine(held)).toBe(true);
    expect(results.sort()).toEqual(['ALREADY_IN_SERVICE', 'ok']);
    expect((await recordsOf(p.employeeId)).length).toBe(1);
  });
});

describe('T-9, T-10: which shift a clock-in belongs to, lateness', () => {
  const cases: [string, string, number, { late: number; beyond?: boolean; noShift?: boolean }][] = [
    ['on time', '06:25', 0, { late: 0, beyond: false }],
    ['minute 10', '06:40', 59, { late: 10, beyond: false }],
    ['minute 11', '06:41', 0, { late: 11, beyond: true }],
    ['early, within the window', '04:00', 0, { late: 0 }],
    ['too early for the window', '03:29', 0, { late: 0, noShift: true }],
  ];
  for (const [name, hhmm, seconds, expected] of cases)
    it(`a shift 06:30 to 14:30: ${name} (${hhmm}:${String(seconds).padStart(2, '0')})`, async () => {
      const p = await person(`Fall ${counter + 1}`);
      await publishShifts(p.employeeId, [{ day: WED, start: '06:30', end: '14:30' }]);
      const now = time(WED, hhmm, seconds);
      const seen = await identify(kiosk(now), p.pin);
      // The screen shows the shift either way: the matched one, or the next one today.
      expect(seen.plannedShift).toMatchObject({ day: WED, startAt: time(WED, '06:30') });
      const result = await clock(kiosk(now), newId(), { ticket: seen.ticket, action: 'WORK_START' });
      expect(result).toMatchObject({
        lateMinutes: expected.late,
        noShiftPlanned: expected.noShift ?? false,
        ...(expected.beyond === undefined ? {} : { lateBeyondTolerance: expected.beyond }),
      });
      const [row] = await recordsOf(p.employeeId);
      expect(row?.startAt.getTime()).toBe(now.getTime());
      expect(row?.toleranceMinutes).toBe(10);
      expect(row?.unitDepartmentId).toBe(depA);
      expect(row?.workDate.toISOString().slice(0, 10)).toBe(WED);
      expect(row?.plannedStartAt?.getTime() ?? null).toBe(expected.noShift ? null : time(WED, '06:30').getTime());
    });

  it('two shifts a day: the clock-in belongs to the nearest start', async () => {
    const p = await person('Doppel');
    await publishShifts(p.employeeId, [
      { day: WED, start: '06:00', end: '10:00' },
      { day: WED, start: '14:00', end: '18:00' },
    ]);
    const result = await press(p.pin, 'WORK_START', time(WED, '13:30'));
    expect(result).toMatchObject({ noShiftPlanned: false, lateMinutes: 0 });
    expect((await recordsOf(p.employeeId))[0]?.plannedStartAt?.getTime()).toBe(time(WED, '14:00').getTime());
  });

  it('a night shift: a clock-in after midnight belongs to the shift of the day before (its work date)', async () => {
    const p = await person('Nacht');
    await publishShifts(p.employeeId, [{ day: WED, start: '22:00', end: '06:00', nextDay: true }]);
    const result = await press(p.pin, 'WORK_START', time(THU, '00:30'));
    expect(result).toMatchObject({ lateMinutes: 150, lateBeyondTolerance: true, noShiftPlanned: false });
    const [row] = await recordsOf(p.employeeId);
    expect(row?.workDate.toISOString().slice(0, 10)).toBe(WED);
    expect((await press(p.pin, 'WORK_END', time(THU, '06:00'))).workedMinutes).toBe(330);
  });

  it('review 09, condition 2: the exit day is a working day; after it only a last clock-out', async () => {
    const p = await person('Austritt');
    await publishShifts(p.employeeId, [{ day: WED, start: '22:00', end: '06:00', nextDay: true }]);
    const sa = await as(superAdmin);
    const detail = await getEmployee(sa, p.employeeId);
    await setExitDate(sa, p.employeeId, { version: detail.version, exitDate: WED });
    expect((await press(p.pin, 'WORK_START', time(WED, '21:55'))).state).toBe('IN_SERVICE');
    // The shift ended at 06:00; still in service at 06:30 the day after the exit: the PIN works for the clock-out.
    const seen = await identify(kiosk(time(THU, '06:30')), p.pin);
    expect(seen.state).toBe('IN_SERVICE');
    expect((await clock(kiosk(time(THU, '06:30')), newId(), { ticket: seen.ticket, action: 'WORK_END' })).state).toBe('OFF');
    expect(await answer(identify(kiosk(time(THU, '06:31')), p.pin))).toBe('PIN_NOT_RECOGNISED');
  });
});
