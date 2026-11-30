// Comments (slice 2d part 2; COM-15; rules CM-1 to CM-8; PLAT-27 to PLAT-30). A comment hangs on a
// record and has no rights of its own (X-11): whoever may open the record and holds the comment rights in
// its hotel reads and writes there. In this slice: tasks (decision D-1). The internal layer only; the
// external one waits for a record type an office can see (D-2).
//
// The database holds the rules the service promises (trigger `app.comments_guard`): the text changes
// only in the edit window and only by the author, each earlier text is kept, a withdrawal is one-way.
import type { Prisma } from '../../generated/prisma/client';
import { withScope, type Tx } from '../../db/scope';
import { writeAudit } from '../audit/audit.service';
import { AppError } from '../errors';
import { sameIdAgain } from '../same-id';
import { decodeCursor, encodeCursor, isUuid, likeText } from '../lists';
import { newId } from '../ids';
import { notify } from '../notifications/notify';
import { recordAccess, type RecordAccess } from '../registry/access';
import type { RecordType } from '../registry/record-types';
import { actorOf, buildAuthContext, scopeOf } from '../rights/engine/context';
import type { AuthContext, GrantInfo } from '../rights/engine/types';
import { openAssignment } from '../rights/visibility';
import { COMMENT_SETTINGS } from '../settings/catalogue';
import { getSetting } from '../settings/settings.service';

/** D-1: the record types that take comments in this slice. */
export const COMMENT_TYPES: readonly RecordType[] = ['Task'];
export const COMMENT_CATEGORIES = ['QUESTION', 'NOTE', 'DECISION'] as const;
export type CommentCategory = (typeof COMMENT_CATEGORIES)[number];
export const COMMENTS_PAGE = 30;
/** CM-5: at most this many people in one comment, and this many suggestions. */
export const MAX_MENTIONS = 10;
export const MENTION_SUGGESTIONS = 8;

const VIEW = 'platform.comments_view_internal';
const WRITE = 'platform.comments_write_internal';
/** CM-4: withdrawing someone else's comment is a sensitive action (PLAT-68). */
const reasonRequired = () =>
  new AppError('REASON_REQUIRED', 422, 'Withdrawing someone else’s comment needs a reason.', [
    { field: 'reason', code: 'required', message: 'Required' },
  ]);
const notFound = () => new AppError('NOT_FOUND', 404, 'This record does not exist.');
const readOnly = () => new AppError('VIEW_AS_READ_ONLY', 403, 'Nothing can be changed while viewing as another person.');
const effective = (info: GrantInfo | undefined) => info !== undefined && info.missing.length === 0 && info.scopes.length > 0;
const holds = (ctx: AuthContext, key: string, unitId: string) => effective(ctx.grants.units.get(unitId)?.get(key));

type Target = RecordAccess & { unitId: string; id: string };

/** CM-1: the record, if comments are read there by this person; `NOT_FOUND` / `PERMISSION_DENIED` otherwise. */
async function targetOf(ctx: AuthContext, type: string, id: string): Promise<Target> {
  if (!(COMMENT_TYPES as readonly string[]).includes(type)) throw notFound();
  const access = await recordAccess(ctx, type, id);
  if (!access.unitId) throw notFound();
  if (!holds(ctx, VIEW, access.unitId)) throw new AppError('PERMISSION_DENIED', 403, 'Reading comments needs the right to see them.');
  return { ...access, unitId: access.unitId, id };
}

// ── Reading ──────────────────────────────────────────────────────────────────

export interface CommentView {
  id: string;
  author: { userId: string; name: string };
  /** The author's role in the hotel when writing (a role key: SA, LA, DH, EMP, or a custom role's name). */
  role: string;
  at: string;
  category: CommentCategory | null;
  /** null when withdrawn. */
  body: string | null;
  edited: boolean;
  /** Until when its author may change it (ISO); null once passed or withdrawn. */
  editableUntil: string | null;
  withdrawn: { at: string; by: string; reason: string | null } | null;
  /** The comment this one corrects (CM-3). */
  corrects: { id: string; author: string; at: string } | null;
  mentions: Array<{ userId: string; name: string }>;
  /** Files on the comment (CM-6); none once withdrawn. */
  attachments: number;
  version: number;
  may: { edit: boolean; withdraw: boolean; correct: boolean };
}

