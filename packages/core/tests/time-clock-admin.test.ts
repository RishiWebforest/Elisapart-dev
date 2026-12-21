// Build step 6, part 1, slice 1c-2 (docs/plans/time-clock.md, T-3): what the admin screens read. ADM-18's PIN card
// (`listPinStates`), ADM-20's PIN card (`pinCardOf`), the onboarding item "clock-in PIN" and the menu entry of ADM-18.
// Part 2, slice 2c-1: EMP-04 and EMP-08 in the page list, EMP-04's "may set a status", KIO-02's status labels. Slice
// 2c-2: ADM-07 and the menu entry "Zeit & Abwesenheiten" with its tabs.
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  accessToPath,
  AppError,
  assignPin,
  buildAuthContext,
  clearGrantCache,
  createDepartment,
  createEmployee,
  createMasterValue,
  deactivateMasterValue,
  deactivateNow,
  disconnectDb,
  getEmployee,
  kioskStatusLabels,
  linkAccount,
  listPinStates,
  myTime,
  newId,
  onboardingOf,
  pageForPath,
  pinCardOf,
  setUnitDepartment,
} from '../src';
import { stopSenderBoss } from '../src/platform/jobs';
import { assignRole, createUnit, createUser, dayFromToday, functionValues, moduleLive, system } from './helpers';

const code = (error: unknown) => (error instanceof AppError ? error.code : `non-app-error: ${String(error).slice(0, 200)}`);
const answer = (promise: Promise<unknown>) => promise.then(() => 'ok', code);
const tag = Date.now().toString(36).slice(-5);
const as = (userId: string) => buildAuthContext(userId);
let unitA: string;
let unitOff: string;
let superAdmin: string;
let director: string;
let directorOff: string;
let employee: string;
let depA: string;
let depOff: string;
let functionId: string;
let counter = 0;

/** A person whose home hotel is A (or the hotel without the time clock), from `entry` days from today. */
async function person(firstName: string, home: 'A' | 'OFF' = 'A', entry = -30) {
  counter += 1;
  const made = await createEmployee(await as(superAdmin), newId(), {
    employeeNumber: `TA-${tag}-${counter}`,
    firstName,
    lastName: `Pin ${tag}`,
    email: `ta-${newId()}@example.test`,
    phone: '+49 331 555 7272',
    entryDate: dayFromToday(entry),
    unitId: home === 'A' ? unitA : unitOff,
    unitDepartmentId: home === 'A' ? depA : depOff,
    functionValueId: functionId,
  });
  return made.id;
}

beforeAll(async () => {
  functionId = (await functionValues(['Rezeption'])).Rezeption as string;
  unitA = await createUnit('UPA');
  unitOff = await createUnit('UPC');
  superAdmin = await createUser();
  await assignRole(superAdmin, 'SA');
  director = await createUser();
  await assignRole(director, 'LA', unitA);
  directorOff = await createUser();
  await assignRole(directorOff, 'LA', unitOff);
  employee = await createUser();
  await assignRole(employee, 'EMP', unitA);
  clearGrantCache();
  // Hotel A uses the time clock; the other hotel has the time module switched off (no row).
  await moduleLive(unitA, ['roster', 'time'], superAdmin);
  const department = await createDepartment(await as(superAdmin), newId(), {
    code: `UP${tag}`.toUpperCase().slice(0, 10),
    name: `Pin ${tag}`,
  });
  depA = (await setUnitDepartment(await as(superAdmin), unitA, department.id, true)).inUnit?.unitDepartmentId as string;
  depOff = (await setUnitDepartment(await as(superAdmin), unitOff, department.id, true)).inUnit?.unitDepartmentId as string;
});

afterAll(async () => {
  await stopSenderBoss();
  await disconnectDb();
});

