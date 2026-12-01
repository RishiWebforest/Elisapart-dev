// The routes of slice 2h part 1: errors kept with their reference, System status, the problem reports'
// list, reply and state. Wiring, validation, who may call them. The rules are tested in
// packages/core/tests/error-log.test.ts.
import { captureError, disconnectDb, newId } from '@elisapart/core';
import { stopSenderBoss } from '@elisapart/core/jobs';
import { assignRole, createUnit, createUserWithPassword } from '@elisapart/core/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { POST as passwordSignIn } from '../app/api/v1/auth/password/route';
import { GET as getReference } from '../app/api/v1/errors/reference/route';
import { POST as reply } from '../app/api/v1/problem-reports/[id]/replies/route';
import { GET as getReport, PATCH as patchReport, PUT as putReport } from '../app/api/v1/problem-reports/[id]/route';
import { GET as getReports } from '../app/api/v1/problem-reports/route';
import { POST as complete } from '../app/api/v1/system/errors/[id]/complete/route';
import { GET as getError } from '../app/api/v1/system/errors/[id]/route';
import { GET as getErrors } from '../app/api/v1/system/errors/route';
import { GET as getStatus } from '../app/api/v1/system/status/route';
import { POST as testError } from '../app/api/v1/system/test-error/route';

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
const errorOf = async (response: Response) =>
  ((await response.json()) as { error: { code: string; message: string; details: { field: string; code: string }[] } }).error;

beforeAll(async () => {
  unit = await createUnit('SSR');
  admin = await signedIn('SA');
  director = await signedIn('LA', unit);
  anna = await signedIn('EMP', unit);
});

afterAll(async () => {
  await stopSenderBoss();
  await disconnectDb();
});

describe('a failure is kept and names its reference (ER-1, ER-2)', () => {
  it('a route that fails answers 500 with a short reference; the group is on System status; completed', async () => {
    const failed = await testError(request('POST', '/api/v1/system/test-error', admin.cookie, {}));
    expect(failed.status).toBe(500);
    const error = await errorOf(failed);
    expect(error.code).toBe('INTERNAL_ERROR');
    const reference = error.details.find((detail) => detail.field === 'reference')?.code ?? '';
    expect(reference).toMatch(/^E-[2-9A-HJKMNP-Z]{5}$/);
    expect(error.message).toBe(`Something went wrong. Reference: ${reference}`);
    // A refusal is not an error: nothing is kept for a hotel director's 403.
    expect((await errorOf(await testError(request('POST', '/api/v1/system/test-error', director.cookie, {})))).code).toBe(
      'PERMISSION_DENIED',
    );

    expect((await getStatus(request('GET', '/x', admin.cookie))).status).toBe(200);
    expect((await errorOf(await getStatus(request('GET', '/x', director.cookie)))).code).toBe('PERMISSION_DENIED');
    const list = await data<{ items: { id: string; lastReference: string; version: number; route: string }[] }>(
      await getErrors(request('GET', '/api/v1/system/errors?limit=50', admin.cookie)),
    );
    const group = list.items.find((row) => row.route === '/api/v1/system/test-error');
    expect(group).toBeDefined();
    const detail = await data<{ events: { reference: string }[]; version: number }>(
      await getError(request('GET', '/x', admin.cookie), params({ id: group?.id ?? '' })),
    );
    expect(detail.events.map((event) => event.reference)).toContain(reference);
    const done = await complete(request('POST', '/x', admin.cookie, { version: detail.version }), params({ id: group?.id ?? '' }));
    expect((await data<{ state: string }>(done)).state).toBe('COMPLETED');
  });

  it('a person finds the reference of their own failed page', async () => {
    const digest = `d-${newId()}`;
    // ER-10: the page hook notes the failure for the person whose session the failing request carried.
    const kept = await captureError({ source: 'PAGE', route: '/tasks', error: new Error(`page ${digest}`), digest, userId: anna.id });
    const found = await getReference(request('GET', `/api/v1/errors/reference?digest=${digest}`, anna.cookie));
    expect(await data(found)).toEqual({ reference: kept?.reference });
    expect((await getReference(request('GET', `/api/v1/errors/reference?digest=${digest}`, director.cookie))).status).toBe(404);
    // A failure nobody's session carried is handed to nobody.
    const nobody = `d-${newId()}`;
    await captureError({ source: 'PAGE', route: '/tasks', error: new Error(`page ${nobody}`), digest: nobody });
    expect((await getReference(request('GET', `/api/v1/errors/reference?digest=${nobody}`, anna.cookie))).status).toBe(404);
  });

  it('the page hook notes whose session the failing request carried (ER-10)', async () => {
    const { onRequestError } = await import('../instrumentation');
    const digest = `d-${newId()}`;
    const failure = Object.assign(new Error(`hook ${digest}`), { digest });
    const before = process.env.NEXT_RUNTIME;
    process.env.NEXT_RUNTIME = 'nodejs';
    try {
      await onRequestError(
        failure,
        { path: '/tasks', method: 'GET', headers: { cookie: `other=1; ${anna.cookie}` } },
        { routerKind: 'App Router', routePath: '/(app)/tasks/page', routeType: 'render' },
      );
    } finally {
      if (before === undefined) Reflect.deleteProperty(process.env, 'NEXT_RUNTIME');
      else process.env.NEXT_RUNTIME = before;
    }
    const found = await getReference(request('GET', `/api/v1/errors/reference?digest=${digest}`, anna.cookie));
    expect(found.status).toBe(200);
    expect((await getReference(request('GET', `/api/v1/errors/reference?digest=${digest}`, director.cookie))).status).toBe(404);
  });
});

describe('problem reports for system administration (PB-1 to PB-4)', () => {
  it('listed, opened, replied, forwarded, completed; refused for the reporter and a hotel director', async () => {
    const id = newId();
    await putReport(
      request('PUT', '/x', anna.cookie, {
        area: 'Aufgaben',
        page: '/tasks',
        occurredAt: new Date().toISOString(),
        description: 'Die Liste bleibt leer.',
      }),
      params({ id }),
    );
    expect((await errorOf(await getReports(request('GET', '/api/v1/problem-reports', director.cookie)))).code).toBe('PERMISSION_DENIED');
    expect((await errorOf(await getReport(request('GET', '/x', anna.cookie), params({ id })))).code).toBe('PERMISSION_DENIED');
    const list = await data<{ items: { id: string }[] }>(
      await getReports(request('GET', '/api/v1/problem-reports?state=OPEN&limit=50', admin.cookie)),
    );
    expect(list.items.map((row) => row.id)).toContain(id);
    const empty = await reply(request('POST', '/x', admin.cookie, { id: newId(), text: ' ' }), params({ id }));
    expect((await errorOf(empty)).code).toBe('VALIDATION_ERROR');
    const answered = await reply(request('POST', '/x', admin.cookie, { id: newId(), text: 'Bitte einmal neu laden.' }), params({ id }));
    expect(answered.status).toBe(201);
    const detail = await data<{ state: string; version: number; replies: number }>(
      await getReport(request('GET', '/x', admin.cookie), params({ id })),
    );
    expect(detail).toMatchObject({ state: 'IN_PROGRESS', replies: 1 });
    const closed = await patchReport(
      request('PATCH', '/x', admin.cookie, { version: detail.version, state: 'COMPLETED', forwardedNote: 'Per E-Mail' }),
      params({ id }),
    );
    expect(await data(closed)).toMatchObject({ state: 'COMPLETED', forwarded: true });
  });
});
