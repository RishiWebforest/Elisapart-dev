// Sessions and devices of other people (SA-07; foundation plan S-1…S-6, AUTH-04).
// Who sees whom: a holder of admin.sessions_manage sees the accounts whose only grants are in the
// units where they hold that right. Accounts with wider grants (a unit group, all hotels, group-wide)
// or with no grant at all are visible at group level only. An admin never sees or sends a password.
import { inOrder, withScope, type Tx } from '../../db/scope';
import { lockPerson } from '../../platform/locks';
import { writeAudit } from '../../platform/audit/audit.service';
import { AppError } from '../../platform/errors';
import { notify } from '../../platform/notifications/notify';
import { decodeCursor, encodeCursor } from '../../platform/lists';
import { authorize, can } from '../../platform/rights/engine/authorize';
import { assertUserVisible, managedUnits as unitsManaged, visibleUsersWhere } from '../../platform/rights/visibility';
import { actorOf, scopeOf } from '../../platform/rights/engine/context';
import { protectFields, type HiddenField } from '../../platform/rights/engine/fields';
import type { AuthContext } from '../../platform/rights/engine/types';
import { revokeDevice } from './account.service';
import type { ClientInfo } from './events';
import { endSession } from './session.service';
import { endSessionsOf } from './tokens.service';

const KEY = 'admin.sessions_manage';
const notFound = () => new AppError('NOT_FOUND', 404, 'This record does not exist.');

const managedUnits = (ctx: AuthContext) => unitsManaged(ctx, KEY);
const visibleUsers = (ctx: AuthContext, now: Date) => visibleUsersWhere(ctx, KEY, now);
const assertVisible = (tx: Tx, ctx: AuthContext, userId: string, access: 'read' | 'write') =>
  assertUserVisible(tx, ctx, KEY, userId, access);

const ipProtection = <T extends { userId: string | null }>(paths: readonly (keyof T & string)[]) => ({
  fieldKey: 'identity.security.ip',
  paths,
  // The reader reaches these accounts through `admin.sessions_manage` in their hotels (assertVisible); the
  // field asks for the right in any hotel (review 05, F-01: only where it is meant).
  subject: (row: T) => ({ unitId: null, subjectUserId: row.userId, anyUnit: true }),
});

export interface UserSessionsView {
  user: { id: string; displayName: string; kind: string };
  sessions: Record<string, unknown>[];
  devices: Record<string, unknown>[];
  events: Record<string, unknown>[];
  /** LS-3: set when older events exist; `listSecurityEvents` goes on from it. */
  eventsNextCursor: string | null;
  hiddenFields: HiddenField[];
  /** The reader also has the user list (SA-04): the breadcrumb may link to it. */
  mayViewUsers: boolean;
}

const EVENTS_FIRST = 50;

/** Open sessions, known devices and the newest 50 security events of one account (older ones: `listSecurityEvents`). */
export async function userSessions(ctx: AuthContext, userId: string): Promise<UserSessionsView> {
  return withScope(scopeOf(ctx), async (tx) => {
    await assertVisible(tx, ctx, userId, 'read');
    const user = await tx.user.findUniqueOrThrow({ where: { id: userId }, select: { id: true, displayName: true, kind: true } });
    const [sessions, devices, loaded] = await inOrder([
      () =>
        tx.session.findMany({
          where: { userId, endedAt: null },
          include: { device: { select: { label: true, browser: true, platform: true } } },
          orderBy: { lastActivityAt: 'desc' },
        }),
      () => tx.device.findMany({ where: { userId, revokedAt: null }, orderBy: { lastSeenAt: 'desc' } }),
      () => tx.securityEvent.findMany({ where: { userId }, orderBy: [{ occurredAt: 'desc' }, { id: 'desc' }], take: EVENTS_FIRST + 1 }),
    ]);
    // LS-3: the screen loads older events with `listSecurityEvents` from this marker on.
    const events = loaded.slice(0, EVENTS_FIRST);
    const lastEvent = events.at(-1);
    const s = await protectFields(
      tx,
      ctx,
      sessions.map((row) => ({
        id: row.id,
        userId: row.userId,
        device: row.device.label,
        browser: row.device.browser,
        platform: row.device.platform,
        authMethod: row.authMethod,
        startedAt: row.startedAt,
        lastActivityAt: row.lastActivityAt,
        locked: row.lockedAt !== null,
        ip: row.ip,
      })),
      [ipProtection(['ip'])],
    );
    const d = await protectFields(
      tx,
      ctx,
      devices.map((row) => ({
        id: row.id,
        userId: row.userId,
        label: row.label,
        firstSeenAt: row.firstSeenAt,
        lastSeenAt: row.lastSeenAt,
        lastIp: row.lastIp,
      })),
      [ipProtection(['lastIp'])],
    );
    const e = await protectFields(tx, ctx, events.map(eventRow), [ipProtection(['ip', 'userAgent'])]);
    return {
      user,
      sessions: s.rows,
      devices: d.rows,
      events: e.rows,
      eventsNextCursor: loaded.length > EVENTS_FIRST && lastEvent ? encodeCursor(lastEvent.occurredAt, lastEvent.id) : null,
      hiddenFields: [...s.hiddenFields, ...d.hiddenFields, ...e.hiddenFields],
      mayViewUsers: await can(tx, ctx, 'admin.users_view', { unitId: 'ANY', access: 'read' }),
    };
  });
}

