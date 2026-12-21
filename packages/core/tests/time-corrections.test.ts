// Build step 6, part 3 (docs/plans/time-clock-part3.md), slice 3a commit 2: the correction's life. T-18 asking (each
// kind of entry, a missing day, the refusals), T-19 withdrawing, T-35 completing an automatic request, T-20 and T-21
// deciding (approve, approve adjusted, reject; the entry changed meanwhile; heads of their departments only; never
// about oneself), T-22 the month's number, T-24 the admin's change. The day is some weeks ahead, and each reader's
// clock is set to that day's evening, so the times lie in the past.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  AppError,
  assignPin,
  buildAuthContext,
  clearGrantCache,
  clock,
  completeCorrection,
  createDepartment,
  createEmployee,
  decideCorrection,
  disconnectDb,
  editRecord,
  getEmployee,
  identify,
  linkAccount,
  newId,
  publishWeeks,
  registerKioskDevice,
  requestCorrection,
  saveShift,
  setDepartmentHead,
  setStatus,
  setUnitDepartment,
  withdrawCorrection,
  type ClockAction,
  type CorrectionInput,
} from '../src';
import { berlinDayTime } from '../src/platform/dates';
import { stopSenderBoss } from '../src/platform/jobs';
import { holdLine, holdThen } from '../src/testing/hold';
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

