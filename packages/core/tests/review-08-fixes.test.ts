// Review 08 fixes (docs/plans/review-08-fixes.md): the tests of each part beyond the review's probes
// (review-08-a to -e). Part 1: people who leave (F-01, decision 2; plan decision 3). Part 2: department heads and
// confirmations (F-02 to F-04, decisions 3 and 4). Part 3: the tools and the clock change. Part 4: lock orders reported by
// the review and reproduced here with the deterministic hold first (F-13, F-21). Part 6: every way of writing a shift
// asks "works in this hotel" (X-21, decision 9) and the roster's same-moment tests with the hold (F-18). Hotels QLA, QLB.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  acknowledgeShiftChange,
  addAssignment,
  createTask,
  endDepartmentHead,
  startRepresentation,
  takeOverTask,
  AppError,
  applyShiftModel,
  copyShifts,
  createMasterValue,
  deactivateMasterValue,
  setShiftModelValues,
  shiftModelApplyCandidates,
  buildAuthContext,
  clearGrantCache,
  createDepartment,
  createEmployee,
  deactivateNow,
  disconnectDb,
  endAssignment,
  getEmployee,
  linkAccount,
  newId,
  offboardingOf,
  publicationPreview,
  publishWeeks,
  rosterPrint,
  rosterWeek,
  setDepartmentHead,
  rosterAcknowledgments,
  saveShift,
  setExitDate,
  setUnitDepartment,
  type AuthContext,
  type ShiftInput,
} from '../src';
import { fireDueReminders } from '../src/platform/notifications/reminders.service';
import { runSensitiveGrantReminders } from '../src/modules/access/granting.service';
import { stopSenderBoss } from '../src/platform/jobs';
import { deliverNotifications } from '../src/testing';
import { holdLine, holdThen, isDatabaseError } from '../src/testing/hold';
import { assignRole, createUnit, createUser, dayFromToday, functionValues, moduleLive, system } from './helpers';

const code = (error: unknown) => {
  if (!(error instanceof AppError)) return `non-app-error: ${String(error).slice(0, 200)}`;
  const detail = error.details?.[0];
  return detail ? `${error.code}:${detail.field}.${detail.code}` : error.code;
};
const answer = (promise: Promise<unknown>) => promise.then(() => 'ok', code);
const tag = Date.now().toString(36).slice(-5);
const as = (userId: string) => buildAuthContext(userId);
const at = async (userId: string, now: Date): Promise<AuthContext> => ({ ...(await as(userId)), now });
const plus = (day: string, days: number) => new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

let unitA: string;
let unitB: string;
let superAdmin: string;
let directorA: string;
let depA: string;
let depB: string;
let depA2: string;
let functionId: string;
let counter = 0;
const sa = () => as(superAdmin);

/** An employee of hotel A with an account (EMP in A); with `alsoB`, also assigned to hotel B. */
async function staff(alsoB = false, entryDate = dayFromToday(-100)) {
  counter += 1;
  const account = await createUser();
  await assignRole(account, 'EMP', unitA);
  const employee = await createEmployee(await sa(), newId(), {
    employeeNumber: `QL-${tag}-${counter}`,
    firstName: 'Weg',
    lastName: `Geht ${counter}`,
    email: `ql-${newId()}@example.test`,
    phone: '+49 331 555 8282',
    entryDate,
    unitId: unitA,
    unitDepartmentId: depA,
    functionValueId: functionId,
  });
  await linkAccount(await sa(), employee.id, { version: employee.version, userId: account });
  if (alsoB)
    await addAssignment(await sa(), employee.id, newId(), {
      unitId: unitB,
      unitDepartmentId: depB,
      functionValueId: functionId,
      effectiveFrom: dayFromToday(-50),
    });
  clearGrantCache();
  return { account, employeeId: employee.id };
}
const version = async (employeeId: string) => (await getEmployee(await sa(), employeeId)).version;

let weeksAhead = 3;
const nextMonday = () => {
  weeksAhead += 1;
  const day = new Date(`${dayFromToday(7 * weeksAhead)}T00:00:00Z`);
  day.setUTCDate(day.getUTCDate() - ((day.getUTCDay() + 6) % 7));
  return day.toISOString().slice(0, 10);
};
const shift = (unitId: string, employeeId: string, shiftDate: string, overrides: Partial<ShiftInput> = {}): ShiftInput => ({
  unitId,
  employeeId,
  shiftDate,
  startTime: '06:30',
  endTime: '14:30',
  endsNextDay: false,
  ...overrides,
});
const weekOf = (unitId: string, monday: string) =>
  system((tx) => tx.rosterWeek.findUniqueOrThrow({ where: { unitId_weekStart: { unitId, weekStart: new Date(`${monday}T00:00:00Z`) } } }));
