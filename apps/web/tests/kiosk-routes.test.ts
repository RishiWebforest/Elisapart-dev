// Build step 6, part 1 (docs/plans/time-clock.md, T-1 to T-8, decision 13): the routes of the reception phone and of
// PINs. The phone is registered by a director signed in on it, gets its key as a cookie and loses the session; the key
// opens the kiosk routes and nothing else, and a session opens no kiosk route; the PIN and the buttons work through
// them; a revoked phone stops at once.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { pathToFileURL } from 'node:url';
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
import {
  assignRole,
  createUnit,
  createUserWithPassword,
  functionValue,
  moduleLive,
  system,
  holdLine,
  holdThen,
  unusedPin,
} from '@elisapart/core/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { POST as passwordSignIn } from '../app/api/v1/auth/password/route';
import { GET as getSession } from '../app/api/v1/auth/session/route';
import { GET as getPin, POST as postPin } from '../app/api/v1/admin/employees/[id]/kiosk-pin/route';
import { POST as revokePhone } from '../app/api/v1/admin/kiosk-devices/[id]/revoke/route';
import { PUT as putPhone } from '../app/api/v1/admin/kiosk-devices/[id]/route';
import { GET as listPhones } from '../app/api/v1/admin/kiosk-devices/route';
import { GET as listPins } from '../app/api/v1/admin/kiosk-pins/route';
import { POST as press } from '../app/api/v1/kiosk/actions/[clientEventId]/route';
import { POST as registerPhone } from '../app/api/v1/kiosk/devices/[id]/route';
import { POST as identify } from '../app/api/v1/kiosk/identify/route';

/** Both calls at the same moment, for real (AGENT.md §6, review 10 F-23): the person's row is held until PostgreSQL
 * shows both calls waiting on it, then let go. Answers in the order of the calls. */
async function bothAtOnce(personId: string, a: () => Promise<Response>, b: () => Promise<Response>): Promise<Response[]> {
  const answers: Response[] = [];
  const held = await holdThen(
    ['SELECT 1 FROM employees WHERE id = $1 FOR NO KEY UPDATE', [personId]],
    () => Promise.all([a(), b()]).then((both) => answers.push(...both)),
    null,
    2,
  );
  expect(held.waited, holdLine(held)).toBe(true);
  return answers;
}

const ORIGIN = 'http://localhost:3000';
const PASSWORD = 'correct horse battery';
const API = join(import.meta.dirname, '../app/api/v1');
const METHODS = ['GET', 'PUT', 'POST', 'PATCH', 'DELETE'] as const;
type Handler = (request: Request, context: { params: Promise<Record<string, string>> }) => Promise<Response>;

let unit = '';
let directorEmail = '';
let staffCookie = '';
let employeeId = '';
let pin = '';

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
const phoneSettings = { name: 'Rezeption', idleReturnSeconds: 20, displayLocale: 'de' };

/** Registers a phone through the route, signed in as the director on it; answers its kiosk cookie. */
async function newPhone(name = 'Rezeption'): Promise<{ id: string; cookie: string; version: number }> {
  const id = newId();
  const response = await registerPhone(
    request('POST', `/api/v1/kiosk/devices/${id}`, { unitId: unit, ...phoneSettings, name }, await signedIn(directorEmail)),
    params({ id }),
  );
  expect(response.status).toBe(201);
  const kiosk = cookiesOf(response).find((c) => c.startsWith('ep_kiosk='));
  expect(kiosk).toBeDefined();
  const { device } = await dataOf<{ device: { version: number } }>(response);
  return { id, cookie: kiosk ?? '', version: device.version };
}

/** Every handler of a route file that goes through `route()` with a session, with its address. */
function sessionHandlers(): { file: string; method: (typeof METHODS)[number]; path: string; values: Record<string, string> }[] {
  const files = (function walk(dir: string): string[] {
    return readdirSync(dir).flatMap((name) => {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) return walk(path);
      return name === 'route.ts' ? [path] : [];
    });
  })(API);
  const found = [];
  for (const file of files) {
    const segments = relative(API, file).split('/').slice(0, -1);
    if (segments.some((s) => s.startsWith('[...'))) continue;
    const source = readFileSync(file, 'utf8');
    const values = Object.fromEntries(
      segments.filter((s) => s.startsWith('[')).map((s) => [s.slice(1, -1), s === '[key]' || s === '[code]' ? 'de' : newId()]),
    );
    const path = '/api/v1/' + segments.map((s) => (s.startsWith('[') ? (values[s.slice(1, -1)] ?? '') : s)).join('/');
    for (const method of METHODS) {
      const match = new RegExp(`export const ${method} = route\\(\\s*\\{\\s*auth: '([a-z-]+)'`).exec(source);
      if (match?.[1]?.startsWith('session')) found.push({ file: relative(API, file), method, path, values });
    }
  }
  return found;
}

