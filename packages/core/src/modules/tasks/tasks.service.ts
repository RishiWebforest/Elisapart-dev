// Tasks (COM-09, COM-10, COM-11; first slice of 2e, docs/plans/demo-employees-tasks.md; slice 2e,
// docs/plans/shared-services-2e.md). A task belongs to one hotel and one responsible person. Its history
// is the audit trail of the record. Slice 2e: tasks from templates (TK-1), proof (TK-2), checklists
// (TK-3; `checklist.service.ts`), compliance reminders (TK-4), the source (TK-5), "given by me" (TK-6),
// occurrences of a recurring task (`series.service.ts`). Department tasks come with step 3.
import { isUniqueViolation } from '../../db/conflicts';
import { inOrder, withScope, type Tx } from '../../db/scope';
import { writeAudit } from '../../platform/audit/audit.service';
import { berlinDate, berlinDayEnd, berlinDayTime, berlinTime } from '../../platform/dates';
import { SYSTEM_USER_ID } from '../../platform/actor';
import { AppError } from '../../platform/errors';
import {
  afterName,
  decodeNameCursor,
  encodeNameCursor,
  isUuid,
  likeText,
  pageRequest,
  pageWithin,
  pickLimit,
  sortOf,
  sortText,
  type PickPage,
  type PickQuery,
  type Sort,
} from '../../platform/lists';
import { commentCount } from '../../platform/comments/comments.service';
import { notify } from '../../platform/notifications/notify';
import { newId } from '../../platform/ids';
import { allocateProcessNumber } from '../../platform/numbering/numbering.service';
import { authorize, can, scopeFilter, type EntityRule } from '../../platform/rights/engine/authorize';
import { actorOf, coversOwnRecords, grantsOfAccount, scopeOf } from '../../platform/rights/engine/context';
import type { AuthContext, EffectiveGrants } from '../../platform/rights/engine/types';
import { activeAssignment } from '../../platform/rights/visibility';
import type { Actor } from '../../platform/actor';
import { getSetting } from '../../platform/settings/settings.service';
import { ARCHIVE_SETTINGS } from '../../platform/settings/catalogue';
import { usableTemplates, type TemplateContent, type UsableTemplate } from '../../platform/templates/templates.service';
import { dueOf, dueText } from './due';
import { endTaskReminders, planTaskReminders } from './task-reminders';

export const VIEW = 'tasks.view';
export const CREATE = 'tasks.create_assign';
export const WORK = 'tasks.work';
export const MANAGE = 'tasks.manage';

export const notFound = () => new AppError('NOT_FOUND', 404, 'This record does not exist.');
export const versionConflict = () =>
  new AppError('VERSION_CONFLICT', 409, 'Someone else changed this task in the meantime. Please reload.');
export const invalidState = (message: string) => new AppError('INVALID_STATE', 409, message);
export const notYours = () => new AppError('RECORD_OUT_OF_SCOPE', 403, 'This record is outside your area.');
export const validation = (field: string, code: string, message: string) =>
  new AppError('VALIDATION_ERROR', 400, 'Some fields are not valid.', [{ field, code, message }]);
const assigneeNotInHotel = (field: string) =>
  new AppError('ASSIGNEE_NOT_IN_HOTEL', 422, 'This person has no access to the hotel of the task.', [
    { field, code: 'not_in_hotel', message: 'No access to this hotel' },
  ]);

/** "Own" tasks (K-1): I am responsible, I created it, or I review it. */
export const TASK_RULE: EntityRule = {
  unitField: 'unitId',
  ownWhere: (ctx) => ({
    OR: [{ assigneeUserId: ctx.principal.userId }, { createdById: ctx.principal.userId }, { reviewerUserId: ctx.principal.userId }],
  }),
};

export type TaskStatus = 'OPEN' | 'IN_PROGRESS' | 'FOR_REVIEW' | 'COMPLETED' | 'CANCELLED';
export const TASK_TABS = ['today', 'upcoming', 'overdue', 'in-progress', 'for-review', 'history'] as const;
export type TaskTab = (typeof TASK_TABS)[number];

interface Person {
  userId: string;
  displayName: string;
}

export interface TaskRow {
  id: string;
  number: string;
  title: string;
  unitId: string;
  unitShortName: string;
  status: TaskStatus;
  /** The day the task is due (Berlin), or null. */
  dueOn: string | null;
  /** The clock time it is due on that day (Berlin, HH:mm); null for a task due by the end of its day. */
  dueTime: string | null;
  /** Open and past its due moment: the set time, or the end of the day where no time is set. */
  overdue: boolean;
  /** A review sent it back. */
  returned: boolean;
  reviewRequired: boolean;
  assignee: Person;
  createdBy: Person;
  /** Who confirms the work, where a review is required. */
  reviewer: Person | null;
  /** TK-5: where the task comes from. */
  kind: 'ONE_OFF' | 'RECURRING' | 'CHECKLIST' | 'COMPLIANCE';
  template: { id: string; name: string; versionNo: number } | null;
  /** An occurrence of a recurring task. */
  seriesId: string | null;
  proofRequired: boolean;
  compliance: boolean;
  /** AR-1 (slice 2f): when it was archived (completed or cancelled); null while it is not. */
  archivedAt: string | null;
  /** A checklist task: how far it is (done and failed are both answered). */
  checklist: { total: number; done: number; failed: number } | null;
}

export interface TaskDetail extends TaskRow {
  unitName: string;
  description: string | null;
  createdAt: string;
  completedAt: string | null;
  cancelReason: string | null;
  /** Who pressed "done": from handing in for review on, and on a completed task (K-4). */
  doneBy: Person | null;
  version: number;
  /** Why it was sent back, while it is back with the person (from its last "send back"). */
  returnReason: string | null;
  /** Comments on the task (slice 2d), not counting withdrawn ones. */
  comments: number;
  /** An occurrence of a recurring task: its day. */
  occurrenceOn: string | null;
  /** Who cancelled it (a cancelled task), and who reopened it and why (while it is open again). */
  cancelledBy: string | null;
  reopened: { by: string; reason: string | null; at: string } | null;
  /** TK-2: proof is required and there is no file yet. */
  proofMissing: boolean;
  may: {
    start: boolean;
    complete: boolean;
    approve: boolean;
    sendBack: boolean;
    reopen: boolean;
    cancel: boolean;
    edit: boolean;
    /** Manages the task in every state (the creator with the right to create, or a task manager): CM-9. */
    manage: boolean;
    /** May open the recurring series the task comes from (review 04, F-19). */
    series: boolean;
  };
}

export interface TaskList {
  tab: TaskTab;
  scope: 'mine' | 'all' | 'given';
  items: TaskRow[];
  pagination: { page: number; limit: number; total: number };
  /** The order the rows are in, as it stands in an address (LS-1). */
  sort: string;
  /** Open tasks per tab, for the numbers on the tabs. */
  counts: Record<Exclude<TaskTab, 'history'>, number>;
  may: { create: boolean; seeAll: boolean };
}