export interface CommentsPage {
  comments: CommentView[];
  total: number;
  nextCursor: string | null;
  may: { write: boolean };
  limits: { maxLength: number; editWindowMinutes: number };
}

const commentSelect = {
  id: true,
  authorUserId: true,
  authorRoleLabel: true,
  category: true,
  body: true,
  editableUntil: true,
  editedAt: true,
  withdrawnAt: true,
  withdrawReason: true,
  version: true,
  createdAt: true,
  author: { select: { displayName: true } },
  withdrawnBy: { select: { displayName: true } },
  corrects: { select: { id: true, createdAt: true, author: { select: { displayName: true } } } },
  mentions: { select: { mentionedUserId: true, mentioned: { select: { displayName: true } } }, orderBy: { createdAt: 'asc' as const } },
} satisfies Prisma.CommentSelect;

type Row = Prisma.CommentGetPayload<{ select: typeof commentSelect }>;

async function viewsOf(tx: Tx, ctx: AuthContext, target: Target, rows: Row[]): Promise<CommentView[]> {
  const me = ctx.principal.userId;
  const writes = !ctx.viewAs && holds(ctx, WRITE, target.unitId);
  const files = rows.length
    ? await tx.fileLink.groupBy({
        by: ['entityId'],
        where: { entityType: 'Comment', entityId: { in: rows.map((row) => row.id) }, unlinkedAt: null },
        _count: { _all: true },
      })
    : [];
  const fileCount = new Map(files.map((row) => [row.entityId, row._count._all]));
  return rows.map((row) => {
    const withdrawn = row.withdrawnAt !== null;
    const mine = row.authorUserId === me;
    const open = !withdrawn && ctx.now.getTime() < row.editableUntil.getTime();
    return {
      id: row.id,
      author: { userId: row.authorUserId, name: row.author.displayName },
      role: row.authorRoleLabel,
      at: row.createdAt.toISOString(),
      category: row.category,
      body: withdrawn ? null : row.body,
      edited: row.editedAt !== null,
      editableUntil: mine && open ? row.editableUntil.toISOString() : null,
      // CM-9: why a comment was withdrawn is for its author and for who manages the record.
      withdrawn: withdrawn
        ? {
            at: (row.withdrawnAt as Date).toISOString(),
            by: row.withdrawnBy?.displayName ?? '',
            reason: mine || target.manage ? row.withdrawReason : null,
          }
        : null,
      corrects: row.corrects
        ? { id: row.corrects.id, author: row.corrects.author.displayName, at: row.corrects.createdAt.toISOString() }
        : null,
      mentions: withdrawn ? [] : row.mentions.map((m) => ({ userId: m.mentionedUserId, name: m.mentioned.displayName })),
      attachments: withdrawn ? 0 : (fileCount.get(row.id) ?? 0),
      version: row.version,
      may: {
        edit: writes && mine && open,
        withdraw: writes && !withdrawn && (mine || target.manage),
        correct: writes && mine && !withdrawn && !open,
      },
    };
  });
}

/** CM-1: the comments of a record, newest first, 30 at a time. */
export async function recordComments(ctx: AuthContext, type: string, id: string, cursor?: string | null): Promise<CommentsPage> {
  const target = await targetOf(ctx, type, id);
  const after = cursor ? decodeCursor(cursor) : null;
  return withScope(scopeOf(ctx), async (tx) => {
    const where: Prisma.CommentWhereInput = { entityType: target.type, entityId: id, layer: 'INTERNAL' };
    const rows = await tx.comment.findMany({
      where: after ? { ...where, OR: [{ createdAt: { lt: after.at } }, { createdAt: after.at, id: { lt: after.id } }] } : where,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: COMMENTS_PAGE + 1,
      select: commentSelect,
    });
    const page = rows.slice(0, COMMENTS_PAGE);
    const last = page.at(-1);
    return {
      comments: await viewsOf(tx, ctx, target, page),
      total: await tx.comment.count({ where }),
      nextCursor: rows.length > COMMENTS_PAGE && last ? encodeCursor(last.createdAt, last.id) : null,
      may: { write: !ctx.viewAs && holds(ctx, WRITE, target.unitId) },
      limits: {
        maxLength: await getSetting(tx, COMMENT_SETTINGS.maxLength),
        editWindowMinutes: await getSetting(tx, COMMENT_SETTINGS.editWindowMinutes),
      },
    };
  });
}

