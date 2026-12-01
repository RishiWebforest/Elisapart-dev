// Checklists (slice 2e, CL-1 to CL-6, decision D-7; COM-12, OPS-03). A checklist task has one run whose
// items were copied from the template version when the task was made (CL-1, `insertTask`). The
// responsible person answers item by item while the task is open or in progress; each answer is saved
// at once, and the first one starts the task (CL-2). A failed item needs a comment (CL-3); a
// photo-required item needs its photo first (CL-4, file place `ChecklistItem` / `photo`); the person who
// made the task is told once per failed item (CL-5). Items are locked while the task is for review or
// closed (CL-6; also the trigger `app.checklist_items_guard`). "Done" needs every item answered (TK-3,
// `completeTask`).
import type { Prisma } from '../../generated/prisma/client';
import { withScope, type Tx } from '../../db/scope';
import { writeAudit } from '../../platform/audit/audit.service';
import { SYSTEM_USER_ID } from '../../platform/actor';
import { AppError } from '../../platform/errors';
import { notify } from '../../platform/notifications/notify';
import { actorOf, scopeOf } from '../../platform/rights/engine/context';
import { can } from '../../platform/rights/engine/authorize';
import type { AuthContext } from '../../platform/rights/engine/types';
import {
  WORK,
  allow,
  handedIn,
  invalidState,
  loadVisible,
  notFound,
  rolesOf,
  validation,
  versionConflict,
  type Loaded,
} from './tasks.service';

export type ChecklistItemKind = 'CHECK' | 'PASS_FAIL' | 'NUMBER' | 'TEXT';
export type ChecklistResult = 'OPEN' | 'DONE' | 'FAILED';

export interface ChecklistItemView {
  id: string;
  position: number;
  label: string;
  kind: ChecklistItemKind;
  photoRequired: boolean;
  target: number | null;
  result: ChecklistResult;
  valueNumber: number | null;
  valueText: string | null;
  comment: string | null;
  doneBy: string | null;
  doneAt: string | null;
  /** The photos on the item (files linked as `ChecklistItem` / `photo`). */
  photos: number;
  version: number;
}

export interface ChecklistView {
  taskId: string;
  taskNumber: string;
  title: string;
  status: Loaded['status'];
  taskVersion: number;
  template: { id: string; name: string; versionNo: number } | null;
  reviewRequired: boolean;
  items: ChecklistItemView[];
  counts: { total: number; done: number; failed: number; open: number };
  /** The reader answers the items (the responsible person, or who manages tasks, while the task is open or in progress). */
  may: { answer: boolean; finish: boolean };
}

export interface ItemAnswer {
  version: number;
  result: ChecklistResult;
  valueNumber?: number | null;
  valueText?: string | null;
  comment?: string | null;
}

const open = (status: string) => status === 'OPEN' || status === 'IN_PROGRESS';
const num = (value: Prisma.Decimal | null) => (value === null ? null : Number(value));
const MAX_TEXT = 2000;

async function runOf(tx: Tx, taskId: string) {
  const run = await tx.checklistRun.findUnique({
    where: { taskId },
    include: { items: { orderBy: { position: 'asc' } }, template: { select: { id: true, name: true } } },
  });
  if (!run) throw notFound();
  return run;
}

async function viewOf(tx: Tx, ctx: AuthContext, task: Loaded): Promise<ChecklistView> {
  const run = await runOf(tx, task.id);
  const photos = await tx.fileLink.groupBy({
    by: ['entityId'],
    where: { entityType: 'ChecklistItem', entityId: { in: run.items.map((item) => item.id) }, purpose: 'photo', unlinkedAt: null },
    _count: { _all: true },
  });
  const photoCount = new Map(photos.map((row) => [row.entityId, row._count._all]));
  const doers = [...new Set(run.items.map((item) => item.doneById).filter((id): id is string => id !== null))];
  const names = new Map(
    (await tx.user.findMany({ where: { id: { in: doers } }, select: { id: true, displayName: true } })).map((user) => [
      user.id,
      user.displayName,
    ]),
  );
  const roles = await rolesOf(tx, ctx, task);
  const works = roles.manage || (roles.assignee && (await can(tx, ctx, WORK, { unitId: task.unitId, access: 'write' })));
  const items = run.items.map((item) => ({
    id: item.id,
    position: item.position,
    label: item.label,
    kind: item.kind,
    photoRequired: item.photoRequired,
    target: num(item.target),
    result: item.result,
    valueNumber: num(item.valueNumber),
    valueText: item.valueText,
    comment: item.comment,
    doneBy: item.doneById ? (names.get(item.doneById) ?? null) : null,
    doneAt: item.doneAt?.toISOString() ?? null,
    photos: photoCount.get(item.id) ?? 0,
    version: item.version,
  }));
  const done = items.filter((item) => item.result === 'DONE').length;
  const failed = items.filter((item) => item.result === 'FAILED').length;
  return {
    taskId: task.id,
    taskNumber: task.number,
    title: task.title,
    status: task.status,
    taskVersion: task.version,
    template: run.template ? { id: run.template.id, name: run.template.name, versionNo: run.templateVersionNo ?? 1 } : null,
    reviewRequired: task.reviewRequired,
    items,
    counts: { total: items.length, done, failed, open: items.length - done - failed },
    may: { answer: works && open(task.status), finish: works && open(task.status) && done + failed === items.length },
  };
}

