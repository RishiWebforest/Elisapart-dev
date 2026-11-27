// Tasks, first slice (docs/plans/demo-employees-tasks.md, rules K-1 to K-5).
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  AppError,
  berlinDayTime,
  buildAuthContext,
  buildViewAsContext,
  cancelTask,
  clearGrantCache,
  completeTask,
  createTask,
  disconnectDb,
  getTask,
  listAssignees,
  listTasks,
  newId,
  reopenTask,
  reviewTask,
  startTask,
  updateTask,
  type CreateTaskInput,
} from '../src';
import { stopSenderBoss } from '../src/platform/jobs';
import { ownerPool, ownerQuery } from '../src/testing';
import { assignRole, createUnit, createUser, dayFromToday, system, historyOf } from './helpers';

const day = dayFromToday;
const code = (error: unknown) => (error instanceof AppError ? error.code : `non-app-error: ${String(error).slice(0, 120)}`);
const answer = (promise: Promise<unknown>) =>
  promise.then(
    () => 'ok',
    (error: unknown) => code(error),
  );

let unitA: string;
let unitB: string;
let superAdmin: string;
let directorA: string;
let directorB: string;
let anna: string; // employees of hotel A
let ben: string;
let cara: string;
let dirk: string; // employee of hotel B

const as = (userId: string) => buildAuthContext(userId);
const task = (overrides: Partial<CreateTaskInput> = {}): CreateTaskInput => ({
  unitId: unitA,
  title: 'Schlüsselkasten Rezeption prüfen',
  description: 'Alle Schlüssel gegen die Liste prüfen.',
  assigneeUserId: anna,
  dueOn: day(0),
  ...overrides,
});

const owner = ownerPool();

/** Every part of a list to pick from (rule PK-1), one after the other. */
async function everyone<T>(read: (cursor: string | null) => Promise<{ items: T[]; nextCursor: string | null }>): Promise<T[]> {
  const all: T[] = [];
  let cursor: string | null = null;
  do {
    const page = await read(cursor);
    all.push(...page.items);
    cursor = page.nextCursor;
  } while (cursor);
  return all;
}

beforeAll(async () => {
  unitA = await createUnit('TKA');
  unitB = await createUnit('TKB');
  superAdmin = await createUser();
  await assignRole(superAdmin, 'SA');
  directorA = await createUser();
  await assignRole(directorA, 'LA', unitA);
  directorB = await createUser();
  await assignRole(directorB, 'LA', unitB);
  [anna, ben, cara] = await Promise.all([createUser(), createUser(), createUser()]);
  for (const user of [anna, ben, cara]) await assignRole(user, 'EMP', unitA);
  dirk = await createUser();
  await assignRole(dirk, 'EMP', unitB);
});

beforeEach(() => clearGrantCache());

afterAll(async () => {
  await owner.end();
  await stopSenderBoss();
  await disconnectDb();
});