async function publish(unitId: string, monday: string, by = superAdmin) {
  const week = await weekOf(unitId, monday);
  return publishWeeks(await as(by), newId(), { unitId, weeks: [{ weekId: week.id, version: week.version }] });
}
const draftDays = async (employeeId: string, unitId: string) =>
  (
    await system((tx) => tx.shift.findMany({ where: { employeeId, unitId }, orderBy: { shiftDate: 'asc' }, select: { shiftDate: true } }))
  ).map((row) => row.shiftDate.toISOString().slice(0, 10));
const shiftsCheck = async (employeeId: string) =>
  (await offboardingOf(await sa(), employeeId)).checks.find((check) => check.key === 'shifts')?.count;

beforeAll(async () => {
  functionId = (await functionValues(['Rezeption'])).Rezeption as string;
  unitA = await createUnit('QLA');
  unitB = await createUnit('QLB');
  superAdmin = await createUser();
  await assignRole(superAdmin, 'SA');
  directorA = await createUser();
  await assignRole(directorA, 'LA', unitA);
  clearGrantCache();
  for (const unit of [unitA, unitB]) await moduleLive(unit, ['roster', 'time'], superAdmin);
  const department = await createDepartment(await sa(), newId(), { code: `QL${tag}`.toUpperCase().slice(0, 10), name: `Weg ${tag}` });
  depA = (await setUnitDepartment(await sa(), unitA, department.id, true)).inUnit?.unitDepartmentId as string;
  depB = (await setUnitDepartment(await sa(), unitB, department.id, true)).inUnit?.unitDepartmentId as string;
  const second = await createDepartment(await sa(), newId(), { code: `QM${tag}`.toUpperCase().slice(0, 10), name: `Haus ${tag}` });
  depA2 = (await setUnitDepartment(await sa(), unitA, second.id, true)).inUnit?.unitDepartmentId as string;
});
beforeEach(() => clearGrantCache());
afterAll(async () => {
  await stopSenderBoss();
  await disconnectDb();
});

