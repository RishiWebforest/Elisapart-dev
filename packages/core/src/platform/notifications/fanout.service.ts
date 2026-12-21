// The worker's half of a notification (slice 2b, rule NT-2): who gets it, may they see the record,
// and the Info Board rows. Runs as the job `notifications.fanout`, outside any transaction of the
// change that caused it, so each recipient's rights are read fresh (never a second connection inside
// a transaction, AGENT.md §4).
import { systemScope, withScope } from '../../db/scope';
import { getMasterValue } from '../masterdata/masterdata.service';
import { logger } from '../logger';
import { newId } from '../ids';
import { buildAuthContext } from '../rights/engine/context';
import { scopeOf } from '../rights/engine/context';
import type { AuthContext } from '../rights/engine/types';
import { activeAssignment, assertUserVisible, openGrant } from '../rights/visibility';
import { isAppError } from '../errors';
import { eventType, NOTIFICATION_GROUPS } from './events';
import type { FanoutJob, Recipients } from './notify';
import { planDeliveries } from './delivery.service';

const SESSIONS = 'admin.sessions_manage';

/**
 * May this person see the record the message points at (X-11)? The check is the record's own, as its
 * screen makes it: a person who cannot open the record gets no message about it.
 */
async function canSee(ctx: AuthContext, job: FanoutJob): Promise<boolean> {
  try {
    if (job.recordType === 'Task') {
      // Imported here: tasks notify, and the fan-out reads tasks (no import cycle at load time).
      const { getTask } = await import('../../modules/tasks/tasks.service');
      await getTask(ctx, job.recordId);
      return true;
    }
    if (job.recordType === 'TaskSeries') {
      // Review 04 (RC-8): who may open the series (they manage tasks in its hotel).
      const { getSeries } = await import('../../modules/tasks/series.service');
      await getSeries(ctx, job.recordId);
      return true;
    }
    if (job.recordType === 'RosterWeek') {
      // Step 5, part 2: a week's publication, for who reads its published roster (or its draft).
      const { publishedWeekAccess } = await import('../../modules/roster/confirmation.service');
      await publishedWeekAccess(ctx, job.recordId);
      return true;
    }
    if (job.recordType === 'ShiftChange') {
      // The person the change is about, or who follows confirmations in its hotel.
      const { shiftChangeAccess } = await import('../../modules/roster/confirmation.service');
      await shiftChangeAccess(ctx, job.recordId);
      return true;
    }
    if (job.recordType === 'Shift' || job.recordType === 'TimeRecord') {
      // Step 6, part 2: a clock reminder (a published shift by its key) or a session the portal closed (by its record
      // key) goes to its person only, where they clock their own time (the module usable for them there).
      const { clockMessageAccess } = await import('../../modules/time/live.service');
      // Review 11 F-21: the management's change links to EMP-05, so it asks the records right.
      return clockMessageAccess(ctx, job.recordType, job.recordId, job.event === 'time.record.changed' ? 'time.records_view' : undefined);
    }
    if (job.recordType === 'CorrectionRequest') {
      // Step 6 part 3: a correction's messages go to its person; its page opens for them or who may decide it.
      const { correctionMessageAccess } = await import('../../modules/time/queues.service');
      return correctionMessageAccess(ctx, job.recordId);
    }
    if (job.recordType === 'KioskDevice') {
      // Review 10 (D-1): a paused reception phone, for who manages the phones of its hotel.
      const { kioskDeviceAccess } = await import('../../modules/time/devices.service');
      return kioskDeviceAccess(ctx, job.recordId);
    }
    if (job.recordType === 'Employee') {
      // Step 3: whoever may open the employee record.
      const { getEmployee } = await import('../../modules/hr/employees.service');
      await getEmployee(ctx, job.recordId);
      return true;
    }
    if (job.recordType === 'MasterValue') {
      await getMasterValue(ctx, job.recordId);
      return true;
    }
    if (job.recordType === 'File') {
      // Imported here: the file service notifies through this service too. Review 06, F-06: a check, not
      // an opening (no line in the access log).
      const { mayOpenFile } = await import('../files/files.service');
      return mayOpenFile(ctx, job.recordId);
    }
    if (job.recordType === 'Acknowledgment') {
      // A reminder about a request: whoever may open the file it is about (the person, who asked).
      const row = await withScope(scopeOf(ctx), (tx) =>
        tx.acknowledgment.findUnique({ where: { id: job.recordId }, select: { entityType: true, entityId: true } }),
      );
      if (!row || row.entityType !== 'File') return false;
      const { mayOpenFile } = await import('../files/files.service');
      return mayOpenFile(ctx, row.entityId);
    }
    if (job.recordType === 'ApprovalRequest') {
      // AP-2: whoever may decide it (the request still waits or not: the page says which).
      const { getApproval } = await import('../approvals/approvals.service');
      await getApproval(ctx, job.recordId);
      return true;
    }
    if (job.recordType === 'RetentionCandidate') {
      // RT-4 (slice 2f): the due list is the Super Admin's (admin.retention_manage, group level).
      const info = ctx.grants.group.get('admin.retention_manage');
      return info !== undefined && info.missing.length === 0 && info.scopes.length > 0;
    }
    if (job.recordType === 'ProblemReport') {
      // Slice 2g (RP-5, D-10): system administration at group level, never a support account; and the
      // reporter, for the reply to their own report (slice 2h, PB-3).
      const { handlesProblemReports } = await import('../problems/problems.service');
      if (handlesProblemReports(ctx)) return true;
      const row = await withScope(systemScope('fanout: problem report'), (tx) =>
        tx.problemReport.findUnique({ where: { id: job.recordId }, select: { reporterUserId: true } }),
      );
      return row?.reporterUserId === ctx.principal.userId;
    }
    if (job.recordType === 'InterfaceConnection') {
      // Slice 2h (IF-4, D-3): system administration; for a hotel's own interface, who may see interfaces there.
      const group = ctx.grants.group.get('admin.system_status_view');
      if (group !== undefined && group.missing.length === 0 && group.scopes.length > 0) return true;
      const row = await withScope(scopeOf(ctx), (tx) =>
        tx.interfaceConnection.findUnique({ where: { id: job.recordId }, select: { unitId: true } }),
      );
      if (!row?.unitId) return false;
      const info = ctx.grants.units.get(row.unitId)?.get('admin.interfaces_view');
      return info !== undefined && info.missing.length === 0 && info.scopes.length > 0;
    }
    if (job.recordType === 'BackupRun' || job.recordType === 'RestoreTest') {
      // Slice 2h (BK-6): who may see System status, at group level.
      const info = ctx.grants.group.get('admin.system_status_view');
      return info !== undefined && info.missing.length === 0 && info.scopes.length > 0;
    }
    if (job.recordType === 'Processor') {
      // Slice 2h (PR-6): who keeps the processor register.
      const info = ctx.grants.group.get('admin.processors_manage');
      return info !== undefined && info.missing.length === 0 && info.scopes.length > 0;
    }
    if (job.recordType === 'ErrorGroup') {
      // Slice 2h (ER-6, ER-9): who may see System status, at group level.
      const info = ctx.grants.group.get('admin.system_status_view');
      return info !== undefined && info.missing.length === 0 && info.scopes.length > 0;
    }
    if (job.recordType === 'DataAccessRequest') {
      // Slice 2g (DP-2, DP-4): the person themselves, or who makes person exports (group level).
      const row = await withScope(systemScope('fanout: data access request'), (tx) =>
        tx.dataAccessRequest.findUnique({ where: { id: job.recordId }, select: { subjectUserId: true } }),
      );
      if (!row) return false;
      if (row.subjectUserId === ctx.principal.userId) return true;
      const info = ctx.grants.group.get('admin.data_export_person');
      return info !== undefined && info.missing.length === 0 && info.scopes.length > 0;
    }
    if (job.recordType === 'ExportJob') {
      // An export is its person's own (row-level security).
      const row = await withScope(scopeOf(ctx), (tx) => tx.exportJob.findUnique({ where: { id: job.recordId }, select: { id: true } }));
      return row !== null;
    }
    if (job.recordType === 'ReturnSummary') {
      // Step 3, part 3 (RS-2): a return summary is its person's own (row-level security).
      const row = await withScope(scopeOf(ctx), (tx) => tx.returnSummary.findUnique({ where: { id: job.recordId }, select: { id: true } }));
      return row !== null;
    }
    if (job.recordType === 'User') {
      if (job.recordId === ctx.principal.userId) return true;
      // Review 06, F-01: a department head's waiting profiles go to who may give them (rights management).
      if (job.event === 'hr.department.head-profiles') {
        return await withScope(scopeOf(ctx), async (tx) => {
          await assertUserVisible(tx, ctx, 'admin.rights_manage', job.recordId, 'write');
          // Review 07, F-15: a head withdrawn meanwhile asks for nothing any more.
          const headId = typeof job.params?.headId === 'string' ? job.params.headId : null;
          if (!headId) return true;
          const head = await tx.departmentHead.findUnique({ where: { id: headId }, select: { effectiveFrom: true, effectiveTo: true } });
          return head !== null && (head.effectiveTo === null || head.effectiveTo > head.effectiveFrom);
        });
      }
      // Someone else's account: only who manages its sessions and may see it (security alerts).
      await withScope(scopeOf(ctx), (tx) => assertUserVisible(tx, ctx, SESSIONS, job.recordId, 'read'));
      return true;
    }
    return false;
  } catch (error) {
    if (isAppError(error)) return false;
    throw error;
  }
}

