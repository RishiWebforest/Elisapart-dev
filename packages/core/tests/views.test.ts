// Slice 2f part 2: saved views (SV-1 to SV-7). Personal views, start view, published defaults for a role
// and a hotel, which view opens, a view never widens what one sees, the same moment.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  AppError,
  buildAuthContext,
  changeView,
  clearGrantCache,
  deleteView,
  disconnectDb,
  listViews,
  newId,
  saveView,
  viewForList,
} from '../src';
import { stopSenderBoss } from '../src/platform/jobs';
import { system } from '../src/testing/factories';
import { assignRole, createUnit, createUser } from './helpers';

let unitA: string;
let unitB: string;
let admin: string;
let director: string;
let directorB: string;
let anna: string;
let laRole: string;
const as = (userId: string) => buildAuthContext(userId);
const code = (error: unknown) => (error instanceof AppError ? error.code : `non-app-error: ${String(error).slice(0, 200)}`);
const answer = (promise: Promise<unknown>) =>
  promise.then(
    () => 'ok',
    (error: unknown) => code(error),
  );
const columns = (hidden: string[] = []) =>
  ['department', 'function', 'model', 'status', 'hotels'].map((key) => ({ key, shown: !hidden.includes(key) }));

beforeAll(async () => {
  unitA = await createUnit('SVA');
  unitB = await createUnit('SVB');
  admin = await createUser();
  await assignRole(admin, 'SA');
  director = await createUser();
  await assignRole(director, 'LA', unitA);
  directorB = await createUser();
  await assignRole(directorB, 'LA', unitB);
  anna = await createUser();
  await assignRole(anna, 'EMP', unitA);
  laRole = (await system((tx) => tx.role.findUniqueOrThrow({ where: { key: 'LA' }, select: { id: true } }))).id;
});
beforeEach(() => clearGrantCache());
afterAll(async () => {
  await stopSenderBoss();
  await disconnectDb();
});

describe('personal views (SV-1, SV-2, SV-7)', () => {
  it('saved, renamed, made the start view, deleted; names once per person and list', async () => {
    const id = newId();
    const made = await saveView(await as(director), id, {
      listKey: 'employees',
      name: 'Front office',
      settings: { filters: { status: 'ACTIVE' }, sort: '-name', limit: 50, columns: columns(['function']) },
    });
    expect(made).toMatchObject({ kind: 'PERSONAL', isStart: false, may: { change: true }, settings: { limit: 50, sort: '-name' } });
    // The same id again returns it; the same name again (other case) is a duplicate.
    expect((await saveView(await as(director), id, { listKey: 'employees', name: 'x', settings: {} })).name).toBe('Front office');
    expect(await answer(saveView(await as(director), newId(), { listKey: 'employees', name: 'front OFFICE', settings: {} }))).toBe(
      'DUPLICATE',
    );
    const started = await changeView(await as(director), id, { version: made.version, isStart: true, name: 'Rezeption' });
    expect(started).toMatchObject({ isStart: true, name: 'Rezeption' });
    expect(await answer(changeView(await as(director), id, { version: made.version, name: 'y' }))).toBe('VERSION_CONFLICT');
    expect((await listViews(await as(director), 'employees')).opening).toBe(id);
    // Another person neither sees nor changes it.
    expect((await listViews(await as(directorB), 'employees')).views.map((view) => view.id)).not.toContain(id);
    expect(await answer(changeView(await as(directorB), id, { version: started.version, name: 'z' }))).toBe('NOT_FOUND');
    await deleteView(await as(director), id, started.version);
    expect((await listViews(await as(director), 'employees')).opening).toBeNull();
  });

  it('refuses what the list does not know, and lists the person may not open', async () => {
    const save = async (settings: unknown, listKey = 'employees', userId = director) =>
      answer(saveView(await as(userId), newId(), { listKey, name: `v ${newId().slice(-6)}`, settings }));
    expect(await save({ filters: { salary: '1' } })).toBe('VALIDATION_ERROR');
    expect(await save({ sort: 'salary' })).toBe('VALIDATION_ERROR');
    expect(await save({ limit: 7 })).toBe('VALIDATION_ERROR');
    expect(await save({ columns: [{ key: 'department', shown: true }] })).toBe('VALIDATION_ERROR');
    expect(await save({}, 'invoices')).toBe('VALIDATION_ERROR');
    // SV-5: Anna may not open the list of employees, so she has no views of it.
    expect(await save({}, 'employees', anna)).toBe('PERMISSION_DENIED');
    expect(await save({ filters: { tab: 'history' } }, 'tasks', anna)).toBe('ok');
  });
});

