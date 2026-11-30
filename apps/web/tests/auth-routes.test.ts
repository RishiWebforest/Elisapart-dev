// The sign-in routes end to end: cookies, the session modes of the route wrapper, lock and unlock.
import { disconnectDb } from '@elisapart/core';
import { stopSenderBoss } from '@elisapart/core/jobs';
import { assignRole, createUnit, createUserWithPassword, system } from '@elisapart/core/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { POST as logout } from '../app/api/v1/auth/logout/route';
import { POST as passwordSignIn } from '../app/api/v1/auth/password/route';
import { GET as getSession } from '../app/api/v1/auth/session/route';
import { POST as unlock } from '../app/api/v1/auth/unlock/password/route';
import { PUT as putActiveUnit } from '../app/api/v1/session/active-unit/route';

const ORIGIN = 'http://localhost:3000';
const PASSWORD = 'correct horse battery';
let unitA: string;
let unitB: string;

beforeAll(async () => {
  unitA = await createUnit('WAA');
  unitB = await createUnit('WBB');
});
afterAll(async () => {
  await stopSenderBoss();
  await disconnectDb();
});

const request = (method: string, path: string, options: { body?: unknown; cookie?: string } = {}) =>
  new Request(`${ORIGIN}${path}`, {
    method,
    headers: {
      origin: ORIGIN,
      'content-type': 'application/json',
      'user-agent': 'Mozilla/5.0 (Macintosh) Chrome/140.0',
      ...(options.cookie ? { cookie: options.cookie } : {}),
    },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });

/** The cookies a response sets, as a `Cookie` header for the next request. */
const cookiesOf = (response: Response) =>
  response.headers
    .getSetCookie()
    .map((cookie) => cookie.split(';')[0])
    .join('; ');

async function signedIn(role = 'LA', unit = unitA) {
  const user = await createUserWithPassword(PASSWORD);
  await assignRole(user.id, role, unit);
  const response = await passwordSignIn(request('POST', '/api/v1/auth/password', { body: { email: user.email, password: PASSWORD } }));
  return { user, response, cookie: cookiesOf(response) };
}

describe('POST /api/v1/auth/password', () => {
  it('signs in and sets the session, device, language, appearance and text-size cookies, all httpOnly', async () => {
    const { user, response } = await signedIn();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ data: { user: expect.objectContaining({ id: user.id }), restricted: false, next: '/' } });
    const cookies = response.headers.getSetCookie();
    expect(cookies.map((c) => c.split('=')[0])).toEqual(['ep_session', 'ep_device', 'ep_locale', 'ep_theme', 'ep_text']);
    expect(cookies[2]).toMatch(/^ep_locale=de;/);
    // Slice 2g (PR-2): the saved appearance and text size, so the first paint on a new device is right.
    expect(cookies[3]).toMatch(/^ep_theme=system;/);
    expect(cookies[4]).toMatch(/^ep_text=normal;/);
    for (const cookie of cookies) expect(cookie).toMatch(/Path=\/; HttpOnly; SameSite=Lax; Max-Age=\d+/);
  });

  it('answers a wrong password with 422 and no cookie', async () => {
    const user = await createUserWithPassword(PASSWORD);
    const response = await passwordSignIn(request('POST', '/api/v1/auth/password', { body: { email: user.email, password: 'nope' } }));
    expect(response.status).toBe(422);
    expect((await response.json()).error).toMatchObject({
      code: 'INVALID_CREDENTIALS',
      details: [
        { field: 'attemptsLeft', code: '4' },
        { field: 'maxAttempts', code: '5' },
        { field: 'lockMinutes', code: '15' },
      ],
    });
    expect(response.headers.getSetCookie()).toEqual([]);
  });

  it('validates the input', async () => {
    const response = await passwordSignIn(request('POST', '/api/v1/auth/password', { body: { email: 'a@example.test' } }));
    expect(response.status).toBe(400);
    expect((await response.json()).error.details.map((d: { field: string }) => d.field)).toEqual(['body.password']);
  });
});

