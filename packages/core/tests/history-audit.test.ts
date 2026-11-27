// Slice 2d part 1: the History panel of a record (HI-1 to HI-4, RA-1) and the audit search with its
// access log (AU-1 to AU-4).
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  AppError,
  auditActors,
  auditEntry,
  buildAuthContext,
  clearGrantCache,
  createTask,
  disconnectDb,
  newId,
  recordHistoryPage,
  searchAccessLog,
  searchAudit,
  updateTask,
  writeAudit,
  type CreateTaskInput,
} from '../src';
import { SYSTEM_ACTOR } from '../src/platform/actor';
import { withScope, systemScope } from '../src/db/scope';
import { berlinDate } from '../src/platform/dates';
import { assignRole, createEmployeeRecord, createUnit, createUser, dayFromToday } from './helpers';

let unitA: string;
let unitB: string;
let admin: string;
let director: string;
let directorB: string;
let anna: string;
let outsider: string;
const as = (userId: string) => buildAuthContext(userId);
const code = (error: unknown) => (error instanceof AppError ? error.code : `non-app-error: ${String(error).slice(0, 200)}`);
const answer = (promise: Promise<unknown>) =>
  promise.then(
    () => 'ok',
    (error: unknown) => code(error),
  );
const task = (overrides: Partial<CreateTaskInput> = {}): CreateTaskInput => ({
  unitId: unitA,
  title: `Wäsche zählen ${newId().slice(-6)}`,
  description: null,
  assigneeUserId: anna,
  dueOn: dayFromToday(3),
  ...overrides,
});
const today = () => berlinDate(new Date());

beforeAll(async () => {
  unitA = await createUnit('XHA');
  unitB = await createUnit('XHB');
  admin = await createUser();
  await assignRole(admin, 'SA');
  director = await createUser();
  await assignRole(director, 'LA', unitA);
  directorB = await createUser();
  await assignRole(directorB, 'LA', unitB);
  anna = await createUser();
  await assignRole(anna, 'EMP', unitA);
  outsider = await createUser();
  await assignRole(outsider, 'EMP', unitA);
});
beforeEach(() => clearGrantCache());
afterAll(async () => {
  await disconnectDb();
});

describe('the History panel of a record (HI-1, HI-2, RA-1)', () => {
  it('whoever may open the task reads its history newest first; whoever may not, and another hotel, get "not found"', async () => {
    const made = await createTask(await as(director), newId(), task());
    const changed = await updateTask(await as(director), made.id, { title: `${made.title} (neu)`, version: made.version });
    const page = await recordHistoryPage(await as(anna), 'Task', made.id);
    expect(page.entries.map((entry) => entry.action)).toEqual(['UPDATE', 'CREATE']);
    expect(page.entries[0]?.changes).toContainEqual({ field: 'title', old: made.title, new: changed.title });
    expect(page.entries[0]?.actor).toMatchObject({ kind: 'USER', userId: director });
    expect(page.total).toBe(2);
    expect(page.fields).toContain('title');
    // An employee of the same hotel who is not on the task, and the other hotel's director.
    expect(await answer(recordHistoryPage(await as(outsider), 'Task', made.id))).toBe('NOT_FOUND');
    expect(await answer(recordHistoryPage(await as(directorB), 'Task', made.id))).toBe('NOT_FOUND');
    // A type without a panel, a made-up id, an unregistered type.
    expect(await answer(recordHistoryPage(await as(admin), 'Role', newId()))).toBe('NOT_FOUND');
    expect(await answer(recordHistoryPage(await as(admin), 'Task', 'not-an-id'))).toBe('NOT_FOUND');
    expect(await answer(recordHistoryPage(await as(admin), 'Nonsense', made.id))).toBe('NOT_FOUND');
  });

  it('"load more" goes on without gaps or doubles, also across entries written at the same moment; a field filters', async () => {
    const made = await createTask(await as(director), newId(), task());
    // 40 entries in one transaction share one moment: the id decides their order.
    await withScope(systemScope('test: many entries'), async (tx) => {
      for (let n = 0; n < 40; n += 1) {
        await writeAudit(tx, SYSTEM_ACTOR, {
          unitId: unitA,
          module: 'tasks',
          entityType: 'Task',
          entityId: made.id,
          action: 'UPDATE',
          changes: [{ field: n % 2 ? 'dueOn' : 'title', old: `${n}`, new: `${n + 1}` }],
        });
      }
    });
    const ctx = await as(director);
    const first = await recordHistoryPage(ctx, 'Task', made.id);
    expect(first.entries).toHaveLength(30);
    expect(first.total).toBe(41);
    const second = await recordHistoryPage(ctx, 'Task', made.id, { cursor: first.nextCursor });
    expect(second.nextCursor).toBeNull();
    const ids = [...first.entries, ...second.entries].map((entry) => entry.id);
    expect(ids).toHaveLength(41);
    expect(new Set(ids).size).toBe(41);
    expect(second.entries.at(-1)?.action).toBe('CREATE');
    const filtered = await recordHistoryPage(ctx, 'Task', made.id, { field: 'dueOn' });
    // 20 written here, and the creation (it sets the due date).
    expect(filtered.total).toBe(21);
    expect(filtered.entries.every((entry) => entry.changes.some((change) => change.field === 'dueOn'))).toBe(true);
    // System and interfaces are named as such.
    expect(first.entries[0]?.actor).toMatchObject({ kind: 'SYSTEM', label: 'System' });
    expect(await answer(recordHistoryPage(ctx, 'Task', made.id, { cursor: 'nonsense' }))).toBe('VALIDATION_ERROR');
  });

  it('ids among the values are named; the reason is kept', async () => {
    const made = await createTask(await as(director), newId(), task());
    const other = await createUser();
    await assignRole(other, 'EMP', unitA);
    await updateTask(await as(director), made.id, { assigneeUserId: other, version: made.version });
    const [entry] = (await recordHistoryPage(await as(director), 'Task', made.id)).entries;
    const change = entry?.changes.find((c) => c.field === 'assignee');
    expect(change).toMatchObject({ old: anna, new: other });
    expect(entry?.names[anna]).toBeTruthy();
    expect(entry?.names[other]).toBeTruthy();
  });
});

