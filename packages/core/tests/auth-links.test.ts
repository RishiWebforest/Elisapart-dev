// E-mailed links: password reset, invitation, the first-admin command (foundation plan A-13…A-16, A-23).
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { disconnectDb, newId } from '../src';
import { bootstrap } from '../src/modules/auth/bootstrap';
import { hashSecret } from '../src/modules/auth/crypto';
import { passkeySignInOptions, signInWithPasskey } from '../src/modules/auth/passkey.service';
import { signInWithPassword } from '../src/modules/auth/password.service';
import { authenticateSession } from '../src/modules/auth/session.service';
import {
  checkAccountToken,
  completeInvitationWithPasskey,
  completeInvitationWithPassword,
  completePasswordReset,
  invitationPasskeyOptions,
  requestPasswordReset,
  sendAccountMail,
} from '../src/modules/auth/tokens.service';
import { stopSenderBoss } from '../src/platform/jobs';
import { sentMail } from '../src/platform/mail/transport';
import { ownerPool } from '../src/testing';
import { createUserWithPassword, system, VirtualAuthenticator } from './helpers';

const owner = ownerPool();
afterAll(async () => {
  await stopSenderBoss();
  await owner.end();
  await disconnectDb();
});
beforeEach(() => {
  sentMail.length = 0;
});

const client = { ip: '203.0.113.30', userAgent: 'Mozilla/5.0 (Macintosh) Chrome/140.0' };
const OLD = 'correct horse battery';
const NEW = 'a brand new passphrase';
const minutes = (n: number, from = new Date()) => new Date(from.getTime() + n * 60_000);
const tokenOf = (text: string) => /#token=([A-Za-z0-9_-]+)/.exec(text)?.[1] as string;
const queuedMail = async (userId: string) =>
  (
    await owner.query(`SELECT data FROM pgboss.job WHERE name = 'mail.send' AND data->>'userId' = $1 ORDER BY created_on`, [userId])
  ).rows.map((r) => r.data);

/** Requests a reset and runs the mail job, as the worker would. Returns the secret from the e-mail. */
async function resetLinkFor(user: { id: string; email: string }, now = new Date()): Promise<string> {
  await requestPasswordReset({ email: user.email, client, now });
  await sendAccountMail({ kind: 'PASSWORD_RESET', userId: user.id });
  return tokenOf(sentMail.at(-1)?.text ?? '');
}

