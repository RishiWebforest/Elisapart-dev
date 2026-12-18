// Review 10 probes (`docs/reviews/2026-12-18-review-10-probes/`), entered as tests by the fix round's part 0 (review 10 decision 11).
// A probe that shows a defect is marked `it.fails` until its fix; a fix removes the mark.
// Review 10, probes of file R-roster (temporary; the lead reviewer reruns and removes them): the roster fixes of the
// review 09 round (open-changes.ts, confirmation.service.ts, publication.service.ts, week.service.ts). P10-CX (a
// cancelled exit revives a confirmation the latest publication removed), P10-RX (a cancelled exit leaves the skipped
// reminder and expiry lost), P10-AL (a held shift-change push still reaches a leaver), P10-HG (a head pointed at a
// confirmation whose person their grid cannot show), P10-XK (a removed key of another hotel used again). Each probe
// states the correct behaviour, so it fails where the defect exists; each has a control beside it ("control ...")
// that passes, and prints one observation line (PROBE_LOG=1). Hotels YCE (two departments) and YCF (P10-XK).
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  addAssignment,
  AppError,
  buildAuthContext,
  cancelExit,
  clearGrantCache,
  createDepartment,
  createEmployee,
  disconnectDb,
  fireDueReminders,
  getEmployee,
  linkAccount,
  myOpenShiftChanges,
  myShift,
  newId,
  publishWeeks,
  removeShift,
  rosterAcknowledgments,
  rosterWeek,
  savePushSubscription,
  saveShift,
  sendDuePushes,
  setDepartmentHead,
  setExitDate,
  setUnitDepartment,
  withScope,
  type AuthContext,
  type ShiftInput,
} from '../src';
import { authTx, startSession } from '../src/modules/auth/session.service';
import { clockMessageAccess } from '../src/modules/time/live.service';
import { berlinDayTime } from '../src/platform/dates';
import { stopSenderBoss } from '../src/platform/jobs';
import { scopeOf } from '../src/platform/rights/engine/context';
import { deliverNotifications } from '../src/testing';
import { assignRole, createUnit, createUser, dayFromToday, functionValues, moduleLive, system } from './helpers';