beforeAll(async () => {
  unit = await createUnit('QKR');
  const admin = await createUserWithPassword(PASSWORD);
  await assignRole(admin.id, 'SA');
  const director = await createUserWithPassword(PASSWORD);
  await assignRole(director.id, 'LA', unit);
  directorEmail = director.email;
  const staff = await createUserWithPassword(PASSWORD);
  await assignRole(staff.id, 'EMP', unit);
  clearGrantCache();
  await moduleLive(unit, ['roster', 'time'], admin.id);
  const sa = await buildAuthContext(admin.id);
  const department = await createDepartment(sa, newId(), { code: `KR${Date.now().toString(36).slice(-4)}`.toUpperCase(), name: 'Empfang' });
  const unitDepartmentId = (await setUnitDepartment(sa, unit, department.id, true)).inUnit?.unitDepartmentId as string;
  employeeId = (
    await createEmployee(sa, newId(), {
      employeeNumber: `KR-${Date.now().toString(36)}`,
      firstName: 'Kira',
      lastName: 'Kiosk',
      email: `kira-${newId()}@example.test`,
      phone: '+49 331 555 7181',
      entryDate: '2026-01-01',
      unitId: unit,
      unitDepartmentId,
      functionValueId: await functionValue('Rezeption'),
    })
  ).id;
  pin = (await assignPin(sa, employeeId)).pin;
  staffCookie = await signedIn(staff.email);
});
afterAll(async () => {
  await stopSenderBoss();
  await disconnectDb();
});

describe('T-1: registering a reception phone', () => {
  it('the director signed in on the phone registers it: the phone gets its key, the session ends; the same id again sets nothing', async () => {
    const session = await signedIn(directorEmail);
    const id = newId();
    const body = { unitId: unit, ...phoneSettings };
    // An employee may not.
    const refused = await registerPhone(request('POST', `/api/v1/kiosk/devices/${id}`, body, staffCookie), params({ id }));
    expect(refused.status).toBe(403);
    expect(cookiesOf(refused).some((c) => c.startsWith('ep_kiosk='))).toBe(false);

    const first = await registerPhone(request('POST', `/api/v1/kiosk/devices/${id}`, body, session), params({ id }));
    expect(first.status).toBe(201);
    const set = first.headers.getSetCookie();
    const kiosk = set.find((c) => c.startsWith('ep_kiosk='));
    expect(kiosk).toMatch(/HttpOnly/);
    expect(kiosk).toMatch(/Max-Age=34560000/);
    expect(set.some((c) => /^ep_session=;.*Max-Age=0/.test(c))).toBe(true);
    expect(set.some((c) => c.startsWith('ep_locale=de'))).toBe(true);
    const { device } = await dataOf<{ device: Record<string, unknown> }>(first);
    expect(device).toMatchObject({ id, unitId: unit, name: 'Rezeption', status: 'ACTIVE' });
    // The hash of the key never leaves the server.
    expect(JSON.stringify(device)).not.toMatch(/token|hash/i);
    // The director's session on the phone has ended.
    expect((await getSession(request('GET', '/api/v1/auth/session', undefined, session))).status).toBe(401);
    // The same id again (signed in again) answers the phone and sets no key.
    const again = await registerPhone(request('POST', `/api/v1/kiosk/devices/${id}`, body, await signedIn(directorEmail)), params({ id }));
    expect(again.status).toBe(200);
    expect(again.headers.getSetCookie().some((c) => c.startsWith('ep_kiosk='))).toBe(false);
    expect(await system((tx) => tx.kioskDevice.count({ where: { id } }))).toBe(1);
  });

  it('the list, a rename with its version; an employee sees neither', async () => {
    const phone = await newPhone('Nebeneingang');
    const director = await signedIn(directorEmail);
    expect((await listPhones(request('GET', `/api/v1/admin/kiosk-devices?unitId=${unit}`, undefined, staffCookie), none)).status).toBe(403);
    const list = await listPhones(request('GET', `/api/v1/admin/kiosk-devices?unitId=${unit}`, undefined, director), none);
    expect(list.status).toBe(200);
    const { devices } = await dataOf<{ devices: { id: string }[] }>(list);
    expect(devices.map((d) => d.id)).toContain(phone.id);
    expect(JSON.stringify(devices)).not.toMatch(/token|hash/i);
    const path = `/api/v1/admin/kiosk-devices/${phone.id}`;
    const renamed = await putPhone(
      request('PUT', path, { ...phoneSettings, name: 'Seiteneingang', version: phone.version }, director),
      params({ id: phone.id }),
    );
    expect(renamed.status).toBe(200);
    const stale = await putPhone(
      request('PUT', path, { ...phoneSettings, name: 'Hintereingang', version: phone.version }, director),
      params({ id: phone.id }),
    );
    expect(stale.status).toBe(409);
    expect(await errorOf(stale)).toBe('VERSION_CONFLICT');
    const tooLong = await putPhone(
      request('PUT', path, { ...phoneSettings, idleReturnSeconds: 600, version: phone.version + 1 }, director),
      params({ id: phone.id }),
    );
    expect(tooLong.status).toBe(400);
  });
});