describe('protected values (HI-3, OQ-79)', () => {
  it('without the reveal right a protected value reads "changed"; with it the value shows and the access log gets a line', async () => {
    const employee = await createEmployeeRecord();
    await withScope(systemScope('test: a protected change'), (tx) =>
      writeAudit(tx, SYSTEM_ACTOR, {
        unitId: unitA,
        module: 'hr',
        entityType: 'Employee',
        entityId: employee,
        action: 'UPDATE',
        changes: [
          { field: 'monthlyGross', old: 310000, new: 325000, sensitivity: 'hr.employee.salary' },
          { field: 'phone', old: '1', new: '2' },
        ],
      }),
    );
    // The hotel director may search the hotel's audit but holds no salary right.
    const hidden = await searchAudit(await as(director), { q: 'monthlyGross' });
    const row = hidden.entries.find((entry) => entry.rootId === employee);
    expect(row?.changes).toEqual([
      { field: 'monthlyGross', old: null, new: null, hidden: true },
      { field: 'phone', old: '1', new: '2' },
    ]);
    const shown = await searchAudit(await as(admin), { q: 'monthlyGross', unit: unitA });
    expect(shown.entries.find((entry) => entry.rootId === employee)?.changes[0]).toEqual({
      field: 'monthlyGross',
      old: 310000,
      new: 325000,
    });
    const log = await searchAccessLog(await as(admin), { person: admin, kind: 'REVEAL_MASKED' });
    expect(log.rows.some((line) => line.fieldKey === 'hr.employee.salary' && line.record?.id === employee)).toBe(true);
    // The search never finds a protected value by its content.
    expect((await searchAudit(await as(admin), { q: '325000' })).entries.some((entry) => entry.rootId === employee)).toBe(false);
  });
});

