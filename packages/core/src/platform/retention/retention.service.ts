// Retention (slice 2f part 3; SA-15; PLAT-70, PLAT-72; rules RT-1 to RT-6, decisions D-9 to D-11, D-13).
// Each category has a period in years (the setting `retention.period.<key>`, central, effective from a
// date, never below its minimum) and its action (delete or anonymise). Holds keep records from removal:
// one or more categories, a hotel or all, the records of a period, a reason, until lifted or a date. The
// weekly scan (`retention.scan`) lists the records whose period has ended: closed tasks and the files on
// them, and other files by their category; it marks what a hold keeps and tells the Super Admin. Nothing
// is deleted or anonymised in this slice: the run comes with step 3 (D-13). A due record can be kept
// longer with a reason.
import { systemScope, withScope, type Tx } from '../../db/scope';
import { writeAudit } from '../audit/audit.service';
import { berlinDate, isCalendarDay } from '../dates';
import { isSameId } from '../../db/conflicts';
import { AppError } from '../errors';
import { RETENTION_CATEGORIES } from '../files/catalogue';
import { newId } from '../ids';
import { isUuid, pageRequest, pageWithin } from '../lists';
import { notify } from '../notifications/notify';
import { authorize } from '../rights/engine/authorize';
import { actorOf, scopeOf } from '../rights/engine/context';
import type { AuthContext } from '../rights/engine/types';
import { RETENTION_SETTINGS } from '../settings/catalogue';
import { getSetting, setSetting } from '../settings/settings.service';

const RIGHT = 'admin.retention_manage';
/** Categories the scan reads records of in this slice; the others come with their modules (step 3 on). */

const notFound = () => new AppError('NOT_FOUND', 404, 'This record does not exist.');
const invalid = (field: string, code: string, message: string) =>
  new AppError('VALIDATION_ERROR', 400, 'Some fields are not valid.', [{ field, code, message }]);
const conflict = () => new AppError('VERSION_CONFLICT', 409, 'Someone else changed this in the meantime. Please reload.');
const day = (date: Date | null) => (date ? date.toISOString().slice(0, 10) : null);
const dateOf = (value: string) => new Date(`${value}T00:00:00Z`);
const addYears = (value: string, years: number) => {
  const [y, m, d] = value.split('-').map(Number) as [number, number, number];
  const last = new Date(Date.UTC(y + years, m, 0)).getUTCDate();
  return `${y + years}-${String(m).padStart(2, '0')}-${String(Math.min(d, last)).padStart(2, '0')}`;
};

export interface RetentionCategoryView {
  key: string;
  label: { de: string; en: string };
  anchor: string;
  action: 'DELETE' | 'ANONYMISE';
  years: number;
  minimumYears: number;
  /** A change that applies from a later day. */
  next: { years: number; from: string } | null;
  due: number;
  onHold: number;
  kept: number;
}

export interface HoldView {
  id: string;
  unit: { id: string; shortName: string } | null;
  categories: string[];
  periodFrom: string;
  periodTo: string;
  reason: string;
  until: string | null;
  setBy: string;
  setAt: string;
  lifted: { by: string; at: string; reason: string } | null;
  /** In force today: not lifted, not past its date. */
  active: boolean;
  version: number;
}

export interface RetentionOverview {
  categories: RetentionCategoryView[];
  holds: HoldView[];
  units: { id: string; shortName: string }[];
  /** When the scan last ran (the newest due record found). */
  lastFound: string | null;
}

const holdInclude = {
  unit: { select: { id: true, shortName: true } },
  setBy: { select: { displayName: true } },
  liftedBy: { select: { displayName: true } },
} as const;
type LoadedHold = NonNullable<Awaited<ReturnType<typeof loadHold>>>;
const loadHold = (tx: Tx, id: string) => tx.legalHold.findUnique({ where: { id }, include: holdInclude });

function holdView(row: LoadedHold, today: string): HoldView {
  return {
    id: row.id,
    unit: row.unit,
    categories: row.categoryKeys,
    periodFrom: day(row.periodFrom) as string,
    periodTo: day(row.periodTo) as string,
    reason: row.reason,
    until: day(row.until),
    setBy: row.setBy.displayName,
    setAt: row.setAt.toISOString(),
    lifted: row.liftedAt ? { by: row.liftedBy?.displayName ?? '', at: row.liftedAt.toISOString(), reason: row.liftReason ?? '' } : null,
    active: !row.liftedAt && (!row.until || (day(row.until) as string) >= today),
    version: row.version,
  };
}

