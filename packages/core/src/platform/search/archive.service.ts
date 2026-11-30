// The Archive (slice 2f; COM-24; PLAT-69; rules AR-1 to AR-4, decision D-5). Closed records leave the
// daily lists and stay findable: today closed tasks (completed or cancelled, `tasks.archived_at`), each
// by its own rule (the task list's conditions), newest closed first. Later modules add their closed
// states here. The nightly job `notifications.archive` takes old read messages off the Info Board.
import { systemScope, withScope } from '../../db/scope';
import { berlinDate } from '../dates';
import { AppError } from '../errors';
import { likeText, pageRequest, pageWithin } from '../lists';
import { authorize, scopeFilter } from '../rights/engine/authorize';
import { scopeOf } from '../rights/engine/context';
import type { AuthContext } from '../rights/engine/types';
import { NOTIFICATION_SETTINGS } from '../settings/catalogue';
import { getSetting } from '../settings/settings.service';

export const ARCHIVE_KINDS = ['task'] as const;
export type ArchiveKind = (typeof ARCHIVE_KINDS)[number];

export interface ArchiveQuery {
  kind?: ArchiveKind | null;
  year?: number | null;
  q?: string | null;
  page?: number;
  limit?: number;
}

export interface ArchiveRow {
  kind: ArchiveKind;
  id: string;
  number: string;
  title: string;
  status: string;
  unit: string;
  closedAt: string;
  href: string;
}

export interface ArchiveList {
  items: ArchiveRow[];
  pagination: { page: number; limit: number; total: number };
  years: number[];
}

/** COM-24 (AR-2, AR-3). */
export async function listArchive(ctx: AuthContext, query: ArchiveQuery = {}): Promise<ArchiveList> {
  const { page: asked, limit } = pageRequest(query);
  if (query.year !== undefined && query.year !== null && (!Number.isInteger(query.year) || query.year < 2000 || query.year > 2100)) {
    throw new AppError('VALIDATION_ERROR', 400, 'Some fields are not valid.', [{ field: 'year', code: 'invalid', message: 'A year.' }]);
  }
  return withScope(scopeOf(ctx), async (tx) => {
    await authorize(tx, ctx, 'platform.archive_view', { unitId: 'ANY', access: 'read' });
    const { TASK_RULE } = await import('../../modules/tasks/tasks.service');
    const visible = await scopeFilter(tx, ctx, 'tasks.view', TASK_RULE);
    const words = (query.q ?? '').trim().split(/\s+/).filter(Boolean).slice(0, 5).map(likeText);
    const conditions: Record<string, unknown>[] = [visible, { archivedAt: { not: null } }];
    if (query.year)
      conditions.push({
        archivedAt: { gte: new Date(Date.UTC(query.year, 0, 1) - 3_600_000), lt: new Date(Date.UTC(query.year + 1, 0, 1) - 3_600_000) },
      });
    for (const word of words)
      conditions.push({ OR: [{ title: { contains: word, mode: 'insensitive' } }, { number: { contains: word, mode: 'insensitive' } }] });
    const where = { AND: conditions };
    const total = await tx.task.count({ where });
    const page = pageWithin(asked, limit, total);
    const rows = await tx.task.findMany({
      where,
      orderBy: [{ archivedAt: 'desc' }, { id: 'desc' }],
      skip: (page - 1) * limit,
      take: limit,
      select: { id: true, number: true, title: true, status: true, archivedAt: true, unit: { select: { shortName: true } } },
    });
    // X-18: the years offered are those of records the reader may see, not of every closed task of a hotel
    // they hold some role in.
    // From the first to the last year in which one of them was closed.
    const span = await tx.task.aggregate({
      where: { AND: [visible, { archivedAt: { not: null } }] },
      _min: { archivedAt: true },
      _max: { archivedAt: true },
    });
    const years: { year: number }[] = [];
    if (span._min.archivedAt && span._max.archivedAt) {
      const first = Number(berlinDate(span._min.archivedAt).slice(0, 4));
      for (let year = Number(berlinDate(span._max.archivedAt).slice(0, 4)); year >= first; year -= 1) years.push({ year });
    }
    return {
      items: rows.map((row) => ({
        kind: 'task' as const,
        id: row.id,
        number: row.number,
        title: row.title,
        status: row.status,
        unit: row.unit.shortName,
        closedAt: (row.archivedAt as Date).toISOString(),
        href: `/tasks/${row.id}`,
      })),
      pagination: { page, limit, total },
      years: years.map((row) => row.year),
    };
  });
}

/** AR-4, the job `notifications.archive`: read messages that are not mandatory, older than the keeping days. */
export async function archiveNotifications(now: Date = new Date()): Promise<{ archived: number }> {
  return withScope(systemScope('notifications: archive'), async (tx) => {
    const days = await getSetting(tx, NOTIFICATION_SETTINGS.infoBoardKeepDays, { at: now });
    const before = new Date(now.getTime() - days * 86_400_000);
    const done = await tx.notification.updateMany({
      where: { archivedAt: null, mandatory: false, readAt: { not: null }, createdAt: { lt: before } },
      data: { archivedAt: now },
    });
    return { archived: done.count };
  });
}