const out = (line: string) => {
  if (process.env.PROBE_LOG) process.stderr.write(`[probe] ${line}\n`);
};
const as = (userId: string) => buildAuthContext(userId);
const at = async (userId: string, now: Date): Promise<AuthContext> => ({ ...(await as(userId)), now });
const code = (error: unknown) => {
  if (error instanceof AppError) {
    const details = error.details?.map((d) => `${d.field}.${d.code}`).join(',');
    return details ? `${error.code}:${details}` : error.code;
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
const day = dayFromToday;
const plus = (d: string, days: number) => new Date(Date.parse(`${d}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
/** A Monday some weeks ahead, its own for each use. */
let weeksAhead = 3;
const nextMonday = () => {
  weeksAhead += 1;
  const d = new Date(`${day(7 * weeksAhead)}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return d.toISOString().slice(0, 10);
};
const iso = (d: Date | null | undefined) => (d ? d.toISOString() : 'none');

type Hotel = { unitId: string; deps: string[] };
let superAdmin: string;
let functionId: string;
let hotelE: Hotel; // YCE: two departments, Front (deps[0]) and House (deps[1])
let hotelF: Hotel; // YCF
let counter = 0;
let depCounter = 0;
const sa = () => as(superAdmin);

async function makeHotel(code: string, departments: number): Promise<Hotel> {
  const unitId = await createUnit(code);
  clearGrantCache();
  await moduleLive(unitId, ['roster', 'time'], superAdmin);
  const deps: string[] = [];
  for (let i = 0; i < departments; i += 1) {
    depCounter += 1;
    const made = await createDepartment(await sa(), newId(), {
      code: `R10${depCounter}${tag}`.toUpperCase().slice(0, 10),
      name: `Abteilung R10 ${depCounter} ${tag}`,
    });
    const row = await setUnitDepartment(await sa(), unitId, made.id, true);
    if (!row.inUnit?.unitDepartmentId) throw new Error('setup: department not switched on');
    deps.push(row.inUnit.unitDepartmentId);
  }
  return { unitId, deps };
}

/** An employee of the hotel with an account (EMP there), in the department given (the hotel's first by default). */
async function staff(hotel: Hotel, dep = hotel.deps[0] as string) {
  counter += 1;
  const account = await createUser();
  await assignRole(account, 'EMP', hotel.unitId);
  const employee = await createEmployee(await sa(), newId(), {
    employeeNumber: `ZR10R-${tag}-${counter}`,
    firstName: 'Probe',
    lastName: `Zehn R ${counter}`,
    email: `zr10r-${newId()}@example.test`,
    phone: '+49 331 555 1010',
    entryDate: day(-100),
    unitId: hotel.unitId,
    unitDepartmentId: dep,
    functionValueId: functionId,
  });
  await linkAccount(await sa(), employee.id, { version: employee.version, userId: account });
  clearGrantCache();
  return { account, employeeId: employee.id };
}
async function head(hotel: Hotel, dep: string) {
  const h = await staff(hotel, dep);
  await setDepartmentHead(await sa(), newId(), { unitDepartmentId: dep, employeeId: h.employeeId, effectiveFrom: day(0) });
  clearGrantCache();
  return h;
}
const version = async (employeeId: string) => (await getEmployee(await sa(), employeeId)).version;
const shiftIn = (hotel: Hotel, employeeId: string, shiftDate: string, overrides: Partial<ShiftInput> = {}): ShiftInput => ({
  unitId: hotel.unitId,
  employeeId,
  shiftDate,
  startTime: '06:30',
  endTime: '14:30',
  endsNextDay: false,
  ...overrides,
});
const weekOf = (hotel: Hotel, monday: string) =>
  system((tx) =>
    tx.rosterWeek.findUniqueOrThrow({ where: { unitId_weekStart: { unitId: hotel.unitId, weekStart: new Date(`${monday}T00:00:00Z`) } } }),
  );
async function publishAs(ctx: AuthContext, hotel: Hotel, monday: string) {
  const week = await weekOf(hotel, monday);
  return publishWeeks(ctx, newId(), { unitId: hotel.unitId, weeks: [{ weekId: week.id, version: week.version }] });
}
/** The person's changes still waiting for confirmation in the database (not confirmed, not replaced). */
const openChanges = (employeeId: string) =>
  system((tx) =>
    tx.shiftChange.findMany({
      where: { employeeId, requiresAcknowledgment: true, acknowledgedAt: null, supersededById: null },
      orderBy: { createdAt: 'asc' },
    }),
  );
const changeRow = (id: string) =>
  system((tx) =>
    tx.shiftChange.findUniqueOrThrow({
      where: { id },
      select: { supersededById: true, acknowledgedAt: true, deadlineAt: true, reminderAt: true, deadlineExpiredAt: true },
    }),
  );
/** A published shift whose times then changed and were published again (at `when`, real time without it): one open confirmation. */
async function withOpenChange(
  hotel: Hotel,
  person: { employeeId: string },
  monday: string,
  offset: number,
  overrides: Partial<ShiftInput> = {},
  moved: Partial<ShiftInput> = { startTime: '10:00', endTime: '18:00' },
  when?: Date,
) {
  const made = await saveShift(await sa(), newId(), shiftIn(hotel, person.employeeId, plus(monday, offset), overrides));
  await publishAs(await sa(), hotel, monday);
  const after = await saveShift(await sa(), made.shift.id, {
    ...shiftIn(hotel, person.employeeId, plus(monday, offset), { ...overrides, ...moved }),
    version: made.shift.version,
  });
  await publishAs(when ? await at(superAdmin, when) : await sa(), hotel, monday);
  const [change] = await openChanges(person.employeeId);
  if (!change) throw new Error('setup: no open change');
  return { key: made.shift.id, shift: after.shift, change };
}
const reminderRows = (changeId: string) =>
  system((tx) =>
    tx.reminder.findMany({
      where: { entityType: 'ShiftChange', entityId: changeId },
      orderBy: { position: 'asc' },
      select: { purpose: true, state: true, cancelReason: true, fireAt: true },
    }),
  );
const remindersLine = async (changeId: string) =>
  (await reminderRows(changeId)).map((r) => `${r.purpose}=${r.state}${r.cancelReason ? `(${r.cancelReason})` : ''}`).join(',') || 'none';
const noticeCount = (changeId: string, event: string) =>
  system((tx) => tx.notification.count({ where: { entityId: changeId, eventTypeKey: event } }));

beforeAll(async () => {
  functionId = (await functionValues(['Rezeption'])).Rezeption as string;
  superAdmin = await createUser();
  await assignRole(superAdmin, 'SA');
  clearGrantCache();
  hotelE = await makeHotel('YCE', 2);
  hotelF = await makeHotel('YCF', 1);
});
beforeEach(() => clearGrantCache());
afterAll(async () => {
  await stopSenderBoss();
  await disconnectDb();
});

// ── P10-CX ───────────────────────────────────────────────────────────────

describe('P10-CX a cancelled exit revives a confirmation for a shift the latest publication removed', () => {
  /** C1 open for p on M+3; the exit on M+2 removes the draft shift; publish and cancel the exit in the order given. */
  const play = async (cancelFirst: boolean) => {
    const H = hotelE;
    const p = await staff(H);
    const m = nextMonday();
    const { key, change } = await withOpenChange(H, p, m, 3);
    const exit = await answer(setExitDate(await sa(), p.employeeId, { version: await version(p.employeeId), exitDate: plus(m, 2) }));
    clearGrantCache();
    const drafts = await system((tx) => tx.shift.count({ where: { employeeId: p.employeeId } }));
    let cancel = 'not yet';
    if (cancelFirst) cancel = await answer(cancelExit(await sa(), p.employeeId, { version: await version(p.employeeId) }));
    const publish = await answer(publishAs(await sa(), H, m));
    const v3 = await system((tx) =>
      tx.shiftChange.findMany({
        where: { employeeId: p.employeeId, rosterVersion: { versionNo: 3 } },
        select: { kind: true, requiresAcknowledgment: true },
      }),
    );
    if (!cancelFirst) cancel = await answer(cancelExit(await sa(), p.employeeId, { version: await version(p.employeeId) }));
    clearGrantCache();
    const row = await changeRow(change.id);
    const home = (await myOpenShiftChanges(await as(p.account))).map((r) => r.id);
    const adm = await rosterAcknowledgments(await sa(), H.unitId, m);
    const admState = adm.rows.find((r) => r.id === change.id)?.state ?? 'not listed';
    const week = await rosterWeek(await sa(), H.unitId, m);
    const shown = await myShift(await as(p.account), key).then(
      (v) =>
        `current=${v.current ? `${v.current.startTime}-${v.current.endTime}` : 'null (removed)'} change=${v.change?.kind}/${v.change?.state}${v.change?.id === change.id ? ' (C1)' : ''}`,
      (e: unknown) => code(e),
    );
    return {
      c1InHome: home.includes(change.id),
      admState,
      superseded: row.supersededById !== null,
      line: `setExitDate(M+2)=${exit} drafts left=${drafts} ${cancelFirst ? `cancelExit=${cancel} then publish=${publish}` : `publish=${publish} then cancelExit=${cancel}`} v3 lines=${v3.map((r) => `${r.kind}(asks=${r.requiresAcknowledgment})`).join(',') || 'none'} | C1 superseded=${row.supersededById !== null} | Home has C1=${home.includes(change.id)} (${home.length} items) | ADM-06 C1=${admState} counts=${JSON.stringify(adm.counts)} | week openConfirmations=${week.openConfirmations} | EMP-03 ${shown}`,
    };
  };

  it('P10-CX control: exit set and cancelled before the publication; the publication replaces C1', async () => {
    const c = await play(true);
    out(`P10-CX control ${c.line}`);
    expect({ superseded: c.superseded, c1InHome: c.c1InHome }, `control ${c.line}`).toEqual({ superseded: true, c1InHome: false });
  }, 90_000);

  it.fails(
    "P10-CX exit set, the publication sends the removal as a leaver's line, then the exit is cancelled: C1 does not wait again",
    async () => {
      const p = await play(false);
      out(`P10-CX probe ${p.line}`);
      expect({ c1InHome: p.c1InHome, admOpen: p.admState === 'OPEN' }, `P10-CX ${p.line}`).toEqual({ c1InHome: false, admOpen: false });
    },
    90_000,
  );
});

// ── P10-RX ───────────────────────────────────────────────────────────────

describe('P10-RX after a cancelled exit the skipped reminder and expiry stay lost', () => {
  /**
   * p's shift on D = M+3 14:00-20:00, published; moved to 15:00-21:00 and published at D 08:00, so the deadline is
   * D 14:00 and the reminder D 11:00. With `exit`, the exit on D-1 is set (real time), the reminders are fired at
   * `firstFire` while it stands, then it is cancelled; then the reminders are fired again past the deadline.
   */
  const play = async (exit: boolean, firstFire: 'reminder' | 'deadline') => {
    const H = hotelE;
    const p = await staff(H);
    const m = nextMonday();
    const D = plus(m, 3);
    const { change } = await withOpenChange(
      H,
      p,
      m,
      3,
      { startTime: '14:00', endTime: '20:00' },
      { startTime: '15:00', endTime: '21:00' },
      berlinDayTime(D, '08:00'),
    );
    const before = await changeRow(change.id);
    if (!before.deadlineAt || !before.reminderAt)
      throw new Error(`setup: deadline=${iso(before.deadlineAt)} reminder=${iso(before.reminderAt)}`);
    const only = { entityType: 'ShiftChange', entityId: change.id };
    let exitSet = 'no exit';
    if (exit) exitSet = await answer(setExitDate(await sa(), p.employeeId, { version: await version(p.employeeId), exitDate: plus(m, 2) }));
    const firstAt =
      firstFire === 'reminder' ? new Date(before.reminderAt.getTime() + 1_000) : new Date(before.deadlineAt.getTime() + 60_000);
    const first = await fireDueReminders({ now: firstAt, only });
    const afterFirst = await remindersLine(change.id);
    let cancel = 'no exit';
    if (exit) cancel = await answer(cancelExit(await sa(), p.employeeId, { version: await version(p.employeeId) }));
    clearGrantCache();
    const second = await fireDueReminders({ now: new Date(before.deadlineAt.getTime() + 120_000), only });
    await deliverNotifications();
    const row = await changeRow(change.id);
    const expired = await noticeCount(change.id, 'roster.ack.expired');
    const reminded = await noticeCount(change.id, 'roster.ack.reminder');
    const adm = await rosterAcknowledgments(await sa(), H.unitId, m);
    return {
      expired,
      reminded,
      expiredAt: row.deadlineExpiredAt,
      line: `deadline=${iso(before.deadlineAt)} reminder=${iso(before.reminderAt)} | exit=${exitSet} | fire at ${firstFire}${firstFire === 'reminder' ? '+1s' : '+1min'}: ${JSON.stringify(first)} rows=${afterFirst} | cancelExit=${cancel} | fire at deadline+2min: ${JSON.stringify(second)} rows=${await remindersLine(change.id)} | deadlineExpiredAt=${iso(row.deadlineExpiredAt)} roster.ack.expired=${expired} roster.ack.reminder=${reminded} | ADM-06 state=${adm.rows.find((r) => r.id === change.id)?.state}`,
    };
  };

  it('P10-RX control: without an exit, the reminder and the expiry both happen', async () => {
    const c = await play(false, 'reminder');
    out(`P10-RX control ${c.line}`);
    expect({ reminded: c.reminded > 0, expired: c.expired > 0 || c.expiredAt !== null }, `control ${c.line}`).toEqual({
      reminded: true,
      expired: true,
    });
  }, 90_000);

  it('P10-RX (a) exit set, fired at the reminder time, exit cancelled, fired past the deadline: the expiry happens', async () => {
    const a = await play(true, 'reminder');
    out(`P10-RX (a) ${a.line}`);
    expect(a.expired > 0 || a.expiredAt !== null, `P10-RX (a) ${a.line}`).toBe(true);
  }, 90_000);

  it.fails(
    'P10-RX (b) exit set, fired past the deadline, exit cancelled, fired again: the expiry happens',
    async () => {
      const b = await play(true, 'deadline');
      out(`P10-RX (b) ${b.line}`);
      expect(b.expired > 0 || b.expiredAt !== null, `P10-RX (b) ${b.line}`).toBe(true);
    },
    90_000,
  );
});

// ── P10-AL ───────────────────────────────────────────────────────────────

describe('P10-AL a held shift-change push still reaches a person who has left', () => {
  const client = { ip: '127.0.0.1', userAgent: 'vitest zzr10' };
  /** p with a push device (default push mode BUNDLED); an open change pushed; with `exit`, the exit before the shift's day. */
  const play = async (exit: boolean) => {
    const H = hotelE;
    const p = await staff(H);
    const session = await authTx((tx) => startSession(tx, { user: { id: p.account, kind: 'INTERNAL' }, method: 'PASSWORD', client }));
    await savePushSubscription(await as(p.account), session.sessionId, newId(), {
      endpoint: `https://fcm.googleapis.com/fcm/send/${newId()}`,
      p256dh: 'BPublicKeyOfTheDevice',
      auth: 'authSecret',
    });
    const m = nextMonday();
    const { change } = await withOpenChange(H, p, m, 3);
    await deliverNotifications();
    const deliveries = () =>
      system((tx) =>
        tx.notificationDelivery.findMany({
          where: { userId: p.account, channel: 'PUSH', notification: { entityId: change.id } },
          select: { state: true, dueAt: true, lastError: true, notification: { select: { eventTypeKey: true } } },
        }),
      );
    const queued = await deliveries();
    const first = queued[0];
    if (!first) throw new Error('setup: no push delivery for the change');
    let exitSet = 'no exit';
    if (exit) exitSet = await answer(setExitDate(await sa(), p.employeeId, { version: await version(p.employeeId), exitDate: plus(m, 2) }));
    clearGrantCache();
    const home = (await myOpenShiftChanges(await as(p.account))).map((r) => r.id);
    const sent = await sendDuePushes({ userId: p.account, now: new Date(first.dueAt.getTime() + 1_000) });
    const after = await deliveries();
    return {
      state: after[0]?.state,
      line: `delivery ${first.notification.eventTypeKey} queued as ${first.state} due ${iso(first.dueAt)} | exit=${exitSet} Home has the change=${home.includes(change.id)} | sendDuePushes(p, due+1s)=${JSON.stringify(sent)} | delivery now ${after.map((d) => `${d.state}${d.lastError ? `(${d.lastError})` : ''}`).join(',')}`,
    };
  };

  it('P10-AL control: without the exit the held push is sent', async () => {
    const c = await play(false);
    out(`P10-AL control ${c.line}`);
    expect(c.state, `control ${c.line}`).toBe('SENT');
  }, 90_000);

  it.fails(
    "P10-AL the exit set before the shift's day, then the held push is due: it is skipped",
    async () => {
      const p = await play(true);
      out(`P10-AL probe ${p.line}`);
      expect(p.state, `P10-AL ${p.line}`).toBe('SKIPPED');
    },
    90_000,
  );
});

// ── P10-HG ───────────────────────────────────────────────────────────────

describe('P10-HG a head is pointed at a confirmation whose shift their grid cannot show (A-3)', () => {
  /** A person of `personDep` with a shift planned in `shiftDep`, published, its start moved and published again. */
  const openIn = async (personDep: string, shiftDep: string) => {
    const H = hotelE;
    const p = await staff(H, personDep);
    const m = nextMonday();
    await withOpenChange(H, p, m, 2, { unitDepartmentId: shiftDep });
    return { p, m };
  };
  const look = async (who: { account: string }, m: string, p: { employeeId: string }) => {
    const view = await rosterWeek(await as(who.account), hotelE.unitId, m);
    const people = new Set(view.people.map((r) => r.employeeId));
    const shifts = view.shifts.map((s) => ({ employeeId: s.employeeId, open: s.openConfirmation }));
    const orphans = shifts.filter((s) => !people.has(s.employeeId));
    const acks = await rosterAcknowledgments(await as(who.account), hotelE.unitId, m, 'open');
    return {
      orphans: orphans.length,
      line: `people=${view.people.length} (p among them=${people.has(p.employeeId)}) shifts=${shifts.length} (p's=${shifts.filter((s) => s.employeeId === p.employeeId).length}, open-marked=${shifts.filter((s) => s.open).length}) shifts whose person is not in people=${orphans.length} | openConfirmations=${view.openConfirmations} ADM-06 open=${acks.counts.open}`,
    };
  };
  let hF: { account: string; employeeId: string };
  let hH: { account: string; employeeId: string };
  beforeAll(async () => {
    const [front, house] = hotelE.deps as [string, string];
    hF = await head(hotelE, front);
    hH = await head(hotelE, house);
  });

  it('P10-HG control: a Front person with a Front shift, seen by the Front head', async () => {
    const [front] = hotelE.deps as [string, string];
    const c = await openIn(front, front);
    const seen = await look(hF, c.m, c.p);
    out(`P10-HG control (Front head, Front person, Front shift): ${seen.line}`);
    expect(seen.orphans, `control ${seen.line}`).toBe(0);
  }, 90_000);

  it.fails(
    'P10-HG a Front person with a House shift and an open change, seen by the House head: every shift has its person in the grid',
    async () => {
      const [front, house] = hotelE.deps as [string, string];
      const d = await openIn(front, house);
      const seen = await look(hH, d.m, d.p);
      out(`P10-HG probe (House head, Front person, House shift): ${seen.line}`);
      expect(seen.orphans, `P10-HG ${seen.line}`).toBe(0);
    },
    90_000,
  );
});

// ── P10-XK ───────────────────────────────────────────────────────────────

describe('P10-XK a removed key of another hotel can be used again', () => {
  it.fails(
    'P10-XK K published in YCF, removed and published; saveShift(sa, K, a new shift in YCE); then which row K finds',
    async () => {
      // w works in YCF (home) and in YCE (an assignment and EMP there), so one person's K can be in both hotels.
      const w = await staff(hotelF);
      await addAssignment(await sa(), w.employeeId, newId(), {
        unitId: hotelE.unitId,
        unitDepartmentId: hotelE.deps[0] as string,
        functionValueId: functionId,
        effectiveFrom: day(-10),
      });
      await assignRole(w.account, 'EMP', hotelE.unitId);
      clearGrantCache();
      const m = nextMonday();
      const made = await saveShift(await sa(), newId(), shiftIn(hotelF, w.employeeId, plus(m, 2)));
      const K = made.shift.id;
      await publishAs(await sa(), hotelF, m);
      const removed = await answer(removeShift(await sa(), K, { version: made.shift.version }));
      const second = await answer(publishAs(await sa(), hotelF, m));
      // Controls: K again in its own hotel is refused; a new id in YCE works.
      const sameHotel = await answer(saveShift(await sa(), K, shiftIn(hotelF, w.employeeId, plus(m, 3))));
      const fresh = await answer(
        saveShift(await sa(), newId(), shiftIn(hotelE, w.employeeId, plus(m, 4), { startTime: '08:00', endTime: '12:00' })),
      );
      // Probe: K in the other hotel.
      const other = await answer(
        saveShift(await sa(), K, shiftIn(hotelE, w.employeeId, plus(m, 3), { startTime: '13:00', endTime: '17:00' })),
      );
      let afterLine = 'not published in YCE (the probe was refused)';
      if (other === 'ok') {
        const publishE = await answer(publishAs(await sa(), hotelE, m));
        const wctx = await as(w.account);
        const picked = await withScope(scopeOf(wctx), (tx) =>
          tx.publishedShift.findFirst({ where: { shiftKey: K }, select: { unitId: true, shiftDate: true, startTime: true } }),
        );
        const rows = await system((tx) => tx.publishedShift.findMany({ where: { shiftKey: K }, select: { unitId: true } }));
        const clock = await clockMessageAccess(wctx, 'Shift', K).then(String, code);
        const mine = await myShift(wctx, K).then(
          (v) =>
            `unit=${v.unitId === hotelE.unitId ? 'YCE' : v.unitId === hotelF.unitId ? 'YCF' : v.unitId} current=${v.current ? `${v.current.shiftDate} ${v.current.startTime}-${v.current.endTime}` : 'null'} change=${v.change?.kind ?? 'none'}/${v.change?.state ?? ''}`,
          code,
        );
        const name = (u: string | undefined) => (u === hotelE.unitId ? 'YCE' : u === hotelF.unitId ? 'YCF' : u);
        afterLine = `publish YCE=${publishE} | published rows with K: ${rows.map((r) => name(r.unitId)).join(',')} | clockMessageAccess's findFirst (w's scope) picks ${name(picked?.unitId)} ${picked ? `${picked.shiftDate.toISOString().slice(0, 10)} ${picked.startTime}` : ''}, answers ${clock} | myShift(w, K): ${mine}`;
      }
      const line = `YCF: removeShift(K)=${removed} publish v2=${second} | control saveShift(K, YCF)=${sameHotel} control saveShift(new id, YCE)=${fresh} | probe saveShift(K, YCE)=${other} | ${afterLine}`;
      out(`P10-XK ${line}`);
      expect(removed === 'ok' && second === 'ok' && sameHotel === 'INVALID_STATE:id.removed' && fresh === 'ok', `control ${line}`).toBe(
        true,
      );
      expect(other, `P10-XK ${line}`).toBe('INVALID_STATE:id.removed');
    },
    90_000,
  );
});
