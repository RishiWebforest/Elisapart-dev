// Recurring tasks (slice 2e, RC-1 to RC-5, decisions D-5 and D-6; OPS-04). A series holds the task's
// fields and a calendar rule (`recurrence.ts`); each occurrence is a task of its own, made through the
// same `insertTask` as "New task": the first at once, the next ones by the hourly job
// (`tasks.recurring`) `tasks.recurrence.leadDays` days before they are due, once per series and day
// (row lock on the series and the unique key `tasks_series_occurrence_key`). A missed occurrence stays
// overdue; the next one still comes (RC-3). Changing a series changes the occurrences not yet made;
// ending it makes no more (RC-4). Made and changed by holders of `tasks.manage` (RC-5).
import { withScope, systemScope, type Tx } from '../../db/scope';
import { SYSTEM_ACTOR } from '../../platform/actor';
import { writeAudit } from '../../platform/audit/audit.service';
import { berlinDate } from '../../platform/dates';
import { AppError } from '../../platform/errors';
import { sameIdAgain } from '../../platform/same-id';
import { newId } from '../../platform/ids';
import { isUuid } from '../../platform/lists';
import { captureError } from '../../platform/error-log/capture';
import { logger } from '../../platform/logger';
import { notifyOnce } from '../../platform/notifications/notify';
import { authorize, scopeFilter } from '../../platform/rights/engine/authorize';
import { actorOf, grantsOfAccount, scopeOf } from '../../platform/rights/engine/context';
import type { AuthContext, EffectiveGrants } from '../../platform/rights/engine/types';
import { TASK_TEMPLATE_SETTINGS } from '../../platform/settings/catalogue';
import { getSetting } from '../../platform/settings/settings.service';
import type { TemplateContent } from '../../platform/templates/templates.service';
import { addDays, checkRule, nextOccurrence, type RecurrenceRule, type RecurrenceUnit } from './recurrence';
import {
  MANAGE,
  TASK_RULE,
  VIEW,
  assertAssignable,
  fromTemplate,
  insertTask,
  notFound,
  templateFor,
  validation,
  versionConflict,
  type Maker,
  type NewTask,
} from './tasks.service';

export interface SeriesRuleInput {
  every: number;
  unit: RecurrenceUnit;
  weekdays?: number[];
  monthDay?: number | null;
  month?: number | null;
}

export interface SeriesInput {
  unitId: string;
  title: string;
  description?: string | null;
  templateId?: string | null;
  assigneeUserId: string;
  reviewRequired?: boolean;
  reviewerUserId?: string | null;
  proofRequired?: boolean;
  compliance?: boolean;
  rule: SeriesRuleInput;
  /** The first due day (RC-1). */
  startsOn: string;
  endsOn?: string | null;
  dueTime?: string | null;
}

export interface SeriesDetail {
  id: string;
  unitId: string;
  title: string;
  description: string | null;
  template: { id: string; name: string; versionNo: number } | null;
  assignee: { userId: string; displayName: string };
  reviewRequired: boolean;
  reviewer: { userId: string; displayName: string } | null;
  proofRequired: boolean;
  compliance: boolean;
  rule: { every: number; unit: RecurrenceUnit; weekdays: number[]; monthDay: number | null; month: number | null };
  startsOn: string;
  endsOn: string | null;
  dueTime: string | null;
  /** The due day of the next occurrence not yet made; null: the series has ended. */
  nextDueOn: string | null;
  active: boolean;
  version: number;
  /** The occurrences made so far. */
  occurrences: number;
  /** The task made first (on creation). */
  firstTaskId: string | null;
  may: { change: boolean };
}

const dayOf = (date: Date | null) => (date ? date.toISOString().slice(0, 10) : null);
const dateOf = (day: string) => new Date(`${day}T00:00:00Z`);
const DAY = /^\d{4}-\d{2}-\d{2}$/;

const seriesInclude = {
  template: { select: { id: true, name: true } },
  assignee: { select: { id: true, displayName: true } },
  reviewer: { select: { id: true, displayName: true } },
  _count: { select: { tasks: true } },
} as const;

