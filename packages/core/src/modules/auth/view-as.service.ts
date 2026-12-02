// View as user (SA-14; AUTH-25; foundation plan V-1…V-5, foundation-1b.md V-6). A Super Admin sees
// the portal as another person does: with that person's menu and data, limited to what the admin may
// see too, and without being able to change anything. The view lives in the admin's own sign-in
// session; start and end are logged with admin, person, reason and duration.
import { isUniqueViolation } from '../../db/conflicts';
import { withScope, type Tx } from '../../db/scope';
import { recordSensitiveAccess } from '../../platform/audit/audit.service';
import { AppError, isAppError } from '../../platform/errors';
import { newId } from '../../platform/ids';
import { authorize } from '../../platform/rights/engine/authorize';
import { buildAuthContext, buildViewAsContext, scopeOf } from '../../platform/rights/engine/context';
import type { AuthContext } from '../../platform/rights/engine/types';
import { activeAssignment } from '../../platform/rights/visibility';
import { ADMIN_SETTINGS } from '../../platform/settings/catalogue';
import { getSetting } from '../../platform/settings/settings.service';
import { writeSecurityEvent, type ClientInfo } from './events';
import { authTx, requireStepUp, type SessionState } from './session.service';
import { closeView, type ViewAsEndReason } from './view-as.close';

const VIEW_AS = 'admin.view_as';
type SessionRef = Pick<SessionState, 'userId' | 'sessionId' | 'viewAsSessionId'>;

const openViewSelect = { id: true, adminUserId: true, targetUserId: true, sessionId: true, startedAt: true } as const;

export interface ActiveView {
  id: string;
  target: { id: string; displayName: string };
  reason: string | null;
  activeUnitId: string | null;
  startedAt: string;
  /** When the view ends by itself (`viewAs.maxDurationMinutes`). */
  endsAt: string;
}

export interface ViewLogEntry {
  id: string;
  admin: { id: string; displayName: string };
  target: { id: string; displayName: string };
  reason: string | null;
  startedAt: string;
  endedAt: string | null;
  endReason: ViewAsEndReason | null;
}

export interface ViewTarget {
  id: string;
  displayName: string;
  roles: { key: string; name: Record<string, string>; scopeType: string; unit: string | null }[];
}

export interface ViewAsPage {
  targets: ViewTarget[];
  log: ViewLogEntry[];
  nextCursor: string | null;
  maxMinutes: number;
}

const person = { select: { id: true, displayName: true } } as const;

function logEntry(row: {
  id: string;
  admin: { id: string; displayName: string };
  target: { id: string; displayName: string };
  reason: string | null;
  startedAt: Date;
  endedAt: Date | null;
  endReason: ViewAsEndReason | null;
}): ViewLogEntry {
  return {
    id: row.id,
    admin: row.admin,
    target: row.target,
    reason: row.reason,
    startedAt: row.startedAt.toISOString(),
    endedAt: row.endedAt?.toISOString() ?? null,
    endReason: row.endReason,
  };
}

/** The view running in this sign-in session, or null. Needs no right: it is the admin's own. */
export async function activeView(session: SessionRef): Promise<ActiveView | null> {
  if (!session.viewAsSessionId) return null;
  return authTx(async (tx) => {
    const view = await tx.viewAsSession.findUnique({ where: { id: session.viewAsSessionId ?? '' }, include: { target: person } });
    if (!view || view.endedAt || view.adminUserId !== session.userId) return null;
    const maxMinutes = await getSetting(tx, ADMIN_SETTINGS.viewAsMaxDurationMinutes);
    return {
      id: view.id,
      target: view.target,
      reason: view.reason,
      activeUnitId: view.activeUnitId,
      startedAt: view.startedAt.toISOString(),
      endsAt: new Date(view.startedAt.getTime() + maxMinutes * 60_000).toISOString(),
    };
  });
}

/**
 * The rights context of a request: the person's own, or, while they view as someone else, that
 * person's context limited to what both may see (V-4) and read-only (V-3). `own: true` gives the
 * admin's own context even during a view (ending the view, the SA-14 page).
 */
