// Read and understood (slice 2d part 3; COM-31; rules AK-1 to AK-7; HR-09 service part). One request
// asks one person to confirm one version of a record. In this slice the record is a file (decision
// D-8): whoever may change the file's facts (its uploader, or who manages a record it is on) asks people
// who may open it, with an optional deadline and note. The person confirms in the dialog; nobody else
// can (trigger `app.acknowledgments_guard`). Notices, shift changes and payroll documents use the same
// service in their steps.
import type { Prisma } from '../../generated/prisma/client';
import { withScope, type Tx } from '../../db/scope';
import { writeAudit } from '../audit/audit.service';
import { AppError } from '../errors';
import { newId } from '../ids';
import { isUuid } from '../lists';
import { notify } from '../notifications/notify';
import { cancelReminders, scheduleReminders, type ReminderAnswer, type ReminderSource } from '../notifications/reminders.service';
import { authorize } from '../rights/engine/authorize';
import { actorOf, buildAuthContext, scopeOf } from '../rights/engine/context';
import type { AuthContext } from '../rights/engine/types';
import { NOTIFICATION_SETTINGS } from '../settings/catalogue';
import { getSetting } from '../settings/settings.service';
import { berlinDate, berlinDayTime } from '../dates';

const notFound = () => new AppError('NOT_FOUND', 404, 'This record does not exist.');
const readOnly = () => new AppError('VIEW_AS_READ_ONLY', 403, 'Nothing can be changed while viewing as another person.');
/** AK-1: at most this many people in one request. */
export const MAX_ASKED = 20;

export type AcknowledgmentState = 'PENDING' | 'ACKNOWLEDGED' | 'CANCELLED';

export interface AcknowledgmentView {
  id: string;
  person: { userId: string; name: string };
  askedBy: string;
  askedAt: string;
  version: number | null;
  dueAt: string | null;
  note: string | null;
  state: AcknowledgmentState;
  /** Worked out: open and the deadline has passed. */
  overdue: boolean;
  acknowledgedAt: string | null;
  /** Confirmed after the deadline (worked out). */
  late: boolean;
}

const select = {
  id: true,
  userId: true,
  entityVersion: true,
  requestedAt: true,
  dueAt: true,
  note: true,
  status: true,
  acknowledgedAt: true,
  person: { select: { displayName: true } },
  requestedBy: { select: { displayName: true } },
} satisfies Prisma.AcknowledgmentSelect;

function viewOf(row: Prisma.AcknowledgmentGetPayload<{ select: typeof select }>, now: Date): AcknowledgmentView {
  const due = row.dueAt?.getTime() ?? null;
  return {
    id: row.id,
    person: { userId: row.userId, name: row.person.displayName },
    askedBy: row.requestedBy.displayName,
    askedAt: row.requestedAt.toISOString(),
    version: row.entityVersion,
    dueAt: row.dueAt?.toISOString() ?? null,
    note: row.note,
    state: row.status,
    overdue: row.status === 'PENDING' && due !== null && now.getTime() > due,
    acknowledgedAt: row.acknowledgedAt?.toISOString() ?? null,
    late: row.status === 'ACKNOWLEDGED' && due !== null && (row.acknowledgedAt as Date).getTime() > due,
  };
}

/** A file as this service needs it: its hotel, name, current version and the page of its first record. */
async function fileFacts(tx: Tx, fileId: string) {
  const file = await tx.file.findUnique({
    where: { id: fileId },
    select: {
      unitId: true,
      title: true,
      currentVersion: { select: { versionNo: true } },
      links: { where: { unlinkedAt: null }, select: { entityType: true, entityId: true }, orderBy: { linkedAt: 'asc' }, take: 1 },
    },
  });
  if (!file) throw notFound();
  const link = file.links[0];
  const href =
    link?.entityType === 'Task' ? `/tasks/${link.entityId}` : link?.entityType === 'Unit' ? `/settings/hotels/${link.entityId}` : null;
  return { unitId: file.unitId, title: file.title, version: file.currentVersion?.versionNo ?? 1, href };
}

