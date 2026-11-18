// Sessions and devices of other people (SA-07; foundation plan S-1…S-6, AUTH-04).
// Who sees whom: a holder of admin.sessions_manage sees the accounts whose only grants are in the
// units where they hold that right. Accounts with wider grants (a unit group, all hotels, group-wide)
// or with no grant at all are visible at group level only. An admin never sees or sends a password.
import { withScope, type Tx } from '../../db/scope';
import { writeAudit } from '../../platform/audit/audit.service';
import { AppError } from '../../platform/errors';
import { authorize } from '../../platform/rights/engine/authorize';
import { actorOf, scopeOf } from '../../platform/rights/engine/context';
import { protectFields, type HiddenField } from '../../platform/rights/engine/fields';
import type { AuthContext } from '../../platform/rights/engine/types';
import { revokeDevice } from './account.service';
import type { ClientInfo } from './events';
import { endSession } from './session.service';
import { endSessionsOf } from './tokens.service';

const KEY = 'admin.sessions_manage';
const notFound = () => new AppError('NOT_FOUND', 404, 'This record does not exist.');

/** Units where the actor manages sessions; `all` when they do so at group level. */
function managedUnits(ctx: AuthContext): { all: boolean; unitIds: string[] } {
  const unitIds = [...ctx.grants.units].filter(([, map]) => (map.get(KEY)?.missing.length ?? 1) === 0).map(([unitId]) => unitId);
  return { all: ctx.grants.groupLevel && unitIds.length > 0, unitIds };
}

/** The accounts the actor may see, as a Prisma filter on User. */
function visibleUsers(ctx: AuthContext, now: Date): Record<string, unknown> {
  const managed = managedUnits(ctx);
  if (managed.all) return {};
  const active = {
    validFrom: { lte: now },
    AND: [{ OR: [{ validTo: null }, { validTo: { gt: now } }] }, { OR: [{ endedAt: null }, { endedAt: { gt: now } }] }],
  };
  return {
    roleAssignments: { some: { ...active, scopeType: 'UNIT', scopeUnitId: { in: managed.unitIds } } },
    NOT: { roleAssignments: { some: { ...active, OR: [{ scopeType: { not: 'UNIT' } }, { scopeUnitId: { notIn: managed.unitIds } }] } } },
  };
}

async function assertVisible(tx: Tx, ctx: AuthContext, userId: string, access: 'read' | 'write'): Promise<void> {
  await authorize(tx, ctx, KEY, { unitId: 'ANY', access });
  const user = await tx.user.findFirst({
    where: { id: userId, kind: { not: 'SYSTEM' }, ...visibleUsers(ctx, ctx.now) },
    select: { id: true },
  });
  if (!user) throw notFound();
}

const ipProtection = <T extends { userId: string | null }>(paths: readonly (keyof T & string)[]) => ({
  fieldKey: 'identity.security.ip',
  paths,
  subject: (row: T) => ({ unitId: null, subjectUserId: row.userId }),
});

export interface UserSessionsView {
  user: { id: string; displayName: string; kind: string };
  sessions: Record<string, unknown>[];
  devices: Record<string, unknown>[];
  events: Record<string, unknown>[];
  hiddenFields: HiddenField[];
}

/** Open sessions, known devices and the last 50 security events of one account. */
export async function userSessions(ctx: AuthContext, userId: string): Promise<UserSessionsView> {
  return withScope(scopeOf(ctx), async (tx) => {
    await assertVisible(tx, ctx, userId, 'read');
    const user = await tx.user.findUniqueOrThrow({ where: { id: userId }, select: { id: true, displayName: true, kind: true } });
    const [sessions, devices, events] = await Promise.all([
      tx.session.findMany({
        where: { userId, endedAt: null },
        include: { device: { select: { label: true, browser: true, platform: true } } },
        orderBy: { lastActivityAt: 'desc' },
      }),
      tx.device.findMany({ where: { userId, revokedAt: null }, orderBy: { lastSeenAt: 'desc' } }),
      tx.securityEvent.findMany({ where: { userId }, orderBy: [{ occurredAt: 'desc' }, { id: 'desc' }], take: 50 }),
    ]);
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
      hiddenFields: [...s.hiddenFields, ...d.hiddenFields, ...e.hiddenFields],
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

const encodeCursor = (row: { occurredAt: Date; id: string }) =>
  Buffer.from(`${row.occurredAt.toISOString()}|${row.id}`).toString('base64url');
function decodeCursor(cursor: string): { occurredAt: Date; id: string } {
  const [at, id] = Buffer.from(cursor, 'base64url').toString().split('|');
  const occurredAt = new Date(at ?? '');
  if (!id || Number.isNaN(occurredAt.getTime()))
    throw new AppError('VALIDATION_ERROR', 400, 'The cursor is not valid.', [
      { field: 'query.cursor', code: 'invalid', message: 'Not valid' },
    ]);
  return { occurredAt, id };
}

/** The security log, newest first. Events without an account (unknown addresses) are group level. */
export async function listSecurityEvents(
  ctx: AuthContext,
  query: { userId?: string; suspicious?: boolean; cursor?: string; limit?: number },
): Promise<{ events: Record<string, unknown>[]; nextCursor: string | null; hiddenFields: HiddenField[] }> {
  return withScope(scopeOf(ctx), async (tx) => {
    await authorize(tx, ctx, KEY, { unitId: 'ANY', access: 'read' });
    const limit = Math.min(query.limit ?? 50, 200);
    const after = query.cursor ? decodeCursor(query.cursor) : null;
    const everyone = managedUnits(ctx).all;
    const rows = await tx.securityEvent.findMany({
      where: {
        ...(query.userId ? { userId: query.userId } : {}),
        ...(query.suspicious !== undefined ? { suspicious: query.suspicious } : {}),
        ...(everyone ? {} : { user: visibleUsers(ctx, ctx.now) }),
        ...(after ? { OR: [{ occurredAt: { lt: after.occurredAt } }, { occurredAt: after.occurredAt, id: { lt: after.id } }] } : {}),
      },
      orderBy: [{ occurredAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
    });
    const page = rows.slice(0, limit);
    const { rows: events, hiddenFields } = await protectFields(tx, ctx, page.map(eventRow), [ipProtection(['ip', 'userAgent'])]);
    const last = page.at(-1);
    return { events, nextCursor: rows.length > limit && last ? encodeCursor(last) : null, hiddenFields };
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
    if (ended > 0) await audit(tx, ctx, userId, 'all sessions ended', { ended }, reason);
    return { ended };
  });
}

/** Forgets one of another person's devices; its sessions end (S-4). */
export async function adminRevokeDevice(ctx: AuthContext, deviceId: string, client: ClientInfo): Promise<void> {
  await withScope(scopeOf(ctx), async (tx) => {
    const device = await tx.device.findFirst({ where: { id: deviceId, revokedAt: null }, select: { userId: true, label: true } });
    if (!device) throw notFound();
    await assertVisible(tx, ctx, device.userId, 'write');
    await revokeDevice(tx, deviceId, ctx.principal.userId, client, ctx.now);
    await audit(tx, ctx, device.userId, 'device removed', { deviceId, label: device.label });
  });
}