const eventRow = (row: {
  id: string;
  occurredAt: Date;
  userId: string | null;
  emailAttempted: string | null;
  type: string;
  suspicious: boolean;
  ip: string | null;
  userAgent: string | null;
  detail: unknown;
}) => ({
  id: row.id,
  occurredAt: row.occurredAt,
  userId: row.userId,
  emailAttempted: row.emailAttempted,
  type: row.type,
  suspicious: row.suspicious,
  ip: row.ip,
  userAgent: row.userAgent,
  detail: row.detail,
});

/** The security log, newest first. Events without an account (unknown addresses) are group level. */
export async function listSecurityEvents(
  ctx: AuthContext,
  query: { userId?: string; suspicious?: boolean; cursor?: string; limit?: number },
): Promise<{ events: Record<string, unknown>[]; nextCursor: string | null; hiddenFields: HiddenField[] }> {
  return withScope(scopeOf(ctx), async (tx) => {
    await authorize(tx, ctx, KEY, { unitId: 'ANY', access: 'read' });
    const limit = Math.min(query.limit ?? 50, 200);
    const after = query.cursor ? decodeCursor(query.cursor) : null;
    const managed = managedUnits(ctx);
    // Review 10 (F-01, decision 2): a reception phone's events (no account) are listed to who manages the sessions in
    // the phone's hotel, as well as the group's events to who manages them everywhere.
    const phones = managed.all
      ? []
      : (await tx.kioskDevice.findMany({ where: { unitId: { in: managed.unitIds } }, select: { id: true } })).map((row) => row.id);
    const rows = await tx.securityEvent.findMany({
      where: {
        ...(query.userId ? { userId: query.userId } : {}),
        ...(query.suspicious !== undefined ? { suspicious: query.suspicious } : {}),
        ...(managed.all
          ? {}
          : { AND: [{ OR: [{ user: visibleUsers(ctx, ctx.now) }, ...(phones.length > 0 ? [{ kioskDeviceId: { in: phones } }] : [])] }] }),
        ...(after ? { OR: [{ occurredAt: { lt: after.at } }, { occurredAt: after.at, id: { lt: after.id } }] } : {}),
      },
      orderBy: [{ occurredAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
    });
    const page = rows.slice(0, limit);
    const { rows: events, hiddenFields } = await protectFields(tx, ctx, page.map(eventRow), [ipProtection(['ip', 'userAgent'])]);
    const last = page.at(-1);
    return { events, nextCursor: rows.length > limit && last ? encodeCursor(last.occurredAt, last.id) : null, hiddenFields };
  });
}

async function audit(
  tx: Tx,
  ctx: AuthContext,
  userId: string,
  what: string,
  detail: Record<string, unknown>,
  reason?: string,
): Promise<void> {
  await writeAudit(tx, actorOf(ctx), {
    unitId: null,
    module: 'admin',
    entityType: 'User',
    entityId: userId,
    action: 'UPDATE',
    changes: [{ field: what, old: null, new: detail }],
    reason,
  });
}

/** Ends one session of another person. Ending an already ended one changes nothing (S-2). */
export async function adminEndSession(ctx: AuthContext, sessionId: string, client: ClientInfo): Promise<void> {
  await withScope(scopeOf(ctx), async (tx) => {
    const session = await tx.session.findUnique({ where: { id: sessionId }, select: { userId: true } });
    if (!session) throw notFound();
    await assertVisible(tx, ctx, session.userId, 'write');
    if (await endSession(tx, sessionId, 'ENDED_BY_ADMIN', { endedById: ctx.principal.userId, client, now: ctx.now })) {
      await audit(tx, ctx, session.userId, 'session ended', { sessionId });
    }
  });
}

/** "End all sessions": every session of the person, except the admin's own current one (S-3). */
export async function adminEndAllSessions(
  ctx: AuthContext,
  userId: string,
  client: ClientInfo,
  reason?: string,
): Promise<{ ended: number }> {
  return withScope(scopeOf(ctx), async (tx) => {
    await assertVisible(tx, ctx, userId, 'write');
    const ended = await endSessionsOf(tx, userId, 'ENDED_BY_ADMIN', {
      exceptSessionId: userId === ctx.principal.userId ? ctx.sessionId : undefined,
      endedById: ctx.principal.userId,
      client,
      now: ctx.now,
    });
    if (ended > 0) {
      await audit(tx, ctx, userId, 'all sessions ended', { ended }, reason);
      // SA-07 "the person is notified" (slice 2b); not when the admin ends their own other sessions.
      await notify(tx, {
        event: 'account.sessions.ended',
        recordType: 'User',
        recordId: userId,
        unitId: null,
        recipients: { users: [userId] },
        actorUserId: ctx.principal.userId,
        params: { actor: ctx.principal.displayName },
      });
    }
    return { ended };
  });
}

/** Forgets one of another person's devices; its sessions end (S-4). */
export async function adminRevokeDevice(ctx: AuthContext, deviceId: string, client: ClientInfo): Promise<void> {
  await withScope(scopeOf(ctx), async (tx) => {
    const device = await tx.device.findFirst({ where: { id: deviceId, revokedAt: null }, select: { userId: true, label: true } });
    if (!device) throw notFound();
    await assertVisible(tx, ctx, device.userId, 'write');
    await lockPerson(tx, device.userId);
    await revokeDevice(tx, deviceId, ctx.principal.userId, client, ctx.now);
    await audit(tx, ctx, device.userId, 'device removed', { deviceId, label: device.label });
  });
}