const include = {
  unit: { select: { name: true, shortName: true } },
  assignee: { select: { id: true, displayName: true } },
  createdBy: { select: { id: true, displayName: true } },
  reviewer: { select: { id: true, displayName: true } },
  completedBy: { select: { id: true, displayName: true } },
  template: { select: { id: true, name: true } },
  checklist: { select: { items: { select: { result: true } } } },
};

/** LS-1: what the list can be sorted by. Without a choice: by due time, the history by last change. */
export const TASK_SORTS = ['due', 'title', 'created', 'updated'] as const;
export type TaskSort = (typeof TASK_SORTS)[number];
const DUE_FIRST: Sort<TaskSort> = { key: 'due', desc: false };
const NEWEST_FIRST: Sort<TaskSort> = { key: 'updated', desc: true };

async function loadTasks(tx: Tx, where: Record<string, unknown>, options: { skip?: number; take?: number; sort?: Sort<TaskSort> } = {}) {
  const sort = options.sort ?? DUE_FIRST;
  const way = sort.desc ? ('desc' as const) : ('asc' as const);
  return tx.task.findMany({
    where,
    include,
    orderBy: [
      // A task without a due day comes last, whichever way the days run.
      ...(sort.key === 'due'
        ? [{ dueAt: { sort: way, nulls: 'last' as const } }, { createdAt: way }]
        : sort.key === 'title'
          ? [{ title: way }]
          : sort.key === 'created'
            ? [{ createdAt: way }]
            : [{ updatedAt: way }]),
      { id: way },
    ],
    ...(options.skip !== undefined ? { skip: options.skip } : {}),
    ...(options.take !== undefined ? { take: options.take } : {}),
  });
}
export type Loaded = Awaited<ReturnType<typeof loadTasks>>[number];

const person = (user: { id: string; displayName: string }): Person => ({ userId: user.id, displayName: user.displayName });
const open = (status: TaskStatus) => status === 'OPEN' || status === 'IN_PROGRESS';

function rowOf(task: Loaded, now: Date): TaskRow {
  return {
    id: task.id,
    number: task.number,
    title: task.title,
    unitId: task.unitId,
    unitShortName: task.unit.shortName,
    status: task.status,
    ...dueOf(task),
    overdue: open(task.status) && task.dueAt !== null && task.dueAt <= now,
    returned: task.returnedAt !== null && task.status === 'IN_PROGRESS',
    reviewRequired: task.reviewRequired,
    assignee: person(task.assignee),
    createdBy: person(task.createdBy),
    reviewer: task.reviewer ? person(task.reviewer) : null,
    kind: task.kind,
    template: task.template ? { id: task.template.id, name: task.template.name, versionNo: task.templateVersionNo ?? 1 } : null,
    seriesId: task.seriesId,
    proofRequired: task.proofRequired,
    compliance: task.compliance,
    archivedAt: task.archivedAt ? task.archivedAt.toISOString() : null,
    checklist: task.checklist
      ? {
          total: task.checklist.items.length,
          done: task.checklist.items.filter((item) => item.result === 'DONE').length,
          failed: task.checklist.items.filter((item) => item.result === 'FAILED').length,
        }
      : null,
  };
}

// ── Reading ──────────────────────────────────────────────────────────────────

/**
 * The conditions of one tab at `now`; "today" ends at midnight in Berlin. A task is overdue from its due
 * moment on: the set time, or the end of its day (which is stored as the start of the next day, so a
 * task with the time 00:00 tomorrow is kept apart from a task due by the end of today).
 */
function tabWhere(tab: TaskTab, now: Date, historyFrom: Date = new Date(0)): Record<string, unknown> {
  const end = berlinDayEnd(berlinDate(now));
  const running = { status: { in: ['OPEN', 'IN_PROGRESS'] } };
  switch (tab) {
    case 'today':
      return {
        ...running,
        OR: [
          { allDay: true, dueAt: { gt: now, lte: end } },
          { allDay: false, dueAt: { gt: now, lt: end } },
        ],
      };
    case 'upcoming':
      return { ...running, OR: [{ dueAt: null }, { dueAt: { gt: end } }, { allDay: false, dueAt: end }] };
    case 'overdue':
      return { ...running, dueAt: { lte: now } };
    case 'in-progress':
      return { status: 'IN_PROGRESS' };
    case 'for-review':
      return { status: 'FOR_REVIEW' };
    case 'history':
      // AR-1 (slice 2f): the closed tasks of the last `tasks.history.days`; older ones are in the Archive.
      return { status: { in: ['COMPLETED', 'CANCELLED'] }, archivedAt: { gte: historyFrom } };
  }
}

/** "My tasks": what I am responsible for; under "for review" also what waits for my review; my history. */
function mineWhere(tab: TaskTab, userId: string): Record<string, unknown> {
  if (tab === 'for-review') return { OR: [{ assigneeUserId: userId }, { reviewerUserId: userId }] };
  if (tab === 'history') return { OR: [{ assigneeUserId: userId }, { createdById: userId }, { reviewerUserId: userId }] };
  return { assigneeUserId: userId };
}

/**
 * N-2: the number on "Tasks" in the menu: the person's own open tasks that are due today or overdue,
 * in one hotel or in all of theirs. Read inside the caller's transaction; a person without the right
 * to see tasks anywhere gets 0.
 */
export async function countDueTasks(tx: Tx, ctx: AuthContext, unitId: string | null): Promise<number> {
  const visible = await scopeFilter(tx, ctx, VIEW, TASK_RULE, unitId ? [unitId] : undefined);
  const end = berlinDayEnd(berlinDate(ctx.now));
  return tx.task.count({
    where: { AND: [visible, { assigneeUserId: ctx.principal.userId, status: { in: ['OPEN', 'IN_PROGRESS'] }, dueAt: { lte: end } }] },
  });
}

export interface TaskQuery {
  tab?: TaskTab;
  /** 'all': every task of the hotel the reader may see, for those who manage tasks; 'given': the tasks I gave others (TK-6). */
  scope?: 'mine' | 'all' | 'given';
  unitId?: string | null;
  /** LS-1: one of `TASK_SORTS`, `-` in front for descending. */
  sort?: string | null;
  page?: number;
  limit?: number;
}

