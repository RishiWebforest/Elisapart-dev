// A person's own security page (COM-04; foundation plan A-17, A-19…A-22 and the account routes of B4).
// Everything here acts on the signed-in person's own account, so no permission is involved: the
// session is the authority, and critical changes also need a recent check (step-up).
import { inOrder, withScope, type Tx } from '../../db/scope';
import { lockPerson } from '../../platform/locks';
import { AppError } from '../../platform/errors';
import { enqueue, QUEUES } from '../../platform/jobs';
import { scopeOf } from '../../platform/rights/engine/context';
import type { AuthContext } from '../../platform/rights/engine/types';
import { verifyPassword } from './crypto';
import { writeSecurityEvent, type ClientInfo } from './events';
import { authTx, countFailedReauthentication, endSession, lockOpenSession, requireStepUp, type SessionState } from './session.service';
import { assertNewPassword, endSessionsOf, setPassword } from './tokens.service';

const notFound = () => new AppError('NOT_FOUND', 404, 'This record does not exist.');

export interface AccountSecurity {
  passkeys: { id: string; name: string; createdAt: Date; lastUsedAt: Date | null; synced: boolean }[];
  password: { set: boolean; changedAt: Date | null };
  passkeyRequired: boolean;
  sessions: {
    id: string;
    current: boolean;
    locked: boolean;
    device: string;
    browser: string;
    platform: string;
    authMethod: string;
    startedAt: Date;
    lastActivityAt: Date;
    ip: string | null;
  }[];
  devices: { id: string; label: string; firstSeenAt: Date; lastSeenAt: Date; lastIp: string | null; current: boolean }[];
}

/** Passkeys, password state, open sessions and known devices of the signed-in person. Own IPs are shown. */
export async function accountSecurity(session: SessionState): Promise<AccountSecurity> {
  return authTx(async (tx) => {
    const [passkeys, password, sessions, devices] = await inOrder([
      () => tx.passkeyCredential.findMany({ where: { userId: session.userId, revokedAt: null }, orderBy: { createdAt: 'asc' } }),
      () => tx.passwordCredential.findUnique({ where: { userId: session.userId }, select: { changedAt: true } }),
      () =>
        tx.session.findMany({
          where: { userId: session.userId, endedAt: null },
          include: { device: { select: { label: true, browser: true, platform: true } } },
          orderBy: { lastActivityAt: 'desc' },
        }),
      () => tx.device.findMany({ where: { userId: session.userId, revokedAt: null }, orderBy: { lastSeenAt: 'desc' } }),
    ]);
    const currentDeviceId = sessions.find((s) => s.id === session.sessionId)?.deviceId;
    return {
      passkeys: passkeys.map((p) => ({ id: p.id, name: p.name, createdAt: p.createdAt, lastUsedAt: p.lastUsedAt, synced: p.backedUp })),
      password: { set: password !== null, changedAt: password?.changedAt ?? null },
      passkeyRequired: session.user.passkeyRequired,
      sessions: sessions.map((s) => ({
        id: s.id,
        current: s.id === session.sessionId,
        locked: s.lockedAt !== null,
        device: s.device.label,
        browser: s.device.browser,
        platform: s.device.platform,
        authMethod: s.authMethod,
        startedAt: s.startedAt,
        lastActivityAt: s.lastActivityAt,
        ip: s.ip,
      })),
      devices: devices.map((d) => ({
        id: d.id,
        label: d.label,
        firstSeenAt: d.firstSeenAt,
        lastSeenAt: d.lastSeenAt,
        lastIp: d.lastIp,
        current: d.id === currentDeviceId,
      })),
    };
  });
}

const ownPasskey = (tx: Tx, session: SessionState, id: string) =>
  tx.passkeyCredential.findFirst({ where: { id, userId: session.userId, revokedAt: null } });

export async function renamePasskey(session: SessionState, id: string, name: string): Promise<{ id: string; name: string }> {
  return authTx(async (tx) => {
    if (!(await ownPasskey(tx, session, id))) throw notFound();
    await tx.passkeyCredential.update({ where: { id }, data: { name } });
    return { id, name };
  });
}

