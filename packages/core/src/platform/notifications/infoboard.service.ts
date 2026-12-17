// COM-07 Info Board (slice 2b): a person's own messages, across all their hotels and the group-level
// ones. Row-level security on the person decides what is read (the scope carries the person). In a view
// as another person the board shows that person's messages and marks nothing read (NT-8, X-15).
import { withScope, type Tx } from '../../db/scope';
import { AppError } from '../errors';
import { decodeCursor, encodeCursor, isUuid } from '../lists';
import { scopeOf } from '../rights/engine/context';
import type { AuthContext } from '../rights/engine/types';
import { eventType, renderNotification, type NotificationGroup } from './events';
import { waitingPushes } from './preferences.service';

const notFound = () => new AppError('NOT_FOUND', 404, 'This record does not exist.');
const readOnly = () => new AppError('VIEW_AS_READ_ONLY', 403, 'Nothing can be changed while viewing as another person.');

export interface InfoBoardItem {
  id: string;
  event: string;
  group: NotificationGroup | null;
  module: string | null;
  title: string;
  line: string;
  /** Where the message leads; null when there is no page for it. */
  href: string | null;
  at: string;
  read: boolean;
  mandatory: boolean;
}

export interface InfoBoard {
  /** Mandatory messages not yet read: pinned on top, all of them (D-9). */
  pinned: InfoBoardItem[];
  items: InfoBoardItem[];
  nextCursor: string | null;
  counts: { unread: number; mandatory: number };
  /** The person's push choice and what waits for a push (the "bundle pending" card, COM-07). */
  push: { mode: 'IMMEDIATE' | 'BUNDLED'; waiting: number; at: string | null };
}

type Row = {
  id: string;
  eventTypeKey: string;
  entityType: string;
  entityId: string;
  params: unknown;
  readAt: Date | null;
  mandatory: boolean;
  createdAt: Date;
};

/** Where a message opens, by its event (the Info Board row and a tap on its push). */
export function notificationHref(row: Pick<Row, 'eventTypeKey' | 'entityType' | 'entityId' | 'params'>): string | null {
  const params = (row.params ?? {}) as Record<string, string>;
  switch (row.eventTypeKey.split('.')[0]) {
    case 'tasks':
      // A recurring series has no page of its own: the message names where to go.
      if (row.entityType === 'TaskSeries') return typeof params.href === 'string' && params.href.startsWith('/') ? params.href : '/tasks';
      return `/tasks/${row.entityId}`;
    case 'files':
      if (row.entityType === 'Task') return `/tasks/${row.entityId}`;
      // Files that wait for the virus check (review 04): the "virus check" interface.
      if (row.entityType === 'InterfaceConnection') return `/settings/interfaces?open=${row.entityId}`;
      // A validity reminder names the page of the file's first record, as it was when it fired.
      return typeof params.href === 'string' && params.href.startsWith('/') ? params.href : null;
    case 'acknowledgments':
      // The request opens on Home (the dialog); "not confirmed" names the file's first record.
      return typeof params.href === 'string' && params.href.startsWith('/') ? params.href : '/';
    case 'exports':
      // A person's data export (slice 2g) names its page; the audit export opens the audit search.
      return typeof params.href === 'string' && params.href.startsWith('/') ? params.href : `/settings/audit?export=${row.entityId}`;
    case 'problems':
      // The report on System status for who handles it (slice 2h); a reply has no page of its own.
      return typeof params.href === 'string' && params.href.startsWith('/') ? params.href : null;
    case 'interfaces':
      return `/settings/interfaces?open=${row.entityId}`;
    case 'errors':
      return `/settings/system?error=${row.entityId}`;
    case 'backups':
      return '/settings/system';
    case 'processors':
      return `/settings/processors?open=${row.entityId}`;
    case 'roster':
      // Step 5, part 2: the week, the person's shift or the confirmations page, as the message names it.
      return typeof params.href === 'string' && params.href.startsWith('/') ? params.href : null;
    case 'time':
      // Step 6, part 2: a clock reminder or a closed session opens "Zeit & Status" (EMP-04).
      return typeof params.href === 'string' && params.href.startsWith('/') ? params.href : '/time';
    case 'hr':
      // Review 07, F-15: an employees message names its page (a department head's waiting access: the person's
      // rights page); one without opens nothing.
      return typeof params.href === 'string' && params.href.startsWith('/') ? params.href : null;
    case 'privacy':
      return typeof params.href === 'string' && params.href.startsWith('/') ? params.href : '/account/privacy';
    case 'comments':
      return row.entityType === 'Task' ? `/tasks/${row.entityId}?comments=1` : null;
    case 'masterdata':
      return `/admin/master-data?q=${encodeURIComponent(params.label ?? '')}`;
    case 'security':
      return `/settings/users/${row.entityId}/sessions`;
    case 'system':
      return '/settings/notifications';
    default:
      return row.eventTypeKey === 'account.sessions.ended' ? '/account/security' : null;
  }
}