export async function contextForSession(session: SessionRef, options: { now?: Date; own?: boolean } = {}): Promise<AuthContext> {
  const own = await buildAuthContext(session.userId, { sessionId: session.sessionId, now: options.now });
  if (!session.viewAsSessionId || options.own) return own;
  const view = await authTx((tx) =>
    tx.viewAsSession.findUnique({ where: { id: session.viewAsSessionId ?? '' }, select: { ...openViewSelect, endedAt: true } }),
  );
  if (!view || view.endedAt || view.adminUserId !== session.userId) return own;
  // V-7 (review 01, F-11): every request checks again that the view may still run. The job is only
  // the tidy-up for views nobody looks at any more.
  const stop = await authTx(async (tx): Promise<{ reason: 'TIMEOUT' | 'SESSION_ENDED'; cause?: string } | null> => {
    const maxMinutes = await getSetting(tx, ADMIN_SETTINGS.viewAsMaxDurationMinutes);
    if (own.now.getTime() >= view.startedAt.getTime() + maxMinutes * 60_000) return { reason: 'TIMEOUT' };
    const right = own.grants.group.get(VIEW_AS);
    if (!right || right.missing.length > 0 || right.scopes.length === 0) return { reason: 'SESSION_ENDED', cause: 'RIGHT_LOST' };
    const allowed = await tx.user.count({ where: { AND: [{ id: view.targetUserId }, targetWhere(view.adminUserId, own.now)] } });
    return allowed === 0 ? { reason: 'SESSION_ENDED', cause: 'TARGET_NOT_ALLOWED' } : null;
  });
  if (stop) {
    await authTx((tx) => closeView(tx, view, stop.reason, { now: own.now, cause: stop.cause }));
    return own;
  }
  try {
    return await buildViewAsContext(own, view);
  } catch (error) {
    if (!isAppError(error)) throw error;
    // The person can no longer sign in (deactivated since the view began): there is nothing to view.
    await authTx((tx) => closeView(tx, view, 'SESSION_ENDED', { now: own.now, cause: error.code }));
    return own;
  }
}

/** People who may be viewed (V-2): active internal accounts, not the admin, not a Super Admin. */
function targetWhere(adminUserId: string, now: Date) {
  return {
    kind: 'INTERNAL' as const,
    status: 'ACTIVE' as const,
    id: { not: adminUserId },
    NOT: { roleAssignments: { some: { ...activeAssignment(now), role: { profile: 'SA' as const } } } },
  };
}

async function readLog(tx: Tx, cursor: string | undefined, limit: number): Promise<{ log: ViewLogEntry[]; nextCursor: string | null }> {
  // Ids are time-ordered (UUID v7), so the id is the cursor.
  const rows = await tx.viewAsSession.findMany({
    where: cursor ? { id: { lt: cursor } } : {},
    include: { admin: person, target: person },
    orderBy: { id: 'desc' },
    take: limit + 1,
  });
  const page = rows.slice(0, limit);
  return { log: page.map(logEntry), nextCursor: rows.length > limit ? (page.at(-1)?.id ?? null) : null };
}

/** The log of views (GET /admin/view-as), newest first. */
export async function listViewLog(
  ctx: AuthContext,
  query: { cursor?: string; limit?: number } = {},
): Promise<{ log: ViewLogEntry[]; nextCursor: string | null }> {
  return withScope(scopeOf(ctx), async (tx) => {
    await authorize(tx, ctx, VIEW_AS, { unitId: null, access: 'read' });
    return readLog(tx, query.cursor, Math.min(Math.max(query.limit ?? 20, 1), 100));
  });
}

/** What SA-14 shows before a view starts: who can be viewed, and the log. */
export async function viewAsPage(ctx: AuthContext): Promise<ViewAsPage> {
  return withScope(scopeOf(ctx), async (tx) => {
    await authorize(tx, ctx, VIEW_AS, { unitId: null, access: 'read' });
    const people = await tx.user.findMany({
      where: targetWhere(ctx.principal.userId, ctx.now),
      select: {
        id: true,
        displayName: true,
        roleAssignments: {
          where: activeAssignment(ctx.now),
          select: { scopeType: true, role: { select: { key: true, name: true } }, scopeUnit: { select: { shortName: true } } },
          orderBy: { createdAt: 'asc' },
        },
      },
      orderBy: { displayName: 'asc' },
      take: 500,
    });
    return {
      targets: people.map((p) => ({
        id: p.id,
        displayName: p.displayName,
        roles: p.roleAssignments.map((a) => ({
          key: a.role.key,
          name: a.role.name as Record<string, string>,
          scopeType: a.scopeType,
          unit: a.scopeUnit?.shortName ?? null,
        })),
      })),
      ...(await readLog(tx, undefined, 20)),
      maxMinutes: await getSetting(tx, ADMIN_SETTINGS.viewAsMaxDurationMinutes),
    };
  });
}

export interface StartViewInput {
  targetUserId: string;
  reason: string;
  /** The hotel the view opens in; one both people have. */
  unitId?: string | null;
}

/** Starts a view (V-1, V-2, V-6). `ctx` is the admin's own context. */
export async function startViewAs(
  ctx: AuthContext,
  session: Pick<SessionState, 'sessionId' | 'userId' | 'stepUpAt'>,
  input: StartViewInput,
  client?: ClientInfo,
): Promise<ViewLogEntry> {
  const now = ctx.now;
  // V-10: of two starts at the same moment the database lets one through (one open view per admin).
  return startView(ctx, session, input, client, now).catch((error: unknown) => {
    if (isUniqueViolation(error)) throw new AppError('VIEW_AS_ALREADY_ACTIVE', 409, 'End the running view first.');
    throw error;
  });
}

