// Password sign-in, unlock and step-up (AUTH-01, AUTH-04; foundation plan A-2…A-5, A-10, A-12, A-21).
// A wrong address and a wrong password get the same answer and take the same time. Attempts are
// counted per address entered, so the counter says nothing about which accounts exist.
import { lockPerson } from '../../platform/locks';
import type { Tx } from '../../db/scope';
import { AppError } from '../../platform/errors';
import { computeEffectiveGrants } from '../../platform/rights/engine/compute';
import { loadEffectiveGrants, loadGrantInputs } from '../../platform/rights/engine/load';
import { AUTH_SETTINGS } from '../../platform/settings/catalogue';
import { getSetting } from '../../platform/settings/settings.service';
import { burnPasswordCheck, verifyPassword } from './crypto';
import { writeSecurityEvent, type ClientInfo } from './events';
import {
  authTx,
  countFailedReauthentication,
  lockOpenSession,
  markReauthenticated,
  startSession,
  stepUpValidUntil,
  type SessionState,
  type StartedSession,
} from './session.service';

export interface SignedIn extends StartedSession {
  user: { id: string; displayName: string; kind: string; locale: string };
  /** The account needs a passkey and came in by password: only security setup is open (A-12). */
  restricted: boolean;
}

const normaliseEmail = (email: string) => email.trim().toLowerCase();

/** The time until which sign-in for this address is blocked, if it is. */
async function lockedUntil(tx: Tx, email: string, now: Date): Promise<Date | null> {
  const lockMinutes = await getSetting(tx, AUTH_SETTINGS.loginTempLockMinutes);
  const lock = await tx.securityEvent.findFirst({
    where: { type: 'ACCOUNT_TEMP_LOCKED', emailAttempted: email, occurredAt: { gt: new Date(now.getTime() - lockMinutes * 60_000) } },
    orderBy: { occurredAt: 'desc' },
  });
  return lock ? new Date(lock.occurredAt.getTime() + lockMinutes * 60_000) : null;
}

/** The sign-in screen shows "locked until 09:55 (15 minutes)": the details carry both, from the settings. */
const temporarilyLocked = (until: Date, now: Date, lockMinutes?: number) =>
  new AppError('LOGIN_TEMPORARILY_LOCKED', 429, 'Too many failed attempts. Please try again later.', [
    {
      field: 'retryAfter',
      code: String(Math.max(1, Math.ceil((until.getTime() - now.getTime()) / 1000))),
      message: 'Seconds until the next attempt',
    },
    { field: 'lockedUntil', code: until.toISOString(), message: 'Sign-in possible again from' },
    ...(lockMinutes ? [{ field: 'lockMinutes', code: String(lockMinutes), message: 'Length of a lock in minutes' }] : []),
  ]);

/** Records a failed attempt and returns the error to throw: wrong credentials, or the lock it caused. */
async function failedAttempt(tx: Tx, email: string, userId: string | null, client: ClientInfo, now: Date): Promise<AppError> {
  const [allowed, lockMinutes] = [
    await getSetting(tx, AUTH_SETTINGS.loginMaxFailedAttempts),
    await getSetting(tx, AUTH_SETTINGS.loginTempLockMinutes),
  ];
  await writeSecurityEvent(tx, { type: 'LOGIN_FAILED', userId, emailAttempted: email, client, at: now });

  const windowStart = new Date(now.getTime() - lockMinutes * 60_000);
  const lastReset = await tx.securityEvent.findFirst({
    where: {
      OR: [{ type: 'ACCOUNT_TEMP_LOCKED', emailAttempted: email }, ...(userId ? [{ type: 'LOGIN_SUCCEEDED' as const, userId }] : [])],
      occurredAt: { gt: windowStart },
    },
    orderBy: { occurredAt: 'desc' },
  });
  const failures = await tx.securityEvent.count({
    where: { type: 'LOGIN_FAILED', emailAttempted: email, occurredAt: { gt: lastReset?.occurredAt ?? windowStart } },
  });
  if (failures >= allowed) {
    const until = new Date(now.getTime() + lockMinutes * 60_000);
    await writeSecurityEvent(tx, {
      type: 'ACCOUNT_TEMP_LOCKED',
      userId,
      emailAttempted: email,
      suspicious: true,
      detail: { failures },
      client,
      at: now,
    });
    // The lock also stops passkey sign-in for a known account.
    if (userId) await tx.user.update({ where: { id: userId }, data: { lockedUntil: until } });
    return temporarilyLocked(until, now, lockMinutes);
  }
  return new AppError('INVALID_CREDENTIALS', 422, 'E-mail address or password is not correct.', [
    { field: 'attemptsLeft', code: String(allowed - failures), message: `${allowed - failures} attempts left` },
    { field: 'maxAttempts', code: String(allowed), message: 'Failed attempts before a lock' },
    { field: 'lockMinutes', code: String(lockMinutes), message: 'Length of a lock in minutes' },
  ]);
}

