// Review 11, probes of agent R, file "round" (temporary; the lead reviewer reruns and removes them): the review 10 fix
// round. P11-30 (a pause end asked on an open pause, then the clock-out), P11-31 (the stale-close listing and a shift
// republished shorter), P11-32 (deactivation delay 0 and the exit day's shift), P11-33 (the settings migration of
// review 10 on two rows of one hotel), P11-29 last (a press against the
// switch-off). Each probe states the correct behaviour, so it fails where the defect exists, with a control next to it
// that passes; a "shows" probe asserts today's behaviour. One `[probe]` line each.
// Hotels YHF (P11-30, P11-32), YHG (P11-31), YHH, YHJ, YHK (P11-33), YHI (P11-29).
// P11-32 changes the central setting hr.offboarding.deactivationDelayDays (it has no hotel value) and restores it in
// `finally`, as review-07-fixes.test.ts:103-165 does.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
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
  getEmployee,
  getSetting,
  identify,
  linkAccount,
  newId,
  publishWeeks,
  registerKioskDevice,
  requestCorrection,
  runLifecycleTick,
  saveShift,
  setSetting,
  setUnitDepartment,
  type ClockAction,
  type CorrectionInput,
} from '../src';
import { systemScope, withScope } from '../src/db/scope';
import { SYSTEM_ACTOR } from '../src/platform/actor';
import { berlinDayTime } from '../src/platform/dates';
import { stopSenderBoss } from '../src/platform/jobs';
import { HR_SETTINGS, TIME_CLOCK_SETTINGS } from '../src/platform/settings/catalogue';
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
    return (error.code === 'VALIDATION_ERROR' || error.code === 'INVALID_STATE') && details ? `${error.code}:${details}` : error.code;
  }
  const e = error as { name?: string; code?: string; message?: string };
  return `non-app-error: ${e.name} ${e.code ?? ''} ${(e.message ?? String(error)).replace(/\s+/g, ' ').slice(0, 240)}`;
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

/** A Monday some weeks ahead; the week every case runs in. */
const monday = (() => {
  const day = new Date(`${dayFromToday(42)}T00:00:00Z`);
  day.setUTCDate(day.getUTCDate() - ((day.getUTCDay() + 6) % 7));
  return day.toISOString().slice(0, 10);
})();
const plus = (day: string, days: number) => new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const TUE = plus(monday, 1);
const WED = plus(monday, 2);
const time = (day: string, hhmm: string) => berlinDayTime(day, hhmm);

interface Hotel {
  id: string;
  front: string;
  phone: { id: string; unitId: string };
  director: string;
}
interface Person {
  employeeId: string;
  pin: string;
  account: string;
}
let superAdmin: string;
let functionId: string;
let department: string;
let counter = 0;
const hotels: Record<'F' | 'G' | 'I', Hotel> = {} as never;

async function makeHotel(code: string): Promise<Hotel> {
  const id = await createUnit(code);
  const director = await createUser();
  await assignRole(director, 'LA', id);
  clearGrantCache();
  const sa = await as(superAdmin);
  const front = (await setUnitDepartment(sa, id, department, true)).inUnit?.unitDepartmentId as string;
  await moduleLive(id, ['roster', 'time'], superAdmin);
  const phoneId = newId();
  await registerKioskDevice(sa, phoneId, { unitId: id, name: 'Rezeption', idleReturnSeconds: 20, displayLocale: 'de' });
  return { id, front, phone: { id: phoneId, unitId: id }, director };
}

async function person(firstName: string, hotel: Hotel): Promise<Person> {
  counter += 1;
  const sa = await as(superAdmin);
  const employee = await createEmployee(sa, newId(), {
    employeeNumber: `ZR11F-${tag}-${counter}`,
    firstName,
    lastName: `Runde ${tag}`,
    email: `zr11f-${newId()}@example.test`,
    phone: '+49 331 555 1122',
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

const publish = async (hotel: Hotel, ctxNow?: Date) => {
  const ctx = ctxNow ? await at(hotel.director, ctxNow) : await as(hotel.director);
  const weeks = await system((tx) => tx.rosterWeek.findMany({ where: { unitId: hotel.id, weekStart: new Date(`${monday}T00:00:00Z`) } }));
  await publishWeeks(ctx, newId(), { unitId: hotel.id, weeks: weeks.map((w) => ({ weekId: w.id, version: w.version })) });
};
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
    });
  await publish(hotel);
}

