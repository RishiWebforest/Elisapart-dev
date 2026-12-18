// Build step 6, part 3 (docs/plans/time-clock-part3.md), slice 3b-1: the reads. T-37 the person's month (EMP-05:
// records, a shift without one, the marks, an open correction, the figures to date), T-38 the hotel's month (ADM-08,
// for who sees all its records; the filters, the CSV with its formula guard, the day sheet with its versions), T-40 the
// queues (ADM-09 with its states, tiles and the month's count; DH-04 for a head's departments, their own request listed
// and not decidable) and a correction's own page (the person, or who may decide it; anyone else "not found").
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  accessToPath,
  AppError,
  assignPin,
  buildAuthContext,
  clearGrantCache,
  clock,
  correctionDetail,
  correctionsOf,
  createDepartment,
  createEmployee,
  decideCorrection,
  departmentCorrections,
  disconnectDb,
  editRecord,
  getEmployee,
  identify,
  linkAccount,
  liveBoardOf,
  myRecords,
  newId,
  pageForPath,
  publishWeeks,
  recordDay,
  recordsCsv,
  recordsOf,
  registerKioskDevice,
  requestCorrection,
  saveShift,
  setDepartmentHead,
  setUnitDepartment,
  withdrawCorrection,
  type ClockAction,
  type CorrectionInput,
} from '../src';
import { berlinDayTime } from '../src/platform/dates';
import { stopSenderBoss } from '../src/platform/jobs';
import { assignRole, createUnit, createUser, dayFromToday, functionValues, moduleLive, system } from './helpers';

const code = (error: unknown) => {
  if (!(error instanceof AppError)) return `non-app-error: ${String(error).slice(0, 200)}`;
  const detail = error.details?.[0];
  return detail && (error.code === 'VALIDATION_ERROR' || error.code === 'INVALID_STATE')
    ? `${error.code}:${detail.field}.${detail.code}`
    : error.code;
};
const answer = (promise: Promise<unknown>) => promise.then(() => 'ok', code);
const tag = Date.now().toString(36).slice(-5);
const as = (userId: string) => buildAuthContext(userId);
let unitId: string;
let superAdmin: string;
let director: string;
let front: string;
let house: string;
let functionId: string;
let phone: { id: string; unitId: string };
let counter = 0;