/** SA-15: the categories with their periods, the holds, the counts of the due list. */
export async function retentionOverview(ctx: AuthContext): Promise<RetentionOverview> {
  return withScope(scopeOf(ctx), async (tx) => {
    await authorize(tx, ctx, RIGHT, { unitId: null, access: 'read' });
    const today = berlinDate(ctx.now);
    const counts = await tx.retentionCandidate.groupBy({ by: ['categoryKey', 'state'], _count: { _all: true } });
    const count = (key: string, state: string) => counts.find((row) => row.categoryKey === key && row.state === state)?._count._all ?? 0;
    const categories: RetentionCategoryView[] = [];
    for (const category of RETENTION_CATEGORIES) {
      const setting = RETENTION_SETTINGS[category.key];
      const years = setting ? await getSetting(tx, setting, { at: ctx.now }) : category.years;
      const future = setting
        ? await tx.setting.findFirst({
            where: { key: setting.key, unitId: null, effectiveFrom: { gt: ctx.now } },
            orderBy: { effectiveFrom: 'asc' },
          })
        : null;
      categories.push({
        key: category.key,
        label: category.label,
        anchor: category.anchor,
        action: category.action,
        years,
        minimumYears: category.minimumYears,
        next: future ? { years: Number(future.value), from: future.effectiveFrom.toISOString() } : null,
        due: count(category.key, 'DUE'),
        onHold: count(category.key, 'ON_HOLD'),
        kept: count(category.key, 'KEPT'),
      });
    }
    const holds = await tx.legalHold.findMany({ include: holdInclude, orderBy: [{ setAt: 'desc' }, { id: 'desc' }], take: 100 });
    const last = await tx.retentionCandidate.findFirst({ orderBy: { foundAt: 'desc' }, select: { foundAt: true } });
    return {
      categories,
      holds: holds.map((row) => holdView(row, today)),
      units: await tx.unit.findMany({ where: { archivedAt: null }, select: { id: true, shortName: true }, orderBy: { sortOrder: 'asc' } }),
      lastFound: last?.foundAt.toISOString() ?? null,
    };
  });
}

/** RT-1, RT-2, RT-6: a new period for a category from a day (today or later). */
export async function setRetentionPeriod(
  ctx: AuthContext,
  key: string,
  input: { years: number; effectiveFrom: string },
): Promise<RetentionOverview> {
  const category = RETENTION_CATEGORIES.find((entry) => entry.key === key);
  const setting = RETENTION_SETTINGS[key];
  if (!category || !setting) throw notFound();
  if (!Number.isInteger(input.years) || input.years > 30) throw invalid('years', 'invalid', 'Whole years, up to 30.');
  if (input.years < category.minimumYears) {
    throw new AppError('RETENTION_BELOW_MINIMUM', 422, 'This period is shorter than the minimum.', [
      { field: 'years', code: String(category.minimumYears), message: 'Below the minimum' },
    ]);
  }
  if (!isCalendarDay(input.effectiveFrom)) throw invalid('effectiveFrom', 'invalid', 'A day.');
  await withScope(scopeOf(ctx), async (tx) => {
    await authorize(tx, ctx, RIGHT, { unitId: null, access: 'write' });
    const today = berlinDate(ctx.now);
    if (input.effectiveFrom < today) throw invalid('effectiveFrom', 'past', 'Today or later.');
    const from = input.effectiveFrom === today ? ctx.now : dateOf(input.effectiveFrom);
    await setSetting(tx, actorOf(ctx, null), setting, input.years, { effectiveFrom: from });
  });
  return retentionOverview(ctx);
}

export interface HoldInput {
  unitId: string | null;
  categories: string[];
  periodFrom: string;
  periodTo: string;
  reason: string;
  until: string | null;
}