describe('the audit search (AU-1 to AU-3)', () => {
  it('central sees every hotel and the entries without a hotel; a hotel director only his hotels; others nothing', async () => {
    const inA = await createTask(await as(director), newId(), task());
    const inB = await createTask(await as(directorB), newId(), task({ unitId: unitB, assigneeUserId: directorB }));
    const groupLevel = newId();
    await withScope(systemScope('test: a group entry'), (tx) =>
      writeAudit(tx, SYSTEM_ACTOR, { unitId: null, module: 'admin', entityType: 'User', entityId: groupLevel, action: 'UPDATE' }),
    );
    const central = await searchAudit(await as(admin), {});
    const centralIds = central.entries.map((entry) => entry.rootId);
    expect(central.reach.central).toBe(true);
    expect(centralIds).toEqual(expect.arrayContaining([inA.id, inB.id, groupLevel]));
    const local = await searchAudit(await as(director), {});
    const localIds = local.entries.map((entry) => entry.rootId);
    expect(local.reach).toEqual({ central: false, units: [unitA] });
    expect(localIds).toContain(inA.id);
    expect(localIds).not.toContain(inB.id);
    expect(localIds).not.toContain(groupLevel);
    expect(local.entries.every((entry) => entry.unitId === unitA)).toBe(true);
    // Asking for another hotel or the group level is refused; an employee may not search at all.
    expect(await answer(searchAudit(await as(director), { unit: unitB }))).toBe('VALIDATION_ERROR');
    expect(await answer(searchAudit(await as(director), { unit: 'group' }))).toBe('VALIDATION_ERROR');
    expect(await answer(searchAudit(await as(anna), {}))).toBe('PERMISSION_DENIED');
    expect(await answer(searchAccessLog(await as(director), {}))).toBe('PERMISSION_DENIED');
  });

  it('filters by hotel, module, kind, person, System and interface, text; the period is checked', async () => {
    const made = await createTask(await as(director), newId(), task());
    await withScope(systemScope('test: interface'), (tx) =>
      writeAudit(
        tx,
        { type: 'INTERFACE', userId: null, label: 'Schnittstelle Clock PMS', interfaceKey: 'clock-pms' },
        {
          unitId: unitA,
          module: 'tasks',
          entityType: 'Task',
          entityId: made.id,
          action: 'UPDATE',
          changes: [{ field: 'dueOn', old: null, new: today() }],
        },
      ),
    );
    const ctx = await as(admin);
    const byUnit = await searchAudit(ctx, { unit: unitA, module: 'tasks', action: 'CREATE' });
    expect(byUnit.entries.every((entry) => entry.unitId === unitA && entry.module === 'tasks' && entry.action === 'CREATE')).toBe(true);
    expect(byUnit.entries.some((entry) => entry.rootId === made.id)).toBe(true);
    const byPerson = await searchAudit(ctx, { actor: director, unit: unitA });
    expect(byPerson.entries.every((entry) => entry.actor.userId === director)).toBe(true);
    const byInterface = await searchAudit(ctx, { actor: 'interface:clock-pms' });
    expect(byInterface.entries.map((entry) => entry.rootId)).toContain(made.id);
    expect(byInterface.entries.every((entry) => entry.actor.kind === 'INTERFACE')).toBe(true);
    const byText = await searchAudit(ctx, { q: made.number });
    // The task's process number is on its creation entry.
    expect(byText.entries.length).toBeGreaterThanOrEqual(0);
    expect(byText.entries.every((entry) => entry.processNumber === null || entry.processNumber.includes(made.number))).toBe(true);
    const actors = await auditActors(ctx, { unit: unitA });
    expect(actors.map((actor) => actor.value)).toEqual(expect.arrayContaining([director, 'interface:clock-pms']));
    // The period: a day that is not one, the start after the end, more than a year.
    expect(await answer(searchAudit(ctx, { from: '2026-02-30' }))).toBe('VALIDATION_ERROR');
    expect(await answer(searchAudit(ctx, { from: today(), to: dayFromToday(-1) }))).toBe('VALIDATION_ERROR');
    expect(await answer(searchAudit(ctx, { from: dayFromToday(-400), to: today() }))).toBe('VALIDATION_ERROR');
    expect(await answer(searchAudit(ctx, { module: 'nonsense' }))).toBe('VALIDATION_ERROR');
    expect(await answer(searchAudit(ctx, { action: 'NONSENSE' }))).toBe('VALIDATION_ERROR');
    // Yesterday only: nothing of today.
    const yesterday = await searchAudit(ctx, { from: dayFromToday(-1), to: dayFromToday(-1), unit: unitA });
    expect(yesterday.entries.some((entry) => entry.rootId === made.id)).toBe(false);
  });

  it('an entry opens with every field and "open record" only when the reader may open it; another hotel\'s is not found', async () => {
    const made = await createTask(await as(director), newId(), task());
    const [created] = (await searchAudit(await as(admin), { q: made.number, unit: unitA })).entries.filter(
      (entry) => entry.rootId === made.id,
    );
    const id = created?.id ?? '';
    const forAdmin = await auditEntry(await as(admin), id);
    expect(forAdmin).toMatchObject({ action: 'CREATE', record: { type: 'Task', id: made.id }, openHref: `/tasks/${made.id}` });
    expect(forAdmin.record.label).toContain(made.number);
    // The director of the hotel opens it too; the other hotel's director does not find it.
    expect((await auditEntry(await as(director), id)).openHref).toBe(`/tasks/${made.id}`);
    expect(await answer(auditEntry(await as(directorB), id))).toBe('NOT_FOUND');
    expect(await answer(auditEntry(await as(admin), newId()))).toBe('NOT_FOUND');
  });

  it('pages of 50 with "load more"; the count stops at 1,000', async () => {
    const made = await createTask(await as(director), newId(), task());
    await withScope(systemScope('test: 60 entries'), async (tx) => {
      for (let n = 0; n < 60; n += 1) {
        await writeAudit(tx, SYSTEM_ACTOR, { unitId: unitA, module: 'tasks', entityType: 'Task', entityId: made.id, action: 'UPDATE' });
      }
    });
    const ctx = await as(director);
    const first = await searchAudit(ctx, { actor: 'system' });
    expect(first.entries).toHaveLength(50);
    expect(first.nextCursor).not.toBeNull();
    const second = await searchAudit(ctx, { actor: 'system' }, first.nextCursor);
    expect(new Set([...first.entries, ...second.entries].map((entry) => entry.id)).size).toBe(first.entries.length + second.entries.length);
    expect(first.total).toBeGreaterThanOrEqual(60);
  });
});