type SeriesRow = NonNullable<Awaited<ReturnType<typeof loadSeries>>>;
const loadSeries = (tx: Tx, id: string) => tx.taskSeries.findUnique({ where: { id }, include: seriesInclude });

function ruleOf(row: {
  every: number;
  unit: RecurrenceUnit;
  weekdays: number[];
  monthDay: number | null;
  month: number | null;
  startsOn: Date;
  endsOn: Date | null;
}): RecurrenceRule {
  return {
    every: row.every,
    unit: row.unit,
    weekdays: row.weekdays,
    monthDay: row.monthDay,
    month: row.month,
    startsOn: dayOf(row.startsOn) as string,
    endsOn: dayOf(row.endsOn),
  };
}

/** RC-1: a rule, a first day, an end and a due time that can be followed on every day of the series. */
function checkSeries(input: Pick<SeriesInput, 'rule' | 'startsOn' | 'endsOn' | 'dueTime'>): RecurrenceRule {
  if (!DAY.test(input.startsOn) || Number.isNaN(Date.parse(input.startsOn))) throw validation('startsOn', 'invalid', 'A first due date.');
  if (input.endsOn && (!DAY.test(input.endsOn) || Number.isNaN(Date.parse(input.endsOn))))
    throw validation('endsOn', 'invalid', 'A last day.');
  if (input.dueTime) {
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(input.dueTime)) throw validation('dueTime', 'invalid', 'A time (HH:mm).');
    // DT-1 for a series: a time in the hour the clocks skip would not exist on one day of the year.
    if (input.dueTime.startsWith('02:'))
      throw validation('dueTime', 'no_such_time', 'This time does not exist on the day the clocks go forward.');
  }
  const rule = checkRule({
    every: input.rule.every,
    unit: input.rule.unit,
    weekdays: input.rule.weekdays ?? [],
    monthDay: input.rule.monthDay ?? null,
    month: input.rule.month ?? null,
    startsOn: input.startsOn,
    endsOn: input.endsOn ?? null,
  });
  if (!nextOccurrence(rule, rule.startsOn)) throw validation('recurrence.endsOn', 'no_occurrence', 'The series has no day before its end.');
  return rule;
}

function detailOf(row: SeriesRow, may: boolean, firstTaskId: string | null = null): SeriesDetail {
  return {
    id: row.id,
    unitId: row.unitId,
    title: row.title,
    description: row.description,
    template: row.template ? { id: row.template.id, name: row.template.name, versionNo: row.templateVersionNo ?? 1 } : null,
    assignee: { userId: row.assignee.id, displayName: row.assignee.displayName },
    reviewRequired: row.reviewRequired,
    reviewer: row.reviewer ? { userId: row.reviewer.id, displayName: row.reviewer.displayName } : null,
    proofRequired: row.proofRequired,
    compliance: row.compliance,
    rule: { every: row.every, unit: row.unit, weekdays: row.weekdays, monthDay: row.monthDay, month: row.month },
    startsOn: dayOf(row.startsOn) as string,
    endsOn: dayOf(row.endsOn),
    dueTime: row.dueTime,
    nextDueOn: dayOf(row.nextDueOn),
    active: row.active,
    version: row.version,
    occurrences: row._count.tasks,
    firstTaskId,
    may: { change: may && row.active },
  };
}

/** The content of the template version a series names (its checklist items, for each occurrence). */
async function templateOfSeries(
  tx: Tx,
  series: { templateId: string | null; templateVersionNo: number | null },
): Promise<NewTask['template']> {
  if (!series.templateId || !series.templateVersionNo) return null;
  const version = await tx.templateVersion.findUnique({
    where: { templateId_versionNo: { templateId: series.templateId, versionNo: series.templateVersionNo } },
    select: { content: true, template: { select: { kind: true } } },
  });
  if (!version) return null;
  return {
    id: series.templateId,
    versionNo: series.templateVersionNo,
    kind: version.template.kind,
    content: version.content as unknown as TemplateContent,
  };
}

type Series = NonNullable<Awaited<ReturnType<Tx['taskSeries']['findUnique']>>>;

