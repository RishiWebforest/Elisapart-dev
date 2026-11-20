// Sessions and password sign-in (foundation plan A-2…A-5, A-7…A-12, A-21, A-22).
import { afterAll, describe, expect, it } from 'vitest';
import { disconnectDb, newId } from '../src';
import { hashSecret } from '../src/modules/auth/crypto';
import { reauthenticateWithPassword, signInWithPassword } from '../src/modules/auth/password.service';
import { authenticateSession, authTx, requireStepUp, signOut } from '../src/modules/auth/session.service';
import { createUserWithPassword, system } from './helpers';

afterAll(disconnectDb);

const client = {
  ip: '203.0.113.9',
  userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1',
};
const PASSWORD = 'correct horse battery';
const minutes = (n: number, from = new Date()) => new Date(from.getTime() + n * 60_000);
const signIn = (email: string, password = PASSWORD, extra: { deviceKey?: string; now?: Date } = {}) =>
  signInWithPassword({ email, password, client, ...extra });
const events = (where: Record<string, unknown>) =>
  system((tx) => tx.securityEvent.findMany({ where, orderBy: [{ occurredAt: 'asc' }, { id: 'asc' }] }));

describe('password sign-in', () => {
  it('starts a session; the database holds only the hash of the cookie value', async () => {
    const user = await createUserWithPassword(PASSWORD);
    const result = await signIn(user.email.toUpperCase());
    expect(result.user).toMatchObject({ id: user.id, kind: 'INTERNAL' });
    expect(result.restricted).toBe(false);
    const session = await system((tx) => tx.session.findUniqueOrThrow({ where: { id: result.sessionId } }));
    expect(Buffer.from(session.tokenHash).equals(Buffer.from(hashSecret(result.sessionToken)))).toBe(true);
    expect(Buffer.from(session.tokenHash).toString('base64url')).not.toBe(result.sessionToken);
    expect(session.authMethod).toBe('PASSWORD');
    expect((await events({ userId: user.id })).map((e) => e.type)).toEqual(['NEW_DEVICE', 'LOGIN_SUCCEEDED']);
  });

  it('recognises the same browser again and names the device', async () => {
    const user = await createUserWithPassword(PASSWORD);
    const first = await signIn(user.email);
    const second = await signIn(user.email, PASSWORD, { deviceKey: first.deviceKey });
    expect(second.deviceKey).toBe(first.deviceKey);
    const devices = await system((tx) => tx.device.findMany({ where: { userId: user.id } }));
    expect(devices.map((d) => d.label)).toEqual(['Safari on iPhone']);
    expect((await events({ userId: user.id, type: 'NEW_DEVICE' })).length).toBe(1);
  });

  it('a wrong address and a wrong password get the same answer, with the attempts left', async () => {
    const user = await createUserWithPassword(PASSWORD);
    const wrongPassword = await signIn(user.email, 'nope').catch((e: unknown) => e);
    const unknown = `nobody-${newId()}@example.test`;
    const wrongAddress = await signIn(unknown, 'nope').catch((e: unknown) => e);
    for (const error of [wrongPassword, wrongAddress]) {
      expect(error).toMatchObject({
        code: 'INVALID_CREDENTIALS',
        status: 422,
        message: 'E-mail address or password is not correct.',
        details: expect.arrayContaining([expect.objectContaining({ field: 'attemptsLeft', code: '4' })]),
      });
    }
    expect((await events({ emailAttempted: unknown })).map((e) => [e.type, e.userId])).toEqual([['LOGIN_FAILED', null]]);
  });

  it('blocks the address after five failures, also for the right password, until the lock is over', async () => {
    const user = await createUserWithPassword(PASSWORD);
    const start = new Date();
    for (let attempt = 1; attempt <= 4; attempt += 1)
      await expect(signIn(user.email, 'nope', { now: start })).rejects.toMatchObject({ code: 'INVALID_CREDENTIALS' });
    await expect(signIn(user.email, 'nope', { now: start })).rejects.toMatchObject({
      code: 'LOGIN_TEMPORARILY_LOCKED',
      status: 429,
      details: expect.arrayContaining([expect.objectContaining({ field: 'retryAfter', code: '900' })]),
    });
    await expect(signIn(user.email, PASSWORD, { now: minutes(5, start) })).rejects.toMatchObject({
      code: 'LOGIN_TEMPORARILY_LOCKED',
      details: expect.arrayContaining([expect.objectContaining({ code: '600' })]),
    });
    const blocked = await signIn(user.email, PASSWORD, { now: minutes(1, start) }).catch(
      (e: { details: { field: string; code: string }[] }) => e.details,
    );
    expect(blocked).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ field: 'lockedUntil', code: minutes(15, start).toISOString() }),
        expect.objectContaining({ field: 'lockMinutes', code: '15' }),
      ]),
    );
    const lock = await events({ userId: user.id, type: 'ACCOUNT_TEMP_LOCKED' });
    expect(lock.map((e) => e.suspicious)).toEqual([true]);
    // Attempts during the lock are not counted, so hammering cannot extend it.
    expect((await events({ userId: user.id, type: 'LOGIN_FAILED' })).length).toBe(5);
    await signIn(user.email, PASSWORD, { now: minutes(16, start) });
  });

  it('an unknown address is blocked the same way, so the block reveals nothing', async () => {
    const unknown = `nobody-${newId()}@example.test`;
    for (let attempt = 1; attempt <= 4; attempt += 1) await signIn(unknown, 'x').catch(() => undefined);
    await expect(signIn(unknown, 'x')).rejects.toMatchObject({ code: 'LOGIN_TEMPORARILY_LOCKED' });
  });

  it('says "not active" only after the correct password', async () => {
    const user = await createUserWithPassword(PASSWORD);
    await system((tx) =>
      tx.user.update({ where: { id: user.id }, data: { status: 'DEACTIVATED', deactivatedAt: new Date(), deactivationReason: 'OTHER' } }),
    );
    await expect(signIn(user.email, 'nope')).rejects.toMatchObject({ code: 'INVALID_CREDENTIALS' });
    await expect(signIn(user.email)).rejects.toMatchObject({ code: 'ACCOUNT_DEACTIVATED', status: 403 });
  });

  it('a support account without an active grant cannot sign in', async () => {
    const user = await createUserWithPassword(PASSWORD, { kind: 'SUPPORT' });
    await expect(signIn(user.email)).rejects.toMatchObject({ code: 'SUPPORT_ACCESS_INACTIVE', status: 403 });
  });

  it('an external account that needs a passkey gets a restricted session: only security setup', async () => {
    const user = await createUserWithPassword(PASSWORD, { kind: 'PAYROLL_OFFICE', passkeyRequired: true });
    const result = await signIn(user.email);
    expect(result.restricted).toBe(true);
    await expect(authenticateSession(result.sessionToken)).rejects.toMatchObject({ code: 'PASSKEY_REQUIRED', status: 403 });
    expect((await authenticateSession(result.sessionToken, { allowRestricted: true })).restricted).toBe(true);
    expect((await events({ userId: user.id, type: 'NEW_DEVICE' })).map((e) => e.suspicious)).toEqual([true]);
  });
});

