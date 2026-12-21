// Review 11, probes of agent R, file "locks" (temporary; the lead reviewer reruns and removes them): same-moment
// claims. P11-27 (two deactivations and the COR counters of two hotels), P11-28 (a file uploaded while the correction
// is decided), P11-35 (checks meant to pass: the same request id twice, the same missing-day key twice).
// Each probe states the correct behaviour, so it fails where the defect exists, with a control next to it that passes.
// Every same-moment claim is played with holdThen and asserts that the call waited. One `[probe]` line each.
// Hotels YHD (all), YHE (P11-27's second hotel).
import { createHash } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  addAssignment,
  announceUpload,
  assignPin,
  buildAuthContext,
  clearGrantCache,
  clock,
  createDepartment,
  createEmployee,
  deactivateNow,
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
  uploadContent,
  type ClockAction,
  type CorrectionInput,
} from '../src';
import { berlinDayTime } from '../src/platform/dates';
import { blobKey } from '../src/platform/files/storage';
import { stopSenderBoss } from '../src/platform/jobs';
import { holdLine, holdThen, isDatabaseError } from '../src/testing/hold';
import { assignRole, createUnit, createUser, dayFromToday, functionValues, moduleLive, system } from './helpers';

const out = (line: string) => {
  if (process.env.PROBE_LOG) process.stderr.write(`[probe] ${line}\n`);
};
const tag = Date.now().toString(36).slice(-5);
const as = (userId: string) => buildAuthContext(userId);
const at = async (userId: string, now: Date) => ({ ...(await as(userId)), now });
const LOCK_EMPLOYEE = 'SELECT 1 FROM employees WHERE id = $1 FOR NO KEY UPDATE';
const COUNTER = `INSERT INTO number_sequences (unit_id, type, year, next) VALUES ($1::uuid, 'COR', $2, 2)
  ON CONFLICT (unit_id, type, year) DO UPDATE SET next = number_sequences.next + 1`;