/**
 * Makes the occurrences of a series that are due to be made by `horizon` (and the first one, `first`),
 * advancing `nextDueOn`. The caller holds the series row lock. Returns the ids of the tasks made.
 *
 * RC-7 (review 04, F-03): of the days the series missed (before `today`: it waited for a repair, or the
 * job was down), only the latest one is made, once, as an overdue task; the earlier ones are skipped and
 * the series' history says how many. A series never makes a pile of tasks from the past.
 */
async function makeOccurrences(tx: Tx, by: Maker, series: Series, horizon: string, first: boolean, today: string): Promise<string[]> {
  const rule = ruleOf(series);
  const template = await templateOfSeries(tx, series);
  const made: string[] = [];
  let next = dayOf(series.nextDueOn);
  const missed: string[] = [];
  while (next && next < today) {
    missed.push(next);
    next = nextOccurrence(rule, addDays(next, 1));
  }
  const latestMissed = missed.pop();
  if (missed.length > 0) {
    await writeAudit(tx, by.actor, {
      unitId: series.unitId,
      module: 'tasks',
      entityType: 'TaskSeries',
      entityId: series.id,
      action: 'UPDATE',
      changes: [{ field: 'skippedDays', old: null, new: missed.length }],
      reason: `missed days from ${missed[0]} to ${missed.at(-1)}: only the latest one is made`,
    });
  }
  // The latest missed day first, then the coming ones.
  const days: string[] = latestMissed ? [latestMissed] : [];
  while (next && (next <= horizon || (first && days.length === 0))) {
    days.push(next);
    next = nextOccurrence(rule, addDays(next, 1));
  }
  for (const day of days) {
    const id = newId();
    await insertTask(
      tx,
      // Only the first occurrence is announced to the responsible person; the next ones come with their reminders.
      { ...by, quiet: made.length > 0 || !first },
      {
        id,
        unitId: series.unitId,
        title: series.title,
        description: series.description,
        assigneeUserId: series.assigneeUserId,
        dueOn: day,
        dueTime: series.dueTime,
        reviewRequired: series.reviewRequired,
        reviewerUserId: series.reviewerUserId,
        proofRequired: series.proofRequired,
        compliance: series.compliance,
        createdById: series.createdById,
        template,
        series: { id: series.id, occurrenceOn: day },
      },
    );
    made.push(id);
  }
  await tx.taskSeries.update({ where: { id: series.id }, data: { nextDueOn: next ? dateOf(next) : null } });
  return made;
}

const horizonOf = async (tx: Tx, now: Date) => addDays(berlinDate(now), await getSetting(tx, TASK_TEMPLATE_SETTINGS.leadDays, { at: now }));

async function grantsFor(input: { assigneeUserId: string; reviewerUserId?: string | null }, now: Date) {
  // K-2: read before the transaction (see `grantsOfAccount`).
  const assignee = await grantsOfAccount(input.assigneeUserId, now);
  const reviewer = input.reviewerUserId ? await grantsOfAccount(input.reviewerUserId, now) : null;
  return { assignee, reviewer };
}

async function checkPeople(
  tx: Tx,
  ctx: AuthContext,
  unitId: string,
  people: { assigneeUserId: string; reviewRequired: boolean; reviewerUserId: string | null },
  grants: { assignee: EffectiveGrants | null; reviewer: EffectiveGrants | null },
) {
  if (people.reviewRequired && people.reviewerUserId === people.assigneeUserId) {
    throw validation('reviewerUserId', 'same_as_assignee', 'The reviewer must be someone other than the responsible person.');
  }
  await assertAssignable(tx, unitId, people.assigneeUserId, grants.assignee, ctx.now, 'assigneeUserId');
  if (people.reviewRequired && people.reviewerUserId && people.reviewerUserId !== ctx.principal.userId) {
    await assertAssignable(tx, unitId, people.reviewerUserId, grants.reviewer, ctx.now, 'reviewerUserId');
  }
}

const seriesAudit = (
  tx: Tx,
  ctx: AuthContext,
  row: { id: string; unitId: string },
  action: 'CREATE' | 'UPDATE' | 'STATUS_CHANGE',
  changes: { field: string; old: unknown; new: unknown }[],
) =>
  writeAudit(tx, actorOf(ctx, row.unitId), {
    unitId: row.unitId,
    module: 'tasks',
    entityType: 'TaskSeries',
    entityId: row.id,
    action,
    changes,
  });