/**
 * What the asker may do with the file: the registry's answer for files, as a check (review 06, F-06: asking
 * for or reading confirmations is not an opening of the file and writes no line to the access log).
 */
async function fileAccess(ctx: AuthContext, fileId: string): Promise<{ unitId: string | null; manage: boolean }> {
  const { fileDetail } = await import('../files/files.service');
  const file = await fileDetail(ctx, fileId, { quiet: true });
  return { unitId: file.unitId, manage: file.may.edit };
}

/**
 * Whether another person may open the file. Outside a transaction (their rights are computed). Review 06,
 * F-06: a check, not an opening, so nothing is written to the access log in their name.
 */
async function mayOpen(userId: string, fileId: string): Promise<boolean> {
  const { mayOpenFile } = await import('../files/files.service');
  return mayOpenFile(await buildAuthContext(userId), fileId);
}

/** AK-4: reminders by the standard template before the deadline, and one to who asked at the deadline. */
async function planReminders(
  tx: Tx,
  ack: { id: string; unitId: string; userId: string; requestedById: string; dueAt: Date | null },
  now: Date,
) {
  if (!ack.dueAt) return;
  const offsets = await getSetting(tx, NOTIFICATION_SETTINGS.standardOffsetsDays, { at: now });
  const at = await getSetting(tx, NOTIFICATION_SETTINGS.standardAt, { at: now });
  const dueDay = berlinDate(ack.dueAt);
  const minus = (days: number) => new Date(Date.parse(`${dueDay}T00:00:00Z`) - days * 86_400_000).toISOString().slice(0, 10);
  const steps = [...new Set(offsets)]
    .sort((a, b) => b - a)
    .map((days, index) => ({ purpose: 'due', position: index + 1, fireAt: berlinDayTime(minus(days), at) }))
    // Never after the deadline itself (a deadline at 14:00 on the day: no 08:00 reminder after it).
    .filter((step) => step.fireAt.getTime() < (ack.dueAt as Date).getTime());
  await scheduleReminders(
    tx,
    {
      unitId: ack.unitId,
      entityType: 'Acknowledgment',
      entityId: ack.id,
      template: 'standard',
      anchorAt: ack.dueAt,
      recipientUserId: ack.userId,
      steps,
    },
    now,
  );
  // The message to who asked, at the deadline: in the same generation, with its own recipient.
  if (ack.dueAt.getTime() > now.getTime()) {
    const last = await tx.reminder.aggregate({ where: { entityType: 'Acknowledgment', entityId: ack.id }, _max: { generation: true } });
    await tx.reminder.createMany({
      data: [
        {
          id: newId(),
          unitId: ack.unitId,
          entityType: 'Acknowledgment',
          entityId: ack.id,
          template: 'standard',
          purpose: 'missed',
          position: 1,
          anchorAt: ack.dueAt,
          fireAt: ack.dueAt,
          recipientUserId: ack.requestedById,
          generation: last._max.generation ?? 1,
        },
      ],
      skipDuplicates: true,
    });
  }
}

// ── Asking (AK-1, AK-2) ───────────────────────────────────────────────────────

export interface AskInput {
  userIds: string[];
  /** ISO moment; in the future. */
  dueAt?: string | null;
  note?: string | null;
}