/** COM-09 My tasks. */
export async function listTasks(ctx: AuthContext, query: TaskQuery = {}): Promise<TaskList> {
  const tab = query.tab ?? 'today';
  const asked = pageRequest(query);
  const { limit } = asked;
  const sort = sortOf(query.sort, TASK_SORTS, tab === 'history' ? NEWEST_FIRST : DUE_FIRST);
  const unitId = query.unitId ?? null;
  return withScope(scopeOf(ctx), async (tx) => {
    await authorize(tx, ctx, VIEW, { unitId: unitId ?? 'ANY', access: 'read' });
    const seeAll = await can(tx, ctx, MANAGE, { unitId: unitId ?? 'ANY', access: 'read' });
    const scope = query.scope === 'all' && seeAll ? 'all' : query.scope === 'given' ? 'given' : 'mine';
    const visible = await scopeFilter(tx, ctx, VIEW, TASK_RULE, unitId ? [unitId] : undefined);
    const me = ctx.principal.userId;
    const historyFrom = new Date(
      ctx.now.getTime() - (await getSetting(tx, ARCHIVE_SETTINGS.taskHistoryDays, { at: ctx.now })) * 86_400_000,
    );
    // TK-6 (review 03): the tasks I created for someone else, by the same tabs.
    const given = { createdById: me, assigneeUserId: { not: me } };
    const whereOf = (t: TaskTab) => ({
      AND: [visible, tabWhere(t, ctx.now, historyFrom), ...(scope === 'mine' ? [mineWhere(t, me)] : scope === 'given' ? [given] : [])],
    });
    const countTabs = TASK_TABS.filter((t): t is Exclude<TaskTab, 'history'> => t !== 'history');
    const total = await tx.task.count({ where: whereOf(tab) });
    const page = pageWithin(asked.page, limit, total);
    const [tasks, mayCreate, ...counted] = await inOrder([
      () => loadTasks(tx, whereOf(tab), { skip: (page - 1) * limit, take: limit, sort }),
      () => can(tx, ctx, CREATE, { unitId: unitId ?? 'ANY', access: 'write' }),
      ...countTabs.map((t) => () => tx.task.count({ where: whereOf(t) })),
    ]);
    return {
      tab,
      scope,
      items: tasks.map((task) => rowOf(task, ctx.now)),
      pagination: { page, limit, total },
      sort: sortText(sort),
      counts: Object.fromEntries(countTabs.map((t, index) => [t, counted[index] ?? 0])) as TaskList['counts'],
      may: { create: mayCreate, seeAll },
    };
  });
}

/** K-1: the task if the reader may see it; "not found" otherwise. */
export async function loadVisible(tx: Tx, ctx: AuthContext, id: string): Promise<Loaded> {
  if (!isUuid(id)) throw notFound();
  const visible = await scopeFilter(tx, ctx, VIEW, TASK_RULE);
  const [task] = await loadTasks(tx, { AND: [{ id }, visible] });
  if (task) return task;
  // Review 05, F-36: a task of the person the reader stands in for, or one taken over while the reader
  // was away, opens from Home and from the return summary.
  const { readsTaskThroughRepresentation } = await import('../hr/representation.service');
  if (!(await readsTaskThroughRepresentation(tx, ctx.principal.userId, id, ctx.now))) throw notFound();
  const [represented] = await loadTasks(tx, { id });
  if (!represented) throw notFound();
  return represented;
}

export interface Roles {
  assignee: boolean;
  creator: boolean;
  reviewer: boolean;
  manage: boolean;
}

export async function rolesOf(tx: Tx, ctx: AuthContext, task: Loaded): Promise<Roles> {
  const me = ctx.principal.userId;
  return {
    assignee: task.assigneeUserId === me,
    creator: task.createdById === me,
    reviewer: task.reviewerUserId === me,
    manage: await can(tx, ctx, MANAGE, { unitId: task.unitId, access: 'write' }),
  };
}

/**
 * A task as the file service needs it (slice 2c, FL-2): visible to the reader or "not found"; whether
 * files may still be added (open, in progress, for review); whether the reader manages it (creator
 * with `tasks.create_assign`, or a task manager).
 */
export async function taskForFiles(
  tx: Tx,
  ctx: AuthContext,
  id: string,
): Promise<{ unitId: string; label: string; open: boolean; manage: boolean; fixed: boolean }> {
  const task = await loadVisible(tx, ctx, id);
  const roles = await rolesOf(tx, ctx, task);
  const manage = roles.manage || (roles.creator && (await can(tx, ctx, CREATE, { unitId: task.unitId, access: 'write' })));
  return {
    unitId: task.unitId,
    label: `${task.number} · ${task.title}`,
    open: task.status === 'OPEN' || task.status === 'IN_PROGRESS' || task.status === 'FOR_REVIEW',
    manage,
    // K-7: proof stays on a task once it is handed in.
    // F-38: proof stays once the task is handed in or done; a cancelled task's files can be removed.
    fixed: task.proofRequired && handedIn(task.status) && task.status !== 'CANCELLED',
  };
}

/** K-7: handed in for review, or closed: what was handed in stays as it is. */
export const handedIn = (status: string): boolean => status === 'FOR_REVIEW' || status === 'COMPLETED' || status === 'CANCELLED';

/**
 * Review 05, F-27 (K-7): taking proof off a task that asks for it, run when the file has left (`onUnlinked`).
 * It holds the task's row, as "done" does, so the two follow one another: once the task is handed in, the
 * last proof stays. A removal by the system (a virus) goes through; approving checks again.
 */
export async function guardProofRemoval(tx: Tx, byUserId: string, taskId: string): Promise<void> {
  if (byUserId === SYSTEM_USER_ID) return;
  await tx.$queryRaw`SELECT 1 AS locked FROM tasks WHERE id = ${taskId}::uuid FOR UPDATE`;
  const task = await tx.task.findUnique({ where: { id: taskId }, select: { status: true, proofRequired: true } });
  if (task?.proofRequired && handedIn(task.status) && task.status !== 'CANCELLED' && (await proofCount(tx, taskId)) === 0)
    throw new AppError('INVALID_STATE', 409, 'The proof of a task that was handed in stays.');
}

/** TK-2: the files on a task (its "Files" block). */
const proofCount = (tx: Tx, taskId: string) =>
  tx.fileLink.count({ where: { entityType: 'Task', entityId: taskId, purpose: 'attachment', unlinkedAt: null } });

/** Who cancelled a task, and who reopened it and why, from its history (row 16 of the 2e plan). */
async function closingFacts(tx: Tx, task: Loaded): Promise<{ cancelledBy: string | null; reopened: TaskDetail['reopened'] }> {
  if (task.status === 'CANCELLED') {
    const entry = await tx.auditEntry.findFirst({
      where: {
        rootEntityType: 'Task',
        rootEntityId: task.id,
        entityType: 'Task',
        action: 'STATUS_CHANGE',
        changes: { array_contains: [{ field: 'status', new: 'CANCELLED' }] },
      },
      orderBy: [{ occurredAt: 'desc' }, { id: 'desc' }],
      select: { actorLabel: true },
    });
    return { cancelledBy: entry?.actorLabel ?? null, reopened: null };
  }
  if (task.status !== 'IN_PROGRESS') return { cancelledBy: null, reopened: null };
  const last = await tx.auditEntry.findFirst({
    where: { rootEntityType: 'Task', rootEntityId: task.id, entityType: 'Task', action: { in: ['REOPEN', 'RETURN'] } },
    orderBy: [{ occurredAt: 'desc' }, { id: 'desc' }],
    select: { action: true, actorLabel: true, reason: true, occurredAt: true },
  });
  return {
    cancelledBy: null,
    reopened: last?.action === 'REOPEN' ? { by: last.actorLabel, reason: last.reason, at: last.occurredAt.toISOString() } : null,
  };
}