async function press(p: Person, hotel: Hotel, action: ClockAction, now: Date) {
  const k = { deviceId: hotel.phone.id, unitId: hotel.id, now };
  return clock(k, newId(), { ticket: (await identify(k, p.pin)).ticket, action });
}

const lastRecord = async (employeeId: string) => {
  const rows = await system((tx) =>
    tx.timeRecord.findMany({ where: { employeeId }, orderBy: [{ startAt: 'desc' }, { versionNo: 'desc' }], include: { pauses: true } }),
  );
  return rows[0];
};
const lifecycleOf = async (employeeId: string) =>
  (await system((tx) => tx.employee.findUniqueOrThrow({ where: { id: employeeId }, select: { lifecycleStatus: true } }))).lifecycleStatus;
const exitOn = (employeeId: string, day: string) =>
  system((tx) =>
    tx.employee.update({ where: { id: employeeId }, data: { lifecycleStatus: 'EXIT_SCHEDULED', exitDate: new Date(`${day}T00:00:00Z`) } }),
  );

beforeAll(async () => {
  functionId = (await functionValues(['Rezeption'])).Rezeption as string;
  superAdmin = await createUser();
  await assignRole(superAdmin, 'SA');
  clearGrantCache();
  department = (
    await createDepartment(await as(superAdmin), newId(), { code: `ZF${tag}`.toUpperCase().slice(0, 10), name: `Runde ${tag}` })
  ).id;
  hotels.F = await makeHotel('YHF');
  hotels.G = await makeHotel('YHG');
  hotels.I = await makeHotel('YHI');
  clearGrantCache();
});
beforeEach(() => clearGrantCache());
afterAll(async () => {
  await owner.end();
  await stopSenderBoss();
  await disconnectDb();
});

// ── P11-30 ───────────────────────────────────────────────────────────────

describe('P11-30 a pause end asked on an open pause, then the clock-out', () => {
  const forgotten = (employeeId: string) =>
    system((tx) => tx.correctionRequest.count({ where: { employeeId, origin: 'SYSTEM_FORGOTTEN_PAUSE' } }));

  it('P11-30 the request can still be approved, or an automatic forgotten-pause correction opens', async () => {
    const F = hotels.F;
    const p = await person('Paula', F);
    await publishShifts(F, p.employeeId, [{ day: TUE, start: '08:00', end: '16:00' }]);
    await press(p, F, 'WORK_START', time(TUE, '08:00'));
    await press(p, F, 'PAUSE_START', time(TUE, '12:00'));
    const open = await lastRecord(p.employeeId);
    const pause = open?.pauses.find((x) => x.endAt === null);
    expect(pause, 'setup: an open pause').toBeDefined();
    const asked = await requestCorrection(await at(p.account, time(TUE, '13:00')), newId(), {
      unitId: F.id,
      workDate: TUE,
      recordKey: open?.recordKey,
      target: 'PAUSE_END',
      pauseKey: pause?.pauseKey,
      requestedValue: { at: time(TUE, '12:30').toISOString() },
      reason: 'Pause vergessen zu beenden',
    } as CorrectionInput).then(
      (c) => c,
      (e: unknown) => code(e),
    );
    expect(typeof asked, `setup: requestCorrection=${String(asked)}`).toBe('object');
    const c = asked as { id: string; version: number };
    const end = await answer(press(p, F, 'WORK_END', time(TUE, '16:00')));
    const decision = await answer(
      decideCorrection(await at(F.director, time(TUE, '18:00')), c.id, { outcome: 'APPROVE', cause: 'EMPLOYEE', version: c.version }),
    );
    const automatic = await forgotten(p.employeeId);
    out(
      `P11-30 PAUSE_END asked on the open pause, WORK_END 16:00=${end} | approving the request=${decision} | SYSTEM_FORGOTTEN_PAUSE opened=${automatic}`,
    );
    expect(end).toBe('ok');
    expect(decision === 'ok' || automatic > 0).toBe(true);
  });

  it('control: without the request the clock-out opens a SYSTEM_FORGOTTEN_PAUSE correction', async () => {
    const F = hotels.F;
    const p = await person('Pia', F);
    await publishShifts(F, p.employeeId, [{ day: TUE, start: '08:00', end: '16:00' }]);
    await press(p, F, 'WORK_START', time(TUE, '08:00'));
    await press(p, F, 'PAUSE_START', time(TUE, '12:00'));
    await press(p, F, 'WORK_END', time(TUE, '16:00'));
    const automatic = await forgotten(p.employeeId);
    out(`P11-30 control SYSTEM_FORGOTTEN_PAUSE opened=${automatic}`);
    expect(automatic).toBe(1);
  });
});

