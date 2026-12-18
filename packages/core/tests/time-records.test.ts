// Build step 6, part 3 (docs/plans/time-clock-part3.md), slice 3a: the data of corrections and the one writer of
// record versions (X-21). A pause keeps its key across versions (also the migration's backfill); a version never
// changes the work day (T-41, the trigger and the writer); a correction is decided once, one open per entry; the MAX
// outbox is append-only.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  assignPin,
  buildAuthContext,
  clearGrantCache,
  clock,
  createDepartment,
  createEmployee,
  disconnectDb,
  identify,
  newId,
  publishWeeks,
  registerKioskDevice,
  saveShift,
  setUnitDepartment,
  type ClockAction,
} from '../src';
import { berlinDayTime } from '../src/platform/dates';
import { stopSenderBoss } from '../src/platform/jobs';
import { contentOf, versionRow, writeRecordVersion } from '../src/modules/time/records';
import { ownerPool } from '../src/testing';
import { assignRole, createUnit, createUser, dayFromToday, functionValues, moduleLive, system } from './helpers';

const tag = Date.now().toString(36).slice(-5);
const as = (userId: string) => buildAuthContext(userId);
const pool = ownerPool();
let unitId: string;
let superAdmin: string;
let director: string;
let depId: string;
let functionId: string;
let phone: { id: string; unitId: string };
let counter = 0;

