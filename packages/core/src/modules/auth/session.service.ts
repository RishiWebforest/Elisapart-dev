// Sessions (AUTH-03, AUTH-04; foundation plan A-7, A-9…A-11, A-22). A session is a random token in an
// httpOnly cookie; the database holds its hash. Lock, unlock and step-up are states of that row.
import { withScope, type Scope, type Tx } from '../../db/scope';
import { AppError } from '../../platform/errors';
import { newId } from '../../platform/ids';
import { lockPerson } from '../../platform/locks';
import { getSetting } from '../../platform/settings/settings.service';
import { AUTH_SETTINGS } from '../../platform/settings/catalogue';
import { hashSecret, newSecret, sameHash } from './crypto';
import { writeSecurityEvent, type ClientInfo } from './events';
import { closeViewsOfSession } from './view-as.close';

/** Sign-in tables belong to no unit. This scope sees none, and still reads the central settings. */
const AUTH_SCOPE: Scope = { kind: 'units', unitIds: [] };
export const authTx = <T>(fn: (tx: Tx) => Promise<T>): Promise<T> => withScope(AUTH_SCOPE, fn);

export type AuthMethod = 'PASSKEY' | 'PASSWORD' | 'RECOVERY_LINK';
export type SessionEndReason =
  | 'LOGOUT'
  | 'EXPIRED'
  | 'ENDED_BY_USER'
  | 'ENDED_BY_ADMIN'
  | 'ACCOUNT_DEACTIVATED'
  | 'PASSWORD_RESET'
  | 'SUPPORT_ENDED'
  | 'DEVICE_REMOVED'
  | 'UNLOCK_FAILED'
  | 'REPLACED_BY_SIGN_IN';

const EXTERNAL_KINDS = ['PAYROLL_OFFICE', 'TAX_OFFICE', 'OWNER_INVESTOR', 'SUPPORT'];