// ── P11-31 ───────────────────────────────────────────────────────────────

describe('P11-31 the stale-close listing and a shift republished shorter after the clock-in', () => {
  it('P11-31 shift 07:00-15:00, in at 07:00, republished 07:00-11:00: closed at 11:00 by 13:31; the 17:00 shift starts at 16:55', async () => {
    const G = hotels.G;
    const p = await person('Svea', G);
    await publishShifts(G, p.employeeId, [
      { day: TUE, start: '07:00', end: '15:00' },
      { day: TUE, start: '17:00', end: '21:00' },
    ]);
    await press(p, G, 'WORK_START', time(TUE, '07:00'));
    // 09:00: the director shortens the morning shift to 07:00-11:00 and publishes again (P10-DP pattern).
    const row = await system((tx) =>
      tx.shift.findFirstOrThrow({ where: { employeeId: p.employeeId, startTime: '07:00' }, orderBy: { version: 'desc' } }),
    );
    await saveShift(await at(G.director, time(TUE, '09:00')), row.id, {
      unitId: G.id,
      employeeId: p.employeeId,
      shiftDate: TUE,
      startTime: '07:00',
      endTime: '11:00',
      endsNextDay: false,
      version: row.version,
    } as never);
    await publish(G, time(TUE, '09:00'));
    const run = await closeStaleSessions(time(TUE, '13:31'), [G.id]);
    const closed = await lastRecord(p.employeeId);
    const second = await answer(press(p, G, 'WORK_START', time(TUE, '16:55')));
    out(
      `P11-31 closeStaleSessions(Tue 13:31)=${JSON.stringify(run)} -> end=${closed?.endAt?.toISOString() ?? 'open'} ` +
        `(11:00 = ${time(TUE, '11:00').toISOString()}) | WORK_START at 16:55=${second}`,
    );
    expect(run.sessionsClosed).toBe(1);
    expect(closed?.endAt?.toISOString()).toBe(time(TUE, '11:00').toISOString());
    expect(second).toBe('ok');
  });

  it('control: a shift 07:00-11:00 from the start is closed at 11:00 by 13:31', async () => {
    const G = hotels.G;
    const p = await person('Sven', G);
    await publishShifts(G, p.employeeId, [{ day: WED, start: '07:00', end: '11:00' }]);
    await press(p, G, 'WORK_START', time(WED, '07:00'));
    const run = await closeStaleSessions(time(WED, '13:31'), [G.id]);
    const closed = await lastRecord(p.employeeId);
    // The hotel's other open session (the probe above, where it was not closed) may be closed by the same run.
    out(`P11-31 control closeStaleSessions(Wed 13:31)=${JSON.stringify(run)} -> end=${closed?.endAt?.toISOString() ?? 'open'}`);
    expect(run.sessionsClosed).toBeGreaterThanOrEqual(1);
    expect(closed?.endAt?.toISOString()).toBe(time(WED, '11:00').toISOString());
  });
});

// ── P11-32 ───────────────────────────────────────────────────────────────

describe('P11-32 a deactivation delay of 0 days and the shift of the exit day', () => {
  const delay = () => withScope(systemScope('test: deactivation delay'), (tx) => getSetting(tx, HR_SETTINGS.deactivationDelayDays));
  const setDelay = (days: number) =>
    withScope(systemScope('test: deactivation delay'), (tx) => setSetting(tx, SYSTEM_ACTOR, HR_SETTINGS.deactivationDelayDays, days));

  it('P11-32 delay 0, exit Wednesday, a Wednesday 08:00-16:00 shift: the job at 00:30 does not deactivate yet', async () => {
    const F = hotels.F;
    const p = await person('Edda', F);
    await publishShifts(F, p.employeeId, [{ day: WED, start: '08:00', end: '16:00' }]);
    await exitOn(p.employeeId, WED);
    const before = await delay();
    let tick: unknown;
    try {
      await setDelay(0);
      tick = await runLifecycleTick(time(WED, '00:30'), { only: [p.employeeId] });
    } finally {
      await setDelay(before);
    }
    const status = await lifecycleOf(p.employeeId);
    out(`P11-32 delay 0 (central, restored to ${before}): runLifecycleTick(Wed 00:30)=${JSON.stringify(tick)} -> ${status}`);
    expect(status).toBe('EXIT_SCHEDULED');
  });

  it('control: at 16:30, after the shift, the job deactivates', async () => {
    const F = hotels.F;
    const p = await person('Egon', F);
    await publishShifts(F, p.employeeId, [{ day: WED, start: '08:00', end: '16:00' }]);
    await exitOn(p.employeeId, WED);
    const before = await delay();
    let tick: unknown;
    try {
      await setDelay(0);
      tick = await runLifecycleTick(time(WED, '16:30'), { only: [p.employeeId] });
    } finally {
      await setDelay(before);
    }
    const status = await lifecycleOf(p.employeeId);
    out(`P11-32 control runLifecycleTick(Wed 16:30)=${JSON.stringify(tick)} -> ${status} | delay now ${await delay()}`);
    expect(status).toBe('DEACTIVATED');
  });
});

