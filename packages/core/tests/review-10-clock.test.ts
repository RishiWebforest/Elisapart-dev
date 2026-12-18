// Review 10 probes (`docs/reviews/2026-12-18-review-10-probes/`), entered as tests by the fix round's part 0 (review 10 decision 11).
// A probe that shows a defect is marked `it.fails` until its fix; a fix removes the mark.
// Review 10, probes of agent T, file "clock" (temporary; the lead reviewer reruns and removes them): clocking and part 2
// (clock.service.ts matchShift/applyPress, presence.service.ts setStatusAtKiosk, live.service.ts colleaguesOf, liveBoardOf,
// myTime, clockMessageAccess, the push of a clock reminder). Each probe states the correct behaviour, so it fails where
// the defect exists, with a control next to it that passes. One `[probe]` line each under PROBE_LOG=1.
// Hotels YCC (every probe but P10-OF) and YCD (P10-OF: its time module is switched off). P10-RB runs last.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  accessToPath,
  AppError,
  assignPin,
  buildAuthContext,
  buildViewAsContext,
  clearGrantCache,
  clock,
  clockOwn,
  colleaguesOf,
  createDepartment,
  createEmployee,
  disconnectDb,
  getEmployee,
  grantRight,
  identify,
  linkAccount,
  liveBoardOf,
  myTime,
  newId,
  publishWeeks,
  registerKioskDevice,
  saveShift,
  savePushSubscription,
  sendDuePushes,
  setDepartmentHead,
  setExitDate,
  setModuleRowStage,
  setStatus,
  setStatusAtKiosk,
  setUnitDepartment,
  type ClockAction,
  type KioskContext,
} from '../src';
import { berlinDayTime } from '../src/platform/dates';
import { stopSenderBoss } from '../src/platform/jobs';
import { fireDueReminders } from '../src/platform/notifications/reminders.service';
import { sentPushes } from '../src/platform/notifications/push-transport';
import { planClockReminders } from '../src/modules/time/reminders';
import { authTx, startSession } from '../src/modules/auth/session.service';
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
  return `non-app-error: ${e.name} ${e.code ?? ''} ${db ? `${db[1]} ${db[2]}` : (e.message ?? String(error)).replace(/\s+/g, ' ').slice(0, 240)}`;
};
const answer = (promise: Promise<unknown>) =>
  promise.then(
    () => 'ok',
    (error: unknown) => code(error),
  );
const tag = Date.now().toString(36).slice(-5);
const as = (userId: string) => buildAuthContext(userId);
/** The person's context at a moment of the test week (the roles are built on the real clock). */
const at = async (userId: string, now: Date) => ({ ...(await as(userId)), now });
const owner = ownerPool();

interface Hotel {
  id: string;
  front: string;
  house: string;
  phone: { id: string; unitId: string };
  director: string;
}
let superAdmin: string;
let functionId: string;
let departments: { front: string; house: string };
let C: Hotel; // YCC
let D: Hotel; // YCD (P10-OF)
let counter = 0;
let besprechung: string;

/** A Monday some weeks ahead; the week every case runs in. */
const monday = (() => {
  const day = new Date(`${dayFromToday(42)}T00:00:00Z`);
  day.setUTCDate(day.getUTCDate() - ((day.getUTCDay() + 6) % 7));
  return day.toISOString().slice(0, 10);
})();
const plus = (day: string, days: number) => new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const TUE = plus(monday, 1);
const WED = plus(monday, 2);
const FRI = plus(monday, 4);
const time = (day: string, hhmm: string, seconds = 0) => new Date(berlinDayTime(day, hhmm).getTime() + seconds * 1000);

const kiosk = (now: Date, hotel: Hotel = C): KioskContext => ({ deviceId: hotel.phone.id, unitId: hotel.id, now });

