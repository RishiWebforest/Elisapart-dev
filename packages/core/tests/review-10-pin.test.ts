// Review 10 probes (`docs/reviews/2026-12-18-review-10-probes/`), entered as tests by the fix round's part 0 (review 10 decision 11).
// A probe that shows a defect is marked `it.fails` until its fix; a fix removes the mark.
// Review 10, probes of agent T, file "pin" (temporary; the lead reviewer reruns and removes them): the reception phone
// and its PINs (clock.service.ts identify, pins.service.ts, secrets.ts, shared.ts). Each probe states the correct
// behaviour, so it fails where the defect exists, with a control next to it that passes; a "shows" probe asserts
// today's behaviour where no rule says what is correct. One `[probe]` line each under PROBE_LOG=1.
// Hotels YCA (the phone's hotel), YCB (another hotel; its time module is OFF, for P10-PM and P10-PR's foreign PIN:
// identify on YCA's phone never looks at YCB's module). Wrong PINs are drawn by `unusedPin()`, never typed fixed.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  AppError,
  assignPin,
  buildAuthContext,
  clearGrantCache,
  clock,
  createDepartment,
  createEmployee,
  deactivateNow,
  disconnectDb,
  getEmployee,
  identify,
  listSecurityEvents,
  newId,
  pinCardOf,
  registerKioskDevice,
  setUnitDepartment,
  type ClockAction,
  type KioskContext,
} from '../src';
import { berlinDayTime } from '../src/platform/dates';
import { stopSenderBoss } from '../src/platform/jobs';
import { TIME_CLOCK_SETTINGS } from '../src/platform/settings/catalogue';
import { getSetting } from '../src/platform/settings/settings.service';
import { pinDigest, randomPin } from '../src/modules/time/secrets';
import { deliverNotifications, ownerPool, ownerQuery } from '../src/testing';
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
  return `non-app-error: ${e.name} ${e.code ?? ''} ${db ? `${db[1]} ${db[2]}` : (e.message ?? String(error)).replace(/\s+/g, ' ').slice(0, 200)}`;
};
const answer = (promise: Promise<unknown>) =>
  promise.then(
    () => 'ok',
    (error: unknown) => code(error),
  );
const tag = Date.now().toString(36).slice(-5);
const as = (userId: string) => buildAuthContext(userId);
const owner = ownerPool();

/** A Monday some weeks ahead; the week every case runs in. */
const monday = (() => {
  const day = new Date(`${dayFromToday(42)}T00:00:00Z`);
  day.setUTCDate(day.getUTCDate() - ((day.getUTCDay() + 6) % 7));
  return day.toISOString().slice(0, 10);
})();
const plus = (day: string, days: number) => new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const WED = plus(monday, 2);
const time = (day: string, hhmm: string, seconds = 0) => new Date(berlinDayTime(day, hhmm).getTime() + seconds * 1000);

let superAdmin: string;
let functionId: string;
let unitA: string; // YCA
let unitB: string; // YCB (time module OFF)
let depA: string;
let depB: string;
let counter = 0;
let foreign: { employeeId: string; pin: string }; // a person of YCB only

const kiosk = (now: Date, phone: { id: string; unitId: string }): KioskContext => ({ deviceId: phone.id, unitId: phone.unitId, now });

async function newPhone(name: string, unitId = unitA) {
  const id = newId();
  await registerKioskDevice(await as(superAdmin), id, { unitId, name, idleReturnSeconds: 20, displayLocale: 'de' });
  return { id, unitId };
}

/** A person of a hotel (A unless named) with a PIN. */
async function person(firstName: string, options: { unit?: 'A' | 'B'; entryDate?: string } = {}) {
  counter += 1;
  const sa = await as(superAdmin);
  const inB = options.unit === 'B';
  const employee = await createEmployee(sa, newId(), {
    employeeNumber: `ZR10P-${tag}-${counter}`,
    firstName,
    lastName: `Pin ${tag}`,
    email: `zr10p-${newId()}@example.test`,
    phone: '+49 331 555 1010',
    entryDate: options.entryDate ?? dayFromToday(-100),
    unitId: inB ? unitB : unitA,
    unitDepartmentId: inB ? depB : depA,
    functionValueId: functionId,
  });
  const { pin } = await assignPin(sa, employee.id);
  return { employeeId: employee.id, pin, name: `${firstName} Pin ${tag}` };
}