async function detailOf(tx: Tx, ctx: AuthContext, task: Loaded): Promise<TaskDetail> {
  const roles = await rolesOf(tx, ctx, task);
  const works = roles.manage || (roles.assignee && (await can(tx, ctx, WORK, { unitId: task.unitId, access: 'write' })));
  const reviews = roles.manage || (roles.reviewer && (await can(tx, ctx, WORK, { unitId: task.unitId, access: 'write' })));
  const owns = roles.manage || (roles.creator && (await can(tx, ctx, CREATE, { unitId: task.unitId, access: 'write' })));
  // K-4: whoever did the task or pressed "done" on it does not approve it, with any right.
  const mayReview = reviews && !roles.assignee && task.completedById !== ctx.principal.userId && task.status === 'FOR_REVIEW';
  return {
    ...rowOf(task, ctx.now),
    unitName: task.unit.name,
    description: task.description,
    createdAt: task.createdAt.toISOString(),
    completedAt: task.completedAt?.toISOString() ?? null,
    cancelReason: task.cancelReason,
    doneBy: task.completedBy ? person(task.completedBy) : null,
    version: task.version,
    comments: await commentCount(tx, 'Task', task.id),
    occurrenceOn: task.occurrenceOn ? task.occurrenceOn.toISOString().slice(0, 10) : null,
    ...(await closingFacts(tx, task)),
    proofMissing: task.proofRequired && (await proofCount(tx, task.id)) === 0,
    returnReason:
      task.returnedAt !== null && task.status === 'IN_PROGRESS'
        ? ((
            await tx.auditEntry.findFirst({
              where: { rootEntityType: 'Task', rootEntityId: task.id, action: 'RETURN' },
              orderBy: [{ occurredAt: 'desc' }, { id: 'desc' }],
              select: { reason: true },
            })
          )?.reason ?? null)
        : null,
    may: {
      start: works && task.status === 'OPEN',
      complete: works && open(task.status),
      approve: mayReview,
      sendBack: mayReview,
      reopen: owns && task.status === 'COMPLETED',
      // K-8: a compliance task is cancelled only by who manages tasks.
      cancel: (task.compliance ? roles.manage : owns) && (open(task.status) || task.status === 'FOR_REVIEW'),
      edit: owns && open(task.status),
      manage: owns,
      series: task.seriesId
        ? (await tx.taskSeries.count({ where: { AND: [{ id: task.seriesId }, await scopeFilter(tx, ctx, VIEW, TASK_RULE)] } })) > 0
        : false,
    },
  };
}

/** COM-10 Task detail. */
export async function getTask(ctx: AuthContext, id: string): Promise<TaskDetail> {
  return withScope(scopeOf(ctx), async (tx) => {
    await authorize(tx, ctx, VIEW, { unitId: 'ANY', access: 'read' });
    return detailOf(tx, ctx, await loadVisible(tx, ctx, id));
  });
}

// ── Who can be responsible ───────────────────────────────────────────────────

/** K-2, first half: internal accounts that hold a running role reaching this hotel. The second half is `worksTasks`. */
async function assignableWhere(tx: Tx, unitId: string, now: Date): Promise<Record<string, unknown>> {
  const unit = await tx.unit.findUnique({ where: { id: unitId }, select: { type: true } });
  if (!unit) throw notFound();
  const reaches = [
    { scopeType: 'UNIT', scopeUnitId: unitId },
    { scopeType: 'GROUP_WIDE' },
    {
      scopeType: 'UNIT_GROUP',
      scopeUnitGroup: { members: { some: { memberUnitId: unitId, OR: [{ validTo: null }, { validTo: { gt: now } }] } } },
    },
    ...(unit.type === 'HOTEL' ? [{ scopeType: 'ALL_HOTELS' }] : []),
  ];
  return {
    kind: 'INTERNAL',
    status: { in: ['ACTIVE', 'INVITED'] },
    roleAssignments: { some: { AND: [activeAssignment(now), { OR: reaches }] } },
  };
}

export interface Assignee extends Person {
  /** The person's department in this hotel, when they have an employee record there. */
  departmentName: string | null;
}

/**
 * The people a task of this hotel can be given to (COM-11, picker COM-30): searched by name and handed
 * out in parts (rule PK-1). K-2 decides who is in it: the candidates come from the database in the
 * order of their names, and each is kept only if they can see and work their own tasks here.
 */
export async function listAssignees(ctx: AuthContext, unitId: string, query: PickQuery = {}): Promise<PickPage<Assignee>> {
  const limit = pickLimit(query.limit);
  const q = likeText((query.q ?? '').trim());
  let after = query.cursor ? decodeNameCursor(query.cursor) : null;
  const items: Assignee[] = [];
  const BATCH = 50;
  // A bounded number of reads per request; a hotel where few of many accounts can work tasks goes on with "more".
  for (let round = 0; round < 8; round += 1) {
    const from = after;
    const candidates = await withScope(scopeOf(ctx), async (tx) => {
      // Who creates tasks, or manages them (review 03 F-21: a task manager without "create" got an empty list).
      if (!(await can(tx, ctx, MANAGE, { unitId, access: 'read' }))) await authorize(tx, ctx, CREATE, { unitId, access: 'read' });
      const today = new Date(`${berlinDate(ctx.now)}T00:00:00.000Z`);
      const users = await tx.user.findMany({
        where: {
          AND: [
            await assignableWhere(tx, unitId, ctx.now),
            ...(q ? [{ displayName: { contains: q, mode: 'insensitive' as const } }] : []),
            ...(from ? [afterName('displayName', from)] : []),
          ],
        },
        orderBy: [{ displayName: 'asc' }, { id: 'asc' }],
        take: BATCH,
        select: {
          id: true,
          displayName: true,
          employee: {
            select: {
              assignments: {
                where: { unitId, effectiveFrom: { lte: today }, OR: [{ effectiveTo: null }, { effectiveTo: { gt: today } }] },
                select: { unitDepartment: { select: { department: { select: { name: true } } } } },
                take: 1,
              },
            },
          },
        },
      });
      return users.map((user) => ({
        userId: user.id,
        displayName: user.displayName,
        departmentName: user.employee?.assignments[0]?.unitDepartment.department.name ?? null,
      }));
    });
    // K-2: only people who can see and work their own tasks here. After the transaction, one after the
    // other: each answer comes from the grant cache or from one read of that person's grants.
    let examined = 0;
    for (const person of candidates) {
      examined += 1;
      after = { name: person.displayName, id: person.userId };
      if (worksTasks(await grantsOfAccount(person.userId, ctx.now), unitId)) items.push(person);
      if (items.length === limit) break;
    }
    const exhausted = candidates.length < BATCH && examined === candidates.length;
    if (exhausted) return { items, nextCursor: null };
    if (items.length === limit) break;
  }
  return { items, nextCursor: after ? encodeNameCursor(after.name, after.id) : null };
}