async function makeHotel(code: string): Promise<Hotel> {
  const id = await createUnit(code);
  const director = await createUser();
  await assignRole(director, 'LA', id);
  clearGrantCache();
  const sa = await as(superAdmin);
  const front = (await setUnitDepartment(sa, id, departments.front, true)).inUnit?.unitDepartmentId as string;
  const house = (await setUnitDepartment(sa, id, departments.house, true)).inUnit?.unitDepartmentId as string;
  await moduleLive(id, ['roster', 'time'], superAdmin);
  const phoneId = newId();
  await registerKioskDevice(await as(superAdmin), phoneId, { unitId: id, name: 'Rezeption', idleReturnSeconds: 20, displayLocale: 'de' });
  return { id, front, house, phone: { id: phoneId, unitId: id }, director };
}

interface Person {
  employeeId: string;
  pin: string;
  account: string;
  name: string;
}

/** A person of a hotel (its front desk unless named), with a PIN and an account of their own. */
async function person(firstName: string, hotel: Hotel = C, options: { department?: string; homeOffice?: boolean } = {}): Promise<Person> {
  counter += 1;
  const sa = await as(superAdmin);
  const employee = await createEmployee(sa, newId(), {
    employeeNumber: `ZR10C-${tag}-${counter}`,
    firstName,
    lastName: `Uhr ${tag}`,
    email: `zr10c-${newId()}@example.test`,
    phone: '+49 331 555 1011',
    entryDate: dayFromToday(-100),
    unitId: hotel.id,
    unitDepartmentId: options.department ?? hotel.front,
    functionValueId: functionId,
  });
  const { pin } = await assignPin(sa, employee.id);
  const account = await createUser();
  await assignRole(account, 'EMP', hotel.id);
  const fresh = await getEmployee(sa, employee.id);
  await linkAccount(sa, employee.id, { version: fresh.version, userId: account });
  if (options.homeOffice)
    await grantRight(await as(superAdmin), { stepUpAt: new Date() }, account, newId(), {
      permissionKey: 'time.clock_home_office',
      effect: 'GRANT',
      recordScope: 'ALL',
      scopeType: 'UNIT',
      scopeUnitId: hotel.id,
      reason: 'review 10 probe',
    });
  clearGrantCache();
  return { employeeId: employee.id, pin, account, name: `${firstName} Uhr ${tag}` };
}

/** Saves the shifts in the hotel and publishes the test week; returns each shift's key. */
async function publishShifts(
  hotel: Hotel,
  employeeId: string,
  shifts: { day: string; start: string; end: string; homeOffice?: boolean; department?: string; nextDay?: boolean }[],
): Promise<{ id: string; version: number; key: string }[]> {
  const ctx = await as(hotel.director);
  const saved: { id: string; version: number; key: string }[] = [];
  for (const s of shifts) {
    const made = await saveShift(ctx, newId(), {
      unitId: hotel.id,
      employeeId,
      shiftDate: s.day,
      startTime: s.start,
      endTime: s.end,
      endsNextDay: s.nextDay ?? false,
      isHomeOffice: s.homeOffice ?? false,
      unitDepartmentId: s.department ?? null,
    });
    saved.push({ id: made.shift.id, version: made.shift.version, key: made.shift.shiftKey });
  }
  await publish(hotel);
  return saved;
}
async function publish(hotel: Hotel) {
  const weeks = await system((tx) => tx.rosterWeek.findMany({ where: { unitId: hotel.id, weekStart: new Date(`${monday}T00:00:00Z`) } }));
  await publishWeeks(await as(hotel.director), newId(), {
    unitId: hotel.id,
    weeks: weeks.map((w) => ({ weekId: w.id, version: w.version })),
  });
}

/** Types the PIN on the hotel's reception phone and presses one button, at one moment. */
async function press(p: Person, action: ClockAction, now: Date, hotel: Hotel = C) {
  const seen = await identify(kiosk(now, hotel), p.pin);
  return clock(kiosk(now, hotel), newId(), { ticket: seen.ticket, action });
}
const own = async (p: Person, action: Parameters<typeof clockOwn>[2]['action'], now: Date, hotel: Hotel = C, id = newId()) =>
  clockOwn(await at(p.account, now), id, { unitId: hotel.id, action });