describe("ADM-18's PIN card (T-3)", () => {
  it("lists the hotel's people with a running or planned assignment, each with whether a PIN is active; never a PIN", async () => {
    const withPin = await person('Mira');
    const without = await person('Nils');
    const planned = await person('Olga', 'A', 10);
    const leaver = await person('Paul');
    const elsewhere = await person('Quirin', 'OFF');
    const sa = await as(superAdmin);
    const { pin } = await assignPin(sa, withPin);
    const detail = await getEmployee(sa, leaver);
    await deactivateNow(sa, leaver, { version: detail.version, reason: 'Test ADM-18' });

    const list = await listPinStates(await as(director), unitA);
    const ids = list.people.map((row) => row.employeeId);
    expect(ids).toEqual(expect.arrayContaining([withPin, without, planned]));
    expect(ids).not.toContain(leaver);
    expect(ids).not.toContain(elsewhere);
    expect(list.people.find((row) => row.employeeId === withPin)).toMatchObject({ active: true, firstName: 'Mira' });
    expect(list.people.find((row) => row.employeeId === withPin)?.assignedAt).toBeInstanceOf(Date);
    expect(list.people.find((row) => row.employeeId === without)).toMatchObject({ active: false, assignedAt: null });
    expect(list.may.assign).toBe(true);
    expect(JSON.stringify(list)).not.toMatch(/digest|pepper/i);
    expect(JSON.stringify(list)).not.toContain(`"${pin}"`);
    // Sorted by last name, then first name.
    const ours = list.people.filter((row) => row.lastName === `Pin ${tag}`).map((row) => row.firstName);
    expect(ours).toEqual([...ours].sort());
  });

  it('needs the PIN right in that hotel', async () => {
    expect(await answer(listPinStates(await as(employee), unitA))).toBe('PERMISSION_DENIED');
    expect(await answer(listPinStates(await as(directorOff), unitA))).toMatch(/UNIT_OUT_OF_SCOPE|PERMISSION_DENIED/);
    expect(await answer(listPinStates(await as(director), 'not-an-id'))).toBe('NOT_FOUND');
  });
});

describe("ADM-20's PIN card (T-3)", () => {
  it('shows the state and the button to who gives PINs in a hotel of the person that uses the time clock', async () => {
    const id = await person('Rosa');
    const before = await pinCardOf(await as(director), id);
    expect(before).toEqual({ active: false, assignedAt: null, assignedBy: null, mayAssign: true });
    await assignPin(await as(director), id);
    const after = await pinCardOf(await as(director), id);
    expect(after).toMatchObject({ active: true, mayAssign: true });
    expect(after?.assignedAt).toBeInstanceOf(Date);
    expect(after?.assignedBy).toEqual(expect.any(String));
    // An employee of the hotel gives no PINs: no card.
    expect(await pinCardOf(await as(employee), id)).toBeNull();
  });

  it('no card where the hotel does not use the time clock; no button for a deactivated person', async () => {
    const off = await person('Sven', 'OFF');
    expect(await pinCardOf(await as(directorOff), off)).toBeNull();
    expect(await pinCardOf(await as(superAdmin), off)).toBeNull();
    const gone = await person('Tara');
    const sa = await as(superAdmin);
    await assignPin(sa, gone);
    const detail = await getEmployee(sa, gone);
    await deactivateNow(sa, gone, { version: detail.version, reason: 'Test ADM-20' });
    // The deactivation revoked the PIN (T-4); the card says so and offers no new one.
    expect(await pinCardOf(sa, gone)).toMatchObject({ active: false, mayAssign: false });
  });
});

describe('Onboarding: the clock-in PIN item (ON-1, T-3)', () => {
  it('is an item where the home hotel uses the time clock, done once a PIN is active, and may be marked "does not apply"', async () => {
    const id = await person('Uwe', 'A', 5);
    const sa = await as(superAdmin);
    const item = async () => (await onboardingOf(sa, id)).items.find((entry) => entry.key === 'kiosk-pin');
    expect(await item()).toMatchObject({ done: false, by: 'hotel', skippable: true, notApplicable: null });
    await assignPin(sa, id);
    expect(await item()).toMatchObject({ done: true });
  });

  it('is not an item where the home hotel does not use the time clock', async () => {
    const id = await person('Vera', 'OFF', 5);
    const onboarding = await onboardingOf(await as(superAdmin), id);
    expect(onboarding.items.map((entry) => entry.key)).not.toContain('kiosk-pin');
  });
});

describe('ADM-18 in the menu (N-1)', () => {
  it('opens for who manages phones or gives PINs in a hotel that uses the time clock', async () => {
    expect((await accessToPath(await as(director), '/admin/time/settings', unitA)).access).toBe('ok');
    expect((await accessToPath(await as(employee), '/admin/time/settings', unitA)).access).toBe('no-access');
    // The other hotel's director: the time module is switched off there.
    expect((await accessToPath(await as(directorOff), '/admin/time/settings', unitOff)).access).toBe('module');
  });
});