/** How many comments a record has, for the button in its header. */
export async function commentCount(tx: Tx, type: RecordType, id: string): Promise<number> {
  return tx.comment.count({ where: { entityType: type, entityId: id, layer: 'INTERNAL', withdrawnAt: null } });
}

// ── Mentions (CM-5) ────────────────────────────────────────────────────────

export interface Mentionable {
  userId: string;
  name: string;
  role: string;
}

const ROLE_ORDER = ['SA', 'GROUP_MANAGER', 'LA', 'DH', 'EMP'];

/** The role a person holds in the hotel, the highest first (Super Admin, director, head, employee). */
async function roleIn(tx: Tx, userId: string, unitId: string, now: Date): Promise<string> {
  const rows = await tx.roleAssignment.findMany({
    where: { userId, ...openAssignment(now), validFrom: { lte: now } },
    select: { scopeType: true, scopeUnitId: true, role: { select: { key: true } } },
  });
  const keys = rows
    .filter((row) => row.scopeType !== 'UNIT' || row.scopeUnitId === unitId)
    .map((row) => row.role.key)
    .sort((a, b) => (ROLE_ORDER.indexOf(a) + 1 || 99) - (ROLE_ORDER.indexOf(b) + 1 || 99));
  return keys[0] ?? 'EMP';
}

/** Whether another person may open the record and read its comments. Outside a transaction. */
async function mayRead(userId: string, type: string, id: string): Promise<boolean> {
  try {
    const other = await buildAuthContext(userId);
    const access = await recordAccess(other, type, id);
    return access.unitId !== null && holds(other, VIEW, access.unitId);
  } catch {
    return false;
  }
}

/** People with a role in the hotel whose name matches: internal accounts that are active. */
async function candidates(ctx: AuthContext, unitId: string, q: string | null, ids?: readonly string[]) {
  return withScope(scopeOf(ctx), (tx) =>
    tx.user.findMany({
      where: {
        kind: 'INTERNAL',
        status: 'ACTIVE',
        ...(ids ? { id: { in: [...ids] } } : { id: { not: ctx.principal.userId } }),
        ...(q ? { displayName: { contains: likeText(q), mode: 'insensitive' as const } } : {}),
        roleAssignments: {
          some: {
            ...openAssignment(ctx.now),
            validFrom: { lte: ctx.now },
            OR: [{ scopeType: 'UNIT', scopeUnitId: unitId }, { scopeType: { in: ['ALL_HOTELS', 'GROUP_WIDE'] } }],
          },
        },
      },
      orderBy: [{ displayName: 'asc' }, { id: 'asc' }],
      take: ids ? MAX_MENTIONS : 20,
      select: { id: true, displayName: true },
    }),
  );
}

/** CM-5: up to eight people to mention: of the record's hotel, and able to open the record. */
export async function mentionable(ctx: AuthContext, type: string, id: string, q: string | null): Promise<Mentionable[]> {
  const target = await targetOf(ctx, type, id);
  const found: Mentionable[] = [];
  for (const person of await candidates(ctx, target.unitId, q?.trim().slice(0, 60) || null)) {
    if (found.length >= MENTION_SUGGESTIONS) break;
    if (!(await mayRead(person.id, target.type, id))) continue;
    const role = await withScope(scopeOf(ctx), (tx) => roleIn(tx, person.id, target.unitId, ctx.now));
    found.push({ userId: person.id, name: person.displayName, role });
  }
  return found;
}

