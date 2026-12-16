// Review 03 (25 Nov 2026): tasks, first slice. Cases the module's own tests (tasks.test.ts) do not
// cover: every action from every state for every kind of actor, checked against the buttons the
// detail offers; stale versions; the borders of the tabs, also across a clock change; duplicates and
// same-moment requests; who can be made responsible; another hotel; a module that is not live.
// A test marked `it.fails` asserts the correct behaviour and fails today because of the defect named
// in the KNOWN-ISSUE line above it (docs/KNOWN-ISSUES.md, "Review 03").
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  AppError,
  berlinDate,
  berlinDayEnd,
  berlinDayStart,
  berlinDayTime,
  berlinTime,
  buildAuthContext,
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
  type TaskDetail,
  type TaskStatus,
} from '../src';
import { stopSenderBoss } from '../src/platform/jobs';
import { ownerPool, ownerQuery } from '../src/testing';
import { assignRole, createUnit, createUser, dayFromToday, system, historyOf } from './helpers';

const DAY = 86_400_000;
const day = dayFromToday;
const code = (error: unknown) => (error instanceof AppError ? error.code : `non-app-error: ${String(error).slice(0, 160)}`);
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
let anna: string; // responsible person
let ben: string; // creator, an employee
let cara: string; // reviewer
let dirk: string; // employee of hotel B