/** RT-3: a hold (D-11). The same id sent twice returns the overview. */
export async function setHold(ctx: AuthContext, id: string, input: HoldInput): Promise<RetentionOverview> {
  const keys = [...new Set(input.categories)];
  if (keys.length === 0 || keys.some((key) => !RETENTION_CATEGORIES.some((entry) => entry.key === key)))
    throw invalid('categories', 'required', 'One or more categories.');
  if (!isCalendarDay(input.periodFrom)) throw invalid('periodFrom', 'invalid', 'A day.');
  if (!isCalendarDay(input.periodTo) || input.periodTo < input.periodFrom) throw invalid('periodTo', 'invalid', 'A day after the start.');
  if (input.until !== null && !isCalendarDay(input.until)) throw invalid('until', 'invalid', 'A day.');
  const reason = input.reason.trim();
  if (!reason) throw invalid('reason', 'required', 'Required');
  if (input.unitId !== null && !isUuid(input.unitId)) throw invalid('unitId', 'invalid', 'A hotel.');
  await withScope(scopeOf(ctx), async (tx) => {
    await authorize(tx, ctx, RIGHT, { unitId: null, access: 'write' });
    if (input.until !== null && input.until < berlinDate(ctx.now)) throw invalid('until', 'past', 'Today or later.');
    if (await loadHold(tx, id)) return;
    if (input.unitId && !(await tx.unit.findUnique({ where: { id: input.unitId }, select: { id: true } })))
      throw invalid('unitId', 'invalid', 'A hotel.');
    await tx.legalHold.create({
      data: {
        id,
        subjectUnitId: input.unitId,
        categoryKeys: keys,
        periodFrom: dateOf(input.periodFrom),
        periodTo: dateOf(input.periodTo),
        reason,
        until: input.until ? dateOf(input.until) : null,
        setById: ctx.principal.userId,
        setAt: ctx.now,
      },
    });
    await writeAudit(tx, actorOf(ctx, null), {
      unitId: null,
      module: 'admin',
      entityType: 'LegalHold',
      entityId: id,
      action: 'CREATE',
      changes: [
        { field: 'categories', old: null, new: keys },
        { field: 'unit', old: null, new: input.unitId },
        { field: 'periodFrom', old: null, new: input.periodFrom },
        { field: 'periodTo', old: null, new: input.periodTo },
        ...(input.until ? [{ field: 'until', old: null, new: input.until }] : []),
      ],
      reason,
    });
    await markHeld(tx, ctx.now);
  }).catch((error: unknown) => {
    // X-19: the same hold sent twice at once: it is set once.
    if (!isSameId(error)) throw error;
  });
  return retentionOverview(ctx);
}

/** RT-3: lifting a hold needs a reason; what it kept is due again. */
export async function liftHold(ctx: AuthContext, id: string, input: { version: number; reason: string }): Promise<RetentionOverview> {
  const reason = input.reason.trim();
  if (!reason) throw invalid('reason', 'required', 'Required');
  if (!isUuid(id)) throw notFound();
  await withScope(scopeOf(ctx), async (tx) => {
    await authorize(tx, ctx, RIGHT, { unitId: null, access: 'write' });
    await tx.$queryRaw`SELECT id FROM legal_holds WHERE id = ${id}::uuid FOR UPDATE`;
    const hold = await tx.legalHold.findUnique({ where: { id } });
    if (!hold) throw notFound();
    if (hold.version !== input.version) throw conflict();
    if (hold.liftedAt) throw new AppError('INVALID_STATE', 409, 'This hold has been lifted already.');
    await tx.legalHold.update({
      where: { id },
      data: { liftedAt: ctx.now, liftedById: ctx.principal.userId, liftReason: reason, version: { increment: 1 } },
    });
    await writeAudit(tx, actorOf(ctx, null), {
      unitId: null,
      module: 'admin',
      entityType: 'LegalHold',
      entityId: id,
      action: 'STATUS_CHANGE',
      changes: [{ field: 'lifted', old: false, new: true }],
      reason,
    });
    await markHeld(tx, ctx.now);
  });
  return retentionOverview(ctx);
}

/** Holds in force (D-11): not lifted, not past their date. */
async function activeHolds(tx: Tx, now: Date) {
  const today = dateOf(berlinDate(now));
  return tx.legalHold.findMany({
    where: { liftedAt: null, OR: [{ until: null }, { until: { gte: today } }] },
    orderBy: [{ setAt: 'asc' }, { id: 'asc' }],
  });
}