/** The current version of each of the person's records, oldest first. */
async function currentRecords(employeeId: string) {
  const rows = await system((tx) => tx.timeRecord.findMany({ where: { employeeId }, orderBy: [{ startAt: 'asc' }, { versionNo: 'asc' }] }));
  const last = new Map<string, (typeof rows)[number]>();
  for (const row of rows) last.set(row.recordKey, row);
  return [...last.values()];
}
const statusesOf = (employeeId: string) =>
  system((tx) => tx.presenceStatusEntry.findMany({ where: { employeeId }, orderBy: [{ startsAt: 'asc' }, { id: 'asc' }] }));

beforeAll(async () => {
  functionId = (await functionValues(['Rezeption'])).Rezeption as string;
  superAdmin = await createUser();
  await assignRole(superAdmin, 'SA');
  clearGrantCache();
  const sa = await as(superAdmin);
  departments = {
    front: (await createDepartment(sa, newId(), { code: `ZF${tag}`.toUpperCase().slice(0, 10), name: `Front ${tag}` })).id,
    house: (await createDepartment(sa, newId(), { code: `ZH${tag}`.toUpperCase().slice(0, 10), name: `Haus ${tag}` })).id,
  };
  C = await makeHotel('YCC');
  D = await makeHotel('YCD');
  clearGrantCache();
  besprechung = (
    await system((tx) => tx.masterValue.findFirstOrThrow({ where: { listKey: 'presence-status', code: 'besprechung', unitId: null } }))
  ).id;
});
beforeEach(() => {
  clearGrantCache();
  sentPushes.length = 0;
});
afterAll(async () => {
  await owner.end();
  await stopSenderBoss();
  await disconnectDb();
});

// ── P10-LT, P10-LH ───────────────────────────────────────────────────────

describe('P10-LT a second session of a shift already worked', () => {
  it.fails('P10-LT is not counted late from the shift start (shift 06:00-14:00: 05:58-10:00, then again at 10:05)', async () => {
    const p = await person('Lena');
    await publishShifts(C, p.employeeId, [{ day: WED, start: '06:00', end: '14:00' }]);
    await press(p, 'WORK_START', time(WED, '05:58'));
    await press(p, 'WORK_END', time(WED, '10:00'));
    const second = await press(p, 'WORK_START', time(WED, '10:05'));
    const records = await currentRecords(p.employeeId);
    out(
      `P10-LT records=${records.map((r) => `[${r.startAt.toISOString().slice(11, 16)}Z shift=${r.shiftKey ? 'matched' : 'none'} late=${r.lateMinutes} beyond=${r.lateBeyondTolerance}]`).join(' ')} ` +
        `| same shift key twice=${records[0]?.shiftKey !== null && records[0]?.shiftKey === records[1]?.shiftKey}`,
    );
    expect(records).toHaveLength(2);
    expect(records[0]?.lateMinutes).toBe(0);
    // Correct: the second session of a shift already worked is not late.
    expect({ late: second.lateMinutes, beyond: second.lateBeyondTolerance }).toEqual({ late: 0, beyond: false });
    expect({ late: records[1]?.lateMinutes, beyond: records[1]?.lateBeyondTolerance }).toEqual({ late: 0, beyond: false });
  });

  it("control: the first session's lateness is 0", async () => {
    const p = await person('Lotte');
    await publishShifts(C, p.employeeId, [{ day: WED, start: '06:00', end: '14:00' }]);
    const first = await press(p, 'WORK_START', time(WED, '05:58'));
    out(`P10-LT control first session late=${first.lateMinutes} beyond=${first.lateBeyondTolerance}`);
    expect({ late: first.lateMinutes, beyond: first.lateBeyondTolerance }).toEqual({ late: 0, beyond: false });
  });

  it.fails(
    'P10-LH a reception clock-in after a home-office session ended at reception is not counted late from the home-office shift',
    async () => {
      const p = await person('Hanna', C, { homeOffice: true });
      const [shift] = await publishShifts(C, p.employeeId, [{ day: WED, start: '08:00', end: '16:00', homeOffice: true }]);
      await own(p, 'HOME_OFFICE_START', time(WED, '08:00'));
      await press(p, 'WORK_END', time(WED, '10:00'));
      const second = await press(p, 'WORK_START', time(WED, '10:05'));
      const records = await currentRecords(p.employeeId);
      out(
        `P10-LH records=${records.map((r) => `[homeOffice=${r.isHomeOffice} source=${r.startSource} shift=${r.shiftKey === shift?.key ? 'the home-office shift' : (r.shiftKey ?? 'none')} late=${r.lateMinutes} beyond=${r.lateBeyondTolerance}]`).join(' ')}`,
      );
      expect(records[0]?.isHomeOffice).toBe(true);
      expect({ late: second.lateMinutes, beyond: second.lateBeyondTolerance }).toEqual({ late: 0, beyond: false });
    },
  );
});