/** AK-1: asks people to confirm the current version of a file. Asking someone already asked does nothing. */
export async function askToConfirm(ctx: AuthContext, fileId: string, input: AskInput): Promise<AcknowledgmentView[]> {
  if (ctx.viewAs) throw readOnly();
  const access = await fileAccess(ctx, fileId);
  if (!access.manage) throw new AppError('PERMISSION_DENIED', 403, 'Only who may change the file asks for read and understood.');
  // Review 05, F-19: on a personnel document only who manages personnel files there asks for confirmations.
  await withScope(scopeOf(ctx), async (tx) => {
    const document = await tx.personnelDocument.findFirst({ where: { fileId }, select: { unitId: true } });
    if (document) await authorize(tx, ctx, 'hr.personnel_file_manage', { unitId: document.unitId, access: 'write' });
  });
  const wanted = [...new Set(input.userIds ?? [])];
  if (wanted.length === 0 || wanted.length > MAX_ASKED || wanted.some((id) => !isUuid(id))) {
    throw new AppError('VALIDATION_ERROR', 400, `One to ${MAX_ASKED} people.`, [{ field: 'userIds', code: 'invalid', message: 'Invalid' }]);
  }
  const dueAt = input.dueAt ? new Date(input.dueAt) : null;
  if (dueAt && (Number.isNaN(dueAt.getTime()) || dueAt.getTime() <= ctx.now.getTime())) {
    throw new AppError('VALIDATION_ERROR', 400, 'The deadline must lie in the future.', [
      { field: 'dueAt', code: 'past', message: 'Past' },
    ]);
  }
  const note = input.note?.trim().slice(0, 500) || null;
  const refused: string[] = [];
  for (const userId of wanted) if (!(await mayOpen(userId, fileId))) refused.push(userId);
  if (refused.length > 0) {
    // Review 05, F-38: the refusal names nobody; it hands back the ids the asker sent, and the screen shows
    // the names it has for them.
    throw new AppError('VALIDATION_ERROR', 400, 'These people cannot open the file.', [
      { field: 'userIds', code: 'cannot_open', message: refused.join(',') },
    ]);
  }
  return withScope(scopeOf(ctx), async (tx) => {
    // X-13: lock the file, then read: two requests at once ask each person once.
    await tx.$queryRaw`SELECT 1 AS locked FROM files WHERE id = ${fileId}::uuid FOR UPDATE`;
    const file = await fileFacts(tx, fileId);
    const made: string[] = [];
    for (const userId of wanted) {
      const open = await tx.acknowledgment.findFirst({
        where: { entityType: 'File', entityId: fileId, entityVersion: file.version, userId, status: { not: 'CANCELLED' } },
        select: { id: true },
      });
      if (open) continue;
      const id = newId();
      await tx.acknowledgment.create({
        data: {
          id,
          unitId: file.unitId,
          entityType: 'File',
          entityId: fileId,
          entityVersion: file.version,
          userId,
          requestedById: ctx.principal.userId,
          dueAt,
          note,
        },
      });
      made.push(id);
      await planReminders(tx, { id, unitId: file.unitId, userId, requestedById: ctx.principal.userId, dueAt }, ctx.now);
      await notify(tx, {
        event: 'acknowledgments.requested',
        recordType: 'File',
        recordId: fileId,
        unitId: file.unitId,
        recipients: { users: [userId] },
        actorUserId: ctx.principal.userId,
        params: {
          title: file.title,
          actor: ctx.principal.displayName,
          due: dueAt ? dueAt.toISOString() : 'none',
          href: `/?confirm=${id}`,
        },
        dedupeKey: `acknowledgment:${id}`,
      });
    }
    if (made.length > 0) {
      await writeAudit(tx, actorOf(ctx, file.unitId), {
        unitId: file.unitId,
        module: 'platform',
        entityType: 'Acknowledgment',
        entityId: made[0] as string,
        root: { entityType: 'File', entityId: fileId },
        action: 'SEND',
        changes: [{ field: 'people', old: null, new: wanted }, ...(dueAt ? [{ field: 'dueAt', old: null, new: dueAt.toISOString() }] : [])],
      });
    }
    const rows = await tx.acknowledgment.findMany({ where: { id: { in: made } }, select, orderBy: { requestedAt: 'asc' } });
    return rows.map((row) => viewOf(row, ctx.now));
  });
}

