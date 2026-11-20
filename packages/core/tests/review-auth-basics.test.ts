// Review of the auth module (20 Nov 2026): basic behaviour and exact boundaries that the existing
// suites do not pin down. Every limit is read from the settings; time moves with `now`.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildAuthContext, disconnectDb, newId } from '../src';
import { accountSecurity, changePassword, endOtherSessions } from '../src/modules/auth/account.service';
import { listSecurityEvents } from '../src/modules/auth/admin-sessions.service';
import {
  passkeyReauthOptions,
  passkeyRegistrationOptions,
  passkeySignInOptions,
  reauthenticateWithPasskey,
  registerPasskey,
  signInWithPasskey,
} from '../src/modules/auth/passkey.service';
import { reauthenticateWithPassword, signInWithPassword } from '../src/modules/auth/password.service';
import { authenticateSession, authTx, requireStepUp } from '../src/modules/auth/session.service';
import {
  checkAccountToken,
  completeInvitationWithPassword,
  completePasswordReset,
  invitationPasskeyOptions,
  issueAccountToken,
  requestPasswordReset,
} from '../src/modules/auth/tokens.service';
import { stopSenderBoss } from '../src/platform/jobs';
import { sentMail } from '../src/platform/mail/transport';
import { AUTH_SETTINGS } from '../src/platform/settings/catalogue';
import { getSetting } from '../src/platform/settings/settings.service';
import { assignRole, createPasskey, createUnit, createUser, createUserWithPassword, system, VirtualAuthenticator } from './helpers';

let unit: string;
beforeAll(async () => {
  unit = await createUnit('YBC');
});
afterAll(async () => {
  await stopSenderBoss();
  await disconnectDb();
});
beforeEach(() => {
  sentMail.length = 0;
});

const client = { ip: '203.0.113.80', userAgent: 'Mozilla/5.0 (Macintosh) Chrome/140.0' };
const PASSWORD = 'correct horse battery';
const NEW = 'a brand new passphrase';
const SECOND = 1000;
const MINUTE = 60 * SECOND;
const at = (from: Date, ms: number) => new Date(from.getTime() + ms);
const setting = <T>(definition: Parameters<typeof getSetting<T>>[1]) => authTx((tx) => getSetting(tx, definition));
const signIn = (email: string, password = PASSWORD, now?: Date) => signInWithPassword({ email, password, client, now });
const failure = (promise: Promise<unknown>) =>
  promise.then(
    () => null,
    (e: unknown) => e as { code: string; status: number; message: string; details: unknown[] },
  );
const openSessions = (userId: string) => system((tx) => tx.session.count({ where: { userId, endedAt: null } }));
const failedEvents = (email: string) => system((tx) => tx.securityEvent.count({ where: { type: 'LOGIN_FAILED', emailAttempted: email } }));