// ── P10-EP ───────────────────────────────────────────────────────────────

describe("P10-EP a press whose moment is earlier than the person's last event", () => {
  it.fails('P10-EP is refused with an app error (409/400), not a database error', async () => {
    const p = await person('Emma');
    await press(p, 'WORK_START', time(WED, '08:00'));
    await press(p, 'PAUSE_START', time(WED, '10:00', 30));
    // The outcome of the race: the work end's moment was taken before the lock, 20 s before the pause start.
    let status: number | null = null;
    const result = await clock(kiosk(time(WED, '10:00', 10)), newId(), {
      ticket: (await identify(kiosk(time(WED, '10:00', 10)), p.pin)).ticket,
      action: 'WORK_END',
    }).then(
      () => 'ok',
      (error: unknown) => {
        status = error instanceof AppError ? error.status : null;
        return code(error);
      },
    );
    out(`P10-EP WORK_END at 10:00:10 after PAUSE_START at 10:00:30 = ${result} (HTTP status ${status ?? 'none: would be 500'})`);
    expect(result.startsWith('non-app-error')).toBe(false);
    expect([400, 409]).toContain(status);
  });

  it('control: WORK_END at 10:01 works', async () => {
    const p = await person('Erik');
    await press(p, 'WORK_START', time(WED, '08:00'));
    await press(p, 'PAUSE_START', time(WED, '10:00', 30));
    const result = await answer(press(p, 'WORK_END', time(WED, '10:01')));
    out(`P10-EP control WORK_END at 10:01 = ${result}`);
    expect(result).toBe('ok');
  });
});

// ── P10-KS ───────────────────────────────────────────────────────────────

describe("P10-KS the reception phone's status call and a field of the other kind", () => {
  it.fails('P10-KS refuses a temporary status with returnInMinutes (T-13: a field of the other kind is refused, not dropped)', async () => {
    const p = await person('Kira');
    await press(p, 'WORK_START', time(WED, '08:00'));
    const now = time(WED, '09:00');
    const seen = await identify(kiosk(now), p.pin);
    const temporary = await answer(
      setStatusAtKiosk(kiosk(now), newId(), { ticket: seen.ticket, kind: 'TEMPORARY', labelValueId: besprechung, returnInMinutes: 30 }),
    );
    const outOfHouse = await answer(
      setStatusAtKiosk(kiosk(now), newId(), { ticket: seen.ticket, kind: 'OUT_OF_HOUSE', endsInMinutes: 30 }),
    );
    const rows = await statusesOf(p.employeeId);
    out(
      `P10-KS TEMPORARY+returnInMinutes=${temporary} | OUT_OF_HOUSE+endsInMinutes=${outOfHouse} | stored=${rows.map((r) => `${r.kind}(expectedReturnAt=${r.expectedReturnAt?.toISOString() ?? 'null'},endsAt=${r.endsAt?.toISOString() ?? 'null'})`).join(',')}`,
    );
    expect(temporary.startsWith('VALIDATION_ERROR')).toBe(true);
  });

  it('control: the own phone refuses the same mix', async () => {
    const p = await person('Karl');
    await press(p, 'WORK_START', time(WED, '08:00'));
    const result = await answer(
      setStatus(await at(p.account, time(WED, '09:00')), newId(), {
        unitId: C.id,
        kind: 'TEMPORARY',
        labelValueId: besprechung,
        expectedReturnAt: time(WED, '09:30'),
      }),
    );
    out(`P10-KS control setStatus TEMPORARY+expectedReturnAt=${result}`);
    expect(result).toBe('VALIDATION_ERROR:expectedReturnAt.not_used');
  });
});