describe('review 08 fixes, part 1: people who leave (F-01)', () => {
  it('an exit date removes the drafts after the exit day in every hotel; the publication asks and tells nobody; the checklist counts them until then', async () => {
    const p = await staff(true);
    const m = nextMonday();
    await saveShift(await sa(), newId(), shift(unitA, p.employeeId, m));
    await saveShift(await sa(), newId(), shift(unitA, p.employeeId, plus(m, 3)));
    await saveShift(await sa(), newId(), shift(unitB, p.employeeId, plus(m, 4)));
    await publish(unitA, m);
    await deliverNotifications();
    const notesBefore = await system((tx) => tx.notification.count({ where: { recipientUserId: p.account } }));
    await setExitDate(await sa(), p.employeeId, { version: await version(p.employeeId), exitDate: plus(m, 1) });
    expect(await draftDays(p.employeeId, unitA)).toEqual([m]);
    expect(await draftDays(p.employeeId, unitB)).toEqual([]);
    const weekA = await weekOf(unitA, m);
    expect(weekA.hasUnpublishedChanges).toBe(true);
    const history = await system((tx) =>
      tx.auditEntry.findMany({ where: { entityType: 'RosterWeek', entityId: weekA.id, action: 'DELETE' }, select: { reason: true } }),
    );
    expect(history.map((row) => row.reason)).toEqual(['Austritt']);
    // The Thursday shift is still in the published version, without a draft: one to publish.
    expect(await shiftsCheck(p.employeeId)).toBe(1);
    const [v2] = await publish(unitA, m);
    const change = await system((tx) =>
      tx.shiftChange.findFirstOrThrow({
        where: { rosterWeekId: weekA.id, employeeId: p.employeeId, rosterVersion: { versionNo: v2?.versionNo } },
      }),
    );
    expect({ kind: change.kind, asked: change.requiresAcknowledgment }).toEqual({ kind: 'REMOVED', asked: false });
    await deliverNotifications();
    expect(await system((tx) => tx.notification.count({ where: { recipientUserId: p.account } }))).toBe(notesBefore);
    expect(await shiftsCheck(p.employeeId)).toBe(0);
  });

  it('"deactivate now" removes the drafts from today on', async () => {
    const p = await staff();
    const m = nextMonday();
    await saveShift(await sa(), newId(), shift(unitA, p.employeeId, m));
    await saveShift(await sa(), newId(), shift(unitA, p.employeeId, plus(m, 1)));
    await deactivateNow(await sa(), p.employeeId, { version: await version(p.employeeId), reason: 'Probe' });
    expect(await draftDays(p.employeeId, unitA)).toEqual([]);
  });

  it("the end of an assignment removes that hotel's drafts from its end day; the other hotel keeps its own", async () => {
    const p = await staff(true);
    const m = nextMonday();
    for (const [unitId, day] of [
      [unitB, m],
      [unitB, plus(m, 3)],
      [unitA, plus(m, 3)],
    ] as const)
      await saveShift(await sa(), newId(), shift(unitId, p.employeeId, day));
    const detail = await getEmployee(await sa(), p.employeeId);
    const inB = detail.assignments.find((row) => row.unitId === unitB);
    if (!inB) throw new Error('setup: no assignment in B');
    await endAssignment(await sa(), p.employeeId, inB.id, { version: inB.version, effectiveTo: plus(m, 2) });
    expect(await draftDays(p.employeeId, unitB)).toEqual([m]);
    expect(await draftDays(p.employeeId, unitA)).toEqual([plus(m, 3)]);
  });

  it('an open confirmation of a person who leaves: no reminder, no alert; the list shows it as left', async () => {
    const p = await staff();
    const m = nextMonday();
    const s = await saveShift(await sa(), newId(), shift(unitA, p.employeeId, plus(m, 3)));
    await publish(unitA, m);
    await saveShift(await sa(), s.shift.id, {
      ...shift(unitA, p.employeeId, plus(m, 3), { startTime: '10:00', endTime: '18:00' }),
      version: s.shift.version,
    });
    await publish(unitA, m);
    const open = await system((tx) =>
      tx.shiftChange.findFirstOrThrow({ where: { employeeId: p.employeeId, requiresAcknowledgment: true, acknowledgedAt: null } }),
    );
    const before = await rosterAcknowledgments(await sa(), unitA, m);
    expect(before.rows.find((row) => row.id === open.id)?.state).toBe('OPEN');
    // The exit lies before the shift: the change waits for nobody now.
    await setExitDate(await sa(), p.employeeId, { version: await version(p.employeeId), exitDate: plus(m, 2) });
    const after = await rosterAcknowledgments(await sa(), unitA, m);
    expect({ state: after.rows.find((row) => row.id === open.id)?.state, open: after.counts.open }).toEqual({ state: 'LEFT', open: 0 });
    const deadline = open.deadlineAt ?? new Date();
    await fireDueReminders({ now: new Date(deadline.getTime() + 60_000), only: { entityType: 'ShiftChange', entityId: open.id } });
    const reminders = await system((tx) =>
      tx.reminder.findMany({
        where: { entityType: 'ShiftChange', entityId: open.id },
        select: { purpose: true, state: true, cancelReason: true },
      }),
    );
    expect(reminders.length).toBeGreaterThan(0);
    for (const row of reminders)
      expect({ purpose: row.purpose, state: row.state, why: row.cancelReason }).toEqual({
        purpose: row.purpose,
        state: 'SKIPPED',
        why: 'left',
      });
    await deliverNotifications();
    const alerts = await system((tx) => tx.notification.count({ where: { entityId: open.id, eventTypeKey: 'roster.ack.expired' } }));
    expect(alerts).toBe(0);
  });

  it('a shift written while the person is being deactivated waits for it, then is refused (the people lock)', async () => {
    const m = nextMonday();
    const c = await staff();
    const control = await holdThen(
      ['SELECT 1 FROM employees WHERE id = $1 FOR NO KEY UPDATE', [c.employeeId]],
      async () => saveShift(await at(directorA, new Date()), newId(), shift(unitA, c.employeeId, m)),
      null,
    );
    const p = await staff();
    const probe = await holdThen(
      ['SELECT 1 FROM employees WHERE id = $1 FOR NO KEY UPDATE', [p.employeeId]],
      async () => saveShift(await at(directorA, new Date()), newId(), shift(unitA, p.employeeId, m)),
      ["UPDATE employees SET lifecycle_status = 'DEACTIVATED', deactivated_at = now() WHERE id = $1", [p.employeeId]],
    );
    expect({ waited: control.waited, call: control.call }, `control ${holdLine(control)}`).toEqual({ waited: true, call: 'ok' });
    expect({ waited: probe.waited, call: probe.call }, holdLine(probe)).toEqual({
      waited: true,
      call: 'VALIDATION_ERROR:employeeId.not_in_hotel',
    });
  });
});

