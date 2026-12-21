// Review 11, probes of agent T, file "corrections" (temporary; the lead reviewer reruns and removes them): corrections
// and the automatic ones. P11-03 (C-03) a stale close with a pause still open cannot be completed; P11-05 (E-1, B-14)
// an end the next morning is accepted; P11-12 (B-09) two requests for one missing day; P11-13 (C-04) an earlier admin
// change stops the portal's request; P11-14 (B-13) the guard lets the requested value of a pending request change;
// P11-15 (B-11) a correction keeps the department of the asking moment. Each probe states the correct behaviour, so it
// fails where the defect exists, with a control next to it that passes. One `[probe]` line each. Hotel YGB.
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
import { closeStaleSessions } from '../src/modules/time/tick';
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
    employeeNumber: `R11C-${tag}-${counter}`,
    firstName,
    lastName: `Probe ${tag}`,
    email: `r11c-${newId()}@example.test`,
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

async function press(p: Person, action: ClockAction, hhmm: string, day = DAY) {
  const k = { deviceId: phone.id, unitId: phone.unitId, now: t(hhmm, day) };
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
const corrLine = (rows: Awaited<ReturnType<typeof correctionsOf>>) =>
  rows.map((c) => `${c.origin}/${c.target}/${c.state}`).join(' | ') || 'none';

beforeAll(async () => {
  functionId = (await functionValues(['Rezeption'])).Rezeption as string;
  unitId = await createUnit('YGB');
  superAdmin = await createUser();
  await assignRole(superAdmin, 'SA');
  director = await createUser();
  await assignRole(director, 'LA', unitId);
  clearGrantCache();
  await moduleLive(unitId, ['roster', 'time'], superAdmin);
  const sa = await as(superAdmin);
  const depFront = await createDepartment(sa, newId(), { code: `GCF${tag}`.toUpperCase().slice(0, 10), name: `Front ${tag}` });
  const depHouse = await createDepartment(sa, newId(), { code: `GCH${tag}`.toUpperCase().slice(0, 10), name: `Haus ${tag}` });
  front = (await setUnitDepartment(sa, unitId, depFront.id, true)).inUnit?.unitDepartmentId as string;
  house = (await setUnitDepartment(sa, unitId, depHouse.id, true)).inUnit?.unitDepartmentId as string;
  const id = newId();
  await registerKioskDevice(sa, id, { unitId, name: 'Rezeption', idleReturnSeconds: 20, displayLocale: 'de' });
  phone = { id, unitId };
});

afterAll(async () => {
  await owner.end();
  await stopSenderBoss();
  await disconnectDb();
});

describe('P11-03 (C-03): the portal’s close with a pause still open', () => {
  it.fails('P11-03 the person can complete the work end at 12:30 (or a request for the pause end exists)', async () => {
    const p = await person('Sina');
    await shift(p.employeeId, '08:00', '16:00');
    await press(p, 'WORK_START', '08:00');
    await press(p, 'PAUSE_START', '12:00');
    await closeStaleSessions(t('20:00'), [unitId]);
    const record = await current(p.employeeId);
    const rows = await correctionsOf(p.employeeId);
    const stale = rows.find((c) => c.origin === 'SYSTEM_STALE_SESSION');
    const pauseEnd = rows.find((c) => c.target === 'PAUSE_END');
    const done = await answer(
      completeCorrection(await at(p.account), stale?.id as string, {
        requestedValue: { at: t('12:30').toISOString() },
        reason: 'Pause vergessen, dann gegangen',
        version: stale?.version as number,
      }),
    );
    out(
      `P11-03 closed: end=${record.endAt?.toISOString()} autoClosed=${record.autoClosed} pause=${record.pauses.map((x) => `${x.startAt.toISOString()}-${x.endAt?.toISOString()} ${x.autoClosed}`).join(',')}; requests: ${corrLine(rows)}; complete end 12:30=${done}`,
    );
    expect(pauseEnd !== undefined || done === 'ok').toBe(true);
  });

  it('P11-03 control: without a pause the end at 15:00 completes', async () => {
    const p = await person('Sven');
    await shift(p.employeeId, '08:00', '16:00');
    await press(p, 'WORK_START', '08:00');
    await closeStaleSessions(t('20:00'), [unitId]);
    const [stale] = await correctionsOf(p.employeeId);
    const done = await answer(
      completeCorrection(await at(p.account), stale?.id as string, {
        requestedValue: { at: t('15:00').toISOString() },
        reason: 'Vergessen',
        version: stale?.version as number,
      }),
    );
    out(`P11-03 control: request ${stale?.origin}/${stale?.target}; complete end 15:00=${done}`);
    expect(done).toBe('ok');
  });
});

describe('P11-05 (E-1, B-14): a work end the next morning', () => {
  it.fails('P11-05a a request for the end at 07:00 the next morning (a slip for 17:00) is refused', async () => {
    const p = await person('Ella');
    await shift(p.employeeId, '08:00', '16:00', DAY_BEFORE);
    await worked(p, '08:00', '16:00', DAY_BEFORE);
    const record = await current(p.employeeId);
    const result = await answer(
      ask(p, { recordKey: record.recordKey, workDate: DAY_BEFORE, target: 'WORK_END', requestedValue: { at: t('07:00').toISOString() } }),
    );
    out(`P11-05a request WORK_END ${DAY} 07:00 for a record of ${DAY_BEFORE} 08:00-16:00 (23 h): ${result}`);
    expect(result).toMatch(/^VALIDATION_ERROR/);
  });

  it.fails('P11-05b the admin’s change of the end to 07:00 the next morning is refused', async () => {
    const p = await person('Emil');
    await shift(p.employeeId, '08:00', '16:00', DAY_BEFORE);
    await worked(p, '08:00', '16:00', DAY_BEFORE);
    const record = await current(p.employeeId);
    const result = await answer(
      editRecord(await at(director), record.recordKey, {
        unitId,
        changes: { endAt: t('07:00').toISOString() },
        cause: 'EMPLOYEE',
        reason: 'Ausstempeln vergessen',
        version: record.versionNo,
      }),
    );
    const after = await current(p.employeeId);
    out(`P11-05b editRecord endAt ${DAY} 07:00: ${result}; worked now ${after.workedMinutes} min`);
    expect(result).toMatch(/^VALIDATION_ERROR/);
  });

  it('P11-05 control: the end at 16:30 is accepted both ways', async () => {
    const p = await person('Erik');
    await shift(p.employeeId, '08:00', '16:00', DAY_BEFORE);
    await worked(p, '08:00', '16:00', DAY_BEFORE);
    const record = await current(p.employeeId);
    const asked = await answer(
      ask(p, {
        recordKey: record.recordKey,
        workDate: DAY_BEFORE,
        target: 'WORK_END',
        requestedValue: { at: t('16:30', DAY_BEFORE).toISOString() },
      }),
    );
    const edited = await answer(
      editRecord(await at(director), record.recordKey, {
        unitId,
        changes: { endAt: t('16:30', DAY_BEFORE).toISOString() },
        cause: 'EMPLOYEE',
        reason: 'Vergessen',
        version: record.versionNo,
      }),
    );
    out(`P11-05 control: request 16:30=${asked}; edit 16:30=${edited}`);
    expect([asked, edited]).toEqual(['ok', 'ok']);
  });
});

describe('P11-12 (B-09): two requests for one missing day', () => {
  it.fails('P11-12 the second request for the same missing day is refused as already requested', async () => {
    const p = await person('Mats');
    const day = { startAt: t('09:00', DAY_BEFORE).toISOString(), endAt: t('17:00', DAY_BEFORE).toISOString(), pauses: [] };
    const first = await answer(ask(p, { target: 'MISSING_RECORD', workDate: DAY_BEFORE, requestedValue: day }));
    const second = await answer(ask(p, { target: 'MISSING_RECORD', workDate: DAY_BEFORE, requestedValue: day }));
    const rows = await correctionsOf(p.employeeId);
    out(`P11-12 first=${first} second=${second}; rows: ${corrLine(rows)} (${new Set(rows.map((r) => r.id)).size} ids)`);
    expect(first).toBe('ok');
    expect(second).toBe('INVALID_STATE:state.already.requested');
  });

  it('P11-12 control: one entry of a record asked twice is refused as already requested', async () => {
    const p = await person('Moa');
    await shift(p.employeeId, '08:00', '16:00');
    await worked(p, '08:00', '16:00');
    const { recordKey } = await current(p.employeeId);
    const value = { at: t('16:20').toISOString() };
    const first = await answer(ask(p, { recordKey, target: 'WORK_END', requestedValue: value }));
    const second = await answer(ask(p, { recordKey, target: 'WORK_END', requestedValue: value }));
    out(`P11-12 control: first=${first} second=${second}`);
    expect([first, second]).toEqual(['ok', 'INVALID_STATE:state.already.requested']);
  });
});

describe('P11-13 (C-04): an earlier admin change while the session is open', () => {
  const run = async (name: string, changes: (pauseKey: string) => object) => {
    const p = await person(name);
    await shift(p.employeeId, '08:00', '16:00');
    await press(p, 'WORK_START', '08:00');
    await press(p, 'PAUSE_START', '10:00');
    await press(p, 'PAUSE_END', '10:15');
    const open = await current(p.employeeId);
    const edit = await editRecord(await at(director, t('11:00')), open.recordKey, {
      unitId,
      changes: changes(open.pauses[0]?.pauseKey as string),
      cause: 'TECHNICAL',
      reason: 'Gerät',
      version: open.versionNo,
    });
    await closeStaleSessions(t('20:00'), [unitId]);
    const closed = await current(p.employeeId);
    const rows = await correctionsOf(p.employeeId);
    return { edit, closed, rows };
  };

  it.fails(
    'P11-13 a change of the start and the pause (RECORD) at 11:00: the portal’s close at night still opens its request',
    async () => {
      const { edit, closed, rows } = await run('Rosa', (pauseKey) => ({
        startAt: t('07:55').toISOString(),
        pauses: [{ pauseKey, startAt: t('10:00').toISOString(), endAt: t('10:20').toISOString() }],
      }));
      out(
        `P11-13 admin change target=${edit.correction.target}; closed autoClosed=${closed.autoClosed} end=${closed.endAt?.toISOString()}; requests: ${corrLine(rows)}`,
      );
      expect(edit.correction.target).toBe('RECORD');
      expect(closed.autoClosed).toBe('STALE_SESSION');
      expect(rows.some((c) => c.origin === 'SYSTEM_STALE_SESSION')).toBe(true);
    },
  );

  it('P11-13 control: a change of the start only, the request opens', async () => {
    const { edit, closed, rows } = await run('Ruth', () => ({ startAt: t('07:55').toISOString() }));
    out(
      `P11-13 control: admin change target=${edit.correction.target}; closed autoClosed=${closed.autoClosed}; requests: ${corrLine(rows)}`,
    );
    expect(rows.some((c) => c.origin === 'SYSTEM_STALE_SESSION')).toBe(true);
  });
});

describe('P11-14 (B-13): the guard and the requested value of a pending request', () => {
  const withRequest = async (name: string, sql: string) => {
    const p = await person(name);
    await shift(p.employeeId, '08:00', '16:00');
    await worked(p, '08:00', '16:00');
    const { recordKey } = await current(p.employeeId);
    const made = await ask(p, { recordKey, target: 'WORK_END', requestedValue: { at: t('16:30').toISOString() } });
    const client = await owner.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SELECT set_config('app.scope', 'system', true)`);
      return await client.query(sql, [made.id]).then(
        (r) => `ok rows=${r.rowCount}`,
        (error: Error) => error.message,
      );
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  };

  it.fails('P11-14 an UPDATE of requested_value on a pending EMPLOYEE request is refused', async () => {
    const result = await withRequest(
      'Gil',
      `UPDATE correction_requests SET requested_value = '{"at":"2020-01-01T00:00:00.000Z"}' WHERE id = $1`,
    );
    out(`P11-14 owner UPDATE requested_value of a pending EMPLOYEE request: ${result}`);
    expect(result).toMatch(/CORRECTION_FIXED_FIELD/);
  });

  it('P11-14 control: an UPDATE of the target is refused', async () => {
    const result = await withRequest('Gus', `UPDATE correction_requests SET target = 'WORK_START' WHERE id = $1`);
    out(`P11-14 control UPDATE target: ${result}`);
    expect(result).toMatch(/CORRECTION_FIXED_FIELD/);
  });
});

describe('P11-15 (B-11): the department of a correction asked while the session was open', () => {
  it.fails('P11-15 the request asked in Front keeps the record’s department after it closes under Haus', async () => {
    const p = await person('Dana');
    const s = await shift(p.employeeId, '08:00', '16:00', DAY, { unitDepartmentId: front });
    await press(p, 'WORK_START', '08:20');
    const open = await current(p.employeeId);
    const made = await ask(
      p,
      { recordKey: open.recordKey, target: 'WORK_START', requestedValue: { at: t('08:00').toISOString() } },
      newId(),
      t('09:00'),
    );
    // The shift moves to Haus and is published again; the clock-out closes the record under Haus.
    await saveShift(await as(director), s.id, {
      unitId,
      employeeId: p.employeeId,
      shiftDate: DAY,
      startTime: '08:00',
      endTime: '16:00',
      endsNextDay: false,
      unitDepartmentId: house,
      version: s.version,
    });
    await publish(DAY);
    await press(p, 'WORK_END', '16:00');
    const closed = await current(p.employeeId);
    const row = await system((tx) => tx.correctionRequest.findUniqueOrThrow({ where: { id: made.id } }));
    const dep = (id: string | null) => (id === front ? 'Front' : id === house ? 'Haus' : String(id));
    out(
      `P11-15 open record dep=${dep(open.unitDepartmentId)}; closed dep=${dep(closed.unitDepartmentId)}; request dep=${dep(row.unitDepartmentId)} state=${row.state}`,
    );
    expect(dep(closed.unitDepartmentId)).toBe('Haus');
    expect(row.unitDepartmentId).toBe(closed.unitDepartmentId);
  });

  it('P11-15 control: the shift stays in Front, the request and the closed record share Front', async () => {
    const p = await person('Dirk');
    await shift(p.employeeId, '08:00', '16:00', DAY, { unitDepartmentId: front });
    await press(p, 'WORK_START', '08:20');
    const open = await current(p.employeeId);
    const made = await ask(
      p,
      { recordKey: open.recordKey, target: 'WORK_START', requestedValue: { at: t('08:00').toISOString() } },
      newId(),
      t('09:00'),
    );
    await press(p, 'WORK_END', '16:00');
    const closed = await current(p.employeeId);
    const row = await system((tx) => tx.correctionRequest.findUniqueOrThrow({ where: { id: made.id } }));
    out(
      `P11-15 control: closed dep same as request dep=${row.unitDepartmentId === closed.unitDepartmentId} (front=${closed.unitDepartmentId === front})`,
    );
    expect(row.unitDepartmentId).toBe(closed.unitDepartmentId);
  });
});