describe('published defaults (SV-3, SV-4)', () => {
  it('only the Super Admin publishes; one per role and hotel, replaced when asked; the order of opening', async () => {
    const settings = { filters: {}, sort: 'status', limit: 25, columns: columns(['hotels']) };
    expect(
      await answer(
        saveView(await as(director), newId(), { listKey: 'employees', name: 'Für alle', kind: 'ROLE_DEFAULT', roleId: laRole, settings }),
      ),
    ).toBe('PERMISSION_DENIED');
    const roleDefault = newId();
    await saveView(await as(admin), roleDefault, {
      listKey: 'employees',
      name: 'Hotelleitung',
      kind: 'ROLE_DEFAULT',
      roleId: laRole,
      settings,
    });
    const hotelDefault = newId();
    await saveView(await as(admin), hotelDefault, {
      listKey: 'employees',
      name: 'Potsdam',
      kind: 'HOTEL_DEFAULT',
      unitId: unitA,
      settings,
    });
    // The role's default comes before the hotel's (D-7).
    expect((await listViews(await as(director), 'employees', unitA)).opening).toBe(roleDefault);
    expect((await listViews(await as(directorB), 'employees', unitB)).opening).toBe(roleDefault);
    const views = (await listViews(await as(director), 'employees', unitA)).views;
    expect(views.find((view) => view.id === roleDefault)).toMatchObject({
      kind: 'ROLE_DEFAULT',
      publishedBy: expect.any(String),
      may: { change: false },
    });
    // A second default for the same role: asked first, then replaced.
    const second = newId();
    expect(
      await answer(
        saveView(await as(admin), second, { listKey: 'employees', name: 'Neu', kind: 'ROLE_DEFAULT', roleId: laRole, settings }),
      ),
    ).toBe('DUPLICATE');
    // A personal copy of the default keeps its settings when the default is replaced.
    const copy = newId();
    await saveView(await as(director), copy, {
      listKey: 'employees',
      name: 'Meine Kopie',
      basedOnId: roleDefault,
      settings,
      isStart: true,
    });
    await saveView(await as(admin), second, {
      listKey: 'employees',
      name: 'Neu',
      kind: 'ROLE_DEFAULT',
      roleId: laRole,
      settings,
      replace: true,
    });
    const mine = await viewForList(await as(director), 'employees', null, unitA);
    expect(mine).toMatchObject({ id: copy, basedOn: null, isStart: true });
    // Without a start view the hotel default applies when no role default exists: here the new role default.
    expect((await listViews(await as(directorB), 'employees', unitB)).opening).toBe(second);
  });

  it('two saves of the same name at once: one view', async () => {
    const results = await Promise.all(
      [0, 1].map(async () =>
        answer(saveView(await as(director), newId(), { listKey: 'tasks', name: 'Heute offen', settings: { filters: { tab: 'today' } } })),
      ),
    );
    expect(results.sort()).toEqual(['DUPLICATE', 'ok']);
  });
});

// Review 04, F-24 (rule V-12), each point first seen failing.
describe('review 04: small points of saved views (V-12)', () => {
  it('a person has at most `views.maxPerPerson` views of their own; a deleted one frees its place', async () => {
    const collector = await createUser();
    await assignRole(collector, 'LA', unitA);
    clearGrantCache();
    const ctx = await as(collector);
    const limit = 50;
    const made: string[] = [];
    for (let n = 0; n < limit; n += 1) {
      const id = newId();
      await saveView(ctx, id, { listKey: n % 2 ? 'tasks' : 'employees', name: `Ansicht ${n}`, settings: {} });
      made.push(id);
    }
    expect(await answer(saveView(ctx, newId(), { listKey: 'tasks', name: 'Eine zu viel', settings: {} }))).toBe('VIEW_LIMIT');
    // The same request again for a view that exists is not a new view.
    expect(await answer(saveView(ctx, made[0] as string, { listKey: 'employees', name: 'Ansicht 0', settings: {} }))).toBe('ok');
    const first = (await listViews(ctx, 'employees')).views.find((view) => view.id === made[0]);
    await deleteView(ctx, made[0] as string, first?.version ?? 1);
    expect(await answer(saveView(ctx, newId(), { listKey: 'tasks', name: 'Passt wieder', settings: {} }))).toBe('ok');
    // Someone else's views do not count.
    expect(await answer(saveView(await as(directorB), newId(), { listKey: 'tasks', name: 'Eigene', settings: {} }))).toBe('ok');
  }, 60_000);

  it('two views made the start view at the same moment: a declared answer, and one start view (six rounds)', async () => {
    const person = await createUser();
    await assignRole(person, 'LA', unitA);
    clearGrantCache();
    const ctx = await as(person);
    for (let round = 0; round < 6; round += 1) {
      const [a, b] = await Promise.all(
        [0, 1].map((n) => saveView(ctx, newId(), { listKey: 'tasks', name: `Start ${round}-${n}`, settings: {} })),
      );
      const both = await Promise.all(
        [a, b].map((view) => answer(changeView(ctx, view?.id as string, { version: view?.version as number, isStart: true }))),
      );
      expect(
        both.filter((entry) => entry.startsWith('non-app-error')),
        `round ${round}: ${both.join(', ')}`,
      ).toEqual([]);
      expect((await listViews(ctx, 'tasks')).views.filter((view) => view.isStart)).toHaveLength(1);
    }
  });
});