/** CM-5: the people of a comment, checked; `MENTION_NOT_ALLOWED` with the names of those who may not be. */
async function checkMentions(ctx: AuthContext, target: Target, userIds: readonly string[]): Promise<string[]> {
  const wanted = [...new Set(userIds)].filter((userId) => userId !== ctx.principal.userId);
  if (wanted.length === 0) return [];
  if (wanted.length > MAX_MENTIONS || wanted.some((userId) => !isUuid(userId))) {
    throw new AppError('VALIDATION_ERROR', 400, `At most ${MAX_MENTIONS} people.`, [
      { field: 'mentions', code: 'invalid', message: 'Invalid' },
    ]);
  }
  const known = new Map((await candidates(ctx, target.unitId, null, wanted)).map((person) => [person.id, person.displayName]));
  const refused: string[] = [];
  for (const userId of wanted) {
    if (!known.has(userId) || !(await mayRead(userId, target.type, target.id))) refused.push(userId);
  }
  if (refused.length > 0) {
    // CM-9 (review 04, F-21): a refusal names only people of the record's hotel, whom the picker offers
    // anyway; an id from anywhere else gets no name back.
    const names = refused.map((userId) => known.get(userId)).filter((name): name is string => name !== undefined);
    throw new AppError('MENTION_NOT_ALLOWED', 422, 'These people cannot open the record and cannot be mentioned.', [
      { field: 'mentions', code: 'not_allowed', message: names.join(', ') || 'Unknown' },
    ]);
  }
  return wanted;
}

// ── Writing (CM-2, CM-3, CM-4) ─────────────────────────────────────────────

export interface WriteCommentInput {
  record: { type: string; id: string };
  body: string;
  category?: CommentCategory | null;
  /** The people mentioned (their ids). */
  mentions?: string[];
  /** CM-3: a correction of an own comment whose edit window has passed. */
  correctsId?: string | null;
}

async function textOf(tx: Tx, body: unknown): Promise<string> {
  const text = typeof body === 'string' ? body.trim() : '';
  const max = await getSetting(tx, COMMENT_SETTINGS.maxLength);
  if (!text)
    throw new AppError('VALIDATION_ERROR', 400, 'A comment needs a text.', [{ field: 'body', code: 'required', message: 'Required' }]);
  if (text.length > max) {
    throw new AppError('VALIDATION_ERROR', 400, `At most ${max} characters.`, [{ field: 'body', code: 'too_long', message: String(max) }]);
  }
  return text;
}

function categoryOf(value: unknown): CommentCategory | null {
  if (value === null || value === undefined || value === '') return null;
  if (!(COMMENT_CATEGORIES as readonly unknown[]).includes(value)) {
    throw new AppError('VALIDATION_ERROR', 400, 'Unknown category.', [{ field: 'category', code: 'invalid', message: 'Invalid' }]);
  }
  return value as CommentCategory;
}

async function tellMentioned(tx: Tx, ctx: AuthContext, target: Target, commentId: string, userIds: readonly string[]): Promise<void> {
  for (const userId of userIds) {
    await tx.commentMention.createMany({
      data: [{ id: newId(), unitId: target.unitId, commentId, mentionedUserId: userId }],
      skipDuplicates: true,
    });
    // CM-5: the record's name, never the comment's text (X-12; a locked phone says "You were mentioned").
    await notify(tx, {
      event: 'comments.comment.mentioned',
      recordType: target.type,
      recordId: target.id,
      unitId: target.unitId,
      recipients: { users: [userId] },
      actorUserId: ctx.principal.userId,
      params: { actor: ctx.principal.displayName, record: target.label },
      dedupeKey: `mention:${commentId}:${userId}`,
    });
  }
}