function itemOf(row: Row, locale: string): InfoBoardItem {
  const event = eventType(row.eventTypeKey);
  const text = renderNotification(row.eventTypeKey, (row.params ?? {}) as Record<string, unknown>, locale);
  return {
    id: row.id,
    event: row.eventTypeKey,
    group: event?.group ?? null,
    module: event?.module ?? null,
    title: text.title,
    line: text.line,
    href: notificationHref(row),
    at: row.createdAt.toISOString(),
    read: row.readAt !== null,
    mandatory: row.mandatory,
  };
}

const select = {
  id: true,
  eventTypeKey: true,
  entityType: true,
  entityId: true,
  params: true,
  readAt: true,
  mandatory: true,
  createdAt: true,
} as const;
const mine = (ctx: AuthContext) => ({ recipientUserId: ctx.principal.userId, archivedAt: null });

/** The number on the Info Board icon: unread messages. Read inside the caller's transaction. */
export async function countUnread(tx: Tx, ctx: AuthContext): Promise<number> {
  return tx.notification.count({ where: { ...mine(ctx), readAt: null } });
}

export async function infoBoard(ctx: AuthContext, query: { cursor?: string | null; limit?: number } = {}): Promise<InfoBoard> {
  const limit = Math.min(Math.max(Math.floor(query.limit ?? 30), 1), 100);
  const after = query.cursor ? decodeCursor(query.cursor) : null;
  const locale = ctx.principal.locale ?? 'de';
  const push = await waitingPushes(ctx);
  return withScope(scopeOf(ctx), async (tx) => {
    const pinnedWhere = { ...mine(ctx), mandatory: true, readAt: null };
    const pinned = after
      ? []
      : await tx.notification.findMany({ where: pinnedWhere, select, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }] });
    const rows = await tx.notification.findMany({
      where: {
        AND: [
          mine(ctx),
          { NOT: pinnedWhere },
          ...(after ? [{ OR: [{ createdAt: { lt: after.at } }, { createdAt: after.at, id: { lt: after.id } }] }] : []),
        ],
      },
      select,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
    });
    const page = rows.slice(0, limit);
    const last = page.at(-1);
    const [unread, mandatory] = [await countUnread(tx, ctx), await tx.notification.count({ where: pinnedWhere })];
    return {
      pinned: pinned.map((row) => itemOf(row, locale)),
      items: page.map((row) => itemOf(row, locale)),
      nextCursor: rows.length > limit && last ? encodeCursor(last.createdAt, last.id) : null,
      counts: { unread, mandatory },
      push,
    };
  });
}

/** Opening a message marks it read (NT-8). Another person's message is "not found". */
export async function markNotificationRead(ctx: AuthContext, id: string): Promise<InfoBoardItem> {
  if (ctx.viewAs) throw readOnly();
  if (!isUuid(id)) throw notFound();
  return withScope(scopeOf(ctx), async (tx) => {
    const row = await tx.notification.findFirst({ where: { id, ...mine(ctx) }, select });
    if (!row) throw notFound();
    if (row.readAt) return itemOf(row, ctx.principal.locale ?? 'de');
    // Conditional: a second "read" at the same moment keeps the first time.
    await tx.notification.updateMany({ where: { id, readAt: null }, data: { readAt: ctx.now } });
    return itemOf({ ...row, readAt: ctx.now }, ctx.principal.locale ?? 'de');
  });
}

/**
 * "Mark all as read" (D-10, NT-12): the messages the person saw, up to the newest one the screen had.
 *
 * `upTo` is the id of that message. Ids are made in the order messages are written, so "up to this id"
 * is "what existed when the screen was loaded"; a message written afterwards stays unread, also one
 * about an earlier change (its time on the board is the time of the change; review 04, F-22). The id
 * must be one of the person's own messages.
 */
export async function markAllNotificationsRead(ctx: AuthContext, upTo: string): Promise<{ marked: number }> {
  if (ctx.viewAs) throw readOnly();
  if (!isUuid(upTo)) throw new AppError('NOT_FOUND', 404, 'This record does not exist.');
  return withScope(scopeOf(ctx), async (tx) => {
    const newest = await tx.notification.findFirst({ where: { ...mine(ctx), id: upTo }, select: { id: true } });
    if (!newest) throw new AppError('NOT_FOUND', 404, 'This record does not exist.');
    const done = await tx.notification.updateMany({
      where: { ...mine(ctx), readAt: null, id: { lte: upTo } },
      data: { readAt: ctx.now },
    });
    return { marked: done.count };
  });
}
