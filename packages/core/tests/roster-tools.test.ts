// Build step 5, part 3 (docs/plans/roster.md, rules R-14 to R-18): copy, apply a changed model, undo, draft against
// published, the department heads' draft and comments, DH-01, the noticeboard print.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  AppError,
  applyShiftModel,
  buildAuthContext,
  clearGrantCache,
  commentDraft,
  copyShifts,
  createDepartment,
  createEmployee,
  createMasterValue,
  departmentOverview,
  disconnectDb,
  draftAgainstPublished,
  draftComments,
  linkAccount,
  newId,
  publishWeeks,
  rosterPrint,
  rosterWeek,
  saveShift,
  setDepartmentHead,
  setShiftModelValues,
  setUnitDepartment,
  shiftModelApplyCandidates,
  undoMassUpdate,
  type ShiftInput,
} from '../src';
import { stopSenderBoss } from '../src/platform/jobs';
import { deliverNotifications } from '../src/testing';
import { holdLine, holdThen } from '../src/testing/hold';
import { assignRole, createUnit, createUser, dayFromToday, functionValues, moduleLive, system } from './helpers';

const code = (error: unknown) => {
  if (!(error instanceof AppError)) return `non-app-error: ${String(error).slice(0, 200)}`;
  const detail = error.details?.[0];
  return detail && error.code === 'VALIDATION_ERROR' ? `${error.code}:${detail.field}.${detail.code}` : error.code;
};
const answer = (promise: Promise<unknown>) => promise.then(() => 'ok', code);
const tag = Date.now().toString(36).slice(-5);
const as = (userId: string) => buildAuthContext(userId);
let unit: string;
let superAdmin: string;
let director: string;
let depFront: string;
let depHouse: string;
let functionId: string;
let counter = 0;

async function person(unitDepartmentId = depFront, withAccount = false) {
  counter += 1;
  const sa = await as(superAdmin);
  const employee = await createEmployee(sa, newId(), {
    employeeNumber: `RT-${tag}-${counter}`,
    firstName: 'Tara',
    lastName: `Werkzeug ${counter}`,
    email: `rt-${newId()}@example.test`,
    phone: '+49 331 555 8282',
    entryDate: dayFromToday(-100),
    unitId: unit,
    unitDepartmentId,
    functionValueId: functionId,
  });
  if (!withAccount) return { employeeId: employee.id, account: null as string | null };
  const account = await createUser();
  await assignRole(account, 'EMP', unit);
  await linkAccount(sa, employee.id, { version: employee.version, userId: account });
  clearGrantCache();
  return { employeeId: employee.id, account };
}

// Each test takes five weeks of its own (a source and up to four targets).
let weeksAhead = 0;
const nextMonday = () => {
  weeksAhead += 5;
  const day = new Date(`${dayFromToday(7 * weeksAhead)}T00:00:00Z`);
  day.setUTCDate(day.getUTCDate() - ((day.getUTCDay() + 6) % 7));
  return day.toISOString().slice(0, 10);
};
const plus = (day: string, days: number) => new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const shift = (employeeId: string, shiftDate: string, overrides: Partial<ShiftInput> = {}): ShiftInput => ({
  unitId: unit,
  employeeId,
  shiftDate,
  startTime: '06:30',
  endTime: '14:30',
  endsNextDay: false,
  ...overrides,
});
const weekOf = (monday: string) =>
  system((tx) =>
    tx.rosterWeek.findUniqueOrThrow({ where: { unitId_weekStart: { unitId: unit, weekStart: new Date(`${monday}T00:00:00Z`) } } }),
  );
async function publish(monday: string) {
  const week = await weekOf(monday);
  return publishWeeks(await as(director), newId(), { unitId: unit, weeks: [{ weekId: week.id, version: week.version }] });
}
const shiftsIn = (monday: string) =>
  system((tx) => tx.shift.findMany({ where: { week: { unitId: unit, weekStart: new Date(`${monday}T00:00:00Z`) } } }));