/** RC-1, RC-2, RC-5: a recurring task and its first occurrence (made at once), with the ones due within the lead days. */
export async function createSeries(ctx: AuthContext, id: string, input: SeriesInput): Promise<SeriesDetail> {
  const rule = checkSeries(input);
  // RC-6 (review 04, F-03): a series makes the tasks that are coming; its first day is today or later.
  // Review 05, F-38: the same request sent again after midnight is the series it made, not a refusal.
  const past = rule.startsOn < berlinDate(ctx.now);
  const reviewerGiven = input.reviewerUserId ?? null;
  const grants = await grantsFor({ assigneeUserId: input.assigneeUserId, reviewerUserId: reviewerGiven }, ctx.now);
  return withScope(scopeOf(ctx), async (tx) => {
    await authorize(tx, ctx, MANAGE, { unitId: input.unitId, access: 'write' });
    const existing = await loadSeries(tx, id);
    if (existing) {
      if (existing.unitId !== input.unitId) throw notFound();
      return detailOf(existing, true);
    }
    if (past) throw validation('startsOn', 'in_past', 'The first day is today or later.');
    const me = ctx.principal.userId;
    const template = input.templateId ? await templateFor(tx, input.unitId, input.templateId) : null;
    const filled = fromTemplate(template, input);
    const reviewerUserId = filled.reviewRequired ? (reviewerGiven ?? me) : null;
    await checkPeople(
      tx,
      ctx,
      input.unitId,
      { assigneeUserId: input.assigneeUserId, reviewRequired: filled.reviewRequired, reviewerUserId },
      grants,
    );
    const title = input.title.trim();
    if (!title) throw validation('title', 'required', 'Required');
    const first = nextOccurrence(rule, rule.startsOn) as string;
    await tx.taskSeries.create({
      data: {
        id,
        unitId: input.unitId,
        title,
        description: filled.description,
        templateId: template?.id ?? null,
        templateVersionNo: template?.versionNo ?? null,
        every: rule.every,
        unit: rule.unit,
        weekdays: rule.weekdays,
        monthDay: rule.monthDay,
        month: rule.month,
        dueTime: input.dueTime ?? null,
        startsOn: dateOf(rule.startsOn),
        endsOn: rule.endsOn ? dateOf(rule.endsOn) : null,
        nextDueOn: dateOf(first),
        assigneeUserId: input.assigneeUserId,
        reviewRequired: filled.reviewRequired,
        reviewerUserId,
        proofRequired: filled.proofRequired,
        compliance: filled.compliance,
        createdById: me,
        updatedById: me,
      },
    });
    await seriesAudit(tx, ctx, { id, unitId: input.unitId }, 'CREATE', [
      { field: 'title', old: null, new: title },
      { field: 'assignee', old: null, new: input.assigneeUserId },
      {
        field: 'recurrence',
        old: null,
        new: { every: rule.every, unit: rule.unit, weekdays: rule.weekdays, monthDay: rule.monthDay, month: rule.month },
      },
      { field: 'startsOn', old: null, new: rule.startsOn },
      ...(rule.endsOn ? [{ field: 'endsOn', old: null, new: rule.endsOn }] : []),
      ...(input.dueTime ? [{ field: 'dueTime', old: null, new: input.dueTime }] : []),
      ...(template ? [{ field: 'template', old: null, new: template.id }] : []),
    ]);
    const series = (await tx.taskSeries.findUnique({ where: { id } })) as Series;
    const made = await makeOccurrences(
      tx,
      { actor: actorOf(ctx, input.unitId), userId: me, displayName: ctx.principal.displayName },
      series,
      await horizonOf(tx, ctx.now),
      true,
      berlinDate(ctx.now),
    );
    return detailOf((await loadSeries(tx, id)) as SeriesRow, true, made[0] ?? null);
  }).catch((error: unknown) =>
    // X-19: the same series sent twice at once, or the id of a series in a hotel the caller cannot see.
    sameIdAgain(error, () =>
      withScope(scopeOf(ctx), async (tx) => {
        const row = await loadSeries(tx, id);
        return row && row.unitId === input.unitId ? detailOf(row, true) : null;
      }),
    ),
  );
}