describe('review 08 fixes, part 2: department heads and confirmations (F-02 to F-04)', () => {
  /** A week with a published change to confirm in each of the two departments of hotel A. */
  async function weekWithChanges() {
    const m = nextMonday();
    const front = await staff();
    const house = await staff();
    const f = await saveShift(await sa(), newId(), shift(unitA, front.employeeId, plus(m, 2)));
    const h = await saveShift(await sa(), newId(), shift(unitA, house.employeeId, plus(m, 2), { unitDepartmentId: depA2 }));
    await publish(unitA, m);
    await saveShift(await sa(), f.shift.id, {
      ...shift(unitA, front.employeeId, plus(m, 2), { startTime: '09:00' }),
      version: f.shift.version,
    });
    await saveShift(await sa(), h.shift.id, {
      ...shift(unitA, house.employeeId, plus(m, 2), { startTime: '09:00', unitDepartmentId: depA2 }),
      version: h.shift.version,
    });
    await publish(unitA, m);
    return { m, front, house };
  }

  it('a former head who kept the profiles sees no confirmations, no print and no draft', async () => {
    const { m } = await weekWithChanges();
    const former = await staff();
    await assignRole(former.account, 'DH', unitA);
    clearGrantCache();
    const director = await rosterAcknowledgments(await as(directorA), unitA, m);
    expect(director.rows.length).toBe(2);
    const list = await rosterAcknowledgments(await as(former.account), unitA, m);
    const print = await rosterPrint(await as(former.account), unitA, m);
    const draft = await rosterWeek(await as(former.account), unitA, m);
    expect({ rows: list.rows.length, print: print.departments.length, shifts: draft.shifts.length }).toEqual({
      rows: 0,
      print: 0,
      shifts: 0,
    });
  });

  it('a head prints only the departments they head', async () => {
    const { m } = await weekWithChanges();
    const head = await staff();
    await setDepartmentHead(await sa(), newId(), { unitDepartmentId: depA, employeeId: head.employeeId, effectiveFrom: dayFromToday(0) });
    clearGrantCache();
    const all = await rosterPrint(await as(directorA), unitA, m);
    const own = await rosterPrint(await as(head.account), unitA, m);
    expect(all.departments.map((d) => d.id).sort()).toEqual([depA, depA2].sort());
    expect(own.departments.map((d) => d.id)).toEqual([depA]);
  });

  it('a note added to a shift with an open confirmation leaves it open and tells the person it still waits', async () => {
    const m = nextMonday();
    const p = await staff();
    const s1 = await saveShift(await sa(), newId(), shift(unitA, p.employeeId, plus(m, 3)));
    await publish(unitA, m);
    const s2 = await saveShift(await sa(), s1.shift.id, {
      ...shift(unitA, p.employeeId, plus(m, 3), { startTime: '10:00' }),
      version: s1.shift.version,
    });
    await publish(unitA, m);
    await saveShift(await sa(), s1.shift.id, {
      ...shift(unitA, p.employeeId, plus(m, 3), { startTime: '10:00', internalNote: 'Schlüssel abholen' }),
      version: s2.shift.version,
    });
    const preview = await publicationPreview(await sa(), unitA, [m]);
    expect(preview.weeks[0]?.replaces).toBe(0);
    await publish(unitA, m);
    await deliverNotifications();
    const open = await system((tx) =>
      tx.shiftChange.count({
        where: { employeeId: p.employeeId, requiresAcknowledgment: true, acknowledgedAt: null, supersededById: null },
      }),
    );
    const told = await system((tx) =>
      tx.notification.count({ where: { recipientUserId: p.account, eventTypeKey: 'roster.shift.changed-info-open' } }),
    );
    expect({ open, told }).toEqual({ open: 1, told: 1 });
  });
});