describe('password sign-in', () => {
  it('happy path: a session that authenticates, a success event, no failure counted', async () => {
    const user = await createUserWithPassword(PASSWORD);
    const result = await signIn(user.email);
    expect(result.user.id).toBe(user.id);
    expect(result.restricted).toBe(false);
    const state = await authenticateSession(result.sessionToken);
    expect(state).toMatchObject({ userId: user.id, locked: false, authMethod: 'PASSWORD' });
    const events = await system((tx) => tx.securityEvent.findMany({ where: { userId: user.id }, select: { type: true } }));
    expect(events.map((e) => e.type)).toContain('LOGIN_SUCCEEDED');
    expect(await failedEvents(user.email)).toBe(0);
  });

  it('a wrong password and an unknown address answer the same and count the same, attempt by attempt', async () => {
    const allowed = await setting(AUTH_SETTINGS.loginMaxFailedAttempts);
    const user = await createUserWithPassword(PASSWORD);
    const unknown = `nobody-${newId()}@example.test`;
    const now = new Date();
    for (let attempt = 1; attempt < allowed; attempt += 1) {
      const known = await failure(signIn(user.email, 'nope', now));
      const stranger = await failure(signIn(unknown, 'nope', now));
      expect(known).toMatchObject({ code: 'INVALID_CREDENTIALS', status: 422 });
      expect(stranger).toEqual(known);
      expect(known?.details).toEqual(
        expect.arrayContaining([expect.objectContaining({ field: 'attemptsLeft', code: String(allowed - attempt) })]),
      );
    }
    expect(await failedEvents(user.email)).toBe(allowed - 1);
    expect(await failedEvents(unknown)).toBe(allowed - 1);
    const lockedKnown = await failure(signIn(user.email, 'nope', now));
    const lockedStranger = await failure(signIn(unknown, 'nope', now));
    expect(lockedKnown).toMatchObject({ code: 'LOGIN_TEMPORARILY_LOCKED', status: 429 });
    expect(lockedStranger).toEqual(lockedKnown);
  });

  it('the block ends exactly after the lock minutes: one second before blocked, at and after allowed', async () => {
    const allowed = await setting(AUTH_SETTINGS.loginMaxFailedAttempts);
    const lockMinutes = await setting(AUTH_SETTINGS.loginTempLockMinutes);
    const user = await createUserWithPassword(PASSWORD);
    const start = new Date();
    for (let attempt = 1; attempt <= allowed; attempt += 1) await failure(signIn(user.email, 'nope', start));

    const end = at(start, lockMinutes * MINUTE);
    const before = await failure(signIn(user.email, PASSWORD, at(end, -SECOND)));
    expect(before).toMatchObject({
      code: 'LOGIN_TEMPORARILY_LOCKED',
      details: expect.arrayContaining([expect.objectContaining({ field: 'retryAfter', code: '1' })]),
    });
    // Attempts during the block are not counted.
    expect(await failedEvents(user.email)).toBe(allowed);
    expect((await signIn(user.email, PASSWORD, end)).user.id).toBe(user.id);
    expect((await signIn(user.email, PASSWORD, at(end, SECOND))).user.id).toBe(user.id);
  });

  it('a deactivated account with the right password: ACCOUNT_DEACTIVATED and no session', async () => {
    const user = await createUserWithPassword(PASSWORD);
    await system((tx) =>
      tx.user.update({ where: { id: user.id }, data: { status: 'DEACTIVATED', deactivatedAt: new Date(), deactivationReason: 'OTHER' } }),
    );
    expect(await failure(signIn(user.email))).toMatchObject({ code: 'ACCOUNT_DEACTIVATED', status: 403 });
    expect(await openSessions(user.id)).toBe(0);
    expect(await failedEvents(user.email)).toBe(0);
  });

  it('an invited account cannot sign in: without a password like an unknown address, with one refused', async () => {
    const withoutPassword = await createUser();
    const email = (await system((tx) => tx.user.update({ where: { id: withoutPassword }, data: { status: 'INVITED' } }))).email;
    const unknown = `nobody-${newId()}@example.test`;
    expect(await failure(signIn(email, 'anything'))).toEqual(await failure(signIn(unknown, 'anything')));

    const withPassword = await createUserWithPassword(PASSWORD);
    await system((tx) => tx.user.update({ where: { id: withPassword.id }, data: { status: 'INVITED' } }));
    expect(await failure(signIn(withPassword.email))).toMatchObject({ status: 403 });
    expect(await openSessions(withPassword.id)).toBe(0);
  });

  it('an account without a password (passkey only) answers like an unknown address and is counted', async () => {
    const userId = await createUser();
    await createPasskey(userId);
    const { email } = await system((tx) => tx.user.findUniqueOrThrow({ where: { id: userId } }));
    const unknown = `nobody-${newId()}@example.test`;
    const passkeyOnly = await failure(signIn(email, 'anything'));
    expect(passkeyOnly).toMatchObject({ code: 'INVALID_CREDENTIALS' });
    expect(passkeyOnly).toEqual(await failure(signIn(unknown, 'anything')));
    expect(await failedEvents(email)).toBe(1);
  });

  it('the address is matched in any case and with surrounding spaces; all spellings count toward one block', async () => {
    const allowed = await setting(AUTH_SETTINGS.loginMaxFailedAttempts);
    const user = await createUserWithPassword(PASSWORD);
    expect((await signIn(`  ${user.email.toUpperCase()}  `)).user.id).toBe(user.id);

    const other = await createUserWithPassword(PASSWORD);
    const spellings = [other.email.toUpperCase(), ` ${other.email} `, `\t${other.email.replace(/^./, (c) => c.toUpperCase())}`];
    const now = new Date();
    for (let attempt = 0; attempt < allowed; attempt += 1)
      await failure(signIn(spellings[attempt % spellings.length] as string, 'nope', now));
    expect(await failure(signIn(other.email, PASSWORD, now))).toMatchObject({ code: 'LOGIN_TEMPORARILY_LOCKED' });
  });
});