beforeAll(async () => {
  functionId = (await functionValues(['Rezeption'])).Rezeption as string;
  unit = await createUnit('RTL');
  superAdmin = await createUser();
  await assignRole(superAdmin, 'SA');
  director = await createUser();
  await assignRole(director, 'LA', unit);
  clearGrantCache();
  await moduleLive(unit, ['roster', 'time'], superAdmin);
  const front = await createDepartment(await as(superAdmin), newId(), {
    code: `TF${tag}`.toUpperCase().slice(0, 10),
    name: `Front ${tag}`,
  });
  const house = await createDepartment(await as(superAdmin), newId(), { code: `TH${tag}`.toUpperCase().slice(0, 10), name: `Haus ${tag}` });
  depFront = (await setUnitDepartment(await as(superAdmin), unit, front.id, true)).inUnit?.unitDepartmentId as string;
  depHouse = (await setUnitDepartment(await as(superAdmin), unit, house.id, true)).inUnit?.unitDepartmentId as string;
});
beforeEach(() => clearGrantCache());
afterAll(async () => {
  await stopSenderBoss();
  await disconnectDb();
});

describe('copy (R-15)', () => {
  it('adds and never replaces: a day that has a shift keeps it and the copy is skipped, or marked; the result says it per person', async () => {
    const a = await person();
    const b = await person(depHouse);
    const source = nextMonday();
    const target = plus(source, 7);
    await saveShift(await as(director), newId(), shift(a.employeeId, source));
    await saveShift(await as(director), newId(), shift(a.employeeId, plus(source, 2)));
    await saveShift(await as(director), newId(), shift(b.employeeId, plus(source, 1)));
    // A already works on the target Wednesday.
    await saveShift(await as(director), newId(), shift(a.employeeId, plus(target, 2), { startTime: '10:00', endTime: '18:00' }));
    const id = newId();
    const input = { unitId: unit, sourceWeekStart: source, targetWeekStart: target, scope: 'WEEK' as const };
    // Review 09 fixes, part 5 (F-13): both copies wait on the held target week and are let go together.
    const ctx = await as(director);
    let both: Awaited<ReturnType<typeof copyShifts>>[] = [];
    const held = await holdThen(
      ['SELECT 1 FROM roster_weeks WHERE id = $1 FOR UPDATE', [(await weekOf(target)).id]],
      async () => {
        both = await Promise.all([copyShifts(ctx, id, input), copyShifts(ctx, id, input)]);
      },
      null,
      2,
    );
    expect({ waited: held.waited, call: held.call }, holdLine(held)).toEqual({ waited: true, call: 'ok' });
    const [result, again] = both as [Awaited<ReturnType<typeof copyShifts>>, Awaited<ReturnType<typeof copyShifts>>];
    expect(again).toEqual(result);
    expect([result.created, result.skipped, result.marked]).toEqual([2, 1, 0]);
    expect(result.people.find((p) => p.employeeId === a.employeeId)?.reasons).toEqual(['same_day']);
    const after = await shiftsIn(target);
    expect(after).toHaveLength(3);
    expect(after.find((s) => s.startTime === '10:00')).toBeDefined();

    // Mark: the copy goes beside the existing shift, marked.
    const third = plus(target, 7);
    await saveShift(await as(director), newId(), shift(a.employeeId, third, { startTime: '15:00', endTime: '22:00' }));
    const marked = await copyShifts(await as(director), newId(), { ...input, targetWeekStart: third, conflictMode: 'MARK' });
    expect([marked.created, marked.skipped, marked.marked]).toEqual([3, 0, 1]);
    const view = await rosterWeek(await as(director), unit, third);
    expect(view.shifts.filter((s) => s.copyConflict)).toHaveLength(1);
  });

  it("a department or chosen people only; nothing to copy is refused; the drawer's refusals are skips (X-21)", async () => {
    const a = await person();
    const b = await person(depHouse);
    const source = nextMonday();
    const target = plus(source, 7);
    await saveShift(await as(director), newId(), shift(a.employeeId, source));
    await saveShift(await as(director), newId(), shift(b.employeeId, source));
    const front = await copyShifts(await as(director), newId(), {
      unitId: unit,
      sourceWeekStart: source,
      targetWeekStart: target,
      scope: 'DEPARTMENT',
      departmentIds: [depFront],
    });
    expect(front.people.map((p) => p.employeeId)).toEqual([a.employeeId]);
    const people = await copyShifts(await as(director), newId(), {
      unitId: unit,
      sourceWeekStart: source,
      targetWeekStart: plus(target, 7),
      scope: 'EMPLOYEES',
      employeeIds: [b.employeeId],
    });
    expect(people.people.map((p) => p.employeeId)).toEqual([b.employeeId]);
    expect(
      await answer(
        copyShifts(await as(director), newId(), {
          unitId: unit,
          sourceWeekStart: plus(source, 70),
          targetWeekStart: target,
          scope: 'WEEK',
        }),
      ),
    ).toBe('NOTHING_TO_COPY');
    // A home-office shift copied for someone who may no longer work from home is skipped with the drawer's reason.
    await system((tx) =>
      tx.shift.updateMany({
        where: { employeeId: a.employeeId, week: { weekStart: new Date(`${source}T00:00:00Z`) } },
        data: { isHomeOffice: true },
      }),
    );
    const home = await copyShifts(await as(director), newId(), {
      unitId: unit,
      sourceWeekStart: source,
      targetWeekStart: plus(target, 14),
      scope: 'EMPLOYEES',
      employeeIds: [a.employeeId],
    });
    expect(home.people[0]?.reasons).toEqual(['isHomeOffice.not_authorised']);
    const employee = await person(depFront, true);
    expect(
      await answer(
        copyShifts(await as(employee.account as string), newId(), {
          unitId: unit,
          sourceWeekStart: source,
          targetWeekStart: target,
          scope: 'WEEK',
        }),
      ),
    ).toBe('PERMISSION_DENIED');
  });
});

