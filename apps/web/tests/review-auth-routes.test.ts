// Review of the auth routes (20 Nov 2026): input validation on every auth route, the session modes of
// the route wrapper (locked, restricted), step-up through a route and session administration (SA-07).
import { AUTH_SETTINGS, authTx, disconnectDb, getSetting, newId } from '@elisapart/core';
import { stopSenderBoss } from '@elisapart/core/jobs';
import { assignRole, createPasskey, createUnit, createUserWithPassword, system } from '@elisapart/core/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { POST as changePassword } from '../app/api/v1/account/password/route';
import { POST as registerPasskey } from '../app/api/v1/account/passkeys/route';
import { DELETE as removePasskey } from '../app/api/v1/account/passkeys/[id]/route';
import { GET as accountSecurity } from '../app/api/v1/account/security/route';
import { GET as securityEvents } from '../app/api/v1/admin/security-events/route';
import { POST as adminEndSession } from '../app/api/v1/admin/sessions/[id]/end/route';
import { POST as adminEndAll } from '../app/api/v1/admin/users/[id]/sessions/end-all/route';
import { GET as userSessions } from '../app/api/v1/admin/users/[id]/sessions/route';
import { POST as checkToken } from '../app/api/v1/auth/account-tokens/check/route';
import { POST as invitationComplete } from '../app/api/v1/auth/invitation/complete/route';
import { POST as invitationPasskeyOptions } from '../app/api/v1/auth/invitation/passkey/options/route';
import { POST as invitationPasskeyVerify } from '../app/api/v1/auth/invitation/passkey/verify/route';
import { POST as logout } from '../app/api/v1/auth/logout/route';
import { POST as passkeyVerify } from '../app/api/v1/auth/passkey/verify/route';
import { POST as resetComplete } from '../app/api/v1/auth/password-reset/complete/route';
import { POST as resetRequest } from '../app/api/v1/auth/password-reset/request/route';
import { POST as passwordSignIn } from '../app/api/v1/auth/password/route';
import { GET as getSession } from '../app/api/v1/auth/session/route';
import { POST as stepUpPassword } from '../app/api/v1/auth/step-up/password/route';
import { POST as unlockPasskeyVerify } from '../app/api/v1/auth/unlock/passkey/verify/route';
import { POST as unlockPassword } from '../app/api/v1/auth/unlock/password/route';

const ORIGIN = 'http://localhost:3000';
const PASSWORD = 'correct horse battery';
let unitA: string;
let unitB: string;

beforeAll(async () => {
  unitA = await createUnit('YWA');
  unitB = await createUnit('YWB');
});
afterAll(async () => {
  await stopSenderBoss();
  await disconnectDb();
});

type Handler = (request: Request, context?: { params?: Promise<Record<string, string>> }) => Promise<Response>;

const request = (method: string, path: string, options: { body?: unknown; cookie?: string; rawBody?: string } = {}) =>
  new Request(`${ORIGIN}${path}`, {
    method,
    headers: {
      origin: ORIGIN,
      'content-type': 'application/json',
      'user-agent': 'Mozilla/5.0 (Macintosh) Chrome/140.0',
      ...(options.cookie ? { cookie: options.cookie } : {}),
    },
    body: options.rawBody ?? (options.body === undefined ? undefined : JSON.stringify(options.body)),
  });

const call = (handler: Handler, method: string, path: string, options: { body?: unknown; cookie?: string; id?: string } = {}) =>
  handler(request(method, path, options), options.id ? { params: Promise.resolve({ id: options.id }) } : undefined);

const cookiesOf = (response: Response) =>
  response.headers
    .getSetCookie()
    .map((cookie) => cookie.split(';')[0])
    .join('; ');