describe('decision 13: the phone key opens the kiosk routes and nothing else', () => {
  it('every route that needs a session answers 401 to the phone key alone', async () => {
    const phone = await newPhone('Nur Kiosk');
    const handlers = sessionHandlers();
    // Sanity: the scan found the routes, the new admin routes of the time clock among them.
    expect(handlers.length).toBeGreaterThan(150);
    expect(handlers.map((h) => `${h.method} ${h.file}`)).toEqual(
      expect.arrayContaining([
        'GET admin/kiosk-devices/route.ts',
        'POST admin/employees/[id]/kiosk-pin/route.ts',
        'POST kiosk/devices/[id]/route.ts',
      ]),
    );
    const answers: string[] = [];
    for (const h of handlers) {
      const routeModule = (await import(/* @vite-ignore */ pathToFileURL(join(API, h.file)).href)) as Record<string, Handler>;
      const response = await (routeModule[h.method] as Handler)(
        request(h.method, h.path, h.method === 'GET' ? undefined : {}, phone.cookie),
        params(h.values),
      );
      answers.push(`${h.method} ${h.file}: ${response.status}`);
    }
    expect(answers.filter((a) => !a.endsWith(': 401'))).toEqual([]);
  });

  it('a signed-in session opens no kiosk route', async () => {
    const director = await signedIn(directorEmail);
    const answer = await identify(request('POST', '/api/v1/kiosk/identify', { pin }, director), none);
    expect(answer.status).toBe(401);
    expect(await errorOf(answer)).toBe('DEVICE_NOT_REGISTERED');
    const id = newId();
    const action = await press(
      request('POST', `/api/v1/kiosk/actions/${id}`, { ticket: 'x', action: 'WORK_START' }, director),
      params({ clientEventId: id }),
    );
    expect(action.status).toBe(401);
  });
});

describe('T-4 to T-8: the PIN and the buttons through the routes', () => {
  it('a wrong PIN is refused; the right one gives the person and a ticket; the same press twice at once is one', async () => {
    const phone = await newPhone('Empfang');
    const wrong = await identify(request('POST', '/api/v1/kiosk/identify', { pin: await unusedPin() }, phone.cookie), none);
    expect(wrong.status).toBe(401);
    expect(await errorOf(wrong)).toBe('PIN_NOT_RECOGNISED');
    const right = await identify(request('POST', '/api/v1/kiosk/identify', { pin }, phone.cookie), none);
    expect(right.status).toBe(200);
    // Each answer sends the key again, so a phone in daily use never runs out.
    expect(right.headers.getSetCookie().some((c) => c.startsWith('ep_kiosk='))).toBe(true);
    const person = await dataOf<{ ticket: string; name: string; state: string }>(right);
    expect(person).toMatchObject({ name: 'Kira Kiosk', state: 'OFF' });
    expect(JSON.stringify(person)).not.toContain(`"${pin}"`);

    const id = newId();
    const body = { ticket: person.ticket, action: 'WORK_START', deviceRecordedAt: new Date().toISOString() };
    const once = () => press(request('POST', `/api/v1/kiosk/actions/${id}`, body, phone.cookie), params({ clientEventId: id }));
    const both = await bothAtOnce(employeeId, once, once);
    expect(both.map((r) => r.status)).toEqual([200, 200]);
    const [a, b] = await Promise.all(both.map((r) => dataOf<{ state: string }>(r)));
    expect(a).toEqual(b);
    expect(a?.state).toBe('IN_SERVICE');
    expect(await system((tx) => tx.clockEvent.count({ where: { clientEventId: id } }))).toBe(1);
    // A second work start is refused with what is true now.
    const next = newId();
    const twice = await press(
      request('POST', `/api/v1/kiosk/actions/${next}`, { ticket: person.ticket, action: 'WORK_START' }, phone.cookie),
      params({ clientEventId: next }),
    );
    expect(twice.status).toBe(409);
    expect(await errorOf(twice)).toBe('ALREADY_IN_SERVICE');
    // An id the phone did not make as a new id, and a button that does not exist, are refused plainly.
    expect((await press(request('POST', '/api/v1/kiosk/actions/kein', body, phone.cookie), params({ clientEventId: 'kein' }))).status).toBe(
      400,
    );
    expect(
      (
        await press(
          request('POST', `/api/v1/kiosk/actions/${newId()}`, { ...body, action: 'COFFEE' }, phone.cookie),
          params({ clientEventId: newId() }),
        )
      ).status,
    ).toBe(400);
    // Work end closes the session again.
    const end = newId();
    const ended = await press(
      request('POST', `/api/v1/kiosk/actions/${end}`, { ticket: person.ticket, action: 'WORK_END' }, phone.cookie),
      params({ clientEventId: end }),
    );
    expect(ended.status).toBe(200);
    expect((await dataOf<{ state: string }>(ended)).state).toBe('OFF');
  });

  it('T-5: after too many wrong PINs the pad pauses (429, with until when)', async () => {
    const phone = await newPhone('Pause');
    const wrong = await unusedPin();
    const codes: string[] = [];
    for (let n = 0; n < 6; n += 1)
      codes.push(`${(await identify(request('POST', '/api/v1/kiosk/identify', { pin: wrong }, phone.cookie), none)).status}`);
    expect(codes).toEqual(['401', '401', '401', '401', '429', '429']);
    const paused = await identify(request('POST', '/api/v1/kiosk/identify', { pin }, phone.cookie), none);
    expect(paused.status).toBe(429);
    expect(await errorOf(paused)).toBe('PIN_LOCKED');
  });

  it('T-2: a revoked phone stops at once and loses its key', async () => {
    const phone = await newPhone('Alt');
    const director = await signedIn(directorEmail);
    expect(
      (
        await revokePhone(
          request('POST', `/api/v1/admin/kiosk-devices/${phone.id}/revoke`, { version: phone.version }, staffCookie),
          params({ id: phone.id }),
        )
      ).status,
    ).toBe(403);
    const revoked = await revokePhone(
      request('POST', `/api/v1/admin/kiosk-devices/${phone.id}/revoke`, { version: phone.version }, director),
      params({ id: phone.id }),
    );
    expect(revoked.status).toBe(200);
    expect((await dataOf<{ device: { status: string } }>(revoked)).device.status).toBe('REVOKED');
    const after = await identify(request('POST', '/api/v1/kiosk/identify', { pin }, phone.cookie), none);
    expect(after.status).toBe(401);
    expect(await errorOf(after)).toBe('DEVICE_NOT_REGISTERED');
    expect(after.headers.getSetCookie().some((c) => /^ep_kiosk=;.*Max-Age=0/.test(c))).toBe(true);
  });
});