// ── P11-33 ───────────────────────────────────────────────────────────────

describe("P11-33 review 10's settings migration on two rows of one hotel", () => {
  const KEY = 'auth.kiosk.maxPinFailures';
  // migration.sql:11-20 of 20261219100000_review_10_fixes, with `AND s.unit_id = $1` added.
  const MIGRATION = `
    INSERT INTO settings (id, key, unit_id, value, effective_from, reason, created_at, created_by_id)
    SELECT gen_random_uuid(), s.key, s.unit_id,
           to_jsonb(CASE WHEN s.key = 'auth.kiosk.maxPinFailures' THEN 10 ELSE 60 END),
           greatest(s.effective_from, now()) + interval '1 millisecond',
           'Review 10 (F-01): brought inside the new bounds', now(), s.created_by_id
      FROM settings s
     WHERE s.value IS NOT NULL
       AND jsonb_typeof(s.value) = 'number'
       AND ((s.key = 'auth.kiosk.maxPinFailures' AND (s.value)::text::int > 10)
         OR (s.key = 'auth.kiosk.pinPauseSeconds' AND (s.value)::text::int < 60))
       AND s.unit_id = $1`;
  // Review 11 F-35 (decision 11): the repair of 20261222100000_review_11_fixes, narrowed to the test's hotel.
  const REPAIR = (() => {
    const file = readFileSync(join(import.meta.dirname, '../prisma/migrations/20261222100000_review_11_fixes/migration.sql'), 'utf8');
    const start = file.indexOf('INSERT INTO settings');
    const statement = file.slice(start, file.indexOf('\n;', start));
    const narrowed = statement.replace('AND true -- (tests narrow the statement to their hotel here)', 'AND r.unit_id = $1');
    if (narrowed === statement) throw new Error('The repair statement has no place to narrow it.');
    return narrowed;
  })();
  /** One statement as the owner in the system scope (as the migration sets it), in a transaction of its own. */
  async function asSystem(sql: string, params: unknown[]) {
    const c = await owner.connect();
    try {
      await c.query('BEGIN');
      await c.query(`SELECT set_config('app.scope', 'system', true)`);
      const r = await c.query(sql, params);
      await c.query('COMMIT');
      return r;
    } catch (error) {
      await c.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      c.release();
    }
  }
  async function rows(unitId: string, values: [number, number][]) {
    for (const [value, daysAgo] of values)
      await asSystem(
        `INSERT INTO settings (id, key, unit_id, value, effective_from, reason, created_by_id)
         VALUES (gen_random_uuid(), $1, $2::uuid, to_jsonb($3::int), now() - make_interval(days => $4), 'Review 11 probe', $5::uuid)`,
        [KEY, unitId, value, daysAgo, superAdmin],
      );
  }
  async function migrate(unitId: string, sql = MIGRATION): Promise<string> {
    try {
      const r = await asSystem(sql, [unitId]);
      return `ok rows=${r.rowCount}`;
    } catch (error) {
      const e = error as { code?: string; message?: string };
      return `db-error ${e.code} ${e.message?.slice(0, 120)}`;
    }
  }
  // Restated (step 6 part 4, decision D-8 of review 11's round): a hotel may only be stricter, so a read of 6 or 10
  // tries now gives the central 5. What the statements leave is the hotel's newest row, so the probes read that.
  const valueIn = (unitId: string) =>
    asSystem(
      `SELECT (value #>> '{}')::int AS v FROM settings WHERE key = $1 AND unit_id = $2::uuid AND effective_from <= now() + interval '1 minute'
        ORDER BY effective_from DESC LIMIT 1`,
      [KEY, unitId],
    ).then((r) => (r.rows[0] as { v: number } | undefined)?.v ?? null);
  const readIn = (unitId: string) =>
    system((tx) => getSetting(tx, TIME_CLOCK_SETTINGS.maxPinFailures, { unitId, at: new Date(Date.now() + 60_000) }));

  // Restated (review 11 decision 11): review 10's statement has run and stays as it is; review 11's repair puts the
  // overridden in-bound value back, so the hotel keeps 6 after both.
  it('P11-33 (a) 20 ten days ago, then 6 five days ago: after the repair the hotel keeps 6', async () => {
    const unitId = await createUnit('YHH');
    await rows(unitId, [
      [20, 10],
      [6, 5],
    ]);
    const before = await valueIn(unitId);
    const run = await migrate(unitId);
    const between = await valueIn(unitId);
    const repair = await migrate(unitId, REPAIR);
    const after = await valueIn(unitId);
    out(`P11-33 (a) rows 20 (now-10d), 6 (now-5d): value before=${before} | migration=${run} -> ${between} | repair=${repair} -> ${after}`);
    expect(before).toBe(6);
    expect(repair).toBe('ok rows=1');
    expect(after).toBe(6);
    // D-8: laxer than the central 5, so the read gives 5.
    expect(await readIn(unitId)).toBe(5);
  });

  // Restated as "shows" (review 11 decision 11): two out-of-bound rows of one hotel collide in review 10's statement. It
  // has run: on every database it ran on, before any hotel could set these values (a new database has no setting rows
  // then), so it is not repaired.
  it("P11-33 (b) shows: 15 and 20 in the past collide in review 10's statement (unique violation)", async () => {
    const unitId = await createUnit('YHK');
    await rows(unitId, [
      [15, 10],
      [20, 5],
    ]);
    const run = await migrate(unitId);
    out(`P11-33 (b) rows 15 (now-10d), 20 (now-5d): migration=${run}`);
    expect(run).toMatch(/^db-error 23505/);
  });

  it('control: a single 20 becomes 10', async () => {
    const unitId = await createUnit('YHJ');
    await rows(unitId, [[20, 10]]);
    const run = await migrate(unitId);
    const after = await valueIn(unitId);
    out(`P11-33 control single 20: migration=${run} | value after=${after}`);
    expect(run).toBe('ok rows=1');
    expect(after).toBe(10);
  });
});