/**
 * K-2, second half: the person can see and work their own tasks in the hotel. Their grants are read
 * with `grantsOfAccount` before the transaction starts (see there) and judged here.
 */
const worksTasks = (grants: EffectiveGrants | null, unitId: string) => coversOwnRecords(grants, unitId, [VIEW, WORK]);

export async function assertAssignable(
  tx: Tx,
  unitId: string,
  userId: string,
  grants: EffectiveGrants | null,
  now: Date,
  field: string,
): Promise<void> {
  const found = await tx.user.findFirst({ where: { AND: [{ id: userId }, await assignableWhere(tx, unitId, now)] }, select: { id: true } });
  if (!found || !worksTasks(grants, unitId)) throw assigneeNotInHotel(field);
}

// ── Creating and changing ────────────────────────────────────────────────────

export interface TaskInput {
  title: string;
  description?: string | null;
  assigneeUserId: string;
  /** YYYY-MM-DD, the day the task is due; null for none. */
  dueOn?: string | null;
  /** HH:mm (Berlin), the clock time it is due on that day; null: by the end of the day. Only with a day. */
  dueTime?: string | null;
}

export interface CreateTaskInput extends TaskInput {
  unitId: string;
  reviewRequired?: boolean;
  /** Who reviews; the creator when left out. */
  reviewerUserId?: string | null;
  /** TK-1: a template usable in the hotel (central or the hotel's own). */
  templateId?: string | null;
  /** TK-2, TK-4; from the template unless set (a locked template's are kept). */
  proofRequired?: boolean;
  compliance?: boolean;
}

/** What a new task is made of: from "New task" or from a recurring series (one way to make a task). */
export interface NewTask {
  id: string;
  unitId: string;
  title: string;
  description: string | null;
  assigneeUserId: string;
  dueOn: string | null;
  dueTime: string | null;
  reviewRequired: boolean;
  reviewerUserId: string | null;
  proofRequired: boolean;
  compliance: boolean;
  createdById: string;
  template: { id: string; versionNo: number; kind: 'TASK' | 'CHECKLIST'; content: TemplateContent } | null;
  series: { id: string; occurrenceOn: string } | null;
}

/** Who makes a task: the person (from "New task") or the system for them (an occurrence). */
export interface Maker {
  actor: Actor;
  /** Who is not told about their own action; null: the system. */
  userId: string | null;
  displayName: string;
  /** The responsible person is not told (an occurrence after the first of a series). */
  quiet?: boolean;
}

/**
 * Writes a task with its number, its checklist (copied from the template version), its history entry,
 * the message to the responsible person and its reminders, in the caller's transaction. The caller has
 * checked who may make it and who may be responsible.
 */
export async function insertTask(tx: Tx, by: Maker, data: NewTask): Promise<void> {
  const number = await allocateProcessNumber(tx, {
    unitId: data.unitId,
    type: 'TSK',
    entityType: 'Task',
    entityId: data.id,
    at: new Date(),
  });
  const due = dueColumns(data.dueOn, data.dueTime);
  const checklist = data.template?.kind === 'CHECKLIST';
  await tx.task.create({
    data: {
      id: data.id,
      unitId: data.unitId,
      number,
      title: data.title,
      description: data.description,
      kind: checklist ? 'CHECKLIST' : data.series ? 'RECURRING' : data.compliance ? 'COMPLIANCE' : 'ONE_OFF',
      sourceType: data.series ? 'recurring' : 'manual',
      assigneeUserId: data.assigneeUserId,
      ...due,
      reviewRequired: data.reviewRequired,
      reviewerUserId: data.reviewRequired ? data.reviewerUserId : null,
      proofRequired: data.proofRequired,
      compliance: data.compliance,
      templateId: data.template?.id ?? null,
      templateVersionNo: data.template?.versionNo ?? null,
      seriesId: data.series?.id ?? null,
      occurrenceOn: data.series ? new Date(`${data.series.occurrenceOn}T00:00:00Z`) : null,
      createdById: data.createdById,
      updatedById: data.createdById,
    },
  });
  if (checklist && data.template) {
    const runId = newId();
    await tx.checklistRun.create({
      data: { id: runId, unitId: data.unitId, taskId: data.id, templateId: data.template.id, templateVersionNo: data.template.versionNo },
    });
    await tx.checklistItem.createMany({
      data: (data.template.content.items ?? []).map((item, index) => ({
        id: newId(),
        unitId: data.unitId,
        runId,
        position: index + 1,
        label: item.label,
        kind: item.kind,
        photoRequired: item.photoRequired,
        target: item.kind === 'NUMBER' && item.target !== null && item.target !== undefined ? item.target : null,
      })),
    });
  }
  await writeAudit(tx, by.actor, {
    unitId: data.unitId,
    module: 'tasks',
    entityType: 'Task',
    entityId: data.id,
    processNumber: number,
    action: 'CREATE',
    changes: [
      { field: 'title', old: null, new: data.title },
      { field: 'assignee', old: null, new: data.assigneeUserId },
      { field: 'dueOn', old: null, new: data.dueOn },
      ...(data.dueTime ? [{ field: 'dueTime', old: null, new: data.dueTime }] : []),
      // Review 03 F-09: the creation says whether a review is required and who reviews.
      ...(data.reviewRequired ? [{ field: 'reviewer', old: null, new: data.reviewerUserId }] : []),
      ...(data.template
        ? [
            { field: 'template', old: null, new: data.template.id },
            { field: 'templateVersion', old: null, new: data.template.versionNo },
          ]
        : []),
      ...(data.proofRequired ? [{ field: 'proofRequired', old: null, new: true }] : []),
      ...(data.compliance ? [{ field: 'compliance', old: null, new: true }] : []),
      ...(data.series ? [{ field: 'occurrenceOn', old: null, new: data.series.occurrenceOn }] : []),
    ],
  });
  if (data.assigneeUserId !== by.userId && !by.quiet) {
    await notify(tx, {
      event: 'tasks.task.assigned',
      recordType: 'Task',
      recordId: data.id,
      unitId: data.unitId,
      recipients: { users: [data.assigneeUserId] },
      actorUserId: by.userId,
      params: { title: data.title, actor: by.displayName, due: dueText(due), comment: null, reason: null },
    });
  }
  await planTaskReminders(
    tx,
    { id: data.id, unitId: data.unitId, assigneeUserId: data.assigneeUserId, compliance: data.compliance, ...due },
    new Date(),
  );
}

