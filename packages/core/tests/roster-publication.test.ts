// Build step 5, part 2 (docs/plans/roster.md, rules R-6, R-8 to R-13, R-19, R-20): publication, the employees'
// week, confirmation of changes, the deadline and its reminders, the admins' list.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  acknowledgeShiftChange,
  AppError,
  buildAuthContext,
  clearGrantCache,
  createDepartment,
  createEmployee,
  deadlineOf,
  disconnectDb,
  linkAccount,
  myOpenShiftChanges,
  myRoster,
  myShift,
  newId,
  publicationPreview,
  publishWeeks,
  rosterAcknowledgments,
  rosterWeek,
  saveShift,
  setUnitDepartment,
  setWorkingTimeModelValues,
  type AuthContext,
  type ShiftInput,
} from '../src';
import { fireDueReminders } from '../src/platform/notifications/reminders.service';
import { stopSenderBoss } from '../src/platform/jobs';
import { deliverNotifications } from '../src/testing';
import { holdLine, holdThen } from '../src/testing/hold';
import { assignRole, createUnit, createUser, dayFromToday, functionValues, moduleLive, readerOfTwoHotels, system } from './helpers';

const code = (error: unknown) => {
  if (!(error instanceof AppError)) return `non-app-error: ${String(error).slice(0, 200)}`;
  const detail = error.details?.[0];
  return detail && error.code === 'VALIDATION_ERROR' ? `${error.code}:${detail.field}.${detail.code}` : error.code;
};
const answer = (promise: Promise<unknown>) => promise.then(() => 'ok', code);
const tag = Date.now().toString(36).slice(-5);
const as = (userId: string) => buildAuthContext(userId);
const at = async (userId: string, now: Date): Promise<AuthContext> => ({ ...(await as(userId)), now });
const HOUR = 3_600_000;
let unitA: string;
let unitB: string;
let superAdmin: string;
let director: string;
let reader: string;
let depA: string;
let functionId: string;
let counter = 0;

/** An employee of hotel A with an account of their own (EMP), so they read the roster and confirm. */
async function staff(firstName: string) {
  counter += 1;
  const account = await createUser();
  await assignRole(account, 'EMP', unitA);
  const sa = await as(superAdmin);
  const employee = await createEmployee(sa, newId(), {
    employeeNumber: `RP-${tag}-${counter}`,
    firstName,
    lastName: `Plan ${tag}`,
    email: `rp-${newId()}@example.test`,
    phone: '+49 331 555 8181',
    entryDate: dayFromToday(-100),
    unitId: unitA,
    unitDepartmentId: depA,
    functionValueId: functionId,
  });
  await linkAccount(sa, employee.id, { version: employee.version, userId: account });
  clearGrantCache();
  return { account, employeeId: employee.id };
}

/** A Monday some weeks ahead, its own for each test. */
let weeksAhead = 2;
const nextMonday = () => {
  weeksAhead += 1;
  const day = new Date(`${dayFromToday(7 * weeksAhead)}T00:00:00Z`);
  day.setUTCDate(day.getUTCDate() - ((day.getUTCDay() + 6) % 7));
  return day.toISOString().slice(0, 10);
};
const plus = (day: string, days: number) => new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const shift = (employeeId: string, shiftDate: string, overrides: Partial<ShiftInput> = {}): ShiftInput => ({
  unitId: unitA,
  employeeId,
  shiftDate,
  startTime: '06:30',
  endTime: '14:30',
  endsNextDay: false,
  ...overrides,
});
async function weekOf(monday: string) {
  return system((tx) =>
    tx.rosterWeek.findUniqueOrThrow({ where: { unitId_weekStart: { unitId: unitA, weekStart: new Date(`${monday}T00:00:00Z`) } } }),
  );
}
async function publish(
  monday: string,
  by = director,
  extra: { deadlineMode?: 'BEFORE_SHIFT_START' | 'HOURS_BEFORE_SHIFT'; deadlineHours?: number } = {},
) {
  const week = await weekOf(monday);
  return publishWeeks(await as(by), newId(), { unitId: unitA, weeks: [{ weekId: week.id, version: week.version }], ...extra });
}