describe('review 08 fixes, part 3: the tools and the clock change (F-05, F-11 to F-14)', () => {
  const starter = async (label: string) =>
    (
      await system((tx) =>
        tx.masterValue.findFirstOrThrow({ where: { listKey: 'shift-model', unitId: null, label }, select: { id: true } }),
      )
    ).id;
  /** A hotel model of A with times 11:00-19:00, then moved (to 11:30-19:30, or `to`): its drafts become candidates. */
  async function movedModel(label: string, to: { startTime: string; endTime: string } = { startTime: '11:30', endTime: '19:30' }) {
    const values = {
      startTime: '11:00',
      endTime: '19:00',
      endsNextDay: false,
      colour: 'amber' as const,
      defaultUnitDepartmentId: null,
      parameters: {},
    };
    const model = await createMasterValue(await sa(), newId(), {
      listKey: 'shift-model',
      label: `${label} ${tag}`,
      unitId: unitA,
      centralMappingId: await starter('Früh'),
    });
    await setShiftModelValues(await sa(), model.id, { ...values, version: 0 });
    return {
      id: model.id,
      move: async () => setShiftModelValues(await sa(), model.id, { ...values, ...to, version: 1 }),
    };
  }

  it('F-12 (reported): a time changed by hand after the apply dialog opened is not overwritten', async () => {
    const p = await staff();
    const m = nextMonday();
    const model = await movedModel('Version');
    const s1 = await saveShift(
      await sa(),
      newId(),
      shift(unitA, p.employeeId, m, { shiftModelValueId: model.id, startTime: '11:00', endTime: '19:00' }),
    );
    await model.move();
    const offered = await shiftModelApplyCandidates(await sa(), model.id, unitA);
    const seen = offered.candidates.find((row) => row.id === s1.shift.id);
    expect(seen?.version).toBe(s1.shift.version);
    // Meanwhile the planner sets 12:00-20:00 by hand.
    await saveShift(await sa(), s1.shift.id, {
      ...shift(unitA, p.employeeId, m, { shiftModelValueId: model.id, startTime: '12:00', endTime: '20:00' }),
      version: s1.shift.version,
    });
    const applied = await answer(
      applyShiftModel(await sa(), newId(), { unitId: unitA, valueId: model.id, shifts: [{ id: s1.shift.id, version: s1.shift.version }] }),
    );
    const row = await system((tx) => tx.shift.findUniqueOrThrow({ where: { id: s1.shift.id }, select: { startTime: true } }));
    expect({ applied, start: row.startTime }).toEqual({ applied: 'VERSION_CONFLICT', start: '12:00' });
  });

  // Review 09 fixes, part 5 (F-13): the nights of 2027 are tested with the clock set before them (`beforeTheNights`) and
  // people who started on a fixed day, so the tests do not stop working once those dates have passed.
  const beforeTheNights = () => at(superAdmin, new Date('2027-03-01T12:00:00+01:00'));
  const startedBefore = '2026-11-02';

  it('F-14: night shifts across the clock change count their real minutes', async () => {
    const p = await staff(false, startedBefore);
    const spring = await saveShift(
      await beforeTheNights(),
      newId(),
      shift(unitA, p.employeeId, '2027-03-27', { startTime: '22:00', endTime: '06:00', endsNextDay: true }),
    );
    const autumn = await saveShift(
      await beforeTheNights(),
      newId(),
      shift(unitA, p.employeeId, '2027-10-30', { startTime: '22:00', endTime: '06:00', endsNextDay: true }),
    );
    const normal = await saveShift(
      await beforeTheNights(),
      newId(),
      shift(unitA, p.employeeId, '2027-03-20', { startTime: '22:00', endTime: '06:00', endsNextDay: true }),
    );
    expect([spring.shift.plannedMinutes, autumn.shift.plannedMinutes, normal.shift.plannedMinutes]).toEqual([420, 540, 480]);
  });

  it('F-14: a time that does not exist on its day is refused by the drawer, skipped by a copy and not offered by "apply"', async () => {
    const p = await staff(false, startedBefore);
    const drawer = await answer(
      saveShift(await beforeTheNights(), newId(), shift(unitA, p.employeeId, '2027-03-28', { startTime: '02:30', endTime: '08:00' })),
    );
    await saveShift(await beforeTheNights(), newId(), shift(unitA, p.employeeId, '2027-03-21', { startTime: '02:30', endTime: '08:00' }));
    const copied = await copyShifts(await beforeTheNights(), newId(), {
      unitId: unitA,
      sourceWeekStart: '2027-03-15',
      targetWeekStart: '2027-03-22',
      scope: 'EMPLOYEES',
      employeeIds: [p.employeeId],
    });
    const model = await movedModel('Nacht', { startTime: '02:30', endTime: '10:30' });
    const s1 = await saveShift(
      await beforeTheNights(),
      newId(),
      shift(unitA, p.employeeId, '2027-03-28', { shiftModelValueId: model.id, startTime: '11:00', endTime: '19:00' }),
    );
    await model.move();
    const offered = await shiftModelApplyCandidates(await beforeTheNights(), model.id, unitA);
    const applied = await answer(
      applyShiftModel(await beforeTheNights(), newId(), {
        unitId: unitA,
        valueId: model.id,
        shifts: [{ id: s1.shift.id, version: s1.shift.version }],
      }),
    );
    expect({
      drawer,
      copied: { created: copied.created, reasons: copied.people.flatMap((person) => person.reasons) },
      offered: offered.candidates.some((row) => row.id === s1.shift.id),
      applied,
    }).toEqual({
      drawer: 'VALIDATION_ERROR:startTime.not_on_day',
      copied: { created: 0, reasons: ['startTime.not_on_day'] },
      offered: false,
      applied: 'VALIDATION_ERROR:startTime.not_on_day',
    });
  });

  it('F-05: a model taken out of use offers no shift to apply it to', async () => {
    const p = await staff();
    const model = await movedModel('Aus');
    await saveShift(
      await sa(),
      newId(),
      shift(unitA, p.employeeId, nextMonday(), { shiftModelValueId: model.id, startTime: '11:00', endTime: '19:00' }),
    );
    await model.move();
    const before = await shiftModelApplyCandidates(await sa(), model.id, unitA);
    const version = (await system((tx) => tx.masterValue.findUniqueOrThrow({ where: { id: model.id }, select: { version: true } })))
      .version;
    await deactivateMasterValue(await sa(), model.id, { version });
    const after = await shiftModelApplyCandidates(await sa(), model.id, unitA);
    expect({ before: before.candidates.length, after: after.candidates.length }).toEqual({ before: 1, after: 0 });
  });
});

