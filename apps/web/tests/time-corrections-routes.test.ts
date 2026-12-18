// Build step 6, part 3 (docs/plans/time-clock-part3.md), slice 3c: the routes of the records and corrections. Each route
// with its refusals and its control: the person's month and requests (EMP-05 to EMP-07), the hotel's month, its CSV
// and the day sheet (ADM-08), the queues (ADM-09, DH-04) and the decision (ADM-10). The rules themselves are tested in
// core (`time-corrections.test.ts`, `time-automatic.test.ts`, `time-reads.test.ts`); here the routes, their shapes and
// their codes. Every call runs at the real moment.
import {
  assignPin,
  berlinDate,
  berlinDayTime,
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
import { POST as decide } from '../app/api/v1/admin/time/corrections/[id]/decision/route';
import { GET as hotelQueue } from '../app/api/v1/admin/time/corrections/route';
import { GET as recordsCsv } from '../app/api/v1/admin/time/records.csv/route';
import { GET as recordDay, PUT as editRecord } from '../app/api/v1/admin/time/records/[recordKey]/route';
import { GET as hotelRecords } from '../app/api/v1/admin/time/records/route';
import { GET as departmentQueue } from '../app/api/v1/department/corrections/route';
import { POST as kioskPress } from '../app/api/v1/kiosk/actions/[clientEventId]/route';
import { POST as registerPhone } from '../app/api/v1/kiosk/devices/[id]/route';
import { POST as identify } from '../app/api/v1/kiosk/identify/route';
import { POST as ownPress } from '../app/api/v1/time/actions/[clientEventId]/route';
import { POST as complete } from '../app/api/v1/time/corrections/[id]/complete/route';
import { GET as correction, PUT as askFor } from '../app/api/v1/time/corrections/[id]/route';
import { POST as withdraw } from '../app/api/v1/time/corrections/[id]/withdraw/route';
import { GET as myRecords } from '../app/api/v1/time/records/route';

const ORIGIN = 'http://localhost:3000';
const PASSWORD = 'correct horse battery';

let unit = '';
let adminId = '';
let directorCookie = '';
let laura = { employeeId: '', pin: '', cookie: '' };
let jonasCookie = '';
let phoneCookie = '';

const request = (method: string, path: string, body: unknown, cookie: string) =>
  new Request(`${ORIGIN}${path}`, {
    method,
    headers: { origin: ORIGIN, 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const get = (path: string, cookie: string) => request('GET', path, undefined, cookie);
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
const errorOf = async (response: Response) => {
  const error = ((await response.clone().json()) as { error?: { code?: string; details?: { field: string; code: string }[] } }).error;
  const detail = error?.details?.[0];
  return detail && (error?.code === 'VALIDATION_ERROR' || error?.code === 'INVALID_STATE')
    ? `${error.code}:${detail.field}.${detail.code}`
    : error?.code;
};
const dataOf = async <T>(response: Response) => ((await response.json()) as { data: T }).data;
/** The status and, for a refusal, its code. */
const outcome = async (response: Response) => (response.status < 300 ? response.status : `${response.status} ${await errorOf(response)}`);

async function person(firstName: string, unitDepartmentId: string) {
  const account = await createUserWithPassword(PASSWORD);
  await assignRole(account.id, 'EMP', unit);
  const sa = await buildAuthContext(adminId);
  const employee = await createEmployee(sa, newId(), {
    employeeNumber: `TC-${Date.now().toString(36)}-${firstName}`,
    firstName,
    lastName: 'Korrigiert',
    email: `${firstName.toLowerCase()}-${newId()}@example.test`,
    phone: '+49 331 555 7192',
    entryDate: '2026-01-01',
    unitId: unit,
    unitDepartmentId,
    functionValueId: await functionValue('Rezeption'),
  });
  await system((tx) => tx.user.update({ where: { id: account.id }, data: { employeeId: employee.id } }));
  clearGrantCache();
  const { pin } = await assignPin(sa, employee.id);
  return { employeeId: employee.id, pin, cookie: await signedIn(account.email) };
}

async function atReception(pin: string, action: 'WORK_START' | 'WORK_END') {
  const k = await identify(request('POST', '/api/v1/kiosk/identify', { pin }, phoneCookie), none);
  const { ticket } = await dataOf<{ ticket: string }>(k);
  const id = newId();
  const response = await kioskPress(
    request('POST', `/api/v1/kiosk/actions/${id}`, { ticket, action }, phoneCookie),
    params({ clientEventId: id }),
  );
  expect(response.status).toBe(200);
}

const today = () => berlinDate(new Date());
const yesterday = () => berlinDate(new Date(Date.now() - 86_400_000));
const monthOf = (day: string) => day.slice(0, 7);

beforeAll(async () => {
  // A code not taken yet (the web tests do not reset the database between runs of one file).
  const letter = () => String.fromCharCode(65 + Math.floor(Math.random() * 26));
  for (let tries = 0; !unit && tries < 20; tries += 1) unit = await createUnit(`Q${letter()}${letter()}`).catch(() => '');
  expect(unit).not.toBe('');
  const admin = await createUserWithPassword(PASSWORD);
  await assignRole(admin.id, 'SA');
  adminId = admin.id;
  const director = await createUserWithPassword(PASSWORD);
  await assignRole(director.id, 'LA', unit);
  clearGrantCache();
  await moduleLive(unit, ['roster', 'time'], admin.id);
  const sa = await buildAuthContext(admin.id);
  const department = await createDepartment(sa, newId(), {
    code: `TC${Date.now().toString(36).slice(-4)}`.toUpperCase(),
    name: 'Rezeption',
  });
  const unitDepartmentId = (await setUnitDepartment(sa, unit, department.id, true)).inUnit?.unitDepartmentId as string;
  laura = await person('Laura', unitDepartmentId);
  jonasCookie = (await person('Jonas', unitDepartmentId)).cookie;
  directorCookie = await signedIn(director.email);
  const phoneId = newId();
  const registered = await registerPhone(
    request(
      'POST',
      `/api/v1/kiosk/devices/${phoneId}`,
      { unitId: unit, name: 'Rezeption', idleReturnSeconds: 20, displayLocale: 'de' },
      await signedIn(director.email),
    ),
    params({ id: phoneId }),
  );
  expect(registered.status).toBe(201);
  phoneCookie = cookiesOf(registered).find((c) => c.startsWith('ep_kiosk=')) ?? '';
});
afterAll(async () => {
  await stopSenderBoss();
  await disconnectDb();
});

describe('Slice 3c: the person’s routes (EMP-05 to EMP-07)', () => {
  it('the month; an automatic request completed only right; a missing day asked once under its id; a withdrawal', async () => {
    // A forgotten pause: start at reception, pause on the own phone, end at reception.
    await atReception(laura.pin, 'WORK_START');
    const pauseId = newId();
    const paused = await ownPress(
      request('POST', `/api/v1/time/actions/${pauseId}`, { unitId: unit, action: 'PAUSE_START' }, laura.cookie),
      params({ clientEventId: pauseId }),
    );
    expect(paused.status).toBe(200);
    await atReception(laura.pin, 'WORK_END');
    const automatic = await system((tx) =>
      tx.correctionRequest.findFirstOrThrow({ where: { employeeId: laura.employeeId, origin: 'SYSTEM_FORGOTTEN_PAUSE' } }),
    );

    // EMP-05.
    const month = await myRecords(get(`/api/v1/time/records?month=${monthOf(today())}`, laura.cookie), none);
    expect(month.status).toBe(200);
    expect((await dataOf<{ hotels: { unitId: string }[] }>(month)).hotels.map((h) => h.unitId)).toEqual([unit]);
    expect(await outcome(await myRecords(get('/api/v1/time/records?month=2026-13', laura.cookie), none))).toBe(
      '400 VALIDATION_ERROR:query.month.invalid_format',
    );

    // EMP-07: the person and who decides it; a colleague "not found".
    const page = (cookie: string) => correction(get(`/api/v1/time/corrections/${automatic.id}`, cookie), params({ id: automatic.id }));
    expect((await page(laura.cookie)).status).toBe(200);
    expect((await page(directorCookie)).status).toBe(200);
    expect(await outcome(await page(jonasCookie))).toBe('404 NOT_FOUND');

    // T-35: a stale version, a missing reason; an automatic request is not withdrawn.
    const completeWith = (body: unknown) =>
      complete(request('POST', `/api/v1/time/corrections/${automatic.id}/complete`, body, laura.cookie), params({ id: automatic.id }));
    const at = { at: new Date().toISOString() };
    expect(await outcome(await completeWith({ requestedValue: at, reason: 'Vergessen', version: automatic.version + 1 }))).toBe(
      '409 VERSION_CONFLICT',
    );
    expect(await outcome(await completeWith({ requestedValue: at, version: automatic.version }))).toMatch(
      /^400 VALIDATION_ERROR:body.reason/,
    );
    const take = await withdraw(
      request('POST', `/api/v1/time/corrections/${automatic.id}/withdraw`, { version: automatic.version }, laura.cookie),
      params({ id: automatic.id }),
    );
    expect(await outcome(take)).toMatch(/^409 INVALID_STATE/);

    // T-18: a missing day yesterday morning, under the page's id; the same id again answers it; a colleague "not found".
    const day = yesterday();
    const body = {
      unitId: unit,
      workDate: day,
      target: 'MISSING_RECORD',
      requestedValue: { startAt: berlinDayTime(day, '06:00').toISOString(), endAt: berlinDayTime(day, '07:00').toISOString(), pauses: [] },
      reason: 'Stempeln vergessen',
    };
    const id = newId();
    const ask = (cookie: string, payload: unknown = body, as = id) =>
      askFor(request('PUT', `/api/v1/time/corrections/${as}`, payload, cookie), params({ id: as }));
    const first = await ask(laura.cookie);
    expect(first.status).toBe(200);
    const again = await ask(laura.cookie);
    expect(again.status).toBe(200);
    expect((await dataOf<{ id: string }>(again)).id).toBe(id);
    expect(await outcome(await ask(jonasCookie))).toBe('404 NOT_FOUND');
    expect(await outcome(await ask(laura.cookie, body, '0b6f1a9c-1d3e-4f5a-8b7c-9d0e1f2a3b4c'))).toMatch(/^400 VALIDATION_ERROR:params.id/);
    expect(await outcome(await ask(laura.cookie, { ...body, target: 'NONSENSE' }, newId()))).toMatch(/^400 VALIDATION_ERROR:body.target/);

    // T-19: the person withdraws their own request with its version.
    const own = await dataOf<{ id: string; version: number }>(first);
    const back = await withdraw(
      request('POST', `/api/v1/time/corrections/${own.id}/withdraw`, { version: own.version }, laura.cookie),
      params({ id: own.id }),
    );
    expect(back.status).toBe(200);
    expect((await dataOf<{ state: string }>(back)).state).toBe('WITHDRAWN');
  });
});

describe('Slice 3c: the management’s routes (ADM-08 to ADM-10, DH-04)', () => {
  it('the hotel’s month, the CSV, the day sheet and the change; the queues; the decision', async () => {
    const day = yesterday();
    const month = monthOf(day);
    // A missing day of Laura's yesterday at noon, asked by her.
    const id = newId();
    const asked = await askFor(
      request(
        'PUT',
        `/api/v1/time/corrections/${id}`,
        {
          unitId: unit,
          workDate: day,
          target: 'MISSING_RECORD',
          requestedValue: {
            startAt: berlinDayTime(day, '12:00').toISOString(),
            endAt: berlinDayTime(day, '13:00').toISOString(),
            pauses: [],
          },
          reason: 'Stempeln vergessen',
        },
        laura.cookie,
      ),
      params({ id }),
    );
    expect(asked.status).toBe(200);
    const request0 = await dataOf<{ version: number }>(asked);

    // ADM-09 and DH-04: the director; an employee is refused.
    const queue = (cookie: string) => hotelQueue(get(`/api/v1/admin/time/corrections?unitId=${unit}&month=${month}`, cookie), none);
    expect((await dataOf<{ rows: { id: string }[] }>(await queue(directorCookie))).rows.map((r) => r.id)).toContain(id);
    expect(await outcome(await queue(laura.cookie))).toBe('403 PERMISSION_DENIED');
    expect(
      await outcome(await hotelQueue(get(`/api/v1/admin/time/corrections?unitId=${unit}&month=${month}&state=ALL`, directorCookie), none)),
    ).toMatch(/^400 VALIDATION_ERROR:query.state/);
    const heads = (cookie: string) => departmentQueue(get(`/api/v1/department/corrections?unitId=${unit}&month=${month}`, cookie), none);
    expect((await heads(directorCookie)).status).toBe(200);
    expect(await outcome(await heads(laura.cookie))).toBe('403 PERMISSION_DENIED');

    // ADM-10: a rejection needs a reason; the approval writes the day; a second decision is refused.
    const decision = (body: unknown) =>
      decide(request('POST', `/api/v1/admin/time/corrections/${id}/decision`, body, directorCookie), params({ id }));
    expect(await outcome(await decision({ outcome: 'REJECT', version: request0.version }))).toBe('422 REASON_REQUIRED');
    expect(
      await outcome(
        await decide(
          request(
            'POST',
            `/api/v1/admin/time/corrections/${id}/decision`,
            { outcome: 'APPROVE', cause: 'EMPLOYEE', version: request0.version },
            laura.cookie,
          ),
          params({ id }),
        ),
      ),
    ).toMatch(/^40[34] /);
    const approved = await decision({ outcome: 'APPROVE', cause: 'EMPLOYEE', version: request0.version });
    expect(approved.status).toBe(200);
    const { recordVersionId } = await dataOf<{ recordVersionId: string }>(approved);
    expect(await outcome(await decision({ outcome: 'APPROVE', cause: 'EMPLOYEE', version: request0.version }))).toBe('409 ALREADY_DECIDED');

    // ADM-08: the month, its CSV, the day sheet; an employee is refused, a colleague's day "not found".
    const records = (cookie: string, path = 'records') =>
      (path === 'records' ? hotelRecords : recordsCsv)(
        get(`/api/v1/admin/time/${path}?unitId=${unit}&month=${month}&notesOnly=false`, cookie),
        none,
      );
    expect((await records(directorCookie)).status).toBe(200);
    expect(await outcome(await records(laura.cookie))).toBe('403 PERMISSION_DENIED');
    const csv = await records(directorCookie, 'records.csv');
    expect(csv.status).toBe(200);
    expect(csv.headers.get('content-type')).toBe('text/csv; charset=utf-8');
    expect(csv.headers.get('content-disposition')).toMatch(/^attachment; filename=".+\.csv"$/);
    expect((await csv.text()).split('\n')[0]).toContain('Datum');
    const { recordKey } = await system((tx) =>
      tx.timeRecord.findUniqueOrThrow({ where: { id: recordVersionId }, select: { recordKey: true } }),
    );
    const sheet = (cookie: string) => recordDay(get(`/api/v1/admin/time/records/${recordKey}`, cookie), params({ recordKey }));
    const daySheet = await dataOf<{ versions: { versionNo: number }[]; mayEdit: boolean }>(await sheet(directorCookie));
    expect(daySheet.mayEdit).toBe(true);
    expect(await outcome(await sheet(laura.cookie))).toBe('404 NOT_FOUND');

    // T-24: "Zeit ändern" with the record's version; a stale one is refused; the person cannot change it.
    const change = (cookie: string, version: number) =>
      editRecord(
        request(
          'PUT',
          `/api/v1/admin/time/records/${recordKey}`,
          { unitId: unit, changes: { endAt: berlinDayTime(day, '13:15').toISOString() }, cause: 'ADMIN', reason: 'Übergabe', version },
          cookie,
        ),
        params({ recordKey }),
      );
    const latest = Math.max(...daySheet.versions.map((v) => v.versionNo));
    expect(await outcome(await change(directorCookie, latest + 1))).toBe('409 VERSION_CONFLICT');
    expect(await outcome(await change(laura.cookie, latest))).toMatch(/^403 /);
    expect((await change(directorCookie, latest)).status).toBe(200);
  });
});