describe('EMP-04 and EMP-08, tabs of "Dienstplan & Zeit" (part 2, slice 2c-1)', () => {
  it('are pages of the list under the roster entry, the colleagues found before "Zeit & Status"', () => {
    expect(pageForPath('/time/colleagues')?.key).toBe('time-colleagues');
    expect(pageForPath('/time')?.key).toBe('time-status');
    expect(pageForPath('/admin/time/settings')?.key).toBe('time-settings');
    // Part 3, slice 3d-1: EMP-05 and EMP-06/07.
    expect(pageForPath('/time/records')?.key).toBe('time-records');
    expect(pageForPath('/time/corrections/new')?.key).toBe('time-corrections');
    expect(pageForPath('/time/corrections/abc')?.key).toBe('time-corrections');
  });

  it('EMP-05 and EMP-06/07 open for staff with their own rights, under "Dienstplan & Zeit" (slice 3d-1)', async () => {
    const staff = await as(employee);
    expect(await accessToPath(staff, '/time/records', unitA)).toMatchObject({ page: 'time-records', entry: 'roster-time', access: 'ok' });
    expect(await accessToPath(staff, '/time/corrections/new', unitA)).toMatchObject({ page: 'time-corrections', access: 'ok' });
    const stranger = await as(await createUser());
    expect((await accessToPath(stranger, '/time/records', unitA)).access).toBe('no-access');
    expect((await accessToPath(stranger, '/time/corrections/new', unitA)).access).toBe('no-access');
  });

  it('open with their own right where the time module is usable, and keep "Dienstplan & Zeit" marked', async () => {
    const staff = await as(employee);
    expect(await accessToPath(staff, '/time', unitA)).toMatchObject({ page: 'time-status', entry: 'roster-time', access: 'ok' });
    expect(await accessToPath(staff, '/time/colleagues', unitA)).toMatchObject({
      page: 'time-colleagues',
      entry: 'roster-time',
      access: 'ok',
    });
    // The time module is switched off in the other hotel: "module not enabled", for both tabs.
    const off = await as(directorOff);
    expect((await accessToPath(off, '/time', unitOff)).access).toBe('module');
    expect((await accessToPath(off, '/time/colleagues', unitOff)).access).toBe('module');
    // Someone with no role anywhere has neither.
    const stranger = await as(await createUser());
    expect((await accessToPath(stranger, '/time', unitA)).access).toBe('no-access');
    expect((await accessToPath(stranger, '/time/colleagues', unitA)).access).toBe('no-access');
  });

  it('EMP-04 says whether the person may set a status at all', async () => {
    const admin = await as(superAdmin);
    const linked = await person('Mara');
    const account = await createUser();
    await assignRole(account, 'EMP', unitA);
    await linkAccount(admin, linked, { version: (await getEmployee(admin, linked)).version, userId: account });
    clearGrantCache();
    expect(await myTime(await as(account))).toMatchObject({ sessions: [], mayStatus: true });
    // Without an employee record: nothing to show, and no status.
    expect(await myTime(await as(director))).toMatchObject({ sessions: [], mayStatus: false });
  });
});

