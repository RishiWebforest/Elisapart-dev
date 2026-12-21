// Review 10 probes (`docs/reviews/2026-12-18-review-10-probes/`), entered as tests by the fix round's part 0 (review 10 decision 11).
// A probe that shows a defect is marked `it.fails` until its fix; a fix removes the mark.
// Review 10, probes of agent T, file "tick" (temporary; the lead reviewer reruns and removes them), from reader E: the
// minute job's closing of forgotten sessions (tick.ts), a press against a phone revoke, a deactivation against the own
// phone and the admin's status, the look-back of the open sessions, and the same press id twice at the same moment.
// Each probe states the correct behaviour, so it fails where the defect exists, with a control next to it that passes;
// a "shows" probe asserts today's behaviour; P10-SP2 is a coverage check meant to pass. One `[probe]` line each.
// Hotels YDA (P10-TI), YDB (P10-TI's control, P10-OL), YDC (P10-RV, P10-DO, P10-SP2), YDD (P10-SS).
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  AppError,
  assignPin,
  buildAuthContext,
  clearGrantCache,
  clock,
  clockOwn,
  createDepartment,
  createEmployee,
  deactivateNow,
  disconnectDb,
  getEmployee,
  identify,
  linkAccount,
  newId,
  publishWeeks,
  registerKioskDevice,
  runLifecycleTick,
  setModuleRowStage,
  saveShift,
  setStatus,
  setStatusFor,
  setUnitDepartment,
  type ClockAction,
  type KioskContext,
} from '../src';
import { berlinDayTime } from '../src/platform/dates';
import { stopSenderBoss } from '../src/platform/jobs';
import { closeStaleSessions } from '../src/modules/time/tick';
import { ownerPool } from '../src/testing';
import { holdLine, holdThen } from '../src/testing/hold';
import { assignRole, createUnit, createUser, dayFromToday, functionValues, moduleLive, system } from './helpers';