/** The hotels where the person manages tasks (RC-5: who may make a task recurring). */
export function tasksManagedIn(ctx: AuthContext): string[] {
  const units: string[] = [];
  for (const [unitId, keys] of ctx.grants.units) {
    const grant = keys.get(MANAGE);
    if (grant && grant.missing.length === 0 && grant.scopes.length > 0) units.push(unitId);
  }
  return units;
}

/** TK-1, `GET /task-templates`: the templates "New task" offers in a hotel (for who may create tasks there). */
export async function taskTemplates(ctx: AuthContext, unitId: string, kind?: 'TASK' | 'CHECKLIST'): Promise<UsableTemplate[]> {
  return withScope(scopeOf(ctx), async (tx) => {
    await authorize(tx, ctx, CREATE, { unitId, access: 'write' });
    return usableTemplates(tx, unitId, kind ?? null);
  });
}

/** TK-1: a template usable for a task of this hotel; `VALIDATION_ERROR` on `templateId` otherwise. */
export async function templateFor(tx: Tx, unitId: string, templateId: string): Promise<UsableTemplate> {
  if (!isUuid(templateId)) throw validation('templateId', 'not_usable', 'This template cannot be used in this hotel.');
  const template = (await usableTemplates(tx, unitId)).find((entry) => entry.id === templateId);
  if (!template) throw validation('templateId', 'not_usable', 'This template cannot be used in this hotel.');
  return template;
}

/** What a template fills in: a locked one decides; otherwise what the person sent, else the template's. */
export function fromTemplate(
  template: UsableTemplate | null,
  input: { description?: string | null; reviewRequired?: boolean; proofRequired?: boolean; compliance?: boolean },
) {
  const content = template?.content;
  const locked = template?.use === 'LOCKED';
  const pick = <T>(sent: T | undefined, fromIt: T | undefined, fallback: T): T =>
    locked && fromIt !== undefined ? fromIt : (sent ?? fromIt ?? fallback);
  return {
    description:
      (locked
        ? (content?.description ?? null)
        : input.description !== undefined
          ? input.description?.trim() || null
          : (content?.description ?? null)) ?? null,
    reviewRequired: pick(input.reviewRequired, content?.reviewRequired, false),
    proofRequired: pick(input.proofRequired, content?.proofRequired, false),
    compliance: pick(input.compliance, content?.compliance, false),
  };
}

/** The stored due moment of a day and an optional clock time. */
export function dueColumns(dueOn: string | null | undefined, dueTime: string | null | undefined): { dueAt: Date | null; allDay: boolean } {
  if (!dueOn) {
    if (dueTime) throw validation('dueTime', 'needs_day', 'A time needs a due date.');
    return { dueAt: null, allDay: true };
  }
  if (!dueTime) return { dueAt: berlinDayEnd(dueOn), allDay: true };
  const dueAt = berlinDayTime(dueOn, dueTime);
  // DT-1 (review 03, F-08): on the night the clocks go forward the hour from 02:00 to 03:00 does not
  // exist. Such a time is refused, not moved by an hour without a word.
  if (berlinDate(dueAt) !== dueOn || berlinTime(dueAt) !== dueTime)
    throw validation('dueTime', 'no_such_time', 'This time does not exist on that day (the clocks change).');
  return { dueAt, allDay: false };
}

async function audit(
  tx: Tx,
  ctx: AuthContext,
  task: { id: string; unitId: string; number: string },
  action: 'CREATE' | 'UPDATE' | 'STATUS_CHANGE' | 'APPROVE' | 'RETURN' | 'REOPEN',
  changes: { field: string; old: unknown; new: unknown }[],
  reason?: string,
): Promise<void> {
  await writeAudit(tx, actorOf(ctx, task.unitId), {
    unitId: task.unitId,
    module: 'tasks',
    entityType: 'Task',
    entityId: task.id,
    processNumber: task.number,
    action,
    changes,
    ...(reason ? { reason } : {}),
  });
}

/** COM-11 New task. The same request sent twice returns the task. */
export async function createTask(ctx: AuthContext, id: string, input: CreateTaskInput): Promise<TaskDetail> {
  // K-2: the grants of the people named, read before the transaction (see `grantsOfAccount`).
  const assigneeGrants = await grantsOfAccount(input.assigneeUserId, ctx.now);
  const reviewerGrants = input.reviewerUserId ? await grantsOfAccount(input.reviewerUserId, ctx.now) : null;
  const again = () =>
    withScope(scopeOf(ctx), async (tx) => {
      const visible = await scopeFilter(tx, ctx, VIEW, TASK_RULE);
      const [existing] = await loadTasks(tx, { AND: [{ id }, visible] });
      return existing ? detailOf(tx, ctx, existing) : null;
    });
  return withScope(scopeOf(ctx), async (tx) => {
    await authorize(tx, ctx, CREATE, { unitId: input.unitId, access: 'write' });
    // An id that exists is this request sent again, or a task the person may not see: never a second write.
    if (await tx.$queryRaw<{ id: string }[]>`SELECT id FROM tasks WHERE id = ${id}::uuid`.then((rows) => rows.length > 0)) {
      return detailOf(tx, ctx, await loadVisible(tx, ctx, id));
    }
    const me = ctx.principal.userId;
    const template = input.templateId ? await templateFor(tx, input.unitId, input.templateId) : null;
    const filled = fromTemplate(template, input);
    const reviewRequired = filled.reviewRequired;
    const reviewerUserId = reviewRequired ? (input.reviewerUserId ?? me) : null;
    // K-4: the person who does the task cannot be the one who approves it.
    if (reviewerUserId && reviewerUserId === input.assigneeUserId) {
      throw validation('reviewerUserId', 'same_as_assignee', 'The reviewer must be someone other than the responsible person.');
    }
    await assertAssignable(tx, input.unitId, input.assigneeUserId, assigneeGrants, ctx.now, 'assigneeUserId');
    if (reviewerUserId && reviewerUserId !== me) {
      await assertAssignable(tx, input.unitId, reviewerUserId, reviewerGrants, ctx.now, 'reviewerUserId');
    }
    await insertTask(
      tx,
      { actor: actorOf(ctx, input.unitId), userId: me, displayName: ctx.principal.displayName },
      {
        id,
        unitId: input.unitId,
        title: input.title.trim(),
        description: filled.description,
        assigneeUserId: input.assigneeUserId,
        dueOn: input.dueOn ?? null,
        dueTime: input.dueTime ?? null,
        reviewRequired,
        reviewerUserId,
        proofRequired: filled.proofRequired,
        compliance: filled.compliance,
        createdById: me,
        template: template ? { id: template.id, versionNo: template.versionNo, kind: template.kind, content: template.content } : null,
        series: null,
      },
    );
    return detailOf(tx, ctx, await loadVisible(tx, ctx, id));
  }).catch(async (error: unknown) => {
    if (!isUniqueViolation(error)) throw error;
    // Two requests with the same id at the same moment, or an id that belongs to a task of a hotel
    // the person cannot see: the task if it is theirs to see, "not found" otherwise.
    const existing = await again();
    if (existing) return existing;
    throw notFound();
  });
}

