// Review 11, probes of agent T, file "facts" (temporary; the lead reviewer reruns and removes them): the MAX facts of
// time records. P11-01 (C-01) a lateness fact never withdrawn once the hotel left Live; P11-02 (C-02, shows) the
// month's number counts employee-caused corrections from before Live; P11-04 (B-01, C-05) the lateness of a shift's
// other session is not worked out again; P11-06 (E-2) a night shift's record after midnight moved 24 h by what the day
// sheet sends. Each probe states the correct behaviour, so it fails where the defect exists, with a control next to it
// that passes; a "shows" probe asserts today's behaviour. One `[probe]` line each. Hotel YGA.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  AppError,
  assignPin,
  buildAuthContext,
  clearGrantCache,
  clock,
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
import { berlinDayTime } from '../src/platform/dates';
import { stopSenderBoss } from '../src/platform/jobs';
import { ownerPool } from '../src/testing';
import { assignRole, createUnit, createUser, dayFromToday, functionValues, moduleLive, system } from './helpers';

const out = (line: string) => {
  if (process.env.PROBE_LOG) process.stderr.write(`[probe] ${line}\n`);
};
const code = (error: unknown) => {
  if (error instanceof AppError) {
    const details = error.details?.map((d) => `${d.field}.${d.code}`).join(',');
    return (error.code === 'VALIDATION_ERROR' || error.code === 'INVALID_STATE') && details ? `${error.code}:${details}` : error.code;
  }
  const e = error as { name?: string; code?: string; message?: string };
  const db = e.message?.match(/Code: `(\w+)`. Message: `([^`]*)`/);
  return `non-app-error: ${e.name} ${e.code ?? ''} ${db ? `${db[1]} ${db[2]}` : (e.message ?? String(error)).replace(/\s+/g, ' ').slice(0, 240)}`;
};
const answer = (promise: Promise<unknown>) =>
  promise.then(
    () => 'ok',
    (error: unknown) => code(error),
  );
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

/** A Wednesday some weeks ahead. */
const DAY = (() => {
  const d = new Date(`${dayFromToday(49)}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7) + 2);
  return d.toISOString().slice(0, 10);
})();
const plus = (day: string, days: number) => new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const NEXT = plus(DAY, 1);
const t = (hhmm: string, day = DAY) => berlinDayTime(day, hhmm);
const EVENING = t('20:00');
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
    employeeNumber: `R11F-${tag}-${counter}`,
    firstName,
    lastName: `Probe ${tag}`,
    email: `r11f-${newId()}@example.test`,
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

async function shift(employeeId: string, start: string, end: string, day = DAY, endsNextDay = false) {
  const ctx = await as(director);
  await saveShift(ctx, newId(), { unitId, employeeId, shiftDate: day, startTime: start, endTime: end, endsNextDay });
  const weeks = await system((tx) => tx.rosterWeek.findMany({ where: { unitId, weekStart: weekStart(day) } }));
  await publishWeeks(ctx, newId(), { unitId, weeks: weeks.map((w) => ({ weekId: w.id, version: w.version })) });
}

async function press(p: Person, action: ClockAction, when: string | Date, day = DAY) {
  const k = { deviceId: phone.id, unitId: phone.unitId, now: typeof when === 'string' ? t(when, day) : when };
  return clock(k, newId(), { ticket: (await identify(k, p.pin)).ticket, action });
}

async function worked(p: Person, start: string, end: string, day = DAY) {
  await press(p, 'WORK_START', start, day);
  await press(p, 'WORK_END', end, day);
}

const current = async (employeeId: string) => {
  const rows = await system((tx) =>
    tx.timeRecord.findMany({ where: { employeeId }, orderBy: { versionNo: 'desc' }, include: { pauses: { orderBy: { startAt: 'asc' } } } }),
  );
  return rows[0] as NonNullable<(typeof rows)[number]>;
};
/** The current version of one record (a person with two records). */
const latest = (recordKey: string) =>
  system((tx) => tx.timeRecord.findFirstOrThrow({ where: { recordKey }, orderBy: { versionNo: 'desc' } }));
const recordsOf = (employeeId: string) =>
  system((tx) => tx.timeRecord.findMany({ where: { employeeId, versionNo: 1 }, orderBy: { startAt: 'asc' } }));

const ask = (p: Person, input: Partial<CorrectionInput> & Pick<CorrectionInput, 'target'>, id = newId(), now = EVENING) =>
  at(p.account, now).then((ctx) =>
    requestCorrection(ctx, id, { unitId, workDate: DAY, requestedValue: {}, reason: 'Vergessen', ...input } as CorrectionInput),
  );

