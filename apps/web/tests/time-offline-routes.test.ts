// Build step 6, part 4, slices 4a and 4b (docs/plans/time-clock-part4.md): the routes of the reception phone's offline
// buffer (T-25, T-26, T-43) and of ADM-18's and SA-20's hotel and central settings (T-44 to T-48). The services are
// tested in packages/core; here: who may call each route, its input shape and its answer.
import {
  assignPin,
  buildAuthContext,
  clearGrantCache,
  createDepartment,
  createEmployee,
  disconnectDb,
  newId,
  setUnitDepartment,
} from '@elisapart/core';
import { stopSenderBoss } from '@elisapart/core/jobs';
import { assignRole, createUnit, createUserWithPassword, functionValue, moduleLive, system } from '@elisapart/core/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { POST as passwordSignIn } from '../app/api/v1/auth/password/route';
import { PUT as putPhone } from '../app/api/v1/admin/kiosk-devices/[id]/route';
import { PUT as putDeadline } from '../app/api/v1/admin/time/deadline/route';
import { PUT as putHoliday } from '../app/api/v1/admin/time/holidays/[id]/route';
import { POST as switchHoliday } from '../app/api/v1/admin/time/holidays/[id]/switch/route';
import { PUT as putHomeOffice } from '../app/api/v1/admin/time/home-office/[employeeId]/route';
import { GET as getSettings } from '../app/api/v1/admin/time/settings/route';
import { POST as reviewBatch } from '../app/api/v1/admin/time/sync-batches/[id]/review/route';
import { POST as registerPhone } from '../app/api/v1/kiosk/devices/[id]/route';
import { GET as offlineList } from '../app/api/v1/kiosk/offline-list/route';
import { POST as sync } from '../app/api/v1/kiosk/sync/[id]/route';
import { GET as timeStandards } from '../app/api/v1/settings/time-standards/route';

const ORIGIN = 'http://localhost:3000';
const PASSWORD = 'correct horse battery';
let unit = '';
let adminCookie = '';
let directorEmail = '';
let directorId = '';
let directorCookie = '';
let staffCookie = '';
let employeeId = '';
let pinId = '';

