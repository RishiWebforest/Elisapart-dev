// Review of the route wrapper and the settings route: basic behaviour and the findings of the static
// review (P4, P5, P8). A test marked `it.fails` shows a known defect.
import { AppError, disconnectDb, isUuidV7 } from '@elisapart/core';
import { stopSenderBoss } from '@elisapart/core/jobs';
import { assignRole, createUnit, createUserWithPassword, system } from '@elisapart/core/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { GET as unknownGet, POST as unknownPost } from '../app/api/v1/[...path]/route';
import { PUT as putSetting } from '../app/api/v1/admin/settings/[key]/route';
import { POST as passwordSignIn } from '../app/api/v1/auth/password/route';
import { GET as getSession } from '../app/api/v1/auth/session/route';
import { bodyLimit, route } from '../server/route';

const ORIGIN = 'http://localhost:3000';
const PASSWORD = 'correct horse battery';
let unitA: string;
let unitB: string;
let admin: string;
let director: string;

type Json = { data?: unknown; error?: { code: string; message: string; details: { field: string; code: string; message: string }[] } };

const request = (method: string, path: string, options: { body?: unknown; raw?: string; cookie?: string; origin?: string | null } = {}) =>
  new Request(`${ORIGIN}${path}`, {
    method,
    headers: {
      ...(options.origin === null ? {} : { origin: options.origin ?? ORIGIN }),
      'content-type': 'application/json',
      ...(options.cookie ? { cookie: options.cookie } : {}),
    },
    body: options.raw ?? (options.body === undefined ? undefined : JSON.stringify(options.body)),
  });

const cookiesOf = (response: Response) =>
  response.headers
    .getSetCookie()
    .map((c) => c.split(';')[0])
    .join('; ');

async function signIn(email: string) {
  const response = await passwordSignIn(request('POST', '/api/v1/auth/password', { body: { email, password: PASSWORD } }));
  expect(response.status).toBe(200);
  return cookiesOf(response);
}

async function cookieFor(role: string, unit?: string) {
  const user = await createUserWithPassword(PASSWORD);
  await assignRole(user.id, role, unit);
  return { id: user.id, cookie: await signIn(user.email) };
}

const params = <T extends Record<string, string>>(value: T) => ({ params: Promise.resolve(value) });
const json = async (response: Response) => (await response.json()) as Json;

beforeAll(async () => {
  unitA = await createUnit('YXA');
  unitB = await createUnit('YXB');
  admin = (await cookieFor('SA')).cookie;
  director = (await cookieFor('LA', unitA)).cookie;
});
afterAll(async () => {
  await stopSenderBoss();
  await disconnectDb();
});

