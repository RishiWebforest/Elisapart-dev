// Tasks, first slice (docs/plans/demo-employees-tasks.md, rules K-1 to K-5).
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  AppError,
  berlinDate,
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
import { assignRole, createUnit, createUser } from './helpers';

const DAY = 86_400_000;
const day = (offset: number) => berlinDate(new Date(Date.now() + offset * DAY));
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
    expect(created.history[0]).toMatchObject({ action: 'CREATE' });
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
    const people = (await listAssignees(await as(directorA), unitA)).map((p) => p.userId);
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
    expect(done.history.map((h) => h.action)).toEqual(['STATUS_CHANGE', 'STATUS_CHANGE', 'CREATE']);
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
    expect(back.history[0]).toMatchObject({ action: 'RETURN', reason: 'Liste fehlt' });
    const again = await completeTask(await as(anna), created.id, { version: back.version });
    const approved = await reviewTask(await as(directorA), created.id, { version: again.version, decision: 'APPROVE' });
    expect(approved).toMatchObject({ status: 'COMPLETED', returned: false });
    expect(approved.history[0]).toMatchObject({ action: 'APPROVE' });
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
    expect(reopened.history[0]).toMatchObject({ action: 'REOPEN', reason: 'Zwei Schlüssel fehlen noch' });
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
    expect(moved.history[0]?.changes.map((c) => c.field).sort()).toEqual(['assignee', 'description', 'dueOn', 'title']);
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
