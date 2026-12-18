// Build step 6, part 2 (docs/plans/time-clock-part2.md, T-7, T-12 to T-15, T-30, T-33): the routes of the own phone,
// the statuses, the live reads and the reception phone's "Status setzen". Each route with its refusals and its control;
// the same id twice at once is one press or one status (X-19). The rules themselves are tested in core
// (`time-presence.test.ts`); here the routes, their shapes and their codes. Every call runs at the real moment.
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
} from '@elisapart/core/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { POST as passwordSignIn } from '../app/api/v1/auth/password/route';
import { GET as liveBoard } from '../app/api/v1/admin/time/live/route';
import { POST as endStatusFor } from '../app/api/v1/admin/time/status/[id]/end/route';
import { PUT as setStatusFor } from '../app/api/v1/admin/time/status/[id]/route';
import { POST as kioskPress } from '../app/api/v1/kiosk/actions/[clientEventId]/route';
import { POST as registerPhone } from '../app/api/v1/kiosk/devices/[id]/route';
import { POST as identify } from '../app/api/v1/kiosk/identify/route';
import { POST as kioskStatus } from '../app/api/v1/kiosk/status/[id]/route';
import { POST as ownPress } from '../app/api/v1/time/actions/[clientEventId]/route';
import { GET as colleagues } from '../app/api/v1/time/colleagues/route';
import { GET as me } from '../app/api/v1/time/me/route';
import { POST as endStatus } from '../app/api/v1/time/status/[id]/end/route';
import { PUT as setStatus } from '../app/api/v1/time/status/[id]/route';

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

let unit = '';
let otherUnit = '';
let directorEmail = '';
let lauraCookie = '';
let jonasCookie = '';
let laura = { employeeId: '', pin: '' };
let phoneCookie = '';
let besprechung = '';
let adminId = '';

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
const errorOf = async (response: Response) => {
  const error = ((await response.clone().json()) as { error?: { code?: string; details?: { field: string; code: string }[] } }).error;
  const detail = error?.details?.[0];
  return detail && error?.code === 'VALIDATION_ERROR' ? `${error.code}:${detail.field}.${detail.code}` : error?.code;
};
const dataOf = async <T>(response: Response) => ((await response.json()) as { data: T }).data;
const inAnHour = () => new Date(Date.now() + 3_600_000).toISOString();