/** COM-12: the run of a checklist task, for who may see the task (K-1). */
export async function getChecklist(ctx: AuthContext, taskId: string): Promise<ChecklistView> {
  return withScope(scopeOf(ctx), async (tx) => viewOf(tx, ctx, await loadVisible(tx, ctx, taskId)));
}

/** CL-3: what an answer must hold for the item's kind. */
function checkAnswer(item: { kind: ChecklistItemKind }, answer: ItemAnswer) {
  if (!['OPEN', 'DONE', 'FAILED'].includes(answer.result)) throw validation('result', 'invalid', 'Unknown result.');
  if (answer.result === 'FAILED' && (item.kind === 'CHECK' || item.kind === 'TEXT')) {
    throw validation('result', 'not_for_kind', 'This item cannot fail; it is done or open.');
  }
  if (answer.result === 'OPEN') return { valueNumber: null, valueText: null, comment: null };
  const comment = answer.comment?.trim() || null;
  if (comment && comment.length > MAX_TEXT) throw validation('comment', 'too_long', `At most ${MAX_TEXT} characters.`);
  if (answer.result === 'FAILED' && !comment) throw validation('comment', 'required', 'A failed item needs a comment.');
  let valueNumber: number | null = null;
  let valueText: string | null = null;
  if (item.kind === 'NUMBER') {
    if (typeof answer.valueNumber !== 'number' || !Number.isFinite(answer.valueNumber) || Math.abs(answer.valueNumber) >= 1e9) {
      throw validation('valueNumber', 'required', 'A number.');
    }
    valueNumber = Math.round(answer.valueNumber * 1000) / 1000;
  }
  if (item.kind === 'TEXT') {
    valueText = answer.valueText?.trim() || null;
    if (!valueText) throw validation('valueText', 'required', 'Required');
    if (valueText.length > MAX_TEXT) throw validation('valueText', 'too_long', `At most ${MAX_TEXT} characters.`);
  }
  return { valueNumber, valueText, comment };
}

/**
 * CL-2 to CL-5: answers one item. The task row is held, so "done" and the last answer, or two answers
 * at once, follow one another; a stale item version is `VERSION_CONFLICT`.
 */
export async function answerItem(ctx: AuthContext, taskId: string, position: number, answer: ItemAnswer): Promise<ChecklistView> {
  return withScope(scopeOf(ctx), async (tx) => {
    const seen = await loadVisible(tx, ctx, taskId);
    await tx.$queryRaw`SELECT id FROM tasks WHERE id = ${seen.id}::uuid FOR UPDATE`;
    const task = await loadVisible(tx, ctx, taskId);
    const roles = await rolesOf(tx, ctx, task);
    await allow(tx, ctx, task, roles, WORK, roles.assignee);
    // CL-6: locked while for review or closed.
    if (!open(task.status)) throw invalidState('The checklist cannot be changed now.');
    const run = await runOf(tx, task.id);
    const item = run.items.find((entry) => entry.position === position);
    if (!item) throw notFound();
    if (item.version !== answer.version) throw versionConflict();
    const values = checkAnswer(item, answer);
    // CL-4: the photo comes first.
    if (answer.result !== 'OPEN' && item.photoRequired) {
      const photos = await tx.fileLink.count({
        where: { entityType: 'ChecklistItem', entityId: item.id, purpose: 'photo', unlinkedAt: null },
      });
      if (photos === 0) {
        throw new AppError('PHOTO_REQUIRED', 422, 'This item needs a photo first.', [
          { field: 'photo', code: 'required', message: 'Required' },
        ]);
      }
    }
    const me = ctx.principal.userId;
    const answered = answer.result !== 'OPEN';
    await tx.checklistItem.update({
      where: { id: item.id },
      data: {
        result: answer.result,
        valueNumber: values.valueNumber,
        valueText: values.valueText,
        comment: values.comment,
        doneById: answered ? me : null,
        doneAt: answered ? ctx.now : null,
        version: { increment: 1 },
      },
    });
    const changes = [
      { field: 'result', old: item.result, new: answer.result },
      ...(num(item.valueNumber) !== values.valueNumber
        ? [{ field: 'valueNumber', old: num(item.valueNumber), new: values.valueNumber }]
        : []),
      ...(item.valueText !== values.valueText ? [{ field: 'valueText', old: item.valueText, new: values.valueText }] : []),
      ...(item.comment !== values.comment ? [{ field: 'comment', old: item.comment, new: values.comment }] : []),
    ];
    await writeAudit(tx, actorOf(ctx, task.unitId), {
      unitId: task.unitId,
      module: 'tasks',
      entityType: 'ChecklistItem',
      entityId: item.id,
      root: { entityType: 'Task', entityId: task.id },
      processNumber: task.number,
      action: 'UPDATE',
      changes: [{ field: 'item', old: null, new: `${item.position}. ${item.label}` }, ...changes],
    });
    // CL-2: the first answer starts the task.
    if (task.status === 'OPEN' && answered) {
      await tx.task.update({ where: { id: task.id }, data: { status: 'IN_PROGRESS', version: { increment: 1 }, updatedById: me } });
      await writeAudit(tx, actorOf(ctx, task.unitId), {
        unitId: task.unitId,
        module: 'tasks',
        entityType: 'Task',
        entityId: task.id,
        processNumber: task.number,
        action: 'STATUS_CHANGE',
        changes: [{ field: 'status', old: 'OPEN', new: 'IN_PROGRESS' }],
      });
    }
    // CL-5: who made the task hears of a failed item, once per item.
    if (answer.result === 'FAILED' && task.createdById !== me) {
      await notify(tx, {
        event: 'tasks.checklist.failed',
        recordType: 'Task',
        recordId: task.id,
        unitId: task.unitId,
        recipients: { users: [task.createdById] },
        actorUserId: me,
        params: { item: item.label, title: task.title, actor: ctx.principal.displayName },
        dedupeKey: `tasks.checklist.failed:${item.id}`,
      });
    }
    return viewOf(tx, ctx, await loadVisible(tx, ctx, task.id));
  });
}