/** CM-2: writes a comment under the id the page made; the same id again returns it (safe to repeat). */
export async function writeComment(ctx: AuthContext, id: string, input: WriteCommentInput): Promise<CommentView> {
  if (ctx.viewAs) throw readOnly();
  if (!isUuid(id)) throw notFound();
  const target = await targetOf(ctx, input.record?.type, input.record?.id);
  if (!holds(ctx, WRITE, target.unitId)) throw new AppError('PERMISSION_DENIED', 403, 'Writing comments needs the right to write them.');
  const mentions = await checkMentions(ctx, target, input.mentions ?? []);
  return withScope(scopeOf(ctx), async (tx) => {
    const again = await tx.comment.findUnique({ where: { id }, select: commentSelect });
    if (again) {
      const row = await tx.comment.findUniqueOrThrow({ where: { id }, select: { authorUserId: true, entityId: true } });
      if (row.authorUserId !== ctx.principal.userId || row.entityId !== target.id) throw notFound();
      return (await viewsOf(tx, ctx, target, [again]))[0] as CommentView;
    }
    const body = await textOf(tx, input.body);
    const category = categoryOf(input.category);
    let corrects: string | null = null;
    if (input.correctsId) {
      if (!isUuid(input.correctsId)) throw notFound();
      const old = await tx.comment.findUnique({
        where: { id: input.correctsId },
        select: { authorUserId: true, entityType: true, entityId: true, withdrawnAt: true },
      });
      if (!old || old.entityType !== target.type || old.entityId !== target.id) throw notFound();
      if (old.authorUserId !== ctx.principal.userId) {
        throw new AppError('PERMISSION_DENIED', 403, 'Only the author corrects a comment.');
      }
      if (old.withdrawnAt) throw new AppError('INVALID_STATE', 409, 'A withdrawn comment is not corrected.');
      corrects = input.correctsId;
    }
    const minutes = await getSetting(tx, COMMENT_SETTINGS.editWindowMinutes);
    await tx.comment.create({
      data: {
        id,
        unitId: target.unitId,
        entityType: target.type,
        entityId: target.id,
        authorUserId: ctx.principal.userId,
        authorRoleLabel: await roleIn(tx, ctx.principal.userId, target.unitId, ctx.now),
        category,
        body,
        correctsCommentId: corrects,
        editableUntil: new Date(ctx.now.getTime() + minutes * 60_000),
      },
    });
    await tellMentioned(tx, ctx, target, id, mentions);
    // The record's history says that a comment was written, never what it says.
    await writeAudit(tx, actorOf(ctx, target.unitId), {
      unitId: target.unitId,
      module: 'platform',
      entityType: 'Comment',
      entityId: id,
      root: { entityType: target.type, entityId: target.id },
      action: 'CREATE',
      changes: corrects ? [{ field: 'corrects', old: null, new: corrects }] : [],
    });
    const row = await tx.comment.findUniqueOrThrow({ where: { id }, select: commentSelect });
    return (await viewsOf(tx, ctx, target, [row]))[0] as CommentView;
  }).catch((error: unknown) =>
    // X-19: the same comment sent twice at once, or the id of a comment the caller cannot see.
    sameIdAgain(error, () =>
      withScope(scopeOf(ctx), async (tx) => {
        const row = await tx.comment.findUnique({ where: { id }, select: { ...commentSelect, entityId: true } });
        if (!row || row.authorUserId !== ctx.principal.userId || row.entityId !== target.id) return null;
        return (await viewsOf(tx, ctx, target, [row]))[0] as CommentView;
      }),
    ),
  );
}

async function loadOwn(tx: Tx, id: string) {
  const row = await tx.comment.findUnique({
    where: { id },
    select: { entityType: true, entityId: true, authorUserId: true, withdrawnAt: true, editableUntil: true, version: true },
  });
  if (!row) throw notFound();
  return row;
}