/** NT-12: the same question for a message that waited (quiet hours, a bundle) before it is sent; asked for its event. */
export const canSeeRecord = (
  ctx: AuthContext,
  record: { recordType: string; recordId: string; event: string; params: Record<string, string | number | null> },
): Promise<boolean> => canSee(ctx, record as FanoutJob);

const holdsIn = (ctx: AuthContext, right: string, unitId: string) => {
  const info = ctx.grants.units.get(unitId)?.get(right);
  return info !== undefined && info.missing.length === 0 && info.scopes.length > 0;
};
/** Does the person hold the right in any hotel (who gets a group of messages at all)? */
const holdsGroup = (ctx: AuthContext, right: string) => {
  const info = ctx.grants.group.get(right);
  return info !== undefined && info.missing.length === 0 && info.scopes.length > 0;
};
export const holdsAnywhere = (ctx: AuthContext, right: string) => ctx.grants.unitIds.some((unitId) => holdsIn(ctx, right, unitId));

/** Accounts that may hold a right: a running role that contains it, or an individual grant of it. The engine decides. */
async function candidatesFor(right: string, now: Date): Promise<string[]> {
  const rows = await withScope(systemScope('notifications: who may hold a right'), (tx) =>
    tx.user.findMany({
      where: {
        status: 'ACTIVE',
        kind: 'INTERNAL',
        OR: [
          { roleAssignments: { some: { AND: [activeAssignment(now), { role: { permissions: { some: { permissionKey: right } } } }] } } },
          { permissionOverrides: { some: { AND: [openGrant(now), { permissionKey: right }, { validFrom: { lte: now } }] } } },
        ],
      },
      select: { id: true },
    }),
  );
  return rows.map((row) => row.id);
}

