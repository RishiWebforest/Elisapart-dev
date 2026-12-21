// Build step 6, part 3 (docs/plans/time-clock-part3.md), slice 3a commit 3: what a record version sets off by itself.
// T-34 the automatic corrections (a forgotten pause, the portal's close, a late clock-out), once per entry, none while
// the hotel's time module is off, and the minute job's catch-up (once; a failing record does not stop the others).
// T-23 the lateness facts and their withdrawal, `proves_on_time`; T-22 the employee-caused fact with the threshold;
// T-36 no MAX fact outside Live (Pilot, or Live only after the work day); two catch-up runs at the same moment. The day
// is some weeks ahead.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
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
  setUnitDepartment,
  type ClockAction,
  type CorrectionInput,
} from '../src';
import type { ModuleStage } from '../src/generated/prisma/client';
import { closeStaleSessions, openMissedCorrections } from '../src/modules/time/tick';
import { berlinDayTime } from '../src/platform/dates';
import { stopSenderBoss } from '../src/platform/jobs';
import { ownerPool } from '../src/testing';
import { holdLine, holdThen } from '../src/testing/hold';
import { assignRole, createUnit, createUser, dayFromToday, functionValues, moduleLive, system } from './helpers';

const owner = ownerPool();
const tag = Date.now().toString(36).slice(-5);
const as = (userId: string) => buildAuthContext(userId);
let unitId: string;
let superAdmin: string;
let director: string;
let front: string;
let functionId: string;
let phone: { id: string; unitId: string };
let counter = 0;

