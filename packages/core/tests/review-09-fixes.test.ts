// Review 09 fixes (docs/plans/review-09-fixes.md): the tests of each part beside the review's probes
// (`review-09-a.test.ts` to `-c`). Hotels ZZK (part 2, leavers), ZZL (part 2, after the start), ZZM (part 2, one
// department), ZZO (part 3, a removed shift's id), ZZP to ZZS (part 4, lock orders), ZZT to ZZZ and ZXW (part 5, fixes of
// review 08 that no test reached).
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  acknowledgeShiftChange,
  shiftModelApplyCandidates,
  addAssignment,
  AppError,
  applyShiftModel,
  buildAuthContext,
  cancelExit,
  changeHotelDirector,
  clearGrantCache,
  completeInvitationWithPassword,
  createDepartment,
  createEmployee,
  createRole,
  deactivateNow,
  departmentOverview,
  disconnectDb,
  draftAgainstPublished,
  getEmployee,
  grantRight,
  linkAccount,
  myOpenShiftChanges,
  myRoster,
  myShift,
  newId,
  offboardingOf,
  publishWeeks,
  removeShift,
  rosterAcknowledgments,
  rosterWeek,
  saveShift,
  setDepartmentHead,
  setExitDate,
  setRolePermissions,
  setUnitDepartment,
  signInWithPassword,
  type AuthContext,
  type ShiftInput,
} from '../src';
import { authTx } from '../src/modules/auth/session.service';
import { issueAccountToken } from '../src/modules/auth/tokens.service';
import { shiftChangeAccess } from '../src/modules/roster/confirmation.service';
import { shiftMinutes } from '../src/modules/roster/shift-models.service';
import { berlinDayTime, berlinTime } from '../src/platform/dates';
import { stopSenderBoss } from '../src/platform/jobs';
import { deliverNotifications } from '../src/testing';
import { holdLine, holdThen, isDatabaseError } from '../src/testing/hold';
import { assignRole, createUnit, createUser, createUserWithPassword, dayFromToday, functionValues, moduleLive, system } from './helpers';

const as = (userId: string) => buildAuthContext(userId);
const at = async (userId: string, now: Date): Promise<AuthContext> => ({ ...(await as(userId)), now });
const code = (error: unknown) => {
  if (error instanceof AppError) {
    const details = error.details?.map((d) => `${d.field}.${d.code}`).join(',');
    return details ? `${error.code}:${details}` : error.code;
  }
  return `non-app-error: ${String(error).slice(0, 200)}`;
};
const answer = (promise: Promise<unknown>) =>
  promise.then(
    () => 'ok',
    (error: unknown) => code(error),
  );