describe('tasks: create and see', () => {
  it('K-5: a task gets a process number of its hotel, and the same request sent twice returns it', async () => {
    const id = newId();
    const created = await createTask(await as(directorA), id, task());
    expect(created.number).toMatch(/^TKA-TSK-\d{4}-\d{5}$/);
    expect(created).toMatchObject({ status: 'OPEN', dueOn: day(0), overdue: false, reviewRequired: false, reviewer: null });
    expect(created.assignee.userId).toBe(anna);
    expect((await historyOf(await as(directorA), 'Task', created.id as string))[0]).toMatchObject({ action: 'CREATE' });
    const again = await createTask(await as(directorA), id, task({ title: 'Anders' }));
    expect(again).toMatchObject({ number: created.number, title: created.title });
    const next = await createTask(await as(directorA), newId(), task());
    expect(Number(next.number.slice(-5))).toBe(Number(created.number.slice(-5)) + 1);
  });

  it('K-1: with "own" a task is visible to its responsible person, creator and reviewer, to nobody else', async () => {
    const created = await createTask(await as(ben), newId(), task({ assigneeUserId: anna, reviewRequired: true, reviewerUserId: cara }));
    for (const user of [anna, ben, cara, directorA, superAdmin]) expect((await getTask(await as(user), created.id)).id).toBe(created.id);
    const outsider = await createUser();
    await assignRole(outsider, 'EMP', unitA);
    await expect(getTask(await as(outsider), created.id)).rejects.toMatchObject({ code: 'NOT_FOUND', status: 404 });
    await expect(startTask(await as(outsider), created.id, { version: created.version })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it("K-1: another hotel's people neither see nor change the task, and cannot create one there", async () => {
    const created = await createTask(await as(directorA), newId(), task());
    for (const user of [directorB, dirk]) {
      await expect(getTask(await as(user), created.id)).rejects.toMatchObject({ code: 'NOT_FOUND' });
      await expect(completeTask(await as(user), created.id, { version: created.version })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    }
    await expect(createTask(await as(directorB), newId(), task())).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(listTasks(await as(directorB), { unitId: unitA })).rejects.toMatchObject({ code: 'UNIT_OUT_OF_SCOPE' });
    // A repeated create with the id of a task the person cannot see writes nothing and shows nothing.
    const attempt = task({ unitId: unitB, assigneeUserId: dirk, title: 'Fremd' });
    await expect(createTask(await as(directorB), created.id, attempt)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect((await getTask(await as(directorA), created.id)).title).toBe(created.title);
  });

  it('K-2: the responsible person and the reviewer must have access to the hotel', async () => {
    await expect(createTask(await as(directorA), newId(), task({ assigneeUserId: dirk }))).rejects.toMatchObject({
      code: 'ASSIGNEE_NOT_IN_HOTEL',
    });
    await expect(createTask(await as(directorA), newId(), task({ reviewRequired: true, reviewerUserId: dirk }))).rejects.toMatchObject({
      code: 'ASSIGNEE_NOT_IN_HOTEL',
    });
    const external = await createUser({ kind: 'PAYROLL_OFFICE' });
    await assignRole(external, 'PO', unitA);
    await expect(createTask(await as(directorA), newId(), task({ assigneeUserId: external }))).rejects.toMatchObject({
      code: 'ASSIGNEE_NOT_IN_HOTEL',
    });
    const people = (await everyone(async (cursor) => listAssignees(await as(directorA), unitA, { cursor }))).map((p) => p.userId);
    expect(people).toEqual(expect.arrayContaining([anna, ben, cara, directorA, superAdmin]));
    expect(people).not.toContain(dirk);
    expect(people).not.toContain(external);
    await expect(listAssignees(await as(directorB), unitA)).rejects.toMatchObject({ code: 'UNIT_OUT_OF_SCOPE' });
  });

  it('someone without any task right is refused', async () => {
    const owner_ = await createUser({ kind: 'OWNER_INVESTOR' });
    await assignRole(owner_, 'OWN', unitA);
    await expect(listTasks(await as(owner_))).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
    await expect(createTask(await as(owner_), newId(), task())).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
  });
});

describe('tasks: the tabs of "My tasks"', () => {
  it('today, upcoming, overdue, in progress, for review and history hold what their names say', async () => {
    const person = await createUser();
    await assignRole(person, 'EMP', unitA);
    const director = await as(directorA);
    const make = (title: string, dueOn: string | null, extra: Partial<CreateTaskInput> = {}) =>
      createTask(director, newId(), task({ title, dueOn, assigneeUserId: person, ...extra }));
    const today = await make('heute', day(0));
    await make('morgen', day(1));
    await make('ohne Datum', null);
    const late = await make('gestern', day(-1));
    const running = await make('läuft', day(3));
    const reviewed = await make('zur Prüfung', day(2), { reviewRequired: true });
    const done = await make('erledigt', day(0));
    const me = () => as(person);
    await startTask(await me(), running.id, { version: running.version });
    await completeTask(await me(), reviewed.id, { version: reviewed.version });
    await completeTask(await me(), done.id, { version: done.version });

    const titles = async (tab: Parameters<typeof listTasks>[1]) => (await listTasks(await me(), tab)).items.map((t) => t.title);
    expect(await titles({ tab: 'today' })).toEqual(['heute']);
    expect((await titles({ tab: 'upcoming' })).sort()).toEqual(['läuft', 'morgen', 'ohne Datum']);
    expect(await titles({ tab: 'overdue' })).toEqual(['gestern']);
    expect(await titles({ tab: 'in-progress' })).toEqual(['läuft']);
    expect(await titles({ tab: 'for-review' })).toEqual(['zur Prüfung']);
    expect(await titles({ tab: 'history' })).toEqual(['erledigt']);
    const list = await listTasks(await me(), { tab: 'today' });
    expect(list.counts).toEqual({ today: 1, upcoming: 3, overdue: 1, 'in-progress': 1, 'for-review': 1 });
    expect(list.may).toEqual({ create: true, seeAll: false });
    expect((await getTask(await me(), late.id)).overdue).toBe(true);
    expect((await getTask(await me(), today.id)).overdue).toBe(false);

    // "All": only for those who manage tasks; an employee who asks for it still gets the own ones.
    expect((await listTasks(await me(), { tab: 'today', scope: 'all' })).scope).toBe('mine');
    const all = await listTasks(director, { tab: 'today', scope: 'all', unitId: unitA });
    expect(all.scope).toBe('all');
    expect(all.items.map((t) => t.title)).toContain('heute');
    // The director's own "today" does not hold the employee's task; "for review" holds what waits for the director.
    expect((await listTasks(director, { tab: 'today' })).items.map((t) => t.title)).not.toContain('heute');
    expect((await listTasks(director, { tab: 'for-review' })).items.map((t) => t.title)).toContain('zur Prüfung');
  });
});

describe('tasks: a due time', () => {
  it('a task with a time is due at that moment: "today" until then, overdue from then on; without a time the end of the day counts', async () => {
    const person = await createUser();
    await assignRole(person, 'EMP', unitA);
    const director = await as(directorA);
    const make = (title: string, dueOn: string, dueTime: string | null) =>
      createTask(director, newId(), task({ title, dueOn, dueTime, assigneeUserId: person }));
    const timed = await make('morgen 10 Uhr', day(1), '10:00');
    await make('morgen ganztags', day(1), null);
    await make('übermorgen 0 Uhr', day(2), '00:00');
    expect(timed).toMatchObject({ dueOn: day(1), dueTime: '10:00', overdue: false });
    expect((await historyOf(director, 'Task', timed.id as string))[0]?.changes.map((c) => c.field)).toContain('dueTime');

    const at = async (time: string) => ({ ...(await as(person)), now: berlinDayTime(day(1), time) });
    const titles = async (ctx: Awaited<ReturnType<typeof as>>, tab: 'today' | 'upcoming' | 'overdue') =>
      (await listTasks(ctx, { tab })).items.map((t) => t.title);
    // Now, the day before: everything is still to come.
    expect((await titles(await as(person), 'upcoming')).sort()).toEqual(['morgen 10 Uhr', 'morgen ganztags', 'übermorgen 0 Uhr']);
    // Tomorrow at 09:00: both tasks of the day are "today", the one with a time first; midnight belongs to the day after.
    const morning = await at('09:00');
    expect(await titles(morning, 'today')).toEqual(['morgen 10 Uhr', 'morgen ganztags']);
    expect(await titles(morning, 'upcoming')).toEqual(['übermorgen 0 Uhr']);
    expect(await titles(morning, 'overdue')).toEqual([]);
    // Tomorrow at 10:00 the time has come: overdue, and no longer under "today". The all-day task has until midnight.
    const reached = await at('10:00');
    expect(await titles(reached, 'overdue')).toEqual(['morgen 10 Uhr']);
    expect(await titles(reached, 'today')).toEqual(['morgen ganztags']);
    expect((await getTask(reached, timed.id)).overdue).toBe(true);
    const midnight = { ...(await as(person)), now: berlinDayTime(day(2), '00:00') };
    expect((await titles(midnight, 'overdue')).sort()).toEqual(['morgen 10 Uhr', 'morgen ganztags', 'übermorgen 0 Uhr']);
  });

  it('the time can be changed and taken away again, each change is in the history; a time without a day is refused', async () => {
    const director = await as(directorA);
    const created = await createTask(director, newId(), task());
    expect(created).toMatchObject({ dueOn: day(0), dueTime: null });
    const base = { title: created.title, description: created.description, assigneeUserId: anna };
    const timed = await updateTask(director, created.id, { ...base, version: created.version, dueOn: day(0), dueTime: '23:30' });
    expect(timed).toMatchObject({ dueOn: day(0), dueTime: '23:30' });
    expect((await historyOf(director, 'Task', timed.id as string))[0]?.changes).toEqual([{ field: 'dueTime', old: null, new: '23:30' }]);
    const allDay = await updateTask(director, created.id, { ...base, version: timed.version, dueOn: day(0), dueTime: null });
    expect(allDay).toMatchObject({ dueOn: day(0), dueTime: null });
    await expect(
      updateTask(director, created.id, { ...base, version: allDay.version, dueOn: null, dueTime: '08:00' }),
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    await expect(createTask(director, newId(), task({ dueOn: null, dueTime: '08:00' }))).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
    });
  });
});

describe('tasks: states', () => {
  it('K-3: open → in progress → completed, by the responsible person; a colleague who created it may not do it', async () => {
    const created = await createTask(await as(ben), newId(), task({ assigneeUserId: anna }));
    await expect(startTask(await as(ben), created.id, { version: created.version })).rejects.toMatchObject({ code: 'RECORD_OUT_OF_SCOPE' });
    const started = await startTask(await as(anna), created.id, { version: created.version });
    expect(started.status).toBe('IN_PROGRESS');
    await expect(startTask(await as(anna), created.id, { version: started.version })).rejects.toMatchObject({ code: 'INVALID_STATE' });
    await expect(completeTask(await as(anna), created.id, { version: created.version })).rejects.toMatchObject({
      code: 'VERSION_CONFLICT',
    });
    const done = await completeTask(await as(anna), created.id, { version: started.version });
    expect(done).toMatchObject({ status: 'COMPLETED' });
    expect(done.completedAt).not.toBeNull();
    expect((await historyOf(await as(anna), 'Task', done.id as string)).map((h) => h.action)).toEqual([
      'STATUS_CHANGE',
      'STATUS_CHANGE',
      'CREATE',
    ]);
    expect(done.may).toMatchObject({ start: false, complete: false, reopen: false, cancel: false });
    await expect(completeTask(await as(anna), created.id, { version: done.version })).rejects.toMatchObject({ code: 'INVALID_STATE' });
  });

  it('two "done" at the same moment: one counts', async () => {
    for (let round = 0; round < 5; round += 1) {
      const created = await createTask(await as(directorA), newId(), task());
      const answers = await Promise.all([
        answer(completeTask(await as(anna), created.id, { version: created.version })),
        answer(completeTask(await as(directorA), created.id, { version: created.version })),
      ]);
      expect(answers.sort()).toEqual(['VERSION_CONFLICT', 'ok']);
    }
  });

  it('K-4: with a review the task waits for the reviewer; sending back needs a comment; the doer never approves', async () => {
    const created = await createTask(await as(directorA), newId(), task({ reviewRequired: true }));
    expect(created.reviewer?.userId).toBe(directorA);
    const handedIn = await completeTask(await as(anna), created.id, { version: created.version });
    expect(handedIn.status).toBe('FOR_REVIEW');
    expect(handedIn.may).toMatchObject({ approve: false, sendBack: false, complete: false });
    await expect(reviewTask(await as(anna), created.id, { version: handedIn.version, decision: 'APPROVE' })).rejects.toMatchObject({
      code: 'RECORD_OUT_OF_SCOPE',
    });
    await expect(reviewTask(await as(directorA), created.id, { version: handedIn.version, decision: 'RETURN' })).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
    });
    const back = await reviewTask(await as(directorA), created.id, {
      version: handedIn.version,
      decision: 'RETURN',
      comment: 'Liste fehlt',
    });
    expect(back).toMatchObject({ status: 'IN_PROGRESS', returned: true });
    expect((await historyOf(await as(directorA), 'Task', back.id as string))[0]).toMatchObject({ action: 'RETURN', reason: 'Liste fehlt' });
    const again = await completeTask(await as(anna), created.id, { version: back.version });
    const approved = await reviewTask(await as(directorA), created.id, { version: again.version, decision: 'APPROVE' });
    expect(approved).toMatchObject({ status: 'COMPLETED', returned: false });
    expect((await historyOf(await as(directorA), 'Task', approved.id as string))[0]).toMatchObject({ action: 'APPROVE' });
  });

  it('K-4: the reviewer cannot be the responsible person, at creation or by a later change; a manager who did the task cannot approve it', async () => {
    await expect(createTask(await as(directorA), newId(), task({ assigneeUserId: directorA, reviewRequired: true }))).rejects.toMatchObject(
      { code: 'VALIDATION_ERROR' },
    );
    const created = await createTask(await as(directorA), newId(), task({ reviewRequired: true, reviewerUserId: cara }));
    const input = { version: created.version, title: created.title, description: created.description, dueOn: created.dueOn };
    await expect(updateTask(await as(directorA), created.id, { ...input, assigneeUserId: cara })).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
    });
    // The director takes the task over and does it; approving it is then not theirs, whatever they may manage.
    const moved = await updateTask(await as(directorA), created.id, { ...input, assigneeUserId: directorA });
    const handedIn = await completeTask(await as(directorA), created.id, { version: moved.version });
    await expect(reviewTask(await as(directorA), created.id, { version: handedIn.version, decision: 'APPROVE' })).rejects.toMatchObject({
      code: 'OWN_REQUEST_NOT_ALLOWED',
    });
    expect((await reviewTask(await as(cara), created.id, { version: handedIn.version, decision: 'APPROVE' })).status).toBe('COMPLETED');
  });

  it('K-4: the task keeps who pressed "done"; that person does not approve it, and the name goes when the task comes back or is cancelled', async () => {
    const created = await createTask(await as(ben), newId(), task({ assigneeUserId: anna, reviewRequired: true, reviewerUserId: cara }));
    // The director manages tasks and hands in Anna's task: the record names the director, who gets no approve button.
    const handedIn = await completeTask(await as(directorA), created.id, { version: created.version });
    expect(handedIn.doneBy?.userId).toBe(directorA);
    expect(handedIn.may).toMatchObject({ approve: false, sendBack: false });
    await expect(reviewTask(await as(directorA), created.id, { version: handedIn.version, decision: 'APPROVE' })).rejects.toMatchObject({
      code: 'OWN_REQUEST_NOT_ALLOWED',
    });
    // Sent back by the reviewer: nobody has handed it in any more.
    const back = await reviewTask(await as(cara), created.id, {
      version: handedIn.version,
      decision: 'RETURN',
      comment: 'Die Liste fehlt.',
    });
    expect(back.doneBy).toBeNull();
    // Handed in by Anna herself this time: the director may approve, and the record keeps Anna.
    const again = await completeTask(await as(anna), created.id, { version: back.version });
    expect(again.doneBy?.userId).toBe(anna);
    expect((await getTask(await as(directorA), created.id)).may.approve).toBe(true);
    const approved = await reviewTask(await as(directorA), created.id, { version: again.version, decision: 'APPROVE' });
    expect(approved).toMatchObject({ status: 'COMPLETED' });
    expect(approved.doneBy?.userId).toBe(anna);
    expect((await reopenTask(await as(ben), created.id, { version: approved.version, reason: 'Noch nicht fertig' })).doneBy).toBeNull();

    const second = await createTask(await as(ben), newId(), task({ assigneeUserId: anna, reviewRequired: true, reviewerUserId: cara }));
    const waiting = await completeTask(await as(anna), second.id, { version: second.version });
    expect((await cancelTask(await as(ben), second.id, { version: waiting.version, reason: 'Entfällt' })).doneBy).toBeNull();
  });

  it('K-2: a person whose right to work tasks was taken away is neither offered nor accepted, as responsible or as reviewer', async () => {
    const person = await createUser();
    await assignRole(person, 'EMP', unitA);
    const offered = async () => (await everyone(async (cursor) => listAssignees(await as(ben), unitA, { cursor }))).map((p) => p.userId);
    expect(await offered()).toContain(person);
    await system((tx) =>
      tx.permissionOverride.create({
        data: {
          id: newId(),
          userId: person,
          permissionKey: 'tasks.work',
          effect: 'DENY',
          recordScope: null,
          scopeType: 'UNIT',
          scopeUnitId: unitA,
          reason: 'Keine Aufgaben',
          grantedById: directorA,
        } as never,
      }),
    );
    clearGrantCache();
    expect(await offered()).not.toContain(person);
    await expect(createTask(await as(ben), newId(), task({ assigneeUserId: person }))).rejects.toMatchObject({
      code: 'ASSIGNEE_NOT_IN_HOTEL',
    });
    await expect(createTask(await as(ben), newId(), task({ reviewRequired: true, reviewerUserId: person }))).rejects.toMatchObject({
      code: 'ASSIGNEE_NOT_IN_HOTEL',
    });
    const mine = await createTask(await as(ben), newId(), task({ assigneeUserId: anna }));
    await expect(updateTask(await as(ben), mine.id, { version: mine.version, assigneeUserId: person })).rejects.toMatchObject({
      code: 'ASSIGNEE_NOT_IN_HOTEL',
    });
    // K-6: a change that names one field leaves the others as they are; null removes.
    const renamed = await updateTask(await as(ben), mine.id, { version: mine.version, title: 'Nur der Titel' });
    expect(renamed).toMatchObject({ title: 'Nur der Titel', dueOn: mine.dueOn, description: mine.description });
    expect(renamed.assignee.userId).toBe(anna);
    const cleared = await updateTask(await as(ben), mine.id, { version: renamed.version, dueOn: null });
    expect(cleared).toMatchObject({ dueOn: null, dueTime: null, title: 'Nur der Titel' });
  });

  it('cancel and reopen: by the creator or a manager, with a reason, from the right states only', async () => {
    const created = await createTask(await as(ben), newId(), task({ assigneeUserId: anna }));
    await expect(cancelTask(await as(anna), created.id, { version: created.version, reason: 'nein' })).rejects.toMatchObject({
      code: 'RECORD_OUT_OF_SCOPE',
    });
    await expect(reopenTask(await as(ben), created.id, { version: created.version, reason: 'doch' })).rejects.toMatchObject({
      code: 'INVALID_STATE',
    });
    const done = await completeTask(await as(anna), created.id, { version: created.version });
    await expect(cancelTask(await as(ben), created.id, { version: done.version, reason: 'zu spät' })).rejects.toMatchObject({
      code: 'INVALID_STATE',
    });
    const reopened = await reopenTask(await as(ben), created.id, { version: done.version, reason: 'Zwei Schlüssel fehlen noch' });
    expect(reopened).toMatchObject({ status: 'IN_PROGRESS', completedAt: null });
    expect((await historyOf(await as(ben), 'Task', reopened.id as string))[0]).toMatchObject({
      action: 'REOPEN',
      reason: 'Zwei Schlüssel fehlen noch',
    });
    const cancelled = await cancelTask(await as(directorA), created.id, {
      version: reopened.version,
      reason: 'Erledigt sich mit dem Umbau',
    });
    expect(cancelled).toMatchObject({ status: 'CANCELLED', cancelReason: 'Erledigt sich mit dem Umbau' });
    await expect(startTask(await as(anna), created.id, { version: cancelled.version })).rejects.toMatchObject({ code: 'INVALID_STATE' });
  });

  it('a change of the responsible person starts the task over for them and is in the history', async () => {
    const created = await createTask(await as(directorA), newId(), task());
    const started = await startTask(await as(anna), created.id, { version: created.version });
    const input = { title: 'Neuer Titel', description: null, dueOn: day(5), assigneeUserId: ben };
    await expect(updateTask(await as(anna), created.id, { ...input, version: started.version })).rejects.toMatchObject({
      code: 'RECORD_OUT_OF_SCOPE',
    });
    await expect(
      updateTask(await as(directorA), created.id, { ...input, assigneeUserId: dirk, version: started.version }),
    ).rejects.toMatchObject({
      code: 'ASSIGNEE_NOT_IN_HOTEL',
    });
    const moved = await updateTask(await as(directorA), created.id, { ...input, version: started.version });
    expect(moved).toMatchObject({ status: 'OPEN', title: 'Neuer Titel', dueOn: day(5) });
    expect(moved.assignee.userId).toBe(ben);
    expect((await historyOf(await as(directorA), 'Task', moved.id as string))[0]?.changes.map((c) => c.field).sort()).toEqual([
      'assignee',
      'description',
      'dueOn',
      // Review 03 F-09 (slice 2e part 2): the reset to "open" is in the history too.
      'status',
      'title',
    ]);
    // The former responsible person no longer sees it.
    await expect(getTask(await as(anna), created.id)).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});

describe('tasks: view as another person, and the table', () => {
  it('nothing is changed in a view', async () => {
    const created = await createTask(await as(directorA), newId(), task());
    const view = await buildViewAsContext(await as(superAdmin), { id: newId(), targetUserId: anna });
    expect((await getTask(view, created.id)).may.complete).toBe(true);
    await expect(completeTask(view, created.id, { version: created.version })).rejects.toMatchObject({ code: 'VIEW_AS_READ_ONLY' });
    await expect(createTask(view, newId(), task())).rejects.toMatchObject({ code: 'VIEW_AS_READ_ONLY' });
  });

  it('the database keeps "completed" and its time together, whoever writes', async () => {
    const created = await createTask(await as(directorA), newId(), task());
    await expect(ownerQuery(owner, `UPDATE tasks SET status = 'COMPLETED' WHERE id = $1`, [created.id])).rejects.toThrow(/tasks_completed/);
    await expect(ownerQuery(owner, `UPDATE tasks SET status = 'CANCELLED' WHERE id = $1`, [created.id])).rejects.toThrow(/tasks_cancelled/);
  });
});