describe('route wrapper', () => {
  const create = route(
    {
      auth: 'public',
      body: z.object({ name: z.string().min(1), items: z.array(z.object({ qty: z.number().int() })).optional() }),
      query: z.object({ page: z.coerce.number().int().min(1).optional() }),
    },
    async ({ body, query, requestId }) => ({ data: { name: body.name, page: query.page ?? null, requestId }, status: 201 }),
  );

  it('happy path: parsed input, data envelope, request id header, no caching', async () => {
    const response = await create(request('POST', '/api/v1/things?page=3', { body: { name: 'a' } }));
    expect(response.status).toBe(201);
    const requestId = response.headers.get('x-request-id');
    expect(isUuidV7(requestId ?? '')).toBe(true);
    expect(await response.json()).toEqual({ data: { name: 'a', page: 3, requestId } });
    expect(response.headers.get('cache-control')).toBe('no-store');
  });

  it('a write without Origin, with a foreign Origin, or with Origin "null" is 403 ORIGIN_MISMATCH; a read from anywhere is fine', async () => {
    for (const origin of [null, 'https://evil.example', 'null', 'http://localhost:3001', `${ORIGIN}.evil.example`]) {
      const response = await create(request('POST', '/api/v1/things', { body: { name: 'a' }, origin }));
      expect(response.status).toBe(403);
      expect((await json(response)).error).toEqual({ code: 'ORIGIN_MISMATCH', message: expect.any(String), details: [] });
    }
    const read = route({ auth: 'public' }, async () => ({ data: 'ok' }));
    expect((await read(request('GET', '/api/v1/x', { origin: 'https://evil.example' }))).status).toBe(200);
  });

  it('a body that is not JSON is 400 VALIDATION_ERROR with field "body"', async () => {
    const response = await create(request('POST', '/api/v1/things', { raw: '{"name":' }));
    expect(response.status).toBe(400);
    expect((await json(response)).error).toEqual({
      code: 'VALIDATION_ERROR',
      message: expect.any(String),
      details: [{ field: 'body', code: 'invalid_json', message: expect.any(String) }],
    });
  });

  it('validation details name each field with its prefix: body., query., params.', async () => {
    const show = route(
      { auth: 'public', params: z.object({ id: z.uuid() }), query: z.object({ page: z.coerce.number().int().min(1) }) },
      async () => ({ data: null }),
    );
    const bad = await show(request('GET', '/api/v1/x/nope?page=0'), params({ id: 'nope' }));
    expect((await json(bad)).error?.details.map((d) => d.field)).toEqual(['params.id']);
    const badQuery = await show(request('GET', '/api/v1/x/id?page=0'), params({ id: '0195f0c0-0000-7000-8000-000000000001' }));
    expect((await json(badQuery)).error?.details.map((d) => d.field)).toEqual(['query.page']);
    const badBody = await create(request('POST', '/api/v1/things', { body: { name: '', items: [{ qty: 1.5 }] } }));
    expect((await json(badBody)).error?.details.map((d) => d.field).sort()).toEqual(['body.items.0.qty', 'body.name']);
    const missing = await create(request('POST', '/api/v1/things'));
    expect((await json(missing)).error?.details.map((d) => d.field)).toEqual(['body']);
  });

  it('an unknown /api/v1 path is 404 NOT_FOUND in the API format, for reads and writes', async () => {
    for (const response of [
      await unknownGet(request('GET', '/api/v1/does/not/exist')),
      await unknownPost(request('POST', '/api/v1/does/not/exist', { body: {} })),
    ]) {
      expect(response.status).toBe(404);
      expect(response.headers.get('content-type')).toMatch(/application\/json/);
      expect(await response.json()).toEqual({ error: { code: 'NOT_FOUND', message: expect.any(String), details: [] } });
    }
  });

  it('an AppError keeps its status, code and details', async () => {
    const refuse = route({ auth: 'public' }, async () => {
      throw new AppError('SOMETHING_CONFLICTS', 409, 'Conflict.', [{ field: 'x', code: 'y', message: 'z' }]);
    });
    const response = await refuse(request('GET', '/api/v1/x'));
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({
      error: { code: 'SOMETHING_CONFLICTS', message: 'Conflict.', details: [{ field: 'x', code: 'y', message: 'z' }] },
    });
  });

  it('anything that is not an AppError is 500 INTERNAL_ERROR with only its short reference (slice 2h, ER-2)', async () => {
    const crash = route({ auth: 'public' }, async () => {
      throw Object.assign(new TypeError('cannot read secret_column of undefined'), { code: 'P2002', meta: { table: 'users' } });
    });
    const response = await crash(request('GET', '/api/v1/x'));
    expect(response.status).toBe(500);
    const body = (await response.json()) as {
      error: { code: string; message: string; details: { field: string; code: string; message: string }[] };
    };
    const reference = body.error.details[0]?.code ?? '';
    // The failure was kept: a short reference a person can quote, in place of the long request id.
    expect(reference).toMatch(/^E-[2-9A-HJKMNP-Z]{5}$/);
    expect(body).toEqual({
      error: {
        code: 'INTERNAL_ERROR',
        message: `Something went wrong. Reference: ${reference}`,
        details: [{ field: 'reference', code: reference, message: reference }],
      },
    });
    // Nothing of the error itself reaches the answer.
    expect(JSON.stringify(body)).not.toContain('secret_column');
    expect(response.headers.get('x-request-id')).toBeTruthy();
  });
});

