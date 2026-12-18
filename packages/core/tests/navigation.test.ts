// The one list of pages (rule N-1, slice 2a): the menu holds exactly the pages that open, for every
// standard profile, with a module in Test, and for a support account; "New" offers a task only where
// one can be created; the number on Tasks counts the person's own due tasks (N-2).
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  accessToPath,
  buildAuthContext,
  clearGrantCache,
  createTask,
  disconnectDb,
  grantSupportAccess,
  newId,
  pageForPath,
  PAGES,
  scopeOf,
  withScope,
} from '../src';
import { navigationFor } from '../src/platform/navigation/pages';
import { stopSenderBoss } from '../src/platform/jobs';
import { countDueTasks } from '../src/modules/tasks/tasks.service';
import { assignRole, createUnit, createUser, dayFromToday, moduleLive, system } from './helpers';

let live: string; // a hotel where everything is live
let testing: string; // a hotel whose Tasks module is still in Test
let superAdmin: string;

const menuOf = async (userId: string) => {
  const ctx = await buildAuthContext(userId);
  return withScope(scopeOf(ctx), (tx) => navigationFor(tx, ctx));
};
const accountWith = async (profile: string, unitId?: string) => {
  const user = await createUser();
  await assignRole(user, profile, unitId);
  return user;
};

beforeAll(async () => {
  live = await createUnit('XNA');
  testing = await createUnit('XNB');
  await system((tx) => tx.unitModule.create({ data: { id: newId(), unitId: testing, module: 'tasks', stage: 'TEST' } }));
  superAdmin = await accountWith('SA');
  // Step 6: the hotel uses the time clock, so its time settings (ADM-18) are in the menu whatever other test files switch
  // on elsewhere.
  await moduleLive(live, ['time'], superAdmin);
  // Step 5: the roster live in a hotel of its own, which only the group-wide Super Admin reaches: the Super Admin's
  // roster entries no longer depend on another test file having switched the roster on first (known issue of 17 Dec).
  await moduleLive(await createUnit('XNC'), ['roster'], superAdmin);
  // A second lasting Super Admin, so the last-Super-Admin rule never decides a test here.
  await accountWith('SA');
});
beforeEach(() => clearGrantCache());
afterAll(async () => {
  await stopSenderBoss();
  await disconnectDb();
});