/** The checks that follow a correct password or passkey: only then is the account's state revealed (A-4, A-5). */
export async function assertMaySignIn(
  user: { id: string; kind: string; status: string; lockedUntil: Date | null },
  now: Date,
  /** Review 05 fixes: the sign-in's own transaction; the grants are read in it, never on a second connection. */
  tx?: Tx,
): Promise<void> {
  if (user.kind === 'SYSTEM') throw new AppError('INVALID_CREDENTIALS', 422, 'E-mail address or password is not correct.');
  if (user.lockedUntil && user.lockedUntil > now) throw temporarilyLocked(user.lockedUntil, now);
  if (user.status !== 'ACTIVE') throw new AppError('ACCOUNT_DEACTIVATED', 403, 'This account is not active.');
  if (user.kind === 'SUPPORT') {
    const grants = tx ? computeEffectiveGrants(await loadGrantInputs(tx, user.id, now)) : await loadEffectiveGrants(user.id, now);
    if (grants.unitIds.length === 0 && !grants.groupLevel)
      throw new AppError('SUPPORT_ACCESS_INACTIVE', 403, 'Support access is not active.');
  }
}

export interface PasswordSignInInput {
  email: string;
  password: string;
  deviceKey?: string | null;
  /** S-7: the session cookie the browser still sent; that session ends with the sign-in. */
  previousSessionToken?: string | null;
  client: ClientInfo;
  now?: Date;
}

export async function signInWithPassword(input: PasswordSignInInput): Promise<SignedIn> {
  const now = input.now ?? new Date();
  const email = normaliseEmail(input.email);

  // A failed attempt must be recorded even though the call fails: the transaction returns the error
  // and commits, and the error is thrown afterwards.
  const outcome = await authTx(async (tx): Promise<{ error: AppError } | { signedIn: SignedIn }> => {
    // T-4 (review 01, F-07): attempts for one address are handled one after the other, so each one
    // sees the failures before it and never more than the limit are tested. Held until the commit.
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`auth.sign-in:${email}`}, 0))::text AS locked`;
    const until = await lockedUntil(tx, email, now);
    if (until && until > now) return { error: temporarilyLocked(until, now, await getSetting(tx, AUTH_SETTINGS.loginTempLockMinutes)) };

    const user = await tx.user.findUnique({ where: { email }, include: { passwordCredential: true } });
    if (!user?.passwordCredential || user.kind === 'SYSTEM') {
      await burnPasswordCheck(input.password);
      return { error: await failedAttempt(tx, email, user?.id ?? null, input.client, now) };
    }
    if (!(await verifyPassword(user.passwordCredential.hash, input.password))) {
      // Review 09, F-09 (decision 7): the person before the password row, as on a correct password (review 07, F-16)
      // and in a password change: at the limit the account row is written too (`locked_until`), and the two orders
      // met in a deadlock.
      await lockPerson(tx, user.id);
      await tx.passwordCredential.update({ where: { userId: user.id }, data: { failedAttempts: { increment: 1 }, lastFailedAt: now } });
      return { error: await failedAttempt(tx, email, user.id, input.client, now) };
    }
    try {
      await assertMaySignIn(user, now, tx);
    } catch (error) {
      if (error instanceof AppError) return { error };
      throw error;
    }

    // Review 07, F-16: the person before the password row, the order of a password change (`changePassword`
    // locks the person, then writes the password): the two met in a deadlock when they came at once.
    await lockPerson(tx, user.id);
    await tx.passwordCredential.update({ where: { userId: user.id }, data: { failedAttempts: 0 } });
    const session = await startSession(tx, {
      user,
      method: 'PASSWORD',
      deviceKey: input.deviceKey,
      previousSessionToken: input.previousSessionToken,
      client: input.client,
      now,
    });
    return {
      signedIn: {
        ...session,
        user: { id: user.id, displayName: user.displayName, kind: user.kind, locale: user.locale },
        restricted: user.passkeyRequired,
      },
    };
  });
  if ('error' in outcome) throw outcome.error;
  return outcome.signedIn;
}

/** The lock screen and step-up with the password: unlocks, or renews the step-up window. */
export async function reauthenticateWithPassword(
  session: SessionState,
  password: string,
  client: ClientInfo,
  now: Date = new Date(),
): Promise<{ validUntil: Date }> {
  const outcome = await authTx(async (tx): Promise<{ error: AppError } | { validUntil: Date }> => {
    const over = await lockOpenSession(tx, session.sessionId);
    if (over) return { error: over };
    const credential = await tx.passwordCredential.findUnique({ where: { userId: session.userId } });
    const correct = credential ? await verifyPassword(credential.hash, password) : (await burnPasswordCheck(password), false);
    if (!correct) return { error: await countFailedReauthentication(tx, session, client, now) };
    await markReauthenticated(tx, session, client, now);
    return { validUntil: await stepUpValidUntil(tx, now) };
  });
  if ('error' in outcome) throw outcome.error;
  return outcome;
}