type Hold = Awaited<ReturnType<typeof activeHolds>>[number];
const covering = (holds: Hold[], category: string, unitId: string | null, anchor: string) =>
  holds.find(
    (hold) =>
      hold.categoryKeys.includes(category) &&
      (hold.subjectUnitId === null || hold.subjectUnitId === unitId) &&
      (day(hold.periodFrom) as string) <= anchor &&
      anchor <= (day(hold.periodTo) as string),
  ) ?? null;

/** After a hold is set or lifted: the due list follows at once (no waiting for the weekly scan). */
async function markHeld(tx: Tx, now: Date): Promise<void> {
  const holds = await activeHolds(tx, now);
  const rows = await tx.retentionCandidate.findMany({ where: { state: { in: ['DUE', 'ON_HOLD'] } } });
  for (const row of rows) {
    const hold = covering(holds, row.categoryKey, row.unitId, day(row.anchorOn) as string);
    const state = hold ? 'ON_HOLD' : 'DUE';
    if (state !== row.state || (hold?.id ?? null) !== row.holdId)
      await tx.retentionCandidate.update({ where: { id: row.id }, data: { state, holdId: hold?.id ?? null, version: { increment: 1 } } });
  }
}

/** The years a record keeps: the longer of the period on its anchor day and today's (a shorter period applies to later records only, RT-1). */
async function yearsFor(tx: Tx, key: string, anchor: string, now: Date): Promise<number> {
  const setting = RETENTION_SETTINGS[key];
  if (!setting) return 99;
  const atAnchor = await getSetting(tx, setting, { at: new Date(`${anchor}T12:00:00Z`) });
  return Math.max(atAnchor, await getSetting(tx, setting, { at: now }));
}

/** RT-7: where the period of a file starts, by its own category; null when it is not the file's own (the personnel file: the person's exit, PF-8). */
function fileAnchor(anchor: (typeof RETENTION_CATEGORIES)[number]['anchor'], createdAt: Date, closedOn: string): string | null {
  if (anchor === 'RECORD_CLOSED') return closedOn;
  if (anchor === 'CREATED') return berlinDate(createdAt);
  // The end of the business year in which the document came in.
  if (anchor === 'FISCAL_YEAR_END') return `${berlinDate(createdAt).slice(0, 4)}-12-31`;
  return null;
}

/**
 * RT-4, RT-7, the job `retention.scan` (weekly): the records whose period has ended.
 *
 * - Closed tasks, by the category "tasks", from the day they were closed.
 * - Their files, each once and by its own category (review 04, F-10): the files on a task, on its comments
 *   and on its checklist items. A file's period starts where its category says (the record's closing, the
 *   end of the business year, the day it was made) and its own years apply; a hold on its category covers
 *   it. A file that is also on a record that is still open (another task, a logo, a processor) is not due.
 *
 * - PF-8 (step 3, part 2): the documents of the personnel files of people who left, from their exit date,
 *   by the category "personnel-file" (3 years); a file also on another record is not due.
 *
 * A due record found again keeps its state; one no longer due (reopened, a longer period, another
 * category) leaves the list; one kept longer comes back when its date has passed.
 */