describe('review 08 fixes, part 4: the reported lock pairs, each with the deterministic hold (F-13, F-21)', () => {
  const clean = (h: Awaited<ReturnType<typeof holdThen>>) => ({
    waited: h.waited,
    call: isDatabaseError(h.call),
    holder: isDatabaseError(h.second),
  });
  const noDeadlock = { waited: true, call: false, holder: false };

  it("F-21: a head's profiles moving to the person's other head take the person first (the rights page's order)", async () => {
    const h = await staff();
    const today = dayFromToday(0);
    // Two departments of their own (other tests of this file set heads on A's two).
    const fresh = async (code: string) => {
      const made = await createDepartment(await sa(), newId(), {
        code: `${code}${tag}`.toUpperCase().slice(0, 10),
        name: `${code} ${tag}`,
      });
      return (await setUnitDepartment(await sa(), unitA, made.id, true)).inUnit?.unitDepartmentId as string;
    };
    const one = await fresh('QT');
    const two = await fresh('QU');
    await setDepartmentHead(await sa(), newId(), { unitDepartmentId: one, employeeId: h.employeeId, effectiveFrom: today });
    await setDepartmentHead(await sa(), newId(), { unitDepartmentId: two, employeeId: h.employeeId, effectiveFrom: today });
    const first = await system((tx) => tx.departmentHead.findFirstOrThrow({ where: { employeeId: h.employeeId, unitDepartmentId: one } }));
    const result = await holdThen(
      ['SELECT 1 FROM users WHERE id = $1 FOR NO KEY UPDATE', [h.account]],
      async () => endDepartmentHead(await sa(), first.id, { version: first.version, effectiveTo: today }),
      ["SELECT 1 FROM role_assignments WHERE user_id = $1 AND source = 'DEPARTMENT_HEAD' FOR UPDATE", [h.account]],
    );
    expect(clean(result), holdLine(result)).toEqual(noDeadlock);
  });

  it('F-21: the reminder before a timed sensitive role ends takes the person before it marks the role', async () => {
    const office = await createUser({ kind: 'PAYROLL_OFFICE' });
    await assignRole(office, 'PO', unitA);
    await system((tx) => tx.roleAssignment.updateMany({ where: { userId: office }, data: { validTo: new Date(Date.now() + 3_600_000) } }));
    const result = await holdThen(['SELECT 1 FROM users WHERE id = $1 FOR NO KEY UPDATE', [office]], () => runSensitiveGrantReminders(), [
      'SELECT 1 FROM role_assignments WHERE user_id = $1 FOR UPDATE',
      [office],
    ]);
    expect(clean(result), holdLine(result)).toEqual(noDeadlock);
  });

  it('F-21: taking a task over against a closing that hands tasks back: the representation first, then the task', async () => {
    const principal = await staff();
    const substitute = await staff();
    const representation = newId();
    await startRepresentation(await sa(), representation, {
      employeeId: principal.employeeId,
      substituteUserId: substitute.account,
      startsAt: new Date().toISOString(),
      endsAt: new Date(Date.now() + 3 * 86_400_000).toISOString(),
    });
    const task = await createTask(await sa(), newId(), {
      unitId: unitA,
      title: `Übernahme ${tag}`,
      description: null,
      assigneeUserId: principal.account,
      dueOn: dayFromToday(2),
      dueTime: null,
      reviewRequired: false,
      reviewerUserId: null,
    });
    clearGrantCache();
    const result = await holdThen(
      ['SELECT 1 FROM representations WHERE id = $1 FOR UPDATE', [representation]],
      async () => takeOverTask(await as(substitute.account), representation, task.id),
      ['SELECT 1 FROM tasks WHERE id = $1 FOR UPDATE', [task.id]],
    );
    expect(clean(result), holdLine(result)).toEqual(noDeadlock);
  });

  it('F-13: confirming a change at its deadline minute against the expiry reminder: the reminders first, then the change', async () => {
    const p = await staff();
    const m = nextMonday();
    const s1 = await saveShift(await sa(), newId(), shift(unitA, p.employeeId, plus(m, 3)));
    await publish(unitA, m);
    await saveShift(await sa(), s1.shift.id, {
      ...shift(unitA, p.employeeId, plus(m, 3), { startTime: '10:00' }),
      version: s1.shift.version,
    });
    await publish(unitA, m);
    const change = await system((tx) =>
      tx.shiftChange.findFirstOrThrow({ where: { employeeId: p.employeeId, requiresAcknowledgment: true, acknowledgedAt: null } }),
    );
    const result = await holdThen(
      ["SELECT 1 FROM reminders WHERE entity_type = 'ShiftChange' AND entity_id = $1 AND state = 'SCHEDULED' FOR UPDATE", [change.id]],
      async () => acknowledgeShiftChange(await as(p.account), change.id),
      ['SELECT 1 FROM shift_changes WHERE id = $1 FOR UPDATE', [change.id]],
    );
    expect(clean(result), holdLine(result)).toEqual(noDeadlock);
  });
});