/** A series, for who may see its tasks (its tasks' rule: all in the hotel, or own as responsible, creator or reviewer). */
export async function getSeries(ctx: AuthContext, id: string): Promise<SeriesDetail> {
  if (!isUuid(id)) throw notFound();
  return withScope(scopeOf(ctx), async (tx) => {
    const visible = await scopeFilter(tx, ctx, VIEW, TASK_RULE);
    const row = await tx.taskSeries.findFirst({ where: { AND: [{ id }, visible] }, include: seriesInclude });
    if (!row) throw notFound();
    const may = await authorize(tx, ctx, MANAGE, { unitId: row.unitId, access: 'write' }).then(
      () => true,
      () => false,
    );
    return detailOf(row, may);
  });
}

export interface SeriesChange extends Partial<Omit<SeriesInput, 'unitId' | 'templateId' | 'startsOn'>> {
  version: number;
}

async function forChange(tx: Tx, ctx: AuthContext, id: string, version: number): Promise<Series> {
  if (!isUuid(id)) throw notFound();
  const visible = await scopeFilter(tx, ctx, VIEW, TASK_RULE);
  const seen = await tx.taskSeries.findFirst({ where: { AND: [{ id }, visible] }, select: { unitId: true } });
  if (!seen) throw notFound();
  await authorize(tx, ctx, MANAGE, { unitId: seen.unitId, access: 'write' });
  await tx.$queryRaw`SELECT id FROM task_series WHERE id = ${id}::uuid FOR UPDATE`;
  const row = (await tx.taskSeries.findUnique({ where: { id } })) as Series;
  if (row.version !== version) throw versionConflict();
  if (!row.active) throw new AppError('INVALID_STATE', 409, 'This series has ended.');
  return row;
}

