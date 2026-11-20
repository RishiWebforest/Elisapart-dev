// Review of the auth module (20 Nov 2026): tests that prove or refute findings A2…A10 of the static
// review. A test marked `it.fails` asserts the correct behaviour and fails today because of the defect
// named in the KNOWN-ISSUE line above it. Races are forced deterministically with database locks held
// by the owner connection, so the interleaving is the same on every run.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildAuthContext, disconnectDb, newId } from '../src';
import { updateAccount } from '../src/modules/access/accounts.service';
import { changePassword } from '../src/modules/auth/account.service';
import { adminEndSession, listSecurityEvents, userSessions } from '../src/modules/auth/admin-sessions.service';
import { signInWithPassword } from '../src/modules/auth/password.service';
import { authenticateSession, authTx } from '../src/modules/auth/session.service';
import {
  completeInvitationWithPassword,
  completePasswordReset,
  issueAccountToken,
  requestPasswordReset,
  sendAccountMail,
} from '../src/modules/auth/tokens.service';
import { stopSenderBoss } from '../src/platform/jobs';
import { sentMail } from '../src/platform/mail/transport';
import { AUTH_SETTINGS } from '../src/platform/settings/catalogue';
import { getSetting } from '../src/platform/settings/settings.service';
import { ownerPool } from '../src/testing';
import { assignRole, createUnit, createUser, createUserWithPassword, system } from './helpers';

const owner = ownerPool();
let unitA: string;
let unitB: string;
beforeAll(async () => {
  unitA = await createUnit('YFA');
  unitB = await createUnit('YFB');
});
afterAll(async () => {
  await stopSenderBoss();
  await owner.end();
  await disconnectDb();
});
beforeEach(() => {
  sentMail.length = 0;
});

const client = { ip: '203.0.113.70', userAgent: 'Mozilla/5.0 (Macintosh) Chrome/140.0' };
const PASSWORD = 'correct horse battery';
const NEW = 'a brand new passphrase';
const OTHER = 'yet another passphrase';
const setting = <T>(definition: Parameters<typeof getSetting<T>>[1]) => authTx((tx) => getSetting(tx, definition));
const tokenOf = (text: string) => /#token=([A-Za-z0-9_-]+)/.exec(text)?.[1] as string;
const openSessions = (userId: string) => system((tx) => tx.session.count({ where: { userId, endedAt: null } }));

/** Requests a reset and runs the mail job, as the worker would. Returns the secret from the e-mail. */
async function resetLinkFor(user: { id: string; email: string }): Promise<string> {
  await requestPasswordReset({ email: user.email, client });
  await sendAccountMail({ kind: 'PASSWORD_RESET', userId: user.id });
  return tokenOf(sentMail.at(-1)?.text ?? '');
}

async function invitedUser(kind: 'INTERNAL' | 'SUPPORT' = 'INTERNAL'): Promise<{ id: string; email: string }> {
  const id = await createUser({ kind });
  const user = await system((tx) => tx.user.update({ where: { id }, data: { status: 'INVITED', invitedAt: new Date() } }));
  return { id, email: user.email };
}

async function superAdminContext() {
  const admin = await createUserWithPassword(PASSWORD);
  await assignRole(admin.id, 'SA');
  return buildAuthContext(admin.id);
}

/** Number of lock requests in this database that are waiting right now. */
async function waitingLocks(): Promise<number> {
  const { rows } = await owner.query<{ n: string }>(
    `SELECT count(*) AS n FROM pg_locks l JOIN pg_stat_activity a ON a.pid = l.pid
      WHERE NOT l.granted AND a.datname = current_database()`,
  );
  return Number(rows[0]?.n ?? 0);
}

