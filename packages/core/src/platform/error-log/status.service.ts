// System status (slice 2h part 1; SA-16; rules ER-6 to ER-9). The error groups with their latest
// occurrences, completing and reopening a group, what the portal knows about itself (environment,
// release, the worker's last sign of life, the scheduled jobs with their last run and failures), and the
// nightly clean-up of old occurrences and job run rows. The backups and restore tests come from
// `platform/backups` (part 3).
import { systemScope, withScope } from '../../db/scope';
import { backupStatusIn, type BackupStatus } from '../backups/backups.service';
import { AppError } from '../errors';
import { QUEUES, SCHEDULES } from '../jobs';
import { isUuid, pageRequest, pageWithin } from '../lists';
import { releaseVersion } from '../release';
import { authorize } from '../rights/engine/authorize';
import { scopeOf } from '../rights/engine/context';
import type { AuthContext } from '../rights/engine/types';
import { SYSTEM_SETTINGS } from '../settings/catalogue';
import { getSetting } from '../settings/settings.service';

export const STATUS_RIGHT = 'admin.system_status_view';

const notFound = () => new AppError('NOT_FOUND', 404, 'This record does not exist.');
const conflict = () => new AppError('VERSION_CONFLICT', 409, 'Someone else changed this in the meantime. Please reload.');
const DAY = 86_400_000;

export interface ErrorGroupView {
  id: string;
  source: 'API' | 'PAGE' | 'JOB';
  module: string;
  title: string;
  errorCode: string | null;
  route: string | null;
  firstSeenAt: string;
  lastSeenAt: string;
  occurrences: number;
  state: 'OPEN' | 'COMPLETED';
  completedAt: string | null;
  completedBy: string | null;
  lastRelease: string | null;
  lastReference: string | null;
  version: number;
}

export interface ErrorGroupDetail extends ErrorGroupView {
  /** People the stored occurrences happened to (occurrences are kept `system.errors.keepDays`). */
  affected: number;
  events: {
    reference: string;
    occurredAt: string;
    route: string | null;
    kind: string;
    message: string;
    frames: string[];
    release: string | null;
    person: string | null;
    unit: string | null;
  }[];
  /** Problem reports people sent about an occurrence of this group. */
  reports: { id: string; reference: string; state: string; createdAt: string }[];
}

type GroupRow = {
  id: string;
  source: 'API' | 'PAGE' | 'JOB';
  module: string;
  title: string;
  errorCode: string | null;
  route: string | null;
  firstSeenAt: Date;
  lastSeenAt: Date;
  eventCount: number;
  state: 'OPEN' | 'COMPLETED';
  completedAt: Date | null;
  completedBy: { displayName: string } | null;
  lastRelease: string | null;
  lastReference: string | null;
  version: number;
};
const include = { completedBy: { select: { displayName: true } } } as const;

const viewOf = (row: GroupRow): ErrorGroupView => ({
  id: row.id,
  source: row.source,
  module: row.module,
  title: row.title,
  errorCode: row.errorCode,
  route: row.route,
  firstSeenAt: row.firstSeenAt.toISOString(),
  lastSeenAt: row.lastSeenAt.toISOString(),
  occurrences: row.eventCount,
  state: row.state,
  completedAt: row.completedAt?.toISOString() ?? null,
  completedBy: row.completedBy?.displayName ?? null,
  lastRelease: row.lastRelease,
  lastReference: row.lastReference,
  version: row.version,
});

export interface JobHealth {
  queue: string;
  /** Runs on a schedule (the others run when something asks). */
  scheduled: boolean;
  lastRunAt: string | null;
  lastStatus: 'SUCCEEDED' | 'FAILED' | 'SKIPPED' | null;
  failures24h: number;
}

export interface SystemStatus {
  /** Open error groups that failed in the last 24 hours (the tile). */
  openErrorGroups24h: number;
  openErrorGroups: number;
  openProblemReports: number;
  environment: { name: string; release: string; workerLastSeenAt: string | null; checkedAt: string };
  jobs: JobHealth[];
  /** Part 3: the backups the hosting side reported, and the restore tests. */
  backups: BackupStatus;
}

/** SA-16: the tiles, the environment and the jobs. */
export async function systemStatus(ctx: AuthContext): Promise<SystemStatus> {
  return withScope(scopeOf(ctx), async (tx) => {
    await authorize(tx, ctx, STATUS_RIGHT, { unitId: null, access: 'read' });
    const since = new Date(ctx.now.getTime() - DAY);
    const openErrorGroups = await tx.errorGroup.count({ where: { state: 'OPEN' } });
    const openErrorGroups24h = await tx.errorGroup.count({ where: { state: 'OPEN', lastSeenAt: { gt: since } } });
    const openProblemReports = await tx.problemReport.count({ where: { state: { not: 'COMPLETED' } } });
    // The newest run of each job, and its failures of the last day (rows without a hotel: readable at group level).
    const last = await tx.$queryRaw<{ job_type: string; finished_at: Date; status: 'SUCCEEDED' | 'FAILED' | 'SKIPPED' }[]>`
      SELECT DISTINCT ON (job_type) job_type, finished_at, status FROM job_run_logs ORDER BY job_type, started_at DESC`;
    const failed = await tx.jobRunLog.groupBy({
      by: ['jobType'],
      where: { status: 'FAILED', startedAt: { gt: since } },
      _count: { _all: true },
    });
    const scheduled = new Set<string>(SCHEDULES.map((schedule) => schedule.queue));
    const jobs = (Object.values(QUEUES) as string[])
      .map((queue): JobHealth => {
        const run = last.find((row) => row.job_type === queue);
        return {
          queue,
          scheduled: scheduled.has(queue),
          lastRunAt: run?.finished_at.toISOString() ?? null,
          lastStatus: run?.status ?? null,
          failures24h: failed.find((row) => row.jobType === queue)?._count._all ?? 0,
        };
      })
      .sort((a, b) => a.queue.localeCompare(b.queue));
    return {
      openErrorGroups24h,
      openErrorGroups,
      openProblemReports,
      environment: {
        name: process.env.APP_ENV?.trim() || 'development',
        release: releaseVersion(),
        workerLastSeenAt: last.find((row) => row.job_type === QUEUES.systemHeartbeat)?.finished_at.toISOString() ?? null,
        checkedAt: ctx.now.toISOString(),
      },
      jobs,
      backups: await backupStatusIn(tx, ctx.now),
    };
  });
}