/** Random digits of `auth.kiosk.pinLength` that are no active PIN of anyone in the shared database. */
async function unusedPin(): Promise<string> {
  const length = await system((tx) => getSetting(tx, TIME_CLOCK_SETTINGS.pinLength, { at: new Date() }));
  for (let draw = 0; draw < 200; draw += 1) {
    const pin = randomPin(length);
    const taken = await system((tx) => tx.kioskPin.count({ where: { pinDigest: pinDigest(pin), revokedAt: null } }));
    if (taken === 0) return pin;
  }
  throw new Error('setup: no unused PIN found');
}

const failCount = async (phoneId: string) =>
  (await system((tx) => tx.$queryRaw<{ n: number }[]>`SELECT pin_fail_count AS n FROM kiosk_devices WHERE id = ${phoneId}::uuid`))[0]?.n;
const eventsOf = (phoneId: string) =>
  system((tx) =>
    tx.securityEvent.findMany({
      where: { kioskDeviceId: phoneId },
      orderBy: [{ occurredAt: 'asc' }, { id: 'asc' }],
      select: { type: true, suspicious: true, userId: true, detail: true },
    }),
  );
const openRecords = (employeeId: string) =>
  system(
    (tx) =>
      tx.$queryRaw<{ n: number }[]>`
      SELECT count(*)::int AS n FROM time_records t WHERE t.employee_id = ${employeeId}::uuid AND t.end_at IS NULL
        AND NOT EXISTS (SELECT 1 FROM time_records n WHERE n.record_key = t.record_key AND n.version_no > t.version_no)`,
  ).then((rows) => rows[0]?.n ?? 0);

async function press(pin: string, action: ClockAction, now: Date, phone: { id: string; unitId: string }) {
  const seen = await identify(kiosk(now, phone), pin);
  return clock(kiosk(now, phone), newId(), { ticket: seen.ticket, action });
}

beforeAll(async () => {
  functionId = (await functionValues(['Rezeption'])).Rezeption as string;
  superAdmin = await createUser();
  await assignRole(superAdmin, 'SA');
  clearGrantCache();
  unitA = await createUnit('YCA');
  unitB = await createUnit('YCB');
  await moduleLive(unitA, ['roster', 'time'], superAdmin);
  await moduleLive(unitB, ['roster'], superAdmin);
  // YCB uses no time clock: its time module row is OFF.
  await system((tx) => tx.unitModule.create({ data: { id: newId(), unitId: unitB, module: 'time', stage: 'OFF' } }));
  const sa = await as(superAdmin);
  const department = await createDepartment(sa, newId(), { code: `ZP${tag}`.toUpperCase().slice(0, 10), name: `Pin ${tag}` });
  depA = (await setUnitDepartment(sa, unitA, department.id, true)).inUnit?.unitDepartmentId as string;
  depB = (await setUnitDepartment(sa, unitB, department.id, true)).inUnit?.unitDepartmentId as string;
  foreign = await person('Fremd', { unit: 'B' });
  const max = await system((tx) => getSetting(tx, TIME_CLOCK_SETTINGS.maxPinFailures, { unitId: unitA, at: time(WED, '09:00') }));
  if (max !== 5) throw new Error(`setup: auth.kiosk.maxPinFailures is ${max} in YCA, not the default 5`);
});
beforeEach(() => clearGrantCache());
afterAll(async () => {
  await owner.end();
  await stopSenderBoss();
  await disconnectDb();
});

// ── P10-PR ───────────────────────────────────────────────────────────────

