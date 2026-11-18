// Passkeys (foundation plan A-1, A-10, A-12, A-20, A-21, S-6), with a software authenticator that
// produces real WebAuthn messages.
import { afterAll, describe, expect, it } from 'vitest';
import { disconnectDb } from '../src';
import {
  passkeyReauthOptions,
  passkeyRegistrationOptions,
  passkeySignInOptions,
  reauthenticateWithPasskey,
  registerPasskey,
  signInWithPasskey,
} from '../src/modules/auth/passkey.service';
import { signInWithPassword } from '../src/modules/auth/password.service';
import { authenticateSession, authTx, requireStepUp } from '../src/modules/auth/session.service';
import { createPasskey, createUser, createUserWithPassword, system, VirtualAuthenticator } from './helpers';

afterAll(disconnectDb);

const client = { ip: '203.0.113.20', userAgent: 'Mozilla/5.0 (iPhone) Safari/604.1' };
const PASSWORD = 'correct horse battery';
const minutes = (n: number, from = new Date()) => new Date(from.getTime() + n * 60_000);

async function signIn(authenticator: VirtualAuthenticator, now = new Date(), behaviour: { userVerified?: boolean } = {}) {
  const { challengeId, options } = await passkeySignInOptions(now);
  return signInWithPasskey({ challengeId, response: authenticator.get(options, behaviour), client, now });
}
const userWithPasskey = async () => {
  const userId = await createUser();
  return { userId, authenticator: await createPasskey(userId, 'iPhone 15') };
};

describe('sign-in with a passkey', () => {
  it('needs no user name: the passkey identifies the account', async () => {
    const { userId, authenticator } = await userWithPasskey();
    const { options } = await passkeySignInOptions();
    expect(options).toMatchObject({ userVerification: 'required', rpId: 'localhost' });
    expect(options.allowCredentials ?? []).toEqual([]);

    const result = await signIn(authenticator);
    expect(result.user.id).toBe(userId);
    expect(result.restricted).toBe(false);
    const session = await system((tx) => tx.session.findUniqueOrThrow({ where: { id: result.sessionId } }));
    expect(session.authMethod).toBe('PASSKEY');
    const stored = await system((tx) => tx.passkeyCredential.findFirstOrThrow({ where: { userId } }));
    expect(Number(stored.signCount)).toBe(authenticator.counter);
    expect(stored.lastUsedAt).not.toBeNull();
    expect(stored.name).toBe('iPhone 15');
  });

  it('a challenge works once and for five minutes', async () => {
    const { authenticator } = await userWithPasskey();
    const start = new Date();
    const first = await passkeySignInOptions(start);
    const response = authenticator.get(first.options);
    await signInWithPasskey({ challengeId: first.challengeId, response, client, now: start });
    await expect(signInWithPasskey({ challengeId: first.challengeId, response, client, now: start })).rejects.toMatchObject({
      code: 'CHALLENGE_EXPIRED',
      status: 422,
    });

    const late = await passkeySignInOptions(start);
    await expect(
      signInWithPasskey({ challengeId: late.challengeId, response: authenticator.get(late.options), client, now: minutes(6, start) }),
    ).rejects.toMatchObject({
      code: 'CHALLENGE_EXPIRED',
    });
  });

  it('refuses an unknown passkey, one from another site, one without Face ID, and a removed one', async () => {
    const refused = { code: 'PASSKEY_VERIFICATION_FAILED', status: 422 };
    await expect(signIn(new VirtualAuthenticator())).rejects.toMatchObject(refused);

    const { userId, authenticator } = await userWithPasskey();
    await expect(signIn(authenticator, new Date(), { userVerified: false })).rejects.toMatchObject(refused);

    const phishing = new VirtualAuthenticator('https://elisapart.example-phish.test');
    const victim = await createUser();
    const { challengeId, options } = await authTx(async (tx) => {
      const { passkeyRegistrationOptionsFor } = await import('../src/modules/auth/passkey.service');
      const user = await tx.user.findUniqueOrThrow({ where: { id: victim }, select: { id: true, email: true, displayName: true } });
      return passkeyRegistrationOptionsFor(tx, user, {}, new Date());
    });
    const { storePasskey } = await import('../src/modules/auth/passkey.service');
    expect(
      await authTx((tx) => storePasskey(tx, victim, { challengeId, response: phishing.create(options), name: 'x' }, client, new Date())),
    ).toMatchObject({
      error: refused,
    });

    await system((tx) => tx.passkeyCredential.updateMany({ where: { userId }, data: { revokedAt: new Date() } }));
    await expect(signIn(authenticator)).rejects.toMatchObject(refused);
  });

  it('a counter that goes backwards is refused and marked suspicious (possible copy)', async () => {
    const { userId, authenticator } = await userWithPasskey();
    await signIn(authenticator);
    await signIn(authenticator);
    authenticator.counter = 1;
    await expect(signIn(authenticator)).rejects.toMatchObject({ code: 'PASSKEY_VERIFICATION_FAILED' });
    const events = await system((tx) => tx.securityEvent.findMany({ where: { userId, type: 'SIGNCOUNT_ANOMALY' } }));
    expect(events.map((e) => e.suspicious)).toEqual([true]);
  });

  it('says "not active" only after a valid passkey, and respects a temporary block', async () => {
    const { userId, authenticator } = await userWithPasskey();
    await system((tx) => tx.user.update({ where: { id: userId }, data: { lockedUntil: minutes(10) } }));
    await expect(signIn(authenticator)).rejects.toMatchObject({ code: 'LOGIN_TEMPORARILY_LOCKED', status: 429 });
    await system((tx) =>
      tx.user.update({
        where: { id: userId },
        data: { lockedUntil: null, status: 'DEACTIVATED', deactivatedAt: new Date(), deactivationReason: 'OTHER' },
      }),
    );
    await expect(signIn(authenticator)).rejects.toMatchObject({ code: 'ACCOUNT_DEACTIVATED', status: 403 });
  });
});