beforeAll(async () => {
  functionId = (await functionValues(['Rezeption'])).Rezeption as string;
  unitA = await createUnit('RPA');
  unitB = await createUnit('RPB');
  superAdmin = await createUser();
  await assignRole(superAdmin, 'SA');
  director = await createUser();
  await assignRole(director, 'LA', unitA);
  clearGrantCache();
  for (const unit of [unitA, unitB]) await moduleLive(unit, ['roster', 'time'], superAdmin);
  const department = await createDepartment(await as(superAdmin), newId(), {
    code: `RP${tag}`.toUpperCase().slice(0, 10),
    name: `Front ${tag}`,
  });
  depA = (await setUnitDepartment(await as(superAdmin), unitA, department.id, true)).inUnit?.unitDepartmentId as string;
  await setUnitDepartment(await as(superAdmin), unitB, department.id, true);
  reader = await readerOfTwoHotels(unitB, unitA);
  clearGrantCache();
});
beforeEach(() => clearGrantCache());
afterAll(async () => {
  await stopSenderBoss();
  await disconnectDb();
});

describe('the first publication (R-8, R-13) and what employees read (R-2, R-20)', () => {
  it('drafts stay hidden until published; then everyone with a shift is told, colleagues read the week without notes', async () => {
    const anna = await staff('Anna');
    const ben = await staff('Ben');
    const monday = nextMonday();
    await saveShift(await as(director), newId(), shift(anna.employeeId, monday, { internalNote: `Schlüssel ${tag}` }));
    await saveShift(await as(director), newId(), shift(anna.employeeId, plus(monday, 1)));
    await saveShift(
      await as(director),
      newId(),
      shift(ben.employeeId, monday, { startTime: '14:00', endTime: '22:00', internalNote: `Ben ${tag}` }),
    );
    const before = await myRoster(await as(anna.account), { weekStart: monday, unitId: unitA });
    expect(before.published).toBeNull();
    expect(before.shifts).toEqual([]);

    const preview = await publicationPreview(await as(director), unitA, [monday]);
    expect(preview.weeks[0]).toMatchObject({ first: true, shiftCount: 3, nextVersionNo: 1, changes: [] });
    const [made] = await publish(monday);
    expect(made).toMatchObject({ versionNo: 1, changeCount: 3, ackRequiredCount: 0 });

    const mine = await myRoster(await as(anna.account), { weekStart: monday, unitId: unitA });
    expect(mine.published?.versionNo).toBe(1);
    expect(mine.shifts).toHaveLength(3);
    const own = mine.shifts.find((s) => s.mine && s.shiftDate === monday);
    expect(own?.internalNote).toBe(`Schlüssel ${tag}`);
    expect(mine.shifts.find((s) => !s.mine)?.internalNote).toBeNull();
    expect(JSON.stringify(mine)).not.toContain(`Ben ${tag}`);

    await deliverNotifications();
    const told = await system((tx) =>
      tx.notification.findMany({ where: { eventTypeKey: 'roster.week.published', recipientUserId: { in: [anna.account, ben.account] } } }),
    );
    expect(told.map((n) => n.recipientUserId).sort()).toEqual([anna.account, ben.account].sort());
    const view = await rosterWeek(await as(director), unitA, monday);
    expect(view.published?.versionNo).toBe(1);
    expect(view.shifts.every((s) => s.state === 'PUBLISHED')).toBe(true);
  });

  it('nothing new answers NOTHING_TO_PUBLISH; an old version VERSION_CONFLICT; the same publication id twice is one publication', async () => {
    const carl = await staff('Carl');
    const monday = nextMonday();
    await saveShift(await as(director), newId(), shift(carl.employeeId, monday));
    const week = await weekOf(monday);
    const id = newId();
    const input = { unitId: unitA, weeks: [{ weekId: week.id, version: week.version }] };
    // Review 09 fixes, part 5 (F-13): both wait on the held week and are let go together.
    const ctx = await as(director);
    let twice: unknown[] = [];
    const heldTwice = await holdThen(
      ['SELECT 1 FROM roster_weeks WHERE id = $1 FOR UPDATE', [week.id]],
      async () => {
        twice = await Promise.all([publishWeeks(ctx, id, input), publishWeeks(ctx, id, input)]);
      },
      null,
      2,
    );
    expect({ waited: heldTwice.waited, call: heldTwice.call }, holdLine(heldTwice)).toEqual({ waited: true, call: 'ok' });
    expect(twice[0]).toEqual(twice[1]);
    expect(await system((tx) => tx.rosterVersion.count({ where: { rosterWeekId: week.id } }))).toBe(1);
    expect(await answer(publishWeeks(await as(director), newId(), input))).toBe('VERSION_CONFLICT');
    expect(await answer(publish(monday))).toBe('NOTHING_TO_PUBLISH');
    // Two publications of one week at the same moment: one version.
    await saveShift(await as(director), newId(), shift(carl.employeeId, plus(monday, 2)));
    const now = await weekOf(monday);
    const both = { unitId: unitA, weeks: [{ weekId: now.id, version: now.version }] };
    let answers: string[] = [];
    const held = await holdThen(
      ['SELECT 1 FROM roster_weeks WHERE id = $1 FOR UPDATE', [now.id]],
      async () => {
        answers = await Promise.all([answer(publishWeeks(ctx, newId(), both)), answer(publishWeeks(ctx, newId(), both))]);
      },
      null,
      2,
    );
    expect({ waited: held.waited, answers: [...answers].sort() }, holdLine(held)).toEqual({
      waited: true,
      answers: ['VERSION_CONFLICT', 'ok'],
    });
    expect((await weekOf(monday)).latestVersionNo).toBe(2);
  });

  it('an employee may not publish; another hotel cannot publish this one', async () => {
    const dana = await staff('Dana');
    const monday = nextMonday();
    await saveShift(await as(director), newId(), shift(dana.employeeId, monday));
    expect(await answer(publish(monday, dana.account))).toBe('PERMISSION_DENIED');
    expect(await answer(publish(monday, reader))).toBe('PERMISSION_DENIED');
  });
});

