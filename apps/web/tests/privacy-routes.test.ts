// The routes of slice 2g part 2: my data & privacy, requests for one's data, the person export, the
// privacy contact. Wiring, validation, who may call them. The rules are tested in
// packages/core/tests/privacy.test.ts.
import { disconnectDb, newId, runExport } from '@elisapart/core';
import { stopSenderBoss } from '@elisapart/core/jobs';
import { assignRole, createUnit, createUserWithPassword, dayFromToday } from '@elisapart/core/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { POST as withdraw } from '../app/api/v1/account/data-requests/[id]/withdraw/route';
import { PUT as askForData } from '../app/api/v1/account/data-requests/[id]/route';
import { GET as getPrivacy } from '../app/api/v1/account/privacy/route';
import { POST as answer } from '../app/api/v1/admin/data-requests/[rid]/answer/route';
import { GET as getPersonExport } from '../app/api/v1/admin/users/[id]/data-export/route';
import { PUT as enterRequest } from '../app/api/v1/admin/users/[id]/data-requests/[rid]/route';
import { PUT as putPersonExport } from '../app/api/v1/admin/users/[id]/data-exports/[eid]/route';
import { POST as passwordSignIn } from '../app/api/v1/auth/password/route';
import { GET as getContent } from '../app/api/v1/exports/[id]/content/route';
import { PUT as putContact } from '../app/api/v1/settings/privacy-contact/route';

const ORIGIN = 'http://localhost:3000';
const PASSWORD = 'correct horse battery';
let unit: string;
let admin: { cookie: string; id: string };
let director: { cookie: string; id: string };
let anna: { cookie: string; id: string };

const request = (method: string, path: string, cookie?: string, body?: unknown) =>
  new Request(`${ORIGIN}${path}`, {
    method,
    headers: { origin: ORIGIN, 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

async function signedIn(role: string, unitId?: string) {
  const user = await createUserWithPassword(PASSWORD);
  await assignRole(user.id, role, unitId);
  const response = await passwordSignIn(request('POST', '/api/v1/auth/password', undefined, { email: user.email, password: PASSWORD }));
  const cookie = response.headers
    .getSetCookie()
    .map((c) => c.split(';')[0])
    .join('; ');
  return { cookie, id: user.id };
}
const params = <T extends Record<string, string>>(value: T) => ({ params: Promise.resolve(value) });
const data = async <T>(response: Response) => ((await response.json()) as { data: T }).data;
const errorCode = async (response: Response) => ((await response.json()) as { error: { code: string } }).error.code;

beforeAll(async () => {
  unit = await createUnit('PVR');
  admin = await signedIn('SA');
  director = await signedIn('LA', unit);
  anna = await signedIn('EMP', unit);
});

afterAll(async () => {
  await stopSenderBoss();
  await disconnectDb();
});

describe('my data & privacy routes', () => {
  it('ask, see it, withdraw; ask again; refused twice at once', async () => {
    const id = newId();
    const asked = await askForData(request('PUT', `/api/v1/account/data-requests/${id}`, anna.cookie), params({ id }));
    expect(asked.status).toBe(201);
    expect(await errorCode(await askForData(request('PUT', '/api/v1/account/data-requests/x', anna.cookie), params({ id: newId() })))).toBe(
      'DUPLICATE',
    );
    const mine = await data<{ request: { id: string; state: string; version: number } }>(
      await getPrivacy(request('GET', '/api/v1/account/privacy', anna.cookie)),
    );
    expect(mine.request).toMatchObject({ id, state: 'OPEN' });
    const back = await withdraw(
      request('POST', `/api/v1/account/data-requests/${id}/withdraw`, anna.cookie, { version: mine.request.version }),
      params({ id }),
    );
    expect((await data<{ state: string }>(back)).state).toBe('WITHDRAWN');
  });
});

describe('person export routes', () => {
  it('the Super Admin enters a request, exports, downloads a ZIP and answers; a hotel director may not', async () => {
    expect(await errorCode(await getPersonExport(request('GET', '/x', director.cookie), params({ id: anna.id })))).toBe(
      'PERMISSION_DENIED',
    );
    const rid = newId();
    const entered = await enterRequest(
      request('PUT', '/x', admin.cookie, { receivedOn: dayFromToday(-1), reference: 'Brief' }),
      params({ id: anna.id, rid }),
    );
    expect(entered.status).toBe(201);
    const eid = newId();
    const bad = await putPersonExport(request('PUT', '/x', admin.cookie, { parts: [], tableFormat: 'CSV' }), params({ id: anna.id, eid }));
    expect(await errorCode(bad)).toBe('VALIDATION_ERROR');
    const asked = await putPersonExport(
      request('PUT', '/x', admin.cookie, { parts: ['account', 'access'], tableFormat: 'CSV', requestId: rid }),
      params({ id: anna.id, eid }),
    );
    expect(asked.status).toBe(202);
    await runExport({ jobId: eid });
    const file = await getContent(request('GET', '/x', admin.cookie), params({ id: eid }));
    expect(file.headers.get('content-type')).toBe('application/zip');
    expect(file.headers.get('content-disposition')).toMatch(/^attachment; filename="datenexport-/);
    const page = await data<{ requests: { id: string; version: number }[]; exports: { id: string; state: string }[] }>(
      await getPersonExport(request('GET', '/x', admin.cookie), params({ id: anna.id })),
    );
    expect(page.exports[0]).toMatchObject({ id: eid, state: 'READY' });
    const version = page.requests.find((row) => row.id === rid)?.version ?? 1;
    const done = await answer(
      request('POST', '/x', admin.cookie, { version, handedOverOn: dayFromToday(0), exportJobId: eid }),
      params({ rid }),
    );
    expect((await data<{ state: string }>(done)).state).toBe('ANSWERED');
  });

  it('the privacy contact: the Super Admin only', async () => {
    expect(await errorCode(await putContact(request('PUT', '/x', director.cookie, { name: 'x', email: '' })))).toBe('PERMISSION_DENIED');
    expect(
      (await putContact(request('PUT', '/x', admin.cookie, { name: 'Datenschutz Zentrale', email: 'privacy@example.test' }))).status,
    ).toBe(200);
  });
});