/** Removing the last passkey is allowed for internal accounts and refused where a passkey is required (A-19). */
export async function removePasskey(session: SessionState, id: string, client: ClientInfo, now: Date = new Date()): Promise<void> {
  await authTx(async (tx) => {
    // Lock, then read: two passkeys removed at the same moment cannot both be "not the last one".
    await lockPerson(tx, session.userId);
    await requireStepUp(tx, session, now);
    const passkey = await ownPasskey(tx, session, id);
    if (!passkey) throw notFound();
    const remaining = await tx.passkeyCredential.count({ where: { userId: session.userId, revokedAt: null, id: { not: id } } });
    if (remaining === 0 && session.user.passkeyRequired) {
      throw new AppError('LAST_PASSKEY_REQUIRED', 409, 'This account needs a passkey. Register another one before removing this one.');
    }
    await tx.passkeyCredential.update({ where: { id }, data: { revokedAt: now, revokedById: session.userId } });
    await writeSecurityEvent(tx, {
      type: 'PASSKEY_REMOVED',
      userId: session.userId,
      sessionId: session.sessionId,
      detail: { passkeyId: id, name: passkey.name },
      client,
      at: now,
    });
  });
}

/**
 * Changing the password needs the current one. Setting a first password needs a recent check
 * instead. Every other session of the person ends (A-17).
 */
export async function changePassword(
  session: SessionState,
  input: { currentPassword?: string; password: string; passwordRepeat: string; endOtherSessions?: boolean },
  client: ClientInfo,
  now: Date = new Date(),
): Promise<{ endedSessions: number }> {
  // A wrong guess must be counted even though the call fails: the transaction returns the error and
  // commits, and the error is thrown afterwards (as sign-in and the lock screen do).
  const outcome = await authTx(async (tx): Promise<{ error: AppError } | { endedSessions: number }> => {
    // The person before the session (platform/locks.ts): two windows of one person, or this and an
    // admin who ends all sessions, then wait for each other instead of ending in a deadlock (review 03, F-19).
    await lockPerson(tx, session.userId);
    const credential = await tx.passwordCredential.findUnique({ where: { userId: session.userId } });
    if (credential) {
      // T-5 (review 02, F-02): one check at a time per session, and none once it has ended.
      const over = await lockOpenSession(tx, session.sessionId);
      if (over) return { error: over };
      const correct = Boolean(input.currentPassword) && (await verifyPassword(credential.hash, input.currentPassword ?? ''));
      if (!correct) {
        // T-3 (review 01, F-06): logged, counted against the lock screen's limit, and at the limit
        // the session ends. There is no event type of its own yet; `detail.at` tells it apart.
        await writeSecurityEvent(tx, {
          type: 'LOGIN_FAILED',
          userId: session.userId,
          sessionId: session.sessionId,
          detail: { at: 'PASSWORD_CHANGE' },
          client,
          at: now,
        });
        await countFailedReauthentication(tx, session, client, now);
        return {
          error: new AppError('CURRENT_PASSWORD_WRONG', 422, 'The current password is not correct.', [
            { field: 'currentPassword', code: 'invalid', message: 'Not correct' },
          ]),
        };
      }
      await tx.session.update({ where: { id: session.sessionId }, data: { failedUnlockAttempts: 0 } });
    } else {
      await requireStepUp(tx, session, now);
    }
    await assertNewPassword(tx, input.password, input.passwordRepeat);
    await setPassword(tx, session.userId, input.password, now);
    // The design offers a checkbox, on by default (COM-04 "change password" dialog).
    const endedSessions =
      input.endOtherSessions === false
        ? 0
        : await endSessionsOf(tx, session.userId, 'ENDED_BY_USER', {
            exceptSessionId: session.sessionId,
            endedById: session.userId,
            client,
            now,
          });
    await writeSecurityEvent(tx, { type: 'PASSWORD_CHANGED', userId: session.userId, sessionId: session.sessionId, client, at: now });
    await enqueue(tx, QUEUES.mailSend, { kind: 'PASSWORD_CHANGED', userId: session.userId });
    return { endedSessions };
  });
  if ('error' in outcome) throw outcome.error;
  return outcome;
}