describe('a session over time', () => {
  it('an unknown or missing cookie is "signed out"', async () => {
    await expect(authenticateSession(null)).rejects.toMatchObject({ code: 'UNAUTHENTICATED', status: 401 });
    await expect(authenticateSession('not-a-session')).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
  });

  it('locks after 15 idle minutes; the lock screen can still read it', async () => {
    const start = new Date();
    const { sessionToken, sessionId } = await signIn((await createUserWithPassword(PASSWORD)).email, PASSWORD, { now: start });
    expect((await authenticateSession(sessionToken, { now: minutes(14, start) })).locked).toBe(false);
    await expect(authenticateSession(sessionToken, { now: minutes(30, start) })).rejects.toMatchObject({
      code: 'SESSION_LOCKED',
      status: 423,
    });
    expect(await authenticateSession(sessionToken, { now: minutes(31, start), allowLocked: true })).toMatchObject({
      locked: true,
      lockAfterMinutes: 15,
    });
    expect((await events({ sessionId, type: 'SESSION_LOCKED' })).length).toBe(1);
  });

  it('background requests do not count as activity', async () => {
    const start = new Date();
    const user = await createUserWithPassword(PASSWORD);
    const polling = await signIn(user.email, PASSWORD, { now: start });
    await authenticateSession(polling.sessionToken, { now: minutes(10, start), background: true });
    await expect(authenticateSession(polling.sessionToken, { now: minutes(16, start) })).rejects.toMatchObject({ code: 'SESSION_LOCKED' });

    const working = await signIn(user.email, PASSWORD, { now: start });
    await authenticateSession(working.sessionToken, { now: minutes(10, start) });
    expect((await authenticateSession(working.sessionToken, { now: minutes(16, start) })).locked).toBe(false);
  });

  it('ends at its absolute expiry whatever the activity', async () => {
    const start = new Date();
    const { sessionToken, sessionId } = await signIn((await createUserWithPassword(PASSWORD)).email, PASSWORD, { now: start });
    await expect(authenticateSession(sessionToken, { now: minutes(30 * 24 * 60 + 1, start) })).rejects.toMatchObject({
      code: 'UNAUTHENTICATED',
    });
    expect((await system((tx) => tx.session.findUniqueOrThrow({ where: { id: sessionId } }))).endReason).toBe('EXPIRED');
  });

  it('sign-out ends the session; signing out again is fine', async () => {
    const { sessionToken } = await signIn((await createUserWithPassword(PASSWORD)).email);
    await signOut(sessionToken, client);
    await signOut(sessionToken, client);
    await signOut(null);
    await expect(authenticateSession(sessionToken)).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
  });

  it('a deactivated account loses its session on the next request', async () => {
    const user = await createUserWithPassword(PASSWORD);
    const { sessionToken } = await signIn(user.email);
    await system((tx) =>
      tx.user.update({
        where: { id: user.id },
        data: { status: 'DEACTIVATED', deactivatedAt: new Date(), deactivationReason: 'IMMEDIATE_BY_ADMIN' },
      }),
    );
    await expect(authenticateSession(sessionToken)).rejects.toMatchObject({ code: 'ACCOUNT_DEACTIVATED', status: 403 });
    await expect(authenticateSession(sessionToken)).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
  });
});