describe('unlock and step-up with a passkey', () => {
  const lockedSession = async () => {
    const { userId, authenticator } = await userWithPasskey();
    const start = new Date();
    const { sessionToken, sessionId } = await signIn(authenticator, start);
    const at = minutes(20, start);
    return {
      userId,
      authenticator,
      sessionToken,
      sessionId,
      at,
      state: await authenticateSession(sessionToken, { now: at, allowLocked: true }),
    };
  };

  it('the person’s own passkey unlocks; the options name only their passkeys', async () => {
    const { authenticator, sessionToken, at, state } = await lockedSession();
    const { challengeId, options } = await passkeyReauthOptions(state, at);
    expect(options.allowCredentials?.map((c) => c.id)).toEqual([authenticator.id]);
    await reauthenticateWithPasskey(state, { challengeId, response: authenticator.get(options) }, client, at);
    expect((await authenticateSession(sessionToken, { now: minutes(1, at) })).locked).toBe(false);
  });

  it('someone else’s passkey does not unlock and counts as a wrong attempt; the third ends the session', async () => {
    const { sessionId, at, state } = await lockedSession();
    const other = (await userWithPasskey()).authenticator;
    const attempt = async () => {
      const { challengeId, options } = await passkeyReauthOptions(state, at);
      return reauthenticateWithPasskey(state, { challengeId, response: other.get(options) }, client, at);
    };
    await expect(attempt()).rejects.toMatchObject({
      code: 'PASSKEY_VERIFICATION_FAILED',
      status: 422,
      details: [{ field: 'attemptsLeft', code: '2' }],
    });
    await expect(attempt()).rejects.toMatchObject({ details: [{ code: '1' }] });
    await expect(attempt()).rejects.toMatchObject({ code: 'UNLOCK_ATTEMPTS_EXHAUSTED', status: 401 });
    expect((await system((tx) => tx.session.findUniqueOrThrow({ where: { id: sessionId } }))).endReason).toBe('UNLOCK_FAILED');
  });

  it('a challenge made for one session does not work for another', async () => {
    const a = await lockedSession();
    const b = await lockedSession();
    const { challengeId, options } = await passkeyReauthOptions(a.state, a.at);
    await expect(
      reauthenticateWithPasskey(b.state, { challengeId, response: b.authenticator.get(options) }, client, b.at),
    ).rejects.toMatchObject({ code: 'CHALLENGE_EXPIRED' });
  });

  it('renews the step-up window on an unlocked session', async () => {
    const { authenticator } = await userWithPasskey();
    const start = new Date();
    const { sessionToken } = await signIn(authenticator, start);
    const later = minutes(10, start);
    const state = await authenticateSession(sessionToken, { now: later });
    await expect(authTx((tx) => requireStepUp(tx, state, later))).rejects.toMatchObject({ code: 'STEP_UP_REQUIRED' });
    const { challengeId, options } = await passkeyReauthOptions(state, later);
    await reauthenticateWithPasskey(state, { challengeId, response: authenticator.get(options) }, client, later);
    await authTx(async (tx) => requireStepUp(tx, await authenticateSession(sessionToken, { now: later }), later));
  });
});