const out = (line: string) => {
  if (process.env.PROBE_LOG) process.stderr.write(`[probe] ${line}\n`);
};
const code = (error: unknown) => {
  if (error instanceof AppError) {
    const details = error.details?.map((d) => `${d.field}.${d.code}`).join(',');
    return error.code === 'VALIDATION_ERROR' && details ? `${error.code}:${details}` : error.code;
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
const tag = Date.now().toString(36).slice(-5);
const as = (userId: string) => buildAuthContext(userId);
const at = async (userId: string, now: Date) => ({ ...(await as(userId)), now });
const owner = ownerPool();
const LOCK_EMPLOYEE = 'SELECT 1 FROM employees WHERE id = $1 FOR NO KEY UPDATE';

interface Hotel {
  id: string;
  front: string;
  phone: { id: string; unitId: string };
  director: string;
}
let superAdmin: string;
let functionId: string;
let department: string;
const hotels: Record<'A' | 'B' | 'C' | 'D', Hotel> = {} as never;
let counter = 0;

/** A Monday some weeks ahead; the week every case runs in. */
const monday = (() => {
  const day = new Date(`${dayFromToday(42)}T00:00:00Z`);
  day.setUTCDate(day.getUTCDate() - ((day.getUTCDay() + 6) % 7));
  return day.toISOString().slice(0, 10);
})();
const plus = (day: string, days: number) => new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const TUE = plus(monday, 1);
const WED = plus(monday, 2);
const time = (day: string, hhmm: string, seconds = 0) => new Date(berlinDayTime(day, hhmm).getTime() + seconds * 1000);
const DAY = 86_400_000;

const kiosk = (now: Date, phone: { id: string; unitId: string }): KioskContext => ({ deviceId: phone.id, unitId: phone.unitId, now });

async function newPhone(unitId: string, name: string) {
  const id = newId();
  await registerKioskDevice(await as(superAdmin), id, { unitId, name, idleReturnSeconds: 20, displayLocale: 'de' });
  return { id, unitId };
}

async function makeHotel(code: string): Promise<Hotel> {
  const id = await createUnit(code);
  const director = await createUser();
  await assignRole(director, 'LA', id);
  clearGrantCache();
  const front = (await setUnitDepartment(await as(superAdmin), id, department, true)).inUnit?.unitDepartmentId as string;
  await moduleLive(id, ['roster', 'time'], superAdmin);
  return { id, front, phone: await newPhone(id, 'Rezeption'), director };
}

interface Person {
  employeeId: string;
  pin: string;
  account: string;
}

/** A person of a hotel with a PIN and an account of their own. */
async function person(firstName: string, hotel: Hotel): Promise<Person> {
  counter += 1;
  const sa = await as(superAdmin);
  const employee = await createEmployee(sa, newId(), {
    employeeNumber: `ZR10T-${tag}-${counter}`,
    firstName,
    lastName: `Takt ${tag}`,
    email: `zr10t-${newId()}@example.test`,
    phone: '+49 331 555 1012',
    entryDate: dayFromToday(-100),
    unitId: hotel.id,
    unitDepartmentId: hotel.front,
    functionValueId: functionId,
  });
  const { pin } = await assignPin(sa, employee.id);
  const account = await createUser();
  await assignRole(account, 'EMP', hotel.id);
  await linkAccount(sa, employee.id, { version: (await getEmployee(sa, employee.id)).version, userId: account });
  clearGrantCache();
  return { employeeId: employee.id, pin, account };
}

async function publishShifts(hotel: Hotel, employeeId: string, shifts: { day: string; start: string; end: string }[]) {
  const ctx = await as(hotel.director);
  for (const s of shifts)
    await saveShift(ctx, newId(), {
      unitId: hotel.id,
      employeeId,
      shiftDate: s.day,
      startTime: s.start,
      endTime: s.end,
      endsNextDay: false,
      isHomeOffice: false,
      unitDepartmentId: null,
    });
  const weeks = await system((tx) => tx.rosterWeek.findMany({ where: { unitId: hotel.id, weekStart: new Date(`${monday}T00:00:00Z`) } }));
  await publishWeeks(await as(hotel.director), newId(), {
    unitId: hotel.id,
    weeks: weeks.map((w) => ({ weekId: w.id, version: w.version })),
  });
}

async function press(p: Person, action: ClockAction, now: Date, hotel: Hotel) {
  const seen = await identify(kiosk(now, hotel.phone), p.pin);
  return clock(kiosk(now, hotel.phone), newId(), { ticket: seen.ticket, action });
}

/** The current version of each of the person's records, oldest first. */
async function currentRecords(employeeId: string) {
  const rows = await system((tx) => tx.timeRecord.findMany({ where: { employeeId }, orderBy: [{ startAt: 'asc' }, { versionNo: 'asc' }] }));
  const last = new Map<string, (typeof rows)[number]>();
  for (const row of rows) last.set(row.recordKey, row);
  return [...last.values()];
}
const lastRecord = async (employeeId: string) => (await currentRecords(employeeId)).at(-1);
const describeRecord = (r: Awaited<ReturnType<typeof lastRecord>>) =>
  r ? `end=${r.endAt ? r.endAt.toISOString() : 'open'} autoClosed=${r.autoClosed}` : 'no record';
const clockEvents = (where: { employeeId?: string; clientEventId?: string }) => system((tx) => tx.clockEvent.count({ where }));

beforeAll(async () => {
  functionId = (await functionValues(['Rezeption'])).Rezeption as string;
  superAdmin = await createUser();
  await assignRole(superAdmin, 'SA');
  clearGrantCache();
  department = (await createDepartment(await as(superAdmin), newId(), { code: `ZT${tag}`.toUpperCase().slice(0, 10), name: `Takt ${tag}` }))
    .id;
  hotels.A = await makeHotel('YDA');
  hotels.B = await makeHotel('YDB');
  hotels.C = await makeHotel('YDC');
  hotels.D = await makeHotel('YDD');
  clearGrantCache();
});
beforeEach(() => clearGrantCache());
afterAll(async () => {
  await owner.end();
  await stopSenderBoss();
  await disconnectDb();
});

// ── P10-TI ───────────────────────────────────────────────────────────────

describe("P10-TI one person whose closing fails does not stop the minute job's closing of the others", () => {
  it('P10-TI closeStaleSessions resolves and closes Y although closing X fails', async () => {
    const A = hotels.A;
    const x = await person('Xaver', A);
    const y = await person('Yvonne', A);
    await press(x, 'WORK_START', time(TUE, '06:00'), A);
    await press(y, 'WORK_START', time(TUE, '06:05'), A);
    // The database refuses to close X's record: a real failure for one person of the batch.
    await owner.query(`
      CREATE FUNCTION zzr10_ti_block() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.employee_id = '${x.employeeId}'::uuid AND NEW.end_at IS NOT NULL THEN RAISE EXCEPTION 'zzr10: this record cannot be closed'; END IF;
        RETURN NEW;
      END $$;
      CREATE TRIGGER zzr10_ti_block BEFORE INSERT ON time_records FOR EACH ROW EXECUTE FUNCTION zzr10_ti_block();`);
    let run: string;
    try {
      run = await closeStaleSessions(time(WED, '00:00'), [A.id]).then((r) => `ok ${JSON.stringify(r)}`, code);
    } finally {
      await owner.query(`DROP TRIGGER zzr10_ti_block ON time_records; DROP FUNCTION zzr10_ti_block();`);
    }
    const yLast = await lastRecord(y.employeeId);
    out(
      `P10-TI closeStaleSessions at Wed 00:00 = ${run} | X: ${describeRecord(await lastRecord(x.employeeId))} | Y: ${describeRecord(yLast)}`,
    );
    expect(run.startsWith('ok')).toBe(true);
    expect(yLast?.endAt).not.toBeNull();
    expect(yLast?.autoClosed).toBe('STALE_SESSION');
  });

  it('control: without the trigger both are closed', async () => {
    const B = hotels.B;
    const z = await person('Zora', B);
    const w = await person('Willi', B);
    await press(z, 'WORK_START', time(TUE, '06:00'), B);
    await press(w, 'WORK_START', time(TUE, '06:05'), B);
    const run = await closeStaleSessions(time(WED, '00:00'), [B.id]);
    const records = [await lastRecord(z.employeeId), await lastRecord(w.employeeId)];
    out(`P10-TI control closeStaleSessions=${JSON.stringify(run)} | ${records.map(describeRecord).join(' | ')}`);
    expect(run.sessionsClosed).toBe(2);
    expect(records.map((r) => r?.autoClosed)).toEqual(['STALE_SESSION', 'STALE_SESSION']);
  });
});

// ── P10-OL ───────────────────────────────────────────────────────────────

describe('P10-OL a session older than the 31-day look-back', () => {
  it('P10-OL is closed by the minute job (started 32 days ago)', async () => {
    const B = hotels.B;
    const p = await person('Olaf', B);
    const start = new Date(Date.now() - 32 * DAY);
    await press(p, 'WORK_START', start, B);
    const now = new Date();
    const run = await closeStaleSessions(now, [B.id]);
    const last = await lastRecord(p.employeeId);
    // The session still blocks the next clock-in at reception.
    const next = await answer(press(p, 'WORK_START', now, B));
    out(
      `P10-OL started ${start.toISOString()} | closeStaleSessions(now)=${JSON.stringify(run)} | record ${describeRecord(last)} | WORK_START now=${next}`,
    );
    expect(run.sessionsClosed).toBe(1);
    expect(last?.autoClosed).toBe('STALE_SESSION');
  });

  it('control: a session started 2 days ago is closed', async () => {
    const B = hotels.B;
    const p = await person('Olga', B);
    await press(p, 'WORK_START', new Date(Date.now() - 2 * DAY), B);
    const run = await closeStaleSessions(new Date(), [B.id]);
    const last = await lastRecord(p.employeeId);
    out(`P10-OL control closeStaleSessions(now)=${JSON.stringify(run)} | record ${describeRecord(last)}`);
    expect(run.sessionsClosed).toBeGreaterThanOrEqual(1);
    expect(last?.autoClosed).toBe('STALE_SESSION');
  });
});

// ── P10-RV ───────────────────────────────────────────────────────────────

describe('P10-RV a press racing a phone revoke', () => {
  const REVOKE = "UPDATE kiosk_devices SET status = 'REVOKED', revoked_at = now() WHERE id = $1";
  const LOCK_PHONE = 'SELECT 1 FROM kiosk_devices WHERE id = $1 FOR UPDATE';

  it('P10-RV the press that waited on the revoke is refused (DEVICE_NOT_REGISTERED) and writes no clock event', async () => {
    const C = hotels.C;
    const phone = await newPhone(C.id, 'RV');
    const p = await person('Rudi', C);
    const now = time(WED, '08:00');
    const seen = await identify(kiosk(now, phone), p.pin);
    const held = await holdThen(
      [LOCK_PHONE, [phone.id]],
      () => clock(kiosk(now, phone), newId(), { ticket: seen.ticket, action: 'WORK_START' }),
      [REVOKE, [phone.id]],
      1,
    );
    const events = await clockEvents({ employeeId: p.employeeId });
    const status = await system(
      (tx) => tx.$queryRaw<{ status: string }[]>`SELECT status::text FROM kiosk_devices WHERE id = ${phone.id}::uuid`,
    );
    out(`P10-RV ${holdLine(held)} | phone now ${status[0]?.status} | clock events written=${events}`);
    expect(held.waited, holdLine(held)).toBe(true);
    expect(held.second).toMatch(/^ok/);
    expect(held.call).toBe('DEVICE_NOT_REGISTERED');
    expect(events).toBe(0);
  });

  it('control: without the revoke the press waits and is written', async () => {
    const C = hotels.C;
    const phone = await newPhone(C.id, 'RV control');
    const p = await person('Ruth', C);
    const now = time(WED, '08:00');
    const seen = await identify(kiosk(now, phone), p.pin);
    const held = await holdThen(
      [LOCK_PHONE, [phone.id]],
      () => clock(kiosk(now, phone), newId(), { ticket: seen.ticket, action: 'WORK_START' }),
      null,
      1,
    );
    out(`P10-RV control ${holdLine(held)} | clock events written=${await clockEvents({ employeeId: p.employeeId })}`);
    expect(held.waited, holdLine(held)).toBe(true);
    expect(held.call).toBe('ok');
  });
});

// ── P10-DO ───────────────────────────────────────────────────────────────

describe('P10-DO a deactivated person and the status and own-phone writers', () => {
  it('P10-DO setStatusFor refuses a status for a person deactivated while in service', async () => {
    const C = hotels.C;
    const p = await person('Doro', C);
    await press(p, 'WORK_START', time(WED, '08:00'), C);
    const sa = await as(superAdmin);
    await deactivateNow(sa, p.employeeId, { version: (await getEmployee(sa, p.employeeId)).version, reason: 'Review 10 probe' });
    const lifecycle = (
      await system((tx) => tx.employee.findUniqueOrThrow({ where: { id: p.employeeId }, select: { lifecycleStatus: true } }))
    ).lifecycleStatus;
    const result = await answer(
      setStatusFor(await at(C.director, time(WED, '09:00')), newId(), { employeeId: p.employeeId, unitId: C.id, kind: 'OUT_OF_HOUSE' }),
    );
    const ownCtx = await answer(as(p.account));
    out(
      `P10-DO person ${lifecycle}, session still open=${(await lastRecord(p.employeeId))?.endAt === null} | setStatusFor=${result} | the person's own context=${ownCtx}`,
    );
    expect(lifecycle).toBe('DEACTIVATED');
    expect(result).not.toBe('ok');
  });

  it('P10-DO race: clockOwn PAUSE_START that waited on the person while they were deactivated is refused', async () => {
    const C = hotels.C;
    const p = await person('Dieter', C);
    await press(p, 'WORK_START', time(WED, '08:00'), C);
    const ctx = await at(p.account, time(WED, '10:00'));
    const held = await holdThen(
      [LOCK_EMPLOYEE, [p.employeeId]],
      () => clockOwn(ctx, newId(), { unitId: C.id, action: 'PAUSE_START' }),
      ["UPDATE employees SET lifecycle_status = 'DEACTIVATED', deactivated_at = now() WHERE id = $1", [p.employeeId]],
      1,
    );
    out(`P10-DO race ${holdLine(held)}`);
    expect(held.waited, holdLine(held)).toBe(true);
    expect(held.second).toMatch(/^ok/);
    expect(held.call).not.toBe('ok');
  });

  it('control: the same calls without the deactivation answer ok', async () => {
    const C = hotels.C;
    const p = await person('Dana', C);
    await press(p, 'WORK_START', time(WED, '08:00'), C);
    const status = await answer(
      setStatusFor(await at(C.director, time(WED, '09:00')), newId(), { employeeId: p.employeeId, unitId: C.id, kind: 'OUT_OF_HOUSE' }),
    );
    const ctx = await at(p.account, time(WED, '10:00'));
    const held = await holdThen(
      [LOCK_EMPLOYEE, [p.employeeId]],
      () => clockOwn(ctx, newId(), { unitId: C.id, action: 'PAUSE_START' }),
      null,
      1,
    );
    const ownStatus = await answer(setStatus(await at(p.account, time(WED, '10:05')), newId(), { unitId: C.id, kind: 'OUT_OF_HOUSE' }));
    out(`P10-DO control setStatusFor=${status} | clockOwn race ${holdLine(held)} | setStatus=${ownStatus}`);
    expect(status).toBe('ok');
    expect(held.waited, holdLine(held)).toBe(true);
    expect(held.call).toBe('ok');
    expect(ownStatus).toBe('ok');
  });
});

// ── P10-SP2 (check, meant to pass) ───────────────────────────────────────

describe('P10-SP2 check: the same press id twice at the same moment is one press', () => {
  it('P10-SP2 check (reception phone): both answer ok, equal, one clock event', async () => {
    const C = hotels.C;
    const p = await person('Siggi', C);
    const now = time(WED, '08:00');
    const seen = await identify(kiosk(now, C.phone), p.pin);
    const id = newId();
    const body = { ticket: seen.ticket, action: 'WORK_START' as const };
    const results: unknown[] = [];
    const held = await holdThen(
      [LOCK_EMPLOYEE, [p.employeeId]],
      () => Promise.all([clock(kiosk(now, C.phone), id, body), clock(kiosk(now, C.phone), id, body)]).then((both) => results.push(...both)),
      null,
      2,
    );
    const events = await clockEvents({ clientEventId: id });
    out(
      `P10-SP2 check clock ${holdLine(held)} | answers equal=${JSON.stringify(results[0]) === JSON.stringify(results[1])} | clock events=${events}`,
    );
    expect(held.waited, holdLine(held)).toBe(true);
    expect(held.call).toBe('ok');
    expect(results).toHaveLength(2);
    expect(results[0]).toEqual(results[1]);
    expect(events).toBe(1);
  });

  it('P10-SP2 check (own phone): both answer ok, equal, one clock event', async () => {
    const C = hotels.C;
    const p = await person('Sina', C);
    await press(p, 'WORK_START', time(WED, '08:00'), C);
    const ctx = await at(p.account, time(WED, '10:00'));
    const id = newId();
    const results: unknown[] = [];
    const held = await holdThen(
      [LOCK_EMPLOYEE, [p.employeeId]],
      () =>
        Promise.all([
          clockOwn(ctx, id, { unitId: C.id, action: 'PAUSE_START' }),
          clockOwn(ctx, id, { unitId: C.id, action: 'PAUSE_START' }),
        ]).then((both) => results.push(...both)),
      null,
      2,
    );
    const events = await clockEvents({ clientEventId: id });
    out(
      `P10-SP2 check clockOwn ${holdLine(held)} | answers equal=${JSON.stringify(results[0]) === JSON.stringify(results[1])} | clock events=${events}`,
    );
    expect(held.waited, holdLine(held)).toBe(true);
    expect(held.call).toBe('ok');
    expect(results[0]).toEqual(results[1]);
    expect(events).toBe(1);
  });
});

// ── P10-SS ───────────────────────────────────────────────────────────────

describe('P10-SS shows: a forgotten clock-out is closed only maxOpenHours after the start', () => {
  it('P10-SS shifts 07:00-11:00 and 17:00-21:00, clocked in at 07:00, never out: by 16:55 the portal closed it at 11:00 (decision 6, D-2)', async () => {
    const D = hotels.D;
    const p = await person('Svea', D);
    await publishShifts(D, p.employeeId, [
      { day: TUE, start: '07:00', end: '11:00' },
      { day: TUE, start: '17:00', end: '21:00' },
    ]);
    await press(p, 'WORK_START', time(TUE, '07:00'), D);
    const run = await closeStaleSessions(time(TUE, '16:55'), [D.id]);
    const closedRecord = await lastRecord(p.employeeId);
    const second = await answer(press(p, 'WORK_START', time(TUE, '16:55'), D));
    out(`P10-SS closeStaleSessions(Tue 16:55)=${JSON.stringify(run)} -> ${describeRecord(closedRecord)} | WORK_START at 16:55=${second}`);
    expect(run.sessionsClosed).toBe(1);
    expect(closedRecord).toMatchObject({ endAt: time(TUE, '11:00'), autoClosed: 'STALE_SESSION' });
    expect(second).toBe('ok');
  });

  it('a clock-out by hand later than the planned end plus 30 + 120 minutes is marked LATE_CLOCK_OUT; up to then not (D-2)', async () => {
    const D = hotels.D;
    const onTime = await person('Olaf', D);
    const late = await person('Lotte', D);
    for (const q of [onTime, late]) {
      await publishShifts(D, q.employeeId, [{ day: WED, start: '07:00', end: '11:00' }]);
      await press(q, 'WORK_START', time(WED, '07:00'), D);
    }
    await press(onTime, 'WORK_END', time(WED, '13:30'), D);
    await press(late, 'WORK_END', time(WED, '13:31'), D);
    expect((await lastRecord(onTime.employeeId))?.autoClosed).toBe('NONE');
    expect((await lastRecord(late.employeeId))?.autoClosed).toBe('LATE_CLOCK_OUT');
  });
});

// ── Fix round, part 3 (review 10 F-04, F-09; D-3) ────────────────────────

describe('fix round part 3: the leaver and the switched-off hotel', () => {
  const lifecycleOf = async (employeeId: string) =>
    (await system((tx) => tx.employee.findUniqueOrThrow({ where: { id: employeeId }, select: { lifecycleStatus: true } }))).lifecycleStatus;

  it('the hourly job waits while a published shift of the leaver runs, then deactivates and closes the open session', async () => {
    const D = hotels.D;
    const p = await person('Lena', D);
    await publishShifts(D, p.employeeId, [{ day: WED, start: '10:00', end: '18:00' }]);
    await press(p, 'WORK_START', time(WED, '09:58'), D);
    // The exit lies the deactivation delay (14 days) before Wednesday, so the job is due that day.
    await system((tx) =>
      tx.employee.update({
        where: { id: p.employeeId },
        data: { lifecycleStatus: 'EXIT_SCHEDULED', exitDate: new Date(`${plus(WED, -14)}T00:00:00Z`) },
      }),
    );
    await runLifecycleTick(time(WED, '12:00'), { only: [p.employeeId] });
    const during = await lifecycleOf(p.employeeId);
    const openDuring = (await lastRecord(p.employeeId))?.endAt === null;
    await runLifecycleTick(time(WED, '18:30'), { only: [p.employeeId] });
    const after = await lifecycleOf(p.employeeId);
    const last = await lastRecord(p.employeeId);
    out(`part 3 leaver: at 12:00 ${during}, open=${openDuring} | at 18:30 ${after}, ${describeRecord(last)}`);
    expect(during).toBe('EXIT_SCHEDULED');
    expect(openDuring).toBe(true);
    expect(after).toBe('DEACTIVATED');
    expect(last?.endAt?.toISOString()).toBe(time(WED, '18:30').toISOString());
    expect(last?.autoClosed).toBe('STALE_SESSION');
  });

  it('switching the time module off closes the open sessions at that moment, marked (D-3)', async () => {
    const D = hotels.D;
    const p = await person('Moritz', D);
    await press(p, 'WORK_START', new Date(Date.now() - 2 * 3_600_000), D);
    const before = Date.now();
    const switched = await answer(
      setModuleRowStage(await as(superAdmin), D.id, 'roster-time', { from: 'PRODUCTION', to: 'OFF', reason: 'Fix round part 3' }),
    );
    const last = await lastRecord(p.employeeId);
    out(`part 3 switch-off: ${switched} | ${describeRecord(last)}`);
    expect(switched).toBe('ok');
    expect(last?.endAt?.getTime()).toBeGreaterThanOrEqual(before - 1000);
    expect(last?.autoClosed).toBe('STALE_SESSION');
  });
});