// ── P11-29 (last) ────────────────────────────────────────────────────────

describe('P11-29 a press against the switch-off of the time module', () => {
  const LOCK_UNIT = 'SELECT 1 FROM units WHERE id = $1 FOR UPDATE';
  const SWITCH_OFF = `UPDATE unit_modules SET stage = 'OFF', stage_since = now() WHERE unit_id = $1 AND module = 'time'`;
  const openIn = (unitId: string, employeeId: string) =>
    system(
      (tx) =>
        tx.$queryRaw<{ n: number }[]>`
        SELECT count(*)::int AS n FROM time_record_current WHERE unit_id = ${unitId}::uuid AND employee_id = ${employeeId}::uuid AND end_at IS NULL`,
    ).then((r) => r[0]?.n ?? 0);

  // KNOWN-ISSUE: F-32 (review 11): a press can be saved after a switch-off's close has run
  it.fails('P11-29 a WORK_START that read the module on and waited while it was switched off leaves no open session', async () => {
    const I = hotels.I;
    const p = await person('Ilka', I);
    const now = new Date();
    const k = { deviceId: I.phone.id, unitId: I.id, now };
    const seen = await identify(k, p.pin);
    // The holder holds the hotel's row: the press passes its stage check, then waits at its first row that refers to
    // the hotel (the clock event); meanwhile the holder switches the module off and commits.
    const held = await holdThen(
      [LOCK_UNIT, [I.id]],
      () => clock(k, newId(), { ticket: seen.ticket, action: 'WORK_START' }),
      [SWITCH_OFF, [I.id]],
      1,
    );
    const open = await openIn(I.id, p.employeeId);
    out(`P11-29 ${holdLine(held)} | open sessions in the switched-off hotel=${open}`);
    expect(held.waited, holdLine(held)).toBe(true);
    expect(held.second).toMatch(/^ok rows=1/);
    expect(held.call !== 'ok' || open === 0).toBe(true);
  });

  it('control: after the switch-off a press is refused (MODULE_DISABLED)', async () => {
    const I = hotels.I;
    const p = await person('Inge', I);
    const result = await answer(press(p, I, 'WORK_START', new Date())).catch((e: unknown) => code(e));
    out(`P11-29 control WORK_START after the switch-off=${result}`);
    expect(result).toBe('MODULE_DISABLED');
  });
});