// ── P10-DP ───────────────────────────────────────────────────────────────

describe('P10-DP a record and a shift moved to another department after the clock-in', () => {
  let p: Person;
  let headFront: Person;
  let headHouse: Person;
  beforeAll(async () => {
    p = await person('Paula');
    headFront = await person('Frida');
    headHouse = await person('Hans', C, { department: C.house });
    for (const [head, dep] of [
      [headFront, C.front],
      [headHouse, C.house],
    ] as const)
      await setDepartmentHead(await as(superAdmin), newId(), {
        unitDepartmentId: dep,
        employeeId: head.employeeId,
        effectiveFrom: dayFromToday(0),
      });
    clearGrantCache();
    const [shift] = await publishShifts(C, p.employeeId, [{ day: WED, start: '08:00', end: '16:00', department: C.front }]);
    await press(p, 'WORK_START', time(WED, '08:00'));
    // 09:00: the director moves the shift to the house department and publishes again.
    const [row] = await system((tx) => tx.shift.findMany({ where: { shiftKey: shift?.key } }));
    await saveShift(await at(C.director, time(WED, '09:00')), row?.id as string, {
      unitId: C.id,
      employeeId: p.employeeId,
      shiftDate: WED,
      startTime: '08:00',
      endTime: '16:00',
      endsNextDay: false,
      unitDepartmentId: C.house,
      version: row?.version,
    });
    await publish(C);
    await setStatus(await at(p.account, time(WED, '09:30')), newId(), {
      unitId: C.id,
      kind: 'OUT_OF_HOUSE',
      note: 'Arzt',
      visibility: 'LEADERSHIP_ONLY',
    });
  });

  it.fails("P10-DP the note shows to the head of the shift's department as last published, not the clock-in's", async () => {
    const read = async (userId: string) =>
      (await colleaguesOf(await at(userId, time(WED, '10:00')), C.id)).rows.find((r) => r.employeeId === p.employeeId);
    const house = await read(headHouse.account);
    const front = await read(headFront.account);
    const published = await system((tx) =>
      tx.publishedShift.findMany({ where: { employeeId: p.employeeId }, select: { unitDepartmentId: true } }),
    );
    const [record] = await currentRecords(p.employeeId);
    out(
      `P10-DP record department=${record?.unitDepartmentId === C.front ? 'front' : record?.unitDepartmentId === C.house ? 'house' : record?.unitDepartmentId} | ` +
        `published shift department(s)=${published.map((s) => (s.unitDepartmentId === C.house ? 'house' : s.unitDepartmentId === C.front ? 'front' : s.unitDepartmentId)).join(',')} | ` +
        `house head note=${house?.note ?? 'null'} | front head note=${front?.note ?? 'null'}`,
    );
    expect(house?.note).toBe('Arzt');
    expect(front?.note ?? null).toBeNull();
  });

  it('control: the director sees the note', async () => {
    const view = await colleaguesOf(await at(C.director, time(WED, '10:00')), C.id);
    const row = view.rows.find((r) => r.employeeId === p.employeeId);
    out(`P10-DP control director note=${row?.note ?? 'null'}`);
    expect(row?.note).toBe('Arzt');
  });
});

// ── P10-VA ───────────────────────────────────────────────────────────────