/** A Wednesday some weeks ahead, and the day before. */
const DAY = (() => {
  const d = new Date(`${dayFromToday(49)}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7) + 2);
  return d.toISOString().slice(0, 10);
})();
const DAY_BEFORE = new Date(Date.parse(`${DAY}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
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
    employeeNumber: `KO-${tag}-${counter}`,
    firstName,
    lastName: `Korrektur ${tag}`,
    email: `ko-${newId()}@example.test`,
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
  unitId = await createUnit('KOA');
  superAdmin = await createUser();
  await assignRole(superAdmin, 'SA');
  director = await createUser();
  await assignRole(director, 'LA', unitId);
  clearGrantCache();
  await moduleLive(unitId, ['roster', 'time'], superAdmin);
  const sa = await as(superAdmin);
  const depFront = await createDepartment(sa, newId(), { code: `KF${tag}`.toUpperCase().slice(0, 10), name: `Front ${tag}` });
  const depHouse = await createDepartment(sa, newId(), { code: `KH${tag}`.toUpperCase().slice(0, 10), name: `Haus ${tag}` });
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

describe('T-18, T-19: the person asks, and withdraws', () => {
  it('one entry of their own record: kept side by side with the original; the same id is one request; one open per entry', async () => {
    const laura = await person('Laura');
    await shift(laura.employeeId, '08:00', '16:00');
    await worked(laura, '08:20', '16:00', ['12:00', '12:30']);
    const record = await current(laura.employeeId);
    const id = newId();
    const made = await ask(
      laura,
      { recordKey: record.recordKey, target: 'WORK_START', requestedValue: { at: t('08:00').toISOString() } },
      id,
    );
    expect(made).toMatchObject({
      state: 'PENDING',
      origin: 'EMPLOYEE',
      target: 'WORK_START',
      workDate: DAY,
      originalValue: { at: t('08:20').toISOString() },
      requestedValue: { at: t('08:00').toISOString() },
      reason: 'Vergessen',
    });
    expect(made.number).toMatch(/^KOA-COR-\d{4}-\d{5}$/);
    // X-19: the same id again is the same request.
    expect(
      (await ask(laura, { recordKey: record.recordKey, target: 'WORK_START', requestedValue: { at: t('08:05').toISOString() } }, id)).id,
    ).toBe(id);
    // Two open requests for one entry: the second is refused; another entry is free.
    expect(
      await answer(ask(laura, { recordKey: record.recordKey, target: 'WORK_START', requestedValue: { at: t('08:10').toISOString() } })),
    ).toBe('INVALID_STATE:state.already.requested');
    const pauseKey = record.pauses[0]?.pauseKey as string;
    expect(
      (await ask(laura, { recordKey: record.recordKey, target: 'PAUSE_END', pauseKey, requestedValue: { at: t('12:45').toISOString() } }))
        .originalValue,
    ).toEqual({ at: t('12:30').toISOString() });
  });

  it('the refusals: a time in the future, out of order, a pause outside, an overlap, the reason, another day, not theirs', async () => {
    const jonas = await person('Jonas');
    const mia = await person('Mia');
    await shift(jonas.employeeId, '09:00', '17:00');
    await worked(jonas, '09:00', '17:00', ['12:00', '12:30']);
    const { recordKey, pauses } = await current(jonas.employeeId);
    const pauseKey = pauses[0]?.pauseKey as string;
    const value = (hhmm: string, day = DAY) => ({ at: t(hhmm, day).toISOString() });
    expect(await answer(ask(jonas, { recordKey, target: 'WORK_END', requestedValue: value('21:00') }))).toBe(
      'VALIDATION_ERROR:time.future',
    );
    expect(await answer(ask(jonas, { recordKey, target: 'WORK_END', requestedValue: value('08:00') }))).toBe('VALIDATION_ERROR:time.order');
    expect(await answer(ask(jonas, { recordKey, target: 'PAUSE_END', pauseKey, requestedValue: value('17:30') }))).toBe(
      'VALIDATION_ERROR:pause.outside',
    );
    expect(
      await answer(
        ask(jonas, {
          recordKey,
          target: 'ADD_PAUSE',
          requestedValue: { startAt: t('12:15').toISOString(), endAt: t('12:40').toISOString() },
        }),
      ),
    ).toBe('VALIDATION_ERROR:pause.outside');
    expect(await answer(ask(jonas, { recordKey, target: 'WORK_END', requestedValue: value('17:10'), reason: ' ' }))).toBe(
      'VALIDATION_ERROR:reason.length',
    );
    expect(await answer(ask(jonas, { recordKey, target: 'WORK_END', requestedValue: value('17:10'), workDate: DAY_BEFORE }))).toBe(
      'VALIDATION_ERROR:workDate.not_matching',
    );
    // A missing day that overlaps the worked one; then the day before, which is free (no shift: "no shift planned").
    const day = (from: string, to: string, d = DAY) => ({ startAt: t(from, d).toISOString(), endAt: t(to, d).toISOString(), pauses: [] });
    expect(await answer(ask(jonas, { target: 'MISSING_RECORD', requestedValue: day('16:00', '18:00') }))).toBe(
      'VALIDATION_ERROR:time.overlap',
    );
    const missing = await ask(jonas, { target: 'MISSING_RECORD', workDate: DAY_BEFORE, requestedValue: day('09:00', '17:00', DAY_BEFORE) });
    expect(missing).toMatchObject({ recordKey: null, originalValue: null, workDate: DAY_BEFORE });
    // Another person's record answers as one that does not exist; a pause that is not there too.
    expect(await answer(ask(mia, { recordKey, target: 'WORK_END', requestedValue: value('17:10') }))).toBe('NOT_FOUND');
    expect(await answer(ask(jonas, { recordKey, target: 'PAUSE_END', pauseKey: newId(), requestedValue: value('12:40') }))).toBe(
      'NOT_FOUND',
    );
  });

  it('T-19: withdrawn by the person until a decision, with the version; then it stays withdrawn', async () => {
    const tom = await person('Tom');
    await shift(tom.employeeId, '07:00', '15:00');
    await worked(tom, '07:00', '15:00');
    const { recordKey } = await current(tom.employeeId);
    const made = await ask(tom, { recordKey, target: 'WORK_END', requestedValue: { at: t('15:20').toISOString() } });
    expect(await answer(withdrawCorrection(await at(tom.account), made.id, { version: made.version + 1 }))).toBe('VERSION_CONFLICT');
    expect(await answer(withdrawCorrection(await at(director), made.id, { version: made.version }))).toBe('NOT_FOUND');
    const gone = await withdrawCorrection(await at(tom.account), made.id, { version: made.version });
    expect(gone.state).toBe('WITHDRAWN');
    expect(await answer(withdrawCorrection(await at(tom.account), made.id, { version: gone.version }))).toBe('ALREADY_DECIDED');
    expect(await answer(decideCorrection(await at(director), made.id, { outcome: 'REJECT', reason: 'Nein', version: gone.version }))).toBe(
      'ALREADY_DECIDED',
    );
    // The entry is free again.
    expect((await ask(tom, { recordKey, target: 'WORK_END', requestedValue: { at: t('15:10').toISOString() } })).state).toBe('PENDING');
  });
});

describe('T-20 to T-22: the decision', () => {
  it('approve writes the next version with the correction as its reason; adjusted and rejected need a reason; the cause is asked', async () => {
    const ole = await person('Ole');
    await shift(ole.employeeId, '08:00', '16:00');
    await worked(ole, '08:25', '16:00', ['12:00', '12:30']);
    const before = await current(ole.employeeId);
    expect(before.lateMinutes).toBe(25);
    const made = await ask(ole, { recordKey: before.recordKey, target: 'WORK_START', requestedValue: { at: t('08:00').toISOString() } });
    const dir = await at(director);
    expect(await answer(decideCorrection(dir, made.id, { outcome: 'REJECT', version: made.version }))).toBe('REASON_REQUIRED');
    expect(await answer(decideCorrection(dir, made.id, { outcome: 'APPROVE', version: made.version }))).toBe(
      'VALIDATION_ERROR:cause.required',
    );
    expect(
      await answer(
        decideCorrection(dir, made.id, {
          outcome: 'APPROVE_ADJUSTED',
          cause: 'TECHNICAL',
          approvedValue: { at: t('08:05').toISOString() },
          version: made.version,
        }),
      ),
    ).toBe('REASON_REQUIRED');
    const decided = await decideCorrection(dir, made.id, { outcome: 'APPROVE', cause: 'TECHNICAL', version: made.version });
    expect(decided.correction).toMatchObject({
      state: 'APPROVED',
      cause: 'TECHNICAL',
      deciderCapacity: 'ADMIN',
      employeeCausedOrdinal: null,
    });
    const after = await current(ole.employeeId);
    expect(after).toMatchObject({
      id: decided.recordVersionId,
      recordKey: before.recordKey,
      versionNo: before.versionNo + 1,
      versionReason: 'CORRECTION_APPROVED',
      causedByCorrectionId: made.id,
      startAt: t('08:00'),
      startSource: 'CORRECTION',
      endSource: before.endSource,
      lateMinutes: 0,
      lateBeyondTolerance: false,
      workedMinutes: 8 * 60 - 30,
    });
    expect(after.pauses.map((p) => p.pauseKey)).toEqual(before.pauses.map((p) => p.pauseKey));
    expect(
      await answer(decideCorrection(dir, made.id, { outcome: 'APPROVE', cause: 'TECHNICAL', version: decided.correction.version })),
    ).toBe('ALREADY_DECIDED');
    // Adjusted: the decider's time, with a reason. Rejected: the record stays.
    const end = await ask(ole, { recordKey: before.recordKey, target: 'WORK_END', requestedValue: { at: t('16:30').toISOString() } });
    const adjusted = await decideCorrection(dir, end.id, {
      outcome: 'APPROVE_ADJUSTED',
      cause: 'EMPLOYEE',
      approvedValue: { at: t('16:15').toISOString() },
      reason: 'Laut Übergabe 16:15',
      version: end.version,
    });
    expect(adjusted.correction).toMatchObject({
      approvedValue: { at: t('16:15').toISOString() },
      decisionReason: 'Laut Übergabe 16:15',
      employeeCausedOrdinal: 1,
    });
    expect((await current(ole.employeeId)).endAt).toEqual(t('16:15'));
    const pause = await ask(ole, { recordKey: before.recordKey, target: 'REMOVE_PAUSE', pauseKey: before.pauses[0]?.pauseKey as string });
    const rejected = await decideCorrection(dir, pause.id, { outcome: 'REJECT', reason: 'Pause war genommen', version: pause.version });
    expect(rejected).toMatchObject({ correction: { state: 'REJECTED' }, recordVersionId: null });
    expect((await current(ole.employeeId)).pauses).toHaveLength(1);
  });

  it('T-21: an entry changed meanwhile refuses the decision; a missing day becomes a record; a removed record is voided', async () => {
    const nina = await person('Nina');
    await shift(nina.employeeId, '10:00', '18:00');
    await worked(nina, '10:00', '18:00');
    const record = await current(nina.employeeId);
    const made = await ask(nina, { recordKey: record.recordKey, target: 'WORK_END', requestedValue: { at: t('18:30').toISOString() } });
    // The director changes the end directly meanwhile.
    await editRecord(await at(director), record.recordKey, {
      unitId,
      changes: { endAt: t('18:10').toISOString() },
      cause: 'ADMIN',
      reason: 'Dienstplan',
      version: record.versionNo,
    });
    expect(
      await answer(decideCorrection(await at(director), made.id, { outcome: 'APPROVE', cause: 'EMPLOYEE', version: made.version })),
    ).toBe('INVALID_STATE:state.entry.changed');
    // A missing day, approved: a record of its own, matched to its shift, with the correction's key on it.
    await shift(nina.employeeId, '10:00', '18:00', DAY_BEFORE);
    const day = {
      startAt: t('10:05', DAY_BEFORE).toISOString(),
      endAt: t('18:00', DAY_BEFORE).toISOString(),
      pauses: [{ startAt: t('13:00', DAY_BEFORE).toISOString(), endAt: t('13:30', DAY_BEFORE).toISOString() }],
    };
    const missing = await ask(nina, { target: 'MISSING_RECORD', workDate: DAY_BEFORE, requestedValue: day });
    const approved = await decideCorrection(await at(director), missing.id, {
      outcome: 'APPROVE',
      cause: 'EMPLOYEE',
      version: missing.version,
    });
    const made2 = await system((tx) =>
      tx.timeRecord.findUniqueOrThrow({ where: { id: approved.recordVersionId as string }, include: { pauses: true } }),
    );
    expect(made2).toMatchObject({
      versionNo: 1,
      workDate: new Date(`${DAY_BEFORE}T00:00:00Z`),
      noShiftPlanned: false,
      plannedStartAt: t('10:00', DAY_BEFORE),
      startSource: 'CORRECTION',
      endSource: 'CORRECTION',
      lateMinutes: 5,
      pauseMinutes: 30,
      workedMinutes: 7 * 60 + 25,
    });
    expect(made2.pauses).toHaveLength(1);
    expect(approved.correction.recordKey).toBe(made2.recordKey);
    // Removing the record: the next version is voided; nothing more can be asked about it.
    const remove = await ask(nina, { target: 'REMOVE_RECORD', recordKey: made2.recordKey, workDate: DAY_BEFORE, reason: 'Doppelt' });
    expect(remove.originalValue).toMatchObject({ startAt: t('10:05', DAY_BEFORE).toISOString() });
    await decideCorrection(await at(director), remove.id, { outcome: 'APPROVE', cause: 'TECHNICAL', version: remove.version });
    const last = await system((tx) =>
      tx.timeRecord.findFirstOrThrow({ where: { recordKey: made2.recordKey }, orderBy: { versionNo: 'desc' } }),
    );
    expect(last.versionReason).toBe('VOIDED');
    expect(
      await answer(
        ask(nina, {
          target: 'WORK_END',
          recordKey: made2.recordKey,
          workDate: DAY_BEFORE,
          requestedValue: { at: t('18:05', DAY_BEFORE).toISOString() },
        }),
      ),
    ).toBe('NOT_FOUND');
  });

  it("a head decides their departments' corrections, never another department's or their own", async () => {
    const head = await person('Hanna');
    const other = await person('Henrik', house);
    const laura = await person('Lena');
    const hans = await person('Hans', house);
    await setDepartmentHead(await as(superAdmin), newId(), {
      unitDepartmentId: front,
      employeeId: head.employeeId,
      effectiveFrom: dayFromToday(0),
    });
    await setDepartmentHead(await as(superAdmin), newId(), {
      unitDepartmentId: house,
      employeeId: other.employeeId,
      effectiveFrom: dayFromToday(0),
    });
    for (const userId of [head.account, other.account])
      await system((tx) =>
        tx.permissionOverride.create({
          data: {
            id: newId(),
            userId,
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
    for (const p of [head, laura, hans]) {
      await shift(p.employeeId, '06:00', '14:00');
      await worked(p, '06:00', '14:00');
    }
    const requestOf = async (p: Person) =>
      ask(p, { recordKey: (await current(p.employeeId)).recordKey, target: 'WORK_END', requestedValue: { at: t('14:10').toISOString() } });
    const lauras = await requestOf(laura);
    const hanss = await requestOf(hans);
    const own = await requestOf(head);
    expect(
      await answer(decideCorrection(await at(head.account), hanss.id, { outcome: 'APPROVE', cause: 'EMPLOYEE', version: hanss.version })),
    ).toBe('RECORD_OUT_OF_SCOPE');
    expect(
      await answer(decideCorrection(await at(head.account), own.id, { outcome: 'APPROVE', cause: 'EMPLOYEE', version: own.version })),
    ).toBe('OWN_REQUEST_NOT_ALLOWED');
    const decided = await decideCorrection(await at(head.account), lauras.id, {
      outcome: 'APPROVE',
      cause: 'EMPLOYEE',
      version: lauras.version,
    });
    expect(decided.correction.deciderCapacity).toBe('DEPARTMENT_HEAD');
    // An employee without the right decides nothing; the director decides the head's own.
    expect(
      await answer(decideCorrection(await at(laura.account), hanss.id, { outcome: 'REJECT', reason: 'x', version: hanss.version })),
    ).toBe('PERMISSION_DENIED');
    expect(
      (await decideCorrection(await at(director), own.id, { outcome: 'APPROVE', cause: 'EMPLOYEE', version: own.version })).correction
        .deciderCapacity,
    ).toBe('ADMIN');
  });

  it('T-22: the employee-caused approvals of the month are numbered; two at the same moment get two numbers', async () => {
    const paul = await person('Paul');
    await shift(paul.employeeId, '08:00', '16:00');
    await worked(paul, '08:00', '16:00', ['10:00', '10:15']);
    const { recordKey, pauses } = await current(paul.employeeId);
    const pauseKey = pauses[0]?.pauseKey as string;
    const dir = await at(director);
    const first = await ask(paul, { recordKey, target: 'WORK_START', requestedValue: { at: t('07:55').toISOString() } });
    expect(
      (await decideCorrection(dir, first.id, { outcome: 'APPROVE', cause: 'EMPLOYEE', version: first.version })).correction
        .employeeCausedOrdinal,
    ).toBe(1);
    const technical = await ask(paul, { recordKey, target: 'WORK_END', requestedValue: { at: t('16:05').toISOString() } });
    expect(
      (await decideCorrection(dir, technical.id, { outcome: 'APPROVE', cause: 'TECHNICAL', version: technical.version })).correction
        .employeeCausedOrdinal,
    ).toBeNull();
    // Two approvals at once, waiting for the person: one after the other, numbers 2 and 3.
    const a = await ask(paul, { recordKey, target: 'PAUSE_START', pauseKey, requestedValue: { at: t('10:02').toISOString() } });
    const b = await ask(paul, {
      recordKey,
      target: 'ADD_PAUSE',
      requestedValue: { startAt: t('14:00').toISOString(), endAt: t('14:10').toISOString() },
    });
    const results: number[] = [];
    const run = () =>
      Promise.all(
        [a, b].map((c) =>
          decideCorrection(dir, c.id, { outcome: 'APPROVE', cause: 'EMPLOYEE', version: c.version }).then((d) =>
            results.push(d.correction.employeeCausedOrdinal as number),
          ),
        ),
      );
    const held = await holdThen(['SELECT 1 FROM employees WHERE id = $1 FOR NO KEY UPDATE', [paul.employeeId]], run, null, 2);
    expect(held.waited, holdLine(held)).toBe(true);
    expect(results.sort()).toEqual([2, 3]);
    const last = await current(paul.employeeId);
    expect(last.pauses.map((p) => [p.startAt.toISOString(), p.endAt?.toISOString()])).toEqual([
      [t('10:02').toISOString(), t('10:15').toISOString()],
      [t('14:00').toISOString(), t('14:10').toISOString()],
    ]);
    expect(last.pauseMinutes).toBe(23);
  });
});

describe('T-35: completing an automatic request', () => {
  it('the person completes it once and cannot withdraw it; it is not approved as asked before', async () => {
    const vera = await person('Vera');
    await shift(vera.employeeId, '08:00', '16:00');
    await worked(vera, '08:00', '16:00');
    const record = await current(vera.employeeId);
    // Commit 3 opens these from the minute job; here the row is written as it will be.
    const automatic = async (n: number) => {
      const id = newId();
      await system((tx) =>
        tx.correctionRequest.create({
          data: {
            id,
            unitId,
            number: `KOA-COR-2099-${tag}${n}`,
            employeeId: vera.employeeId,
            workDate: record.workDate,
            unitDepartmentId: record.unitDepartmentId,
            recordKey: record.recordKey,
            origin: 'SYSTEM_STALE_SESSION',
            target: n === 1 ? 'WORK_END' : 'WORK_START',
            originalValue: { at: (n === 1 ? record.endAt : record.startAt)?.toISOString() },
          },
        }),
      );
      return system((tx) => tx.correctionRequest.findUniqueOrThrow({ where: { id } }));
    };
    const end = await automatic(1);
    const me = await at(vera.account);
    expect(await answer(withdrawCorrection(me, end.id, { version: end.version }))).toBe('INVALID_STATE:state.automatic');
    expect(
      await answer(decideCorrection(await at(director), end.id, { outcome: 'APPROVE', cause: 'TECHNICAL', version: end.version })),
    ).toBe('INVALID_STATE:state.not.completed');
    const done = await completeCorrection(me, end.id, {
      requestedValue: { at: t('16:40').toISOString() },
      reason: 'Inventur',
      version: end.version,
    });
    expect(done).toMatchObject({ requestedValue: { at: t('16:40').toISOString() }, reason: 'Inventur' });
    expect(done.completedAt).not.toBeNull();
    expect(
      await answer(
        completeCorrection(me, end.id, { requestedValue: { at: t('16:30').toISOString() }, reason: 'x', version: done.version }),
      ),
    ).toBe('INVALID_STATE:state.completed.already');
    expect(
      (await decideCorrection(await at(director), end.id, { outcome: 'APPROVE', cause: 'EMPLOYEE', version: done.version })).correction
        .state,
    ).toBe('APPROVED');
    // Who may decide decides one that was not completed, with a time of their own.
    const start = await automatic(2);
    const decided = await decideCorrection(await at(director), start.id, {
      outcome: 'APPROVE_ADJUSTED',
      cause: 'TECHNICAL',
      approvedValue: { at: t('07:58').toISOString() },
      reason: 'Laut Kamera',
      version: start.version,
    });
    expect(decided.correction.state).toBe('APPROVED');
    expect((await current(vera.employeeId)).startAt).toEqual(t('07:58'));
  });
});

describe('T-24: the admin changes a record directly', () => {
  it('several entries at once (RECORD), a missing day, the end of an open session; never their own; with the version', async () => {
    const lars = await person('Lars');
    await shift(lars.employeeId, '08:00', '16:00');
    await worked(lars, '08:00', '16:00', ['12:00', '12:30']);
    const record = await current(lars.employeeId);
    const dir = await at(director);
    const input = {
      unitId,
      changes: {
        endAt: t('16:20').toISOString(),
        pauses: [{ pauseKey: record.pauses[0]?.pauseKey as string, startAt: t('12:00').toISOString(), endAt: t('12:45').toISOString() }],
      },
      cause: 'ADMIN' as const,
      reason: 'Abgleich mit GastroMatic',
    };
    expect(await answer(editRecord(dir, record.recordKey, { ...input, reason: '' }))).toBe('REASON_REQUIRED');
    expect(await answer(editRecord(dir, record.recordKey, { ...input, version: record.versionNo - 1 }))).toBe('VERSION_CONFLICT');
    const edited = await editRecord(dir, record.recordKey, { ...input, version: record.versionNo });
    expect(edited.correction).toMatchObject({
      origin: 'ADMIN',
      target: 'RECORD',
      state: 'APPROVED',
      cause: 'ADMIN',
      deciderCapacity: 'ADMIN',
    });
    expect(await current(lars.employeeId)).toMatchObject({
      id: edited.recordVersionId,
      causedByCorrectionId: edited.correction.id,
      endAt: t('16:20'),
      endSource: 'ADMIN',
      pauseMinutes: 45,
      workedMinutes: 8 * 60 + 20 - 45,
    });
    // One entry only: filed under it.
    const one = await editRecord(dir, record.recordKey, {
      unitId,
      changes: { startAt: t('07:50').toISOString() },
      cause: 'TECHNICAL',
      reason: 'Gerät',
      version: record.versionNo + 1,
    });
    expect(one.correction.target).toBe('WORK_START');
    // A missing day under a new key.
    const key = newId();
    const day = await editRecord(dir, key, {
      unitId,
      employeeId: lars.employeeId,
      workDate: DAY_BEFORE,
      changes: { startAt: t('09:00', DAY_BEFORE).toISOString(), endAt: t('15:00', DAY_BEFORE).toISOString() },
      cause: 'ADMIN',
      reason: 'Nachgetragen',
    });
    expect(day.correction).toMatchObject({ target: 'MISSING_RECORD', recordKey: key });
    expect((await system((tx) => tx.timeRecord.findFirstOrThrow({ where: { recordKey: key } }))).workedMinutes).toBe(360);
    // The end of an open session (ADM-07): it ends the person's status too.
    const ines = await person('Ines');
    await shift(ines.employeeId, '06:00', '12:00');
    await press(ines, 'WORK_START', '06:00');
    await setStatus(await at(ines.account, t('09:00')), newId(), { unitId, kind: 'OUT_OF_HOUSE', note: 'Metro' });
    const open = await current(ines.employeeId);
    await editRecord(dir, open.recordKey, {
      unitId,
      changes: { endAt: t('12:00').toISOString() },
      cause: 'EMPLOYEE',
      reason: 'Ausstempeln vergessen',
      version: open.versionNo,
    });
    expect((await current(ines.employeeId)).endAt).toEqual(t('12:00'));
    const status = await system((tx) => tx.presenceStatusEntry.findFirstOrThrow({ where: { employeeId: ines.employeeId } }));
    expect(status).toMatchObject({ endReason: 'WORK_END', endedAt: t('12:00') });
    // Never one's own record, whoever holds the right.
    await system((tx) =>
      tx.permissionOverride.create({
        data: {
          id: newId(),
          userId: lars.account,
          permissionKey: 'time.records_edit',
          effect: 'GRANT',
          recordScope: 'ALL',
          scopeType: 'UNIT',
          scopeUnitId: unitId,
          reason: 'test',
          grantedById: superAdmin,
        } as never,
      }),
    );
    clearGrantCache();
    expect(await answer(editRecord(await at(lars.account), record.recordKey, { ...input, version: record.versionNo + 2 }))).toBe(
      'OWN_REQUEST_NOT_ALLOWED',
    );
  });
});

// Review 11 F-38: the decision at the same moment as the other writers of the person's time, each held at the person's
// lock and let go together (both seen waiting).
describe('T-20, T-19, T-8: a decision at the same moment', () => {
  const LOCK = 'SELECT 1 FROM employees WHERE id = $1 FOR NO KEY UPDATE';
  const answerOf = (promise: Promise<unknown>) =>
    promise.then(
      () => 'ok',
      (error: unknown) => (error as { code?: string }).code ?? String(error),
    );
  const approvalOf = (correctionId: string) =>
    system((tx) => tx.approvalRequest.findFirstOrThrow({ where: { entityType: 'CorrectionRequest', entityId: correctionId } }));

  it('a decision against the withdrawal: one wins, the other is "already decided"; My Approvals agrees', async () => {
    const vera = await person('Vera');
    await shift(vera.employeeId, '08:00', '16:00');
    await worked(vera, '08:00', '16:00');
    const { recordKey } = await current(vera.employeeId);
    const c = await ask(vera, { recordKey, target: 'WORK_END', requestedValue: { at: t('16:20').toISOString() } });
    const answers: string[] = [];
    const run = async () => {
      const [dir, own] = [await at(director), await at(vera.account)];
      answers.push(
        ...(await Promise.all([
          answerOf(decideCorrection(dir, c.id, { outcome: 'REJECT', reason: 'Nicht belegt', version: c.version })),
          answerOf(withdrawCorrection(own, c.id, { version: c.version })),
        ])),
      );
    };
    const held = await holdThen([LOCK, [vera.employeeId]], run, null, 2);
    expect(held.waited, holdLine(held)).toBe(true);
    expect([...answers].sort()).toEqual(['ALREADY_DECIDED', 'ok']);
    const row = await system((tx) => tx.correctionRequest.findUniqueOrThrow({ where: { id: c.id } }));
    const approval = await approvalOf(c.id);
    expect(row.state).toBe(answers[0] === 'ok' ? 'REJECTED' : 'WITHDRAWN');
    expect(approval.status).toBe(row.state === 'REJECTED' ? 'REJECTED' : 'CANCELLED');
  });

  it('two decisions of one correction: one version, one decision', async () => {
    const wim = await person('Wim');
    await shift(wim.employeeId, '08:00', '16:00');
    await worked(wim, '08:00', '16:00');
    const { recordKey } = await current(wim.employeeId);
    const c = await ask(wim, { recordKey, target: 'WORK_END', requestedValue: { at: t('16:20').toISOString() } });
    const answers: string[] = [];
    const run = async () => {
      const dir = await at(director);
      answers.push(
        ...(await Promise.all(
          [1, 2].map(() => answerOf(decideCorrection(dir, c.id, { outcome: 'APPROVE', cause: 'ADMIN', version: c.version }))),
        )),
      );
    };
    const held = await holdThen([LOCK, [wim.employeeId]], run, null, 2);
    expect(held.waited, holdLine(held)).toBe(true);
    expect([...answers].sort()).toEqual(['ALREADY_DECIDED', 'ok']);
    const versions = await system((tx) => tx.timeRecord.count({ where: { recordKey, versionReason: 'CORRECTION_APPROVED' } }));
    expect(versions).toBe(1);
    expect((await current(wim.employeeId)).endAt?.toISOString()).toBe(t('16:20').toISOString());
  });

  it('a decision against a press at the reception phone: both are written, the record and the new session apart', async () => {
    const xia = await person('Xia');
    await shift(xia.employeeId, '08:00', '12:00');
    await worked(xia, '08:00', '12:00');
    const { recordKey } = await current(xia.employeeId);
    const c = await ask(xia, { recordKey, target: 'WORK_END', requestedValue: { at: t('12:10').toISOString() } });
    const answers: string[] = [];
    const run = async () => {
      const dir = await at(director);
      answers.push(
        ...(await Promise.all([
          answerOf(decideCorrection(dir, c.id, { outcome: 'APPROVE', cause: 'TECHNICAL', version: c.version })),
          answerOf(press(xia, 'WORK_START', '18:00')),
        ])),
      );
    };
    const held = await holdThen([LOCK, [xia.employeeId]], run, null, 2);
    expect(held.waited, holdLine(held)).toBe(true);
    expect(answers).toEqual(['ok', 'ok']);
    const rows = await system(
      (tx) => tx.$queryRaw<{ record_key: string; end_at: Date | null }[]>`
      SELECT record_key, end_at FROM time_record_current WHERE employee_id = ${xia.employeeId}::uuid ORDER BY start_at`,
    );
    expect(rows.map((r) => [r.record_key === recordKey, r.end_at?.toISOString() ?? null])).toEqual([
      [true, t('12:10').toISOString()],
      [false, null],
    ]);
  });
});