describe('a session over time', () => {
  it('locks exactly at the idle minutes: one second before still open, at the limit locked', async () => {
    const lockMinutes = await setting(AUTH_SETTINGS.sessionLockAfterMinutes);
    const start = new Date();
    const { sessionToken } = await signIn((await createUserWithPassword(PASSWORD)).email, PASSWORD, start);
    const limit = at(start, lockMinutes * MINUTE);
    // A background request does not move the activity time, so the same session can be probed again.
    expect((await authenticateSession(sessionToken, { now: at(limit, -SECOND), background: true })).locked).toBe(false);
    expect(await failure(authenticateSession(sessionToken, { now: limit }))).toMatchObject({ code: 'SESSION_LOCKED', status: 423 });
    expect((await authenticateSession(sessionToken, { now: limit, allowLocked: true })).locked).toBe(true);
  });

  it('ends exactly at the absolute expiry', async () => {
    const lifetimeDays = await setting(AUTH_SETTINGS.sessionAbsoluteLifetimeDays);
    const start = new Date();
    const { sessionToken, sessionId } = await signIn((await createUserWithPassword(PASSWORD)).email, PASSWORD, start);
    const expiry = at(start, lifetimeDays * 24 * 60 * MINUTE);
    expect((await authenticateSession(sessionToken, { now: at(expiry, -SECOND), allowLocked: true })).sessionId).toBe(sessionId);
    expect(await failure(authenticateSession(sessionToken, { now: expiry, allowLocked: true }))).toMatchObject({ code: 'UNAUTHENTICATED' });
    expect((await system((tx) => tx.session.findUniqueOrThrow({ where: { id: sessionId } }))).endReason).toBe('EXPIRED');
  });

  it('unlock: wrong passwords up to the limit, then the session ends and the right password no longer helps', async () => {
    const allowed = await setting(AUTH_SETTINGS.unlockMaxFailedAttempts);
    const lockMinutes = await setting(AUTH_SETTINGS.sessionLockAfterMinutes);
    const start = new Date();
    const { sessionToken, sessionId } = await signIn((await createUserWithPassword(PASSWORD)).email, PASSWORD, start);
    const later = at(start, (lockMinutes + 1) * MINUTE);
    const state = await authenticateSession(sessionToken, { now: later, allowLocked: true });
    for (let attempt = 1; attempt < allowed; attempt += 1) {
      expect(await failure(reauthenticateWithPassword(state, 'nope', client, later))).toMatchObject({
        code: 'INVALID_CREDENTIALS',
        details: [expect.objectContaining({ field: 'attemptsLeft', code: String(allowed - attempt) })],
      });
    }
    expect(await failure(reauthenticateWithPassword(state, 'nope', client, later))).toMatchObject({
      code: 'UNLOCK_ATTEMPTS_EXHAUSTED',
      status: 401,
    });
    expect(await failure(authenticateSession(sessionToken, { now: later, allowLocked: true }))).toMatchObject({ code: 'UNAUTHENTICATED' });
    expect((await system((tx) => tx.session.findUniqueOrThrow({ where: { id: sessionId } }))).endReason).toBe('UNLOCK_FAILED');
  });

  it('a right unlock resets the count of wrong attempts', async () => {
    const allowed = await setting(AUTH_SETTINGS.unlockMaxFailedAttempts);
    const lockMinutes = await setting(AUTH_SETTINGS.sessionLockAfterMinutes);
    const start = new Date();
    const { sessionToken } = await signIn((await createUserWithPassword(PASSWORD)).email, PASSWORD, start);
    let now = at(start, (lockMinutes + 1) * MINUTE);
    let state = await authenticateSession(sessionToken, { now, allowLocked: true });
    for (let attempt = 1; attempt < allowed; attempt += 1) await failure(reauthenticateWithPassword(state, 'nope', client, now));
    await reauthenticateWithPassword(state, PASSWORD, client, now);
    now = at(now, (lockMinutes + 1) * MINUTE);
    state = await authenticateSession(sessionToken, { now, allowLocked: true });
    expect(state.locked).toBe(true);
    expect(await failure(reauthenticateWithPassword(state, 'nope', client, now))).toMatchObject({
      details: [expect.objectContaining({ code: String(allowed - 1) })],
    });
  });

  it('the step-up window: open exactly at its end, closed one second later', async () => {
    const validMinutes = await setting(AUTH_SETTINGS.stepUpValidMinutes);
    const start = new Date();
    const { sessionToken } = await signIn((await createUserWithPassword(PASSWORD)).email, PASSWORD, start);
    const state = await authenticateSession(sessionToken, { now: start });
    const end = at(start, validMinutes * MINUTE);
    await authTx((tx) => requireStepUp(tx, state, at(end, -SECOND)));
    await authTx((tx) => requireStepUp(tx, state, end));
    expect(await failure(authTx((tx) => requireStepUp(tx, state, at(end, SECOND))))).toMatchObject({
      code: 'STEP_UP_REQUIRED',
      status: 403,
    });
  });

  it('step-up is required for the critical actions on the security page once the window has passed', async () => {
    const validMinutes = await setting(AUTH_SETTINGS.stepUpValidMinutes);
    const start = new Date();
    const stale = at(start, (validMinutes + 1) * MINUTE);

    // Adding a passkey: the options and the registration itself.
    const user = await createUserWithPassword(PASSWORD);
    const { sessionToken } = await signIn(user.email, PASSWORD, start);
    const fresh = await authenticateSession(sessionToken, { now: start });
    const staleState = await authenticateSession(sessionToken, { now: stale });
    expect(await failure(passkeyRegistrationOptions(staleState, stale))).toMatchObject({ code: 'STEP_UP_REQUIRED' });
    const { challengeId, options } = await passkeyRegistrationOptions(fresh, start);
    const authenticator = new VirtualAuthenticator();
    expect(
      await failure(registerPasskey(staleState, { challengeId, response: authenticator.create(options), name: 'Late' }, client, stale)),
    ).toMatchObject({ code: 'STEP_UP_REQUIRED' });

    // Setting a first password on a passkey-only account.
    const passkeyOnly = await createUser();
    const key = await createPasskey(passkeyOnly);
    const signInOptions = await passkeySignInOptions(start);
    const viaPasskey = await signInWithPasskey({
      challengeId: signInOptions.challengeId,
      response: key.get(signInOptions.options),
      client,
      now: start,
    });
    const passkeyStale = await authenticateSession(viaPasskey.sessionToken, { now: stale, allowLocked: true });
    expect(await failure(changePassword(passkeyStale, { password: NEW, passwordRepeat: NEW }, client, stale))).toMatchObject({
      code: 'STEP_UP_REQUIRED',
    });
  });

  it('a passkey step-up challenge works once', async () => {
    const userId = await createUser();
    const authenticator = await createPasskey(userId);
    const start = new Date();
    const options = await passkeySignInOptions(start);
    const { sessionToken } = await signInWithPasskey({
      challengeId: options.challengeId,
      response: authenticator.get(options.options),
      client,
      now: start,
    });
    const state = await authenticateSession(sessionToken, { now: start });
    const { challengeId, options: reauth } = await passkeyReauthOptions(state, start);
    await reauthenticateWithPasskey(state, { challengeId, response: authenticator.get(reauth) }, client, start);
    expect(
      await failure(reauthenticateWithPasskey(state, { challengeId, response: authenticator.get(reauth) }, client, start)),
    ).toMatchObject({ code: 'CHALLENGE_EXPIRED' });
  });

  it('ending the other sessions keeps the current one', async () => {
    const user = await createUserWithPassword(PASSWORD);
    const current = await signIn(user.email);
    await signIn(user.email);
    await signIn(user.email);
    const state = await authenticateSession(current.sessionToken);
    expect(await endOtherSessions(state, client)).toEqual({ ended: 2 });
    expect((await authenticateSession(current.sessionToken)).sessionId).toBe(current.sessionId);
    expect((await accountSecurity(state)).sessions.map((s) => s.current)).toEqual([true]);
  });
});