describe('route wrapper: auth modes', () => {
  const full = route({ auth: 'session' }, async ({ session, ctx }) => ({
    data: { userId: session.userId, ctxUser: ctx.principal.userId },
  }));
  const restricted = route({ auth: 'session-restricted' }, async ({ session }) => ({ data: { userId: session.userId } }));
  const any = route({ auth: 'session-any' }, async ({ session }) => ({ data: { userId: session.userId, locked: session.locked } }));
  const call = (handler: typeof any, cookie?: string) => handler(request('GET', '/api/v1/x', cookie ? { cookie } : {}));
  const codes = async (cookie?: string) =>
    Promise.all(
      [full, restricted, any].map(async (handler) => {
        const response = await call(handler as typeof any, cookie);
        return response.status === 200 ? 200 : `${response.status} ${(await json(response)).error?.code}`;
      }),
    );

  it('a normal session passes every mode; the full mode gets the rights context', async () => {
    const { id, cookie } = await cookieFor('LA', unitA);
    expect(await codes(cookie)).toEqual([200, 200, 200]);
    expect((await json(await call(full as typeof any, cookie))).data).toEqual({ userId: id, ctxUser: id });
  });

  it('no session, or an unknown token, is 401 UNAUTHENTICATED in every mode and clears the cookie', async () => {
    expect(await codes()).toEqual(['401 UNAUTHENTICATED', '401 UNAUTHENTICATED', '401 UNAUTHENTICATED']);
    expect(await codes('ep_session=not-a-session')).toEqual(['401 UNAUTHENTICATED', '401 UNAUTHENTICATED', '401 UNAUTHENTICATED']);
    expect((await call(full as typeof any, 'ep_session=x')).headers.getSetCookie()[0]).toMatch(/^ep_session=; .*Max-Age=0/);
  });

  it('a locked session is 423 SESSION_LOCKED except in session-any', async () => {
    const { id, cookie } = await cookieFor('LA', unitA);
    await system((tx) => tx.session.updateMany({ where: { userId: id }, data: { lastActivityAt: new Date(Date.now() - 20 * 60_000) } }));
    expect(await codes(cookie)).toEqual(['423 SESSION_LOCKED', '423 SESSION_LOCKED', 200]);
  });

  it('a restricted session (passkey required, signed in by password) is 403 PASSKEY_REQUIRED in the full mode only', async () => {
    const user = await createUserWithPassword(PASSWORD, { kind: 'PAYROLL_OFFICE', passkeyRequired: true });
    await assignRole(user.id, 'PO', unitA);
    const cookie = await signIn(user.email);
    expect(await codes(cookie)).toEqual(['403 PASSKEY_REQUIRED', 200, 200]);
  });

  it('P5: a malformed percent-encoded session cookie is 401, not 500', async () => {
    const response = await getSession(request('GET', '/api/v1/auth/session', { cookie: 'ep_session=%E0%A4%A' }));
    expect(response.status).toBe(401);
    expect((await json(response)).error?.code).toBe('UNAUTHENTICATED');
  });

  it('P5: the same on a full-session route', async () => {
    expect((await call(full as typeof any, 'ep_session=%E0%A4%A')).status).toBe(401);
  });

  it('a malformed cookie of another name next to a valid session does not matter', async () => {
    const { cookie } = await cookieFor('LA', unitA);
    expect((await call(full as typeof any, `other=%ZZ; ${cookie}`)).status).toBe(200);
  });
});

describe('the body size limit from the configuration (review 02, F-09)', () => {
  it('falls back to the default unless the value is a positive number', () => {
    const fallback = bodyLimit(undefined);
    expect(fallback).toBe(262_144);
    for (const value of ['', '   ', 'abc', '0', '-5', 'NaN', 'Infinity']) expect(bodyLimit(value), JSON.stringify(value)).toBe(fallback);
    expect(bodyLimit('1000')).toBe(1000);
    expect(bodyLimit('2048.7')).toBe(2048);
  });
});