/** A Tuesday some weeks ahead. */
const day = (() => {
  const d = new Date(`${dayFromToday(42)}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7) + 1);
  return d.toISOString().slice(0, 10);
})();
const at = (hhmm: string) => berlinDayTime(day, hhmm);

async function person(firstName: string) {
  counter += 1;
  const employee = await createEmployee(await as(superAdmin), newId(), {
    employeeNumber: `TR-${tag}-${counter}`,
    firstName,
    lastName: `Satz ${tag}`,
    email: `tr-${newId()}@example.test`,
    phone: '+49 331 555 7272',
    entryDate: dayFromToday(-100),
    unitId,
    unitDepartmentId: depId,
    functionValueId: functionId,
  });
  const { pin } = await assignPin(await as(superAdmin), employee.id);
  return { employeeId: employee.id, pin };
}

async function shift(employeeId: string, start: string, end: string) {
  const ctx = await as(director);
  await saveShift(ctx, newId(), { unitId, employeeId, shiftDate: day, startTime: start, endTime: end, endsNextDay: false });
  const monday = new Date(`${day}T00:00:00Z`);
  monday.setUTCDate(monday.getUTCDate() - ((monday.getUTCDay() + 6) % 7));
  const weeks = await system((tx) => tx.rosterWeek.findMany({ where: { unitId, weekStart: monday } }));
  await publishWeeks(ctx, newId(), { unitId, weeks: weeks.map((w) => ({ weekId: w.id, version: w.version })) });
}

async function press(pin: string, action: ClockAction, hhmm: string) {
  const k = { deviceId: phone.id, unitId: phone.unitId, now: at(hhmm) };
  return clock(k, newId(), { ticket: (await identify(k, pin)).ticket, action });
}

const versionsOf = (employeeId: string) =>
  system((tx) =>
    tx.timeRecord.findMany({
      where: { employeeId },
      orderBy: { versionNo: 'asc' },
      include: { pauses: { orderBy: { startAt: 'asc' } } },
    }),
  );

/** Runs a statement in a savepoint of the owner's transaction and answers the database's message, or 'ok'. */
async function attempt(client: { query: (sql: string, params?: unknown[]) => Promise<unknown> }, sql: string, params: unknown[] = []) {
  await client.query('SAVEPOINT attempt');
  try {
    await client.query(sql, params);
    await client.query('RELEASE SAVEPOINT attempt');
    return 'ok';
  } catch (error) {
    await client.query('ROLLBACK TO SAVEPOINT attempt');
    return (error as Error).message;
  }
}

beforeAll(async () => {
  functionId = (await functionValues(['Rezeption'])).Rezeption as string;
  unitId = await createUnit('TRA');
  superAdmin = await createUser();
  await assignRole(superAdmin, 'SA');
  director = await createUser();
  await assignRole(director, 'LA', unitId);
  clearGrantCache();
  await moduleLive(unitId, ['roster', 'time'], superAdmin);
  const department = await createDepartment(await as(superAdmin), newId(), {
    code: `TR${tag}`.toUpperCase().slice(0, 10),
    name: `Satz ${tag}`,
  });
  depId = (await setUnitDepartment(await as(superAdmin), unitId, department.id, true)).inUnit?.unitDepartmentId as string;
  const id = newId();
  await registerKioskDevice(await as(superAdmin), id, { unitId, name: 'Rezeption', idleReturnSeconds: 20, displayLocale: 'de' });
  phone = { id, unitId };
});

afterAll(async () => {
  await pool.end();
  await stopSenderBoss();
  await disconnectDb();
});

describe('X-21: one writer of record versions', () => {
  it('a pause keeps its key in every version; the minutes are worked out by the writer', async () => {
    const laura = await person('Laura');
    await shift(laura.employeeId, '08:00', '17:00');
    await press(laura.pin, 'WORK_START', '08:04');
    await press(laura.pin, 'PAUSE_START', '12:00');
    await press(laura.pin, 'PAUSE_END', '12:30');
    await press(laura.pin, 'PAUSE_START', '15:00');
    await press(laura.pin, 'PAUSE_END', '15:10');
    const end = await press(laura.pin, 'WORK_END', '17:00');
    expect(end).toMatchObject({ pauseMinutes: 40, workedMinutes: 8 * 60 + 56 - 40, lateMinutes: 4, lateBeyondTolerance: false });
    const versions = await versionsOf(laura.employeeId);
    expect(versions.map((v) => v.pauses.length)).toEqual([0, 1, 1, 2, 2, 2]);
    const firstKey = versions[1]?.pauses[0]?.pauseKey;
    const secondKey = versions[3]?.pauses[1]?.pauseKey;
    expect(new Set(versions.slice(1).map((v) => v.pauses[0]?.pauseKey))).toEqual(new Set([firstKey]));
    expect(new Set(versions.slice(3).map((v) => v.pauses[1]?.pauseKey))).toEqual(new Set([secondKey]));
    expect(secondKey).not.toBe(firstKey);
    // Every version but the first is the version before with one press: the record, hotel and work day stay.
    expect(new Set(versions.map((v) => `${v.recordKey}|${v.workDate.toISOString()}|${v.unitDepartmentId}`)).size).toBe(1);
  });

  it('T-41: a version never moves the record to another work day (the writer, then the database)', async () => {
    const marta = await person('Marta');
    await shift(marta.employeeId, '09:00', '15:00');
    await press(marta.pin, 'WORK_START', '09:00');
    const [first] = await versionsOf(marta.employeeId);
    const row = await system((tx) => versionRow(tx, first?.id as string));
    const otherDay = new Date(row.workDate.getTime() + 86_400_000);
    await expect(
      system((tx) =>
        writeRecordVersion(
          tx,
          row,
          { ...contentOf(row), workDate: otherDay },
          { reason: 'ADMIN_EDIT', createdById: superAdmin, now: new Date() },
        ),
      ),
    ).rejects.toThrow(/work day/);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SELECT set_config('app.scope', 'system', true)`);
      const copy = `INSERT INTO time_records (id, record_key, version_no, unit_id, employee_id, work_date, unit_department_id,
          shift_key, planned_start_at, planned_end_at, no_shift_planned, start_at, start_source, tolerance_minutes, version_reason)
        SELECT $1, record_key, 2, unit_id, employee_id, work_date + $2::int, unit_department_id, shift_key, planned_start_at,
          planned_end_at, no_shift_planned, start_at, start_source, tolerance_minutes, 'ADMIN_EDIT'
          FROM time_records WHERE id = $3`;
      expect(await attempt(client, copy, [newId(), 1, row.id])).toMatch(/TIME_RECORD_KEY_MISMATCH/);
      // The control: the same version on the same day is written.
      expect(await attempt(client, copy, [newId(), 0, row.id])).toBe('ok');
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });

  it("the migration's backfill gives a record's pauses one key per start across its versions", async () => {
    const nora = await person('Nora');
    await shift(nora.employeeId, '07:00', '13:00');
    await press(nora.pin, 'WORK_START', '07:00');
    await press(nora.pin, 'PAUSE_START', '10:00');
    await press(nora.pin, 'PAUSE_END', '10:15');
    await press(nora.pin, 'WORK_END', '13:00');
    const migration = readFileSync(
      resolve(import.meta.dirname, '../prisma/migrations/20261219120000_time_corrections/migration.sql'),
      'utf8',
    );
    const backfill = migration.slice(
      migration.indexOf('WITH keyed AS ('),
      migration.indexOf(';', migration.indexOf('WITH keyed AS (')) + 1,
    );
    expect(backfill).toMatch(/^WITH keyed AS[\s\S]+UPDATE time_record_pauses p SET pause_key/);
    const ids = (await versionsOf(nora.employeeId)).map((v) => v.id);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SELECT set_config('app.scope', 'system', true)`);
      await client.query('ALTER TABLE time_record_pauses ALTER COLUMN pause_key DROP NOT NULL');
      await client.query('UPDATE time_record_pauses SET pause_key = NULL WHERE time_record_id = ANY($1::uuid[])', [ids]);
      await client.query(backfill);
      const keys = await client.query<{ pause_key: string | null }>(
        'SELECT DISTINCT pause_key FROM time_record_pauses WHERE time_record_id = ANY($1::uuid[])',
        [ids],
      );
      expect(keys.rows).toHaveLength(1);
      expect(keys.rows[0]?.pause_key).toMatch(/^[0-9a-f-]{36}$/);
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });
});

describe('correction_requests and time_max_signals (the data)', () => {
  it('a correction is decided once, with its reason and cause; one open request per entry; what it is about stays', async () => {
    const olga = await person('Olga');
    await shift(olga.employeeId, '10:00', '16:00');
    await press(olga.pin, 'WORK_START', '10:00');
    await press(olga.pin, 'WORK_END', '16:00');
    const [, last] = await versionsOf(olga.employeeId);
    const client = await pool.connect();
    const insert = `INSERT INTO correction_requests (id, unit_id, number, employee_id, work_date, record_key, origin, target,
        original_value, requested_value, reason, requested_by_id)
      VALUES ($1, $2, $3, $4, $5, $6, 'EMPLOYEE', 'WORK_END', '{"at":"16:00"}', '{"at":"16:30"}', 'Gäste an der Rezeption', $7)`;
    const params = (id: string, n: number) => [
      id,
      unitId,
      `TRA-COR-2026-${tag}${n}`,
      olga.employeeId,
      last?.workDate,
      last?.recordKey,
      superAdmin,
    ];
    try {
      await client.query('BEGIN');
      await client.query(`SELECT set_config('app.scope', 'system', true)`);
      const id = newId();
      expect(await attempt(client, insert, params(id, 1))).toBe('ok');
      // Two open requests for one entry contradict each other.
      expect(await attempt(client, insert, params(newId(), 2))).toMatch(/correction_requests_one_open/);
      // While open: what it is about stays, and no decision column is written without the state.
      expect(await attempt(client, `UPDATE correction_requests SET target = 'WORK_START' WHERE id = $1`, [id])).toMatch(
        /CORRECTION_FIXED_FIELD/,
      );
      expect(await attempt(client, `UPDATE correction_requests SET cause = 'EMPLOYEE' WHERE id = $1`, [id])).toMatch(
        /CORRECTION_NOT_DECIDED/,
      );
      // A rejection needs its reason; an approval its cause, value and version.
      const reject = `UPDATE correction_requests SET state = 'REJECTED', decided_by_id = $2, decided_at = now(),
          decider_capacity = 'ADMIN', decision_reason = $3 WHERE id = $1`;
      expect(await attempt(client, reject, [id, director, null])).toMatch(/correction_requests_rejected/);
      expect(
        await attempt(
          client,
          `UPDATE correction_requests SET state = 'APPROVED', decided_by_id = $2, decided_at = now(),
            decider_capacity = 'ADMIN', decision_reason = 'Angepasst' WHERE id = $1`,
          [id, director],
        ),
      ).toMatch(/correction_requests_approved/);
      expect(await attempt(client, reject, [id, director, 'Kein Beleg'])).toBe('ok');
      // Decided: nothing changes any more, the state neither.
      expect(await attempt(client, `UPDATE correction_requests SET decision_reason = 'Anders' WHERE id = $1`, [id])).toMatch(
        /CORRECTION_ALREADY_DECIDED/,
      );
      expect(await attempt(client, `UPDATE correction_requests SET state = 'PENDING' WHERE id = $1`, [id])).toMatch(
        /CORRECTION_ALREADY_DECIDED/,
      );
      // Decided, the entry is free for a new request.
      expect(await attempt(client, insert, params(newId(), 3))).toBe('ok');
      // A pause's entry names the pause; only a missing day has no record.
      expect(
        await attempt(
          client,
          `INSERT INTO correction_requests (id, unit_id, number, employee_id, work_date, record_key, origin, target)
           VALUES ($1, $2, $3, $4, $5, $6, 'SYSTEM_FORGOTTEN_PAUSE', 'PAUSE_END')`,
          [newId(), unitId, `TRA-COR-2026-${tag}4`, olga.employeeId, last?.workDate, last?.recordKey],
        ),
      ).toMatch(/correction_requests_pause/);
      expect(
        await attempt(
          client,
          `INSERT INTO correction_requests (id, unit_id, number, employee_id, work_date, origin, target)
           VALUES ($1, $2, $3, $4, $5, 'SYSTEM_STALE_SESSION', 'WORK_END')`,
          [newId(), unitId, `TRA-COR-2026-${tag}5`, olga.employeeId, last?.workDate],
        ),
      ).toMatch(/correction_requests_record/);
      // An automatic request waits for its time; the person's own has it from the start.
      expect(
        await attempt(
          client,
          `INSERT INTO correction_requests (id, unit_id, number, employee_id, work_date, record_key, origin, target)
           VALUES ($1, $2, $3, $4, $5, $6, 'EMPLOYEE', 'WORK_START')`,
          [newId(), unitId, `TRA-COR-2026-${tag}6`, olga.employeeId, last?.workDate, last?.recordKey],
        ),
      ).toMatch(/correction_requests_employee/);
      expect(
        await attempt(
          client,
          `INSERT INTO correction_requests (id, unit_id, number, employee_id, work_date, record_key, origin, target)
           VALUES ($1, $2, $3, $4, $5, $6, 'SYSTEM_LATE_CLOCK_OUT', 'WORK_START')`,
          [newId(), unitId, `TRA-COR-2026-${tag}7`, olga.employeeId, last?.workDate, last?.recordKey],
        ),
      ).toBe('ok');
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });

  it('the MAX outbox is append-only for the portal; a withdrawal names the fact it withdraws', async () => {
    const paul = await person('Paul');
    const month = new Date(`${day.slice(0, 7)}-01T00:00:00Z`);
    const fact = {
      unitId,
      employeeId: paul.employeeId,
      occurredOn: new Date(`${day}T00:00:00Z`),
      referenceMonth: month,
      sourceEntityType: 'TimeRecord',
      sourceEntityId: newId(),
    };
    const id = newId();
    await system((tx) =>
      tx.timeMaxSignal.create({ data: { ...fact, id, signalType: 'LATENESS', value: { lateMinutes: 14, toleranceMinutes: 10 } } }),
    );
    await expect(system((tx) => tx.timeMaxSignal.update({ where: { id }, data: { value: {} } }))).rejects.toThrow(/permission denied/i);
    await expect(system((tx) => tx.timeMaxSignal.delete({ where: { id } }))).rejects.toThrow(/permission denied/i);
    await expect(
      system((tx) => tx.timeMaxSignal.create({ data: { ...fact, id: newId(), signalType: 'LATENESS_WITHDRAWN' } })),
    ).rejects.toThrow(/time_max_signals_withdrawal/);
    await system((tx) =>
      tx.timeMaxSignal.create({ data: { ...fact, id: newId(), signalType: 'LATENESS_WITHDRAWN', withdrawsSignalId: id } }),
    );
    // A lateness is withdrawn once.
    await expect(
      system((tx) => tx.timeMaxSignal.create({ data: { ...fact, id: newId(), signalType: 'LATENESS_WITHDRAWN', withdrawsSignalId: id } })),
    ).rejects.toThrow(/time_max_signals_withdraws_key|Unique constraint/);
  });
});