async function resolve(recipients: Recipients, now: Date): Promise<{ ids: string[]; check?: (ctx: AuthContext) => boolean }> {
  if ('users' in recipients) return { ids: [...new Set(recipients.users)] };
  if ('holders' in recipients) {
    const { right, unitId } = recipients.holders;
    return { ids: await candidatesFor(right, now), check: (ctx) => holdsIn(ctx, right, unitId) };
  }
  if ('groupHolders' in recipients) {
    const { right } = recipients.groupHolders;
    return { ids: await candidatesFor(right, now), check: (ctx) => holdsGroup(ctx, right) };
  }
  return { ids: await candidatesFor(SESSIONS, now), check: (ctx) => holdsAnywhere(ctx, SESSIONS) };
}

export interface FanoutResult {
  recipients: number;
  written: number;
  skipped: number;
}

/** The job `notifications.fanout`. Safe to run twice: the key against doubles keeps one row per person. */
export async function runFanout(job: FanoutJob): Promise<FanoutResult> {
  const event = eventType(job.event);
  if (!event) throw new Error(`notification event "${job.event}" is not in the catalogue`);
  const now = new Date();
  const { ids, check } = await resolve(job.recipients, now);
  let written = 0;
  let skipped = 0;
  /** One recipient: their account, their rights, their row. */
  const tell = async (userId: string): Promise<'written' | 'skipped' | 'there'> => {
    // NT-2: nobody is told about their own action (the test push is the exception).
    if (userId === job.actorUserId && !event.toSelf) {
      return 'skipped';
    }
    const account = await withScope(systemScope('notifications: recipient'), (tx) =>
      tx.user.findUnique({ where: { id: userId }, select: { status: true, kind: true } }),
    );
    // Only an account that can sign in is told: an invited one has no board yet, a deactivated one none any more.
    if (!account || account.status !== 'ACTIVE' || account.kind === 'SYSTEM') {
      return 'skipped';
    }
    // An account whose rights cannot be built (a support account without a running access) cannot see anything.
    const ctx = await buildAuthContext(userId, { now }).catch((error: unknown) => {
      if (isAppError(error)) return null;
      throw error;
    });
    if (!ctx) {
      return 'skipped';
    }
    if ((check && !check(ctx)) || !(await canSee(ctx, job))) {
      return 'skipped';
    }
    const id = newId();
    const created = await withScope(systemScope('notifications: write'), async (tx) => {
      const made = await tx.notification.createMany({
        data: {
          id,
          recipientUserId: userId,
          unitId: job.unitId,
          eventTypeKey: event.key,
          entityType: job.recordType,
          entityId: job.recordId,
          params: job.params,
          mandatory: NOTIFICATION_GROUPS[event.group].mandatory,
          emergency: event.breaksQuietHours,
          reminderId: job.reminderId ?? null,
          actorUserId: job.actorUserId,
          dedupeKey: job.dedupeKey,
          // The time of the change, not of the worker: the board follows when things happened.
          createdAt: new Date(job.at),
        },
        skipDuplicates: true,
      });
      if (made.count === 0) return false;
      await planDeliveries(tx, { notificationId: id, userId, event, now });
      return true;
    });
    // 'there': the person has this message already (the job ran before).
    return created ? 'written' : 'there';
  };
  // NT-11 (review 04, F-22): a recipient whose row cannot be written does not take the others with them.
  // The job still fails afterwards, so it is tried again and seen; the rows already written stay (one per
  // person and key).
  let failure: unknown = null;
  let failed = 0;
  for (const userId of ids) {
    try {
      const outcome = await tell(userId);
      if (outcome === 'written') written += 1;
      else if (outcome === 'skipped') skipped += 1;
    } catch (error) {
      failed += 1;
      failure ??= error;
      logger.error({ event: job.event, userId, err: error }, 'notification: a recipient failed');
    }
  }
  if (failure) {
    logger.debug({ event: job.event, recipients: ids.length, written, skipped, failed }, 'notifications fanned out, with failures');
    throw failure;
  }
  logger.debug({ event: job.event, recipients: ids.length, written, skipped }, 'notifications fanned out');
  return { recipients: ids.length, written, skipped };
}