async function signedIn(
  role: string | null = 'EMP',
  unit: string | null = null,
  overrides: Parameters<typeof createUserWithPassword>[1] = {},
) {
  const user = await createUserWithPassword(PASSWORD, overrides);
  if (role) await assignRole(user.id, role, role === 'SA' ? undefined : (unit ?? unitA));
  const response = await passwordSignIn(request('POST', '/api/v1/auth/password', { body: { email: user.email, password: PASSWORD } }));
  expect(response.status).toBe(200);
  const sessionId = (await system((tx) => tx.session.findFirstOrThrow({ where: { userId: user.id }, orderBy: { startedAt: 'desc' } }))).id;
  return { user, cookie: cookiesOf(response), sessionId };
}

async function lock(userId: string) {
  const lockMinutes = await authTx((tx) => getSetting(tx, AUTH_SETTINGS.sessionLockAfterMinutes));
  await system((tx) =>
    tx.session.updateMany({ where: { userId }, data: { lastActivityAt: new Date(Date.now() - (lockMinutes + 1) * 60_000) } }),
  );
}

async function errorOf(response: Response) {
  const body = (await response.json()) as { error: { code: string; details: { field: string; code: string }[] } };
  return { status: response.status, code: body.error.code, fields: body.error.details.map((d) => d.field), details: body.error.details };
}

const long = (n: number) => 'x'.repeat(n);
const goodToken = 'A'.repeat(43);