describe("P10-PR a PIN of a person who does not work in the phone's hotel", () => {
  it('P10-PR does not reset the wrong-PIN count, and the attempt is in the security log', async () => {
    const phone = await newPhone('PR');
    const now = time(WED, '09:00');
    const answers: string[] = [];
    for (let i = 0; i < 4; i += 1) answers.push(await answer(identify(kiosk(now, phone), await unusedPin())));
    const countBefore = await failCount(phone.id);
    const eventsBefore = (await eventsOf(phone.id)).length;
    answers.push(await answer(identify(kiosk(now, phone), foreign.pin)));
    const countAfter403 = await failCount(phone.id);
    const eventsAfter = await eventsOf(phone.id);
    answers.push(await answer(identify(kiosk(now, phone), await unusedPin())));
    const countEnd = await failCount(phone.id);
    out(
      `P10-PR answers=${answers.join(',')} | pin_fail_count before the foreign PIN=${countBefore}, after it=${countAfter403}, ` +
        `after the 6th=${countEnd} | security events before the foreign PIN=${eventsBefore}, after it=${eventsAfter.length} ` +
        `(${eventsAfter.map((e) => e.type).join(',')})`,
    );
    expect(answers.slice(0, 4)).toEqual(Array(4).fill('PIN_NOT_RECOGNISED'));
    // Decision 2 (fix round part 1): a PIN not good on this phone counts as the 5th wrong one and pauses the pad;
    // the 6th typing waits; the attempt left a trace in the security log.
    expect(answers[4]).toBe('PIN_LOCKED');
    expect(answers[5]).toBe('PIN_LOCKED');
    expect(eventsAfter.length).toBeGreaterThan(eventsBefore);
  });

  it('control: five unused PINs in a row pause the pad on the fifth', async () => {
    const phone = await newPhone('PR control');
    const now = time(WED, '09:00');
    const answers: string[] = [];
    for (let i = 0; i < 5; i += 1) answers.push(await answer(identify(kiosk(now, phone), await unusedPin())));
    out(`P10-PR control answers=${answers.join(',')}`);
    expect(answers).toEqual([...Array(4).fill('PIN_NOT_RECOGNISED'), 'PIN_LOCKED']);
  });
});

// ── P10-PN ───────────────────────────────────────────────────────────────

describe('P10-PN shows: a PIN given before the first day', () => {
  it('P10-PN typed before the first day it answers as an unknown PIN, and counts (decision 2)', async () => {
    // The first day lies after the test week: the assignment is planned, assignPin allows it.
    const newcomer = await person('Neu', { entryDate: plus(WED, 30) });
    const phone = await newPhone('PN');
    const now = time(WED, '09:00');
    const unknown = await answer(identify(kiosk(now, phone), await unusedPin()));
    const countAfterUnknown = await failCount(phone.id);
    const live = await answer(identify(kiosk(now, phone), newcomer.pin));
    const countAfterLive = await failCount(phone.id);
    out(
      `P10-PN unknown PIN=${unknown} (pin_fail_count ${countAfterUnknown}) | newcomer's PIN before the first day=${live} ` +
        `(pin_fail_count ${countAfterLive}): the typist learns the PIN is live`,
    );
    expect(unknown).toBe('PIN_NOT_RECOGNISED');
    expect(live).toBe('PIN_NOT_RECOGNISED');
    expect(countAfterLive).toBe((countAfterUnknown ?? 0) + 1);
  });
});

// ── P10-PO ───────────────────────────────────────────────────────────────

describe("P10-PO shows: one's own right PIN between wrong ones", () => {
  it("P10-PO one's own PIN between wrong ones does not reset the count: the 5th wrong pauses the pad (decision 2)", async () => {
    const phone = await newPhone('PO');
    const p = await person('Otto');
    const now = time(WED, '09:00');
    const answers: string[] = [];
    for (const step of ['w', 'w', 'w', 'w', 'own', 'w', 'w', 'w', 'w', 'own', 'w', 'w', 'w', 'w'])
      answers.push(
        step === 'own'
          ? `own:${await answer(identify(kiosk(now, phone), p.pin))}`
          : await answer(identify(kiosk(now, phone), await unusedPin())),
      );
    const events = await eventsOf(phone.id);
    const failed = events.filter((e) => e.type === 'KIOSK_PIN_FAILED').length;
    const paused = events.filter((e) => e.type === 'KIOSK_PIN_PAUSED').length;
    out(`P10-PO answers=${answers.join(',')} | KIOSK_PIN_FAILED=${failed} KIOSK_PIN_PAUSED=${paused} within one minute`);
    expect(answers.slice(0, 5)).toEqual([...Array(4).fill('PIN_NOT_RECOGNISED'), 'own:ok']);
    expect(answers[5]).toBe('PIN_LOCKED');
    expect(answers.slice(6)).toEqual(
      Array(8)
        .fill('PIN_LOCKED')
        .map((a, i) => (i === 3 ? `own:${a}` : a)),
    );
    expect(paused).toBe(1);
  });
});

// ── P10-PP ───────────────────────────────────────────────────────────────