describe('re-publication: the changes per person (R-9, R-10, R-12)', () => {
  it('day, start, end, added and removed need confirmation; place and note are information; deadlines and reminders follow', async () => {
    const erik = await staff('Erik');
    const fee = await staff('Fee');
    const monday = nextMonday();
    const a1 = await saveShift(await as(director), newId(), shift(erik.employeeId, plus(monday, 1)));
    const a2 = await saveShift(await as(director), newId(), shift(erik.employeeId, plus(monday, 2)));
    const b1 = await saveShift(
      await as(director),
      newId(),
      shift(fee.employeeId, plus(monday, 1), { startTime: '14:00', endTime: '22:00' }),
    );
    await publish(monday);
    // Erik starts later on Tuesday; Wednesday goes; Fee's Tuesday gets a place; Fee gets a Thursday.
    await saveShift(await as(director), a1.shift.id, {
      ...shift(erik.employeeId, plus(monday, 1)),
      startTime: '07:00',
      version: a1.shift.version,
    });
    const { removeShift } = await import('../src');
    await removeShift(await as(director), a2.shift.id, { version: a2.shift.version });
    await saveShift(await as(director), b1.shift.id, {
      ...shift(fee.employeeId, plus(monday, 1), { startTime: '14:00', endTime: '22:00' }),
      locationText: 'Lobby',
      version: b1.shift.version,
    });
    await saveShift(await as(director), newId(), shift(fee.employeeId, plus(monday, 3)));
    const draft = await rosterWeek(await as(director), unitA, monday);
    expect(draft.shifts.map((s) => s.state).sort()).toEqual(['CHANGED', 'CHANGED', 'NEW']);
    expect(draft.removed).toHaveLength(1);

    const preview = await publicationPreview(await as(director), unitA, [monday]);
    const week = preview.weeks[0];
    expect(week?.nextVersionNo).toBe(2);
    expect(week?.changes.map((c) => [c.kind, c.needsConfirmation]).sort()).toEqual([
      ['ADDED', true],
      ['CHANGED', false],
      ['CHANGED', true],
      ['REMOVED', true],
    ]);
    const [made] = await publish(monday);
    expect(made).toMatchObject({ versionNo: 2, changeCount: 4, ackRequiredCount: 3 });

    const changes = await system((tx) =>
      tx.shiftChange.findMany({ where: { rosterVersion: { rosterWeek: { unitId: unitA, weekStart: new Date(`${monday}T00:00:00Z`) } } } }),
    );
    const startChange = changes.find((c) => c.employeeId === erik.employeeId && c.kind === 'CHANGED');
    // BEFORE_SHIFT_START (OQ-22): the earlier of the two starts, Tuesday 06:30 Berlin.
    expect(startChange?.deadlineAt?.toISOString()).toBe(new Date(`${plus(monday, 1)}T06:30:00+01:00`).toISOString());
    expect(startChange?.changedFields).toEqual(['start']);
    const info = changes.find((c) => c.employeeId === fee.employeeId && c.kind === 'CHANGED');
    expect(info).toMatchObject({ requiresAcknowledgment: false, deadlineAt: null, changedFields: ['location'] });
    const reminders = await system((tx) =>
      tx.reminder.findMany({ where: { entityType: 'ShiftChange', entityId: startChange?.id }, orderBy: { position: 'asc' } }),
    );
    expect(reminders.map((r) => r.purpose)).toEqual(['reminder', 'expired']);

    await deliverNotifications();
    const erikTold = await system((tx) =>
      tx.notification.findMany({ where: { recipientUserId: erik.account, eventTypeKey: { startsWith: 'roster.' } } }),
    );
    expect(erikTold.map((n) => n.eventTypeKey).sort()).toEqual(['roster.shift.changed', 'roster.shift.changed', 'roster.week.published']);
    const feeTold = await system((tx) =>
      tx.notification.findMany({ where: { recipientUserId: fee.account, eventTypeKey: { startsWith: 'roster.shift' } } }),
    );
    expect(feeTold.map((n) => n.eventTypeKey).sort()).toEqual(['roster.shift.changed', 'roster.shift.changed-info']);

    // The person's banner and Home: two of Erik's changes wait.
    const open = await myOpenShiftChanges(await as(erik.account));
    expect(open.map((c) => c.kind).sort()).toEqual(['CHANGED', 'REMOVED']);
    const detail = await myShift(await as(erik.account), a1.shift.shiftKey);
    expect(detail.change).toMatchObject({ state: 'OPEN', kind: 'CHANGED' });
    expect(detail.change?.before?.startTime).toBe('06:30');
    expect(detail.change?.after?.startTime).toBe('07:00');
    // A colleague's shift is not theirs to open.
    expect(await answer(myShift(await as(fee.account), a1.shift.shiftKey))).toBe('NOT_FOUND');

    // Confirming: once, twice answers the same; only the person; the reminders end.
    expect(await answer(acknowledgeShiftChange(await as(fee.account), startChange?.id as string))).toBe('NOT_FOUND');
    const done = await acknowledgeShiftChange(await as(erik.account), startChange?.id as string);
    expect(done.state).toBe('CONFIRMED');
    expect((await acknowledgeShiftChange(await as(erik.account), startChange?.id as string)).acknowledgedAt).toBe(done.acknowledgedAt);
    const after = await system((tx) => tx.reminder.findMany({ where: { entityType: 'ShiftChange', entityId: startChange?.id } }));
    expect(after.every((r) => r.state === 'CANCELLED')).toBe(true);
    // Information needs no confirmation.
    expect(await answer(acknowledgeShiftChange(await as(fee.account), info?.id as string))).toBe('INVALID_STATE');

    // ADM-06: open, confirmed; an employee cannot read it.
    const list = await rosterAcknowledgments(await as(director), unitA, monday);
    expect(list.counts).toEqual({ open: 2, expired: 0, confirmed: 1 });
    expect(await answer(rosterAcknowledgments(await as(erik.account), unitA, monday))).toBe('PERMISSION_DENIED');
  });

  it('a later publication of the same shift replaces the open confirmation; the replaced one can no longer be confirmed', async () => {
    const gina = await staff('Gina');
    const monday = nextMonday();
    const s = await saveShift(await as(director), newId(), shift(gina.employeeId, plus(monday, 2)));
    await publish(monday);
    const v1 = await saveShift(await as(director), s.shift.id, {
      ...shift(gina.employeeId, plus(monday, 2)),
      endTime: '15:00',
      version: s.shift.version,
    });
    await publish(monday);
    await saveShift(await as(director), s.shift.id, {
      ...shift(gina.employeeId, plus(monday, 2)),
      endTime: '16:00',
      version: v1.shift.version,
    });
    await publish(monday);
    const changes = await system((tx) =>
      tx.shiftChange.findMany({ where: { employeeId: gina.employeeId }, orderBy: { createdAt: 'asc' } }),
    );
    expect(changes).toHaveLength(2);
    expect(changes[0]?.supersededById).toBe(changes[1]?.id);
    expect(await answer(acknowledgeShiftChange(await as(gina.account), changes[0]?.id as string))).toBe('INVALID_STATE');
    expect((await acknowledgeShiftChange(await as(gina.account), changes[1]?.id as string)).state).toBe('CONFIRMED');
  });

  it('after the deadline: the reminder marks it expired and tells the admins; confirming then is "after the deadline" and tells them too', async () => {
    const hans = await staff('Hans');
    const monday = nextMonday();
    const s = await saveShift(await as(director), newId(), shift(hans.employeeId, plus(monday, 4)));
    await publish(monday);
    await saveShift(await as(director), s.shift.id, {
      ...shift(hans.employeeId, plus(monday, 4)),
      startTime: '08:00',
      version: s.shift.version,
    });
    await publish(monday, director, { deadlineMode: 'HOURS_BEFORE_SHIFT', deadlineHours: 24 });
    const change = await system((tx) => tx.shiftChange.findFirstOrThrow({ where: { employeeId: hans.employeeId } }));
    expect(change.deadlineAt?.toISOString()).toBe(
      new Date(new Date(`${plus(monday, 4)}T06:30:00+01:00`).getTime() - 24 * HOUR).toISOString(),
    );
    const later = new Date((change.deadlineAt as Date).getTime() + HOUR);
    await fireDueReminders({ now: later, only: { entityType: 'ShiftChange', entityId: change.id } });
    const marked = await system((tx) => tx.shiftChange.findUniqueOrThrow({ where: { id: change.id } }));
    expect(marked.deadlineExpiredAt).not.toBeNull();
    const list = await rosterAcknowledgments(await at(director, later), unitA, monday, 'expired');
    expect(list.rows.map((r) => r.id)).toEqual([change.id]);
    await deliverNotifications();
    const alerts = await system((tx) => tx.notification.findMany({ where: { eventTypeKey: 'roster.ack.expired', entityId: change.id } }));
    expect(alerts.map((n) => n.recipientUserId)).toContain(director);
    const late = await acknowledgeShiftChange(await at(hans.account, later), change.id);
    expect(late.state).toBe('CONFIRMED_LATE');
    await deliverNotifications();
    expect(
      await system((tx) =>
        tx.notification.count({ where: { eventTypeKey: 'roster.ack.late', entityId: change.id, recipientUserId: director } }),
      ),
    ).toBe(1);
  });
});