describe('review 08 fixes, part 6: every way of writing a shift, and the same moment (X-21, F-18)', () => {
  it('every way of writing a shift asks "works in this hotel": the drawer refuses, a copy skips, a publication leaves out', async () => {
    const leaver = await staff();
    const colleague = await staff();
    const source = nextMonday();
    // The next week, reserved like every other test's weeks (it is `plus(source, 7)`).
    const target = nextMonday();
    await saveShift(await sa(), newId(), shift(unitA, leaver.employeeId, plus(source, 1)));
    await saveShift(await sa(), newId(), shift(unitA, colleague.employeeId, plus(source, 1)));
    // The exit on the source week's Sunday: the source week stays, the target week is after it.
    await setExitDate(await sa(), leaver.employeeId, { version: await version(leaver.employeeId), exitDate: plus(source, 6) });
    const drawer = await answer(saveShift(await sa(), newId(), shift(unitA, leaver.employeeId, plus(target, 2))));
    const control = await answer(saveShift(await sa(), newId(), shift(unitA, colleague.employeeId, plus(target, 2))));
    const copied = await copyShifts(await sa(), newId(), {
      unitId: unitA,
      sourceWeekStart: source,
      targetWeekStart: target,
      scope: 'WEEK',
    });
    const byPerson = new Map(copied.people.map((person) => [person.employeeId, person]));
    // A draft of the leaver written before the fix (straight into the table): the publication leaves it out.
    const week = await weekOf(unitA, target);
    const legacy = newId();
    await system((tx) =>
      tx.shift.create({
        data: {
          id: legacy,
          unitId: unitA,
          rosterWeekId: week.id,
          shiftKey: legacy,
          employeeId: leaver.employeeId,
          shiftDate: new Date(`${plus(target, 3)}T00:00:00Z`),
          startTime: '06:30',
          endTime: '14:30',
          endsNextDay: false,
          plannedMinutes: 480,
          unitDepartmentId: depA,
          createdById: superAdmin,
          updatedById: superAdmin,
        },
      }),
    );
    await publish(unitA, target);
    const published = await system((tx) =>
      tx.publishedShift.findMany({ where: { rosterVersion: { rosterWeekId: week.id } }, select: { employeeId: true } }),
    );
    expect({
      drawer,
      control,
      leaverCopied: byPerson.get(leaver.employeeId)?.created ?? 0,
      leaverWhy: byPerson.get(leaver.employeeId)?.reasons,
      colleagueCopied: byPerson.get(colleague.employeeId)?.created,
      publishedLeaver: published.filter((row) => row.employeeId === leaver.employeeId).length,
      publishedColleague: published.filter((row) => row.employeeId === colleague.employeeId).length > 0,
    }).toEqual({
      drawer: 'VALIDATION_ERROR:employeeId.not_in_hotel',
      control: 'ok',
      leaverCopied: 0,
      leaverWhy: ['employeeId.not_in_hotel'],
      colleagueCopied: 1,
      publishedLeaver: 0,
      publishedColleague: true,
    });
  });

  /** A person with a change waiting for confirmation (version 2 moved the start). */
  async function openChange() {
    const p = await staff();
    const m = nextMonday();
    const s1 = await saveShift(await sa(), newId(), shift(unitA, p.employeeId, plus(m, 3)));
    await publish(unitA, m);
    await saveShift(await sa(), s1.shift.id, {
      ...shift(unitA, p.employeeId, plus(m, 3), { startTime: '10:00' }),
      version: s1.shift.version,
    });
    await publish(unitA, m);
    const change = await system((tx) =>
      tx.shiftChange.findFirstOrThrow({
        where: { employeeId: p.employeeId, requiresAcknowledgment: true, acknowledgedAt: null, supersededById: null },
      }),
    );
    return { p, m, change };
  }

  // Review 09 fixes, part 5 (F-13): the hold waits until both confirmations wait, and the test checks what two
  // confirmations without the lock would get wrong: the change's version moves once, the week's history has one line.
  it('a confirmation sent twice at the same moment: both wait for the held change, both answer, one confirmation', async () => {
    const { p, m, change } = await openChange();
    const week = await weekOf(unitA, m);
    const confirmedLines = () =>
      system((tx) => tx.auditEntry.count({ where: { entityType: 'RosterWeek', entityId: week.id, action: 'APPROVE' } }));
    const linesBefore = await confirmedLines();
    let answers: string[] = [];
    const held = await holdThen(
      ['SELECT 1 FROM shift_changes WHERE id = $1 FOR UPDATE', [change.id]],
      async () => {
        const ctx = await as(p.account);
        answers = await Promise.all([answer(acknowledgeShiftChange(ctx, change.id)), answer(acknowledgeShiftChange(ctx, change.id))]);
      },
      null,
      2,
    );
    const row = await system((tx) =>
      tx.shiftChange.findUniqueOrThrow({ where: { id: change.id }, select: { acknowledgedAt: true, version: true } }),
    );
    expect(
      {
        waited: held.waited,
        answers,
        confirmed: row.acknowledgedAt !== null,
        versionMoved: row.version - change.version,
        lines: (await confirmedLines()) - linesBefore,
      },
      holdLine(held),
    ).toEqual({
      waited: true,
      answers: ['ok', 'ok'],
      confirmed: true,
      versionMoved: 1,
      lines: 1,
    });
  });

  // Review 09 fixes, part 5 (F-13): the holder plays the publication, the week first, then a row the publication needs
  // and that the waiting draft change must not hold yet: the shift it publishes. A draft change that took its shift
  // before the week would hold it, and the two would meet in a deadlock.
  it('a draft change against a publication of its week: the change waits for the week, then saves', async () => {
    const p = await staff();
    const m = nextMonday();
    const s1 = await saveShift(await sa(), newId(), shift(unitA, p.employeeId, plus(m, 2)));
    const week = await weekOf(unitA, m);
    const held = await holdThen(
      ['SELECT 1 FROM roster_weeks WHERE id = $1 FOR UPDATE', [week.id]],
      async () =>
        saveShift(await sa(), s1.shift.id, {
          ...shift(unitA, p.employeeId, plus(m, 2), { startTime: '09:00' }),
          version: s1.shift.version,
        }),
      ['SELECT 1 FROM shifts WHERE id = $1 FOR UPDATE', [s1.shift.id]],
    );
    const saved = await system((tx) => tx.shift.findUniqueOrThrow({ where: { id: s1.shift.id }, select: { startTime: true } }));
    expect({ waited: held.waited, call: held.call, holder: held.second, startTime: saved.startTime }, holdLine(held)).toEqual({
      waited: true,
      call: 'ok',
      holder: 'ok rows=1',
      startTime: '09:00',
    });
  });

  // Review 09 fixes, part 5 (F-13): the hold waits until both publications wait on the week, so they are let go together
  // (one after the other would give the same answers without any lock).
  it('two publications of one week at the same moment: one publishes, the other answers "changed meanwhile"', async () => {
    const p = await staff();
    const m = nextMonday();
    await saveShift(await sa(), newId(), shift(unitA, p.employeeId, plus(m, 2)));
    const week = await weekOf(unitA, m);
    let answers: string[] = [];
    const held = await holdThen(
      ['SELECT 1 FROM roster_weeks WHERE id = $1 FOR UPDATE', [week.id]],
      async () => {
        const ctx = await sa();
        const asked = { unitId: unitA, weeks: [{ weekId: week.id, version: week.version }] };
        answers = await Promise.all([answer(publishWeeks(ctx, newId(), asked)), answer(publishWeeks(ctx, newId(), asked))]);
      },
      null,
      2,
    );
    const versions = await system((tx) => tx.rosterVersion.count({ where: { rosterWeekId: week.id } }));
    expect({ waited: held.waited, answers: [...answers].sort(), versions }, holdLine(held)).toEqual({
      waited: true,
      answers: ['VERSION_CONFLICT', 'ok'],
      versions: 1,
    });
  });
});