describe('request body size', () => {
  const big = 'x'.repeat(4 * 1024 * 1024);

  it('P4: a sign-in with a body of a few MB is refused for its size (413), not read and then rejected by schema', async () => {
    const response = await passwordSignIn(request('POST', '/api/v1/auth/password', { raw: JSON.stringify({ email: big, password: 'x' }) }));
    expect(response.status).toBe(413);
  });

  it('P4: a write route whose schema has no length limit does not hand a few-MB body to its handler', async () => {
    let reached = 0;
    const note = route({ auth: 'public', body: z.object({ note: z.string() }) }, async ({ body }) => {
      reached = body.note.length;
      return { data: null };
    });
    const response = await note(request('POST', '/api/v1/notes', { raw: JSON.stringify({ note: big }) }));
    expect(reached).toBe(0);
    expect(response.status).toBe(413);
  });
});

describe('PUT /api/v1/admin/settings/:key', () => {
  const put = (key: string, body: unknown, cookie: string) =>
    putSetting(request('PUT', `/api/v1/admin/settings/${key}`, { cookie, body }), params({ key }));

  it('accepts the boundaries of a definition and refuses values outside it or of the wrong type', async () => {
    const key = 'admin.rights.expiredVisibleDays'; // 0…365
    expect((await json(await put(key, { value: 0 }, admin))).data).toEqual({ key, unitId: null, value: 0 });
    expect((await json(await put(key, { value: 365 }, admin))).data).toEqual({ key, unitId: null, value: 365 });
    for (const value of [-1, 366, 1.5, '30', null, true]) {
      const response = await put(key, { value }, admin);
      expect(response.status).toBe(400);
      expect((await json(response)).error?.code).toBe('VALIDATION_ERROR');
    }
  });

  it('P8: a refused setting value names its field body.value, like every other validation error', async () => {
    const response = await put('auth.session.lockAfterMinutes', { value: 0 }, admin);
    expect(response.status).toBe(400);
    expect((await json(response)).error?.details.map((d) => d.field)).toEqual(['body.value']);
  });

  it('a malformed key is 400 on params.key; an unknown key is 404', async () => {
    const malformed = await put('A', { value: 1 }, admin);
    expect(malformed.status).toBe(400);
    expect((await json(malformed)).error?.details.map((d) => d.field)).toEqual(['params.key']);
    const unknown = await put('review.does.not.exist', { value: 1 }, admin);
    expect(unknown.status).toBe(404);
    expect((await json(unknown)).error?.code).toBe('NOT_FOUND');
  });

  it('a CENTRAL_ONLY key cannot get a hotel value (422 SETTING_POLICY_VIOLATION)', async () => {
    const response = await put('auth.session.lockAfterMinutes', { unitId: unitA, value: 10 }, admin);
    expect(response.status).toBe(422);
    expect((await json(response)).error?.code).toBe('SETTING_POLICY_VIOLATION');
  });

  it("a hotel director cannot change another hotel's value, and that value stays", async () => {
    const key = 'absence.colleagueDisplay';
    expect((await put(key, { unitId: unitB, value: 'ABSENT' }, admin)).status).toBe(200);
    const response = await put(key, { unitId: unitB, value: 'SICK' }, director);
    expect([403, 404]).toContain(response.status);
    const rows = await system((tx) => tx.setting.findMany({ where: { key, unitId: unitB }, select: { value: true } }));
    expect(rows.map((r) => r.value)).toEqual(['ABSENT']);
  });

  it('without a session the route is 401, and a write from another origin is 403', async () => {
    expect((await put('absence.colleagueDisplay', { unitId: unitA, value: 'SICK' }, '')).status).toBe(401);
    const foreign = await putSetting(
      request('PUT', '/api/v1/admin/settings/absence.colleagueDisplay', {
        cookie: director,
        origin: 'https://evil.example',
        body: { unitId: unitA, value: 'SICK' },
      }),
      params({ key: 'absence.colleagueDisplay' }),
    );
    expect(foreign.status).toBe(403);
  });
});