describe('password reset', () => {
  it('two requests for one address at the same moment queue one mail; the second waits out the cooldown (review 05 fixes)', async () => {
    const user = await createUserWithPassword(OLD);
    const answers = await Promise.all([
      requestPasswordReset({ email: user.email, client }).then(
        () => 'ok',
        (error: unknown) => (error as { code?: string }).code ?? 'error',
      ),
      requestPasswordReset({ email: user.email, client }).then(
        () => 'ok',
        (error: unknown) => (error as { code?: string }).code ?? 'error',
      ),
    ]);
    expect([...answers].sort()).toEqual(['RESEND_TOO_SOON', 'ok']);
    expect(await queuedMail(user.id)).toHaveLength(1);
  });

  it('queues a mail without the secret; the secret exists only in the e-mail and as a hash', async () => {
    const user = await createUserWithPassword(OLD);
    await requestPasswordReset({ email: user.email.toUpperCase(), client });
    expect(await queuedMail(user.id)).toEqual([{ kind: 'PASSWORD_RESET', userId: user.id, requestedIp: client.ip }]);

    await sendAccountMail({ kind: 'PASSWORD_RESET', userId: user.id });
    const mail = sentMail.at(-1);
    expect(mail).toMatchObject({ to: user.email, subject: 'ELISAPART: Passwort zurücksetzen' });
    expect(mail?.text).toContain('Der Link gilt 60 Minuten');
    const secret = tokenOf(mail?.text ?? '');
    expect(mail?.text).toContain(`http://localhost:3000/login/reset#token=${secret}`);
    const stored = await system((tx) => tx.accountToken.findMany({ where: { userId: user.id } }));
    expect(stored.map((t) => Buffer.from(t.tokenHash).equals(Buffer.from(hashSecret(secret))))).toEqual([true]);
    expect(await checkAccountToken(secret)).toEqual({
      purpose: 'PASSWORD_RESET',
      email: user.email.replace(/^(.)[^@]*/, '$1•••'),
      passkeyRequired: false,
    });
  });

  it('answers the same for an unknown address, sends nothing, and limits repeats per address', async () => {
    const unknown = `nobody-${newId()}@example.test`;
    const start = new Date();
    await requestPasswordReset({ email: unknown, client, now: start });
    expect(sentMail).toEqual([]);
    await expect(requestPasswordReset({ email: unknown, client, now: minutes(0.5, start) })).rejects.toMatchObject({
      code: 'RESEND_TOO_SOON',
      status: 429,
      details: [{ field: 'retryAfter', code: '30' }],
    });
    await requestPasswordReset({ email: unknown, client, now: minutes(1.1, start) });

    const user = await createUserWithPassword(OLD);
    await requestPasswordReset({ email: user.email, client, now: start });
    await expect(requestPasswordReset({ email: user.email, client, now: minutes(0.5, start) })).rejects.toMatchObject({
      code: 'RESEND_TOO_SOON',
    });
  });

  it('sets the new password, ends every session, tells the user by mail and signs in fresh', async () => {
    const user = await createUserWithPassword(OLD);
    const before = await signInWithPassword({ email: user.email, password: OLD, client });
    const secret = await resetLinkFor(user);

    const result = await completePasswordReset({ token: secret, password: NEW, passwordRepeat: NEW, client });
    expect(result.user.id).toBe(user.id);
    await expect(authenticateSession(before.sessionToken)).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
    expect((await system((tx) => tx.session.findUniqueOrThrow({ where: { id: before.sessionId } }))).endReason).toBe('PASSWORD_RESET');
    expect((await authenticateSession(result.sessionToken)).authMethod).toBe('RECOVERY_LINK');

    await expect(signInWithPassword({ email: user.email, password: OLD, client })).rejects.toMatchObject({ code: 'INVALID_CREDENTIALS' });
    await signInWithPassword({ email: user.email, password: NEW, client });
    expect((await queuedMail(user.id)).map((d) => d.kind)).toEqual(['PASSWORD_RESET', 'PASSWORD_CHANGED']);
    await sendAccountMail({ kind: 'PASSWORD_CHANGED', userId: user.id });
    expect(sentMail.at(-1)?.subject).toBe('ELISAPART: Ihr Passwort wurde geändert');
  });

  it('a link works once, a newer link replaces it, and it expires after an hour', async () => {
    const user = await createUserWithPassword(OLD);
    const start = new Date();
    const first = await resetLinkFor(user, start);
    const second = await resetLinkFor(user, minutes(2, start));
    const invalid = { code: 'LINK_INVALID_OR_EXPIRED', status: 422 };
    await expect(checkAccountToken(first)).rejects.toMatchObject(invalid);
    await expect(
      completePasswordReset({ token: second, password: NEW, passwordRepeat: NEW, client, now: minutes(70, start) }),
    ).rejects.toMatchObject(invalid);
    await completePasswordReset({ token: second, password: NEW, passwordRepeat: NEW, client, now: minutes(10, start) });
    await expect(
      completePasswordReset({ token: second, password: OLD, passwordRepeat: OLD, client, now: minutes(11, start) }),
    ).rejects.toMatchObject(invalid);
    await expect(checkAccountToken('not-a-real-token-at-all-0000')).rejects.toMatchObject(invalid);
  });

  it('refuses a short password and two different entries, and the link stays usable', async () => {
    const user = await createUserWithPassword(OLD);
    const secret = await resetLinkFor(user);
    await expect(completePasswordReset({ token: secret, password: 'short', passwordRepeat: 'shorter', client })).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
      status: 400,
      details: [
        expect.objectContaining({ field: 'password', code: 'too_short' }),
        expect.objectContaining({ field: 'passwordRepeat', code: 'mismatch' }),
      ],
    });
    await completePasswordReset({ token: secret, password: NEW, passwordRepeat: NEW, client });
  });

  it('a deactivated account gets no mail', async () => {
    const user = await createUserWithPassword(OLD);
    await system((tx) =>
      tx.user.update({ where: { id: user.id }, data: { status: 'DEACTIVATED', deactivatedAt: new Date(), deactivationReason: 'OTHER' } }),
    );
    await requestPasswordReset({ email: user.email, client });
    expect(await queuedMail(user.id)).toEqual([]);
    expect(await sendAccountMail({ kind: 'PASSWORD_RESET', userId: user.id })).toEqual({ sent: false });
  });
});