describe('input validation on every auth route: 400 with body.* fields', () => {
  const publicCases: [string, Handler, string, unknown, string[]][] = [
    ['sign-in, empty', passwordSignIn, '/api/v1/auth/password', { email: '', password: '' }, ['body.email', 'body.password']],
    [
      'sign-in, too long',
      passwordSignIn,
      '/api/v1/auth/password',
      { email: `${long(320)}@x.test`, password: long(1025) },
      ['body.email', 'body.password'],
    ],
    ['reset request, empty', resetRequest, '/api/v1/auth/password-reset/request', { email: '' }, ['body.email']],
    ['reset request, too long', resetRequest, '/api/v1/auth/password-reset/request', { email: long(321) }, ['body.email']],
    [
      'reset complete, empty',
      resetComplete,
      '/api/v1/auth/password-reset/complete',
      { token: '', password: '' },
      ['body.token', 'body.password', 'body.passwordRepeat'],
    ],
    [
      'reset complete, too long',
      resetComplete,
      '/api/v1/auth/password-reset/complete',
      { token: long(101), password: long(1025), passwordRepeat: long(1025) },
      ['body.token', 'body.password', 'body.passwordRepeat'],
    ],
    [
      'invitation complete, empty',
      invitationComplete,
      '/api/v1/auth/invitation/complete',
      { token: '', password: '' },
      ['body.token', 'body.password', 'body.passwordRepeat'],
    ],
    [
      'invitation complete, too long',
      invitationComplete,
      '/api/v1/auth/invitation/complete',
      { token: long(101), password: long(1025), passwordRepeat: long(1025) },
      ['body.token', 'body.password', 'body.passwordRepeat'],
    ],
    ['link check, empty', checkToken, '/api/v1/auth/account-tokens/check', { token: '' }, ['body.token']],
    ['link check, too long', checkToken, '/api/v1/auth/account-tokens/check', { token: long(101) }, ['body.token']],
    [
      'invitation passkey options, empty',
      invitationPasskeyOptions,
      '/api/v1/auth/invitation/passkey/options',
      { token: '' },
      ['body.token'],
    ],
    [
      'invitation passkey verify, empty',
      invitationPasskeyVerify,
      '/api/v1/auth/invitation/passkey/verify',
      { token: '', challengeId: '', name: '' },
      ['body.token', 'body.challengeId', 'body.response', 'body.name'],
    ],
    [
      'invitation passkey verify, name too long',
      invitationPasskeyVerify,
      '/api/v1/auth/invitation/passkey/verify',
      { token: goodToken, challengeId: newId(), response: {}, name: long(61) },
      ['body.name'],
    ],
    ['passkey sign-in, empty', passkeyVerify, '/api/v1/auth/passkey/verify', {}, ['body.challengeId', 'body.response']],
  ];

  it.each(publicCases)('%s', async (_name, handler, path, body, fields) => {
    const error = await errorOf(await call(handler, 'POST', path, { body }));
    expect(error).toMatchObject({ status: 400, code: 'VALIDATION_ERROR' });
    for (const field of fields) expect(error.fields.some((f) => f === field || f.startsWith(`${field}.`))).toBe(true);
    expect(error.fields.every((f) => f === 'body' || f.startsWith('body.'))).toBe(true);
  });

  it('no body at all and a body that is not JSON', async () => {
    expect(await errorOf(await call(passwordSignIn, 'POST', '/api/v1/auth/password'))).toMatchObject({ status: 400, fields: ['body'] });
    const broken = await passwordSignIn(request('POST', '/api/v1/auth/password', { rawBody: '{"email":' }));
    expect(await errorOf(broken)).toMatchObject({ status: 400, code: 'VALIDATION_ERROR', fields: ['body'] });
  });

  it('the session routes: unlock, step-up, change password, register passkey', async () => {
    const { cookie } = await signedIn();
    const cases: [Handler, string, unknown, string[]][] = [
      [unlockPassword, '/api/v1/auth/unlock/password', { password: '' }, ['body.password']],
      [unlockPassword, '/api/v1/auth/unlock/password', { password: long(1025) }, ['body.password']],
      [unlockPasskeyVerify, '/api/v1/auth/unlock/passkey/verify', {}, ['body.challengeId', 'body.response']],
      [stepUpPassword, '/api/v1/auth/step-up/password', { password: '' }, ['body.password']],
      [stepUpPassword, '/api/v1/auth/step-up/password', { password: long(1025) }, ['body.password']],
      [changePassword, '/api/v1/account/password', { password: '' }, ['body.password', 'body.passwordRepeat']],
      [
        changePassword,
        '/api/v1/account/password',
        { currentPassword: long(1025), password: long(1025), passwordRepeat: long(1025) },
        ['body.currentPassword', 'body.password', 'body.passwordRepeat'],
      ],
      [registerPasskey, '/api/v1/account/passkeys', { challengeId: newId(), response: {}, name: long(61) }, ['body.name']],
    ];
    for (const [handler, path, body, fields] of cases) {
      const error = await errorOf(await call(handler, 'POST', path, { body, cookie }));
      expect(error, path).toMatchObject({ status: 400, code: 'VALIDATION_ERROR' });
      for (const field of fields)
        expect(
          error.fields.some((f) => f === field || f.startsWith(`${field}.`)),
          `${path} ${field}`,
        ).toBe(true);
    }
  });

  it('an empty password on sign-in is not counted as a failed attempt', async () => {
    const user = await createUserWithPassword(PASSWORD);
    await call(passwordSignIn, 'POST', '/api/v1/auth/password', { body: { email: user.email, password: '' } });
    expect(await system((tx) => tx.securityEvent.count({ where: { emailAttempted: user.email } }))).toBe(0);
  });
});