/** AK-1: up to eight people of the file's hotel whose name matches and who may open the file. */
export async function askable(ctx: AuthContext, fileId: string, q: string | null): Promise<Array<{ userId: string; name: string }>> {
  const access = await fileAccess(ctx, fileId);
  if (!access.manage || !access.unitId)
    throw new AppError('PERMISSION_DENIED', 403, 'Only who may change the file asks for read and understood.');
  const text = q?.trim().slice(0, 60) || null;
  const people = await withScope(scopeOf(ctx), (tx) =>
    tx.user.findMany({
      where: {
        kind: 'INTERNAL',
        status: 'ACTIVE',
        ...(text ? { displayName: { contains: text, mode: 'insensitive' as const } } : {}),
        roleAssignments: {
          some: {
            AND: [{ OR: [{ validTo: null }, { validTo: { gt: ctx.now } }] }, { OR: [{ endedAt: null }, { endedAt: { gt: ctx.now } }] }],
            validFrom: { lte: ctx.now },
            OR: [{ scopeType: 'UNIT', scopeUnitId: access.unitId }, { scopeType: { in: ['ALL_HOTELS', 'GROUP_WIDE'] } }],
          },
        },
      },
      orderBy: [{ displayName: 'asc' }, { id: 'asc' }],
      take: 20,
      select: { id: true, displayName: true },
    }),
  );
  const found: Array<{ userId: string; name: string }> = [];
  for (const person of people) {
    if (found.length >= 8) break;
    if (await mayOpen(person.id, fileId)) found.push({ userId: person.id, name: person.displayName });
  }
  return found;
}

// ── Reading (AK-7) ─────────────────────────────────────────────────────────

export interface FileAcknowledgments {
  /** For who may ask: everyone asked about the file, newest version first. */
  asked: AcknowledgmentView[];
  /** The reader's own open request for the current version, if any. */
  mine: AcknowledgmentView | null;
  may: { ask: boolean };
  summary: { asked: number; confirmed: number };
}

export async function fileAcknowledgments(ctx: AuthContext, fileId: string): Promise<FileAcknowledgments> {
  const access = await fileAccess(ctx, fileId);
  return withScope(scopeOf(ctx), async (tx) => {
    const file = await fileFacts(tx, fileId);
    const rows = await tx.acknowledgment.findMany({
      where: { entityType: 'File', entityId: fileId, status: { not: 'CANCELLED' } },
      select,
      orderBy: [{ entityVersion: 'desc' }, { requestedAt: 'asc' }],
    });
    const views = rows.map((row) => viewOf(row, ctx.now));
    const current = views.filter((view) => view.version === file.version);
    const mine = current.find((view) => view.person.userId === ctx.principal.userId && view.state === 'PENDING') ?? null;
    return {
      asked: access.manage ? views : views.filter((view) => view.person.userId === ctx.principal.userId),
      mine,
      may: { ask: access.manage && !ctx.viewAs },
      summary: { asked: current.length, confirmed: current.filter((view) => view.state === 'ACKNOWLEDGED').length },
    };
  });
}

export interface OpenAction {
  id: string;
  kind: 'file';
  title: string;
  /** The record's page, where the file is. */
  href: string | null;
  fileId: string;
  version: number | null;
  askedBy: string;
  askedAt: string;
  dueAt: string | null;
  overdue: boolean;
  note: string | null;
}

/** "Open actions" on Home (AK-2): the person's open requests in all their hotels, overdue first. */
export async function myOpenActions(ctx: AuthContext): Promise<OpenAction[]> {
  return withScope(scopeOf(ctx), async (tx) => {
    const rows = await tx.acknowledgment.findMany({
      where: { userId: ctx.principal.userId, status: 'PENDING' },
      select: { ...select, entityId: true, entityType: true },
      orderBy: [{ dueAt: { sort: 'asc', nulls: 'last' } }, { requestedAt: 'asc' }],
      take: 50,
    });
    const actions: OpenAction[] = [];
    for (const row of rows) {
      if (row.entityType !== 'File') continue;
      const file = await fileFacts(tx, row.entityId).catch(() => null);
      if (!file) continue;
      const view = viewOf(row, ctx.now);
      actions.push({
        id: row.id,
        kind: 'file',
        title: file.title,
        href: file.href,
        fileId: row.entityId,
        version: row.entityVersion,
        askedBy: view.askedBy,
        askedAt: view.askedAt,
        dueAt: view.dueAt,
        overdue: view.overdue,
        note: view.note,
      });
    }
    return actions.sort((a, b) => Number(b.overdue) - Number(a.overdue));
  });
}