describe('T-3: the PIN card', () => {
  it('the director gives a new PIN, answered once; the state never names it; a colleague may do neither', async () => {
    const director = await signedIn(directorEmail);
    const path = `/api/v1/admin/employees/${employeeId}/kiosk-pin`;
    // A colleague does not see the person's record (E-1): "not found", as for anyone else's record.
    expect((await postPin(request('POST', path, {}, staffCookie), params({ id: employeeId }))).status).toBe(404);
    expect((await getPin(request('GET', path, undefined, staffCookie), params({ id: employeeId }))).status).toBe(404);
    const given = await postPin(request('POST', path, {}, director), params({ id: employeeId }));
    expect(given.status).toBe(201);
    const { pin: fresh } = await dataOf<{ pin: string }>(given);
    expect(fresh).toMatch(/^\d{4}$/);
    expect(fresh).not.toBe(pin);
    const state = await getPin(request('GET', path, undefined, director), params({ id: employeeId }));
    expect(state.status).toBe(200);
    const shown = await dataOf<Record<string, unknown>>(state);
    expect(shown).toMatchObject({ active: true });
    expect(JSON.stringify(shown)).not.toContain(fresh);
    pin = fresh;
    // A person nobody can see is not found.
    const nobody = newId();
    expect(
      (await postPin(request('POST', `/api/v1/admin/employees/${nobody}/kiosk-pin`, {}, director), params({ id: nobody }))).status,
    ).toBe(404);
  });

  it("ADM-18's PIN card: the hotel's people with their PIN state, never a PIN; an employee is refused", async () => {
    const director = await signedIn(directorEmail);
    const path = `/api/v1/admin/kiosk-pins?unitId=${unit}`;
    expect((await listPins(request('GET', path, undefined, staffCookie), none)).status).toBe(403);
    const response = await listPins(request('GET', path, undefined, director), none);
    expect(response.status).toBe(200);
    const list = await dataOf<{ people: { employeeId: string; active: boolean }[]; may: { assign: boolean } }>(response);
    expect(list.people.find((row) => row.employeeId === employeeId)).toMatchObject({ active: true });
    expect(list.may.assign).toBe(true);
    expect(JSON.stringify(list)).not.toContain(`"${pin}"`);
    expect((await listPins(request('GET', '/api/v1/admin/kiosk-pins?unitId=nope', undefined, director), none)).status).toBe(400);
  });
});