describe('undo (R-16)', () => {
  it('the latest mass change goes back while nothing changed since; twice answers it undone', async () => {
    const a = await person();
    const source = nextMonday();
    const target = plus(source, 7);
    await saveShift(await as(director), newId(), shift(a.employeeId, source));
    const copy = await copyShifts(await as(director), newId(), {
      unitId: unit,
      sourceWeekStart: source,
      targetWeekStart: target,
      scope: 'WEEK',
    });
    const view = await rosterWeek(await as(director), unit, target);
    expect(view.undo).toMatchObject({ id: copy.id, available: true });
    expect((await undoMassUpdate(await as(director), copy.id)).undone).toBe(true);
    expect(await shiftsIn(target)).toHaveLength(0);
    expect((await undoMassUpdate(await as(director), copy.id)).undone).toBe(true);
  });

  it('a change in the week, a later mass change or a publication ends it', async () => {
    const a = await person();
    const source = nextMonday();
    const target = plus(source, 7);
    await saveShift(await as(director), newId(), shift(a.employeeId, source));
    const first = await copyShifts(await as(director), newId(), {
      unitId: unit,
      sourceWeekStart: source,
      targetWeekStart: target,
      scope: 'WEEK',
    });
    await saveShift(await as(director), newId(), shift(a.employeeId, plus(target, 4)));
    expect(await answer(undoMassUpdate(await as(director), first.id))).toBe('UNDO_NOT_AVAILABLE');
    expect((await rosterWeek(await as(director), unit, target)).undo?.available).toBe(false);

    const second = await copyShifts(await as(director), newId(), {
      unitId: unit,
      sourceWeekStart: source,
      targetWeekStart: plus(target, 7),
      scope: 'WEEK',
    });
    const third = await copyShifts(await as(director), newId(), {
      unitId: unit,
      sourceWeekStart: source,
      targetWeekStart: plus(target, 14),
      scope: 'WEEK',
    });
    expect(await answer(undoMassUpdate(await as(director), second.id))).toBe('UNDO_NOT_AVAILABLE');
    await publish(plus(target, 14));
    expect(await answer(undoMassUpdate(await as(director), third.id))).toBe('UNDO_NOT_AVAILABLE');
    const employee = await person(depFront, true);
    expect(await answer(undoMassUpdate(await as(employee.account as string), third.id))).toBe('PERMISSION_DENIED');
  });

  it('undo against a new change at the same moment: one of them wins, never a database error', async () => {
    for (let round = 0; round < 4; round += 1) {
      const a = await person();
      const source = nextMonday();
      const target = plus(source, 7);
      await saveShift(await as(director), newId(), shift(a.employeeId, source));
      const copy = await copyShifts(await as(director), newId(), {
        unitId: unit,
        sourceWeekStart: source,
        targetWeekStart: target,
        scope: 'WEEK',
      });
      // Review 09 fixes, part 5 (F-13): both wait on the held target week and are let go together.
      const ctx = await as(director);
      let answers: string[] = [];
      const held = await holdThen(
        ['SELECT 1 FROM roster_weeks WHERE id = $1 FOR UPDATE', [(await weekOf(target)).id]],
        async () => {
          answers = await Promise.all([
            answer(undoMassUpdate(ctx, copy.id)),
            answer(saveShift(ctx, newId(), shift(a.employeeId, plus(target, 3)))),
          ]);
        },
        null,
        2,
      );
      expect(held.waited, holdLine(held)).toBe(true);
      expect(answers.filter((value) => value.startsWith('non-app-error'))).toEqual([]);
      expect(answers[1]).toBe('ok');
      const left = await shiftsIn(target);
      expect(left).toHaveLength(answers[0] === 'ok' ? 1 : 2);
    }
  });
});