/** RC-4: the change applies to the occurrences not yet made; those made stay as they are. */
export async function updateSeries(ctx: AuthContext, id: string, change: SeriesChange): Promise<SeriesDetail> {
  const peek = isUuid(id)
    ? await withScope(scopeOf(ctx), (tx) =>
        tx.taskSeries.findUnique({ where: { id }, select: { assigneeUserId: true, reviewerUserId: true } }),
      )
    : null;
  const grants = await grantsFor(
    {
      assigneeUserId: change.assigneeUserId ?? peek?.assigneeUserId ?? ctx.principal.userId,
      reviewerUserId: change.reviewerUserId ?? peek?.reviewerUserId ?? null,
    },
    ctx.now,
  );
  return withScope(scopeOf(ctx), async (tx) => {
    const row = await forChange(tx, ctx, id, change.version);
    const before = ruleOf(row);
    const rule = checkSeries({
      rule: change.rule ?? { every: row.every, unit: row.unit, weekdays: row.weekdays, monthDay: row.monthDay, month: row.month },
      startsOn: before.startsOn,
      endsOn: change.endsOn !== undefined ? change.endsOn : before.endsOn,
      dueTime: change.dueTime !== undefined ? change.dueTime : row.dueTime,
    });
    const next = {
      title: change.title !== undefined ? change.title.trim() : row.title,
      description: change.description !== undefined ? change.description?.trim() || null : row.description,
      assigneeUserId: change.assigneeUserId ?? row.assigneeUserId,
      reviewRequired: change.reviewRequired ?? row.reviewRequired,
      reviewerUserId: change.reviewerUserId !== undefined ? change.reviewerUserId : row.reviewerUserId,
      proofRequired: change.proofRequired ?? row.proofRequired,
      compliance: change.compliance ?? row.compliance,
      dueTime: change.dueTime !== undefined ? change.dueTime : row.dueTime,
    };
    if (!next.title) throw validation('title', 'required', 'Required');
    if (next.reviewRequired && !next.reviewerUserId) next.reviewerUserId = ctx.principal.userId;
    if (!next.reviewRequired) next.reviewerUserId = null;
    // A locked template decides what it fills in, also on a change.
    if (row.templateId) {
      const locked = await tx.template.findUnique({ where: { id: row.templateId }, select: { use: true } });
      if (locked?.use === 'LOCKED') {
        const template = await templateOfSeries(tx, row);
        const filled = fromTemplate(
          template
            ? { id: template.id, kind: template.kind, name: '', use: 'LOCKED', versionNo: template.versionNo, content: template.content }
            : null,
          {},
        );
        Object.assign(next, {
          description: filled.description,
          reviewRequired: filled.reviewRequired,
          proofRequired: filled.proofRequired,
          compliance: filled.compliance,
        });
        if (!next.reviewRequired) next.reviewerUserId = null;
        else next.reviewerUserId ??= ctx.principal.userId;
      }
    }
    await checkPeople(tx, ctx, row.unitId, next, grants);
    // The next day not yet made, by the new rule: after the last occurrence made.
    const last = await tx.task.findFirst({ where: { seriesId: id }, orderBy: { occurrenceOn: 'desc' }, select: { occurrenceOn: true } });
    const from = last?.occurrenceOn ? addDays(dayOf(last.occurrenceOn) as string, 1) : rule.startsOn;
    const nextDue = nextOccurrence(rule, from);
    const changes: { field: string; old: unknown; new: unknown }[] = [];
    const compare = (field: string, old: unknown, value: unknown) => {
      if (JSON.stringify(old) !== JSON.stringify(value)) changes.push({ field, old, new: value });
    };
    compare('title', row.title, next.title);
    compare('description', row.description, next.description);
    compare('assignee', row.assigneeUserId, next.assigneeUserId);
    compare('reviewer', row.reviewerUserId, next.reviewerUserId);
    compare('proofRequired', row.proofRequired, next.proofRequired);
    compare('compliance', row.compliance, next.compliance);
    compare('dueTime', row.dueTime, next.dueTime);
    compare('endsOn', before.endsOn, rule.endsOn);
    compare(
      'recurrence',
      { every: before.every, unit: before.unit, weekdays: before.weekdays, monthDay: before.monthDay, month: before.month },
      { every: rule.every, unit: rule.unit, weekdays: rule.weekdays, monthDay: rule.monthDay, month: rule.month },
    );
    if (changes.length > 0) {
      await tx.taskSeries.update({
        where: { id },
        data: {
          ...next,
          every: rule.every,
          unit: rule.unit,
          weekdays: rule.weekdays,
          monthDay: rule.monthDay,
          month: rule.month,
          endsOn: rule.endsOn ? dateOf(rule.endsOn) : null,
          nextDueOn: nextDue ? dateOf(nextDue) : null,
          version: { increment: 1 },
          updatedById: ctx.principal.userId,
          updatedAt: ctx.now,
        },
      });
      await seriesAudit(tx, ctx, row, 'UPDATE', changes);
    }
    return detailOf((await loadSeries(tx, id)) as SeriesRow, true);
  });
}

/** RC-4: no more occurrences; those made stay. */
export async function endSeries(ctx: AuthContext, id: string, version: number): Promise<SeriesDetail> {
  return withScope(scopeOf(ctx), async (tx) => {
    const row = await forChange(tx, ctx, id, version);
    await tx.taskSeries.update({
      where: { id },
      data: { active: false, nextDueOn: null, version: { increment: 1 }, updatedById: ctx.principal.userId, updatedAt: ctx.now },
    });
    await seriesAudit(tx, ctx, row, 'STATUS_CHANGE', [{ field: 'active', old: true, new: false }]);
    return detailOf((await loadSeries(tx, id)) as SeriesRow, true);
  });
}

/**
 * RC-2: the hourly job `tasks.recurring`. Each series whose next occurrence falls within the lead days
 * is handled in a transaction of its own, holding the series row: a second run at the same moment
 * waits and then finds nothing to make. The responsible person's rights are judged as for "New task"
 * (K-2); someone who lost them gets no occurrence, and the series waits (logged).
 */