describe('unlock and step-up with the password', () => {
  const lockedSession = async () => {
    const start = new Date();
    const { sessionToken, sessionId } = await signIn((await createUserWithPassword(PASSWORD)).email, PASSWORD, { now: start });
    const at = minutes(20, start);
    return { sessionToken, sessionId, at, state: await authenticateSession(sessionToken, { now: at, allowLocked: true }) };
  };

  it('the right password unlocks', async () => {
    const { sessionToken, sessionId, at, state } = await lockedSession();
    await reauthenticateWithPassword(state, PASSWORD, client, at);
    expect((await authenticateSession(sessionToken, { now: minutes(1, at) })).locked).toBe(false);
    expect((await events({ sessionId })).map((e) => e.type)).toContain('SESSION_UNLOCKED');
  });

  it('three wrong attempts end the session: 2 left, 1 left, then a full sign-in', async () => {
    const { sessionToken, sessionId, at, state } = await lockedSession();
    await expect(reauthenticateWithPassword(state, 'nope', client, at)).rejects.toMatchObject({
      code: 'INVALID_CREDENTIALS',
      status: 422,
      details: [{ field: 'attemptsLeft', code: '2' }],
    });
    await expect(reauthenticateWithPassword(state, 'nope', client, at)).rejects.toMatchObject({ details: [{ code: '1' }] });
    await expect(reauthenticateWithPassword(state, 'nope', client, at)).rejects.toMatchObject({
      code: 'UNLOCK_ATTEMPTS_EXHAUSTED',
      status: 401,
    });
    await expect(authenticateSession(sessionToken, { now: at, allowLocked: true })).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
    expect((await system((tx) => tx.session.findUniqueOrThrow({ where: { id: sessionId } }))).endReason).toBe('UNLOCK_FAILED');
  });

  it('a critical action needs a check from the last five minutes; signing in counts as one', async () => {
    const start = new Date();
    const { sessionToken } = await signIn((await createUserWithPassword(PASSWORD)).email, PASSWORD, { now: start });
    const justSignedIn = await authenticateSession(sessionToken, { now: minutes(1, start) });
    await authTx((tx) => requireStepUp(tx, justSignedIn, minutes(1, start)));

    const later = minutes(10, start);
    const state = await authenticateSession(sessionToken, { now: later });
    await expect(authTx((tx) => requireStepUp(tx, state, later))).rejects.toMatchObject({ code: 'STEP_UP_REQUIRED', status: 403 });
    const { validUntil } = await reauthenticateWithPassword(state, PASSWORD, client, later);
    expect(validUntil.getTime()).toBe(minutes(5, later).getTime());
    const fresh = await authenticateSession(sessionToken, { now: minutes(4, later) });
    await authTx((tx) => requireStepUp(tx, fresh, minutes(4, later)));
    await expect(authTx((tx) => requireStepUp(tx, fresh, minutes(6, later)))).rejects.toMatchObject({ code: 'STEP_UP_REQUIRED' });
  });
});