describe('ADM-07 and the tabs of "Zeit & Abwesenheiten" (part 2, slice 2c-2)', () => {
  it('are pages of the list under one menu entry, found before it', () => {
    expect(pageForPath('/admin/time/live')?.key).toBe('time-live');
    expect(pageForPath('/admin/time/settings')?.key).toBe('time-settings');
    expect(pageForPath('/admin/time')?.key).toBe('time-admin');
    // Part 3, slice 3d-2: ADM-08.
    expect(pageForPath('/admin/time/records')?.key).toBe('time-records-admin');
    expect(pageForPath('/admin/time/corrections')?.key).toBe('time-corrections-admin');
  });

  it('ADM-08 and ADM-09 open only for who sees all records or decides for the whole hotel (slice 3d-2)', async () => {
    expect(await accessToPath(await as(director), '/admin/time/records', unitA)).toMatchObject({
      page: 'time-records-admin',
      entry: 'time-admin',
      access: 'ok',
    });
    const head = await createUser();
    await assignRole(head, 'DH', unitA);
    clearGrantCache();
    expect((await accessToPath(await as(head), '/admin/time/records', unitA)).access).toBe('no-access');
    expect((await accessToPath(await as(employee), '/admin/time/records', unitA)).access).toBe('no-access');
    expect((await accessToPath(await as(directorOff), '/admin/time/records', unitOff)).access).toBe('module');
    // ADM-09: who decides for the whole hotel; a head decides on DH-04 only.
    expect(await accessToPath(await as(director), '/admin/time/corrections', unitA)).toMatchObject({
      page: 'time-corrections-admin',
      entry: 'time-admin',
      access: 'ok',
    });
    expect((await accessToPath(await as(head), '/admin/time/corrections', unitA)).access).toBe('no-access');
    expect((await accessToPath(await as(employee), '/admin/time/corrections', unitA)).access).toBe('no-access');
  });

  it('the live board opens only for who sees the status details of the whole hotel (decision 2)', async () => {
    expect(await accessToPath(await as(director), '/admin/time/live', unitA)).toMatchObject({
      page: 'time-live',
      entry: 'time-admin',
      access: 'ok',
    });
    expect((await accessToPath(await as(director), '/admin/time', unitA)).access).toBe('ok');
    // A department head holds the details for their departments only: not the board, and no phones or PINs.
    const head = await createUser();
    await assignRole(head, 'DH', unitA);
    clearGrantCache();
    expect((await accessToPath(await as(head), '/admin/time/live', unitA)).access).toBe('no-access');
    expect((await accessToPath(await as(head), '/admin/time', unitA)).access).toBe('no-access');
    expect((await accessToPath(await as(employee), '/admin/time/live', unitA)).access).toBe('no-access');
    expect((await accessToPath(await as(employee), '/admin/time', unitA)).access).toBe('no-access');
    // The time module is switched off in the other hotel.
    expect((await accessToPath(await as(directorOff), '/admin/time/live', unitOff)).access).toBe('module');
    expect((await accessToPath(await as(directorOff), '/admin/time', unitOff)).access).toBe('module');
  });
});

describe('KIO-02 "Status setzen": the statuses the reception phone offers (T-33)', () => {
  it("are the list's active central values and the hotel's own, not another hotel's, in the list's order", async () => {
    const admin = await as(superAdmin);
    const meeting = await system((tx) =>
      tx.masterValue.findFirstOrThrow({ where: { listKey: 'presence-status', code: 'besprechung', unitId: null } }),
    );
    const own = await createMasterValue(admin, newId(), {
      listKey: 'presence-status',
      label: `Frühstücksdienst ${tag}`,
      labelEn: `Breakfast duty ${tag}`,
      unitId: unitA,
      centralMappingId: meeting.id,
    });
    const other = await createMasterValue(admin, newId(), {
      listKey: 'presence-status',
      label: `Wäscherei ${tag}`,
      unitId: unitOff,
      centralMappingId: meeting.id,
    });
    const offered = await kioskStatusLabels(unitA);
    expect(offered.map((value) => value.label)).toEqual(expect.arrayContaining(['Besprechung', 'Schulung', 'Außentermin', own.label]));
    expect(offered.find((value) => value.id === own.id)).toEqual({ id: own.id, label: own.label, labelEn: `Breakfast duty ${tag}` });
    expect(offered.map((value) => value.id)).not.toContain(other.id);
    // A value switched off is not offered.
    await deactivateMasterValue(admin, own.id, { version: own.version });
    expect((await kioskStatusLabels(unitA)).map((value) => value.id)).not.toContain(own.id);
    expect(await kioskStatusLabels('not-an-id')).toEqual([]);
  });
});

describe("The demos' presses (part 3, decision 7)", () => {
  it('only the demo scripts call `demoPress`; the package does not export it', () => {
    const portal = resolve(import.meta.dirname, '../../..');
    const files = execFileSync(
      'git',
      ['grep', '-l', '--untracked', 'demoPress', '--', 'apps/**/*.ts', 'apps/**/*.tsx', 'packages/**/*.ts'],
      {
        cwd: portal,
        encoding: 'utf8',
      },
    )
      .trim()
      .split('\n')
      .sort();
    expect(files).toEqual([
      'packages/core/scripts/demo-time.ts',
      'packages/core/src/modules/time/clock.service.ts',
      'packages/core/tests/time-clock-admin.test.ts',
    ]);
  });
});