export async function runRecurringTasks(
  now: Date = new Date(),
): Promise<{ series: number; made: number; waiting: number; failed: number }> {
  const scope = systemScope('tasks: recurring occurrences');
  const due = await withScope(scope, async (tx) => {
    const horizon = await horizonOf(tx, now);
    return tx.taskSeries.findMany({
      where: { active: true, nextDueOn: { not: null, lte: dateOf(horizon) } },
      select: { id: true, assigneeUserId: true, reviewerUserId: true },
      orderBy: { nextDueOn: 'asc' },
      take: 500,
    });
  });
  const today = berlinDate(now);
  let made = 0;
  let waiting = 0;
  let failed = 0;
  for (const entry of due) {
    try {
      // K-2: read before the transaction (see `grantsOfAccount`).
      const grants = await grantsFor(entry, now);
      made += await withScope(scope, async (tx) => {
        await tx.$queryRaw`SELECT id FROM task_series WHERE id = ${entry.id}::uuid FOR UPDATE`;
        const series = await tx.taskSeries.findUnique({ where: { id: entry.id } });
        const horizon = await horizonOf(tx, now);
        if (!series || !series.active || !series.nextDueOn || (dayOf(series.nextDueOn) ?? '') > horizon) return 0;
        // RC-8 (review 04, F-19): what "New task" asks is asked here too. The responsible person and the
        // reviewer can work tasks in the hotel, and the template is still in use. Otherwise the series waits.
        const reason = await whyWaiting(tx, series, { ...grants, people: entry }, now);
        if (reason) {
          await notifyOnce(tx, {
            event: 'tasks.series.waiting',
            recordType: 'TaskSeries',
            recordId: series.id,
            unitId: series.unitId,
            recipients: { holders: { right: MANAGE, unitId: series.unitId } },
            actorUserId: null,
            params: { title: series.title, reason, href: '/tasks?scope=all' },
            dedupeKey: `tasks.series.waiting:${series.id}:${dayOf(series.nextDueOn)}:${reason}`,
          });
          return -1;
        }
        const ids = await makeOccurrences(
          tx,
          { actor: SYSTEM_ACTOR, userId: null, displayName: SYSTEM_ACTOR.label },
          series,
          horizon,
          false,
          today,
        );
        return ids.length;
      }).then((count) => {
        if (count >= 0) return count;
        waiting += 1;
        logger.warn({ seriesId: entry.id }, 'recurring task: the series waits; no occurrence made');
        return 0;
      });
    } catch (error) {
      // One series that fails does not stop the others: it is kept as an error and tried again next hour.
      failed += 1;
      logger.error({ seriesId: entry.id, err: error }, 'recurring task: a series failed');
      await captureError({ source: 'JOB', route: 'tasks.recurring', error, unitId: null });
    }
  }
  return { series: due.length, made, waiting, failed };
}

/** RC-8: why a series cannot make its next task right now, or null. */
async function whyWaiting(
  tx: Tx,
  series: Series,
  read: {
    assignee: EffectiveGrants | null;
    reviewer: EffectiveGrants | null;
    people: { assigneeUserId: string; reviewerUserId: string | null };
  },
  now: Date,
): Promise<'assignee' | 'reviewer' | 'template' | null> {
  const fits = async (userId: string, grants: EffectiveGrants | null, field: string) =>
    assertAssignable(tx, series.unitId, userId, grants, now, field).then(
      () => true,
      (error: unknown) => {
        if (error instanceof AppError && error.code === 'ASSIGNEE_NOT_IN_HOTEL') return false;
        throw error;
      },
    );
  // The people may have been changed since their rights were read: then the rights count as unknown.
  if (!(await fits(series.assigneeUserId, series.assigneeUserId === read.people.assigneeUserId ? read.assignee : null, 'assigneeUserId')))
    return 'assignee';
  if (
    series.reviewRequired &&
    series.reviewerUserId &&
    !(await fits(series.reviewerUserId, series.reviewerUserId === read.people.reviewerUserId ? read.reviewer : null, 'reviewerUserId'))
  )
    return 'reviewer';
  if (series.templateId && !(await tx.template.findFirst({ where: { id: series.templateId, active: true }, select: { id: true } })))
    return 'template';
  return null;
}