describe('e-mailed links', () => {
  const issue = (userId: string, purpose: 'PASSWORD_RESET' | 'INVITATION', now: Date) =>
    authTx((tx) => issueAccountToken(tx, userId, purpose, { now }));
  const invited = async () => {
    const id = await createUser();
    await system((tx) => tx.user.update({ where: { id }, data: { status: 'INVITED' } }));
    return id;
  };

  it('a reset link expires exactly at its validity: one second before good, at the limit invalid', async () => {
    const validity = await setting(AUTH_SETTINGS.passwordResetValidityMinutes);
    const user = await createUserWithPassword(PASSWORD);
    const start = new Date();
    const { secret } = await issue(user.id, 'PASSWORD_RESET', start);
    const end = at(start, validity * MINUTE);
    expect((await checkAccountToken(secret, at(end, -SECOND))).purpose).toBe('PASSWORD_RESET');
    expect(await failure(checkAccountToken(secret, end))).toMatchObject({ code: 'LINK_INVALID_OR_EXPIRED', status: 422 });
    expect(await failure(completePasswordReset({ token: secret, password: NEW, passwordRepeat: NEW, client, now: end }))).toMatchObject({
      code: 'LINK_INVALID_OR_EXPIRED',
    });
  });

  it('an invitation link expires exactly at its validity', async () => {
    const days = await setting(AUTH_SETTINGS.invitationValidityDays);
    const id = await invited();
    const start = new Date();
    const { secret } = await issue(id, 'INVITATION', start);
    const end = at(start, days * 24 * 60 * MINUTE);
    expect((await checkAccountToken(secret, at(end, -SECOND))).purpose).toBe('INVITATION');
    expect(await failure(checkAccountToken(secret, end))).toMatchObject({ code: 'LINK_INVALID_OR_EXPIRED' });
  });

  it('a link used twice, one after the other: the second is refused', async () => {
    const id = await invited();
    const { secret } = await issue(id, 'INVITATION', new Date());
    await completeInvitationWithPassword({ token: secret, password: NEW, passwordRepeat: NEW, client });
    expect(await failure(completeInvitationWithPassword({ token: secret, password: NEW, passwordRepeat: NEW, client }))).toMatchObject({
      code: 'LINK_INVALID_OR_EXPIRED',
    });
  });

  it('a newer invitation replaces the older one', async () => {
    const id = await invited();
    const start = new Date();
    const first = await issue(id, 'INVITATION', start);
    const second = await issue(id, 'INVITATION', at(start, MINUTE));
    expect(
      await failure(completeInvitationWithPassword({ token: first.secret, password: NEW, passwordRepeat: NEW, client })),
    ).toMatchObject({
      code: 'LINK_INVALID_OR_EXPIRED',
    });
    await completeInvitationWithPassword({ token: second.secret, password: NEW, passwordRepeat: NEW, client });
  });

  it('a link works only for its purpose: a reset link on the invitation routes and the reverse', async () => {
    const user = await createUserWithPassword(PASSWORD);
    const reset = await issue(user.id, 'PASSWORD_RESET', new Date());
    expect(
      await failure(completeInvitationWithPassword({ token: reset.secret, password: NEW, passwordRepeat: NEW, client })),
    ).toMatchObject({
      code: 'LINK_INVALID_OR_EXPIRED',
    });
    expect(await failure(invitationPasskeyOptions(reset.secret))).toMatchObject({ code: 'LINK_INVALID_OR_EXPIRED' });

    const id = await invited();
    const invitation = await issue(id, 'INVITATION', new Date());
    expect(await failure(completePasswordReset({ token: invitation.secret, password: NEW, passwordRepeat: NEW, client }))).toMatchObject({
      code: 'LINK_INVALID_OR_EXPIRED',
    });
    // Both links are still good for their own purpose.
    await completePasswordReset({ token: reset.secret, password: NEW, passwordRepeat: NEW, client });
    await completeInvitationWithPassword({ token: invitation.secret, password: NEW, passwordRepeat: NEW, client });
  });

  it('the resend cooldown: one second before refused, exactly at the end allowed; unknown addresses the same', async () => {
    const cooldown = await setting(AUTH_SETTINGS.tokenResendCooldownSeconds);
    const user = await createUserWithPassword(PASSWORD);
    const unknown = `nobody-${newId()}@example.test`;
    const start = new Date();
    const end = at(start, cooldown * SECOND);
    for (const email of [user.email, unknown]) {
      await requestPasswordReset({ email, client, now: start });
      expect(await failure(requestPasswordReset({ email, client, now: at(end, -SECOND) }))).toMatchObject({
        code: 'RESEND_TOO_SOON',
        status: 429,
        details: [expect.objectContaining({ field: 'retryAfter', code: '1' })],
      });
      await requestPasswordReset({ email, client, now: end });
    }
    expect(sentMail).toEqual([]);
  });

  it('a completed reset ends every session of the person and starts one new session', async () => {
    const user = await createUserWithPassword(PASSWORD);
    await signIn(user.email);
    await signIn(user.email);
    const { secret } = await issue(user.id, 'PASSWORD_RESET', new Date());
    const result = await completePasswordReset({ token: secret, password: NEW, passwordRepeat: NEW, client });
    const open = await system((tx) => tx.session.findMany({ where: { userId: user.id, endedAt: null }, select: { id: true } }));
    expect(open.map((s) => s.id)).toEqual([result.sessionId]);
  });
});