describe('the deadline table (R-10, R-11)', () => {
  const quiet = { start: '00:00', end: '06:00' };
  const rule = { mode: 'BEFORE_SHIFT_START' as const, hours: null, reminderMinWindowHours: 2 };
  const side = (shiftDate: string, startTime: string) => ({
    key: newId(),
    employeeId: newId(),
    shiftDate,
    startTime,
    endTime: '23:00',
    endsNextDay: false,
    plannedMinutes: 60,
    shiftModelValueId: null,
    shiftModelName: null,
    colour: null,
    unitDepartmentId: newId(),
    locationId: null,
    locationText: null,
    isHomeOffice: false,
    internalNote: null,
  });
  const now = new Date('2027-03-01T08:00:00+01:00');
  it('before the start; hours before; a deadline already past is the start; a started shift needs none', () => {
    const line = { before: null, after: side('2027-03-03', '14:00'), needsConfirmation: true };
    expect(deadlineOf(line, rule, now, quiet).deadlineAt?.toISOString()).toBe(new Date('2027-03-03T14:00:00+01:00').toISOString());
    const hours = deadlineOf(line, { ...rule, mode: 'HOURS_BEFORE_SHIFT', hours: 24 }, now, quiet);
    expect(hours.deadlineAt?.toISOString()).toBe(new Date('2027-03-02T14:00:00+01:00').toISOString());
    const soon = { before: null, after: side('2027-03-01', '12:00'), needsConfirmation: true };
    expect(deadlineOf(soon, { ...rule, mode: 'HOURS_BEFORE_SHIFT', hours: 24 }, now, quiet).deadlineAt?.toISOString()).toBe(
      new Date('2027-03-01T12:00:00+01:00').toISOString(),
    );
    const started = { before: null, after: side('2027-03-01', '07:00'), needsConfirmation: true };
    expect(deadlineOf(started, rule, now, quiet)).toEqual({ requiresAcknowledgment: false, deadlineAt: null, reminderAt: null });
  });
  it('halfway for a window of two hours or more; none below; never in the quiet period when its end is past the deadline', () => {
    const line = { before: null, after: side('2027-03-01', '12:00'), needsConfirmation: true };
    expect(deadlineOf(line, rule, now, quiet).reminderAt?.toISOString()).toBe(new Date('2027-03-01T10:00:00+01:00').toISOString());
    const short = { before: null, after: side('2027-03-01', '09:30'), needsConfirmation: true };
    expect(deadlineOf(short, rule, now, quiet).reminderAt).toBeNull();
    // From 22:00 to a shift at 05:00: halfway is 01:30, in the quiet period, which ends after the deadline: before midnight.
    const night = deadlineOf(
      { before: null, after: side('2027-03-02', '05:00'), needsConfirmation: true },
      rule,
      new Date('2027-03-01T22:00:00+01:00'),
      quiet,
    );
    const reminder = night.reminderAt as Date;
    expect(reminder.getTime()).toBeLessThanOrEqual(new Date('2027-03-02T00:00:00+01:00').getTime());
    expect(reminder.getTime()).toBeGreaterThan(new Date('2027-03-01T22:00:00+01:00').getTime());
  });
});