export async function runRetentionScan(now: Date = new Date()): Promise<{ due: number; onHold: number; found: number }> {
  return withScope(systemScope('retention: scan'), async (tx) => {
    // One scan at a time: a second one waits and then finds the list as the first left it.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('retention.scan'))`;
    const today = berlinDate(now);
    const holds = await activeHolds(tx, now);
    const seen = new Set<string>();
    let found = 0;
    let firstNew: string | null = null;

    /** Puts a record on the list, or brings its row up to date. */
    const list = async (
      record: { type: 'Task' | 'File'; id: string; unitId: string; label: string },
      key: string,
      anchor: string,
      due: string,
    ) => {
      seen.add(`${record.type}:${record.id}:${key}`);
      const hold = covering(holds, key, record.unitId, anchor);
      const existing = await tx.retentionCandidate.findUnique({
        where: { entityType_entityId_categoryKey: { entityType: record.type, entityId: record.id, categoryKey: key } },
      });
      if (existing?.state === 'KEPT' && existing.keptUntil && (day(existing.keptUntil) as string) >= today) return;
      if (existing?.state === 'DONE') return;
      const state = hold ? ('ON_HOLD' as const) : ('DUE' as const);
      if (existing) {
        await tx.retentionCandidate.update({
          where: { id: existing.id },
          data: {
            state,
            holdId: hold?.id ?? null,
            keptUntil: null,
            keptReason: null,
            keptById: null,
            anchorOn: dateOf(anchor),
            dueOn: dateOf(due),
            label: record.label,
            version: { increment: 1 },
          },
        });
        return;
      }
      const id = newId();
      await tx.retentionCandidate.create({
        data: {
          id,
          categoryKey: key,
          entityType: record.type,
          entityId: record.id,
          unitId: record.unitId,
          label: record.label,
          anchorOn: dateOf(anchor),
          dueOn: dateOf(due),
          state,
          holdId: hold?.id ?? null,
          foundAt: now,
        },
      });
      found += 1;
      if (state === 'DUE') firstNew ??= id;
    };

    // The shortest a period can be is the smallest minimum of all categories: only tasks closed before that are read.
    const shortest = Math.min(...RETENTION_CATEGORIES.map((entry) => entry.minimumYears));
    const closed = await tx.task.findMany({
      where: { archivedAt: { not: null, lte: new Date(`${addYears(today, -shortest)}T23:59:59Z`) } },
      select: { id: true, unitId: true, number: true, title: true, archivedAt: true },
    });
    // Review 05, F-38: a file's own period can end before its task's (it counts from the day it was made, or
    // the end of its business year): the files of every closed task are looked at, each by its own period.
    const everClosed = await tx.task.findMany({
      where: { archivedAt: { not: null } },
      select: { id: true, number: true, archivedAt: true },
    });
    const closedOn = new Map<string, { day: string; number: string }>(
      everClosed.map((task) => [task.id, { day: berlinDate(task.archivedAt as Date), number: task.number }]),
    );

    // ── The tasks themselves ──
    for (const task of closed) {
      const anchor = berlinDate(task.archivedAt as Date);
      const due = addYears(anchor, await yearsFor(tx, 'tasks', anchor, now));
      if (due > today) continue;
      await list({ type: 'Task', id: task.id, unitId: task.unitId, label: `${task.number} · ${task.title}` }, 'tasks', anchor, due);
    }

    // ── Their files: on the task, on its comments, on its checklist items ──
    const taskIds = [...closedOn.keys()];
    const comments = taskIds.length
      ? await tx.comment.findMany({ where: { entityType: 'Task', entityId: { in: taskIds } }, select: { id: true, entityId: true } })
      : [];
    const items = taskIds.length
      ? await tx.checklistItem.findMany({
          where: { run: { taskId: { in: taskIds } } },
          select: { id: true, run: { select: { taskId: true } } },
        })
      : [];
    /** The task a record with files belongs to. */
    const taskOf = new Map<string, string>([
      ...taskIds.map((id) => [`Task:${id}`, id] as const),
      ...comments.map((comment) => [`Comment:${comment.id}`, comment.entityId] as const),
      ...items.map((item) => [`ChecklistItem:${item.id}`, item.run.taskId] as const),
    ]);
    const onClosed = taskIds.length
      ? await tx.fileLink.findMany({
          where: {
            unlinkedAt: null,
            OR: [
              { entityType: 'Task', entityId: { in: taskIds } },
              { entityType: 'Comment', entityId: { in: comments.map((comment) => comment.id) } },
              { entityType: 'ChecklistItem', entityId: { in: items.map((item) => item.id) } },
            ],
          },
          select: { fileId: true },
        })
      : [];
    for (const fileId of new Set(onClosed.map((link) => link.fileId))) {
      const file = await tx.file.findUnique({
        where: { id: fileId },
        select: {
          id: true,
          unitId: true,
          title: true,
          createdAt: true,
          retentionCategoryKey: true,
          currentVersion: { select: { versionNo: true, uploadedAt: true } },
        },
      });
      const category = RETENTION_CATEGORIES.find((entry) => entry.key === file?.retentionCategoryKey);
      if (!file || !category) continue;
      // Every record the file is on today. One that is not a closed task of this scan is still open, or was
      // closed too recently: the file is not due.
      const links = await tx.fileLink.findMany({ where: { fileId, unlinkedAt: null }, select: { entityType: true, entityId: true } });
      const tasks = links.map((link) => closedOn.get(taskOf.get(`${link.entityType}:${link.entityId}`) ?? ''));
      if (tasks.length === 0 || tasks.some((task) => task === undefined)) continue;
      const lastClosed = (tasks as Array<{ day: string; number: string }>).reduce((latest, task) =>
        task.day > latest.day ? task : latest,
      );
      // Review 05, F-29: the period counts from the content kept now: a later version starts it again.
      const madeOn = file.currentVersion && file.currentVersion.versionNo > 1 ? file.currentVersion.uploadedAt : file.createdAt;
      const anchor = fileAnchor(category.anchor, madeOn, lastClosed.day);
      if (!anchor) continue;
      const due = addYears(anchor, await yearsFor(tx, category.key, anchor, now));
      if (due > today) continue;
      await list(
        { type: 'File', id: file.id, unitId: file.unitId, label: `${file.title} (${lastClosed.number})` },
        category.key,
        anchor,
        due,
      );
    }

    // ── PF-8 (step 3, part 2): the personnel files of people who left, from their exit date ──
    const personnel = RETENTION_CATEGORIES.find((entry) => entry.key === 'personnel-file');
    if (personnel) {
      const left = await tx.employee.findMany({
        where: { exitDate: { not: null, lte: new Date(`${addYears(today, -personnel.minimumYears)}T00:00:00Z`) } },
        select: { id: true, firstName: true, lastName: true, exitDate: true },
      });
      for (const person of left) {
        const anchor = (person.exitDate as Date).toISOString().slice(0, 10);
        const due = addYears(anchor, await yearsFor(tx, personnel.key, anchor, now));
        if (due > today) continue;
        const documents = await tx.personnelDocument.findMany({
          where: { employeeId: person.id, removedAt: null, fileId: { not: null } },
          select: { id: true, fileId: true, file: { select: { id: true, unitId: true, title: true } } },
        });
        for (const document of documents) {
          if (!document.file) continue;
          // A file that is also on another record (a task that is still open) is not due with the file.
          const elsewhere = await tx.fileLink.count({
            where: { fileId: document.file.id, unlinkedAt: null, NOT: { entityType: 'PersonnelDocument', entityId: document.id } },
          });
          if (elsewhere > 0) continue;
          await list(
            {
              type: 'File',
              id: document.file.id,
              unitId: document.file.unitId,
              label: `${document.file.title} (${person.firstName} ${person.lastName})`,
            },
            personnel.key,
            anchor,
            due,
          );
        }
      }
    }

    // No longer due: reopened, removed, a longer period, or a file whose category changed. Also a record that
    // was kept longer (review 04, F-24): its row stayed for ever. One still due keeps its row (it was seen).
    const open = await tx.retentionCandidate.findMany({
      where: { state: { in: ['DUE', 'ON_HOLD', 'KEPT'] }, entityType: { in: ['Task', 'File'] } },
      select: { id: true, entityType: true, entityId: true, categoryKey: true },
    });
    for (const row of open)
      if (!seen.has(`${row.entityType}:${row.entityId}:${row.categoryKey}`)) await tx.retentionCandidate.delete({ where: { id: row.id } });
    const due = await tx.retentionCandidate.count({ where: { state: 'DUE' } });
    const onHold = await tx.retentionCandidate.count({ where: { state: 'ON_HOLD' } });
    if (firstNew) {
      await notify(tx, {
        event: 'retention.due',
        recordType: 'RetentionCandidate',
        recordId: firstNew,
        unitId: null,
        recipients: { groupHolders: { right: RIGHT } },
        actorUserId: null,
        params: { count: found, href: '/settings/retention' },
        dedupeKey: `retention.due:${today}`,
      });
    }
    return { due, onHold, found };
  });
}