describe('P10-VA myTime in a view as another person', () => {
  let target: Person;
  let admin: string;
  let viewAsGrant = 'not tried';
  beforeAll(async () => {
    target = await person('Vera');
    await press(target, 'WORK_START', time(WED, '08:00'));
    await setStatus(await at(target.account, time(WED, '09:30')), newId(), {
      unitId: C.id,
      kind: 'OUT_OF_HOUSE',
      note: 'Arzt',
      visibility: 'LEADERSHIP_ONLY',
    });
    admin = await createUser();
    await assignRole(admin, 'EMP', C.id);
    const sa = await as(superAdmin);
    await grantRight(sa, { stepUpAt: new Date() }, admin, newId(), {
      permissionKey: 'time.clock_own',
      effect: 'GRANT',
      recordScope: 'ALL',
      scopeType: 'UNIT',
      scopeUnitId: C.id,
      reason: 'review 10 probe',
    });
    viewAsGrant = await answer(
      grantRight(sa, { stepUpAt: new Date() }, admin, newId(), {
        permissionKey: 'admin.view_as',
        effect: 'GRANT',
        recordScope: 'ALL',
        scopeType: 'GROUP_WIDE',
        scopeUnitId: null,
        validTo: dayFromToday(90),
        reason: 'review 10 probe',
      } as never),
    );
    clearGrantCache();
  });
  const view = async () =>
    buildViewAsContext({ ...(await as(admin)), now: time(WED, '10:00') }, { id: newId(), targetUserId: target.account });

  it.fails("P10-VA does not show the viewed person's leadership-only note to an admin without the details right", async () => {
    const ctx = await view();
    const adminCtx = await as(admin);
    const mine = await myTime(ctx);
    out(
      `P10-VA admin.view_as grant=${viewAsGrant} | view employeeId is the target's=${ctx.principal.employeeId === target.employeeId} | ` +
        `admin holds live_status_details_view=${adminCtx.grants.units.get(C.id)?.has('time.live_status_details_view') ?? false} | ` +
        `myTime(view) sessions=${mine.sessions.length} statusEntry.note=${mine.sessions[0]?.statusEntry?.note ?? 'null'} visibility=${mine.sessions[0]?.statusEntry?.visibility ?? 'null'}`,
    );
    expect(ctx.principal.employeeId).toBe(target.employeeId);
    expect(mine.sessions).toHaveLength(1);
    expect(mine.sessions[0]?.statusEntry?.kind).toBe('OUT_OF_HOUSE');
    expect(mine.sessions[0]?.statusEntry?.note ?? null).toBeNull();
  });

  it('control: colleaguesOf in the same view hides the note', async () => {
    const seen = await colleaguesOf(await view(), C.id);
    const row = seen.rows.find((r) => r.employeeId === target.employeeId);
    out(`P10-VA control colleaguesOf(view) own row note=${row?.note ?? 'null'} noteHidden=${row?.noteHidden}`);
    expect(row?.status).toBe('OUT_OF_HOUSE');
    expect(row?.note ?? null).toBeNull();
  });
});

// ── P10-NS ───────────────────────────────────────────────────────────────

describe('P10-NS a night shift without a clock-in on the live board', () => {
  let p: Person;
  beforeAll(async () => {
    p = await person('Nina');
    await publishShifts(C, p.employeeId, [{ day: TUE, start: '22:00', end: '06:00', nextDay: true }]);
  });
  const rowAt = async (now: Date) => (await liveBoardOf(await at(C.director, now), C.id)).rows.find((r) => r.employeeId === p.employeeId);

  it.fails('P10-NS still lists the person as MISSING_START after midnight (shift Tue 22:00 to Wed 06:00)', async () => {
    const row = await rowAt(time(WED, '00:30'));
    out(`P10-NS board at Wed 00:30: row=${row ? row.state : 'not listed'}`);
    expect(row?.state).toBe('MISSING_START');
  });

  it('control: at Tue 23:00 the person is listed as MISSING_START', async () => {
    const row = await rowAt(time(TUE, '23:00'));
    out(`P10-NS control board at Tue 23:00: row=${row ? row.state : 'not listed'}`);
    expect(row?.state).toBe('MISSING_START');
  });
});

// ── P10-HX ───────────────────────────────────────────────────────────────

describe('P10-HX "start home office" after the exit day', () => {
  const leaver = async (name: string) => {
    const p = await person(name, C, { homeOffice: true });
    await publishShifts(C, p.employeeId, [{ day: WED, start: '08:00', end: '16:00', homeOffice: true }]);
    const sa = await as(superAdmin);
    await setExitDate(sa, p.employeeId, { version: (await getEmployee(sa, p.employeeId)).version, exitDate: TUE });
    return p;
  };

  it.fails('P10-HX myTime does not offer home office on the day after the exit day', async () => {
    const p = await leaver('Hedi');
    const view = await myTime(await at(p.account, time(WED, '08:00')));
    out(
      `P10-HX myTime at Wed 08:00 (exit day Tue): homeOffice=${JSON.stringify(view.homeOffice.map((h) => ({ canStart: h.canStart, reason: h.reason })))}`,
    );
    expect(view.homeOffice[0]?.canStart ?? false).toBe(false);
  });

  it('control: clockOwn HOME_OFFICE_START then answers NOT_ASSIGNED_TO_HOTEL', async () => {
    const p = await leaver('Heiko');
    const result = await answer(own(p, 'HOME_OFFICE_START', time(WED, '08:00')));
    out(`P10-HX control HOME_OFFICE_START at Wed 08:00 = ${result}`);
    expect(result).toBe('NOT_ASSIGNED_TO_HOTEL');
  });
});