/** A Wednesday some weeks ahead, and the day before. */
const DAY = (() => {
  const d = new Date(`${dayFromToday(49)}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7) + 2);
  return d.toISOString().slice(0, 10);
})();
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
    employeeNumber: `KU-${tag}-${counter}`,
    firstName,
    lastName: `Automatik ${tag}`,
    email: `ku-${newId()}@example.test`,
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
  unitId = await createUnit('KAU');
  superAdmin = await createUser();
  await assignRole(superAdmin, 'SA');
  director = await createUser();
  await assignRole(director, 'LA', unitId);
  clearGrantCache();
  await moduleLive(unitId, ['roster', 'time'], superAdmin);
  const sa = await as(superAdmin);
  const depFront = await createDepartment(sa, newId(), { code: `UF${tag}`.toUpperCase().slice(0, 10), name: `Front ${tag}` });
  front = (await setUnitDepartment(sa, unitId, depFront.id, true)).inUnit?.unitDepartmentId as string;
  const id = newId();
  await registerKioskDevice(sa, id, { unitId, name: 'Rezeption', idleReturnSeconds: 20, displayLocale: 'de' });
  phone = { id, unitId };
});

afterAll(async () => {
  await owner.end();
  await stopSenderBoss();
  await disconnectDb();
});

const correctionsOf = (employeeId: string) =>
  system((tx) => tx.correctionRequest.findMany({ where: { employeeId }, orderBy: { createdAt: 'asc' } }));
const factsOf = (employeeId: string) =>
  system((tx) => tx.timeMaxSignal.findMany({ where: { employeeId }, orderBy: [{ emittedAt: 'asc' }, { signalType: 'asc' }] }));
const MONTH = new Date(`${DAY.slice(0, 7)}-01T00:00:00Z`);

/** The hotel's time module in another stage while `run` runs (back to Live since January afterwards). */
async function inStage<T>(stage: ModuleStage, since: Date, run: () => Promise<T>): Promise<T> {
  const set = (s: ModuleStage, at: Date) =>
    system((tx) => tx.unitModule.updateMany({ where: { unitId, module: 'time' }, data: { stage: s, stageSince: at } }));
  await set(stage, since);
  try {
    return await run();
  } finally {
    await set('PRODUCTION', new Date('2026-01-01T00:00:00Z'));
  }
}

describe('T-34: the automatic corrections', () => {
  it('a forgotten pause opens one for its end, numbered, with the portal’s time; the catch-up opens no second', async () => {
    const pia = await person('Pia');
    await shift(pia.employeeId, '08:00', '16:00');
    await press(pia, 'WORK_START', '08:00');
    await press(pia, 'PAUSE_START', '12:00');
    await press(pia, 'WORK_END', '16:00');
    const record = await current(pia.employeeId);
    expect(record.pauses[0]?.autoClosed).toBe('FORGOTTEN_PAUSE');
    const [made, ...more] = await correctionsOf(pia.employeeId);
    expect(more).toEqual([]);
    expect(made).toMatchObject({
      origin: 'SYSTEM_FORGOTTEN_PAUSE',
      target: 'PAUSE_END',
      pauseKey: record.pauses[0]?.pauseKey,
      recordKey: record.recordKey,
      workDate: record.workDate,
      unitDepartmentId: record.unitDepartmentId,
      originalValue: { at: t('16:00').toISOString() },
      requestedValue: null,
      requestedById: null,
      state: 'PENDING',
    });
    expect(made?.number).toMatch(/-COR-/);
    const audit = await system((tx) => tx.auditEntry.findMany({ where: { entityType: 'CorrectionRequest', entityId: made?.id } }));
    expect(audit.map((a) => a.action)).toEqual(['CREATE']);
    expect(await openMissedCorrections(EVENING, [unitId])).toEqual({ correctionsOpened: 0 });
    expect(await correctionsOf(pia.employeeId)).toHaveLength(1);
  });

  it('the portal’s close and a late clock-out open one for the work end; a decision on it opens no second', async () => {
    const sam = await person('Sam');
    const leo = await person('Leo');
    for (const p of [sam, leo]) {
      await shift(p.employeeId, '08:00', '12:00');
      await press(p, 'WORK_START', '08:00');
    }
    await press(leo, 'WORK_END', '14:31');
    await closeStaleSessions(t('14:31'), [unitId]);
    const [stale] = await correctionsOf(sam.employeeId);
    expect(stale).toMatchObject({
      origin: 'SYSTEM_STALE_SESSION',
      target: 'WORK_END',
      pauseKey: null,
      originalValue: { at: t('12:00').toISOString() },
    });
    const [late] = await correctionsOf(leo.employeeId);
    expect(late).toMatchObject({ origin: 'SYSTEM_LATE_CLOCK_OUT', target: 'WORK_END', originalValue: { at: t('14:31').toISOString() } });
    // Completed and approved: the next version keeps its mark, and nothing more opens.
    const done = await completeCorrection(await at(sam.account), stale?.id as string, {
      requestedValue: { at: t('12:10').toISOString() },
      reason: 'Übergabe',
      version: stale?.version as number,
    });
    await decideCorrection(await at(director), done.id, { outcome: 'APPROVE', cause: 'TECHNICAL', version: done.version });
    expect(await current(sam.employeeId)).toMatchObject({ endAt: t('12:10'), autoClosed: 'STALE_SESSION' });
    expect(await correctionsOf(sam.employeeId)).toHaveLength(1);
    expect(await openMissedCorrections(EVENING, [unitId])).toEqual({ correctionsOpened: 0 });
  });

  it('none while the time module is off; the minute job opens them once it is on, once; one failing record stops no other', async () => {
    const xen = await person('Xen');
    const yla = await person('Yla');
    for (const p of [xen, yla]) {
      await shift(p.employeeId, '08:00', '16:00');
      await press(p, 'WORK_START', '08:00');
    }
    await press(yla, 'PAUSE_START', '12:00');
    await inStage('OFF', t('13:00'), async () => {
      await closeStaleSessions(t('13:05'), [unitId]);
      expect(await openMissedCorrections(t('13:06'), [unitId])).toEqual({ correctionsOpened: 0 });
    });
    for (const p of [xen, yla]) expect(await current(p.employeeId)).toMatchObject({ endAt: t('13:00'), autoClosed: 'STALE_SESSION' });
    expect([...(await correctionsOf(xen.employeeId)), ...(await correctionsOf(yla.employeeId))]).toEqual([]);
    // The database refuses Xen's request: a real failure for one record of the batch.
    await owner.query(`
      CREATE FUNCTION zz3a_block() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.employee_id = '${xen.employeeId}'::uuid THEN RAISE EXCEPTION 'zz3a: no request for this record'; END IF;
        RETURN NEW;
      END $$;
      CREATE TRIGGER zz3a_block BEFORE INSERT ON correction_requests FOR EACH ROW EXECUTE FUNCTION zz3a_block();`);
    let first: unknown;
    try {
      first = await openMissedCorrections(EVENING, [unitId]);
    } finally {
      await owner.query(`DROP TRIGGER zz3a_block ON correction_requests; DROP FUNCTION zz3a_block();`);
    }
    expect(first).toEqual({ correctionsOpened: 1 });
    expect((await correctionsOf(yla.employeeId)).map((c) => [c.origin, c.target])).toEqual([['SYSTEM_STALE_SESSION', 'WORK_END']]);
    expect(await correctionsOf(xen.employeeId)).toEqual([]);
    expect(await openMissedCorrections(EVENING, [unitId])).toEqual({ correctionsOpened: 1 });
    expect(await openMissedCorrections(EVENING, [unitId])).toEqual({ correctionsOpened: 0 });
    expect((await correctionsOf(xen.employeeId)).map((c) => c.origin)).toEqual(['SYSTEM_STALE_SESSION']);
  });
});

describe('T-34 at the same moment', () => {
  it('two catch-up runs on one record meet at the person’s lock: one correction', async () => {
    const ida = await person('Ida');
    await shift(ida.employeeId, '08:00', '16:00');
    await press(ida, 'WORK_START', '08:00');
    await inStage('OFF', t('13:00'), () => closeStaleSessions(t('13:05'), [unitId]));
    const results: number[] = [];
    const run = () =>
      Promise.all([1, 2].map(() => openMissedCorrections(EVENING, [unitId]).then((r) => results.push(r.correctionsOpened))));
    const held = await holdThen(['SELECT 1 FROM employees WHERE id = $1 FOR NO KEY UPDATE', [ida.employeeId]], run, null, 2);
    expect(held.waited, holdLine(held)).toBe(true);
    expect(results.sort()).toEqual([0, 1]);
    expect((await correctionsOf(ida.employeeId)).map((c) => c.origin)).toEqual(['SYSTEM_STALE_SESSION']);
  });

  // Review 11 F-38: the catch-up and a press of the same person, held at the person's lock and let go together.
  it('the catch-up against a press: one correction for the closed session, the new session open', async () => {
    const jon = await person('Jon');
    await shift(jon.employeeId, '08:00', '16:00');
    await press(jon, 'WORK_START', '08:00');
    await inStage('OFF', t('13:00'), () => closeStaleSessions(t('13:05'), [unitId]));
    const answers: string[] = [];
    const run = () =>
      Promise.all([
        openMissedCorrections(EVENING, [unitId]).then((r) => `opened ${r.correctionsOpened}`),
        press(jon, 'WORK_START', '17:00').then(
          () => 'press ok',
          (error: unknown) => `press ${(error as { code?: string }).code ?? String(error)}`,
        ),
      ]).then((both) => answers.push(...both));
    const held = await holdThen(['SELECT 1 FROM employees WHERE id = $1 FOR NO KEY UPDATE', [jon.employeeId]], run, null, 2);
    expect(held.waited, holdLine(held)).toBe(true);
    expect(answers).toEqual(['opened 1', 'press ok']);
    expect((await correctionsOf(jon.employeeId)).map((c) => c.origin)).toEqual(['SYSTEM_STALE_SESSION']);
    const open = await system(
      (tx) => tx.$queryRaw<{ n: number }[]>`
      SELECT count(*)::int AS n FROM time_record_current WHERE employee_id = ${jon.employeeId}::uuid AND end_at IS NULL`,
    );
    expect(open[0]?.n).toBe(1);
  });
});

describe('T-23, T-22, T-36: the MAX facts', () => {
  it('lateness at the clock-in is a fact; a correction within the tolerance withdraws it and proves on time', async () => {
    const lia = await person('Lia');
    await shift(lia.employeeId, '08:00', '16:00');
    await worked(lia, '08:25', '16:00');
    const record = await current(lia.employeeId);
    const [late, ...none] = await factsOf(lia.employeeId);
    expect(none).toEqual([]);
    expect(late).toMatchObject({
      signalType: 'LATENESS',
      unitId,
      occurredOn: record.workDate,
      referenceMonth: MONTH,
      sourceEntityType: 'TimeRecord',
      sourceEntityId: record.recordKey,
      value: { lateMinutes: 25, toleranceMinutes: 10 },
    });
    const made = await ask(lia, { recordKey: record.recordKey, target: 'WORK_START', requestedValue: { at: t('08:05').toISOString() } });
    const decided = await decideCorrection(await at(director), made.id, { outcome: 'APPROVE', cause: 'TECHNICAL', version: made.version });
    expect(decided.correction).toMatchObject({ state: 'APPROVED' });
    expect((await correctionsOf(lia.employeeId))[0]?.provesOnTime).toBe(true);
    const facts = await factsOf(lia.employeeId);
    expect(facts.map((f) => f.signalType)).toEqual(['LATENESS', 'LATENESS_WITHDRAWN']);
    expect(facts[1]).toMatchObject({ withdrawsSignalId: late?.id, value: { lateMinutes: 0 }, referenceMonth: MONTH });
    // A technical cause writes no employee-caused fact.
    expect(facts.some((f) => f.signalType === 'EMPLOYEE_CAUSED_CORRECTION')).toBe(false);
  });

  it('an admin’s change that makes the start late is a fact; an employee-caused approval is one with its number and the threshold', async () => {
    const ben = await person('Ben');
    await shift(ben.employeeId, '08:00', '16:00');
    await worked(ben, '08:05', '16:00');
    expect(await factsOf(ben.employeeId)).toEqual([]);
    const record = await current(ben.employeeId);
    const edited = await editRecord(await at(director), record.recordKey, {
      unitId,
      changes: { startAt: t('08:30').toISOString() },
      cause: 'EMPLOYEE',
      reason: 'Laut Kamera',
      version: record.versionNo,
    });
    expect(edited.correction).toMatchObject({ employeeCausedOrdinal: 1 });
    const facts = await factsOf(ben.employeeId);
    expect(facts.map((f) => [f.signalType, f.sourceEntityType, f.value])).toEqual(
      expect.arrayContaining([
        ['LATENESS', 'TimeRecord', { lateMinutes: 30, toleranceMinutes: 10 }],
        ['EMPLOYEE_CAUSED_CORRECTION', 'CorrectionRequest', { ordinalInMonth: 1, threshold: 3 }],
      ]),
    );
    expect(facts).toHaveLength(2);
    expect(facts.find((f) => f.signalType === 'EMPLOYEE_CAUSED_CORRECTION')).toMatchObject({
      sourceEntityId: edited.correction.id,
      occurredOn: record.workDate,
      referenceMonth: MONTH,
    });
    // The admin brings it back within the tolerance: proves on time, written with the decided correction.
    const now = await current(ben.employeeId);
    const back = await editRecord(await at(director), now.recordKey, {
      unitId,
      changes: { startAt: t('08:02').toISOString() },
      cause: 'TECHNICAL',
      reason: 'Falsch eingetragen',
      version: now.versionNo,
    });
    const rows = await correctionsOf(ben.employeeId);
    expect(rows.find((c) => c.id === back.correction.id)?.provesOnTime).toBe(true);
    expect(rows.find((c) => c.id === edited.correction.id)?.provesOnTime).toBe(false);
    expect((await factsOf(ben.employeeId)).map((f) => f.signalType)).toEqual(
      expect.arrayContaining(['LATENESS', 'EMPLOYEE_CAUSED_CORRECTION', 'LATENESS_WITHDRAWN']),
    );
  });

  it('no MAX fact in Pilot, nor where Live began after the work day; the person’s record is the same', async () => {
    const mia = await person('Mia');
    const noa = await person('Noa');
    await shift(mia.employeeId, '08:00', '16:00');
    await shift(noa.employeeId, '08:00', '16:00');
    await inStage('PILOT', new Date('2026-01-01T00:00:00Z'), async () => {
      await worked(mia, '08:25', '16:00');
      const record = await current(mia.employeeId);
      expect(record.lateBeyondTolerance).toBe(true);
      const edited = await editRecord(await at(director), record.recordKey, {
        unitId,
        changes: { endAt: t('16:30').toISOString() },
        cause: 'EMPLOYEE',
        reason: 'Vergessen',
        version: record.versionNo,
      });
      // Review 11 R-2: a correction that writes no MAX fact gets no number in the month.
      expect(edited.correction.employeeCausedOrdinal).toBeNull();
    });
    expect(await factsOf(mia.employeeId)).toEqual([]);
    const dayAfter = new Date(Date.parse(`${DAY}T00:00:00Z`) + 2 * 86_400_000);
    await inStage('PRODUCTION', dayAfter, async () => {
      await worked(noa, '08:25', '16:00');
    });
    expect((await current(noa.employeeId)).lateBeyondTolerance).toBe(true);
    expect(await factsOf(noa.employeeId)).toEqual([]);
  });
});