const as = (userId: string, now?: Date) => buildAuthContext(userId, now ? { now } : {});
const task = (overrides: Partial<CreateTaskInput> = {}): CreateTaskInput => ({
  unitId: unitA,
  title: 'Minibar Zimmer 12 auffüllen',
  description: null,
  assigneeUserId: anna,
  dueOn: day(1),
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
  unitA = await createUnit('RTA');
  unitB = await createUnit('RTB');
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

// ── Every action from every state, for every kind of actor ───────────────────

const STATES: readonly TaskStatus[] = ['OPEN', 'IN_PROGRESS', 'FOR_REVIEW', 'COMPLETED', 'CANCELLED'];
const ACTIONS = ['start', 'complete', 'approve', 'sendBack', 'reopen', 'cancel', 'edit'] as const;
type Action = (typeof ACTIONS)[number];

/** A task with a review (creator ben, responsible anna, reviewer cara) brought into a state. */
async function inState(state: TaskStatus): Promise<TaskDetail> {
  let current = await createTask(await as(ben), newId(), task({ reviewRequired: true, reviewerUserId: cara }));
  if (state === 'OPEN') return current;
  if (state === 'CANCELLED') return cancelTask(await as(ben), current.id, { version: current.version, reason: 'entfällt' });
  current = await startTask(await as(anna), current.id, { version: current.version });
  if (state === 'IN_PROGRESS') return current;
  current = await completeTask(await as(anna), current.id, { version: current.version });
  if (state === 'FOR_REVIEW') return current;
  return reviewTask(await as(cara), current.id, { version: current.version, decision: 'APPROVE' });
}

async function act(userId: string, action: Action, current: { id: string; version: number; title: string }, version = current.version) {
  const ctx = await as(userId);
  switch (action) {
    case 'start':
      return startTask(ctx, current.id, { version });
    case 'complete':
      return completeTask(ctx, current.id, { version });
    case 'approve':
      return reviewTask(ctx, current.id, { version, decision: 'APPROVE' });
    case 'sendBack':
      return reviewTask(ctx, current.id, { version, decision: 'RETURN', comment: 'Foto fehlt' });
    case 'reopen':
      return reopenTask(ctx, current.id, { version, reason: 'noch nicht fertig' });
    case 'cancel':
      return cancelTask(ctx, current.id, { version, reason: 'entfällt' });
    case 'edit':
      return updateTask(ctx, current.id, { version, title: `${current.title} (geändert)`, assigneeUserId: anna, dueOn: day(1) });
  }
}

/** The states each action is allowed from (module notes, "States"; K-3). */
const ALLOWED_FROM: Record<Action, readonly TaskStatus[]> = {
  start: ['OPEN'],
  complete: ['OPEN', 'IN_PROGRESS'],
  approve: ['FOR_REVIEW'],
  sendBack: ['FOR_REVIEW'],
  reopen: ['COMPLETED'],
  cancel: ['OPEN', 'IN_PROGRESS', 'FOR_REVIEW'],
  edit: ['OPEN', 'IN_PROGRESS'],
};

describe('review 03, tasks: every action from every state', () => {
  it('K-3: someone who manages tasks gets each action from its states only, "invalid state" from every other', async () => {
    const wrong: string[] = [];
    for (const state of STATES) {
      for (const action of ACTIONS) {
        const current = await inState(state);
        const got = await answer(act(directorA, action, current));
        const expected = ALLOWED_FROM[action].includes(state) ? 'ok' : 'INVALID_STATE';
        if (got !== expected) wrong.push(`${action} from ${state}: ${got}, expected ${expected}`);
      }
    }
    expect(wrong).toEqual([]);
  }, 120_000);

  it('a refused action changes nothing: state, version and history stay as they were', async () => {
    for (const [state, action] of [
      ['COMPLETED', 'cancel'],
      ['CANCELLED', 'reopen'],
      ['FOR_REVIEW', 'edit'],
      ['OPEN', 'approve'],
    ] as const) {
      const current = await inState(state);
      expect(await answer(act(directorA, action, current)), `${action} from ${state}`).toBe('INVALID_STATE');
      const after = await getTask(await as(directorA), current.id);
      expect([after.status, after.version, (await historyOf(await as(directorA), 'Task', after.id as string)).length]).toEqual([
        current.status,
        current.version,
        (await historyOf(await as(directorA), 'Task', current.id as string)).length,
      ]);
    }
  });

  it('the buttons the detail offers are exactly the actions the server carries out, for creator, responsible person, reviewer and manager', async () => {
    const wrong: string[] = [];
    const actors = { creator: ben, responsible: anna, reviewer: cara, manager: directorA };
    for (const state of STATES) {
      for (const [name, userId] of Object.entries(actors)) {
        for (const action of ACTIONS) {
          const current = await inState(state);
          const offered = (await getTask(await as(userId), current.id)).may[action];
          const got = await answer(act(userId, action, current));
          if ((got === 'ok') !== offered) wrong.push(`${name}, ${action} from ${state}: offered ${offered}, answer ${got}`);
        }
      }
    }
    expect(wrong).toEqual([]);
  }, 300_000);

  it('each kind of actor is refused the actions of the others with "outside your area", not with a state error', async () => {
    const open = await inState('OPEN');
    // The creator neither starts nor finishes; the responsible person and the reviewer neither cancel nor edit.
    for (const action of ['start', 'complete'] as const) expect(await answer(act(ben, action, open))).toBe('RECORD_OUT_OF_SCOPE');
    for (const user of [anna, cara]) {
      for (const action of ['cancel', 'edit'] as const) expect(await answer(act(user, action, open))).toBe('RECORD_OUT_OF_SCOPE');
    }
    for (const action of ['start', 'complete'] as const) expect(await answer(act(cara, action, open))).toBe('RECORD_OUT_OF_SCOPE');
    const waiting = await inState('FOR_REVIEW');
    for (const user of [ben, anna]) expect(await answer(act(user, 'approve', waiting))).toBe('RECORD_OUT_OF_SCOPE');
    const done = await inState('COMPLETED');
    for (const user of [anna, cara]) expect(await answer(act(user, 'reopen', done))).toBe('RECORD_OUT_OF_SCOPE');
  });

  it('every action needs the current version; a stale one is refused and changes nothing', async () => {
    for (const [state, action] of [
      ['OPEN', 'start'],
      ['IN_PROGRESS', 'complete'],
      ['FOR_REVIEW', 'approve'],
      ['FOR_REVIEW', 'sendBack'],
      ['COMPLETED', 'reopen'],
      ['IN_PROGRESS', 'cancel'],
      ['IN_PROGRESS', 'edit'],
    ] as const) {
      const current = await inState(state);
      for (const version of [current.version - 1, current.version + 1]) {
        expect(await answer(act(directorA, action, current, version)), `${action}, version ${version}`).toBe('VERSION_CONFLICT');
      }
      expect((await getTask(await as(directorA), current.id)).version).toBe(current.version);
    }
  });

  it('every change raises the version by exactly one', async () => {
    let current = await createTask(await as(ben), newId(), task({ reviewRequired: true, reviewerUserId: cara }));
    const versions = [current.version];
    for (const [user, action] of [
      [ben, 'edit'],
      [anna, 'start'],
      [anna, 'complete'],
      [cara, 'sendBack'],
      [anna, 'complete'],
      [cara, 'approve'],
      [ben, 'reopen'],
      [ben, 'cancel'],
    ] as const) {
      current = await act(user, action, current);
      versions.push(current.version);
    }
    expect(versions).toEqual(versions.map((_, index) => (versions[0] as number) + index));
    expect(current.status).toBe('CANCELLED');
  });
});

// ── The review (K-4) ─────────────────────────────────────────────────────────

describe('review 03, tasks: the review', () => {
  it('K-4: whoever pressed "done" does not approve the same task, also when it was not their own task', async () => {
    const created = await createTask(await as(ben), newId(), task({ reviewRequired: true, reviewerUserId: cara }));
    const handedIn = await completeTask(await as(directorA), created.id, { version: created.version });
    expect(handedIn.status).toBe('FOR_REVIEW');
    expect(await answer(reviewTask(await as(directorA), created.id, { version: handedIn.version, decision: 'APPROVE' }))).toBe(
      'OWN_REQUEST_NOT_ALLOWED',
    );
  });

  it('a reviewer of another hotel, an external account and the responsible person are refused as reviewer', async () => {
    const external = await createUser({ kind: 'OWNER_INVESTOR' });
    await assignRole(external, 'OWN', unitA);
    for (const reviewerUserId of [dirk, external]) {
      expect(await answer(createTask(await as(ben), newId(), task({ reviewRequired: true, reviewerUserId })))).toBe(
        'ASSIGNEE_NOT_IN_HOTEL',
      );
    }
    expect(await answer(createTask(await as(ben), newId(), task({ reviewRequired: true, reviewerUserId: anna })))).toBe('VALIDATION_ERROR');
  });

  it('without "review required" a named reviewer is not stored and "done" completes the task', async () => {
    const created = await createTask(await as(ben), newId(), task({ reviewRequired: false, reviewerUserId: cara }));
    expect(created.reviewer).toBeNull();
    await expect(getTask(await as(cara), created.id)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect((await completeTask(await as(anna), created.id, { version: created.version })).status).toBe('COMPLETED');
  });

  it('approve and send back at the same moment: one counts, the other is told the task changed', async () => {
    for (let round = 0; round < 6; round += 1) {
      const waiting = await inState('FOR_REVIEW');
      const answers = await Promise.all([
        answer(reviewTask(await as(cara), waiting.id, { version: waiting.version, decision: 'APPROVE' })),
        answer(reviewTask(await as(directorA), waiting.id, { version: waiting.version, decision: 'RETURN', comment: 'fehlt' })),
      ]);
      expect(answers.sort()).toEqual(['VERSION_CONFLICT', 'ok']);
    }
  });

  it('a task sent back and handed in again is no longer marked "returned"; a reopened one has no completion time', async () => {
    const waiting = await inState('FOR_REVIEW');
    const back = await reviewTask(await as(cara), waiting.id, { version: waiting.version, decision: 'RETURN', comment: 'fehlt' });
    expect(back.returned).toBe(true);
    const again = await completeTask(await as(anna), waiting.id, { version: back.version });
    expect([again.status, again.returned]).toEqual(['FOR_REVIEW', false]);
    const done = await reviewTask(await as(cara), waiting.id, { version: again.version, decision: 'APPROVE' });
    const reopened = await reopenTask(await as(ben), waiting.id, { version: done.version, reason: 'doch nicht' });
    expect([reopened.status, reopened.completedAt, reopened.returned]).toEqual(['IN_PROGRESS', null, false]);
    // A reopened task with a review goes through the review again.
    expect((await completeTask(await as(anna), waiting.id, { version: reopened.version })).status).toBe('FOR_REVIEW');
  });
});

// ── Creating: duplicates, same moment, validation in the service ─────────────

describe('review 03, tasks: creating', () => {
  it('ten tasks created at the same moment get ten different numbers without a gap', async () => {
    const ctx = await as(directorA);
    const created = await Promise.all(Array.from({ length: 10 }, () => createTask(ctx, newId(), task())));
    const numbers = created.map((t) => Number(t.number.slice(-5))).sort((a, b) => a - b);
    expect(new Set(numbers).size).toBe(10);
    expect((numbers[9] as number) - (numbers[0] as number)).toBe(9);
  });

  it('the same create sent five times at the same moment makes one task, and every caller gets it', async () => {
    const id = newId();
    const ctx = await as(directorA);
    const answers = await Promise.all(Array.from({ length: 5 }, () => createTask(ctx, id, task({ title: 'Einmal' }))));
    expect(new Set(answers.map((t) => t.number)).size).toBe(1);
    const rows = await ownerQuery<{ count: string }>(owner, `SELECT count(*) AS count FROM tasks WHERE id = $1`, [id]);
    expect(Number(rows[0]?.count)).toBe(1);
    expect((await historyOf(ctx, 'Task', answers[0]?.id as string)).filter((h) => h.action === 'CREATE')).toHaveLength(1);
  });

  it('a hotel that does not exist, a person who does not exist, and the own hotel of another person are refused', async () => {
    expect(await answer(createTask(await as(directorA), newId(), task({ unitId: newId() })))).toBe('NOT_FOUND');
    expect(await answer(createTask(await as(directorA), newId(), task({ assigneeUserId: newId() })))).toBe('ASSIGNEE_NOT_IN_HOTEL');
    expect(await answer(createTask(await as(ben), newId(), task({ unitId: unitB, assigneeUserId: dirk })))).toBe('NOT_FOUND');
  });

  it('a time without a day is refused at creation and on a change', async () => {
    expect(await answer(createTask(await as(ben), newId(), task({ dueOn: null, dueTime: '09:00' })))).toBe('VALIDATION_ERROR');
    const created = await createTask(await as(ben), newId(), task({ dueOn: day(1), dueTime: '09:00' }));
    expect(
      await answer(
        updateTask(await as(ben), created.id, {
          version: created.version,
          title: created.title,
          assigneeUserId: anna,
          dueOn: null,
          dueTime: '09:00',
        }),
      ),
    ).toBe('VALIDATION_ERROR');
  });

  it('a change that does not name the due date or the description leaves them as they are', async () => {
    const created = await createTask(await as(ben), newId(), task({ description: 'Bitte bis zum Abend', dueOn: day(3), dueTime: '18:00' }));
    const changed = await updateTask(await as(ben), created.id, { version: created.version, title: 'Neuer Titel', assigneeUserId: anna });
    expect([changed.title, changed.dueOn, changed.dueTime, changed.description]).toEqual([
      'Neuer Titel',
      day(3),
      '18:00',
      'Bitte bis zum Abend',
    ]);
  });
});

// ── Who can be responsible (K-2) ─────────────────────────────────────────────

describe('review 03, tasks: who can be responsible', () => {
  it('K-2: a role that has ended, has not started yet or has run out does not make a person assignable; a deactivated account neither', async () => {
    const [ended, planned, ranOut, deactivated] = await Promise.all([createUser(), createUser(), createUser(), createUser()]);
    for (const user of [ended, planned, ranOut, deactivated]) await assignRole(user, 'EMP', unitA);
    const now = Date.now();
    await system(async (tx) => {
      await tx.roleAssignment.updateMany({ where: { userId: ended }, data: { endedAt: new Date(now - 1000) } });
      await tx.roleAssignment.updateMany({ where: { userId: planned }, data: { validFrom: new Date(now + DAY) } });
      await tx.roleAssignment.updateMany({
        where: { userId: ranOut },
        data: { validFrom: new Date(now - 2 * DAY), validTo: new Date(now - 1000) },
      });
      await tx.user.update({ where: { id: deactivated }, data: { status: 'DEACTIVATED', deactivatedAt: new Date(now - 1000) } });
    });
    const offered = (await everyone(async (cursor) => listAssignees(await as(ben), unitA, { cursor }))).map((p) => p.userId);
    for (const user of [ended, planned, ranOut, deactivated]) {
      expect(offered).not.toContain(user);
      expect(await answer(createTask(await as(ben), newId(), task({ assigneeUserId: user })))).toBe('ASSIGNEE_NOT_IN_HOTEL');
    }
    const open = await createTask(await as(ben), newId(), task());
    expect(
      await answer(
        updateTask(await as(ben), open.id, { version: open.version, title: open.title, assigneeUserId: ended, dueOn: open.dueOn }),
      ),
    ).toBe('ASSIGNEE_NOT_IN_HOTEL');
  });

  // Changed with the fix (plans/review-03-fixes.md, decision 1): the test expected an account with only the
  // department-head profile to be offered and to open the task. A department head is always also an
  // employee; with that profile alone a person is not offered, with both they are and open the task.
  it('K-2: whoever can be made responsible for a task can open it', async () => {
    const head = await createUser();
    await assignRole(head, 'DH', unitA);
    expect((await everyone(async (cursor) => listAssignees(await as(ben), unitA, { cursor }))).map((p) => p.userId)).not.toContain(head);
    expect(await answer(createTask(await as(ben), newId(), task({ assigneeUserId: head })))).toBe('ASSIGNEE_NOT_IN_HOTEL');
    expect(await answer(createTask(await as(ben), newId(), task({ reviewRequired: true, reviewerUserId: head })))).toBe(
      'ASSIGNEE_NOT_IN_HOTEL',
    );

    await assignRole(head, 'EMP', unitA);
    clearGrantCache();
    expect((await everyone(async (cursor) => listAssignees(await as(ben), unitA, { cursor }))).map((p) => p.userId)).toContain(head);
    await createTask(await as(ben), newId(), task({ assigneeUserId: head, title: 'Für die Abteilungsleitung', dueOn: day(3) }));
    const mine = await listTasks(await as(head), { tab: 'upcoming', limit: 100 }).then(
      (list) => list.items.map((t) => t.title),
      (error: unknown) => [code(error)],
    );
    expect(mine).toContain('Für die Abteilungsleitung');
  });

  it('the list of assignable people is refused for a hotel outside the own area and for someone without the right to create tasks', async () => {
    expect(await answer(listAssignees(await as(ben), unitB))).toBe('UNIT_OUT_OF_SCOPE');
    const office = await createUser({ kind: 'PAYROLL_OFFICE' });
    await assignRole(office, 'PO', unitA);
    expect(await answer(listAssignees(await as(office), unitA))).toBe('PERMISSION_DENIED');
  });

  it('a person whose access to the hotel ended keeps no way into the task; the creator gives it to someone else', async () => {
    const leaver = await createUser();
    await assignRole(leaver, 'EMP', unitA);
    const created = await createTask(await as(ben), newId(), task({ assigneeUserId: leaver }));
    await system((tx) => tx.roleAssignment.updateMany({ where: { userId: leaver }, data: { endedAt: new Date(Date.now() - 1000) } }));
    clearGrantCache();
    expect(await answer(getTask(await as(leaver), created.id))).not.toBe('ok');
    expect(await answer(startTask(await as(leaver), created.id, { version: created.version }))).not.toBe('ok');
    const moved = await updateTask(await as(ben), created.id, {
      version: created.version,
      title: created.title,
      assigneeUserId: anna,
      dueOn: created.dueOn,
    });
    expect(moved.assignee.userId).toBe(anna);
  });
});

// ── Lists: another hotel, "all", paging ──────────────────────────────────────

describe('review 03, tasks: lists', () => {
  it('"all" is honoured only for someone who manages tasks, and never reaches another hotel', async () => {
    const mine = await createTask(await as(directorA), newId(), task({ assigneeUserId: cara, title: 'Nur für Cara' }));
    const other = await createTask(await as(directorB), newId(), task({ unitId: unitB, assigneeUserId: dirk, title: 'Hotel B' }));
    const forEmployee = await listTasks(await as(anna), { scope: 'all', tab: 'upcoming', limit: 100 });
    expect(forEmployee.scope).toBe('mine');
    expect(forEmployee.may.seeAll).toBe(false);
    expect(forEmployee.items.map((t) => t.id)).not.toContain(mine.id);
    const forDirector = await listTasks(await as(directorA), { scope: 'all', tab: 'upcoming', limit: 100 });
    expect(forDirector.scope).toBe('all');
    expect(forDirector.items.map((t) => t.id)).toContain(mine.id);
    expect(forDirector.items.every((t) => t.unitId === unitA)).toBe(true);
    const everything = await listTasks(await as(superAdmin), { scope: 'all', tab: 'upcoming', unitId: unitB, limit: 100 });
    expect(everything.items.map((t) => t.id)).toContain(other.id);
    expect(everything.items.every((t) => t.unitId === unitB)).toBe(true);
  });

  it('paging: the pages hold every task once, a page past the end is the last page (LS-2)', async () => {
    const fresh = await createUser();
    await assignRole(fresh, 'EMP', unitA);
    const ids: string[] = [];
    for (let index = 0; index < 7; index += 1) {
      ids.push((await createTask(await as(ben), newId(), task({ assigneeUserId: fresh, dueOn: day(2 + index) }))).id);
    }
    const seen: string[] = [];
    for (const page of [1, 2, 3]) {
      const list = await listTasks(await as(fresh), { tab: 'upcoming', page, limit: 3 });
      expect(list.pagination).toEqual({ page, limit: 3, total: 7 });
      seen.push(...list.items.map((t) => t.id));
    }
    expect(seen).toEqual(ids);
    const beyond = await listTasks(await as(fresh), { tab: 'upcoming', page: 9, limit: 3 });
    expect(beyond.pagination).toEqual({ page: 3, limit: 3, total: 7 });
    expect(beyond.items.map((t) => t.id)).toEqual(ids.slice(6));
    expect((await listTasks(await as(fresh), { tab: 'upcoming', limit: 1000 })).pagination.limit).toBe(100);
    expect(beyond.counts.upcoming).toBe(7);
  });

  // Review 03, F-09 (fixed with slice 2e part 2): a task given to someone else goes back to "open", and the
  // history says so.
  it('the history of a task says when a change of the responsible person set it back to "open"', async () => {
    const created = await createTask(await as(ben), newId(), task());
    const started = await startTask(await as(anna), created.id, { version: created.version });
    const moved = await updateTask(await as(ben), created.id, {
      version: started.version,
      title: created.title,
      assigneeUserId: cara,
      dueOn: created.dueOn,
    });
    expect(moved.status).toBe('OPEN');
    expect((await historyOf(await as(ben), 'Task', moved.id as string))[0]?.changes.map((c) => c.field)).toContain('status');
  });

  // Fixed with slice 2a (rule LS-2, review 03 F-15): an id that is not one never reaches the database.
  it('an id that only looks like one is answered "not found"', async () => {
    for (const id of ['-'.repeat(36), 'a'.repeat(36)]) expect(await answer(getTask(await as(anna), id)), id).toBe('NOT_FOUND');
  });

  // Rule LS-2 (slice 2a; review 03 F-15): a page past the end is answered with the last page, and the
  // answer says which page it is; a number the database could not take is no different.
  it('a page number far past the end, also one of 20 digits, is answered with the last page', async () => {
    await createTask(await as(ben), newId(), task());
    const first = await listTasks(await as(anna), { tab: 'upcoming', page: 1, limit: 100 });
    const pages = Math.max(1, Math.ceil(first.pagination.total / 100));
    for (const page of [100_000_000, 1e20, Number.POSITIVE_INFINITY, Number.NaN]) {
      const list = await listTasks(await as(anna), { tab: 'upcoming', page, limit: 100 });
      expect(list.pagination.page, `page ${page}`).toBe(Number.isFinite(page) ? pages : 1);
      if (Number.isFinite(page)) expect(list.items.length, `page ${page}`).toBeGreaterThan(0);
    }
  });

  // Rule LS-1: the list is sorted on the server; without a choice by due time, the history by last change.
  it('the list sorts by due time, title, creation and last change, and refuses any other order', async () => {
    const tag = `Sort${Date.now().toString(36)}`;
    for (const [title, dueOn] of [
      [`${tag} B`, day(9)],
      [`${tag} A`, day(12)],
      [`${tag} C`, day(6)],
    ] as const)
      await createTask(await as(ben), newId(), task({ title, dueOn }));
    const titles = async (sort?: string) =>
      (await listTasks(await as(anna), { tab: 'upcoming', sort, limit: 100 })).items
        .filter((t) => t.title.startsWith(tag))
        .map((t) => t.title.slice(-1));
    expect(await titles()).toEqual(['C', 'B', 'A']);
    expect(await titles('-due')).toEqual(['A', 'B', 'C']);
    expect(await titles('title')).toEqual(['A', 'B', 'C']);
    expect(await titles('-created')).toEqual(['C', 'A', 'B']);
    expect((await listTasks(await as(anna), { tab: 'history' })).sort).toBe('-updated');
    for (const sort of ['priority', '-', 'due,title'])
      await expect(listTasks(await as(anna), { sort }), sort).rejects.toMatchObject({ code: 'VALIDATION_ERROR', status: 400 });
  });

  it('a module that is in Test for the hotel: employees neither create nor see its tasks; nothing of it reaches their lists', async () => {
    const unitC = await createUnit('RTC');
    const employee = await createUser();
    await assignRole(employee, 'EMP', unitC);
    const director = await createUser();
    await assignRole(director, 'LA', unitC);
    const created = await createTask(await as(director), newId(), task({ unitId: unitC, assigneeUserId: employee }));
    expect((await getTask(await as(employee), created.id)).id).toBe(created.id);
    await system((tx) => tx.unitModule.create({ data: { id: newId(), unitId: unitC, module: 'tasks', stage: 'TEST' } }));
    clearGrantCache();
    expect(await answer(createTask(await as(employee), newId(), task({ unitId: unitC, assigneeUserId: employee })))).toBe(
      'MODULE_NOT_LIVE',
    );
    expect(await answer(getTask(await as(employee), created.id))).toBe('NOT_FOUND');
    expect(await answer(startTask(await as(employee), created.id, { version: created.version }))).toBe('NOT_FOUND');
    const list = await listTasks(await as(employee), { tab: 'upcoming' });
    expect([list.items.length, list.counts.upcoming]).toEqual([0, 0]);
  });
});

// ── Due day and time: the borders of the tabs ────────────────────────────────

describe('review 03, tasks: the borders of "today", "upcoming" and "overdue"', () => {
  // 27 Mar 2027, 10:00 in Berlin; the clocks go forward in the night that follows.
  const D = '2027-03-27';
  const D1 = '2027-03-28';
  const T0 = berlinDayTime(D, '10:00');

  // Review 09 fixes, part 5 (F-13): the clock is set (`at`: the rights built on the real clock, then the fixed time)
  // and the assignee's role starts on a fixed day before it, so the test keeps working once 27 March 2027 has passed.
  const at = async (userId: string, now: Date) => ({ ...(await as(userId)), now });

  it('at every instant each open task is in exactly one of the three tabs, and "overdue" is what the row says', async () => {
    const person = await createUser();
    await assignRole(person, 'EMP', unitA, { validFrom: new Date('2026-01-01T00:00:00Z') });
    const make = async (label: string, dueOn: string | null, dueTime: string | null = null) =>
      [label, (await createTask(await at(ben, T0), newId(), task({ assigneeUserId: person, title: label, dueOn, dueTime }))).id] as const;
    const made = new Map<string, string>([
      await make('none', null),
      await make('today', D),
      await make('today 10:00', D, '10:00'),
      await make('today 10:01', D, '10:01'),
      await make('today 23:59', D, '23:59'),
      await make('tomorrow 00:00', D1, '00:00'),
      await make('tomorrow', D1),
      await make('yesterday', '2027-03-26'),
      await make('tomorrow 12:00', D1, '12:00'),
    ]);
    const label = new Map([...made].map(([name, id]) => [id, name]));
    const tabsAt = async (now: Date) => {
      const result: Record<string, string[]> = {};
      for (const tab of ['today', 'upcoming', 'overdue'] as const) {
        const list = await listTasks(await at(person, now), { tab, limit: 100 });
        expect(list.counts[tab], `${tab} count at ${now.toISOString()}`).toBe(list.items.length);
        for (const item of list.items) expect(item.overdue, `${item.title} at ${now.toISOString()}`).toBe(tab === 'overdue');
        result[tab] = list.items.map((item) => label.get(item.id) as string).sort();
      }
      return result;
    };
    const midnight = berlinDayEnd(D);
    for (const now of [
      T0,
      new Date(T0.getTime() + 60_000),
      new Date(midnight.getTime() - 1),
      midnight,
      new Date(midnight.getTime() + 1),
      berlinDayTime(D1, '12:00'),
      berlinDayEnd(D1),
    ]) {
      const tabs = await tabsAt(now);
      const all = [...(tabs.today ?? []), ...(tabs.upcoming ?? []), ...(tabs.overdue ?? [])].sort();
      expect(all, `at ${now.toISOString()}`).toEqual([...made.keys()].sort());
    }
    expect(await tabsAt(T0)).toEqual({
      today: ['today', 'today 10:01', 'today 23:59'],
      upcoming: ['none', 'tomorrow', 'tomorrow 00:00', 'tomorrow 12:00'],
      overdue: ['today 10:00', 'yesterday'],
    });
    // Midnight: what was due today is overdue, also the task due at 00:00; tomorrow's tasks are today's.
    expect(await tabsAt(midnight)).toEqual({
      today: ['tomorrow', 'tomorrow 12:00'],
      upcoming: ['none'],
      overdue: ['today', 'today 10:00', 'today 10:01', 'today 23:59', 'tomorrow 00:00', 'yesterday'],
    });
  });

  it('a day begins and ends at Berlin midnight on every day of 2027, also on the two days the clocks change', () => {
    for (let at = Date.UTC(2027, 0, 1); at < Date.UTC(2028, 0, 1); at += DAY) {
      const date = new Date(at).toISOString().slice(0, 10);
      const start = berlinDayStart(date);
      expect([berlinDate(start), berlinTime(start)], date).toEqual([date, '00:00']);
      expect(berlinDate(new Date(start.getTime() - 1)), date).not.toBe(date);
      expect(berlinDate(new Date(berlinDayEnd(date).getTime() - 1)), date).toBe(date);
    }
    expect((berlinDayEnd('2027-03-28').getTime() - berlinDayStart('2027-03-28').getTime()) / 3_600_000).toBe(23);
    expect((berlinDayEnd('2027-10-31').getTime() - berlinDayStart('2027-10-31').getTime()) / 3_600_000).toBe(25);
  });

  it('every clock time of an ordinary day and of the day the clocks go back is stored and shown as entered', () => {
    for (const date of ['2027-01-15', '2027-07-15', '2027-10-31', '2027-03-27']) {
      for (let minutes = 0; minutes < 1440; minutes += 7) {
        const time = `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
        const at = berlinDayTime(date, time);
        expect([berlinDate(at), berlinTime(at)], `${date} ${time}`).toEqual([date, time]);
      }
    }
  });

  // Fixed with slice 2a (rule DT-1, review 03 F-08).
  it('a clock time that does not exist on the day the clocks go forward is refused, not moved', async () => {
    await expect(createTask(await as(ben), newId(), task({ dueOn: '2027-03-28', dueTime: '02:30' }))).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
      details: [{ field: 'dueTime', code: 'no_such_time' }],
    });
    // The minute before and the hour after exist; so does the hour that comes twice in autumn.
    for (const [dueOn, dueTime] of [
      ['2027-03-28', '01:59'],
      ['2027-03-28', '03:00'],
      ['2027-10-31', '02:30'],
    ] as const) {
      const made = await createTask(await as(ben), newId(), task({ dueOn, dueTime }));
      expect([made.dueOn, made.dueTime]).toEqual([dueOn, dueTime]);
    }
  });
});