// ── P10-OF ───────────────────────────────────────────────────────────────

describe('P10-OF live reads in a hotel whose time module is switched off', () => {
  let p: Person;
  let switched = '';
  beforeAll(async () => {
    p = await person('Olga', D);
    await press(p, 'WORK_START', time(WED, '08:00'), D);
    await setStatus(await at(p.account, time(WED, '09:00')), newId(), { unitId: D.id, kind: 'OUT_OF_HOUSE', note: 'Bank' });
    switched = await answer(
      setModuleRowStage(await as(superAdmin), D.id, 'roster-time', { from: 'PRODUCTION', to: 'OFF', reason: 'Review 10 probe' }),
    );
    if (switched !== 'ok')
      await system((tx) =>
        tx.unitModule.updateMany({ where: { unitId: D.id, module: { in: ['roster', 'time'] } }, data: { stage: 'OFF' } }),
      );
    clearGrantCache();
  });

  it.fails('P10-OF colleaguesOf and liveBoardOf as the director are refused (MODULE_DISABLED)', async () => {
    const ctx = await at(D.director, time(WED, '10:00'));
    const stages = await system((tx) => tx.unitModule.findMany({ where: { unitId: D.id }, select: { module: true, stage: true } }));
    const colleagues = await colleaguesOf(ctx, D.id).then(
      (v) => `ok rows=${v.rows.length}${v.rows.some((r) => r.employeeId === p.employeeId) ? ' (the person)' : ''}`,
      code,
    );
    const board = await liveBoardOf(ctx, D.id).then(
      (v) => `ok rows=${v.rows.length}${v.rows.some((r) => r.employeeId === p.employeeId) ? ' (the person)' : ''}`,
      code,
    );
    out(
      `P10-OF setModuleRowStage roster-time OFF=${switched} | stages=${stages.map((s) => `${s.module}:${s.stage}`).join(',')} | ` +
        `colleaguesOf=${colleagues} | liveBoardOf=${board}`,
    );
    expect(colleagues).toBe('MODULE_DISABLED');
    expect(board).toBe('MODULE_DISABLED');
  });

  it("control: accessToPath('/time/colleagues') answers 'module'", async () => {
    const access = await accessToPath(await at(D.director, time(WED, '10:00')), '/time/colleagues', D.id);
    out(`P10-OF control accessToPath=${JSON.stringify(access)}`);
    expect(access.access).toBe('module');
  });
});

// ── P10-RB (last: the most set-up) ───────────────────────────────────────

