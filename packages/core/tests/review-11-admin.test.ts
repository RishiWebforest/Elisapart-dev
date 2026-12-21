// Review 11, probes of agent T, file "admin" (temporary; the lead reviewer reruns and removes them): the admin's change
// of a record (editRecord). P11-07 (B-03) a change with nothing in it; P11-08 (B-04) presses with seconds against the
// day sheet's whole minutes; P11-09 (E-3, B-07) the same missing day sent twice; P11-10 (B-05) an end before the open
// pause; P11-11 (B-06) removing an open session leaves the person's status. Each probe states the correct behaviour,
// so it fails where the defect exists, with a control next to it that passes. One `[probe]` line each. Hotel YGC.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  AppError,
  assignPin,
  buildAuthContext,
  clearGrantCache,
  clock,
  createDepartment,
  createEmployee,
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
  setStatus,
  setUnitDepartment,
  type ClockAction,
  type CorrectionInput,
} from '../src';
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

/** A Wednesday some weeks ahead, and the day before. */
const DAY = (() => {
  const d = new Date(`${dayFromToday(49)}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7) + 2);
  return d.toISOString().slice(0, 10);
})();
const plus = (day: string, days: number) => new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const DAY_BEFORE = plus(DAY, -1);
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
    employeeNumber: `R11A-${tag}-${counter}`,
    firstName,
    lastName: `Probe ${tag}`,
    email: `r11a-${newId()}@example.test`,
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

async function publish(day: string) {
  const ctx = await as(director);
  const weeks = await system((tx) => tx.rosterWeek.findMany({ where: { unitId, weekStart: weekStart(day) } }));
  await publishWeeks(ctx, newId(), { unitId, weeks: weeks.map((w) => ({ weekId: w.id, version: w.version })) });
}

async function shift(employeeId: string, start: string, end: string, day = DAY, more: { unitDepartmentId?: string } = {}) {
  const ctx = await as(director);
  const id = newId();
  const saved = await saveShift(ctx, id, {
    unitId,
    employeeId,
    shiftDate: day,
    startTime: start,
    endTime: end,
    endsNextDay: false,
    ...more,
  });
  await publish(day);
  return { id, version: saved.shift.version };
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

const ask = (p: Person, input: Partial<CorrectionInput> & Pick<CorrectionInput, 'target'>, id = newId(), now = EVENING) =>
  at(p.account, now).then((ctx) =>
    requestCorrection(ctx, id, { unitId, workDate: DAY, requestedValue: {}, reason: 'Vergessen', ...input } as CorrectionInput),
  );

const correctionsOf = (employeeId: string) =>
  system((tx) => tx.correctionRequest.findMany({ where: { employeeId }, orderBy: { createdAt: 'asc' } }));

beforeAll(async () => {
  functionId = (await functionValues(['Rezeption'])).Rezeption as string;
  unitId = await createUnit('YGC');
  superAdmin = await createUser();
  await assignRole(superAdmin, 'SA');
  director = await createUser();
  await assignRole(director, 'LA', unitId);
  clearGrantCache();
  await moduleLive(unitId, ['roster', 'time'], superAdmin);
  const sa = await as(superAdmin);
  const depFront = await createDepartment(sa, newId(), { code: `GAF${tag}`.toUpperCase().slice(0, 10), name: `Front ${tag}` });
  const depHouse = await createDepartment(sa, newId(), { code: `GAH${tag}`.toUpperCase().slice(0, 10), name: `Haus ${tag}` });
  front = (await setUnitDepartment(sa, unitId, depFront.id, true)).inUnit?.unitDepartmentId as string;
  await setUnitDepartment(sa, unitId, depHouse.id, true);
  const id = newId();
  await registerKioskDevice(sa, id, { unitId, name: 'Rezeption', idleReturnSeconds: 20, displayLocale: 'de' });
  phone = { id, unitId };
});

afterAll(async () => {
  await owner.end();
  await stopSenderBoss();
  await disconnectDb();
});

const factsOf = (employeeId: string) =>
  system((tx) => tx.timeMaxSignal.findMany({ where: { employeeId }, orderBy: [{ emittedAt: 'asc' }, { signalType: 'asc' }] }));
const versionsOf = (recordKey: string) => system((tx) => tx.timeRecord.count({ where: { recordKey } }));
const at0 = (hhmm: string, seconds: number) => new Date(t(hhmm).getTime() + seconds * 1000);

describe('P11-07 (B-03): an admin change with nothing in it', () => {
  it.fails('P11-07 changes {} with cause EMPLOYEE is refused (no version, no correction, no MAX fact)', async () => {
    const p = await person('Kai');
    await shift(p.employeeId, '08:00', '16:00');
    await worked(p, '08:00', '16:00');
    const record = await current(p.employeeId);
    const before = await versionsOf(record.recordKey);
    const result = await editRecord(await at(director), record.recordKey, {
      unitId,
      changes: {},
      cause: 'EMPLOYEE',
      reason: 'Nichts',
      version: record.versionNo,
    }).then(
      (r) => `ok target=${r.correction.target} ordinal=${r.correction.employeeCausedOrdinal}`,
      (error: unknown) => code(error),
    );
    const facts = await factsOf(p.employeeId);
    out(
      `P11-07 changes {}: ${result}; versions ${before} -> ${await versionsOf(record.recordKey)}; corrections ${(await correctionsOf(p.employeeId)).length}; facts ${facts.map((f) => f.signalType).join(',') || 'none'}`,
    );
    expect(result).toMatch(/^VALIDATION_ERROR/);
  });

  it('P11-07 control: endAt 16:30 is filed as WORK_END', async () => {
    const p = await person('Kim');
    await shift(p.employeeId, '08:00', '16:00');
    await worked(p, '08:00', '16:00');
    const record = await current(p.employeeId);
    const edited = await editRecord(await at(director), record.recordKey, {
      unitId,
      changes: { endAt: t('16:30').toISOString() },
      cause: 'EMPLOYEE',
      reason: 'Vergessen',
      version: record.versionNo,
    });
    out(`P11-07 control: target=${edited.correction.target}`);
    expect(edited.correction.target).toBe('WORK_END');
  });
});

describe('P11-08 (B-04): presses with seconds, the day sheet in whole minutes', () => {
  const addPause = async (name: string, start: Date, end: Date) => {
    const p = await person(name);
    await shift(p.employeeId, '09:00', '17:00');
    await press(p, 'WORK_START', start);
    await press(p, 'WORK_END', end);
    const before = await current(p.employeeId);
    // What the day sheet sends: the start and end as HH:mm on the day, the pauses, and one new pause.
    const minute = (d: Date) => new Date(Math.floor(d.getTime() / 60_000) * 60_000);
    const edited = await editRecord(await at(director), before.recordKey, {
      unitId,
      changes: {
        startAt: minute(before.startAt).toISOString(),
        endAt: minute(before.endAt as Date).toISOString(),
        pauses: [{ startAt: t('12:00').toISOString(), endAt: t('12:30').toISOString() }],
      },
      cause: 'ADMIN',
      reason: 'Pause nachgetragen',
      version: before.versionNo,
    });
    const after = await current(p.employeeId);
    return { before, edited, after };
  };

  it.fails(
    'P11-08 clocked 08:57:50-17:03:10, a pause added on the day sheet: ADD_PAUSE, the sources stay, worked = before - 30',
    async () => {
      const { before, edited, after } = await addPause('Lou', at0('08:57', 50), at0('17:03', 10));
      out(
        `P11-08 before: ${before.startAt.toISOString()}-${before.endAt?.toISOString()} src=${before.startSource}/${before.endSource} worked=${before.workedMinutes}; target=${edited.correction.target}; after: ${after.startAt.toISOString()}-${after.endAt?.toISOString()} src=${after.startSource}/${after.endSource} worked=${after.workedMinutes}`,
      );
      expect(edited.correction.target).toBe('ADD_PAUSE');
      expect(after.startSource).toBe(before.startSource);
      expect(after.endSource).toBe(before.endSource);
      expect(after.workedMinutes).toBe((before.workedMinutes as number) - 30);
    },
  );

  it('P11-08 control: clocked at whole minutes, the same change is ADD_PAUSE', async () => {
    const { before, edited, after } = await addPause('Lea', t('08:57'), t('17:03'));
    out(
      `P11-08 control: target=${edited.correction.target}; src=${after.startSource}/${after.endSource}; worked ${before.workedMinutes} -> ${after.workedMinutes}`,
    );
    expect(edited.correction.target).toBe('ADD_PAUSE');
    expect(after.workedMinutes).toBe((before.workedMinutes as number) - 30);
  });
});

describe('P11-09 (E-3, B-07): the same missing day sent twice', () => {
  it.fails('P11-09 editRecord twice with the same new key, one after the other: the second answers the same correction', async () => {
    const p = await person('Ivo');
    const key = newId();
    const input = {
      unitId,
      employeeId: p.employeeId,
      workDate: DAY_BEFORE,
      changes: { startAt: t('09:00', DAY_BEFORE).toISOString(), endAt: t('15:00', DAY_BEFORE).toISOString() },
      cause: 'ADMIN' as const,
      reason: 'Nachgetragen',
    };
    const first = await editRecord(await at(director), key, input);
    const second = await editRecord(await at(director), key, input).then(
      (r) => (r.correction.id === first.correction.id ? 'ok same correction' : `ok another correction ${r.correction.target}`),
      (error: unknown) => code(error),
    );
    out(`P11-09 first=ok ${first.correction.target}; second=${second}; versions=${await versionsOf(key)}`);
    expect(second).toBe('ok same correction');
  });

  it('P11-09 control: requestCorrection with the same id twice answers the same request', async () => {
    const p = await person('Ina');
    const id = newId();
    const value = { startAt: t('09:00', DAY_BEFORE).toISOString(), endAt: t('15:00', DAY_BEFORE).toISOString(), pauses: [] };
    const first = await ask(p, { target: 'MISSING_RECORD', workDate: DAY_BEFORE, requestedValue: value }, id);
    const second = await answer(ask(p, { target: 'MISSING_RECORD', workDate: DAY_BEFORE, requestedValue: value }, id));
    out(`P11-09 control: first=${first.id === id} second=${second}`);
    expect(second).toBe('ok');
  });
});

describe('P11-10 (B-05): an end before the open pause', () => {
  const endOpen = async (name: string, end: string) => {
    const p = await person(name);
    await shift(p.employeeId, '08:00', '16:00');
    await press(p, 'WORK_START', '08:00');
    await press(p, 'PAUSE_START', '14:30');
    const open = await current(p.employeeId);
    const result = await answer(
      editRecord(await at(director), open.recordKey, {
        unitId,
        changes: { endAt: t(end).toISOString() },
        cause: 'EMPLOYEE',
        reason: 'Ausstempeln vergessen',
        version: open.versionNo,
      }),
    );
    return { p, result };
  };

  it.fails('P11-10 WORK_START 08:00, PAUSE_START 14:30, the admin ends it at 14:00: VALIDATION_ERROR pause.outside', async () => {
    const { result } = await endOpen('Olaf', '14:00');
    out(`P11-10 end 14:00 before the open pause at 14:30: ${result}`);
    expect(result).toBe('VALIDATION_ERROR:pause.outside');
  });

  it('P11-10 control: ended at 15:00, the pause closes at 15:00', async () => {
    const { p, result } = await endOpen('Olga', '15:00');
    const after = await current(p.employeeId);
    out(`P11-10 control: ${result}; pause end=${after.pauses[0]?.endAt?.toISOString()}`);
    expect(result).toBe('ok');
    expect(after.pauses[0]?.endAt).toEqual(t('15:00'));
  });
});

describe('P11-11 (B-06): removing an open session', () => {
  it.fails('P11-11 the admin removes an open session: the person’s open status ends', async () => {
    const p = await person('Uwe');
    await shift(p.employeeId, '08:00', '16:00');
    await press(p, 'WORK_START', '08:00');
    await setStatus(await at(p.account, t('09:00')), newId(), { unitId, kind: 'OUT_OF_HOUSE', note: 'Metro' });
    const open = await current(p.employeeId);
    const result = await answer(
      editRecord(await at(director, t('10:00')), open.recordKey, {
        unitId,
        changes: { remove: true },
        cause: 'ADMIN',
        reason: 'Falsche Person',
        version: open.versionNo,
      }),
    );
    const status = await system((tx) => tx.presenceStatusEntry.findFirstOrThrow({ where: { employeeId: p.employeeId } }));
    const again = await answer(press(p, 'WORK_START', '10:05'));
    out(
      `P11-11 remove open session=${result}; status ${status.kind} endedAt=${status.endedAt?.toISOString() ?? 'null'} endReason=${status.endReason ?? 'null'}; clock-in again 10:05=${again}`,
    );
    expect(result).toBe('ok');
    expect(status.endedAt).not.toBeNull();
  });

  it('P11-11 control: the admin ends an open session, the status ends', async () => {
    const p = await person('Ute');
    await shift(p.employeeId, '08:00', '16:00');
    await press(p, 'WORK_START', '08:00');
    await setStatus(await at(p.account, t('09:00')), newId(), { unitId, kind: 'OUT_OF_HOUSE', note: 'Metro' });
    const open = await current(p.employeeId);
    await editRecord(await at(director, t('10:00')), open.recordKey, {
      unitId,
      changes: { endAt: t('09:30').toISOString() },
      cause: 'ADMIN',
      reason: 'Gegangen',
      version: open.versionNo,
    });
    const status = await system((tx) => tx.presenceStatusEntry.findFirstOrThrow({ where: { employeeId: p.employeeId } }));
    out(`P11-11 control: status endedAt=${status.endedAt?.toISOString() ?? 'null'} endReason=${status.endReason ?? 'null'}`);
    expect(status.endedAt).not.toBeNull();
  });
});