/** Ends one of the person's own sessions; ending the current one signs out. */
export async function endOwnSession(session: SessionState, id: string, client: ClientInfo): Promise<void> {
  await authTx(async (tx) => {
    const target = await tx.session.findFirst({ where: { id, userId: session.userId }, select: { id: true } });
    if (!target) throw notFound();
    await endSession(tx, id, 'ENDED_BY_USER', { endedById: session.userId, client });
  });
}

export async function endOtherSessions(session: SessionState, client: ClientInfo): Promise<{ ended: number }> {
  return authTx(async (tx) => ({
    ended: await endSessionsOf(tx, session.userId, 'ENDED_BY_USER', {
      exceptSessionId: session.sessionId,
      endedById: session.userId,
      client,
    }),
  }));
}

/** Forgets a device: its sessions end and its key no longer identifies it (S-4). The caller holds the person's lock. */
export async function revokeDevice(
  tx: Tx,
  deviceId: string,
  revokedById: string,
  client: ClientInfo | undefined,
  now: Date,
): Promise<number> {
  const sessions = await tx.session.findMany({ where: { deviceId, endedAt: null }, select: { id: true } });
  for (const s of sessions) await endSession(tx, s.id, 'DEVICE_REMOVED', { endedById: revokedById, client, now });
  await tx.device.update({ where: { id: deviceId }, data: { revokedAt: now, revokedById } });
  return sessions.length;
}

export async function removeOwnDevice(session: SessionState, id: string, client: ClientInfo, now: Date = new Date()): Promise<void> {
  await authTx(async (tx) => {
    await lockPerson(tx, session.userId);
    const device = await tx.device.findFirst({ where: { id, userId: session.userId, revokedAt: null }, select: { id: true } });
    if (!device) throw notFound();
    await revokeDevice(tx, id, session.userId, client, now);
  });
}

export interface PreferencesInput {
  locale?: string;
  theme?: 'SYSTEM' | 'LIGHT' | 'DARK';
  defaultUnitId?: string | null;
  startAllHotels?: boolean;
  /** N-3. "Department head" is offered from step 3, with the departments a person heads. */
  displayFilter?: 'PERSONAL' | 'ADMIN';
  /** PLAT-54 (slice 2g): the larger type scale. */
  largeText?: boolean;
}

export async function updatePreferences(
  session: SessionState,
  ctx: AuthContext,
  input: PreferencesInput,
): Promise<{
  locale: string;
  theme: string;
  largeText: boolean;
  defaultUnitId: string | null;
  startAllHotels: boolean;
  displayFilter: string;
}> {
  return authTx(async (tx) => {
    // X-13: the person stands for their preferences and is locked first; two changes at once keep both.
    await lockPerson(tx, session.userId);
    if (input.locale !== undefined) {
      const locale = await tx.locale.findFirst({ where: { code: input.locale, enabled: true } });
      if (!locale)
        throw new AppError('VALIDATION_ERROR', 400, 'This language is not available.', [
          { field: 'locale', code: 'not_available', message: 'Not available' },
        ]);
      await tx.user.update({ where: { id: session.userId }, data: { locale: input.locale } });
    }
    if (input.defaultUnitId && !ctx.grants.unitIds.includes(input.defaultUnitId))
      throw new AppError('UNIT_OUT_OF_SCOPE', 403, 'This hotel is not in your area.');
    if (input.startAllHotels && ctx.grants.unitIds.length < 2)
      throw new AppError('UNIT_OUT_OF_SCOPE', 403, '"All Hotels" needs at least two hotels.');
    const data = {
      ...(input.theme !== undefined ? { theme: input.theme } : {}),
      ...(input.defaultUnitId !== undefined ? { defaultUnitId: input.defaultUnitId } : {}),
      ...(input.startAllHotels !== undefined ? { startAllHotels: input.startAllHotels } : {}),
      ...(input.displayFilter !== undefined ? { displayFilter: input.displayFilter } : {}),
      ...(input.largeText !== undefined ? { largeText: input.largeText } : {}),
    };
    const preference = await tx.userPreference.upsert({
      where: { userId: session.userId },
      create: { userId: session.userId, ...data },
      update: data,
    });
    const user = await tx.user.findUniqueOrThrow({ where: { id: session.userId }, select: { locale: true } });
    return {
      locale: user.locale,
      theme: preference.theme,
      largeText: preference.largeText,
      defaultUnitId: preference.defaultUnitId,
      startAllHotels: preference.startAllHotels,
      displayFilter: preference.displayFilter,
    };
  });
}