describe('the session modes of the route wrapper', () => {
  it('a locked session: 423 on a normal route and on a security route, allowed on the lock screen and sign-out', async () => {
    const { user, cookie, sessionId } = await signedIn('LA');
    await lock(user.id);
    const normal = await call(userSessions, 'GET', `/api/v1/admin/users/${user.id}/sessions`, { cookie, id: user.id });
    expect(await errorOf(normal)).toMatchObject({ status: 423, code: 'SESSION_LOCKED' });
    const restricted = await call(accountSecurity, 'GET', '/api/v1/account/security', { cookie });
    expect(await errorOf(restricted)).toMatchObject({ status: 423, code: 'SESSION_LOCKED' });

    const lockScreen = await call(getSession, 'GET', '/api/v1/auth/session', { cookie });
    expect(lockScreen.status).toBe(200);
    expect((await lockScreen.json()).data.session.locked).toBe(true);
    expect((await call(logout, 'POST', '/api/v1/auth/logout', { cookie })).status).toBe(204);
    expect((await system((tx) => tx.session.findUniqueOrThrow({ where: { id: sessionId } }))).endReason).toBe('LOGOUT');
    expect((await call(logout, 'POST', '/api/v1/auth/logout', { cookie })).status).toBe(204);
  });

  it('unlock through the route: wrong passwords up to the limit end the session and clear the cookie', async () => {
    const allowed = await authTx((tx) => getSetting(tx, AUTH_SETTINGS.unlockMaxFailedAttempts));
    const { user, cookie } = await signedIn();
    await lock(user.id);
    for (let attempt = 1; attempt < allowed; attempt += 1) {
      const wrong = await call(unlockPassword, 'POST', '/api/v1/auth/unlock/password', { cookie, body: { password: 'nope' } });
      expect(await errorOf(wrong)).toMatchObject({ status: 422, details: [expect.objectContaining({ code: String(allowed - attempt) })] });
    }
    const last = await call(unlockPassword, 'POST', '/api/v1/auth/unlock/password', { cookie, body: { password: 'nope' } });
    expect(last.status).toBe(401);
    expect(last.headers.getSetCookie()[0]).toMatch(/^ep_session=; .*Max-Age=0/);
    expect((await errorOf(last)).code).toBe('UNLOCK_ATTEMPTS_EXHAUSTED');
    const after = await call(unlockPassword, 'POST', '/api/v1/auth/unlock/password', { cookie, body: { password: PASSWORD } });
    expect(after.status).toBe(401);
  });

  it('a restricted session: 403 PASSKEY_REQUIRED on a normal route, the security page works', async () => {
    const { user, cookie } = await signedIn('PO', unitA, { kind: 'PAYROLL_OFFICE', passkeyRequired: true });
    const normal = await call(securityEvents, 'GET', '/api/v1/admin/security-events', { cookie });
    expect(await errorOf(normal)).toMatchObject({ status: 403, code: 'PASSKEY_REQUIRED' });
    const sessions = await call(userSessions, 'GET', `/api/v1/admin/users/${user.id}/sessions`, { cookie, id: user.id });
    expect(await errorOf(sessions)).toMatchObject({ status: 403, code: 'PASSKEY_REQUIRED' });
    expect((await call(accountSecurity, 'GET', '/api/v1/account/security', { cookie })).status).toBe(200);
  });

  it('removing a passkey through the route needs a recent check', async () => {
    const validMinutes = await authTx((tx) => getSetting(tx, AUTH_SETTINGS.stepUpValidMinutes));
    const { user, cookie } = await signedIn();
    await createPasskey(user.id, 'Phone');
    const passkeyId = (await system((tx) => tx.passkeyCredential.findFirstOrThrow({ where: { userId: user.id } }))).id;
    await system((tx) =>
      tx.session.updateMany({ where: { userId: user.id }, data: { stepUpAt: new Date(Date.now() - (validMinutes * 60 + 1) * 1000) } }),
    );
    const stale = await call(removePasskey, 'DELETE', `/api/v1/account/passkeys/${passkeyId}`, { cookie, id: passkeyId });
    expect(await errorOf(stale)).toMatchObject({ status: 403, code: 'STEP_UP_REQUIRED' });
    const check = await call(stepUpPassword, 'POST', '/api/v1/auth/step-up/password', { cookie, body: { password: PASSWORD } });
    expect(check.status).toBe(200);
    expect((await call(removePasskey, 'DELETE', `/api/v1/account/passkeys/${passkeyId}`, { cookie, id: passkeyId })).status).toBe(204);
  });
});