export interface DueRow {
  id: string;
  category: string;
  type: string;
  recordId: string;
  label: string;
  unit: string | null;
  anchorOn: string;
  dueOn: string;
  state: 'DUE' | 'ON_HOLD' | 'KEPT' | 'DONE';
  hold: string | null;
  keptUntil: string | null;
  keptReason: string | null;
  version: number;
}

const dueInclude = { unit: { select: { shortName: true } }, hold: { select: { reason: true } } } as const;
type LoadedDue = NonNullable<Awaited<ReturnType<Tx['retentionCandidate']['findUnique']>>> & {
  unit: { shortName: string } | null;
  hold: { reason: string } | null;
};

function dueRowOf(row: LoadedDue): DueRow {
  return {
    id: row.id,
    category: row.categoryKey,
    type: row.entityType,
    recordId: row.entityId,
    label: row.label,
    unit: row.unit?.shortName ?? null,
    anchorOn: day(row.anchorOn) as string,
    dueOn: day(row.dueOn) as string,
    state: row.state,
    hold: row.hold?.reason ?? null,
    keptUntil: day(row.keptUntil),
    keptReason: row.keptReason,
    version: row.version,
  };
}

/** SA-15: the due list, by category and state, paged (U-2). */
export async function retentionDue(
  ctx: AuthContext,
  query: { category?: string | null; state?: string | null; page?: number; limit?: number } = {},
): Promise<{ items: DueRow[]; pagination: { page: number; limit: number; total: number } }> {
  const { page: asked, limit } = pageRequest(query);
  return withScope(scopeOf(ctx), async (tx) => {
    await authorize(tx, ctx, RIGHT, { unitId: null, access: 'read' });
    const where = {
      ...(query.category ? { categoryKey: query.category } : {}),
      ...(query.state && ['DUE', 'ON_HOLD', 'KEPT'].includes(query.state) ? { state: query.state as 'DUE' | 'ON_HOLD' | 'KEPT' } : {}),
    };
    const total = await tx.retentionCandidate.count({ where });
    const page = pageWithin(asked, limit, total);
    const rows = await tx.retentionCandidate.findMany({
      where,
      orderBy: [{ dueOn: 'asc' }, { id: 'asc' }],
      skip: (page - 1) * limit,
      take: limit,
      include: dueInclude,
    });
    return { items: rows.map(dueRowOf), pagination: { page, limit, total } };
  });
}