describe('a changed model applied to drafts (R-14)', () => {
  it('only drafts that differ from it, never what is published; one mass change, undone once', async () => {
    const a = await person();
    const model = await createMasterValue(await as(director), newId(), {
      listKey: 'shift-model',
      label: `Mittag ${tag}`,
      unitId: unit,
      centralMappingId: (
        await system((tx) =>
          tx.masterValue.findFirstOrThrow({ where: { listKey: 'shift-model', unitId: null, label: 'Früh' }, select: { id: true } }),
        )
      ).id,
    });
    const values = {
      startTime: '11:00',
      endTime: '19:00',
      endsNextDay: false,
      colour: 'amber' as const,
      defaultUnitDepartmentId: null,
      parameters: {},
    };
    await setShiftModelValues(await as(director), model.id, { ...values, version: 0 });
    const published = nextMonday();
    const draft = plus(published, 7);
    const p1 = await saveShift(
      await as(director),
      newId(),
      shift(a.employeeId, published, { shiftModelValueId: model.id, startTime: '11:00', endTime: '19:00' }),
    );
    await publish(published);
    const d1 = await saveShift(
      await as(director),
      newId(),
      shift(a.employeeId, draft, { shiftModelValueId: model.id, startTime: '11:00', endTime: '19:00' }),
    );
    const d2 = await saveShift(
      await as(director),
      newId(),
      shift(a.employeeId, plus(draft, 1), { shiftModelValueId: model.id, startTime: '11:00', endTime: '19:00' }),
    );
    await setShiftModelValues(await as(director), model.id, { ...values, startTime: '11:30', endTime: '19:30', version: 1 });
    const candidates = await shiftModelApplyCandidates(await as(director), model.id, unit);
    expect(candidates.candidates.map((c) => c.id).sort()).toEqual([d1.shift.id, d2.shift.id].sort());
    expect(candidates.publishedCount).toBe(1);
    expect(
      await answer(
        applyShiftModel(await as(director), newId(), {
          unitId: unit,
          valueId: model.id,
          shifts: [{ id: p1.shift.id, version: p1.shift.version }],
        }),
      ),
    ).toBe('INVALID_STATE');
    const applied = await applyShiftModel(await as(director), newId(), {
      unitId: unit,
      valueId: model.id,
      shifts: [{ id: d1.shift.id, version: d1.shift.version }],
    });
    expect(applied.updated).toBe(1);
    const rows = await system((tx) => tx.shift.findMany({ where: { id: { in: [d1.shift.id, d2.shift.id, p1.shift.id] } } }));
    expect(rows.find((r) => r.id === d1.shift.id)?.startTime).toBe('11:30');
    expect(rows.find((r) => r.id === d2.shift.id)?.startTime).toBe('11:00');
    expect(rows.find((r) => r.id === p1.shift.id)?.startTime).toBe('11:00');
    await undoMassUpdate(await as(director), applied.id);
    expect((await system((tx) => tx.shift.findUniqueOrThrow({ where: { id: d1.shift.id } }))).startTime).toBe('11:00');
  });
});