export async function listErrorGroups(ctx: AuthContext, query: { state?: string; page?: number; limit?: number }) {
  return withScope(scopeOf(ctx), async (tx) => {
    await authorize(tx, ctx, STATUS_RIGHT, { unitId: null, access: 'read' });
    const state = query.state === 'COMPLETED' ? ('COMPLETED' as const) : ('OPEN' as const);
    const { page, limit } = pageRequest(query, 10, 50);
    const total = await tx.errorGroup.count({ where: { state } });
    const current = pageWithin(page, limit, total);
    const rows = await tx.errorGroup.findMany({
      where: { state },
      orderBy: { lastSeenAt: 'desc' },
      skip: (current - 1) * limit,
      take: limit,
      include,
    });
    return { items: rows.map(viewOf), pagination: { page: current, limit, total } };
  });
}

export async function errorGroupDetail(ctx: AuthContext, id: string): Promise<ErrorGroupDetail> {
  if (!isUuid(id)) throw notFound();
  return withScope(scopeOf(ctx), async (tx) => {
    await authorize(tx, ctx, STATUS_RIGHT, { unitId: null, access: 'read' });
    const row = await tx.errorGroup.findUnique({ where: { id }, include });
    if (!row) throw notFound();
    const events = await tx.errorEvent.findMany({
      where: { groupId: id },
      orderBy: { occurredAt: 'desc' },
      take: 10,
      include: { user: { select: { displayName: true } }, unit: { select: { shortName: true } } },
    });
    const people = await tx.errorEvent.findMany({
      where: { groupId: id, userId: { not: null } },
      distinct: ['userId'],
      select: { userId: true },
    });
    const reports = await tx.problemReport.findMany({
      where: { errorEvent: { groupId: id } },
      orderBy: { createdAt: 'desc' },
      take: 20,
      select: { id: true, reference: true, state: true, createdAt: true },
    });
    return {
      ...viewOf(row),
      affected: people.length,
      events: events.map((event) => ({
        reference: event.reference,
        occurredAt: event.occurredAt.toISOString(),
        route: event.route,
        kind: event.kind,
        message: event.message,
        frames: event.frames as string[],
        release: event.release,
        person: event.user?.displayName ?? null,
        unit: event.unit?.shortName ?? null,
      })),
      reports: reports.map((report) => ({ ...report, createdAt: report.createdAt.toISOString() })),
    };
  });
}

/** ER-7: "Mark as completed", and open again by hand. The same error again reopens it by itself. */
export async function setErrorGroupState(
  ctx: AuthContext,
  id: string,
  input: { version: number; state: 'OPEN' | 'COMPLETED' },
): Promise<ErrorGroupView> {
  if (!isUuid(id)) throw notFound();
  return withScope(scopeOf(ctx), async (tx) => {
    await authorize(tx, ctx, STATUS_RIGHT, { unitId: null, access: 'write' });
    await tx.$queryRaw`SELECT 1 AS locked FROM error_groups WHERE id = ${id}::uuid FOR UPDATE`;
    const row = await tx.errorGroup.findUnique({ where: { id } });
    if (!row) throw notFound();
    if (row.version !== input.version) throw conflict();
    if (row.state === input.state) return viewOf(await tx.errorGroup.findUniqueOrThrow({ where: { id }, include }));
    const next = await tx.errorGroup.update({
      where: { id },
      data:
        input.state === 'COMPLETED'
          ? { state: 'COMPLETED', completedAt: ctx.now, completedById: ctx.principal.userId, version: { increment: 1 } }
          : { state: 'OPEN', completedAt: null, completedById: null, version: { increment: 1 } },
      include,
    });
    return viewOf(next);
  });
}

/** ER-8: the job `errors.prune`. Occurrences past their keeping days go; the groups and their counts stay. */
export async function pruneErrors(now = new Date()): Promise<{ removed: number }> {
  return withScope(systemScope('errors: prune'), async (tx) => {
    const keepDays = await getSetting(tx, SYSTEM_SETTINGS.errorsKeepDays);
    const { count } = await tx.errorEvent.deleteMany({ where: { occurredAt: { lt: new Date(now.getTime() - keepDays * DAY) } } });
    return { removed: count };
  });
}

/** The job `job-runs.prune`: job run rows past their keeping days go. */
export async function pruneJobRuns(now = new Date()): Promise<{ removed: number }> {
  return withScope(systemScope('job runs: prune'), async (tx) => {
    const keepDays = await getSetting(tx, SYSTEM_SETTINGS.jobLogKeepDays);
    const { count } = await tx.jobRunLog.deleteMany({ where: { startedAt: { lt: new Date(now.getTime() - keepDays * DAY) } } });
    return { removed: count };
  });
}