describe('the first Super Admin and invitations', () => {
  const invite = async () => {
    const email = `admin-${newId()}@example.test`;
    const result = await bootstrap({ central: { code: 'ZEN', name: 'Zentrale' }, admin: { email, firstName: 'Carla', lastName: 'Test' } });
    return { email, result, secret: tokenOf(result.admin?.invitationLink ?? '') };
  };

  it('the command creates an invited Super Admin with a group-wide role and prints a single-use link', async () => {
    const { email, result, secret } = await invite();
    expect(result.admin).toMatchObject({ created: true });
    expect(result.centralId).toBeTruthy();
    const user = await system((tx) =>
      tx.user.findUniqueOrThrow({ where: { email }, include: { roleAssignments: { include: { role: true } } } }),
    );
    expect(user.status).toBe('INVITED');
    expect(user.roleAssignments.map((a) => [a.role.key, a.scopeType])).toEqual([['SA', 'GROUP_WIDE']]);
    expect(await checkAccountToken(secret)).toMatchObject({ purpose: 'INVITATION' });

    // An invited account cannot sign in or reset a password before it has used its link.
    await requestPasswordReset({ email, client });
    expect(await queuedMail(user.id)).toEqual([]);
  });

  it('running it again changes nothing and gives a fresh link while the admin has not signed in', async () => {
    const { email, secret } = await invite();
    const again = await bootstrap({ central: { code: 'ZEN', name: 'Zentrale' }, admin: { email, firstName: 'Carla', lastName: 'Test' } });
    expect(again.admin).toMatchObject({ created: false });
    expect(again.notes.some((note) => note.includes('Central already exists'))).toBe(true);
    await expect(checkAccountToken(secret)).rejects.toMatchObject({ code: 'LINK_INVALID_OR_EXPIRED' });
    expect(await checkAccountToken(tokenOf(again.admin?.invitationLink ?? ''))).toMatchObject({ purpose: 'INVITATION' });
  });

  it('first sign-in with a password activates the account; the link is then spent', async () => {
    const { email, secret } = await invite();
    const result = await completeInvitationWithPassword({ token: secret, password: NEW, passwordRepeat: NEW, client });
    expect((await system((tx) => tx.user.findUniqueOrThrow({ where: { email } }))).status).toBe('ACTIVE');
    expect((await authenticateSession(result.sessionToken)).locked).toBe(false);
    await expect(completeInvitationWithPassword({ token: secret, password: NEW, passwordRepeat: NEW, client })).rejects.toMatchObject({
      code: 'LINK_INVALID_OR_EXPIRED',
    });
    await signInWithPassword({ email, password: NEW, client });
  });

  it('first sign-in with a passkey activates the account and the passkey signs in afterwards', async () => {
    const { email, secret } = await invite();
    const { challengeId, options } = await invitationPasskeyOptions(secret);
    const authenticator = new VirtualAuthenticator();
    const result = await completeInvitationWithPasskey({
      token: secret,
      challengeId,
      response: authenticator.create(options),
      name: 'iPhone',
      client,
    });
    expect((await authenticateSession(result.sessionToken)).authMethod).toBe('PASSKEY');
    expect((await system((tx) => tx.user.findUniqueOrThrow({ where: { email } }))).status).toBe('ACTIVE');
    const signIn = await passkeySignInOptions();
    expect(
      (await signInWithPasskey({ challengeId: signIn.challengeId, response: authenticator.get(signIn.options), client })).user.id,
    ).toBe(result.user.id);
  });

  it('an invitation link expires after seven days', async () => {
    const { secret } = await invite();
    await expect(checkAccountToken(secret, minutes(7 * 24 * 60 + 1))).rejects.toMatchObject({ code: 'LINK_INVALID_OR_EXPIRED' });
    await checkAccountToken(secret, minutes(6 * 24 * 60));
  });
});