describe('draft against published', () => {
  it('lists what the draft changes against the latest version', async () => {
    const a = await person();
    const monday = nextMonday();
    const s = await saveShift(await as(director), newId(), shift(a.employeeId, monday));
    expect((await draftAgainstPublished(await as(director), unit, monday)).versionNo).toBeNull();
    await publish(monday);
    await saveShift(await as(director), s.shift.id, { ...shift(a.employeeId, monday), endTime: '15:00', version: s.shift.version });
    const compared = await draftAgainstPublished(await as(director), unit, monday);
    expect(compared.versionNo).toBe(1);
    expect(compared.changes).toMatchObject([{ kind: 'CHANGED', fields: ['end'], needsConfirmation: true }]);
  });
});

describe('department heads (R-17, decision 10) and the print (R-18)', () => {
  it('a head reads and comments on the draft of their department; the admins are told; after publication the head no longer sees it', async () => {
    const headPerson = await person(depFront, true);
    const colleague = await person(depFront);
    const houseman = await person(depHouse);
    await setDepartmentHead(await as(superAdmin), newId(), {
      unitDepartmentId: depFront,
      employeeId: headPerson.employeeId,
      effectiveFrom: dayFromToday(0),
    });
    clearGrantCache();
    const head = headPerson.account as string;
    // Next week: DH-01 looks at the drafts of the coming weeks.
    const monday = (() => {
      const day = new Date(`${dayFromToday(7)}T00:00:00Z`);
      day.setUTCDate(day.getUTCDate() - ((day.getUTCDay() + 6) % 7));
      return day.toISOString().slice(0, 10);
    })();
    await saveShift(await as(director), newId(), shift(colleague.employeeId, monday, { internalNote: `Notiz ${tag}` }));
    await saveShift(await as(director), newId(), shift(houseman.employeeId, monday));
    const overview = await departmentOverview(await as(head), unit);
    expect(overview.departments.map((d) => d.id)).toEqual([depFront]);
    expect(overview.drafts.some((d) => d.weekStart === monday)).toBe(true);
    expect(overview.mayComment).toBe(true);

    const draft = await rosterWeek(await as(head), unit, monday);
    expect(draft.shifts.every((s) => s.unitDepartmentId === depFront)).toBe(true);
    expect(draft.undo).toBeNull();
    const id = newId();
    const comment = { unitId: unit, weekStart: monday, unitDepartmentId: depFront, body: 'Bitte Montag früher besetzen.' };
    // Review 09 fixes, part 5 (F-13): the held week stops both at the comment's link to it; they are let go together.
    const headCtx = await as(head);
    let pair: Awaited<ReturnType<typeof commentDraft>>[] = [];
    const held = await holdThen(
      ['SELECT 1 FROM roster_weeks WHERE id = $1 FOR UPDATE', [(await weekOf(monday)).id]],
      async () => {
        pair = await Promise.all([commentDraft(headCtx, id, comment), commentDraft(headCtx, id, comment)]);
      },
      null,
      2,
    );
    expect({ waited: held.waited, call: held.call }, holdLine(held)).toEqual({ waited: true, call: 'ok' });
    const [one, two] = pair as [Awaited<ReturnType<typeof commentDraft>>, Awaited<ReturnType<typeof commentDraft>>];
    expect(two.id).toBe(one.id);
    expect(await system((tx) => tx.rosterDraftComment.count({ where: { id } }))).toBe(1);
    expect(await answer(commentDraft(await as(head), newId(), { ...comment, unitDepartmentId: depHouse }))).toBe('NOT_FOUND');
    await deliverNotifications();
    expect(
      await system((tx) => tx.notification.count({ where: { eventTypeKey: 'roster.draft.comment', recipientUserId: director } })),
    ).toBe(1);
    expect((await draftComments(await as(head), unit, monday)).map((c) => c.id)).toEqual([id]);
    expect((await draftComments(await as(director), unit, monday)).map((c) => c.id)).toEqual([id]);

    await publish(monday);
    expect(await draftComments(await as(head), unit, monday)).toEqual([]);
    expect((await draftComments(await as(director), unit, monday))[0]?.overtaken).toBe(true);

    // The print: the published week without notes, for who may print; an employee may not.
    const printed = await rosterPrint(await as(director), unit, monday);
    expect(printed.version?.versionNo).toBe(1);
    expect(printed.departments.map((d) => d.id).sort()).toEqual([depFront, depHouse].sort());
    expect(JSON.stringify(printed)).not.toContain(`Notiz ${tag}`);
    const employee = await person(depFront, true);
    expect(await answer(rosterPrint(await as(employee.account as string), unit, monday))).toBe('PERMISSION_DENIED');
    expect(await answer(departmentOverview(await as(employee.account as string), unit))).toBe('PERMISSION_DENIED');
  });
});