/** "Safari on iPhone": a label the user recognises in their device list. */
export function describeDevice(userAgent: string | null): { label: string; platform: string; browser: string } {
  const ua = userAgent ?? '';
  const platform =
    [
      [/iPhone/, 'iPhone'],
      [/iPad/, 'iPad'],
      [/Android/, 'Android'],
      [/Macintosh|Mac OS X/, 'Mac'],
      [/Windows/, 'Windows'],
      [/Linux/, 'Linux'],
    ].find(([pattern]) => (pattern as RegExp).test(ua))?.[1] ?? '';
  const browser =
    [
      [/Edg\//, 'Edge'],
      [/Firefox\//, 'Firefox'],
      [/Chrome\/|CriOS\//, 'Chrome'],
      [/Safari\//, 'Safari'],
    ].find(([pattern]) => (pattern as RegExp).test(ua))?.[1] ?? '';
  const parts = [browser, platform].filter(Boolean) as string[];
  return {
    label: parts.length === 2 ? `${parts[0]} on ${parts[1]}` : (parts[0] ?? 'Unknown device'),
    platform: String(platform),
    browser: String(browser),
  };
}

export interface StartedSession {
  sessionId: string;
  /** The cookie value. It exists only here and in the browser. */
  sessionToken: string;
  /** The device cookie value: the one presented, or a new one for a browser not seen before. */
  deviceKey: string;
  expiresAt: Date;
  /** The person's appearance and text size, for the cookies of the first paint (slice 2g, PR-2). */
  display: { theme: string; largeText: boolean };
}

export interface StartSessionInput {
  user: { id: string; kind: string };
  method: AuthMethod;
  deviceKey?: string | null;
  /** S-7: the session cookie the browser still sent with the sign-in; that session ends. */
  previousSessionToken?: string | null;
  client: ClientInfo;
  now?: Date;
}

/**
 * S-7 (review 04, F-05): a sign-in takes over the browser. The session whose cookie the browser still
 * sent ends (the person's own earlier one, or another person's who did not sign out), and so do the open
 * sessions of other accounts in the same browser, which the device cookie recognises. After that nothing
 * of the earlier person reaches this browser: a push needs an open session on the device (PS-1).
 */
async function endReplacedSessions(tx: Tx, input: StartSessionInput, now: Date): Promise<number> {
  const ids = new Set<string>();
  let browserProven = false;
  if (input.previousSessionToken) {
    const earlier = await tx.session.findFirst({
      where: { tokenHash: hashSecret(input.previousSessionToken), endedAt: null },
      select: { id: true, userId: true, device: { select: { deviceKeyHash: true } } },
    });
    if (earlier) ids.add(earlier.id);
    // Review 05, F-38: the device cookie alone does not end other people's sessions (it could be copied and
    // sent from elsewhere); it does when the browser also sends a session of that very device.
    // Review 06, F-04 (decision 4): only a session of ANOTHER account proves the browser. One's own session
    // (its cookie copied once with a colleague's device cookie) would let a person sign that colleague out
    // at will, from anywhere.
    browserProven = Boolean(
      earlier && earlier.userId !== input.user.id && input.deviceKey && sameHash(earlier.device.deviceKeyHash, hashSecret(input.deviceKey)),
    );
  }
  if (input.deviceKey && browserProven) {
    const others = await tx.session.findMany({
      where: { endedAt: null, userId: { not: input.user.id }, device: { deviceKeyHash: hashSecret(input.deviceKey) } },
      select: { id: true },
    });
    for (const other of others) ids.add(other.id);
  }
  let ended = 0;
  for (const id of [...ids].sort()) if (await endSession(tx, id, 'REPLACED_BY_SIGN_IN', { client: input.client, now })) ended += 1;
  return ended;
}

async function browserShown(tx: Tx, input: StartSessionInput, now: Date): Promise<boolean> {
  if (!input.deviceKey || !input.previousSessionToken) return false;
  const hash = hashSecret(input.deviceKey);
  // Review 06, F-04 (decision 4): only an OPEN session of ANOTHER account on that device proves a shared
  // browser. An ended one (a cookie kept after signing out, or copied) or one's own proves nothing.
  const earlier = await tx.session.findFirst({
    where: {
      tokenHash: hashSecret(input.previousSessionToken),
      userId: { not: input.user.id },
      OR: [{ endedAt: null }, { endedAt: now, endReason: 'REPLACED_BY_SIGN_IN' }],
      absoluteExpiresAt: { gt: now },
    },
    select: { device: { select: { deviceKeyHash: true } } },
  });
  if (!earlier || !sameHash(earlier.device.deviceKeyHash, hash)) return false;
  const own = await tx.device.findFirst({ where: { userId: input.user.id, deviceKeyHash: hash }, select: { id: true } });
  return !own;
}

export async function startSession(tx: Tx, input: StartSessionInput): Promise<StartedSession> {
  const now = input.now ?? new Date();
  // Review 06, F-10 (M3): the person first, then the sessions, as a password change, "end all sessions"
  // and removing a device do; two sign-ins of one person at once also run one after the other (F-04, S2b).
  await lockPerson(tx, input.user.id);
  const lifetimeDays = await getSetting(tx, AUTH_SETTINGS.sessionAbsoluteLifetimeDays);
  await endReplacedSessions(tx, input, now);

  let deviceKey = input.deviceKey ?? null;
  let device = deviceKey
    ? await tx.device.findFirst({ where: { userId: input.user.id, deviceKeyHash: hashSecret(deviceKey), revokedAt: null } })
    : null;
  if (device) {
    await tx.device.update({ where: { id: device.id }, data: { lastSeenAt: now, lastIp: input.client.ip } });
  } else {
    // Review 05 fixes (the open point of 1 Dec, with F-31): a shared browser keeps its device cookie when
    // the browser shows it is that browser (it also sends an open session cookie of another account on that
    // device; review 06, F-04);
    // this person gets a device of their own under the same key, so the person before is not "a new device"
    // when they come back. A device cookie alone (it could be copied, F-38) still gets a new key, and so does
    // a key of this person's own device that was taken back.
    const secret = (await browserShown(tx, input, now))
      ? { secret: deviceKey as string, hash: hashSecret(deviceKey as string) }
      : newSecret();
    deviceKey = secret.secret;
    device = await tx.device.create({
      data: {
        id: newId(),
        userId: input.user.id,
        deviceKeyHash: secret.hash,
        ...describeDevice(input.client.userAgent),
        firstSeenAt: now,
        lastSeenAt: now,
        lastIp: input.client.ip,
      },
    });
    // A new browser on an external account is worth a second look (S-6).
    await writeSecurityEvent(tx, {
      type: 'NEW_DEVICE',
      userId: input.user.id,
      deviceId: device.id,
      suspicious: EXTERNAL_KINDS.includes(input.user.kind),
      client: input.client,
      at: now,
    });
  }

  // MGMT-21 (slice 2g, PR-3): the session starts in the person's start hotel. "All hotels" is the start
  // without one; a hotel the person no longer has is ignored when the overview is read.
  const preference = await tx.userPreference.findUnique({
    where: { userId: input.user.id },
    select: { defaultUnitId: true, startAllHotels: true, theme: true, largeText: true },
  });
  const token = newSecret();
  const sessionId = newId();
  const expiresAt = new Date(now.getTime() + lifetimeDays * 86_400_000);
  await tx.session.create({
    data: {
      id: sessionId,
      userId: input.user.id,
      deviceId: device.id,
      tokenHash: token.hash,
      authMethod: input.method,
      startedAt: now,
      lastActivityAt: now,
      // Signing in is itself a fresh check: critical actions are open for the step-up window.
      stepUpAt: now,
      absoluteExpiresAt: expiresAt,
      ip: input.client.ip,
      activeUnitId: preference && !preference.startAllHotels ? preference.defaultUnitId : null,
    },
  });
  await tx.user.update({ where: { id: input.user.id }, data: { lastLoginAt: now, lockedUntil: null } });
  await writeSecurityEvent(tx, {
    type: 'LOGIN_SUCCEEDED',
    userId: input.user.id,
    sessionId,
    deviceId: device.id,
    detail: { method: input.method },
    client: input.client,
    at: now,
  });
  return {
    sessionId,
    sessionToken: token.secret,
    deviceKey: deviceKey as string,
    expiresAt,
    display: { theme: preference?.theme ?? 'SYSTEM', largeText: preference?.largeText ?? false },
  };
}

export async function endSession(
  tx: Tx,
  sessionId: string,
  reason: SessionEndReason,
  options: { endedById?: string | null; client?: ClientInfo; now?: Date } = {},
): Promise<boolean> {
  const now = options.now ?? new Date();
  const ended = await tx.session.updateMany({
    where: { id: sessionId, endedAt: null },
    data: { endedAt: now, endReason: reason, endedById: options.endedById ?? null },
  });
  if (ended.count === 0) return false;
  const session = await tx.session.findUnique({ where: { id: sessionId }, select: { userId: true, deviceId: true } });
  await writeSecurityEvent(tx, {
    type: 'SESSION_ENDED',
    userId: session?.userId,
    sessionId,
    deviceId: session?.deviceId,
    detail: { reason },
    client: options.client,
    at: now,
  });
  // A "view as user" running in this session ends with it (V-5).
  await closeViewsOfSession(tx, sessionId, now, options.client);
  return true;
}

export interface SessionState {
  sessionId: string;
  userId: string;
  locked: boolean;
  /** When the session was locked; null while it is not. */
  lockedAt: Date | null;
  authMethod: AuthMethod;
  /** An external account that came in by password although a passkey is required: only security setup (A-12). */
  restricted: boolean;
  activeUnitId: string | null;
  stepUpAt: Date | null;
  viewAsSessionId: string | null;
  lockAfterMinutes: number;
  user: { displayName: string; kind: string; locale: string; passkeyRequired: boolean };
}

export interface AuthenticateOptions {
  /** Polling and refetching don't count as activity (header `X-Activity: background`). */
  background?: boolean;
  /** The lock screen's own calls and sign-out work on a locked session. */
  allowLocked?: boolean;
  /** Security setup works on a restricted session. */
  allowRestricted?: boolean;
  client?: ClientInfo;
  now?: Date;
}

/** How often an active session's last-activity time is written; the lock only needs minute precision. */
const ACTIVITY_WRITE_INTERVAL_MS = 15_000;

/**
 * Whose session a cookie names, when that session is open; null otherwise. Changes nothing (no activity
 * counted, nothing ended): for the page failure hook, which only notes who met the failure (ER-10).
 */
export async function sessionUserId(sessionToken: string | null | undefined, now: Date = new Date()): Promise<string | null> {
  if (!sessionToken) return null;
  const session = await authTx((tx) =>
    tx.session.findUnique({
      where: { tokenHash: hashSecret(sessionToken) },
      select: { userId: true, endedAt: true, absoluteExpiresAt: true },
    }),
  );
  return session && !session.endedAt && now < session.absoluteExpiresAt ? session.userId : null;
}

/**
 * Resolves the session cookie. Ends an expired session, locks an idle one, and refuses what the
 * session's state does not allow (permissions §d step 0).
 */
export async function authenticateSession(
  sessionToken: string | null | undefined,
  options: AuthenticateOptions = {},
): Promise<SessionState> {
  if (!sessionToken) throw new AppError('UNAUTHENTICATED', 401, 'Please sign in.');
  const now = options.now ?? new Date();

  const outcome = await authTx(async (tx) => {
    const session = await tx.session.findUnique({
      where: { tokenHash: hashSecret(sessionToken) },
      include: { user: { select: { displayName: true, kind: true, locale: true, passkeyRequired: true, status: true } } },
    });
    if (!session || session.endedAt) return { error: new AppError('UNAUTHENTICATED', 401, 'Please sign in.') };
    if (now >= session.absoluteExpiresAt) {
      await endSession(tx, session.id, 'EXPIRED', { client: options.client, now });
      return { error: new AppError('UNAUTHENTICATED', 401, 'Your session has ended. Please sign in again.') };
    }
    if (session.user.status !== 'ACTIVE') {
      await endSession(tx, session.id, 'ACCOUNT_DEACTIVATED', { client: options.client, now });
      return { error: new AppError('ACCOUNT_DEACTIVATED', 403, 'This account is not active.') };
    }

    const lockAfterMinutes = await getSetting(tx, AUTH_SETTINGS.sessionLockAfterMinutes);
    let locked = session.lockedAt !== null;
    let lockedAt = session.lockedAt;
    if (!locked && now.getTime() - session.lastActivityAt.getTime() >= lockAfterMinutes * 60_000) {
      await tx.session.update({ where: { id: session.id }, data: { lockedAt: now } });
      await writeSecurityEvent(tx, {
        type: 'SESSION_LOCKED',
        userId: session.userId,
        sessionId: session.id,
        deviceId: session.deviceId,
        client: options.client,
        at: now,
      });
      locked = true;
      lockedAt = now;
    }
    if (!locked && !options.background && now.getTime() - session.lastActivityAt.getTime() >= ACTIVITY_WRITE_INTERVAL_MS) {
      await tx.session.update({ where: { id: session.id }, data: { lastActivityAt: now } });
    }

    const state: SessionState = {
      sessionId: session.id,
      userId: session.userId,
      locked,
      lockedAt,
      authMethod: session.authMethod,
      restricted: session.user.passkeyRequired && session.authMethod !== 'PASSKEY',
      activeUnitId: session.activeUnitId,
      stepUpAt: session.stepUpAt,
      viewAsSessionId: session.viewAsSessionId,
      lockAfterMinutes,
      user: {
        displayName: session.user.displayName,
        kind: session.user.kind,
        locale: session.user.locale,
        passkeyRequired: session.user.passkeyRequired,
      },
    };
    return { state };
  });

  if ('error' in outcome) throw outcome.error;
  const { state } = outcome;
  if (state.locked && !options.allowLocked) throw new AppError('SESSION_LOCKED', 423, 'Your session is locked. Unlock it to continue.');
  if (state.restricted && !options.allowRestricted && !options.allowLocked) {
    throw new AppError('PASSKEY_REQUIRED', 403, 'Register a passkey to continue; the password is only for recovery.');
  }
  return state;
}

/** Marks the session as re-authenticated: unlocks it, or renews the step-up window. */
export async function markReauthenticated(
  tx: Tx,
  session: { sessionId: string; userId: string; locked: boolean },
  client: ClientInfo | undefined,
  now: Date,
): Promise<void> {
  if (session.locked) {
    await tx.session.update({
      where: { id: session.sessionId },
      data: { lockedAt: null, unlockedAt: now, lastActivityAt: now, failedUnlockAttempts: 0, stepUpAt: now },
    });
    await writeSecurityEvent(tx, { type: 'SESSION_UNLOCKED', userId: session.userId, sessionId: session.sessionId, client, at: now });
  } else {
    await tx.session.update({ where: { id: session.sessionId }, data: { stepUpAt: now, lastActivityAt: now, failedUnlockAttempts: 0 } });
  }
}

const signedOut = () => new AppError('UNAUTHENTICATED', 401, 'Please sign in.');

/**
 * T-5 (review 02, F-02): every password or passkey check inside a session starts here. It locks the
 * session's row, so checks for one session run one after the other, and refuses when the session has
 * ended. Lock, then look, then count, then test: of guesses sent at the same moment only as many as
 * the limit allows are ever tested, and after the end every guess gets this same answer.
 */
export async function lockOpenSession(tx: Tx, sessionId: string): Promise<AppError | null> {
  const rows = await tx.$queryRaw<{ ended: boolean }[]>`
    SELECT ended_at IS NOT NULL AS ended FROM sessions WHERE id = ${sessionId}::uuid FOR UPDATE`;
  return rows[0] && !rows[0].ended ? null : signedOut();
}

/**
 * Counts a wrong attempt on the lock screen or a step-up. After the allowed number the session ends
 * and a full sign-in is needed (A-10). Returns the error to throw once the transaction has committed.
 */
export async function countFailedReauthentication(
  tx: Tx,
  session: { sessionId: string; userId: string },
  client: ClientInfo | undefined,
  now: Date,
): Promise<AppError> {
  const allowed = await getSetting(tx, AUTH_SETTINGS.unlockMaxFailedAttempts);
  const updated = await tx.session.update({
    where: { id: session.sessionId },
    data: { failedUnlockAttempts: { increment: 1 } },
    select: { failedUnlockAttempts: true },
  });
  const left = allowed - updated.failedUnlockAttempts;
  if (left <= 0) {
    await endSession(tx, session.sessionId, 'UNLOCK_FAILED', { client, now });
    return new AppError('UNLOCK_ATTEMPTS_EXHAUSTED', 401, 'Too many wrong attempts. Please sign in again.');
  }
  return new AppError('INVALID_CREDENTIALS', 422, 'That was not correct.', [
    { field: 'attemptsLeft', code: String(left), message: `${left} attempts left` },
  ]);
}

/** A critical action needs a recent passkey or password check (A-21). */
export async function requireStepUp(tx: Tx, session: Pick<SessionState, 'stepUpAt'>, now: Date = new Date()): Promise<void> {
  const validMinutes = await getSetting(tx, AUTH_SETTINGS.stepUpValidMinutes);
  if (!session.stepUpAt || now.getTime() - session.stepUpAt.getTime() > validMinutes * 60_000) {
    throw new AppError('STEP_UP_REQUIRED', 403, 'Please confirm with your passkey or password first.');
  }
}

export async function stepUpValidUntil(tx: Tx, now: Date): Promise<Date> {
  return new Date(now.getTime() + (await getSetting(tx, AUTH_SETTINGS.stepUpValidMinutes)) * 60_000);
}

/** Sign-out: ends the session. Signing out twice is fine (A-22). */
export async function signOut(sessionToken: string | null | undefined, client?: ClientInfo): Promise<void> {
  if (!sessionToken) return;
  await authTx(async (tx) => {
    const session = await tx.session.findUnique({ where: { tokenHash: hashSecret(sessionToken) }, select: { id: true } });
    if (session) await endSession(tx, session.id, 'LOGOUT', { client });
  });
}