describe('registering a passkey', () => {
  it('needs a recent check, stores the passkey and logs it', async () => {
    const user = await createUserWithPassword(PASSWORD);
    const start = new Date();
    const { sessionToken } = await signInWithPassword({ email: user.email, password: PASSWORD, client, now: start });
    const stale = await authenticateSession(sessionToken, { now: minutes(10, start) });
    await expect(passkeyRegistrationOptions(stale, minutes(10, start))).rejects.toMatchObject({ code: 'STEP_UP_REQUIRED', status: 403 });

    const state = await authenticateSession(sessionToken, { now: minutes(1, start) });
    const { challengeId, options } = await passkeyRegistrationOptions(state, minutes(1, start));
    expect(options.authenticatorSelection).toMatchObject({ residentKey: 'required', userVerification: 'required' });
    expect(options.rp).toEqual({ id: 'localhost', name: 'ELISAPART' });

    const authenticator = new VirtualAuthenticator();
    const created = await registerPasskey(
      state,
      { challengeId, response: authenticator.create(options), name: 'MacBook' },
      client,
      minutes(1, start),
    );
    expect(created.name).toBe('MacBook');
    expect((await signIn(authenticator)).user.id).toBe(user.id);
    expect((await system((tx) => tx.securityEvent.findMany({ where: { userId: user.id, type: 'PASSKEY_REGISTERED' } }))).length).toBe(1);

    // The same passkey again is refused; the options also tell the device not to offer it.
    const again = await passkeyRegistrationOptions(state, minutes(2, start));
    expect(again.options.excludeCredentials?.map((c) => c.id)).toEqual([authenticator.id]);
    await expect(
      registerPasskey(
        state,
        { challengeId: again.challengeId, response: authenticator.create(again.options), name: 'Copy' },
        client,
        minutes(2, start),
      ),
    ).rejects.toMatchObject({
      code: 'CREDENTIAL_EXISTS',
      status: 409,
    });
  });

  it('an external account restricted to security setup gets full access once its passkey is registered', async () => {
    const user = await createUserWithPassword(PASSWORD, { kind: 'PAYROLL_OFFICE', passkeyRequired: true });
    const { sessionToken } = await signInWithPassword({ email: user.email, password: PASSWORD, client });
    await expect(authenticateSession(sessionToken)).rejects.toMatchObject({ code: 'PASSKEY_REQUIRED' });
    const state = await authenticateSession(sessionToken, { allowRestricted: true });
    const { challengeId, options } = await passkeyRegistrationOptions(state);
    await registerPasskey(state, { challengeId, response: new VirtualAuthenticator().create(options), name: 'Office laptop' }, client);
    expect((await authenticateSession(sessionToken)).restricted).toBe(false);
  });
});