/** For the session overview: how many open actions the person has. */
export const openActionCount = (tx: Tx, userId: string) => tx.acknowledgment.count({ where: { userId, status: 'PENDING' } });

/** One request as its person sees it in the dialog (COM-31); `NOT_FOUND` for anyone else's. */
export async function acknowledgmentFor(
  ctx: AuthContext,
  id: string,
): Promise<OpenAction & { state: AcknowledgmentState; acknowledgedAt: string | null; late: boolean }> {
  if (!isUuid(id)) throw notFound();
  return withScope(scopeOf(ctx), async (tx) => {
    const row = await tx.acknowledgment.findUnique({ where: { id }, select: { ...select, entityId: true, entityType: true } });
    if (!row || row.userId !== ctx.principal.userId || row.entityType !== 'File') throw notFound();
    const file = await fileFacts(tx, row.entityId);
    const view = viewOf(row, ctx.now);
    return {
      id: row.id,
      kind: 'file',
      title: file.title,
      href: file.href,
      fileId: row.entityId,
      version: row.entityVersion,
      askedBy: view.askedBy,
      askedAt: view.askedAt,
      dueAt: view.dueAt,
      overdue: view.overdue,
      note: view.note,
      state: view.state,
      acknowledgedAt: view.acknowledgedAt,
      late: view.late,
    };
  });
}

// ── Confirming and taking back (AK-3, AK-6) ─────────────────────────────────

/** AK-3: the person confirms; pressing twice confirms once; after the deadline it is marked late. */
export async function confirmAcknowledgment(ctx: AuthContext, id: string): Promise<AcknowledgmentView> {
  if (ctx.viewAs) throw readOnly();
  if (!isUuid(id)) throw notFound();
  return withScope(scopeOf(ctx), async (tx) => {
    await tx.$queryRaw`SELECT 1 AS locked FROM acknowledgments WHERE id = ${id}::uuid FOR UPDATE`;
    const row = await tx.acknowledgment.findUnique({ where: { id }, select: { ...select, unitId: true, entityId: true } });
    if (!row || row.userId !== ctx.principal.userId) throw notFound();
    if (row.status === 'CANCELLED') throw new AppError('INVALID_STATE', 409, 'This request is no longer needed.');
    if (row.status === 'PENDING') {
      await tx.acknowledgment.update({
        where: { id },
        data: { status: 'ACKNOWLEDGED', acknowledgedAt: ctx.now, version: { increment: 1 } },
      });
      await cancelReminders(tx, 'Acknowledgment', id, 'confirmed');
      const late = row.dueAt !== null && ctx.now.getTime() > row.dueAt.getTime();
      await writeAudit(tx, actorOf(ctx, row.unitId), {
        unitId: row.unitId,
        module: 'platform',
        entityType: 'Acknowledgment',
        entityId: id,
        root: { entityType: 'File', entityId: row.entityId },
        action: 'APPROVE',
        changes: [
          { field: 'acknowledged', old: false, new: true },
          ...(row.entityVersion ? [{ field: 'version', old: null, new: row.entityVersion }] : []),
          ...(late ? [{ field: 'late', old: null, new: true }] : []),
        ],
      });
    }
    const fresh = await tx.acknowledgment.findUniqueOrThrow({ where: { id }, select });
    return viewOf(fresh, ctx.now);
  });
}