describe('session administration routes (SA-07)', () => {
  it('an employee without the right: 403', async () => {
    const employee = await signedIn('EMP');
    const colleague = await signedIn('EMP');
    const view = await call(userSessions, 'GET', '/x', { cookie: employee.cookie, id: colleague.user.id });
    expect(await errorOf(view)).toMatchObject({ status: 403, code: 'PERMISSION_DENIED' });
    const end = await call(adminEndSession, 'POST', '/x', { cookie: employee.cookie, id: colleague.sessionId });
    expect(await errorOf(end)).toMatchObject({ status: 403 });
    expect((await call(securityEvents, 'GET', '/api/v1/admin/security-events', { cookie: employee.cookie })).status).toBe(403);
  });

  it('hotel A’s director: a hotel-B-only account and a Super Admin are "not found", for reading and ending', async () => {
    const director = await signedIn('LA', unitA);
    const otherHotel = await signedIn('EMP', unitB);
    const superAdmin = await signedIn('SA');
    for (const hidden of [otherHotel, superAdmin]) {
      const view = await call(userSessions, 'GET', '/x', { cookie: director.cookie, id: hidden.user.id });
      expect(await errorOf(view)).toMatchObject({ status: 404, code: 'NOT_FOUND' });
      const end = await call(adminEndSession, 'POST', '/x', { cookie: director.cookie, id: hidden.sessionId });
      expect(await errorOf(end)).toMatchObject({ status: 404, code: 'NOT_FOUND' });
      const all = await call(adminEndAll, 'POST', '/x', { cookie: director.cookie, id: hidden.user.id });
      expect(await errorOf(all)).toMatchObject({ status: 404, code: 'NOT_FOUND' });
      expect(await system((tx) => tx.session.count({ where: { userId: hidden.user.id, endedAt: null } }))).toBe(1);
    }
  });

  it('ending: an already ended session answers the same, an unknown one is "not found", a bad id is 400', async () => {
    const director = await signedIn('LA', unitA);
    const employee = await signedIn('EMP', unitA);
    expect((await call(adminEndSession, 'POST', '/x', { cookie: director.cookie, id: employee.sessionId })).status).toBe(204);
    expect((await call(adminEndSession, 'POST', '/x', { cookie: director.cookie, id: employee.sessionId })).status).toBe(204);
    const audits = await system((tx) => tx.auditEntry.count({ where: { entityId: employee.user.id, actorUserId: director.user.id } }));
    expect(audits).toBe(1);
    expect(await errorOf(await call(adminEndSession, 'POST', '/x', { cookie: director.cookie, id: newId() }))).toMatchObject({
      status: 404,
    });
    expect(await errorOf(await call(adminEndSession, 'POST', '/x', { cookie: director.cookie, id: 'not-a-uuid' }))).toMatchObject({
      status: 400,
      fields: ['params.id'],
    });
  });

  it('the security log through the route: cursor pages without gaps or repeats; bad query values are 400', async () => {
    const director = await signedIn('LA', unitA);
    const employee = await signedIn('EMP', unitA);
    for (let i = 0; i < 3; i += 1)
      await passwordSignIn(request('POST', '/api/v1/auth/password', { body: { email: employee.user.email, password: 'nope' } }));
    const base = `/api/v1/admin/security-events?userId=${employee.user.id}`;
    const all = await (await call(securityEvents, 'GET', `${base}&limit=200`, { cookie: director.cookie })).json();
    const ids: string[] = [];
    let cursor: string | null = null;
    for (let page = 0; page < 50; page += 1) {
      const response = await call(securityEvents, 'GET', `${base}&limit=2${cursor ? `&cursor=${cursor}` : ''}`, {
        cookie: director.cookie,
      });
      const body = (await response.json()) as { data: { id: string }[]; meta: { nextCursor: string | null } };
      ids.push(...body.data.map((e) => e.id));
      cursor = body.meta.nextCursor;
      if (!cursor) break;
    }
    expect(ids).toEqual(all.data.map((e: { id: string }) => e.id));
    for (const query of ['limit=0', 'limit=201', 'userId=nope', 'suspicious=yes', `cursor=${long(201)}`]) {
      const bad = await call(securityEvents, 'GET', `/api/v1/admin/security-events?${query}`, { cookie: director.cookie });
      const error = await errorOf(bad);
      expect(error, query).toMatchObject({ status: 400, code: 'VALIDATION_ERROR' });
      expect(
        error.fields.every((f) => f.startsWith('query.')),
        query,
      ).toBe(true);
    }
  });
});