/** CM-3: the author changes text, category or mentions within the edit window. */
export async function editComment(
  ctx: AuthContext,
  id: string,
  input: { version: number; body: string; category?: CommentCategory | null; mentions?: string[] },
): Promise<CommentView> {
  if (ctx.viewAs) throw readOnly();
  if (!isUuid(id)) throw notFound();
  const where = await withScope(scopeOf(ctx), (tx) => loadOwn(tx, id));
  const target = await targetOf(ctx, where.entityType, where.entityId);
  if (!holds(ctx, WRITE, target.unitId)) throw new AppError('PERMISSION_DENIED', 403, 'Writing comments needs the right to write them.');
  const mentions = await checkMentions(ctx, target, input.mentions ?? []);
  return withScope(scopeOf(ctx), async (tx) => {
    // X-13: lock, then read: two edits or an edit and a withdrawal at once go one after the other.
    await tx.$queryRaw`SELECT 1 AS locked FROM comments WHERE id = ${id}::uuid FOR UPDATE`;
    const row = await loadOwn(tx, id);
    if (row.authorUserId !== ctx.principal.userId) throw new AppError('PERMISSION_DENIED', 403, 'Only the author edits a comment.');
    if (row.withdrawnAt) throw new AppError('INVALID_STATE', 409, 'A withdrawn comment cannot be edited.');
    if (ctx.now.getTime() >= row.editableUntil.getTime()) {
      throw new AppError('INVALID_STATE', 409, 'The edit window has passed; write a correction instead.');
    }
    if (row.version !== input.version) throw new AppError('VERSION_CONFLICT', 409, 'The comment was changed meanwhile.');
    const body = await textOf(tx, input.body);
    await tx.comment.update({
      where: { id },
      // A change that leaves the category out keeps it; `null` removes it (AGENT.md §3).
      data: {
        body,
        ...(input.category === undefined ? {} : { category: categoryOf(input.category) }),
        editedAt: ctx.now,
        version: { increment: 1 },
      },
    });
    const before = new Set(
      (await tx.commentMention.findMany({ where: { commentId: id }, select: { mentionedUserId: true } })).map((m) => m.mentionedUserId),
    );
    await tellMentioned(
      tx,
      ctx,
      target,
      id,
      mentions.filter((userId) => !before.has(userId)),
    );
    await writeAudit(tx, actorOf(ctx, target.unitId), {
      unitId: target.unitId,
      module: 'platform',
      entityType: 'Comment',
      entityId: id,
      root: { entityType: target.type, entityId: target.id },
      action: 'UPDATE',
    });
    const fresh = await tx.comment.findUniqueOrThrow({ where: { id }, select: commentSelect });
    return (await viewsOf(tx, ctx, target, [fresh]))[0] as CommentView;
  });
}

/** CM-4: the author at any time; who manages the record with a reason. One-way. */
export async function withdrawComment(ctx: AuthContext, id: string, input: { reason?: string | null } = {}): Promise<CommentView> {
  if (ctx.viewAs) throw readOnly();
  if (!isUuid(id)) throw notFound();
  const where = await withScope(scopeOf(ctx), (tx) => loadOwn(tx, id));
  const target = await targetOf(ctx, where.entityType, where.entityId);
  if (!holds(ctx, WRITE, target.unitId)) throw new AppError('PERMISSION_DENIED', 403, 'Writing comments needs the right to write them.');
  const reason = input.reason?.trim().slice(0, 500) || null;
  return withScope(scopeOf(ctx), async (tx) => {
    // X-13: lock, then read: two edits or an edit and a withdrawal at once go one after the other.
    await tx.$queryRaw`SELECT 1 AS locked FROM comments WHERE id = ${id}::uuid FOR UPDATE`;
    const row = await loadOwn(tx, id);
    if (row.withdrawnAt) throw new AppError('INVALID_STATE', 409, 'This comment is withdrawn already.');
    const mine = row.authorUserId === ctx.principal.userId;
    if (!mine && !target.manage)
      throw new AppError('PERMISSION_DENIED', 403, 'Only its author or who manages the record withdraws a comment.');
    if (!mine && !reason) throw reasonRequired();
    await tx.comment.update({
      where: { id },
      data: { withdrawnAt: ctx.now, withdrawnById: ctx.principal.userId, withdrawReason: reason, version: { increment: 1 } },
    });
    await writeAudit(tx, actorOf(ctx, target.unitId), {
      unitId: target.unitId,
      module: 'platform',
      entityType: 'Comment',
      entityId: id,
      root: { entityType: target.type, entityId: target.id },
      action: 'STATUS_CHANGE',
      changes: [{ field: 'withdrawn', old: false, new: true }],
      reason: reason ?? undefined,
    });
    const fresh = await tx.comment.findUniqueOrThrow({ where: { id }, select: commentSelect });
    return (await viewsOf(tx, ctx, target, [fresh]))[0] as CommentView;
  });
}