describe('GET /api/v1/auth/session', () => {
  it('tells the app who is signed in, with their hotels, rights and modules', async () => {
    const { user, cookie } = await signedIn();
    const response = await getSession(request('GET', '/api/v1/auth/session', { cookie }));
    expect(response.status).toBe(200);
    const { data } = await response.json();
    expect(data.user).toMatchObject({ id: user.id, kind: 'INTERNAL', locale: 'de' });
    expect(data.session).toMatchObject({ locked: false, authMethod: 'PASSWORD', lockAfterMinutes: 15, restricted: false });
    expect(data.units).toEqual([{ id: unitA, code: 'WAA', shortName: 'WAA', type: 'HOTEL' }]);
    expect(data.permissions[unitA]).toContain('roster.publish');
    expect(data.permissions[unitA]).not.toContain('hr.salary_view');
    expect(data.permissions.group).toEqual([]);
  });

  it('without a cookie: 401, and a stale cookie is cleared', async () => {
    const response = await getSession(request('GET', '/api/v1/auth/session', { cookie: 'ep_session=stale' }));
    expect(response.status).toBe(401);
    expect((await response.json()).error.code).toBe('UNAUTHENTICATED');
    expect(response.headers.getSetCookie()[0]).toMatch(/^ep_session=; .*Max-Age=0/);
  });
});

describe('lock and unlock', () => {
  it('an idle session is locked: 423 on normal routes, the lock screen sees only the name, the password unlocks', async () => {
    const { user, cookie } = await signedIn();
    await system((tx) =>
      tx.session.updateMany({ where: { userId: user.id }, data: { lastActivityAt: new Date(Date.now() - 20 * 60_000) } }),
    );

    const blocked = await putActiveUnit(request('PUT', '/api/v1/session/active-unit', { cookie, body: { unitId: unitA } }));
    expect(blocked.status).toBe(423);
    expect((await blocked.json()).error.code).toBe('SESSION_LOCKED');

    const lockScreen = await getSession(request('GET', '/api/v1/auth/session', { cookie }));
    expect((await lockScreen.json()).data).toEqual({
      user: { displayName: expect.any(String), firstName: 'Test' },
      session: { locked: true, lockedAt: expect.any(String), lockAfterMinutes: 15, hasPasskey: false },
    });

    const wrong = await unlock(request('POST', '/api/v1/auth/unlock/password', { cookie, body: { password: 'nope' } }));
    expect(wrong.status).toBe(422);
    expect((await wrong.json()).error.details).toEqual([expect.objectContaining({ field: 'attemptsLeft', code: '2' })]);

    const right = await unlock(request('POST', '/api/v1/auth/unlock/password', { cookie, body: { password: PASSWORD } }));
    expect(await right.json()).toEqual({ data: { ok: true } });
    expect((await putActiveUnit(request('PUT', '/api/v1/session/active-unit', { cookie, body: { unitId: unitA } }))).status).toBe(200);
  });
});

describe('PUT /api/v1/session/active-unit', () => {
  it('switches to a hotel in the person’s area and refuses any other', async () => {
    const { cookie } = await signedIn();
    const own = await putActiveUnit(request('PUT', '/api/v1/session/active-unit', { cookie, body: { unitId: unitA } }));
    expect((await own.json()).data.session.activeUnitId).toBe(unitA);
    const other = await putActiveUnit(request('PUT', '/api/v1/session/active-unit', { cookie, body: { unitId: unitB } }));
    expect(other.status).toBe(403);
    expect((await other.json()).error.code).toBe('UNIT_OUT_OF_SCOPE');
    const all = await putActiveUnit(request('PUT', '/api/v1/session/active-unit', { cookie, body: { unitId: null } }));
    expect(all.status).toBe(403);
  });

  it('is closed to a session that may only set up its security', async () => {
    const user = await createUserWithPassword(PASSWORD, { kind: 'PAYROLL_OFFICE', passkeyRequired: true });
    await assignRole(user.id, 'PO', unitA);
    const signIn = await passwordSignIn(request('POST', '/api/v1/auth/password', { body: { email: user.email, password: PASSWORD } }));
    expect((await signIn.json()).data).toMatchObject({ restricted: true, next: '/account/security' });
    const response = await putActiveUnit(
      request('PUT', '/api/v1/session/active-unit', { cookie: cookiesOf(signIn), body: { unitId: unitA } }),
    );
    expect(response.status).toBe(403);
    expect((await response.json()).error.code).toBe('PASSKEY_REQUIRED');
  });
});