/** AK-6: who may change the file, or who asked, takes an open request back. */
export async function cancelAcknowledgment(ctx: AuthContext, id: string): Promise<void> {
  if (ctx.viewAs) throw readOnly();
  if (!isUuid(id)) throw notFound();
  const row = await withScope(scopeOf(ctx), (tx) =>
    tx.acknowledgment.findUnique({ where: { id }, select: { entityId: true, entityType: true, requestedById: true } }),
  );
  if (!row || row.entityType !== 'File') throw notFound();
  const access = await fileAccess(ctx, row.entityId);
  if (!access.manage && row.requestedById !== ctx.principal.userId) {
    throw new AppError('PERMISSION_DENIED', 403, 'Only who asked or who may change the file takes a request back.');
  }
  await withScope(scopeOf(ctx), async (tx) => {
    await tx.$queryRaw`SELECT 1 AS locked FROM acknowledgments WHERE id = ${id}::uuid FOR UPDATE`;
    const fresh = await tx.acknowledgment.findUniqueOrThrow({ where: { id }, select: { status: true, unitId: true } });
    if (fresh.status !== 'PENDING') throw new AppError('INVALID_STATE', 409, 'Only an open request is taken back.');
    await tx.acknowledgment.update({
      where: { id },
      data: { status: 'CANCELLED', cancelledAt: ctx.now, cancelReason: 'taken back', version: { increment: 1 } },
    });
    await cancelReminders(tx, 'Acknowledgment', id, 'taken back');
    await writeAudit(tx, actorOf(ctx, fresh.unitId), {
      unitId: fresh.unitId,
      module: 'platform',
      entityType: 'Acknowledgment',
      entityId: id,
      root: { entityType: 'File', entityId: row.entityId },
      action: 'STATUS_CHANGE',
      changes: [{ field: 'status', old: 'PENDING', new: 'CANCELLED' }],
    });
  });
}

// ── Hooks of the file service (AK-5, AK-6) ──────────────────────────────────

/** AK-5: a new version asks the same people again; what was open for the old one is cancelled. */
export async function askAgainForVersion(tx: Tx, fileId: string, versionNo: number, actorUserId: string, now: Date): Promise<number> {
  const earlier = await tx.acknowledgment.findMany({
    where: { entityType: 'File', entityId: fileId, status: { not: 'CANCELLED' }, entityVersion: { lt: versionNo } },
    select: { id: true, unitId: true, userId: true, status: true, dueAt: true, note: true, requestedById: true },
  });
  const people = new Map<string, (typeof earlier)[number]>();
  for (const row of earlier) {
    if (row.status === 'PENDING') {
      await tx.acknowledgment.update({
        where: { id: row.id },
        data: { status: 'CANCELLED', cancelledAt: now, cancelReason: 'new version', version: { increment: 1 } },
      });
      await cancelReminders(tx, 'Acknowledgment', row.id, 'new version');
    }
    people.set(row.userId, row);
  }
  const file = await fileFacts(tx, fileId);
  // F-18: a personnel document no longer marked for its person does not ask them again.
  const document = await tx.personnelDocument.findFirst({
    where: { fileId },
    select: { employeeId: true, visibility: true, documentType: { select: { documentType: { select: { sensitivity: true } } } } },
  });
  const subjectAccounts = document
    ? new Set((await tx.user.findMany({ where: { employeeId: document.employeeId }, select: { id: true } })).map((user) => user.id))
    : new Set<string>();
  // Review 06, F-16 with review 07, F-06 (decision 5): an internal or disciplinary document asks the others
  // nobody again by itself: someone asked while it was open to them may not open it any more, and their
  // rights cannot be read inside this transaction. The person is asked again when it is marked for them (it
  // is open to them by that mark); whoever asked is told, and asks the others again whom they choose.
  const restricted = document && (document.visibility === 'INTERNAL' || document.documentType.documentType?.sensitivity === 'DISCIPLINARY');
  if (restricted) {
    const askers = [...new Set(earlier.map((row) => row.requestedById).filter((id): id is string => id !== null))];
    if (askers.length > 0)
      await notify(tx, {
        event: 'acknowledgments.version-replaced',
        recordType: 'File',
        recordId: fileId,
        unitId: earlier[0]?.unitId ?? null,
        recipients: { users: askers },
        actorUserId,
        params: { title: file.title, href: `/admin/employees/${document.employeeId}?tab=file` },
        dedupeKey: `acknowledgments.version-replaced:${fileId}:${versionNo}`,
      });
  }
  const askedAgain = (userId: string) =>
    restricted
      ? document.visibility === 'EMPLOYEE_VISIBLE' && subjectAccounts.has(userId)
      : !(document && document.visibility !== 'EMPLOYEE_VISIBLE' && subjectAccounts.has(userId));
  let asked = 0;
  for (const row of people.values()) {
    if (!askedAgain(row.userId)) continue;
    const exists = await tx.acknowledgment.findFirst({
      where: { entityType: 'File', entityId: fileId, entityVersion: versionNo, userId: row.userId, status: { not: 'CANCELLED' } },
      select: { id: true },
    });
    if (exists) continue;
    const id = newId();
    const dueAt = row.dueAt && row.dueAt.getTime() > now.getTime() ? row.dueAt : null;
    await tx.acknowledgment.create({
      data: {
        id,
        unitId: row.unitId,
        entityType: 'File',
        entityId: fileId,
        entityVersion: versionNo,
        userId: row.userId,
        requestedById: actorUserId,
        dueAt,
        note: row.note,
      },
    });
    await planReminders(tx, { id, unitId: row.unitId, userId: row.userId, requestedById: actorUserId, dueAt }, now);
    await notify(tx, {
      event: 'acknowledgments.requested',
      recordType: 'File',
      recordId: fileId,
      unitId: row.unitId,
      recipients: { users: [row.userId] },
      actorUserId,
      params: { title: file.title, actor: '', due: dueAt ? dueAt.toISOString() : 'none', href: `/?confirm=${id}` },
      dedupeKey: `acknowledgment:${id}`,
    });
    asked += 1;
  }
  return asked;
}