/** A Wednesday some weeks ahead, away from the month's edges, and the days around it. */
const DAY = (() => {
  const d = new Date(`${dayFromToday(49)}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7) + 2);
  if (d.getUTCDate() < 3) d.setUTCDate(d.getUTCDate() + 7);
  if (d.getUTCDate() > 26) d.setUTCDate(d.getUTCDate() - 7);
  return d.toISOString().slice(0, 10);
})();
const plus = (days: number) => new Date(Date.parse(`${DAY}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const DAY_BEFORE = plus(-1);
const DAY_AFTER = plus(1);
const MONTH = DAY.slice(0, 7);
const t = (hhmm: string, day = DAY) => berlinDayTime(day, hhmm);
const EVENING = t('20:00');
/** A reader's context with its clock at the day's evening. */
const at = async (userId: string, now = EVENING) => ({ ...(await as(userId)), now });

interface Person {
  employeeId: string;
  account: string;
  pin: string;
}

async function person(firstName: string, department = front): Promise<Person> {
  counter += 1;
  const sa = await as(superAdmin);
  const employee = await createEmployee(sa, newId(), {
    employeeNumber: `KL-${tag}-${counter}`,
    firstName,
    lastName: `Lesen ${tag}`,
    email: `kl-${newId()}@example.test`,
    phone: '+49 331 555 7373',
    entryDate: dayFromToday(-100),
    unitId,
    unitDepartmentId: department,
    functionValueId: functionId,
  });
  const { pin } = await assignPin(sa, employee.id);
  const account = await createUser();
  await assignRole(account, 'EMP', unitId);
  await linkAccount(sa, employee.id, { version: (await getEmployee(sa, employee.id)).version, userId: account });
  clearGrantCache();
  return { employeeId: employee.id, account, pin };
}

const weekStart = (day: string) => {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return d;
};

async function shift(employeeId: string, start: string, end: string, day = DAY) {
  const ctx = await as(director);
  await saveShift(ctx, newId(), { unitId, employeeId, shiftDate: day, startTime: start, endTime: end, endsNextDay: false });
  const weeks = await system((tx) => tx.rosterWeek.findMany({ where: { unitId, weekStart: weekStart(day) } }));
  await publishWeeks(ctx, newId(), { unitId, weeks: weeks.map((w) => ({ weekId: w.id, version: w.version })) });
}

async function press(p: Person, action: ClockAction, hhmm: string) {
  const k = { deviceId: phone.id, unitId: phone.unitId, now: t(hhmm) };
  return clock(k, newId(), { ticket: (await identify(k, p.pin)).ticket, action });
}

/** A worked day: start, a pause, end. */
async function worked(p: Person, start: string, end: string, pause?: [string, string]) {
  await press(p, 'WORK_START', start);
  if (pause) {
    await press(p, 'PAUSE_START', pause[0]);
    await press(p, 'PAUSE_END', pause[1]);
  }
  await press(p, 'WORK_END', end);
}

const current = async (employeeId: string) => {
  const rows = await system((tx) =>
    tx.timeRecord.findMany({ where: { employeeId }, orderBy: { versionNo: 'desc' }, include: { pauses: { orderBy: { startAt: 'asc' } } } }),
  );
  return rows[0] as NonNullable<(typeof rows)[number]>;
};

const ask = (p: Person, input: Partial<CorrectionInput> & Pick<CorrectionInput, 'target'>, id = newId()) =>
  at(p.account).then((ctx) =>
    requestCorrection(ctx, id, { unitId, workDate: DAY, requestedValue: {}, reason: 'Vergessen', ...input } as CorrectionInput),
  );

beforeAll(async () => {
  functionId = (await functionValues(['Rezeption'])).Rezeption as string;
  unitId = await createUnit('KLE');
  superAdmin = await createUser();
  await assignRole(superAdmin, 'SA');
  director = await createUser();
  await assignRole(director, 'LA', unitId);
  clearGrantCache();
  await moduleLive(unitId, ['roster', 'time'], superAdmin);
  const sa = await as(superAdmin);
  const depFront = await createDepartment(sa, newId(), { code: `LF${tag}`.toUpperCase().slice(0, 10), name: `Front ${tag}` });
  const depHouse = await createDepartment(sa, newId(), { code: `LH${tag}`.toUpperCase().slice(0, 10), name: `Haus ${tag}` });
  front = (await setUnitDepartment(sa, unitId, depFront.id, true)).inUnit?.unitDepartmentId as string;
  house = (await setUnitDepartment(sa, unitId, depHouse.id, true)).inUnit?.unitDepartmentId as string;
  const id = newId();
  await registerKioskDevice(sa, id, { unitId, name: 'Rezeption', idleReturnSeconds: 20, displayLocale: 'de' });
  phone = { id, unitId };
});

afterAll(async () => {
  await stopSenderBoss();
  await disconnectDb();
});

/** A head of a department who decides its corrections (the right with DEPARTMENT, by hand). */
async function head(p: Person, department: string) {
  await setDepartmentHead(await as(superAdmin), newId(), {
    unitDepartmentId: department,
    employeeId: p.employeeId,
    effectiveFrom: dayFromToday(0),
  });
  await system((tx) =>
    tx.permissionOverride.create({
      data: {
        id: newId(),
        userId: p.account,
        permissionKey: 'time.correction_decide',
        effect: 'GRANT',
        recordScope: 'DEPARTMENT',
        scopeType: 'UNIT',
        scopeUnitId: unitId,
        reason: 'heads decide (by hand, decision of 31 Oct 2026)',
        grantedById: superAdmin,
      } as never,
    }),
  );
  clearGrantCache();
}

describe('T-37: the person’s month', () => {
  it('records, a shift without one, a shift ahead, marks and an open correction; the figures to date; only their own', async () => {
    const ada = await person('Ada');
    const eve = await person('Eve');
    await shift(ada.employeeId, '08:00', '16:00', DAY_BEFORE);
    await shift(ada.employeeId, '08:00', '16:00');
    await shift(ada.employeeId, '08:00', '16:00', DAY_AFTER);
    await shift(eve.employeeId, '08:00', '16:00');
    await worked(eve, '08:00', '16:00');
    await press(ada, 'WORK_START', '08:25');
    await press(ada, 'PAUSE_START', '12:00');
    await press(ada, 'WORK_END', '16:00');
    const mine = await myRecords(await at(ada.account), MONTH);
    expect(mine.days.map((d) => [d.workDate, d.status])).toEqual([
      [DAY_BEFORE, 'NO_TIME'],
      [DAY, 'CORRECTION_OPEN'],
      [DAY_AFTER, 'PLANNED'],
    ]);
    const today = mine.days[1];
    expect(today).toMatchObject({ lateMinutes: 25, lateBeyondTolerance: true, openCorrections: 1, pauseMinutes: 240 });
    expect(today?.marks).toEqual(expect.arrayContaining(['LATE', 'FORGOTTEN_PAUSE']));
    // Slice 3d-1: the open correction (the forgotten pause's end, to complete) and the pause by its key.
    expect(today?.corrections).toEqual([expect.objectContaining({ target: 'PAUSE_END', automatic: true, toComplete: true })]);
    expect(today?.pauses).toEqual([expect.objectContaining({ startAt: t('12:00'), endAt: t('16:00') })]);
    expect(today?.pauses[0]?.pauseKey).toEqual(expect.any(String));
    const planned = mine.days[0]?.plannedMinutes as number;
    expect(planned).toBeGreaterThan(0);
    // To date: two planned shifts, the worked minutes of the day; the day ahead does not count.
    expect(mine.figures).toEqual({
      plannedMinutes: planned * 2,
      workedMinutes: today?.workedMinutes,
      differenceMinutes: (today?.workedMinutes as number) - planned * 2,
    });
    expect(JSON.stringify(mine)).not.toContain(eve.employeeId);
    expect(mine.hotels.map((h) => h.unitId)).toEqual([unitId]);
    expect(await answer(myRecords(await at(ada.account), '2026-13'))).toBe('VALIDATION_ERROR:month.invalid');
  });
});

describe('T-38: the hotel’s month and the day sheet', () => {
  it('for who sees all records; the filters; the CSV guards a formula; the day sheet lists every version', async () => {
    const ben = await person('=Ben');
    const cleo = await person('Cleo');
    await shift(ben.employeeId, '08:00', '16:00');
    await shift(cleo.employeeId, '08:00', '16:00');
    await worked(ben, '08:00', '16:00', ['12:00', '12:30']);
    const dir = await at(director);
    const view = await recordsOf(dir, unitId, MONTH);
    const benRow = view.days.find((d) => d.employeeId === ben.employeeId);
    expect(benRow).toMatchObject({ workDate: DAY, status: 'OK', pauseMinutes: 30, workedMinutes: 450 });
    expect(view.days.find((d) => d.employeeId === cleo.employeeId)).toMatchObject({ status: 'NO_TIME', recordKey: null });
    expect(view.people.map((p) => p.employeeId)).toEqual(expect.arrayContaining([ben.employeeId, cleo.employeeId]));
    // Slice 3d-2: the director may change the records (T-24); the reader's own rows are named.
    expect(view).toMatchObject({ mayEdit: true, selfEmployeeId: dir.principal.employeeId ?? null });
    const notes = await recordsOf(dir, unitId, MONTH, { notesOnly: true });
    expect(notes.days.some((d) => d.employeeId === ben.employeeId)).toBe(false);
    expect(notes.days.some((d) => d.employeeId === cleo.employeeId)).toBe(true);
    const onlyBen = await recordsOf(dir, unitId, MONTH, { employeeId: ben.employeeId });
    expect(new Set(onlyBen.days.map((d) => d.employeeId))).toEqual(new Set([ben.employeeId]));
    // An employee sees only their own month, never the hotel's.
    expect(await answer(recordsOf(await at(cleo.account), unitId, MONTH))).toBe('PERMISSION_DENIED');
    const csv = (await recordsCsv(dir, unitId, MONTH, { employeeId: ben.employeeId })).body.toString('utf8');
    expect(csv.split('\r\n')[0]).toContain('Datum');
    expect(csv).toContain(`"'=Ben Lesen`);
    expect(csv).toContain('"450"');
    // The day sheet: the admin's change is a second version naming its correction.
    const record = benRow?.recordKey as string;
    const first = await recordDay(dir, record);
    await editRecord(dir, record, {
      unitId,
      changes: { endAt: t('16:15').toISOString() },
      cause: 'ADMIN',
      reason: 'Übergabe',
      version: first.versions[0]?.versionNo as number,
    });
    const sheet = await recordDay(dir, record);
    expect(sheet.versions.map((v) => v.reason)).toEqual([
      'CORRECTION_APPROVED',
      'CLOCK_EVENT',
      'CLOCK_EVENT',
      'CLOCK_EVENT',
      'CLOCK_EVENT',
    ]);
    expect(sheet.versions[0]).toMatchObject({ endAt: t('16:15'), correctionNumber: sheet.corrections[0]?.number });
    expect(sheet.corrections.map((c) => c.origin)).toEqual(['ADMIN']);
    expect(sheet.mayEdit).toBe(true);
    expect(await answer(recordDay(await at(cleo.account), record))).toBe('NOT_FOUND');
  });
});

describe('T-40: the queues, and a correction’s own page', () => {
  it('ADM-09: open, decided and withdrawn; only automatic; the tiles and the month’s count', async () => {
    const dan = await person('Dan');
    await shift(dan.employeeId, '08:00', '16:00');
    await press(dan, 'WORK_START', '08:00');
    await press(dan, 'PAUSE_START', '12:00');
    await press(dan, 'WORK_END', '16:00');
    const record = await current(dan.employeeId);
    const asked = await ask(dan, { recordKey: record.recordKey, target: 'WORK_START', requestedValue: { at: t('07:55').toISOString() } });
    const withdrawn = await ask(dan, { recordKey: record.recordKey, target: 'WORK_END', requestedValue: { at: t('16:05').toISOString() } });
    await withdrawCorrection(await at(dan.account), withdrawn.id, { version: withdrawn.version });
    const dir = await at(director);
    const open = await correctionsOf(dir, unitId, MONTH, { employeeId: dan.employeeId });
    expect(open.rows.map((r) => [r.origin, r.state])).toEqual([
      ['SYSTEM_FORGOTTEN_PAUSE', 'PENDING'],
      ['EMPLOYEE', 'PENDING'],
    ]);
    expect(open.rows[1]).toMatchObject({
      name: `Dan Lesen ${tag}`,
      automatic: false,
      mayDecide: true,
      employeeCausedInMonth: 0,
      countsForMax: true,
    });
    expect(open.threshold).toBe(3);
    const automatic = await correctionsOf(dir, unitId, MONTH, { employeeId: dan.employeeId, automaticOnly: true });
    expect(automatic.rows.map((r) => r.origin)).toEqual(['SYSTEM_FORGOTTEN_PAUSE']);
    const before = open.tiles;
    await decideCorrection(dir, asked.id, { outcome: 'APPROVE', cause: 'EMPLOYEE', version: asked.version });
    const decided = await correctionsOf(dir, unitId, MONTH, {
      state: 'DECIDED',
      employeeId: dan.employeeId,
    });
    expect(decided.rows.map((r) => [r.id, r.state, r.mayDecide])).toEqual([[asked.id, 'APPROVED', false]]);
    const gone = await correctionsOf(dir, unitId, MONTH, {
      state: 'WITHDRAWN',
      employeeId: dan.employeeId,
    });
    expect(gone.rows.map((r) => r.id)).toEqual([withdrawn.id]);
    const after = (await correctionsOf(dir, unitId, MONTH)).tiles;
    expect(after.open).toBe(before.open - 1);
    expect(after.employeeCausedInMonth).toBe(before.employeeCausedInMonth + 1);
    expect((await correctionsOf(dir, unitId, MONTH, { employeeId: dan.employeeId })).rows[0]?.employeeCausedInMonth).toBe(1);
    expect(await answer(correctionsOf(await at(dan.account), unitId, MONTH))).toBe('PERMISSION_DENIED');
    expect(await answer(correctionsOf(dir, unitId, MONTH, { state: 'LOST' as never }))).toBe('VALIDATION_ERROR:state.unknown');
  });

  it('DH-04: a head’s departments only; their own request listed, not decidable; the page to the person and the deciders only', async () => {
    const hanna = await person('Hanna');
    const ole = await person('Ole');
    const paul = await person('Paul', house);
    await head(hanna, front);
    for (const p of [hanna, ole, paul]) {
      await shift(p.employeeId, '08:00', '16:00');
      await worked(p, '08:00', '16:00');
    }
    const made = new Map<string, string>();
    for (const p of [hanna, ole, paul]) {
      const record = await current(p.employeeId);
      made.set(
        p.employeeId,
        (await ask(p, { recordKey: record.recordKey, target: 'WORK_END', requestedValue: { at: t('16:10').toISOString() } })).id,
      );
    }
    const queue = await departmentCorrections(await at(hanna.account), unitId, MONTH);
    const rows = new Map(queue.open.map((r) => [r.employeeId, r]));
    expect(rows.get(ole.employeeId)).toMatchObject({ own: false, mayDecide: true });
    expect(rows.get(hanna.employeeId)).toMatchObject({ own: true, mayDecide: false });
    expect(rows.has(paul.employeeId)).toBe(false);
    expect(await answer(correctionsOf(await at(hanna.account), unitId, MONTH))).toBe('PERMISSION_DENIED');
    expect(await answer(departmentCorrections(await at(ole.account), unitId, MONTH))).toBe('PERMISSION_DENIED');
    // Slice 3d-2: the tab "Korrekturen" of "Abteilung" opens for the head with the right, not for others nor for the
    // director (who decides on ADM-09).
    expect(pageForPath('/department/corrections')?.key).toBe('department-corrections');
    expect(await accessToPath(await at(hanna.account), '/department/corrections', unitId)).toMatchObject({
      page: 'department-corrections',
      entry: 'department',
      access: 'ok',
    });
    expect((await accessToPath(await at(ole.account), '/department/corrections', unitId)).access).toBe('no-access');
    expect((await accessToPath(await at(director), '/department/corrections', unitId)).access).toBe('no-access');
    // The page: the person, with what they may do; the head of the department; the director; nobody else.
    const id = made.get(ole.employeeId) as string;
    const own = await correctionDetail(await at(ole.account), id);
    expect(own).toMatchObject({ mine: true, mayWithdraw: true, mayComplete: false, correction: { mayDecide: false } });
    expect(own.record?.endAt).toEqual(t('16:00'));
    expect((await correctionDetail(await at(hanna.account), id)).correction.mayDecide).toBe(true);
    expect((await correctionDetail(await at(director), id)).correction.mayDecide).toBe(true);
    expect(await answer(correctionDetail(await at(paul.account), id))).toBe('NOT_FOUND');
    expect(await answer(correctionDetail(await at(hanna.account), made.get(paul.employeeId) as string))).toBe('NOT_FOUND');
    expect((await correctionDetail(await at(hanna.account), made.get(hanna.employeeId) as string)).mine).toBe(true);
  });
});

describe('ADM-07 "Dienst beenden (Zeitkorrektur)" (slice 3d-2)', () => {
  it('names the open session’s record and whether the reader may end it', async () => {
    const vera = await person('Vera');
    await shift(vera.employeeId, '08:00', '16:00');
    await press(vera, 'WORK_START', '08:00');
    const board = await liveBoardOf(await at(director), unitId);
    const row = board.rows.find((r) => r.employeeId === vera.employeeId);
    expect(row?.recordKey).toBe((await current(vera.employeeId)).recordKey);
    expect(board.mayEnd).toBe(true);
  });
});