/** A person of the hotel with an account (signed in) and a PIN. */
async function person(firstName: string, unitDepartmentId: string): Promise<{ employeeId: string; pin: string; cookie: string }> {
  const account = await createUserWithPassword(PASSWORD);
  await assignRole(account.id, 'EMP', unit);
  const sa = await buildAuthContext(adminId);
  const employee = await createEmployee(sa, newId(), {
    employeeNumber: `TR-${Date.now().toString(36)}-${firstName}`,
    firstName,
    lastName: 'Zeitlich',
    email: `${firstName.toLowerCase()}-${newId()}@example.test`,
    phone: '+49 331 555 7191',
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

/** Types the PIN on the reception phone; answers the ticket. */
async function ticketOf(pin: string): Promise<string> {
  const response = await identify(request('POST', '/api/v1/kiosk/identify', { pin }, phoneCookie), none);
  expect(response.status).toBe(200);
  return (await dataOf<{ ticket: string }>(response)).ticket;
}
async function atReception(pin: string, action: 'WORK_START' | 'WORK_END') {
  const id = newId();
  const response = await kioskPress(
    request('POST', `/api/v1/kiosk/actions/${id}`, { ticket: await ticketOf(pin), action }, phoneCookie),
    params({ clientEventId: id }),
  );
  expect(response.status).toBe(200);
}

const press = (cookie: string, body: Record<string, unknown>, id = newId()) =>
  ownPress(request('POST', `/api/v1/time/actions/${id}`, body, cookie), params({ clientEventId: id }));
const putStatus = (cookie: string, body: Record<string, unknown>, id = newId()) =>
  setStatus(request('PUT', `/api/v1/time/status/${id}`, body, cookie), params({ id }));
const putStatusFor = (cookie: string, body: Record<string, unknown>, id = newId()) =>
  setStatusFor(request('PUT', `/api/v1/admin/time/status/${id}`, body, cookie), params({ id }));

beforeAll(async () => {
  unit = await createUnit('QTA');
  otherUnit = await createUnit('QTB');
  const admin = await createUserWithPassword(PASSWORD);
  await assignRole(admin.id, 'SA');
  adminId = admin.id;
  const director = await createUserWithPassword(PASSWORD);
  await assignRole(director.id, 'LA', unit);
  directorEmail = director.email;
  clearGrantCache();
  await moduleLive(unit, ['roster', 'time'], admin.id);
  await moduleLive(otherUnit, ['roster', 'time'], admin.id);
  const sa = await buildAuthContext(admin.id);
  const department = await createDepartment(sa, newId(), {
    code: `TR${Date.now().toString(36).slice(-4)}`.toUpperCase(),
    name: 'Rezeption',
  });
  const unitDepartmentId = (await setUnitDepartment(sa, unit, department.id, true)).inUnit?.unitDepartmentId as string;
  const l = await person('Laura', unitDepartmentId);
  laura = { employeeId: l.employeeId, pin: l.pin };
  lauraCookie = l.cookie;
  jonasCookie = (await person('Jonas', unitDepartmentId)).cookie;
  const phoneId = newId();
  const registered = await registerPhone(
    request(
      'POST',
      `/api/v1/kiosk/devices/${phoneId}`,
      { unitId: unit, name: 'Rezeption', idleReturnSeconds: 20, displayLocale: 'de' },
      await signedIn(directorEmail),
    ),
    params({ id: phoneId }),
  );
  expect(registered.status).toBe(201);
  phoneCookie = cookiesOf(registered).find((c) => c.startsWith('ep_kiosk=')) ?? '';
  besprechung = (
    await system((tx) => tx.masterValue.findFirstOrThrow({ where: { listKey: 'presence-status', code: 'besprechung', unitId: null } }))
  ).id;
});
afterAll(async () => {
  await stopSenderBoss();
  await disconnectDb();
});

describe('T-7, T-12: the own phone', () => {
  it('GET /time/me shows the session; a pause twice at once is one; work end and home office without the right are refused', async () => {
    const before = await me(request('GET', '/api/v1/time/me', undefined, lauraCookie), none);
    expect(before.status).toBe(200);
    // EMP-04 (slice 2c-1): an employee may set their own status, so "Status setzen" shows.
    expect(await dataOf<{ sessions: unknown[] }>(before)).toMatchObject({ sessions: [], mayStatus: true });
    // Not in service: a pause is refused with what is true now.
    const early = await press(lauraCookie, { unitId: unit, action: 'PAUSE_START' });
    expect(early.status).toBe(409);
    expect(await errorOf(early)).toBe('NOT_IN_SERVICE');

    await atReception(laura.pin, 'WORK_START');
    const view = await dataOf<{ sessions: { unitId: string; status: string; where: string; deviceName: string }[] }>(
      await me(request('GET', '/api/v1/time/me', undefined, lauraCookie), none),
    );
    expect(view.sessions).toEqual([
      expect.objectContaining({ unitId: unit, status: 'IN_SERVICE', where: 'RECEPTION', deviceName: 'Rezeption' }),
    ]);

    const id = newId();
    const body = { unitId: unit, action: 'PAUSE_START' };
    const both = await bothAtOnce(
      laura.employeeId,
      () => press(lauraCookie, body, id),
      () => press(lauraCookie, body, id),
    );
    expect(both.map((r) => r.status)).toEqual([200, 200]);
    const [a, b] = await Promise.all(both.map((r) => dataOf<{ state: string }>(r)));
    expect(a).toEqual(b);
    expect(a?.state).toBe('PAUSE');
    expect(await system((tx) => tx.clockEvent.count({ where: { clientEventId: id } }))).toBe(1);
    expect(await system((tx) => tx.clockEvent.findFirst({ where: { clientEventId: id }, select: { source: true } }))).toEqual({
      source: 'OWN_PHONE',
    });
    expect((await press(lauraCookie, { unitId: unit, action: 'PAUSE_END' })).status).toBe(200);

    const end = await press(lauraCookie, { unitId: unit, action: 'WORK_END' });
    expect(end.status).toBe(422);
    expect(await errorOf(end)).toBe('CLOCK_IN_REQUIRES_RECEPTION_DEVICE');
    const home = await press(lauraCookie, { unitId: unit, action: 'HOME_OFFICE_START' });
    expect(home.status).toBe(403);
    expect(await errorOf(home)).toBe('HOME_OFFICE_NOT_AUTHORISED');
    // Another hotel answers like a record that is not hers (R-19); an id the page did not make, a button that does not
    // exist and no session are refused plainly.
    expect((await press(lauraCookie, { unitId: otherUnit, action: 'PAUSE_START' })).status).toBe(404);
    expect(
      (await ownPress(request('POST', '/api/v1/time/actions/kein', body, lauraCookie), params({ clientEventId: 'kein' }))).status,
    ).toBe(400);
    expect((await press(lauraCookie, { unitId: unit, action: 'COFFEE' })).status).toBe(400);
    expect((await press('', body)).status).toBe(401);
    // The phone's key opens no session route.
    expect((await press(phoneCookie, body)).status).toBe(401);
  });
});

describe('T-13, T-14, T-15, T-30: statuses and the live reads', () => {
  it("a status twice at once is one; its fields are checked; a colleague sees Laura but not the note; the director's board", async () => {
    const id = newId();
    const body = { unitId: unit, kind: 'OUT_OF_HOUSE', note: 'Arzt', expectedReturnAt: inAnHour() };
    const both = await bothAtOnce(
      laura.employeeId,
      () => putStatus(lauraCookie, body, id),
      () => putStatus(lauraCookie, body, id),
    );
    expect(both.map((r) => r.status)).toEqual([200, 200]);
    const entry = await dataOf<Record<string, unknown>>(both[0] as Response);
    expect(entry).toMatchObject({
      id,
      kind: 'OUT_OF_HOUSE',
      note: 'Arzt',
      visibility: 'LEADERSHIP_ONLY',
      setVia: 'EMPLOYEE',
      endedAt: null,
    });
    expect(await system((tx) => tx.presenceStatusEntry.count({ where: { id } }))).toBe(1);

    const refused = async (response: Promise<Response>) => {
      const r = await response;
      return `${r.status} ${await errorOf(r)}`;
    };
    expect(await refused(putStatus(lauraCookie, { ...body, note: 'x'.repeat(201) }))).toBe('400 VALIDATION_ERROR:note.length');
    expect(await refused(putStatus(lauraCookie, { ...body, expectedReturnAt: new Date(Date.now() - 60_000).toISOString() }))).toBe(
      '400 VALIDATION_ERROR:expectedReturnAt.after_now',
    );
    expect(await refused(putStatus(lauraCookie, { ...body, kind: 'SICK' }))).toMatch(/^400 VALIDATION_ERROR/);
    expect(await refused(putStatus(jonasCookie, body))).toBe('409 NOT_IN_SERVICE');
    expect(await refused(putStatus(lauraCookie, body, 'kein'))).toMatch(/^400/);

    // EMP-08: Jonas sees Laura out of house, not the note; the director sees it.
    const asJonas = await colleagues(request('GET', `/api/v1/time/colleagues?unitId=${unit}`, undefined, jonasCookie), none);
    expect(asJonas.status).toBe(200);
    const listed = await dataOf<{ rows: { employeeId: string; status: string; noteHidden: boolean }[] }>(asJonas);
    expect(listed.rows.find((r) => r.employeeId === laura.employeeId)).toMatchObject({ status: 'OUT_OF_HOUSE', noteHidden: true });
    expect(JSON.stringify(listed)).not.toContain('Arzt');
    const director = await signedIn(directorEmail);
    const asDirector = await dataOf<{ rows: { employeeId: string; note: string | null }[] }>(
      await colleagues(request('GET', `/api/v1/time/colleagues?unitId=${unit}`, undefined, director), none),
    );
    expect(asDirector.rows.find((r) => r.employeeId === laura.employeeId)).toMatchObject({ note: 'Arzt' });
    expect(await refused(colleagues(request('GET', `/api/v1/time/colleagues?unitId=${otherUnit}`, undefined, jonasCookie), none))).toBe(
      '403 UNIT_OUT_OF_SCOPE',
    );
    expect((await colleagues(request('GET', '/api/v1/time/colleagues?unitId=kein', undefined, jonasCookie), none)).status).toBe(400);

    // ADM-07: the board for the director; not for an employee.
    expect(await refused(liveBoard(request('GET', `/api/v1/admin/time/live?unitId=${unit}`, undefined, jonasCookie), none))).toBe(
      '403 PERMISSION_DENIED',
    );
    const board = await liveBoard(request('GET', `/api/v1/admin/time/live?unitId=${unit}`, undefined, director), none);
    expect(board.status).toBe(200);
    const rows = await dataOf<{ rows: { employeeId: string; state: string; note: string | null }[]; counts: { OUT_OF_HOUSE: number } }>(
      board,
    );
    expect(rows.rows.find((r) => r.employeeId === laura.employeeId)).toMatchObject({ state: 'OUT_OF_HOUSE', note: 'Arzt' });
    expect(rows.counts.OUT_OF_HOUSE).toBe(1);

    // Ending: not Jonas's to end (not found); Laura ends it; twice answers it as it is.
    const end = (cookie: string) => endStatus(request('POST', `/api/v1/time/status/${id}/end`, {}, cookie), params({ id }));
    expect(await refused(end(jonasCookie))).toBe('404 NOT_FOUND');
    const ended = await end(lauraCookie);
    expect(ended.status).toBe(200);
    expect(await dataOf<Record<string, unknown>>(ended)).toMatchObject({ endReason: 'ENDED' });
    expect((await end(lauraCookie)).status).toBe(200);
  });

  it('T-14: the director sets and ends a status for Laura; an employee may do neither', async () => {
    const director = await signedIn(directorEmail);
    const body = { employeeId: laura.employeeId, unitId: unit, kind: 'TEMPORARY', labelValueId: besprechung, endsAt: inAnHour() };
    const denied = await putStatusFor(jonasCookie, body);
    expect(denied.status).toBe(403);
    expect(await errorOf(denied)).toBe('PERMISSION_DENIED');
    const id = newId();
    const set = await putStatusFor(director, body, id);
    expect(set.status).toBe(200);
    expect(await dataOf<Record<string, unknown>>(set)).toMatchObject({ kind: 'TEMPORARY', label: 'Besprechung', setVia: 'ADMIN' });
    const end = (cookie: string) => endStatusFor(request('POST', `/api/v1/admin/time/status/${id}/end`, {}, cookie), params({ id }));
    expect((await end(jonasCookie)).status).toBe(403);
    const ended = await end(director);
    expect(ended.status).toBe(200);
    expect(await dataOf<Record<string, unknown>>(ended)).toMatchObject({ endReason: 'ENDED' });
  });
});

describe('T-33: "Status setzen" on the reception phone', () => {
  it('after the PIN, twice at once is one; a wrong choice and a changed ticket are refused; a session opens no kiosk route', async () => {
    const ticket = await ticketOf(laura.pin);
    const id = newId();
    const body = { ticket, kind: 'TEMPORARY', labelValueId: besprechung, endsInMinutes: 30 };
    const send = (cookie: string, payload: Record<string, unknown>, statusId = id) =>
      kioskStatus(request('POST', `/api/v1/kiosk/status/${statusId}`, payload, cookie), params({ id: statusId }));
    const both = await bothAtOnce(
      laura.employeeId,
      () => send(phoneCookie, body),
      () => send(phoneCookie, body),
    );
    expect(both.map((r) => r.status)).toEqual([200, 200]);
    expect(await dataOf<Record<string, unknown>>(both[0] as Response)).toMatchObject({ id, kind: 'TEMPORARY', setVia: 'KIOSK' });
    expect(await system((tx) => tx.presenceStatusEntry.count({ where: { id } }))).toBe(1);

    const range = await send(phoneCookie, { ticket, kind: 'OUT_OF_HOUSE', returnInMinutes: 0 }, newId());
    expect(range.status).toBe(400);
    expect(await errorOf(range)).toBe('VALIDATION_ERROR:returnIn.range');
    const changed = await send(phoneCookie, { ...body, ticket: `${ticket}x` }, newId());
    expect(changed.status).toBe(401);
    expect(await errorOf(changed)).toBe('KIOSK_TICKET_EXPIRED');
    const signedInOnly = await send(await signedIn(directorEmail), body, newId());
    expect(signedInOnly.status).toBe(401);
    expect(await errorOf(signedInOnly)).toBe('DEVICE_NOT_REGISTERED');

    // Work end at reception ends the status; Laura drops off the colleagues' list.
    await atReception(laura.pin, 'WORK_END');
    expect(await system((tx) => tx.presenceStatusEntry.findUnique({ where: { id }, select: { endReason: true } }))).toEqual({
      endReason: 'WORK_END',
    });
    const listed = await dataOf<{ rows: { employeeId: string }[] }>(
      await colleagues(request('GET', `/api/v1/time/colleagues?unitId=${unit}`, undefined, jonasCookie), none),
    );
    expect(listed.rows.map((r) => r.employeeId)).not.toContain(laura.employeeId);
  });
});