describe('P10-PP shows: who is told about a pause', () => {
  it('P10-PP after KIOSK_PIN_PAUSED the security log has a row without a person, and one message is queued (D-1)', async () => {
    const phone = await newPhone('PP');
    const now = time(WED, '09:00');
    const fanoutBefore = (
      await ownerQuery<{ n: number }>(owner, `SELECT count(*)::int AS n FROM pgboss.job WHERE name = 'notifications.fanout'`)
    )[0]?.n;
    const answers: string[] = [];
    for (let i = 0; i < 5; i += 1) answers.push(await answer(identify(kiosk(now, phone), await unusedPin())));
    const fanoutAfter = (
      await ownerQuery<{ n: number }>(owner, `SELECT count(*)::int AS n FROM pgboss.job WHERE name = 'notifications.fanout'`)
    )[0]?.n;
    const events = await eventsOf(phone.id);
    const pausedRows = events.filter((e) => e.type === 'KIOSK_PIN_PAUSED');
    const notifications = await system((tx) =>
      tx.notification.count({
        where: {
          OR: [{ entityId: phone.id }, { eventTypeKey: { startsWith: 'security.' }, createdAt: { gte: new Date(Date.now() - 60_000) } }],
        },
      }),
    );
    out(
      `P10-PP answers=${answers.join(',')} | security events=${events.map((e) => `${e.type}(suspicious=${e.suspicious},user=${e.userId ? 'set' : 'null'})`).join(',')} ` +
        `| fan-out jobs queued by the pause=${(fanoutAfter ?? 0) - (fanoutBefore ?? 0)} | notifications about the phone or security in the last minute=${notifications}`,
    );
    expect(answers.at(-1)).toBe('PIN_LOCKED');
    expect(pausedRows.map((e) => [e.suspicious, e.userId])).toEqual([[true, null]]);
    expect((fanoutAfter ?? 0) - (fanoutBefore ?? 0)).toBe(1);
  });
});

// ── P10-TK ───────────────────────────────────────────────────────────────

describe("P10-TK a ticket after the person's PIN is replaced", () => {
  it('P10-TK is refused once the PIN it came from is replaced', async () => {
    const phone = await newPhone('TK');
    const p = await person('Tilo');
    const now = time(WED, '08:00');
    const seen = await identify(kiosk(now, phone), p.pin);
    const again = await assignPin(await as(superAdmin), p.employeeId);
    const rows = await system((tx) => tx.kioskPin.findMany({ where: { employeeId: p.employeeId }, orderBy: { assignedAt: 'asc' } }));
    const oldPin = await answer(identify(kiosk(now, phone), p.pin));
    const result = await answer(clock(kiosk(now, phone), newId(), { ticket: seen.ticket, action: 'WORK_START' }));
    out(
      `P10-TK PIN rows=${rows.map((r) => r.revokeReason ?? 'active').join(',')} | old PIN typed again=${oldPin} | ` +
        `press with the ticket of the old PIN=${result} | new PIN differs=${again.pin !== p.pin}`,
    );
    expect(rows.map((r) => r.revokeReason)).toEqual(['REASSIGNED', null]);
    expect(oldPin).toBe('PIN_NOT_RECOGNISED');
    // Correct: the ticket named a PIN that is no longer valid.
    expect(['PIN_NOT_RECOGNISED', 'KIOSK_TICKET_EXPIRED']).toContain(result);
  });

  it("control: the new PIN's ticket works", async () => {
    const phone = await newPhone('TK control');
    const p = await person('Tina');
    const now = time(WED, '08:00');
    const again = await assignPin(await as(superAdmin), p.employeeId);
    const seen = await identify(kiosk(now, phone), again.pin);
    const result = await answer(clock(kiosk(now, phone), newId(), { ticket: seen.ticket, action: 'WORK_START' }));
    out(`P10-TK control press with the new PIN's ticket=${result}`);
    expect(result).toBe('ok');
  });
});

// ── P10-PM ───────────────────────────────────────────────────────────────

describe('P10-PM shows: a PIN in a hotel whose time module is OFF', () => {
  it("P10-PM shows: assignPin succeeds where the person's only hotel has the time module OFF, while ADM-20's card is null", async () => {
    const p = await person('Modul', { unit: 'B' });
    const again = await answer(assignPin(await as(superAdmin), p.employeeId));
    const card = await pinCardOf(await as(superAdmin), p.employeeId);
    const active = await system((tx) => tx.kioskPin.count({ where: { employeeId: p.employeeId, revokedAt: null } }));
    const stage = await system((tx) => tx.unitModule.findFirst({ where: { unitId: unitB, module: 'time' }, select: { stage: true } }));
    out(
      `P10-PM YCB time module=${stage?.stage} | assignPin first=ok, again=${again} | active PINs=${active} | pinCardOf=${JSON.stringify(card)}`,
    );
    expect(again).toBe('ok');
    expect(active).toBe(1);
    expect(card).toBeNull();
  });
});