describe('POST /api/v1/auth/logout', () => {
  it('ends the session and clears the cookie; a second call is fine', async () => {
    const { cookie } = await signedIn();
    const first = await logout(request('POST', '/api/v1/auth/logout', { cookie }));
    expect(first.status).toBe(204);
    expect(first.headers.getSetCookie()[0]).toMatch(/^ep_session=; .*Max-Age=0/);
    expect((await logout(request('POST', '/api/v1/auth/logout', { cookie }))).status).toBe(204);
    expect((await getSession(request('GET', '/api/v1/auth/session', { cookie }))).status).toBe(401);
  });
});

describe('passkey routes', () => {
  it('sign in with a passkey, then register a second one from the account page', async () => {
    const { createPasskey, createUser, VirtualAuthenticator } = await import('@elisapart/core/testing');
    const { POST: options } = await import('../app/api/v1/auth/passkey/options/route');
    const { POST: verify } = await import('../app/api/v1/auth/passkey/verify/route');
    const { POST: registerOptions } = await import('../app/api/v1/account/passkeys/options/route');
    const { POST: register } = await import('../app/api/v1/account/passkeys/route');

    const userId = await createUser();
    await assignRole(userId, 'EMP', unitA);
    const phone = await createPasskey(userId, 'iPhone');

    const started = (await (await options(request('POST', '/api/v1/auth/passkey/options', { body: {} }))).json()).data;
    const signIn = await verify(
      request('POST', '/api/v1/auth/passkey/verify', { body: { challengeId: started.challengeId, response: phone.get(started.options) } }),
    );
    expect(signIn.status).toBe(200);
    const cookie = cookiesOf(signIn);
    const session = (await (await getSession(request('GET', '/api/v1/auth/session', { cookie }))).json()).data;
    expect(session).toMatchObject({ user: { id: userId }, session: { authMethod: 'PASSKEY' } });

    const laptop = new VirtualAuthenticator();
    const registration = (await (await registerOptions(request('POST', '/api/v1/account/passkeys/options', { cookie, body: {} }))).json())
      .data;
    const created = await register(
      request('POST', '/api/v1/account/passkeys', {
        cookie,
        body: { challengeId: registration.challengeId, response: laptop.create(registration.options), name: 'MacBook' },
      }),
    );
    expect(created.status).toBe(201);
    expect((await created.json()).data).toEqual({ id: expect.any(String), name: 'MacBook' });
  });

  it('rejects a malformed passkey message before it reaches the verification', async () => {
    const { POST: verify } = await import('../app/api/v1/auth/passkey/verify/route');
    const response = await verify(
      request('POST', '/api/v1/auth/passkey/verify', { body: { challengeId: 'nope', response: { id: 'a b' } } }),
    );
    expect(response.status).toBe(400);
    expect((await response.json()).error.code).toBe('VALIDATION_ERROR');
  });
});

describe('PATCH /api/v1/account/preferences', () => {
  it('changing the language or the appearance sets its cookie', async () => {
    const { PATCH } = await import('../app/api/v1/account/preferences/route');
    const { cookie } = await signedIn();
    const response = await PATCH(request('PATCH', '/api/v1/account/preferences', { cookie, body: { locale: 'en' } }));
    expect((await response.json()).data.locale).toBe('en');
    expect(response.headers.getSetCookie()).toEqual([expect.stringMatching(/^ep_locale=en;/)]);
    const theme = await PATCH(request('PATCH', '/api/v1/account/preferences', { cookie, body: { theme: 'DARK' } }));
    expect(theme.headers.getSetCookie()).toEqual([expect.stringMatching(/^ep_theme=dark;/)]);
    const both = await PATCH(request('PATCH', '/api/v1/account/preferences', { cookie, body: { locale: 'de', theme: 'SYSTEM' } }));
    expect(both.headers.getSetCookie()).toEqual([expect.stringMatching(/^ep_locale=de;/), expect.stringMatching(/^ep_theme=system;/)]);
  });
});