const tag = Date.now().toString(36).slice(-5);
const day = dayFromToday;
const plus = (d: string, days: number) => new Date(Date.parse(`${d}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
let weeksAhead = 3;
const nextMonday = () => {
  weeksAhead += 1;
  const d = new Date(`${day(7 * weeksAhead)}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return d.toISOString().slice(0, 10);
};

type Hotel = { unitId: string; deps: string[] };
let superAdmin: string;
let functionId: string;
let counter = 0;
let depCounter = 0;
const sa = () => as(superAdmin);

async function makeHotel(code: string, departments: number): Promise<Hotel> {
  const unitId = await createUnit(code);
  // A hotel made after the Super Admin's rights were cached is not among them yet.
  clearGrantCache();
  await moduleLive(unitId, ['roster', 'time'], superAdmin);
  const deps: string[] = [];
  for (let i = 0; i < departments; i += 1) {
    depCounter += 1;
    const made = await createDepartment(await sa(), newId(), {
      code: `R9F${depCounter}${tag}`.toUpperCase().slice(0, 10),
      name: `Abteilung R9F ${depCounter} ${tag}`,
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
    employeeNumber: `R9F-${tag}-${counter}`,
    firstName: 'Fix',
    lastName: `Neun ${counter}`,
    email: `r9f-${newId()}@example.test`,
    phone: '+49 331 555 9909',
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
/** A published shift whose start then moved and was published again: one open confirmation. */
async function withOpenChange(
  hotel: Hotel,
  person: { employeeId: string },
  monday: string,
  offset: number,
  overrides: Partial<ShiftInput> = {},
) {
  const made = await saveShift(await sa(), newId(), shiftIn(hotel, person.employeeId, plus(monday, offset), overrides));
  await publishAs(await sa(), hotel, monday);
  const moved = await saveShift(await sa(), made.shift.id, {
    ...shiftIn(hotel, person.employeeId, plus(monday, offset), { ...overrides, startTime: '10:00', endTime: '18:00' }),
    version: made.shift.version,
  });
  await publishAs(await sa(), hotel, monday);
  const [change] = await openChanges(person.employeeId);
  if (!change) throw new Error('setup: no open change');
  return { key: made.shift.id, shift: moved.shift, change };
}

beforeAll(async () => {
  functionId = (await functionValues(['Rezeption'])).Rezeption as string;
  superAdmin = await createUser();
  await assignRole(superAdmin, 'SA');
  clearGrantCache();
});
beforeEach(() => clearGrantCache());
afterAll(async () => {
  await stopSenderBoss();
  await disconnectDb();
});

describe("review 09 fixes, part 2: a leaver's open confirmation closes on every side (F-01, decision 2)", () => {
  it('EMP-02, EMP-03, Home, confirming, the week view and DH-01 leave it out; cancelling the exit makes it wait again', async () => {
    const H = await makeHotel('ZZK', 1);
    const dep = H.deps[0] as string;
    const p = await staff(H);
    const h = await head(H, dep);
    const m = nextMonday();
    const { key, change } = await withOpenChange(H, p, m, 3);
    // Control: before the exit, every side shows it waiting.
    expect((await myOpenShiftChanges(await as(p.account))).map((r) => r.id)).toEqual([change.id]);
    expect((await myShift(await as(p.account), key)).change?.state).toBe('OPEN');
    expect((await rosterWeek(await sa(), H.unitId, m)).openConfirmations).toBe(1);
    expect((await departmentOverview(await as(h.account), H.unitId)).departments.find((d) => d.id === dep)?.openConfirmations).toBe(1);

    // The exit on the day before the shift.
    expect(await answer(setExitDate(await sa(), p.employeeId, { version: await version(p.employeeId), exitDate: plus(m, 2) }))).toBe('ok');
    clearGrantCache();
    expect(await myOpenShiftChanges(await as(p.account))).toEqual([]);
    const roster = await myRoster(await as(p.account), { weekStart: m, unitId: H.unitId });
    expect(roster.open).toEqual([]);
    expect(roster.shifts.find((s) => s.key === key)?.openChangeId ?? null).toBeNull();
    const shown = await myShift(await as(p.account), key);
    expect(shown.change?.id).toBe(change.id);
    expect(shown.change?.state).toBe('LEFT');
    expect((await rosterWeek(await sa(), H.unitId, m)).openConfirmations).toBe(0);
    expect((await departmentOverview(await as(h.account), H.unitId)).departments.find((d) => d.id === dep)?.openConfirmations).toBe(0);
    // Confirming after the deadline is refused before anything is written: no "confirmed late" to anyone.
    const late = await at(p.account, new Date((change.deadlineAt as Date).getTime() + 60_000));
    expect(await answer(acknowledgeShiftChange(late, change.id))).toBe('INVALID_STATE:id.left');
    await deliverNotifications();
    const row = await system((tx) => tx.shiftChange.findUniqueOrThrow({ where: { id: change.id }, select: { acknowledgedAt: true } }));
    expect(row.acknowledgedAt).toBeNull();
    expect(await system((tx) => tx.notification.count({ where: { entityId: change.id, eventTypeKey: 'roster.ack.late' } }))).toBe(0);

    // Nothing was stored: cancelling the exit makes it wait again, and it can be confirmed.
    expect(await answer(cancelExit(await sa(), p.employeeId, { version: await version(p.employeeId) }))).toBe('ok');
    clearGrantCache();
    expect((await myOpenShiftChanges(await as(p.account))).map((r) => r.id)).toEqual([change.id]);
    expect(await answer(acknowledgeShiftChange(await as(p.account), change.id))).toBe('ok');
  }, 90_000);
});

describe('review 09 fixes, part 2: a change after the shift has started (F-03, decision 4)', () => {
  /** p's shift on D = M+2 14:00-20:00 published at T0 (Tuesday 12:00), then its start moved to 13:00 and published (C2 open). */
  async function started(H: Hotel) {
    const p = await staff(H);
    const m = nextMonday();
    const D = plus(m, 2);
    const t0 = berlinDayTime(plus(m, 1), '12:00');
    const s1 = await saveShift(await at(superAdmin, t0), newId(), shiftIn(H, p.employeeId, D, { startTime: '14:00', endTime: '20:00' }));
    await publishAs(await at(superAdmin, t0), H, m);
    const s2 = await saveShift(await at(superAdmin, t0), s1.shift.id, {
      ...shiftIn(H, p.employeeId, D, { startTime: '13:00', endTime: '20:00' }),
      version: s1.shift.version,
    });
    await publishAs(await at(superAdmin, t0), H, m);
    const [c2] = await openChanges(p.employeeId);
    if (!c2) throw new Error('setup: C2 not open');
    await deliverNotifications();
    return { p, m, D, key: s1.shift.id, s2, c2, t1: berlinDayTime(D, '13:30') };
  }
  const toldAfter = (account: string, since: Date) =>
    system((tx) =>
      tx.notification.findMany({
        where: { recipientUserId: account, createdAt: { gt: since }, eventTypeKey: { startsWith: 'roster.shift.' } },
        select: { eventTypeKey: true, params: true },
      }),
    );

  it('a new start after the begin replaces the open confirmation and tells the person it changed after it began', async () => {
    const H = await makeHotel('ZZL', 1);
    const s = await started(H);
    const before = new Date();
    await saveShift(await at(superAdmin, s.t1), s.key, {
      ...shiftIn(H, s.p.employeeId, s.D, { startTime: '09:00', endTime: '20:00' }),
      version: s.s2.shift.version,
    });
    await publishAs(await at(superAdmin, s.t1), H, s.m);
    await deliverNotifications();
    const c2 = await system((tx) => tx.shiftChange.findUniqueOrThrow({ where: { id: s.c2.id }, select: { supersededById: true } }));
    expect(c2.supersededById).not.toBeNull();
    const told = await toldAfter(s.p.account, before);
    expect(told.map((n) => n.eventTypeKey)).toEqual(['roster.shift.changed-started']);
    expect(told[0]?.params).toMatchObject({ kind: 'changed', times: '09:00–20:00' });
    // The replaced confirmation answers "replaced" and alerts nobody.
    expect(await answer(acknowledgeShiftChange(await at(s.p.account, s.t1), s.c2.id))).toBe('INVALID_STATE');
  }, 90_000);

  it('a removal after the begin replaces it too and says the shift is cancelled; a note keeps it open (review 08, F-04)', async () => {
    const H = await makeHotel('ZZN', 1);
    const s = await started(H);
    const before = new Date();
    await removeShift(await at(superAdmin, s.t1), s.key, { version: s.s2.shift.version });
    await publishAs(await at(superAdmin, s.t1), H, s.m);
    await deliverNotifications();
    expect((await openChanges(s.p.employeeId)).length).toBe(0);
    const told = await toldAfter(s.p.account, before);
    expect(told.map((n) => n.eventTypeKey)).toEqual(['roster.shift.changed-started']);
    expect(told[0]?.params).toMatchObject({ kind: 'removed' });

    // Control: a note after the begin is information; the earlier confirmation stays open and the person is told so.
    const n = await started(H);
    const since = new Date();
    await saveShift(await at(superAdmin, n.t1), n.key, {
      ...shiftIn(H, n.p.employeeId, n.D, { startTime: '13:00', endTime: '20:00', internalNote: 'Schlüssel' }),
      version: n.s2.shift.version,
    });
    await publishAs(await at(superAdmin, n.t1), H, n.m);
    await deliverNotifications();
    expect((await openChanges(n.p.employeeId)).map((r) => r.id)).toEqual([n.c2.id]);
    expect((await toldAfter(n.p.account, since)).map((x) => x.eventTypeKey)).toEqual(['roster.shift.changed-info-open']);
  }, 90_000);
});

describe('review 09 fixes, part 2: one department per confirmation (F-08, fixes decision 2)', () => {
  it('a shift moved to another department by an information change takes its open confirmation along', async () => {
    const H = await makeHotel('ZZM', 2);
    const [a1, a2] = H.deps as [string, string];
    const h1 = await head(H, a1);
    const h2 = await head(H, a2);
    const p = await staff(H, a1);
    const m = nextMonday();
    const { key, shift, change } = await withOpenChange(H, p, m, 2);
    const seen = async (who: { account: string }) => ({
      week: (await rosterWeek(await as(who.account), H.unitId, m)).openConfirmations,
      adm06: (await rosterAcknowledgments(await as(who.account), H.unitId, m, 'open')).counts.open,
      dh01: (await departmentOverview(await as(who.account), H.unitId)).departments.reduce((n, d) => n + d.openConfirmations, 0),
      access: await answer(shiftChangeAccess(await as(who.account), change.id)),
    });
    // Control: in A1, the head of A1 sees it everywhere, the head of A2 nowhere.
    expect(await seen(h1)).toEqual({ week: 1, adm06: 1, dh01: 1, access: 'ok' });
    expect(await seen(h2)).toEqual({ week: 0, adm06: 0, dh01: 0, access: 'NOT_FOUND' });
    // The shift moves to A2 (information: the confirmation stays open) and is published.
    await saveShift(await sa(), key, {
      ...shiftIn(H, p.employeeId, plus(m, 2), { startTime: '10:00', endTime: '18:00', unitDepartmentId: a2 }),
      version: shift.version,
    });
    await publishAs(await sa(), H, m);
    expect((await openChanges(p.employeeId)).map((r) => r.id)).toEqual([change.id]);
    expect(await seen(h1)).toEqual({ week: 0, adm06: 0, dh01: 0, access: 'NOT_FOUND' });
    expect(await seen(h2)).toEqual({ week: 1, adm06: 1, dh01: 1, access: 'ok' });
  }, 90_000);
});

describe("review 09 fixes, part 3: a removed shift's id is not used again (F-02, decision 3)", () => {
  it('a new shift under the id of a removed published shift is refused; a new id works; the same id twice still answers the shift', async () => {
    const H = await makeHotel('ZZO', 1);
    const p = await staff(H);
    const m = nextMonday();
    const made = await saveShift(await sa(), newId(), shiftIn(H, p.employeeId, plus(m, 2)));
    // X-19: the same id again without a version answers the shift as it is.
    const again = await saveShift(await sa(), made.shift.id, shiftIn(H, p.employeeId, plus(m, 2)));
    expect(again.shift.version).toBe(made.shift.version);
    await publishAs(await sa(), H, m);
    expect(await answer(removeShift(await sa(), made.shift.id, { version: made.shift.version }))).toBe('ok');
    // Under its id, on its own day or another: refused, and nothing is written.
    const before = (await weekOf(H, m)).version;
    expect(await answer(saveShift(await sa(), made.shift.id, shiftIn(H, p.employeeId, plus(m, 2))))).toBe('INVALID_STATE:id.removed');
    expect(await answer(saveShift(await sa(), made.shift.id, shiftIn(H, p.employeeId, plus(m, 3))))).toBe('INVALID_STATE:id.removed');
    expect((await weekOf(H, m)).version).toBe(before);
    // A new id is the way: the next publication sends the removal and the addition.
    expect(await answer(saveShift(await sa(), newId(), shiftIn(H, p.employeeId, plus(m, 3))))).toBe('ok');
    expect(await answer(publishAs(await sa(), H, m))).toBe('ok');
    const kinds = await system((tx) =>
      tx.shiftChange.findMany({
        where: { employeeId: p.employeeId, rosterVersion: { versionNo: 2 } },
        select: { kind: true, shiftKey: true },
      }),
    );
    expect(kinds.find((r) => r.shiftKey === made.shift.id)?.kind).toBe('REMOVED');
    expect(kinds.filter((r) => r.kind === 'ADDED')).toHaveLength(1);
    // A draft never published holds no published key: removed, its id may be used again.
    const draft = await saveShift(await sa(), newId(), shiftIn(H, p.employeeId, plus(m, 4)));
    await removeShift(await sa(), draft.shift.id, { version: draft.shift.version });
    expect(await answer(saveShift(await sa(), draft.shift.id, shiftIn(H, p.employeeId, plus(m, 4))))).toBe('ok');
  }, 60_000);
});

describe('review 09 fixes, part 3: a time that happens twice in October is its first occurrence (F-05, decision 6)', () => {
  it('berlinDayTime on both clock-change nights, and the real minutes of shifts across the October hour', () => {
    const instant = (d: string, t: string) => berlinDayTime(d, t).toISOString();
    // October: 02:00 to 02:59 come twice; the first is summer time (UTC+2).
    expect(instant('2027-10-31', '01:30')).toBe('2027-10-30T23:30:00.000Z');
    expect(instant('2027-10-31', '02:00')).toBe('2027-10-31T00:00:00.000Z');
    expect(instant('2027-10-31', '02:30')).toBe('2027-10-31T00:30:00.000Z');
    expect(instant('2027-10-31', '02:59')).toBe('2027-10-31T00:59:00.000Z');
    expect(instant('2027-10-31', '03:00')).toBe('2027-10-31T02:00:00.000Z');
    expect(instant('2026-10-25', '02:30')).toBe('2026-10-25T00:30:00.000Z');
    // March: 02:00 to 02:59 do not happen; the answer is as before and shows another time, so callers refuse it.
    expect(instant('2027-03-28', '01:59')).toBe('2027-03-28T00:59:00.000Z');
    expect(instant('2027-03-28', '02:30')).toBe('2027-03-28T01:30:00.000Z');
    expect(berlinTime(berlinDayTime('2027-03-28', '02:30'))).toBe('03:30');
    expect(instant('2027-03-28', '03:00')).toBe('2027-03-28T01:00:00.000Z');
    // Ordinary days, summer and winter.
    expect(instant('2027-06-15', '12:00')).toBe('2027-06-15T10:00:00.000Z');
    expect(instant('2027-01-15', '12:00')).toBe('2027-01-15T11:00:00.000Z');
    // Shifts: 01:30 to 02:30 is one real hour; 18:00 to 02:30 the next morning eight and a half; 01:30 to 03:30 three;
    // the night shifts across the two changes as review 08 fixed them.
    expect(shiftMinutes('2027-10-31', '01:30', '02:30', false)).toBe(60);
    expect(shiftMinutes('2027-10-30', '18:00', '02:30', true)).toBe(510);
    expect(shiftMinutes('2027-10-31', '01:30', '03:30', false)).toBe(180);
    expect(shiftMinutes('2027-10-30', '22:00', '06:00', true)).toBe(540);
    expect(shiftMinutes('2027-03-27', '22:00', '06:00', true)).toBe(420);
  });
});

// Part 4 (F-09, decision 7): the person's lock takes the lowest id first everywhere. Each pair is played with the hold
// (`holdThen`): the holder takes the lower id's lock, the call is seen waiting, then the holder takes the second row in
// the order the other writer uses. With the call's order wrong the two meet in a deadlock.
describe("review 09 fixes, part 4: the person's lock first, lowest id first, on the pairs review 09 found (F-09, decision 7)", () => {
  const LOCK_USER = 'SELECT 1 AS locked FROM users WHERE id = $1 FOR NO KEY UPDATE';
  const client = { ip: '127.0.0.1', userAgent: 'Mozilla/5.0 review-09-fixes' };
  const fresh = () => ({ stepUpAt: new Date() });

  it('Group structure takes the old and the new director, lowest id first, before it ends or gives a role', async () => {
    /** A hotel with director D; T, made before D (the lower id), is named next. */
    const hotelWithDirector = async (code: string) => {
      const unitId = await createUnit(code);
      const next = await createUser();
      const now = await createUser();
      await assignRole(now, 'LA', unitId);
      clearGrantCache();
      return { unitId, next, now };
    };
    // Control: the holder commits after T's account.
    const c = await hotelWithDirector('ZZP');
    const control = await holdThen(
      [LOCK_USER, [c.next]],
      async () => changeHotelDirector(await sa(), fresh(), c.unitId, { userId: c.next, acting: false }),
      null,
    );
    // The pair: the holder takes T's account, then D's.
    const d = await hotelWithDirector('ZZQ');
    const ctx = await sa();
    const probe = await holdThen(
      [LOCK_USER, [d.next]],
      () => changeHotelDirector(ctx, fresh(), d.unitId, { userId: d.next, acting: false }),
      [LOCK_USER, [d.now]],
    );
    const line = `control: ${holdLine(control)} | pair: ${holdLine(probe)}`;
    expect(c.next < c.now && d.next < d.now && control.waited && control.call === 'ok' && probe.waited, line).toBe(true);
    expect({ call: probe.call, holder: isDatabaseError(probe.second) }, line).toEqual({ call: 'ok', holder: false });
  }, 90_000);

  it('a wrong password at the limit takes the person before the password row (the order of a password change)', async () => {
    const password = 'correct horse battery r9f';
    /** An account one wrong attempt before the lock. */
    const atTheLimit = async () => {
      const user = await createUserWithPassword(password);
      for (let tries = 0; tries < 20; tries += 1) {
        const left = /attemptsLeft\.(\d+)/.exec(await answer(signInWithPassword({ email: user.email, password: 'wrong r9f', client })));
        if (left?.[1] === '1') return user;
      }
      throw new Error('setup: never one attempt left');
    };
    const c = await atTheLimit();
    const control = await holdThen([LOCK_USER, [c.id]], () => signInWithPassword({ email: c.email, password: 'wrong r9f', client }), null);
    const d = await atTheLimit();
    const probe = await holdThen([LOCK_USER, [d.id]], () => signInWithPassword({ email: d.email, password: 'wrong r9f', client }), [
      'UPDATE password_credentials SET changed_at = changed_at WHERE user_id = $1',
      [d.id],
    ]);
    const line = `control: ${holdLine(control)} | pair: ${holdLine(probe)}`;
    expect(control.waited && control.call.startsWith('LOGIN_TEMPORARILY_LOCKED') && probe.waited, line).toBe(true);
    expect({ locked: probe.call.startsWith('LOGIN_TEMPORARILY_LOCKED'), holder: isDatabaseError(probe.second) }, line).toEqual({
      locked: true,
      holder: false,
    });
  }, 90_000);

  it("accepting an invitation with a password takes the person before the link (the order of the invitation's mail)", async () => {
    const chosen = 'a chosen horse battery r9f';
    const invited = async () => {
      const id = await createUser();
      await system((tx) => tx.user.update({ where: { id }, data: { status: 'INVITED' } }));
      const { secret } = await authTx((tx) => issueAccountToken(tx, id, 'INVITATION', { now: new Date() }));
      return { id, secret };
    };
    const c = await invited();
    const control = await holdThen(
      [LOCK_USER, [c.id]],
      () => completeInvitationWithPassword({ token: c.secret, password: chosen, passwordRepeat: chosen, client }),
      null,
    );
    const d = await invited();
    const probe = await holdThen(
      [LOCK_USER, [d.id]],
      () => completeInvitationWithPassword({ token: d.secret, password: chosen, passwordRepeat: chosen, client }),
      ['UPDATE account_tokens SET used_at = used_at WHERE user_id = $1', [d.id]],
    );
    const line = `control: ${holdLine(control)} | pair: ${holdLine(probe)}`;
    expect(control.waited && control.call === 'ok' && probe.waited, line).toBe(true);
    expect({ call: probe.call, holder: isDatabaseError(probe.second) }, line).toEqual({ call: 'ok', holder: false });
  }, 90_000);

  it("changing a custom role's rights takes its holders before the role (the order of giving the role)", async () => {
    const unitId = await createUnit('ZZR');
    const base = (await system((tx) => tx.role.findUniqueOrThrow({ where: { key: 'AST' }, select: { id: true } }))).id;
    /** A custom role held by P in the hotel. */
    const heldRole = async () => {
      const roleId = newId();
      const made = await createRole(await sa(), roleId, {
        name: `R9F Rolle ${roleId.slice(-8)}`,
        basedOnRoleId: base,
        permissionKeys: ['technology.ticket_view'],
      });
      const holder = await createUser();
      await system((tx) =>
        tx.roleAssignment.create({
          data: { id: newId(), userId: holder, roleId, scopeType: 'UNIT', scopeUnitId: unitId, assignedById: superAdmin },
        }),
      );
      clearGrantCache();
      return { roleId, version: made.version, holder };
    };
    const keys = ['technology.ticket_view', 'notices.read'];
    const c = await heldRole();
    const control = await holdThen(
      [LOCK_USER, [c.holder]],
      async () => setRolePermissions(await sa(), c.roleId, { version: c.version, permissionKeys: keys }),
      null,
    );
    const d = await heldRole();
    const ctx = await sa();
    const probe = await holdThen(
      [LOCK_USER, [d.holder]],
      () => setRolePermissions(ctx, d.roleId, { version: d.version, permissionKeys: keys }),
      ['SELECT 1 AS locked FROM roles WHERE id = $1 FOR SHARE', [d.roleId]],
    );
    const line = `control: ${holdLine(control)} | pair: ${holdLine(probe)}`;
    expect(control.waited && control.call === 'ok' && probe.waited, line).toBe(true);
    expect({ call: probe.call, holder: isDatabaseError(probe.second) }, line).toEqual({ call: 'ok', holder: false });
  }, 90_000);
});

describe('review 09 fixes, part 5: fixes of review 08 that no test reached (F-13)', () => {
  /** A person whose home is A, who also works in B from 10 days ago; their account holds a role in A only. */
  async function inTwoHotels(a: Hotel, b: Hotel) {
    const p = await staff(a);
    await addAssignment(await sa(), p.employeeId, newId(), {
      unitId: b.unitId,
      unitDepartmentId: b.deps[0] as string,
      functionValueId: functionId,
      effectiveFrom: day(-10),
    });
    clearGrantCache();
    return p;
  }
  /** The director of A alone (sees nothing of B), with `admin.users_manage` given by hand in A for "deactivate now". */
  async function directorOf(a: Hotel, usersManage = false) {
    const director = await createUser();
    await assignRole(director, 'LA', a.unitId);
    clearGrantCache();
    if (usersManage)
      await grantRight(await sa(), { stepUpAt: new Date() }, director, newId(), {
        permissionKey: 'admin.users_manage',
        effect: 'GRANT',
        scopeType: 'UNIT',
        scopeUnitId: a.unitId,
        recordScope: 'ALL',
        validTo: day(20),
        reason: 'Review 09 fixes, part 5',
      });
    clearGrantCache();
    return director;
  }
  const draftDays = async (employeeId: string, hotel: Hotel) =>
    (
      await system((tx) =>
        tx.shift.findMany({ where: { employeeId, unitId: hotel.unitId }, orderBy: { shiftDate: 'asc' }, select: { shiftDate: true } }),
      )
    ).map((row) => row.shiftDate.toISOString().slice(0, 10));

  it("an exit set by the home hotel's director removes the drafts in the other hotel and counts what is still published there", async () => {
    const a = await makeHotel('ZZT', 1);
    const b = await makeHotel('ZZU', 1);
    const p = await inTwoHotels(a, b);
    const director = await directorOf(a);
    const m = nextMonday();
    await saveShift(await sa(), newId(), shiftIn(b, p.employeeId, m));
    await saveShift(await sa(), newId(), shiftIn(b, p.employeeId, plus(m, 3)));
    await publishAs(await sa(), b, m);
    await saveShift(await sa(), newId(), shiftIn(a, p.employeeId, plus(m, 3)));
    // The director of A sees nothing of B: no week, no shift.
    const seesB = await answer(rosterWeek(await as(director), b.unitId, m));
    const exit = await answer(
      setExitDate(await as(director), p.employeeId, { version: await version(p.employeeId), exitDate: plus(m, 1) }),
    );
    const count = (await offboardingOf(await as(director), p.employeeId)).checks.find((check) => check.key === 'shifts')?.count;
    expect({ seesB, exit, a: await draftDays(p.employeeId, a), b: await draftDays(p.employeeId, b), count }).toEqual({
      seesB: 'UNIT_OUT_OF_SCOPE',
      exit: 'ok',
      a: [],
      // The exit day itself is a working day; the shift after it goes from B's draft.
      b: [m],
      // Published in B and not yet published as removed: still counted for the director of A.
      count: 1,
    });
  });

  it('"deactivate now" by the home hotel\'s director ends the head and the shifts in the other hotel', async () => {
    const a = await makeHotel('ZZV', 1);
    const b = await makeHotel('ZZW', 1);
    const p = await inTwoHotels(a, b);
    const director = await directorOf(a, true);
    // Head of B's department, set by B's director: a director may not give profiles, so the account gets no role in B
    // and stays in the area of A's director (the area check lets the call through).
    const directorB = await directorOf(b);
    const headed = await setDepartmentHead(await as(directorB), newId(), {
      unitDepartmentId: b.deps[0] as string,
      employeeId: p.employeeId,
      effectiveFrom: day(0),
    });
    const m = nextMonday();
    await saveShift(await sa(), newId(), shiftIn(b, p.employeeId, plus(m, 2)));
    const done = await answer(deactivateNow(await as(director), p.employeeId, { version: await version(p.employeeId), reason: 'Probe' }));
    const heads = await system((tx) => tx.departmentHead.findMany({ where: { employeeId: p.employeeId }, select: { effectiveTo: true } }));
    expect({
      profilesPending: headed.profilesPending,
      done,
      headsInB: heads.length,
      headEnded: heads.every((row) => row.effectiveTo !== null),
      b: await draftDays(p.employeeId, b),
    }).toEqual({ profilesPending: true, done: 'ok', headsInB: 1, headEnded: true, b: [] });
  });

  it('a head compares draft and published for the departments they head only', async () => {
    const h = await makeHotel('ZZX', 2);
    const [front, house] = h.deps as [string, string];
    const theHead = await head(h, front);
    const f = await staff(h, front);
    const o = await staff(h, house);
    const m = nextMonday();
    const fs = await saveShift(await sa(), newId(), shiftIn(h, f.employeeId, plus(m, 1), { unitDepartmentId: front }));
    const os = await saveShift(await sa(), newId(), shiftIn(h, o.employeeId, plus(m, 1), { unitDepartmentId: house }));
    await publishAs(await sa(), h, m);
    await saveShift(await sa(), fs.shift.id, {
      ...shiftIn(h, f.employeeId, plus(m, 1), { unitDepartmentId: front, startTime: '07:00' }),
      version: fs.shift.version,
    });
    await saveShift(await sa(), os.shift.id, {
      ...shiftIn(h, o.employeeId, plus(m, 1), { unitDepartmentId: house, startTime: '07:00' }),
      version: os.shift.version,
    });
    const people = async (ctx: AuthContext) => (await draftAgainstPublished(ctx, h.unitId, m)).changes.map((c) => c.employeeId).sort();
    expect({ head: await people(await as(theHead.account)), admin: await people(await sa()) }).toEqual({
      head: [f.employeeId],
      admin: [f.employeeId, o.employeeId].sort(),
    });
  });

  it('a model application under an id another hotel used answers "not found"; a new id applies', async () => {
    const a = await makeHotel('ZZY', 1);
    const b = await makeHotel('ZZZ', 1);
    const frueh = (
      await system((tx) =>
        tx.masterValue.findFirstOrThrow({ where: { listKey: 'shift-model', unitId: null, label: 'Früh' }, select: { id: true } }),
      )
    ).id;
    const m = nextMonday();
    const drafted = async (hotel: Hotel) => {
      const p = await staff(hotel);
      return (
        await saveShift(
          await sa(),
          newId(),
          shiftIn(hotel, p.employeeId, plus(m, 2), { shiftModelValueId: frueh, startTime: '07:00', endTime: '15:00' }),
        )
      ).shift;
    };
    const inA = await drafted(a);
    const inB = await drafted(b);
    const id = newId();
    const apply = async (hotel: Hotel, shift: { id: string; version: number }, applicationId: string) =>
      answer(
        applyShiftModel(await sa(), applicationId, {
          unitId: hotel.unitId,
          valueId: frueh,
          shifts: [{ id: shift.id, version: shift.version }],
        }),
      );
    expect({
      a: await apply(a, inA, id),
      bSameId: await apply(b, inB, id),
      bNewId: await apply(b, inB, newId()),
    }).toEqual({ a: 'ok', bSameId: 'NOT_FOUND', bNewId: 'ok' });
  });

  // X-21 (review 09, F-13): the leaver of probe P-RX loses the shift before "apply" sees it, so the probe no longer
  // reaches "works in this hotel" there; a draft written before the fix (straight into the table) does.
  it('"apply" asks "works in this hotel": a leaver\'s draft from before the fix is not offered and is refused', async () => {
    const h = await makeHotel('ZXW', 1);
    const leaver = await staff(h);
    const colleague = await staff(h);
    const frueh = (
      await system((tx) =>
        tx.masterValue.findFirstOrThrow({ where: { listKey: 'shift-model', unitId: null, label: 'Früh' }, select: { id: true } }),
      )
    ).id;
    const m = nextMonday();
    const off = { shiftModelValueId: frueh, startTime: '07:00', endTime: '15:00' };
    const theirs = (await saveShift(await sa(), newId(), shiftIn(h, colleague.employeeId, plus(m, 2), off))).shift;
    await setExitDate(await sa(), leaver.employeeId, { version: await version(leaver.employeeId), exitDate: m });
    const week = await weekOf(h, m);
    const legacy = newId();
    await system((tx) =>
      tx.shift.create({
        data: {
          id: legacy,
          unitId: h.unitId,
          rosterWeekId: week.id,
          shiftKey: legacy,
          employeeId: leaver.employeeId,
          shiftDate: new Date(`${plus(m, 2)}T00:00:00Z`),
          startTime: '07:00',
          endTime: '15:00',
          endsNextDay: false,
          plannedMinutes: 480,
          shiftModelValueId: frueh,
          shiftModelName: 'Früh',
          unitDepartmentId: h.deps[0] as string,
          createdById: superAdmin,
          updatedById: superAdmin,
        },
      }),
    );
    const offered = (await shiftModelApplyCandidates(await sa(), frueh, h.unitId)).candidates.map((row) => row.id);
    const apply = async (shifts: { id: string; version: number }[]) =>
      answer(applyShiftModel(await sa(), newId(), { unitId: h.unitId, valueId: frueh, shifts }));
    expect({
      offeredTheirs: offered.includes(theirs.id),
      offeredLegacy: offered.includes(legacy),
      both: await apply([
        { id: theirs.id, version: theirs.version },
        { id: legacy, version: 1 },
      ]),
      theirs: await apply([{ id: theirs.id, version: theirs.version }]),
    }).toEqual({ offeredTheirs: true, offeredLegacy: false, both: 'VALIDATION_ERROR:employeeId.not_in_hotel', theirs: 'ok' });
  });
});