/**
 * The start of every change to one task: lock the row, read it as the actor may see it, check the
 * version. The caller then checks who the actor is for this task and the state.
 */
export async function forChange(tx: Tx, ctx: AuthContext, id: string, version: number): Promise<{ task: Loaded; roles: Roles }> {
  await tx.$queryRaw`SELECT 1 AS locked FROM tasks WHERE id = ${id}::uuid FOR UPDATE`;
  const task = await loadVisible(tx, ctx, id);
  const roles = await rolesOf(tx, ctx, task);
  if (task.version !== version) throw versionConflict();
  return { task, roles };
}

/** The right the action needs, in the task's hotel; then "is it this person's task to do that?". */
export async function allow(tx: Tx, ctx: AuthContext, task: Loaded, roles: Roles, key: string, mine: boolean): Promise<void> {
  await authorize(tx, ctx, roles.manage ? MANAGE : key, { unitId: task.unitId, access: 'write' });
  if (!roles.manage && !mine) throw notYours();
}

type TaskEvent = 'tasks.task.assigned' | 'tasks.task.for-review' | 'tasks.task.returned' | 'tasks.task.cancelled' | 'tasks.task.reopened';

/**
 * Tells one person about this task (slice 2b, NT-9), in the transaction of the change. The worker checks
 * that they may see it; nobody is told about their own action.
 */
async function tell(
  tx: Tx,
  ctx: AuthContext,
  task: { id: string; unitId: string; title: string; dueAt: Date | null; allDay: boolean },
  event: TaskEvent,
  recipient: string | null,
  extra: { comment?: string; reason?: string } = {},
): Promise<void> {
  if (!recipient) return;
  await notify(tx, {
    event,
    recordType: 'Task',
    recordId: task.id,
    unitId: task.unitId,
    recipients: { users: [recipient] },
    actorUserId: ctx.principal.userId,
    params: {
      title: task.title,
      actor: ctx.principal.displayName,
      due: dueText(task),
      comment: extra.comment ?? null,
      reason: extra.reason ?? null,
    },
  });
}

export async function move(
  tx: Tx,
  ctx: AuthContext,
  task: Loaded,
  to: TaskStatus,
  data: Record<string, unknown>,
  action: 'STATUS_CHANGE' | 'APPROVE' | 'RETURN' | 'REOPEN',
  reason?: string,
): Promise<TaskDetail> {
  await tx.task.update({
    where: { id: task.id },
    // AR-1 (slice 2f): completed or cancelled is archived; anything else (reopened) is not.
    data: {
      status: to,
      ...data,
      archivedAt: to === 'COMPLETED' || to === 'CANCELLED' ? ctx.now : null,
      version: { increment: 1 },
      updatedById: ctx.principal.userId,
    },
  });
  await audit(tx, ctx, task, action, [{ field: 'status', old: task.status, new: to }], reason);
  return detailOf(tx, ctx, await loadVisible(tx, ctx, task.id));
}

/** Open → in progress, by the responsible person. */
export async function startTask(ctx: AuthContext, id: string, input: { version: number }): Promise<TaskDetail> {
  return withScope(scopeOf(ctx), async (tx) => {
    const { task, roles } = await forChange(tx, ctx, id, input.version);
    await allow(tx, ctx, task, roles, WORK, roles.assignee);
    if (task.status !== 'OPEN') throw invalidState('Only an open task can be started.');
    return move(tx, ctx, task, 'IN_PROGRESS', {}, 'STATUS_CHANGE');
  });
}

/** Done: completed, or handed in for review when the task asks for one. */
export async function completeTask(ctx: AuthContext, id: string, input: { version: number }): Promise<TaskDetail> {
  return withScope(scopeOf(ctx), async (tx) => {
    const { task, roles } = await forChange(tx, ctx, id, input.version);
    await allow(tx, ctx, task, roles, WORK, roles.assignee);
    if (!open(task.status)) throw invalidState('This task is not open.');
    // TK-3: a checklist needs every item answered.
    if (task.checklist) {
      const items = await tx.checklistItem.findMany({
        where: { run: { taskId: task.id }, result: 'OPEN' },
        select: { position: true },
        orderBy: { position: 'asc' },
      });
      if (items.length > 0) {
        throw new AppError('CHECKLIST_INCOMPLETE', 422, 'Some items of the checklist are not answered yet.', [
          { field: 'checklist', code: 'open_items', message: items.map((item) => item.position).join(',') },
        ]);
      }
    }
    // TK-2: proof is at least one file on the task.
    if (task.proofRequired && (await proofCount(tx, task.id)) === 0) {
      throw new AppError('PROOF_REQUIRED', 422, 'This task needs a file as proof before it is done.', [
        { field: 'proof', code: 'required', message: 'Required' },
      ]);
    }
    // K-4: the task keeps who handed it in; that person does not approve it.
    // Handed in or done: the reminders of the task will not come (RM-1).
    await endTaskReminders(tx, task.id, task.reviewRequired ? 'handed in' : 'done');
    if (task.reviewRequired) {
      await tell(tx, ctx, task, 'tasks.task.for-review', task.reviewerUserId);
      return move(tx, ctx, task, 'FOR_REVIEW', { returnedAt: null, completedById: ctx.principal.userId }, 'STATUS_CHANGE');
    }
    return move(tx, ctx, task, 'COMPLETED', { completedAt: ctx.now, completedById: ctx.principal.userId }, 'STATUS_CHANGE');
  });
}

/** K-4: the review. Approve completes the task; send back returns it with a comment. */
export async function reviewTask(
  ctx: AuthContext,
  id: string,
  input: { version: number; decision: 'APPROVE' | 'RETURN'; comment?: string | null },
): Promise<TaskDetail> {
  return withScope(scopeOf(ctx), async (tx) => {
    const { task, roles } = await forChange(tx, ctx, id, input.version);
    await allow(tx, ctx, task, roles, WORK, roles.reviewer);
    if (roles.assignee || task.completedById === ctx.principal.userId) {
      throw new AppError('OWN_REQUEST_NOT_ALLOWED', 403, 'You cannot review a task you did or handed in yourself.');
    }
    if (task.status !== 'FOR_REVIEW') throw invalidState('This task is not waiting for review.');
    const comment = input.comment?.trim() || undefined;
    if (input.decision === 'APPROVE') {
      // K-7: what is approved is what is there now. Proof that is gone (a virus was found in it) is missing.
      if (task.proofRequired && (await proofCount(tx, task.id)) === 0) {
        throw new AppError('PROOF_REQUIRED', 422, 'The proof of this task is missing: send the task back.', [
          { field: 'proof', code: 'required', message: 'Required' },
        ]);
      }
      const { missingPhotos } = await import('./checklist.service');
      const photos = await missingPhotos(tx, task.id);
      if (photos.length > 0) {
        throw new AppError('PHOTO_REQUIRED', 422, 'A photo of the checklist is missing: send the task back.', [
          { field: 'photo', code: 'required', message: photos.join(',') },
        ]);
      }
      // Who pressed "done" stays on the record; the approver is the actor of this history entry.
      const doneById = task.completedById ?? task.assigneeUserId;
      return move(tx, ctx, task, 'COMPLETED', { completedAt: ctx.now, completedById: doneById }, 'APPROVE', comment);
    }
    if (!comment) throw validation('comment', 'required', 'Say what is missing.');
    await tell(tx, ctx, task, 'tasks.task.returned', task.assigneeUserId, { comment });
    await planTaskReminders(tx, task, ctx.now);
    return move(tx, ctx, task, 'IN_PROGRESS', { returnedAt: ctx.now, completedById: null }, 'RETURN', comment);
  });
}