describe('N-1: the menu of each profile', () => {
  it('Super Admin, hotel director, employee, owner and the external offices each get the pages they can open', async () => {
    expect(await menuOf(superAdmin)).toMatchObject({
      // Slice 2e: "My approvals" for who reviews the hotels' list values.
      menu: [
        'home',
        'tasks',
        // Step 5, part 2: the published roster (the Super Admin manages modules, so a hotel's stage does not hide it).
        'roster-time',
        'archive',
        // Step 3, part 2: "My documents" for who may view personnel files (EMP-21).
        'documents',
        'approvals',
        'employees',
        // Step 4: apartments and areas of the hotel.
        'apartments',
        // Step 5: the roster; the Super Admin manages modules, so a hotel's stage does not hide it.
        'roster-admin',
        // Step 6: "Zeit & Abwesenheiten" (part 2: its tabs, the live board and the settings) of a hotel that uses the time clock.
        'time-admin',
        'hotel-settings',
        'hotels',
        'users',
        'master-data',
        'rules',
        'interfaces',
        'audit',
      ],
      create: ['task'],
    });
    const director = await accountWith('LA', live);
    expect(await menuOf(director)).toEqual({
      // The hotel's own settings (local master data) are the director's; the central lists are not.
      // "Audit & Support" with the hotel's audit search (slice 2d, decision 8 of 25 Nov 2026). Step 6: "Zeit &
      // Abwesenheiten", by the live board's and the phones and PINs rights of the profile. Step 6 part 3: "Freigaben",
      // the director deciding the hotel's time corrections (T-39).
      menu: [
        'home',
        'tasks',
        'archive',
        'documents',
        'approvals',
        'employees',
        'apartments',
        'time-admin',
        'hotel-settings',
        'hotels',
        'interfaces',
        'audit',
      ],
      create: ['task'],
      createIn: { task: [live] },
    });
    // D-4: an employee may view only their own record, so no list of employees.
    const employee = await accountWith('EMP', live);
    expect(await menuOf(employee)).toMatchObject({ menu: ['home', 'tasks', 'archive', 'documents'], create: ['task'] });
    for (const [kind, profile] of [
      ['OWNER_INVESTOR', 'OWN'],
      ['PAYROLL_OFFICE', 'PO'],
      ['TAX_OFFICE', 'TO'],
    ] as const) {
      const external = await createUser({ kind });
      await assignRole(external, profile, live);
      expect((await menuOf(external)).create, profile).toEqual([]);
      expect((await menuOf(external)).menu, profile).not.toContain('tasks');
      expect((await menuOf(external)).menu, profile).not.toContain('employees');
    }
  });

  it('a department head without the employee profile: the menu shows what opens (Tasks, empty until step 3), never the employee list', async () => {
    // The profile's task rights reach "the department", which nobody heads before step 3: the page opens
    // and lists nothing (known issue of 23 Nov on this profile alone). The menu says the same as the page.
    const head = await accountWith('DH', live);
    expect(await menuOf(head)).toEqual({ menu: ['home', 'tasks'], create: [], createIn: {} });
    expect((await accessToPath(await buildAuthContext(head), '/admin/employees', null)).access).toBe('no-access');
    await assignRole(head, 'EMP', live);
    clearGrantCache();
    expect(await menuOf(head)).toMatchObject({ menu: ['home', 'tasks', 'archive', 'documents'], create: ['task'] });
  });
});

describe('N-1: a module that is not live', () => {
  it('Tasks in Test: no entry and no "New" for an employee of that hotel; both for someone who manages modules there', async () => {
    const employee = await accountWith('EMP', testing);
    // The Archive is the platform's (slice 2f): there, with nothing in it while Tasks is in Test.
    expect(await menuOf(employee)).toEqual({ menu: ['home', 'archive', 'documents'], create: [], createIn: {} });
    const ctx = await buildAuthContext(employee);
    expect(await accessToPath(ctx, '/tasks', null)).toEqual({
      page: 'tasks',
      entry: 'tasks',
      module: 'tasks',
      access: 'module',
      state: 'not-live',
    });
    expect(await accessToPath(ctx, '/tasks/new', null)).toMatchObject({ page: 'task', entry: 'tasks', access: 'module' });
    expect((await accessToPath(ctx, '/tasks/new', null)).access).toBe('module');
    // The Super Admin manages modules, so Test is usable for them.
    const admin = await buildAuthContext(superAdmin);
    expect((await accessToPath(admin, '/tasks', testing)).access).toBe('ok');
  });

  it('a person of two hotels keeps the entry, opens the page for the live hotel and is told about the other', async () => {
    const both = await accountWith('EMP', live);
    await assignRole(both, 'EMP', testing);
    clearGrantCache();
    // "New task" offers the live hotel only (review 03, F-21).
    expect(await menuOf(both)).toEqual({ menu: ['home', 'tasks', 'archive', 'documents'], create: ['task'], createIn: { task: [live] } });
    const ctx = await buildAuthContext(both);
    expect((await accessToPath(ctx, '/tasks', live)).access).toBe('ok');
    expect((await accessToPath(ctx, '/tasks', testing)).access).toBe('module');
    expect((await accessToPath(ctx, '/tasks', null)).access).toBe('ok');
  });
});