/**
 * AK-6: a file on no record any more needs no confirmation. With `versionNo`: only what is open for that
 * version (it was taken out because a virus was found; whoever manages the file asks again, FL-13).
 */
export async function cancelForFile(
  tx: Tx,
  fileId: string,
  reason: string,
  now: Date,
  versionNo?: number,
  /** Review 05, F-18: only these people's requests (a personnel document no longer shown to its person). */
  userIds?: readonly string[],
): Promise<number> {
  const open = await tx.acknowledgment.findMany({
    where: {
      entityType: 'File',
      entityId: fileId,
      status: 'PENDING',
      ...(versionNo === undefined ? {} : { entityVersion: versionNo }),
      ...(userIds ? { userId: { in: [...userIds] } } : {}),
    },
    select: { id: true },
  });
  for (const row of open) {
    await tx.acknowledgment.update({
      where: { id: row.id },
      data: { status: 'CANCELLED', cancelledAt: now, cancelReason: reason, version: { increment: 1 } },
    });
    await cancelReminders(tx, 'Acknowledgment', row.id, reason);
  }
  return open.length;
}

// ── Reminders (AK-4) ────────────────────────────────────────────────────────

const shortDay = (at: Date) => berlinDate(at).split('-').reverse().join('.');

/** RM-1 for requests: still open; the reminder before the deadline to the person, at it to who asked. */
export const ACKNOWLEDGMENT_REMINDERS: ReminderSource = {
  async check(tx, reminder): Promise<ReminderAnswer> {
    const row = await tx.acknowledgment.findUnique({
      where: { id: reminder.entityId },
      select: { status: true, entityId: true, dueAt: true, person: { select: { displayName: true } } },
    });
    if (!row) return { skip: 'request not found' };
    if (row.status !== 'PENDING') return { skip: row.status === 'ACKNOWLEDGED' ? 'confirmed' : 'no longer needed' };
    const file = await tx.file.findUnique({ where: { id: row.entityId }, select: { title: true } });
    if (!file) return { skip: 'file not found' };
    const due = row.dueAt ? shortDay(row.dueAt) : '';
    if (reminder.purpose === 'missed') {
      return { event: 'acknowledgments.missed', params: { title: file.title, person: row.person.displayName, due, href: null } };
    }
    return { event: 'acknowledgments.due', params: { title: file.title, due, href: `/?confirm=${reminder.entityId}` } };
  },
};