describe('a published week keeps its past days (R-6)', () => {
  it('in the middle of a published week, a day before today is not changed; a later one is', async () => {
    const ida = await staff('Ida');
    const monday = nextMonday();
    const mon = await saveShift(await as(director), newId(), shift(ida.employeeId, monday));
    await saveShift(await as(director), newId(), shift(ida.employeeId, plus(monday, 3)));
    await publish(monday);
    const wednesday = new Date(`${plus(monday, 2)}T10:00:00+01:00`);
    const ctx = await at(director, wednesday);
    expect(
      await answer(saveShift(ctx, mon.shift.id, { ...shift(ida.employeeId, monday), endTime: '15:00', version: mon.shift.version })),
    ).toBe('INVALID_STATE');
    expect(await answer(saveShift(ctx, newId(), shift(ida.employeeId, plus(monday, 1))))).toBe('INVALID_STATE');
    expect(await answer(saveShift(ctx, newId(), shift(ida.employeeId, plus(monday, 4))))).toBe('ok');
  });
});

describe('readers of two hotels (AGENT.md §6; R-2)', () => {
  it("a director of B who works in A reads A's published week as an employee, never A's draft or its confirmations", async () => {
    const jan = await staff('Jan');
    const monday = nextMonday();
    await saveShift(await as(director), newId(), shift(jan.employeeId, monday, { internalNote: `Notiz ${tag}` }));
    await publish(monday);
    await saveShift(await as(director), newId(), shift(jan.employeeId, plus(monday, 1), { startTime: '09:00', endTime: '17:00' }));
    const seen = await myRoster(await as(reader), { weekStart: monday, unitId: unitA });
    expect(seen.shifts).toHaveLength(1);
    expect(JSON.stringify(seen)).not.toContain(`Notiz ${tag}`);
    expect(await answer(rosterWeek(await as(reader), unitA, monday))).toBe('PERMISSION_DENIED');
    expect(await answer(rosterAcknowledgments(await as(reader), unitA, monday))).toBe('PERMISSION_DENIED');
    expect(await answer(publicationPreview(await as(reader), unitA, [monday]))).toBe('PERMISSION_DENIED');
    // In the hotel they direct, they follow confirmations.
    expect(await answer(rosterAcknowledgments(await as(reader), unitB, monday))).toBe('ok');
  });
});

describe('the development budget (TIME-55, decision 4)', () => {
  it("is the person's working-time model's weekly budget, beside the week", async () => {
    const { createMasterValue, changeTerms } = await import('../src');
    const kim = await staff('Kim');
    const model = await createMasterValue(await as(superAdmin), newId(), { listKey: 'working-time-model', label: `Budget ${tag}` });
    await setWorkingTimeModelValues(await as(superAdmin), model.id, {
      weeklyMinutes: 2400,
      workdaysPerWeek: 5,
      defaultAnnualLeaveDays: 26,
      developmentBudgetMinutes: 150,
      version: 0,
    });
    await changeTerms(await as(superAdmin), kim.employeeId, newId(), {
      effectiveFrom: dayFromToday(-100),
      workingTimeModelId: model.id,
      jobTicket: false,
      jobBike: false,
      reason: 'Test',
    });
    const monday = nextMonday();
    await saveShift(await as(director), newId(), shift(kim.employeeId, monday));
    await publish(monday);
    expect((await myRoster(await as(kim.account), { weekStart: monday, unitId: unitA })).developmentBudgetMinutes).toBe(150);
  });
});