describe("P10-RB a clock reminder's push after the person has clocked", () => {
  const client = { ip: '127.0.0.1', userAgent: 'vitest' };
  const keys = { p256dh: 'BPublicKeyOfTheDevice', auth: 'authSecret' };
  const signIn = (userId: string) =>
    authTx((tx) => startSession(tx, { user: { id: userId, kind: 'INTERNAL' }, method: 'PASSWORD', client }));
  const deliveriesOf = (userId: string) =>
    ownerQuery<{ id: string; state: string; due_at: Date; last_error: string | null; event: string }>(
      owner,
      `SELECT d.id, d.state::text AS state, d.due_at, d.last_error, n.event_type_key AS event
         FROM notification_deliveries d JOIN notifications n ON n.id = d.notification_id
        WHERE d.user_id = $1 AND d.channel = 'PUSH' ORDER BY d.created_at, d.id`,
      [userId],
    );
  /** The push delivery of the clock reminder (the person may have other messages waiting, e.g. about their account). */
  const reminderOf = async (userId: string) => (await deliveriesOf(userId)).find((d) => d.event === 'time.clock.missing-start');
  const others = async (userId: string) =>
    (await deliveriesOf(userId))
      .filter((d) => d.event !== 'time.clock.missing-start')
      .map((d) => `${d.event}:${d.state}`)
      .join(',') || 'none';
  let clocked: Person;
  let never: Person;
  const endpoints = new Map<string, string>();
  let before: { clocked: string; never: string } = { clocked: '', never: '' };
  let dueAt: Date;
  let pressed = '';

  beforeAll(async () => {
    clocked = await person('Rita');
    never = await person('Rolf');
    for (const p of [clocked, never]) {
      const session = await signIn(p.account);
      const endpoint = `https://fcm.googleapis.com/fcm/send/${newId()}`;
      await savePushSubscription(await as(p.account), session.sessionId, newId(), { endpoint, ...keys });
      endpoints.set(p.account, endpoint);
    }
    const shifts = [
      ...(await publishShifts(C, clocked.employeeId, [{ day: FRI, start: '08:00', end: '16:00' }])),
      ...(await publishShifts(C, never.employeeId, [{ day: FRI, start: '08:00', end: '16:00' }])),
    ];
    await planClockReminders(time(FRI, '08:10'), [C.id]);
    for (const shift of shifts) await fireDueReminders({ now: time(FRI, '08:11'), only: { entityType: 'Shift', entityId: shift.key } });
    await deliverNotifications();
    pressed = await answer(press(clocked, 'WORK_START', time(FRI, '08:15')));
    const c = await reminderOf(clocked.account);
    const n = await reminderOf(never.account);
    before = { clocked: `${c?.state ?? 'none'}`, never: `${n?.state ?? 'none'}` };
    dueAt = c?.due_at ?? n?.due_at ?? new Date();
  });

  it.fails('P10-RB sends no push to the person who clocked meanwhile, and their delivery is SKIPPED', async () => {
    const result = await sendDuePushes({ userId: clocked.account, now: new Date(dueAt.getTime() + 1000) });
    const delivery = await reminderOf(clocked.account);
    const pushes = sentPushes.filter((s) => s.target.endpoint === endpoints.get(clocked.account));
    const withReminder = pushes.filter((s) => delivery && s.message.deliveryIds.includes(delivery.id));
    out(
      `P10-RB reminder delivery after fan-out=${before.clocked} due ${dueAt.toISOString()} | WORK_START at 08:15=${pressed} | ` +
        `send at due+1s: ${JSON.stringify(result)} | reminder delivery now=${delivery?.state ?? 'none'} (${delivery?.last_error ?? ''}) | ` +
        `pushes to the device=${pushes.map((s) => `"${s.message.body}" (${s.message.deliveryIds.length} deliveries, reminder inside=${delivery ? s.message.deliveryIds.includes(delivery.id) : false})`).join(' / ') || 'none'} | ` +
        `other messages=${await others(clocked.account)}`,
    );
    expect(pressed).toBe('ok');
    expect(['HELD_QUIET_HOURS', 'QUEUED_BUNDLE', 'PENDING']).toContain(before.clocked);
    expect(withReminder).toHaveLength(0);
    expect(delivery?.state).toBe('SKIPPED');
  });

  it('control: the person who never clocks gets the push at the same moment', async () => {
    const result = await sendDuePushes({ userId: never.account, now: new Date(dueAt.getTime() + 1000) });
    const delivery = await reminderOf(never.account);
    const pushes = sentPushes.filter((s) => s.target.endpoint === endpoints.get(never.account));
    const withReminder = pushes.filter((s) => delivery && s.message.deliveryIds.includes(delivery.id));
    out(
      `P10-RB control reminder delivery after fan-out=${before.never} | send: ${JSON.stringify(result)} | reminder delivery now=${delivery?.state ?? 'none'} | ` +
        `pushes=${pushes.map((s) => `"${s.message.body}" (${s.message.deliveryIds.length} deliveries)`).join(' / ') || 'none'} | other messages=${await others(never.account)}`,
    );
    expect(delivery?.state).toBe('SENT');
    expect(withReminder).toHaveLength(1);
  });
});