/** The file place `ChecklistItem` / `photo` (CL-4): the item's task decides who sees and adds. */
export async function checklistItemForFiles(
  tx: Tx,
  ctx: AuthContext,
  itemId: string,
): Promise<{ unitId: string; label: string; href: string; open: boolean; manage: boolean; fixed: boolean }> {
  const item = await tx.checklistItem.findUnique({
    where: { id: itemId },
    select: { label: true, position: true, photoRequired: true, result: true, run: { select: { taskId: true } } },
  });
  if (!item) throw notFound();
  const task = await loadVisible(tx, ctx, item.run.taskId);
  const roles = await rolesOf(tx, ctx, task);
  return {
    unitId: task.unitId,
    label: `${task.number} · ${item.position}. ${item.label}`,
    href: `/tasks/${task.id}/checklist`,
    // CL-7 (review 04, F-19): photos are added while the items may be answered, by who may answer them:
    // the responsible person, or who manages the task.
    open: open(task.status) && (roles.assignee || roles.manage),
    manage: roles.manage,
    // K-7: the photo an item asked for stays once the task is handed in; F-27: also once the item is answered.
    fixed: item.photoRequired && (handedIn(task.status) || item.result !== 'OPEN'),
  };
}

/**
 * Review 05, F-27: a photo an answered item asked for is not taken off (run when the file has left). It holds
 * the task's row, as answering and "done" do, so a removal and "done" at the same moment follow one another.
 * A removal by the system (a virus) goes through; approving checks again (`missingPhotos`).
 */
export async function guardPhotoRemoval(tx: Tx, byUserId: string, itemId: string): Promise<void> {
  if (byUserId === SYSTEM_USER_ID) return;
  const item = await tx.checklistItem.findUnique({ where: { id: itemId }, select: { run: { select: { taskId: true } } } });
  if (!item) return;
  await tx.$queryRaw`SELECT 1 AS locked FROM tasks WHERE id = ${item.run.taskId}::uuid FOR UPDATE`;
  const now = await tx.checklistItem.findUnique({ where: { id: itemId }, select: { photoRequired: true, result: true } });
  const photos = await tx.fileLink.count({ where: { entityType: 'ChecklistItem', entityId: itemId, purpose: 'photo', unlinkedAt: null } });
  if (now?.photoRequired && now.result !== 'OPEN' && photos === 0)
    throw new AppError('INVALID_STATE', 409, 'The photo of an answered item stays. Open the item again first.');
}

/** K-7: the positions of answered items that ask for a photo and have none (it was removed for a virus). */
export async function missingPhotos(tx: Tx, taskId: string): Promise<number[]> {
  const items = await tx.checklistItem.findMany({
    where: { run: { taskId }, photoRequired: true, result: { not: 'OPEN' } },
    select: { id: true, position: true },
    orderBy: { position: 'asc' },
  });
  const missing: number[] = [];
  for (const item of items) {
    const photos = await tx.fileLink.count({
      where: { entityType: 'ChecklistItem', entityId: item.id, purpose: 'photo', unlinkedAt: null },
    });
    if (photos === 0) missing.push(item.position);
  }
  return missing;
}