async function startView(
  ctx: AuthContext,
  session: Pick<SessionState, 'sessionId' | 'userId' | 'stepUpAt'>,
  input: StartViewInput,
  client: ClientInfo | undefined,
  now: Date,
): Promise<ViewLogEntry> {
  // Review 05 fixes: the viewed person's rights are built before the transaction (never on a second
  // connection inside it); a person who cannot be viewed is refused inside, as before.
  // Review 07, F-20: only "this person's rights cannot be built" (an AppError: not active, a system account)
  // means "not a hotel of this person"; any other failure (the database) goes up as what it is.
  const targetCtx = input.unitId
    ? await buildAuthContext(input.targetUserId, { now }).catch((error: unknown) => {
        if (error instanceof AppError) return null;
        throw error;
      })
    : null;
  return withScope(scopeOf(ctx), async (tx) => {
    await authorize(tx, ctx, VIEW_AS, { unitId: null, access: 'write' });
    const reason = input.reason.trim();
    if (!reason) {
      throw new AppError('REASON_REQUIRED', 422, 'Please give a reason.', [{ field: 'reason', code: 'required', message: 'Required' }]);
    }
    const target = await tx.user.findFirst({ where: { id: input.targetUserId, kind: { not: 'SYSTEM' } }, select: { id: true } });
    if (!target) throw new AppError('NOT_FOUND', 404, 'This record does not exist.');
    const allowed = await tx.user.count({ where: { AND: [{ id: target.id }, targetWhere(ctx.principal.userId, now)] } });
    if (allowed === 0) {
      throw new AppError('VIEW_AS_TARGET_NOT_ALLOWED', 422, 'This account cannot be viewed: only active staff accounts, no Super Admins.');
    }
    await requireStepUp(tx, session, now);
    if ((await tx.viewAsSession.count({ where: { adminUserId: ctx.principal.userId, endedAt: null } })) > 0) {
      throw new AppError('VIEW_AS_ALREADY_ACTIVE', 409, 'End the running view first.');
    }
    if (input.unitId) {
      if (!ctx.grants.unitIds.includes(input.unitId) || !targetCtx?.grants.unitIds.includes(input.unitId)) {
        throw new AppError('VALIDATION_ERROR', 400, 'Some fields are not valid.', [
          { field: 'unitId', code: 'out_of_scope', message: 'Not a hotel of this person' },
        ]);
      }
    }

    const id = newId();
    const view = await tx.viewAsSession.create({
      data: {
        id,
        adminUserId: ctx.principal.userId,
        targetUserId: target.id,
        sessionId: session.sessionId,
        activeUnitId: input.unitId ?? null,
        reason,
        startedAt: now,
      },
      include: { admin: person, target: person },
    });
    await tx.session.update({ where: { id: session.sessionId }, data: { viewAsSessionId: id } });
    await writeSecurityEvent(tx, {
      type: 'VIEW_AS_STARTED',
      userId: ctx.principal.userId,
      sessionId: session.sessionId,
      detail: { viewAsSessionId: id, targetUserId: target.id, reason },
      client,
      at: now,
    });
    await recordSensitiveAccess(tx, {
      unitId: null,
      userId: ctx.principal.userId,
      accessType: 'VIEW_AS_START',
      entityType: 'User',
      entityId: target.id,
      viewAsSessionId: id,
    });
    return logEntry(view);
  });
}

/** "End view": the admin's running view ends. Allowed while everything else is read-only. */
export async function endViewAs(session: Pick<SessionState, 'userId'>, client?: ClientInfo, now: Date = new Date()): Promise<ViewLogEntry> {
  return authTx(async (tx) => {
    const view = await tx.viewAsSession.findFirst({ where: { adminUserId: session.userId, endedAt: null }, select: openViewSelect });
    if (!view) throw new AppError('NOT_FOUND', 404, 'No view is running.');
    await closeView(tx, view, 'ENDED_BY_ADMIN', { now, client });
    return logEntry(await tx.viewAsSession.findUniqueOrThrow({ where: { id: view.id }, include: { admin: person, target: person } }));
  });
}

/** One view of the log, for the "view ended" note. Only the admin who ran it. */
export async function endedView(session: Pick<SessionState, 'userId'>, viewId: string): Promise<ViewLogEntry | null> {
  return authTx(async (tx) => {
    const view = await tx.viewAsSession.findUnique({ where: { id: viewId }, include: { admin: person, target: person } });
    return view && view.adminUserId === session.userId && view.endedAt ? logEntry(view) : null;
  });
}

/** Job `view-as.timeout` (V-5): views older than `viewAs.maxDurationMinutes` end. */
export async function timeoutViewAs(now: Date = new Date()): Promise<{ ended: number }> {
  return authTx(async (tx) => {
    const maxMinutes = await getSetting(tx, ADMIN_SETTINGS.viewAsMaxDurationMinutes);
    const due = await tx.viewAsSession.findMany({
      where: { endedAt: null, startedAt: { lte: new Date(now.getTime() - maxMinutes * 60_000) } },
      select: openViewSelect,
    });
    let ended = 0;
    for (const view of due) if (await closeView(tx, view, 'TIMEOUT', { now })) ended += 1;
    return { ended };
  });
}