// ── P10-DX ───────────────────────────────────────────────────────────────

describe('P10-DX deactivation before the last clock-out (known C-2/B-3)', () => {
  it('P10-DX either the deactivation closes the open session, or the work end with the PIN is accepted', async () => {
    const phone = await newPhone('DX');
    const p = await person('Dana');
    const start = new Date(Date.now() - 3 * 3_600_000);
    expect((await press(p.pin, 'WORK_START', start, phone)).state).toBe('IN_SERVICE');
    const countBefore = await failCount(phone.id);
    const sa = await as(superAdmin);
    await deactivateNow(sa, p.employeeId, { version: (await getEmployee(sa, p.employeeId)).version, reason: 'Review 10 probe' });
    const openAfterDeactivation = await openRecords(p.employeeId);
    const end = await answer(press(p.pin, 'WORK_END', new Date(), phone));
    const openAfterEnd = await openRecords(p.employeeId);
    const countAfter = await failCount(phone.id);
    out(
      `P10-DX open sessions after the deactivation=${openAfterDeactivation} | WORK_END with the PIN=${end} | ` +
        `open sessions after it=${openAfterEnd} | phone pin_fail_count ${countBefore} -> ${countAfter}`,
    );
    expect(openAfterDeactivation === 0 || end === 'ok').toBe(true);
  });

  it('control: without the deactivation the work end works', async () => {
    const phone = await newPhone('DX control');
    const p = await person('Doris');
    await press(p.pin, 'WORK_START', new Date(Date.now() - 3 * 3_600_000), phone);
    const end = await answer(press(p.pin, 'WORK_END', new Date(), phone));
    out(`P10-DX control WORK_END=${end} | open sessions=${await openRecords(p.employeeId)}`);
    expect(end).toBe('ok');
  });
});

// ── Fix round, part 1 (review 10 F-01, decision 2, D-1) ──────────────────

describe('fix round part 1: the window, the message, the security log', () => {
  it('wrong PINs further apart than auth.kiosk.pinFailWindowMinutes (10) start a new count', async () => {
    const phone = await newPhone('Window');
    const answers: string[] = [];
    for (let i = 0; i < 4; i += 1) answers.push(await answer(identify(kiosk(time(WED, '09:00'), phone), await unusedPin())));
    answers.push(await answer(identify(kiosk(time(WED, '09:11'), phone), await unusedPin())));
    expect(answers).toEqual(Array(5).fill('PIN_NOT_RECOGNISED'));
    expect(await failCount(phone.id)).toBe(1);
    // Control: within the window the fifth pauses.
    for (let i = 0; i < 4; i += 1) answers.push(await answer(identify(kiosk(time(WED, '09:12'), phone), await unusedPin())));
    expect(answers.at(-1)).toBe('PIN_LOCKED');
  });

  it("the pause tells the hotel's director (D-1) and the phone's events are in the director's security log", async () => {
    const director = await createUser();
    await assignRole(director, 'LA', unitA);
    const outsider = await createUser();
    await assignRole(outsider, 'LA', unitB);
    clearGrantCache();
    const phone = await newPhone('Alert');
    for (let i = 0; i < 5; i += 1) await answer(identify(kiosk(time(WED, '09:00'), phone), await unusedPin()));
    await deliverNotifications({ recordId: phone.id });
    const told = (userId: string) =>
      system((tx) =>
        tx.notification.count({ where: { recipientUserId: userId, eventTypeKey: 'time.kiosk.pin-paused', entityId: phone.id } }),
      );
    expect(await told(director)).toBe(1);
    expect(await told(outsider)).toBe(0);
    const log = await listSecurityEvents(await as(director), { limit: 200 });
    const types = log.events.filter((e) => e.type === 'KIOSK_PIN_PAUSED' || e.type === 'KIOSK_PIN_FAILED');
    expect(types.length).toBeGreaterThanOrEqual(6);
    const theirs = await listSecurityEvents(await as(outsider), { limit: 200 });
    expect(theirs.events.filter((e) => e.type === 'KIOSK_PIN_PAUSED' && (e.detail as { unitId?: string })?.unitId === unitA)).toEqual([]);
  });
});