/** A Monday some weeks ahead; the week every case runs in. */
const monday = (() => {
  const day = new Date(`${dayFromToday(42)}T00:00:00Z`);
  day.setUTCDate(day.getUTCDate() - ((day.getUTCDay() + 6) % 7));
  return day.toISOString().slice(0, 10);
})();
const plus = (day: string, days: number) => new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const WED = plus(monday, 2);
const time = (day: string, hhmm: string) => berlinDayTime(day, hhmm);
const yearOf = (d: Date) => Number(new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Berlin', year: 'numeric' }).format(d));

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
const hotels: Record<'D' | 'E', Hotel> = {} as never;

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
    employeeNumber: `ZR11L-${tag}-${counter}`,
    firstName,
    lastName: `Sperre ${tag}`,
    email: `zr11l-${newId()}@example.test`,
    phone: '+49 331 555 1121',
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

/** As review-10-roster.test.ts:461-468: the person works in a second hotel too (an assignment and EMP there). */
async function alsoIn(p: Person, hotel: Hotel) {
  await addAssignment(await as(superAdmin), p.employeeId, newId(), {
    unitId: hotel.id,
    unitDepartmentId: hotel.front,
    functionValueId: functionId,
    effectiveFrom: dayFromToday(-10),
  });
  await assignRole(p.account, 'EMP', hotel.id);
  clearGrantCache();
}

async function press(p: Person, hotel: Hotel, action: ClockAction, now: Date) {
  const k = { deviceId: hotel.phone.id, unitId: hotel.id, now };
  return clock(k, newId(), { ticket: (await identify(k, p.pin)).ticket, action });
}

async function workedDay(p: Person, hotel: Hotel) {
  const ctx = await as(hotel.director);
  await saveShift(ctx, newId(), {
    unitId: hotel.id,
    employeeId: p.employeeId,
    shiftDate: WED,
    startTime: '08:00',
    endTime: '16:00',
    endsNextDay: false,
  });
  const weeks = await system((tx) => tx.rosterWeek.findMany({ where: { unitId: hotel.id, weekStart: new Date(`${monday}T00:00:00Z`) } }));
  await publishWeeks(ctx, newId(), { unitId: hotel.id, weeks: weeks.map((w) => ({ weekId: w.id, version: w.version })) });
  await press(p, hotel, 'WORK_START', time(WED, '08:00'));
  await press(p, hotel, 'PAUSE_START', time(WED, '12:00'));
  await press(p, hotel, 'PAUSE_END', time(WED, '12:30'));
  await press(p, hotel, 'WORK_END', time(WED, '16:00'));
  const rows = await system((tx) => tx.timeRecord.findMany({ where: { employeeId: p.employeeId }, orderBy: { versionNo: 'desc' } }));
  return rows[0] as NonNullable<(typeof rows)[number]>;
}

beforeAll(async () => {
  functionId = (await functionValues(['Rezeption'])).Rezeption as string;
  superAdmin = await createUser();
  await assignRole(superAdmin, 'SA');
  clearGrantCache();
  department = (
    await createDepartment(await as(superAdmin), newId(), { code: `ZS${tag}`.toUpperCase().slice(0, 10), name: `Sperre ${tag}` })
  ).id;
  hotels.D = await makeHotel('YHD');
  hotels.E = await makeHotel('YHE');
  clearGrantCache();
});
beforeEach(() => clearGrantCache());
afterAll(async () => {
  await stopSenderBoss();
  await disconnectDb();
});

// ── P11-27 ───────────────────────────────────────────────────────────────

describe('P11-27 two deactivations of people in service in the same two hotels', () => {
  /** A person in service in both hotels; the hotels in the order the leaver's closing goes through them. */
  async function inServiceInBoth(name: string) {
    const p = await person(name, hotels.D);
    await alsoIn(p, hotels.E);
    await press(p, hotels.D, 'WORK_START', time(WED, '08:00'));
    await press(p, hotels.E, 'WORK_START', time(WED, '08:05'));
    // The same read as leavers.ts (`hotelsOf`; by id since review 11 F-30).
    const order = (
      await system((tx) =>
        tx.employeeUnit.findMany({
          where: { employeeId: p.employeeId },
          select: { unitId: true },
          distinct: ['unitId'],
          orderBy: { unitId: 'asc' },
        }),
      )
    ).map((r) => r.unitId);
    return { p, order };
  }
  const name = (unitId: string) => (unitId === hotels.D.id ? 'YHD' : unitId === hotels.E.id ? 'YHE' : unitId);
  const now = time(WED, '10:00');
  const year = yearOf(now);

  // Restated (review 11 F-30): every deactivation closes the hotels in the same order (by id), so the other one holds
  // COR(first) and then takes COR(second); the probe's reverse order no longer occurs.
  it('P11-27 the other deactivation holding COR(first) and then taking COR(second): no database error', async () => {
    const { p, order } = await inServiceInBoth('Lars');
    expect(order).toHaveLength(2);
    const [first, second] = order as [string, string];
    const ctx = await at(superAdmin, now);
    const version = (await getEmployee(ctx, p.employeeId)).version;
    const held = await holdThen(
      [COUNTER, [first, year]],
      () => deactivateNow(ctx, p.employeeId, { version, reason: 'Review 11 probe' }),
      [COUNTER, [second, year]],
      1,
    );
    out(`P11-27 hotels in closing order ${order.map(name).join(', ')} | ${holdLine(held)}`);
    expect(held.waited, holdLine(held)).toBe(true);
    expect(isDatabaseError(held.call), holdLine(held)).toBe(false);
    expect(isDatabaseError(held.second), holdLine(held)).toBe(false);
  });

  it('control: without the second hold the deactivation waits, works and opens two SYSTEM_STALE_SESSION corrections', async () => {
    const { p, order } = await inServiceInBoth('Lina');
    const [, second] = order as [string, string];
    const ctx = await at(superAdmin, now);
    const version = (await getEmployee(ctx, p.employeeId)).version;
    const held = await holdThen(
      [COUNTER, [second, year]],
      () => deactivateNow(ctx, p.employeeId, { version, reason: 'Review 11 probe' }),
      null,
      1,
    );
    const opened = await system((tx) =>
      tx.correctionRequest.count({ where: { employeeId: p.employeeId, origin: 'SYSTEM_STALE_SESSION' } }),
    );
    out(`P11-27 control ${holdLine(held)} | SYSTEM_STALE_SESSION corrections=${opened}`);
    expect(held.waited, holdLine(held)).toBe(true);
    expect(held.call).toBe('ok');
    expect(opened).toBe(2);
  });
});

// ── P11-28 ───────────────────────────────────────────────────────────────

describe('P11-28 a file uploaded while the correction is decided', () => {
  const sha = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
  let seq = 0;
  const pdf = () => Buffer.from(`%PDF-1.7\n% zzr11 ${tag} ${(seq += 1)} ${newId()}\n%%EOF\n`);
  // The decision as the holder writes it (rejected, with its reason; the fields the table asks of a decision).
  const DECIDE = `UPDATE correction_requests SET state = 'REJECTED', decided_at = now(), decided_by_id = $2::uuid,
    decider_capacity = 'ADMIN', decision_reason = 'Review 11 probe', version = version + 1 WHERE id = $1::uuid`;

  async function pending() {
    const D = hotels.D;
    const p = await person('Fiona', D);
    const record = await workedDay(p, D);
    const made = await requestCorrection(await at(p.account, time(WED, '20:00')), newId(), {
      unitId: D.id,
      workDate: WED,
      recordKey: record.recordKey,
      target: 'WORK_END',
      requestedValue: { at: time(WED, '16:10').toISOString() },
      reason: 'Vergessen',
    } as CorrectionInput);
    return made.id;
  }
  async function announced(correctionId: string, bytes: Buffer) {
    const ctx = await at(hotels.D.director, time(WED, '20:30'));
    const id = newId();
    const a = await announceUpload(ctx, id, {
      fileName: 'beleg.pdf',
      sizeBytes: bytes.length,
      sha256: sha(bytes),
      target: { recordType: 'CorrectionRequest', recordId: correctionId, purpose: 'attachment' },
      onDuplicate: 'new',
    });
    if (a.status !== 'ready') throw new Error(`announce: ${a.status}`);
    return { ctx, id };
  }
  const filesOn = (correctionId: string) =>
    system((tx) => tx.fileLink.count({ where: { entityType: 'CorrectionRequest', entityId: correctionId, unlinkedAt: null } }));
  const stateOf = async (id: string) => (await system((tx) => tx.correctionRequest.findUniqueOrThrow({ where: { id } }))).state;

  it.fails(
    'P11-28 the upload that read the request open and waited while it was decided is refused; no file on a decided request',
    async () => {
      const correctionId = await pending();
      const bytes = pdf();
      const { ctx, id } = await announced(correctionId, bytes);
      const hex = sha(bytes);
      // The holder writes the same content's stored object first (the upload's createMany waits on it after the request was read).
      const held = await holdThen(
        [
          `INSERT INTO file_blobs (id, unit_id, sha256, size_bytes, mime_type, storage_key, scan_status)
         VALUES (gen_random_uuid(), $1::uuid, decode($2, 'hex'), $3, 'application/pdf', $4, 'PENDING')`,
          [hotels.D.id, hex, bytes.length, blobKey(hotels.D.id, hex)],
        ],
        () => uploadContent(ctx, id, bytes),
        [DECIDE, [correctionId, hotels.D.director]],
        1,
      );
      const files = await filesOn(correctionId);
      const state = await stateOf(correctionId);
      out(`P11-28 ${holdLine(held)} | request now ${state} | files on it=${files}`);
      expect(held.waited, holdLine(held)).toBe(true);
      expect(held.second).toMatch(/^ok/);
      expect(state).toBe('REJECTED');
      expect(held.call).not.toBe('ok');
      expect(files).toBe(0);
    },
  );

  it("control: decided while the upload waits on the place's lock (before it reads the request): refused", async () => {
    const correctionId = await pending();
    const bytes = pdf();
    const { ctx, id } = await announced(correctionId, bytes);
    const held = await holdThen(
      ['SELECT pg_advisory_xact_lock(hashtext($1))', [`files:CorrectionRequest:${correctionId}:attachment`]],
      () => uploadContent(ctx, id, bytes),
      [DECIDE, [correctionId, hotels.D.director]],
      1,
    );
    const files = await filesOn(correctionId);
    out(`P11-28 control ${holdLine(held)} | files on it=${files}`);
    expect(held.waited, holdLine(held)).toBe(true);
    expect(held.call).toBe('INVALID_STATE');
    expect(files).toBe(0);
  });
});

// ── P11-35 (checks, meant to pass) ───────────────────────────────────────

describe('P11-35 checks: the same id twice at the same moment is one', () => {
  it('P11-35 check: two requestCorrection with the same id: both equal, one row', async () => {
    const D = hotels.D;
    const p = await person('Ida', D);
    const record = await workedDay(p, D);
    const ctx = await at(p.account, time(WED, '20:00'));
    const id = newId();
    const input = {
      unitId: D.id,
      workDate: WED,
      recordKey: record.recordKey,
      target: 'WORK_END',
      requestedValue: { at: time(WED, '16:10').toISOString() },
      reason: 'Vergessen',
    } as CorrectionInput;
    const results: unknown[] = [];
    const held = await holdThen(
      [LOCK_EMPLOYEE, [p.employeeId]],
      () => Promise.all([requestCorrection(ctx, id, input), requestCorrection(ctx, id, input)]).then((both) => results.push(...both)),
      null,
      2,
    );
    const rows = await system((tx) => tx.correctionRequest.count({ where: { id } }));
    out(
      `P11-35 requestCorrection ${holdLine(held)} | answers equal=${JSON.stringify(results[0]) === JSON.stringify(results[1])} | rows=${rows}`,
    );
    expect(held.waited, holdLine(held)).toBe(true);
    expect(held.call).toBe('ok');
    expect(results[0]).toEqual(results[1]);
    expect(rows).toBe(1);
  });

  it('P11-35 check: two editRecord with one new missing-day key: both equal, one correction, one record', async () => {
    const D = hotels.D;
    const p = await person('Jan', D);
    const ctx = await at(D.director, time(WED, '20:00'));
    const key = newId();
    const input = {
      unitId: D.id,
      employeeId: p.employeeId,
      workDate: WED,
      changes: { startAt: time(WED, '09:00').toISOString(), endAt: time(WED, '17:00').toISOString() },
      cause: 'ADMIN' as const,
      reason: 'Nachgetragen',
    };
    const results: unknown[] = [];
    const held = await holdThen(
      [LOCK_EMPLOYEE, [p.employeeId]],
      () => Promise.all([editRecord(ctx, key, input), editRecord(ctx, key, input)]).then((both) => results.push(...both)),
      null,
      2,
    );
    const corrections = await system((tx) => tx.correctionRequest.count({ where: { employeeId: p.employeeId } }));
    const records = await system((tx) => tx.timeRecord.count({ where: { recordKey: key } }));
    out(
      `P11-35 editRecord ${holdLine(held)} | answers equal=${JSON.stringify(results[0]) === JSON.stringify(results[1])} | ` +
        `corrections=${corrections} record versions=${records}`,
    );
    expect(held.waited, holdLine(held)).toBe(true);
    expect(held.call).toBe('ok');
    expect(results[0]).toEqual(results[1]);
    expect(corrections).toBe(1);
    expect(records).toBe(1);
  });
});