describe('session administration (SA-07): the security log', () => {
  it('pages through events with identical times without gaps or repeats', async () => {
    const director = await createUserWithPassword(PASSWORD);
    await assignRole(director.id, 'LA', unit);
    const employee = await createUserWithPassword(PASSWORD);
    await assignRole(employee.id, 'EMP', unit);
    const allowed = await setting(AUTH_SETTINGS.loginMaxFailedAttempts);
    // Many events at one and the same moment: the order must fall back to the id.
    const moment = new Date();
    for (let i = 0; i < allowed - 1; i += 1) await failure(signIn(employee.email, 'nope', moment));
    for (let i = 0; i < 3; i += 1) await signIn(employee.email, PASSWORD, moment);

    const ctx = await buildAuthContext(director.id);
    const everything = await listSecurityEvents(ctx, { userId: employee.id, limit: 200 });
    expect(everything.nextCursor).toBeNull();
    expect(everything.events.length).toBeGreaterThanOrEqual(10);

    for (const limit of [1, 2, 3, 4]) {
      const ids: unknown[] = [];
      let cursor: string | undefined;
      for (let page = 0; page < 100; page += 1) {
        const result = await listSecurityEvents(ctx, { userId: employee.id, limit, cursor });
        expect(result.events.length).toBeLessThanOrEqual(limit);
        ids.push(...result.events.map((e) => e.id));
        if (!result.nextCursor) break;
        cursor = result.nextCursor;
      }
      expect(ids).toEqual(everything.events.map((e) => e.id));
    }
  });
});