async function untilWaiting(count: number): Promise<void> {
  const deadline = Date.now() + 10_000;
  while ((await waitingLocks()) < count) {
    if (Date.now() > deadline) throw new Error(`fewer than ${count} transactions reached the lock`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

/** Runs `race` while the owner holds `lockSql` in an open transaction; releases once `waiters` are blocked. */
async function withHeldLock<T>(
  lockSql: string,
  params: unknown[],
  waiters: number,
  race: () => Promise<T>[],
): Promise<PromiseSettledResult<T>[]> {
  const holder = await owner.connect();
  try {
    await holder.query('BEGIN');
    await holder.query(`SELECT set_config('app.scope', 'system', true)`);
    await holder.query(lockSql, params);
    const running = race().map((p) =>
      p.then(
        (value) => ({ status: 'fulfilled' as const, value }),
        (reason: unknown) => ({ status: 'rejected' as const, reason }),
      ),
    );
    try {
      await untilWaiting(waiters);
    } finally {
      await holder.query('COMMIT');
    }
    return Promise.all(running);
  } finally {
    holder.release();
  }
}

describe('A2: changing the e-mail address and open links', () => {
  // KNOWN-ISSUE: invitation link sent to the old address still works after the address is changed
  it.fails('an invitation sent to the old address stops working when an admin changes the address', async () => {
    const ctx = await superAdminContext();
    const invited = await invitedUser();
    await sendAccountMail({ kind: 'INVITATION', userId: invited.id });
    const mail = sentMail.at(-1);
    expect(mail?.to).toBe(invited.email);
    const oldLink = tokenOf(mail?.text ?? '');

    const { version } = await system((tx) => tx.user.findUniqueOrThrow({ where: { id: invited.id } }));
    await updateAccount(ctx, invited.id, { version, email: `corrected-${newId()}@example.test` });

    await expect(completeInvitationWithPassword({ token: oldLink, password: NEW, passwordRepeat: NEW, client })).rejects.toMatchObject({
      code: 'LINK_INVALID_OR_EXPIRED',
    });
  });

  // KNOWN-ISSUE: reset link sent to the old address still works after the address is changed
  it.fails('a reset link sent to the old address stops working when an admin changes the address', async () => {
    const ctx = await superAdminContext();
    const user = await createUserWithPassword(PASSWORD);
    const oldLink = await resetLinkFor(user);

    const { version } = await system((tx) => tx.user.findUniqueOrThrow({ where: { id: user.id } }));
    await updateAccount(ctx, user.id, { version, email: `corrected-${newId()}@example.test` });

    await expect(completePasswordReset({ token: oldLink, password: NEW, passwordRepeat: NEW, client })).rejects.toMatchObject({
      code: 'LINK_INVALID_OR_EXPIRED',
    });
  });
});

describe('A3: wrong current password on the security page', () => {
  // KNOWN-ISSUE: wrong current password on password change is not limited
  it.fails('after the allowed number of wrong current passwords the session ends, as on the lock screen', async () => {
    const allowed = await setting(AUTH_SETTINGS.unlockMaxFailedAttempts);
    const user = await createUserWithPassword(PASSWORD);
    const { sessionToken } = await signInWithPassword({ email: user.email, password: PASSWORD, client });
    const state = await authenticateSession(sessionToken);
    for (let attempt = 1; attempt <= allowed; attempt += 1) {
      await changePassword(state, { currentPassword: `guess ${attempt}`, password: NEW, passwordRepeat: NEW }, client).catch(
        () => undefined,
      );
    }
    await expect(authenticateSession(sessionToken)).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
  });

  // KNOWN-ISSUE: wrong current password on password change is not limited
  it.fails('many wrong guesses followed by the right one do not change the password', async () => {
    const allowed = await setting(AUTH_SETTINGS.unlockMaxFailedAttempts);
    const user = await createUserWithPassword(PASSWORD);
    const { sessionToken } = await signInWithPassword({ email: user.email, password: PASSWORD, client });
    const state = await authenticateSession(sessionToken);
    for (let attempt = 1; attempt <= allowed + 17; attempt += 1) {
      await expect(
        changePassword(state, { currentPassword: `guess ${attempt}`, password: NEW, passwordRepeat: NEW }, client),
      ).rejects.toMatchObject({ code: 'CURRENT_PASSWORD_WRONG' });
    }
    await expect(changePassword(state, { currentPassword: PASSWORD, password: NEW, passwordRepeat: NEW }, client)).rejects.toThrow();
  });

  // KNOWN-ISSUE: wrong current password on password change writes no security event
  it.fails('a wrong current password is recorded in the security log', async () => {
    const user = await createUserWithPassword(PASSWORD);
    const { sessionToken } = await signInWithPassword({ email: user.email, password: PASSWORD, client });
    const state = await authenticateSession(sessionToken);
    const before = await system((tx) => tx.securityEvent.count({ where: { userId: user.id } }));
    await expect(changePassword(state, { currentPassword: 'nope', password: NEW, passwordRepeat: NEW }, client)).rejects.toMatchObject({
      code: 'CURRENT_PASSWORD_WRONG',
    });
    expect(await system((tx) => tx.securityEvent.count({ where: { userId: user.id } }))).toBeGreaterThan(before);
  });
});

describe('A4: a burst of parallel wrong passwords', () => {
  // KNOWN-ISSUE: parallel sign-in attempts all pass the block check before any is counted
  it.fails('never tests more passwords than auth.login.maxFailedAttempts (forced interleaving)', async () => {
    const allowed = await setting(AUTH_SETTINGS.loginMaxFailedAttempts);
    const user = await createUserWithPassword(PASSWORD);
    const burst = allowed + 3;
    const now = new Date();
    // New security events cannot be written while the owner holds SHARE on the table; reads still
    // work. Every attempt passes the block check, tests its password and then waits.
    const results = await withHeldLock('LOCK TABLE audit.security_events IN SHARE MODE', [], burst, () =>
      Array.from({ length: burst }, (_, i) => signInWithPassword({ email: user.email, password: `wrong ${i}`, client, now })),
    );
    expect(results.every((r) => r.status === 'rejected')).toBe(true);
    const tested = await system((tx) => tx.securityEvent.count({ where: { type: 'LOGIN_FAILED', emailAttempted: user.email } }));
    expect(tested).toBeLessThanOrEqual(allowed);
  });
});

describe('A5: a support account without running access', () => {
  // KNOWN-ISSUE: support account without access gets a session from a reset link
  it.fails('gets no session from a password reset link', async () => {
    const user = await createUserWithPassword(PASSWORD, { kind: 'SUPPORT' });
    await expect(signInWithPassword({ email: user.email, password: PASSWORD, client })).rejects.toMatchObject({
      code: 'SUPPORT_ACCESS_INACTIVE',
    });
    const link = await resetLinkFor(user);
    expect(link).toBeTruthy();
    await expect(completePasswordReset({ token: link, password: NEW, passwordRepeat: NEW, client })).rejects.toMatchObject({
      code: 'SUPPORT_ACCESS_INACTIVE',
    });
    expect(await openSessions(user.id)).toBe(0);
  });

  // KNOWN-ISSUE: support account without access gets a session from a reset link
  it.fails('cannot open its own security page with the session from the reset link', async () => {
    const user = await createUserWithPassword(PASSWORD, { kind: 'SUPPORT' });
    const link = await resetLinkFor(user);
    const result = await completePasswordReset({ token: link, password: NEW, passwordRepeat: NEW, client }).catch(() => null);
    if (result) {
      // The route wrapper's 'session-restricted' routes (security page, password, passkeys) use this.
      await expect(authenticateSession(result.sessionToken, { allowRestricted: true })).rejects.toThrow();
    }
  });

  // KNOWN-ISSUE: support account without access gets a session from its invitation link
  it.fails('gets no session from its invitation link either', async () => {
    const invited = await invitedUser('SUPPORT');
    const secret = await authTx(async (tx) => (await issueAccountToken(tx, invited.id, 'INVITATION')).secret);
    await expect(completeInvitationWithPassword({ token: secret, password: NEW, passwordRepeat: NEW, client })).rejects.toMatchObject({
      code: 'SUPPORT_ACCESS_INACTIVE',
    });
  });
});

describe('A6: one link completed twice at the same time', () => {
  // KNOWN-ISSUE: a reset link can be completed twice in parallel
  it.fails('only one of two parallel completions of a reset link succeeds (forced interleaving)', async () => {
    const user = await createUserWithPassword(PASSWORD);
    const now = new Date();
    const { secret } = await authTx((tx) => issueAccountToken(tx, user.id, 'PASSWORD_RESET', { now }));
    // Both completions read the open link, then queue on the row the owner holds.
    const results = await withHeldLock(`SELECT id FROM public.account_tokens WHERE user_id = $1 FOR UPDATE`, [user.id], 2, () => [
      completePasswordReset({ token: secret, password: NEW, passwordRepeat: NEW, client, now }),
      completePasswordReset({ token: secret, password: OTHER, passwordRepeat: OTHER, client, now }),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
  });

  // KNOWN-ISSUE: an invitation link can be completed twice in parallel
  it.fails('only one of two parallel completions of an invitation succeeds (forced interleaving)', async () => {
    const invited = await invitedUser();
    const now = new Date();
    const { secret } = await authTx((tx) => issueAccountToken(tx, invited.id, 'INVITATION', { now }));
    const results = await withHeldLock(`SELECT id FROM public.account_tokens WHERE user_id = $1 FOR UPDATE`, [invited.id], 2, () => [
      completeInvitationWithPassword({ token: secret, password: NEW, passwordRepeat: NEW, client, now }),
      completeInvitationWithPassword({ token: secret, password: OTHER, passwordRepeat: OTHER, client, now }),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
  });
});

describe('A7: password change and an open reset link', () => {
  // KNOWN-ISSUE: password change on the security page leaves open reset links valid
  it.fails('changing the password on the security page invalidates an open reset link', async () => {
    const user = await createUserWithPassword(PASSWORD);
    const link = await resetLinkFor(user);
    const { sessionToken } = await signInWithPassword({ email: user.email, password: PASSWORD, client });
    await changePassword(
      await authenticateSession(sessionToken),
      { currentPassword: PASSWORD, password: NEW, passwordRepeat: NEW },
      client,
    );
    await expect(completePasswordReset({ token: link, password: OTHER, passwordRepeat: OTHER, client })).rejects.toMatchObject({
      code: 'LINK_INVALID_OR_EXPIRED',
    });
  });
});

describe('A10: individual rights and who sees whose sessions', () => {
  /** A right given directly, as the rights editor would. */
  const give = (userId: string, grantedById: string, key: string, unitId: string | null) =>
    system((tx) =>
      tx.permissionOverride.create({
        data: {
          id: newId(),
          userId,
          permissionKey: key,
          effect: 'GRANT',
          recordScope: 'ALL',
          scopeType: unitId ? 'UNIT' : 'GROUP_WIDE',
          scopeUnitId: unitId,
          reason: 'review test',
          grantedById,
        },
      }),
    );

  async function setup(extra: { key: string; unit: 'B' | null }) {
    const director = await createUserWithPassword(PASSWORD);
    await assignRole(director.id, 'LA', unitA);
    const target = await createUserWithPassword(PASSWORD);
    await assignRole(target.id, 'EMP', unitA);
    await give(target.id, director.id, extra.key, extra.unit === 'B' ? unitB : null);
    const signedIn = await signInWithPassword({ email: target.email, password: PASSWORD, client });
    // Built at request time, after the fixtures exist.
    return { director, target, signedIn, ctx: await buildAuthContext(director.id) };
  }

  it('control: hotel A’s director sees an account whose only grants are hotel A roles', async () => {
    const director = await createUserWithPassword(PASSWORD);
    await assignRole(director.id, 'LA', unitA);
    const target = await createUserWithPassword(PASSWORD);
    await assignRole(target.id, 'EMP', unitA);
    expect((await userSessions(await buildAuthContext(director.id), target.id)).user.id).toBe(target.id);
  });

  // KNOWN-ISSUE: visibility ignores individual rights; hotel director sees accounts with group-wide or other-hotel rights
  it.fails('an account with a group-wide individual right is "not found" for hotel A’s director (read)', async () => {
    const { target, ctx } = await setup({ key: 'admin.sessions_manage', unit: null });
    await expect(userSessions(ctx, target.id)).rejects.toMatchObject({ code: 'NOT_FOUND', status: 404 });
  });

  // KNOWN-ISSUE: visibility ignores individual rights; hotel director sees accounts with group-wide or other-hotel rights
  it.fails('an account with a group-wide individual right is "not found" for hotel A’s director (end a session)', async () => {
    const { target, signedIn, ctx } = await setup({ key: 'admin.sessions_manage', unit: null });
    await expect(adminEndSession(ctx, signedIn.sessionId, client)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(await openSessions(target.id)).toBe(1);
  });

  // KNOWN-ISSUE: visibility ignores individual rights; hotel director sees accounts with group-wide or other-hotel rights
  it.fails('an account with an individual right in hotel B is "not found" for hotel A’s director', async () => {
    const { target, ctx } = await setup({ key: 'admin.users_view', unit: 'B' });
    await expect(userSessions(ctx, target.id)).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  // KNOWN-ISSUE: visibility ignores individual rights; hotel director sees accounts with group-wide or other-hotel rights
  it.fails('the security log of hotel A’s director leaves out an account with a group-wide individual right', async () => {
    const { target, ctx } = await setup({ key: 'admin.sessions_manage', unit: null });
    const log = await listSecurityEvents(ctx, { userId: target.id, limit: 200 });
    expect(log.events).toEqual([]);
  });
});