/** The nightly `auth.cleanup` job: spent challenges and links go, sessions past their lifetime end. */
export async function cleanupAuth(now: Date = new Date()): Promise<{ challenges: number; tokens: number; sessionsEnded: number }> {
  return authTx(async (tx) => {
    const dayAgo = new Date(now.getTime() - 86_400_000);
    const challenges = await tx.authChallenge.deleteMany({ where: { OR: [{ expiresAt: { lt: now } }, { usedAt: { not: null } }] } });
    // Links stay a day after use or expiry, so "link already used" can still be told from "unknown".
    const tokens = await tx.accountToken.deleteMany({ where: { OR: [{ expiresAt: { lt: dayAgo } }, { usedAt: { lt: dayAgo } }] } });
    const expired = await tx.session.findMany({ where: { endedAt: null, absoluteExpiresAt: { lte: now } }, select: { id: true } });
    for (const s of expired) await endSession(tx, s.id, 'EXPIRED', { now });
    return { challenges: challenges.count, tokens: tokens.count, sessionsEnded: expired.length };
  });
}

export interface AccountProfile {
  displayName: string;
  firstName: string;
  lastName: string;
  email: string;
  organisationName: string | null;
  kind: string;
  /** Since when the account exists (COM-21 "stored since"). */
  createdAt: string;
  /** PR-1: the roles the person holds today, with where. */
  roles: {
    role: { key: string; name: { de: string; en?: string } };
    scope: 'UNIT' | 'UNIT_GROUP' | 'ALL_HOTELS' | 'GROUP_WIDE';
    unit: string | null;
    unitGroup: string | null;
  }[];
  preferences: {
    locale: string;
    theme: string;
    largeText: boolean;
    defaultUnitId: string | null;
    startAllHotels: boolean;
    displayFilter: string;
  };
}

/** COM-20 (slice 2g, PR-1): the person's own account, read only, with their settings. */
export async function accountProfile(session: SessionState, ctx: AuthContext): Promise<AccountProfile> {
  // Hotel names are read with the person's own reach (the auth transaction sees no hotel).
  const units = new Map(
    (await withScope(scopeOf(ctx), (tx) => tx.unit.findMany({ select: { id: true, shortName: true } }))).map((unit) => [
      unit.id,
      unit.shortName,
    ]),
  );
  return authTx(async (tx) => {
    const user = await tx.user.findUniqueOrThrow({
      where: { id: session.userId },
      select: {
        displayName: true,
        firstName: true,
        lastName: true,
        email: true,
        organisationName: true,
        kind: true,
        createdAt: true,
        locale: true,
      },
    });
    const assignments = await tx.roleAssignment.findMany({
      where: { userId: session.userId, endedAt: null, validFrom: { lte: ctx.now }, OR: [{ validTo: null }, { validTo: { gt: ctx.now } }] },
      select: {
        scopeType: true,
        role: { select: { key: true, name: true } },
        scopeUnitId: true,
        scopeUnitGroup: { select: { name: true } },
      },
      orderBy: [{ scopeType: 'desc' }, { validFrom: 'asc' }],
    });
    const preference = await tx.userPreference.findUnique({ where: { userId: session.userId } });
    return {
      displayName: user.displayName,
      firstName: user.firstName,
      lastName: user.lastName,
      email: user.email,
      organisationName: user.organisationName,
      kind: user.kind,
      createdAt: user.createdAt.toISOString(),
      roles: assignments.map((row) => ({
        role: { key: row.role.key, name: row.role.name as { de: string; en?: string } },
        scope: row.scopeType,
        unit: row.scopeUnitId ? (units.get(row.scopeUnitId) ?? null) : null,
        unitGroup: row.scopeUnitGroup?.name ?? null,
      })),
      preferences: {
        locale: user.locale,
        theme: preference?.theme ?? 'SYSTEM',
        largeText: preference?.largeText ?? false,
        defaultUnitId: preference?.defaultUnitId ?? null,
        startAllHotels: preference?.startAllHotels ?? false,
        displayFilter: preference?.displayFilter ?? 'ADMIN',
      },
    };
  });
}