/** Completed → in progress again, by the creator or a task manager, with a reason. */
export async function reopenTask(ctx: AuthContext, id: string, input: { version: number; reason: string }): Promise<TaskDetail> {
  return withScope(scopeOf(ctx), async (tx) => {
    const { task, roles } = await forChange(tx, ctx, id, input.version);
    await allow(tx, ctx, task, roles, CREATE, roles.creator);
    if (task.status !== 'COMPLETED') throw invalidState('Only a completed task can be reopened.');
    await tell(tx, ctx, task, 'tasks.task.reopened', task.assigneeUserId, { reason: input.reason.trim() });
    await planTaskReminders(tx, task, ctx.now);
    return move(tx, ctx, task, 'IN_PROGRESS', { completedAt: null, completedById: null, returnedAt: null }, 'REOPEN', input.reason.trim());
  });
}

/** Cancels a task that is not completed, by the creator or a task manager, with a reason. */
export async function cancelTask(ctx: AuthContext, id: string, input: { version: number; reason: string }): Promise<TaskDetail> {
  return withScope(scopeOf(ctx), async (tx) => {
    const { task, roles } = await forChange(tx, ctx, id, input.version);
    await allow(tx, ctx, task, roles, CREATE, roles.creator);
    // K-8 (review 04, decision 6): a compliance task is cancelled only by who manages tasks, with a reason.
    if (task.compliance && !roles.manage)
      throw new AppError('PERMISSION_DENIED', 403, 'A compliance task is cancelled only by who manages tasks.', [
        { field: 'permission', code: MANAGE, message: 'This right is missing.' },
      ]);
    if (task.status === 'COMPLETED' || task.status === 'CANCELLED') throw invalidState('This task is closed already.');
    const reason = input.reason.trim();
    if (!reason)
      throw new AppError('REASON_REQUIRED', 422, 'Cancelling a task needs a reason.', [
        { field: 'reason', code: 'required', message: 'Required' },
      ]);
    await tell(tx, ctx, task, 'tasks.task.cancelled', task.assigneeUserId, { reason });
    await endTaskReminders(tx, task.id, 'cancelled');
    return move(tx, ctx, task, 'CANCELLED', { cancelReason: reason, completedById: null }, 'STATUS_CHANGE', reason);
  });
}

/**
 * Title, description, due date and responsible person of an open task, by the creator or a task manager.
 * K-6: only the fields that are sent change. A field sent as null is removed; one left out stays.
 */
export async function updateTask(ctx: AuthContext, id: string, input: Partial<TaskInput> & { version: number }): Promise<TaskDetail> {
  const assigneeGrants = input.assigneeUserId ? await grantsOfAccount(input.assigneeUserId, ctx.now) : null;
  return withScope(scopeOf(ctx), async (tx) => {
    const { task, roles } = await forChange(tx, ctx, id, input.version);
    await allow(tx, ctx, task, roles, CREATE, roles.creator);
    if (!open(task.status)) throw invalidState('Only an open task can be changed.');
    const before = { title: task.title, description: task.description, assigneeUserId: task.assigneeUserId, ...dueOf(task) };
    const dueOn = input.dueOn !== undefined ? input.dueOn : before.dueOn;
    const next = {
      title: input.title !== undefined ? input.title.trim() : before.title,
      description: input.description !== undefined ? input.description?.trim() || null : before.description,
      assigneeUserId: input.assigneeUserId ?? before.assigneeUserId,
      dueOn,
      // A time belongs to its day: it goes with the day, and stays when neither is named.
      dueTime: input.dueTime !== undefined ? input.dueTime : dueOn === null ? null : before.dueTime,
    };
    const due = dueColumns(next.dueOn, next.dueTime);
    const changes = (Object.keys(next) as (keyof typeof next)[])
      .filter((field) => next[field] !== before[field])
      .map((field) => ({ field: field === 'assigneeUserId' ? 'assignee' : field, old: before[field], new: next[field] }));
    if (changes.length === 0) return detailOf(tx, ctx, task);
    if (next.assigneeUserId !== task.assigneeUserId) {
      if (next.assigneeUserId === task.reviewerUserId) {
        throw validation('assigneeUserId', 'same_as_reviewer', 'The responsible person must be someone other than the reviewer.');
      }
      await assertAssignable(tx, task.unitId, next.assigneeUserId, assigneeGrants, ctx.now, 'assigneeUserId');
    }
    await tx.task.update({
      where: { id },
      data: {
        title: next.title,
        description: next.description,
        assigneeUserId: next.assigneeUserId,
        ...due,
        // A task given to someone else starts over for them.
        ...(next.assigneeUserId !== task.assigneeUserId ? { status: 'OPEN', returnedAt: null } : {}),
        version: { increment: 1 },
        updatedById: ctx.principal.userId,
      },
    });
    // Review 03 F-09: the history says when a new responsible person set the task back to "open".
    const reset = next.assigneeUserId !== task.assigneeUserId && task.status !== 'OPEN';
    await audit(tx, ctx, task, 'UPDATE', reset ? [...changes, { field: 'status', old: task.status, new: 'OPEN' }] : changes);
    // A task given to someone else: they are told, as at its creation.
    if (next.assigneeUserId !== task.assigneeUserId)
      await tell(tx, ctx, { id, unitId: task.unitId, title: next.title, ...due }, 'tasks.task.assigned', next.assigneeUserId);
    // A new due date or another person: the reminders are planned again, the old ones superseded (RM-1).
    if (next.assigneeUserId !== task.assigneeUserId || due.dueAt?.getTime() !== task.dueAt?.getTime() || due.allDay !== task.allDay)
      await planTaskReminders(
        tx,
        { id, unitId: task.unitId, assigneeUserId: next.assigneeUserId, compliance: task.compliance, ...due },
        ctx.now,
      );
    return detailOf(tx, ctx, await loadVisible(tx, ctx, id));
  });
}