const factsOf = (employeeId: string) =>
  system((tx) => tx.timeMaxSignal.findMany({ where: { employeeId }, orderBy: [{ emittedAt: 'asc' }, { signalType: 'asc' }] }));
const factLine = (facts: Awaited<ReturnType<typeof factsOf>>) =>
  facts.map((f) => `${f.signalType}${f.withdrawsSignalId ? '(withdraws)' : ''} ${JSON.stringify(f.value)}`).join(' | ') || 'none';

/** The hotel's time module in another stage while `run` runs (back to Live since January afterwards). */
async function inStage<T>(stage: ModuleStage, since: Date, run: () => Promise<T>): Promise<T> {
  const set = (s: ModuleStage, when: Date) =>
    system((tx) => tx.unitModule.updateMany({ where: { unitId, module: 'time' }, data: { stage: s, stageSince: when } }));
  await set(stage, since);
  try {
    return await run();
  } finally {
    await set('PRODUCTION', new Date('2026-01-01T00:00:00Z'));
  }
}

beforeAll(async () => {
  functionId = (await functionValues(['Rezeption'])).Rezeption as string;
  unitId = await createUnit('YGA');
  superAdmin = await createUser();
  await assignRole(superAdmin, 'SA');
  director = await createUser();
  await assignRole(director, 'LA', unitId);
  clearGrantCache();
  await moduleLive(unitId, ['roster', 'time'], superAdmin);
  const sa = await as(superAdmin);
  const depFront = await createDepartment(sa, newId(), { code: `GF${tag}`.toUpperCase().slice(0, 10), name: `Front ${tag}` });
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

/** A late clock-in (08:20 on an 08:00 shift) with its fact, and a request bringing it to 08:05. */
async function lateWithRequest(name: string) {
  const p = await person(name);
  await shift(p.employeeId, '08:00', '16:00');
  await worked(p, '08:20', '16:00');
  const record = await current(p.employeeId);
  const [late] = await factsOf(p.employeeId);
  expect(late?.signalType).toBe('LATENESS');
  const made = await ask(p, { recordKey: record.recordKey, target: 'WORK_START', requestedValue: { at: t('08:05').toISOString() } });
  return { p, late, made };
}

describe('P11-01 (C-01): a lateness fact once the hotel left Live', () => {
  it('P11-01a the approval in Pilot withdraws the fact written while Live', async () => {
    const { p, late, made } = await lateWithRequest('Pia');
    const ctx = await at(director);
    await inStage('PILOT', new Date('2026-01-01T00:00:00Z'), () =>
      decideCorrection(ctx, made.id, { outcome: 'APPROVE', cause: 'TECHNICAL', version: made.version }),
    );
    const record = await current(p.employeeId);
    const facts = await factsOf(p.employeeId);
    out(
      `P11-01a Pilot at the approval: record lateBeyondTolerance=${record.lateBeyondTolerance} late=${record.lateMinutes}; facts: ${factLine(facts)}`,
    );
    expect(record.lateBeyondTolerance).toBe(false);
    expect(facts.find((f) => f.signalType === 'LATENESS_WITHDRAWN')?.withdrawsSignalId).toBe(late?.id);
  });

  it('P11-01b the approval after Live began again (stage_since after the work day) withdraws it', async () => {
    const { p, late, made } = await lateWithRequest('Paul');
    const dayAfter = new Date(Date.parse(`${DAY}T00:00:00Z`) + 2 * 86_400_000);
    await inStage('PRODUCTION', dayAfter, async () =>
      decideCorrection(await at(director), made.id, { outcome: 'APPROVE', cause: 'TECHNICAL', version: made.version }),
    );
    const facts = await factsOf(p.employeeId);
    out(`P11-01b Live again since ${dayAfter.toISOString().slice(0, 10)} (after the work day ${DAY}): facts: ${factLine(facts)}`);
    expect(facts.find((f) => f.signalType === 'LATENESS_WITHDRAWN')?.withdrawsSignalId).toBe(late?.id);
  });

  it('P11-01 control: the same approval while Live withdraws it', async () => {
    const { p, late, made } = await lateWithRequest('Pit');
    await decideCorrection(await at(director), made.id, { outcome: 'APPROVE', cause: 'TECHNICAL', version: made.version });
    const facts = await factsOf(p.employeeId);
    out(`P11-01 control Live: facts: ${factLine(facts)}`);
    expect(facts.find((f) => f.signalType === 'LATENESS_WITHDRAWN')?.withdrawsSignalId).toBe(late?.id);
  });
});

describe('P11-02 (C-02): the month number counts corrections from before Live', () => {
  it('P11-02 (R-2): two employee-caused approvals before Live get no number; the first one while Live is number 1, below the threshold', async () => {
    const month = DAY.slice(0, 7);
    const before = [`${month}-02`, `${month}-03`];
    const liveSince = `${month}-10`;
    const liveDay = `${month}-12`;
    const now = t('20:00', `${month}-20`);
    const p = await person('Mona');
    const ordinals: (number | null)[] = [];
    const ids: string[] = [];
    await inStage('PRODUCTION', new Date(`${liveSince}T00:00:00Z`), async () => {
      for (const day of [...before, liveDay]) {
        const made = await ask(
          p,
          {
            target: 'MISSING_RECORD',
            workDate: day,
            requestedValue: { startAt: t('09:00', day).toISOString(), endAt: t('15:00', day).toISOString(), pauses: [] },
          },
          newId(),
          now,
        );
        const decided = await decideCorrection(await at(director, now), made.id, {
          outcome: 'APPROVE',
          cause: 'EMPLOYEE',
          version: made.version,
        });
        ordinals.push(decided.correction.employeeCausedOrdinal);
        ids.push(made.id);
      }
    });
    const facts = (await factsOf(p.employeeId)).filter((f) => f.signalType === 'EMPLOYEE_CAUSED_CORRECTION');
    const job = await owner.query<{ data: { params?: Record<string, string> } }>(
      `SELECT data FROM pgboss.job WHERE data->>'event' = 'time.correction.decided' AND data->>'recordId' = $1`,
      [ids[2]],
    );
    const max = job.rows[0]?.data.params?.max ?? 'no job found';
    out(
      `P11-02 Live since ${liveSince}; approvals on ${[...before, liveDay].join(', ')}: ordinals ${ordinals.join(',')}; facts ${factLine(facts)}; message max=${max}`,
    );
    expect(ordinals).toEqual([null, null, 1]);
    expect(facts).toHaveLength(1);
    expect(facts[0]?.value).toEqual({ ordinalInMonth: 1, threshold: 3 });
    expect(max).toBe('no');
  });
});

describe('P11-04 (B-01, C-05): the lateness of a shift’s other session', () => {
  it('P11-04a a missing morning approved before a late afternoon: the afternoon is no longer late and its fact is withdrawn', async () => {
    const p = await person('Ada');
    await shift(p.employeeId, '09:00', '17:00');
    await worked(p, '13:00', '17:00');
    const afternoon = await current(p.employeeId);
    const [late] = await factsOf(p.employeeId);
    const made = await ask(p, {
      target: 'MISSING_RECORD',
      requestedValue: { startAt: t('09:00').toISOString(), endAt: t('12:00').toISOString(), pauses: [] },
    });
    const decided = await decideCorrection(await at(director), made.id, {
      outcome: 'APPROVE',
      cause: 'TECHNICAL',
      version: made.version,
    });
    const morning = await system((tx) => tx.timeRecord.findUniqueOrThrow({ where: { id: decided.recordVersionId as string } }));
    const after = await latest(afternoon.recordKey);
    const facts = await factsOf(p.employeeId);
    out(
      `P11-04a before: afternoon late=${afternoon.lateMinutes} beyond=${afternoon.lateBeyondTolerance} fact=${late?.signalType}; morning approved shiftKey same=${morning.shiftKey === afternoon.shiftKey} late=${morning.lateMinutes}; afternoon now v${after.versionNo} late=${after.lateMinutes} beyond=${after.lateBeyondTolerance}; facts: ${factLine(facts)}`,
    );
    expect(late?.signalType).toBe('LATENESS');
    expect(morning.shiftKey).toBe(afternoon.shiftKey);
    expect(after.lateBeyondTolerance).toBe(false);
    expect(facts.find((f) => f.signalType === 'LATENESS_WITHDRAWN')?.withdrawsSignalId).toBe(late?.id);
  });

  it('P11-04a control: the morning clocked first, the afternoon is not late and has no fact', async () => {
    const p = await person('Abe');
    await shift(p.employeeId, '09:00', '17:00');
    await worked(p, '09:00', '12:00');
    await worked(p, '13:00', '17:00');
    const [, second] = await recordsOf(p.employeeId);
    const after = await latest(second?.recordKey as string);
    const facts = await factsOf(p.employeeId);
    out(`P11-04a control: afternoon late=${after.lateMinutes} beyond=${after.lateBeyondTolerance}; facts: ${factLine(facts)}`);
    expect(after.lateBeyondTolerance).toBe(false);
    expect(facts).toEqual([]);
  });

  it('P11-04b the early first session removed: the second, at 08:30, is late with a fact', async () => {
    const p = await person('Bea');
    await shift(p.employeeId, '08:00', '16:00');
    await worked(p, '07:50', '07:55');
    await worked(p, '08:30', '16:00');
    const [first, second] = await recordsOf(p.employeeId);
    const beforeSecond = await latest(second?.recordKey as string);
    const firstNow = await latest(first?.recordKey as string);
    const removed = await answer(
      editRecord(await at(director), firstNow.recordKey, {
        unitId,
        changes: { remove: true },
        cause: 'ADMIN',
        reason: 'Fehlbuchung',
        version: firstNow.versionNo,
      }),
    );
    const after = await latest(second?.recordKey as string);
    const facts = await factsOf(p.employeeId);
    out(
      `P11-04b second before: late=${beforeSecond.lateMinutes} beyond=${beforeSecond.lateBeyondTolerance}; remove first=${removed}; second after v${after.versionNo}: late=${after.lateMinutes} beyond=${after.lateBeyondTolerance}; facts: ${factLine(facts)}`,
    );
    expect(removed).toBe('ok');
    expect(after.lateBeyondTolerance).toBe(true);
    expect(facts.some((f) => f.signalType === 'LATENESS' && f.sourceEntityId === second?.recordKey)).toBe(true);
  });

  it('P11-04b control: only the 08:30 session, it is late with a fact', async () => {
    const p = await person('Ben');
    await shift(p.employeeId, '08:00', '16:00');
    await worked(p, '08:30', '16:00');
    const record = await current(p.employeeId);
    const facts = await factsOf(p.employeeId);
    out(`P11-04b control: late=${record.lateMinutes} beyond=${record.lateBeyondTolerance}; facts: ${factLine(facts)}`);
    expect(record.lateBeyondTolerance).toBe(true);
    expect(facts.map((f) => f.signalType)).toEqual(['LATENESS']);
  });
});

describe('P11-06 (E-2): a night shift’s record that starts after midnight, as the day sheet sends it', () => {
  it('P11-06 the day sheet’s times (start 00:30 and end 06:00 on the work day) are refused, or the start stays on the next day', async () => {
    const p = await person('Nico');
    await shift(p.employeeId, '22:00', '06:00', DAY, true);
    await press(p, 'WORK_START', '00:30', NEXT);
    await press(p, 'WORK_END', '06:00', NEXT);
    const before = await current(p.employeeId);
    const factsBefore = await factsOf(p.employeeId);
    // What day-sheet.tsx:188-190 builds: momentOn(day.workDate, '00:30'), then the end not before it on the same day.
    const sent = { startAt: t('00:30', DAY).toISOString(), endAt: t('06:00', DAY).toISOString(), pauses: [] };
    const result = await answer(
      editRecord(await at(director, t('20:00', NEXT)), before.recordKey, {
        unitId,
        changes: sent,
        cause: 'ADMIN',
        reason: 'Nur Grund ergänzt',
        version: before.versionNo,
      }),
    );
    const after = await current(p.employeeId);
    const facts = await factsOf(p.employeeId);
    out(
      `P11-06 before: workDate=${before.workDate.toISOString().slice(0, 10)} start=${before.startAt.toISOString()} end=${before.endAt?.toISOString()} late=${before.lateMinutes} worked=${before.workedMinutes} facts=${factLine(factsBefore)}; edit=${result}; after v${after.versionNo}: start=${after.startAt.toISOString()} end=${after.endAt?.toISOString()} late=${after.lateMinutes} beyond=${after.lateBeyondTolerance} worked=${after.workedMinutes}; facts: ${factLine(facts)}`,
    );
    expect(result !== 'ok' || after.startAt.getTime() === t('00:30', NEXT).getTime()).toBe(true);
  });

  it('P11-06 control: a night shift record that starts before midnight keeps its times through the day sheet', async () => {
    const p = await person('Nele');
    await shift(p.employeeId, '22:00', '06:00', DAY, true);
    await press(p, 'WORK_START', '22:00', DAY);
    await press(p, 'WORK_END', '06:00', NEXT);
    const before = await current(p.employeeId);
    const sent = { startAt: t('22:00', DAY).toISOString(), endAt: t('06:00', NEXT).toISOString(), pauses: [] };
    const result = await answer(
      editRecord(await at(director, t('20:00', NEXT)), before.recordKey, {
        unitId,
        changes: sent,
        cause: 'ADMIN',
        reason: 'Nur Grund ergänzt',
        version: before.versionNo,
      }),
    );
    const after = await current(p.employeeId);
    out(
      `P11-06 control: edit=${result}; start=${after.startAt.toISOString()} end=${after.endAt?.toISOString()} worked=${after.workedMinutes}`,
    );
    // Review 11 F-08: the times as they were are no change; the sheet is refused, the record keeps its times.
    expect(result).toBe('VALIDATION_ERROR:changes.none');
    expect(after.startAt).toEqual(before.startAt);
    expect(after.endAt).toEqual(before.endAt);
  });
});