/** RT-5: a due record kept longer, until a day, with a reason. */
export async function keepLonger(ctx: AuthContext, id: string, input: { version: number; reason: string; until: string }): Promise<DueRow> {
  const reason = input.reason.trim();
  if (!reason) throw invalid('reason', 'required', 'Required');
  if (!isCalendarDay(input.until)) throw invalid('until', 'invalid', 'A day.');
  if (!isUuid(id)) throw notFound();
  return withScope(scopeOf(ctx), async (tx) => {
    await authorize(tx, ctx, RIGHT, { unitId: null, access: 'write' });
    if (input.until <= berlinDate(ctx.now)) throw invalid('until', 'past', 'A later day.');
    await tx.$queryRaw`SELECT id FROM retention_candidates WHERE id = ${id}::uuid FOR UPDATE`;
    const row = await tx.retentionCandidate.findUnique({ where: { id } });
    if (!row) throw notFound();
    if (row.version !== input.version) throw conflict();
    if (row.state === 'DONE') throw new AppError('INVALID_STATE', 409, 'This record is no longer waiting.');
    await tx.retentionCandidate.update({
      where: { id },
      data: {
        state: 'KEPT',
        holdId: null,
        keptUntil: dateOf(input.until),
        keptReason: reason,
        keptById: ctx.principal.userId,
        version: { increment: 1 },
      },
    });
    await writeAudit(tx, actorOf(ctx, null), {
      unitId: null,
      module: 'admin',
      entityType: 'RetentionCandidate',
      entityId: id,
      action: 'UPDATE',
      changes: [
        { field: 'state', old: row.state, new: 'KEPT' },
        { field: 'keptUntil', old: null, new: input.until },
      ],
      reason,
    });
    return dueRowOf((await tx.retentionCandidate.findUniqueOrThrow({ where: { id }, include: dueInclude })) as LoadedDue);
  });
}