describe('N-1: the guard', () => {
  it('a section without the right is "no access"; an address outside the list is left to its page', async () => {
    const employee = await buildAuthContext(await accountWith('EMP', live));
    expect((await accessToPath(employee, '/settings/users', null)).access).toBe('no-access');
    expect((await accessToPath(employee, '/settings/roles', null)).access).toBe('no-access');
    expect((await accessToPath(employee, '/admin/employees?tab=departments', null)).access).toBe('no-access');
    expect((await accessToPath(employee, '/settings/view-as', null)).access).toBe('no-access');
    expect((await accessToPath(employee, '/settings/audit', null)).access).toBe('no-access');
    // A hotel director opens the audit search of their hotel (slice 2d), not "view as user".
    const director = await buildAuthContext(await accountWith('LA', live));
    expect(await accessToPath(director, '/settings/audit', null)).toMatchObject({ entry: 'audit', access: 'ok' });
    expect(await accessToPath(director, '/settings/view-as', null)).toMatchObject({ entry: 'audit', access: 'no-access' });
    // Templates (slice 2e): the hotel's own on "Hotel settings", the central ones on "Master data".
    expect(await accessToPath(director, '/admin/templates', null)).toMatchObject({ entry: 'hotel-settings', access: 'ok' });
    expect(await accessToPath(director, '/settings/templates', null)).toMatchObject({ entry: 'master-data', access: 'no-access' });
    expect((await accessToPath(employee, '/admin/templates', null)).access).toBe('no-access');
    expect(await accessToPath(employee, '/account/security', null)).toEqual({ page: null, entry: null, module: null, access: 'ok' });
    expect((await accessToPath(employee, '/', null)).access).toBe('ok');
  });

  it('every page of the list has an address of its own, and sub-pages find their page', () => {
    expect(new Set(PAGES.map((page) => page.href)).size).toBe(PAGES.length);
    expect(pageForPath('/tasks/0190a0a0-0000-7000-8000-000000000000')?.key).toBe('tasks');
    expect(pageForPath('/tasks/new')?.key).toBe('task');
    expect(pageForPath('/settings/rollout')?.key).toBe('hotels');
    expect(pageForPath('/settings/usersx')).toBeNull();
    // Step 5: the shift models are a tab of the roster, found before the roster's own address.
    expect(pageForPath('/admin/roster/shift-models')?.key).toBe('shift-models');
    expect(pageForPath('/admin/roster')?.key).toBe('roster-admin');
  });

  it('a support account sees in its menu exactly what its access lets it open', async () => {
    const support = await createUser({ kind: 'SUPPORT' });
    await grantSupportAccess(await buildAuthContext(superAdmin), { stepUpAt: new Date() }, newId(), {
      supportUserId: support,
      unitId: live,
      areas: ['tasks'],
      endsAt: new Date(Date.now() + 2 * 3_600_000),
      reason: 'Navigation test',
    });
    clearGrantCache();
    const { menu } = await menuOf(support);
    const ctx = await buildAuthContext(support);
    for (const page of PAGES) {
      expect((await accessToPath(ctx, page.href, null)).access === 'ok', page.key).toBe(menu.includes(page.key));
    }
  });
});

describe('N-2: the number on Tasks', () => {
  it("counts the own open tasks that are due today or overdue, not later ones and not other people's", async () => {
    const [me, colleague] = [await accountWith('EMP', live), await accountWith('EMP', live)];
    const director = await buildAuthContext(await accountWith('LA', live));
    const task = (assigneeUserId: string, dueOn: string | null) =>
      createTask(director, newId(), { unitId: live, title: 'Zählen', assigneeUserId, dueOn });
    await task(me, dayFromToday(0));
    await task(me, dayFromToday(-2));
    await task(me, dayFromToday(3));
    await task(me, null);
    await task(colleague, dayFromToday(0));
    const ctx = await buildAuthContext(me);
    expect(await withScope(scopeOf(ctx), (tx) => countDueTasks(tx, ctx, null))).toBe(2);
    expect(await withScope(scopeOf(ctx), (tx) => countDueTasks(tx, ctx, live))).toBe(2);
  });
});