describe("the demo's roster (scripts/demo-roster.ts)", () => {
  it('runs through the services: two published weeks, an open confirmation, a commented draft', async () => {
    const { seedDemoRoster } = await import('../scripts/demo-roster');
    const demo = await createUnit('RDM');
    const sa = await as(superAdmin);
    const front = await createDepartment(sa, newId(), { code: `DF${tag}`.toUpperCase().slice(0, 10), name: `Demo Front ${tag}` });
    const house = await createDepartment(sa, newId(), { code: `DH${tag}`.toUpperCase().slice(0, 10), name: `Demo Haus ${tag}` });
    const fo = (await setUnitDepartment(sa, demo, front.id, true)).inUnit?.unitDepartmentId as string;
    const hk = (await setUnitDepartment(sa, demo, house.id, true)).inUnit?.unitDepartmentId as string;
    const planner = await createUser();
    await assignRole(planner, 'LA', demo);
    const make = async (unitDepartmentId: string) => {
      counter += 1;
      const account = await createUser();
      await assignRole(account, 'EMP', demo);
      const employee = await createEmployee(sa, newId(), {
        employeeNumber: `RD-${tag}-${counter}`,
        firstName: 'Demo',
        lastName: `Person ${counter}`,
        email: `rd-${newId()}@example.test`,
        phone: '+49 331 555 8383',
        entryDate: dayFromToday(-100),
        unitId: demo,
        unitDepartmentId,
        functionValueId: functionId,
      });
      await linkAccount(sa, employee.id, { version: employee.version, userId: account });
      return { id: employee.id, userId: account };
    };
    const jonas = await make(fo);
    const lea = await make(fo);
    const ayse = await make(hk);
    await setDepartmentHead(sa, newId(), { unitDepartmentId: hk, employeeId: ayse.id, effectiveFrom: dayFromToday(0) });
    // Review 08, F-10: the seed no longer switches the roster live; the hotel has it usable, as the demos do.
    await moduleLive(demo, ['roster', 'time'], superAdmin);
    clearGrantCache();
    const result = await seedDemoRoster({
      unitId: demo,
      planner,
      people: { frontOffice: [jonas, lea], housekeeping: [ayse], changed: jonas, commenter: ayse },
    });
    // Step 6, part 3: last week too, published as before it began, for the time clock's demo week.
    expect(result.weeks).toBe(4);
    const open = await system((tx) =>
      tx.shiftChange.count({ where: { unitId: demo, employeeId: jonas.id, acknowledgedAt: null, requiresAcknowledgment: true } }),
    );
    expect(open).toBe(1);
    expect(await system((tx) => tx.rosterDraftComment.count({ where: { unitId: demo } }))).toBe(1);
  });
});
