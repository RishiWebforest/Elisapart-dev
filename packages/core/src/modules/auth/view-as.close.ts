// Ending a "view as user" session (rule V-5). Kept apart from view-as.service.ts so that ending a
// sign-in session (session.service.ts) can end the view that runs in it.
import type { Tx } from '../../db/scope';
import { recordSensitiveAccess } from '../../platform/audit/audit.service';
import { writeSecurityEvent, type ClientInfo } from './events';

export type ViewAsEndReason = 'ENDED_BY_ADMIN' | 'TIMEOUT' | 'SESSION_ENDED';

export interface OpenView {
  id: string;
  adminUserId: string;
  targetUserId: string;
  sessionId: string;
  startedAt: Date;
}

/** Closes the view, frees the admin's session from it and logs the end with its duration. */
export async function closeView(
  tx: Tx,
  view: OpenView,
  reason: ViewAsEndReason,
  options: { now: Date; client?: ClientInfo; cause?: string },
): Promise<boolean> {
  const { now } = options;
  const closed = await tx.viewAsSession.updateMany({ where: { id: view.id, endedAt: null }, data: { endedAt: now, endReason: reason } });
  if (closed.count === 0) return false;
  await tx.session.updateMany({ where: { viewAsSessionId: view.id }, data: { viewAsSessionId: null } });
  await writeSecurityEvent(tx, {
    type: 'VIEW_AS_ENDED',
    userId: view.adminUserId,
    sessionId: view.sessionId,
    detail: {
      viewAsSessionId: view.id,
      targetUserId: view.targetUserId,
      reason,
      durationSeconds: Math.max(0, Math.round((now.getTime() - view.startedAt.getTime()) / 1000)),
      ...(options.cause ? { cause: options.cause } : {}),
    },
    client: options.client,
    at: now,
  });
  await recordSensitiveAccess(tx, {
    unitId: null,
    userId: view.adminUserId,
    accessType: 'VIEW_AS_END',
    entityType: 'User',
    entityId: view.targetUserId,
    viewAsSessionId: view.id,
  });
  return true;
}

/** The view running in a sign-in session ends with it. */
export async function closeViewsOfSession(tx: Tx, sessionId: string, now: Date, client?: ClientInfo): Promise<void> {
  const open = await tx.viewAsSession.findMany({
    where: { sessionId, endedAt: null },
    select: { id: true, adminUserId: true, targetUserId: true, sessionId: true, startedAt: true },
  });
  for (const view of open) await closeView(tx, view, 'SESSION_ENDED', { now, client });
}