const request = (method: string, path: string, body: unknown, cookie: string) =>
  new Request(`${ORIGIN}${path}`, {
    method,
    headers: { origin: ORIGIN, 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const cookiesOf = (response: Response) =>
  response.headers
    .getSetCookie()
    .map((c) => c.split(';')[0] ?? '')
    .filter((c) => !c.endsWith('='));
async function signedIn(email: string): Promise<string> {
  const response = await passwordSignIn(request('POST', '/api/v1/auth/password', { email, password: PASSWORD }, ''));
  expect(response.status).toBe(200);
  return cookiesOf(response).join('; ');
}
const params = (values: Record<string, string>) => ({ params: Promise.resolve(values) });
const none = params({});
const errorOf = async (response: Response) => ((await response.clone().json()) as { error?: { code?: string } }).error?.code;
const dataOf = async <T>(response: Response) => ((await response.json()) as { data: T }).data;

async function newPhone(): Promise<{ id: string; cookie: string; version: number }> {
  const id = newId();
  const body = { unitId: unit, name: 'Rezeption', idleReturnSeconds: 20, displayLocale: 'de' };
  const response = await registerPhone(request('POST', `/api/v1/kiosk/devices/${id}`, body, await signedIn(directorEmail)), params({ id }));
  expect(response.status).toBe(201);
  const { device } = await dataOf<{ device: { version: number } }>(response);
  return { id, cookie: cookiesOf(response).find((c) => c.startsWith('ep_kiosk=')) ?? '', version: device.version };
}

beforeAll(async () => {
  unit = await createUnit('QOF');
  const admin = await createUserWithPassword(PASSWORD);
  await assignRole(admin.id, 'SA');
  const director = await createUserWithPassword(PASSWORD);
  await assignRole(director.id, 'LA', unit);
  directorEmail = director.email;
  directorId = director.id;
  const staff = await createUserWithPassword(PASSWORD);
  await assignRole(staff.id, 'EMP', unit);
  clearGrantCache();
  await moduleLive(unit, ['roster', 'time'], admin.id);
  const sa = await buildAuthContext(admin.id);
  const department = await createDepartment(sa, newId(), { code: `OF${Date.now().toString(36).slice(-4)}`.toUpperCase(), name: 'Empfang' });
  const unitDepartmentId = (await setUnitDepartment(sa, unit, department.id, true)).inUnit?.unitDepartmentId as string;
  employeeId = (
    await createEmployee(sa, newId(), {
      employeeNumber: `OF-${Date.now().toString(36)}`,
      firstName: 'Olga',
      lastName: 'Offline',
      email: `olga-${newId()}@example.test`,
      phone: '+49 331 555 7191',
      entryDate: '2026-01-01',
      unitId: unit,
      unitDepartmentId,
      functionValueId: await functionValue('Rezeption'),
    })
  ).id;
  adminCookie = await signedIn(admin.email);
  directorCookie = await signedIn(director.email);
  staffCookie = await signedIn(staff.email);
});
afterAll(async () => {
  await stopSenderBoss();
  await disconnectDb();
});

describe('T-25, T-26, T-43: the offline buffer', () => {
  it('the phone fetches its list and sends its batch with its key; the director marks the sending reviewed', async () => {
    const phone = await newPhone();
    await assignPin(await buildAuthContext(directorId), employeeId);
    pinId = (await system((tx) => tx.kioskPin.findFirstOrThrow({ where: { employeeId, revokedAt: null } }))).id;
    expect((await offlineList(request('GET', '/api/v1/kiosk/offline-list', undefined, ''), none)).status).toBe(401);
    const list = await offlineList(request('GET', '/api/v1/kiosk/offline-list', undefined, phone.cookie), none);
    expect(list.status).toBe(200);
    const { people, salt } = await dataOf<{ people: { pinId: string; name: string }[]; salt: string }>(list);
    expect(people.map((p) => p.pinId)).toContain(pinId);
    expect(salt).toMatch(/^[A-Za-z0-9_-]{40,}$/);

    const now = Date.now();
    const at = (minutes: number) => new Date(now - minutes * 60_000).toISOString();
    const batchId = newId();
    const body = {
      sentAt: new Date(now).toISOString(),
      events: [
        { clientEventId: newId(), employeeId, pinId, action: 'WORK_START', deviceRecordedAt: at(30) },
        { clientEventId: newId(), employeeId, pinId, action: 'WORK_END', deviceRecordedAt: at(20) },
      ],
    };
    const sent = await sync(request('POST', `/api/v1/kiosk/sync/${batchId}`, body, phone.cookie), params({ id: batchId }));
    expect(sent.status).toBe(200);
    const result = await dataOf<{ events: { outcome: string }[] }>(sent);
    expect(result.events.map((e) => e.outcome)).toEqual(['APPLIED', 'APPLIED']);
    // X-19: the same batch again answers the same.
    const again = await sync(request('POST', `/api/v1/kiosk/sync/${batchId}`, body, phone.cookie), params({ id: batchId }));
    expect((await dataOf<{ events: { outcome: string }[] }>(again)).events.map((e) => e.outcome)).toEqual(['APPLIED', 'APPLIED']);
    // A session opens no kiosk route; the shape is checked.
    expect((await sync(request('POST', `/api/v1/kiosk/sync/${batchId}`, body, directorCookie), params({ id: batchId }))).status).toBe(401);
    const bad = await sync(
      request('POST', `/api/v1/kiosk/sync/${newId()}`, { sentAt: 'soon', events: [] }, phone.cookie),
      params({ id: newId() }),
    );
    expect(bad.status).toBe(400);

    // The director marks it reviewed (once); an employee may not.
    const review = (cookie: string, version: number) =>
      reviewBatch(request('POST', `/api/v1/admin/time/sync-batches/${batchId}/review`, { version }, cookie), params({ id: batchId }));
    expect((await review(staffCookie, 1)).status).toBe(403);
    expect((await review(directorCookie, 1)).status).toBe(200);
    const twice = await review(directorCookie, 2);
    expect([twice.status, await errorOf(twice)]).toEqual([409, 'ALREADY_DECIDED']);

    // D-7: the buffer switched off: the list answers 409.
    const off = await putPhone(
      request(
        'PUT',
        `/api/v1/admin/kiosk-devices/${phone.id}`,
        { name: 'Rezeption', idleReturnSeconds: 20, displayLocale: 'de', offlineEnabled: false, version: phone.version },
        directorCookie,
      ),
      params({ id: phone.id }),
    );
    expect(off.status).toBe(200);
    expect((await dataOf<{ device: { offlineEnabled: boolean } }>(off)).device.offlineEnabled).toBe(false);
    const closed = await offlineList(request('GET', '/api/v1/kiosk/offline-list', undefined, phone.cookie), none);
    expect([closed.status, await errorOf(closed)]).toEqual([409, 'INVALID_STATE']);
  });
});

describe('T-44 to T-48: ADM-18 and SA-20', () => {
  it('the director reads and changes the hotel cards; an employee may not; SA-20 is central', async () => {
    const year = new Date().getUTCFullYear();
    const read = (cookie: string) =>
      getSettings(request('GET', `/api/v1/admin/time/settings?unitId=${unit}&year=${year}`, undefined, cookie), none);
    expect((await read(staffCookie)).status).toBe(403);
    expect((await read(directorCookie)).status).toBe(200);

    const id = newId();
    const day = { unitId: unit, date: `${year + 1}-12-24`, name: 'Heiligabend', halfDay: true };
    const made = await putHoliday(request('PUT', `/api/v1/admin/time/holidays/${id}`, day, directorCookie), params({ id }));
    expect(made.status).toBe(200);
    const { holiday } = await dataOf<{ holiday: { version: number; name: string } }>(made);
    const renamed = await putHoliday(
      request('PUT', `/api/v1/admin/time/holidays/${id}`, { ...day, name: 'Heiligabend (halb)', version: holiday.version }, directorCookie),
      params({ id }),
    );
    expect((await dataOf<{ holiday: { name: string; version: number } }>(renamed)).holiday.name).toBe('Heiligabend (halb)');
    const switched = await switchHoliday(
      request('POST', `/api/v1/admin/time/holidays/${id}/switch`, { on: false, version: holiday.version + 1 }, directorCookie),
      params({ id }),
    );
    expect(switched.status).toBe(200);
    expect(
      (await putHoliday(request('PUT', `/api/v1/admin/time/holidays/${newId()}`, day, staffCookie), params({ id: newId() }))).status,
    ).toBe(403);

    const deadline = await putDeadline(
      request('PUT', '/api/v1/admin/time/deadline', { unitId: unit, central: true }, directorCookie),
      none,
    );
    expect(deadline.status).toBe(200);
    // Home office for someone without an account: the service's own answer.
    const homeOffice = await putHomeOffice(
      request('PUT', `/api/v1/admin/time/home-office/${employeeId}`, { unitId: unit, allowed: true }, directorCookie),
      params({ employeeId }),
    );
    expect([homeOffice.status, await errorOf(homeOffice)]).toEqual([409, 'INVALID_STATE']);

    expect((await timeStandards(request('GET', '/api/v1/settings/time-standards', undefined, directorCookie), none)).status).toBe(403);
    const central = await timeStandards(request('GET', '/api/v1/settings/time-standards', undefined, adminCookie), none);
    expect(central.status).toBe(200);
  });
});
