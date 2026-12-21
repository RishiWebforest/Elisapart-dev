// Reminders (slice 2b, rules RM-1 to RM-3; PLAT-20, PLAT-21, OPS-06). A reminder is a row in a series
// made when its record is made or its date changes: the old future rows are superseded and a new
// generation is written; a moment already past is never made; a moment inside the quiet period moves
// to its end. The minute tick fires the rows that are due: it asks the record's module whether the
// reminder is still relevant, then notifies (the fan-out checks who may see the record) or skips.
//
// A module plans its own series (tasks: `modules/tasks/task-reminders.ts`) and answers for its record
// type in `sourceFor` below.
import { Prisma } from '../../generated/prisma/client';
import { systemScope, withScope, type Tx } from '../../db/scope';
import { newId } from '../ids';
import { captureError } from '../error-log/capture';
import { logger } from '../logger';
import type { RecordType } from '../registry/record-types';
import { deliveryRules } from './delivery.service';
import { notify, type Recipients } from './notify';
import { inQuietPeriod, quietPeriodEnd } from './schedule';

export interface ReminderStep {
  /** e.g. `due`, `overdue`; one row per purpose and position in a generation. */
  purpose: string;
  position: number;
  fireAt: Date;
}

export interface ReminderSeries {
  unitId: string;
  entityType: RecordType;
  entityId: string;
  /** The template the steps come from (`task`, `standard`). */
  template: string;
  /** The moment the series is about (a due date). */
  anchorAt: Date;
  recipientUserId: string;
  steps: ReminderStep[];
}

/** Supersedes the series of a record and writes the new one (RM-1). Returns how many rows were made. */
export async function scheduleReminders(tx: Tx, series: ReminderSeries, now: Date): Promise<number> {
  const where = { entityType: series.entityType, entityId: series.entityId };
  await tx.reminder.updateMany({ where: { ...where, state: 'SCHEDULED' }, data: { state: 'SUPERSEDED' } });
  const last = await tx.reminder.aggregate({ where, _max: { generation: true } });
  const generation = (last._max.generation ?? 0) + 1;
  const { quiet } = await deliveryRules(tx, now);
  const rows: Prisma.ReminderCreateManyInput[] = [];
  for (const step of series.steps) {
    // RM-2: a reminder that falls into the quiet period waits until it ends.
    const fireAt = inQuietPeriod(step.fireAt, quiet) ? quietPeriodEnd(step.fireAt, quiet) : step.fireAt;
    // RM-1: a time already past is never made.
    if (fireAt.getTime() <= now.getTime()) continue;
    rows.push({
      id: newId(),
      unitId: series.unitId,
      entityType: series.entityType,
      entityId: series.entityId,
      template: series.template,
      purpose: step.purpose,
      position: step.position,
      anchorAt: series.anchorAt,
      fireAt,
      recipientUserId: series.recipientUserId,
      generation,
    });
  }
  if (rows.length > 0) await tx.reminder.createMany({ data: rows });
  return rows.length;
}

/**
 * One reminder about one moment of a record, planned once (build step 6, part 2: the clock reminders). Unlike a
 * series, it supersedes nothing: a record may carry several (a shift's missing start and its missing end), and a
 * reminder about a moment that changed is skipped when it fires (its module answers). Planned again for the same
 * purpose and moment it does nothing; a moment already past fires at the next tick; inside the quiet period it
 * waits for its end (RM-2). Returns whether a row was made.
 */
export async function planReminderOnce(
  tx: Tx,
  reminder: Omit<ReminderSeries, 'steps'> & { purpose: string; fireAt: Date },
  now: Date,
): Promise<boolean> {
  const where = { entityType: reminder.entityType, entityId: reminder.entityId };
  if (await tx.reminder.findFirst({ where: { ...where, purpose: reminder.purpose, anchorAt: reminder.anchorAt }, select: { id: true } }))
    return false;
  const last = await tx.reminder.aggregate({ where, _max: { generation: true } });
  const { quiet } = await deliveryRules(tx, now);
  const due = reminder.fireAt.getTime() < now.getTime() ? now : reminder.fireAt;
  await tx.reminder.create({
    data: {
      id: newId(),
      unitId: reminder.unitId,
      entityType: reminder.entityType,
      entityId: reminder.entityId,
      template: reminder.template,
      purpose: reminder.purpose,
      position: 1,
      anchorAt: reminder.anchorAt,
      fireAt: inQuietPeriod(due, quiet) ? quietPeriodEnd(due, quiet) : due,
      recipientUserId: reminder.recipientUserId,
      generation: (last._max.generation ?? 0) + 1,
    },
  });
  return true;
}

/** The record is finished (done, cancelled): its planned reminders will not come. */
export async function cancelReminders(tx: Tx, entityType: RecordType, entityId: string, reason: string): Promise<number> {
  const done = await tx.reminder.updateMany({
    where: { entityType, entityId, state: 'SCHEDULED' },
    data: { state: 'CANCELLED', cancelReason: reason },
  });
  return done.count;
}

export interface DueReminder {
  id: string;
  unitId: string;
  entityType: string;
  entityId: string;
  purpose: string;
  anchorAt: Date;
  recipientUserId: string;
}

/** What a module answers for one of its reminders: send this event with these values, or skip and why. */
export type ReminderAnswer =
  | {
      event: string;
      params: Record<string, string | number | null>;
      /** Review 05, F-20: who gets it instead of the row's recipient (e.g. who manages a personnel file). */
      recipients?: Recipients;
      /** And who gets it besides them, with their own values when they differ (a link to another page). */
      also?: Recipients;
      alsoParams?: Record<string, string | number | null>;
    }
  | { skip: string };

export interface ReminderSource {
  check(tx: Tx, reminder: DueReminder, now: Date): Promise<ReminderAnswer>;
}

/** The module that answers for a record type. Imported when needed: the modules plan reminders, this file reads them. */
async function sourceFor(entityType: string): Promise<ReminderSource | null> {
  if (entityType === 'Task') return (await import('../../modules/tasks/task-reminders')).TASK_REMINDERS;
  if (entityType === 'File') return (await import('../files/file-reminders')).FILE_REMINDERS;
  if (entityType === 'Acknowledgment') return (await import('../acknowledgments/acknowledgments.service')).ACKNOWLEDGMENT_REMINDERS;
  if (entityType === 'ShiftChange') return (await import('../../modules/roster/confirmation.service')).SHIFT_CHANGE_REMINDERS;
  if (entityType === 'Shift') return (await import('../../modules/time/reminders')).TIME_CLOCK_REMINDERS;
  return null;
}

/**
 * Review 10 F-03: whether a reminder that already fired still applies now, asked by the sender right before a push of
 * it goes out (events with `askAgainBeforeSending`). The reminder's id is in its message's key (`reminder:<id>`).
 * Answers the reason to skip, or null when it still applies (or the reminder cannot be found: it is sent as checked).
 */
export async function reminderStillApplies(dedupeKey: string | null, now: Date): Promise<string | null> {
  const id = /^reminder:([0-9a-f-]{36})$/.exec(dedupeKey ?? '')?.[1];
  if (!id) return null;
  return withScope(systemScope('notifications: reminder asked again'), async (tx) => {
    const reminder = await tx.reminder.findUnique({
      where: { id },
      select: { id: true, unitId: true, entityType: true, entityId: true, purpose: true, anchorAt: true, recipientUserId: true },
    });
    const source = reminder ? await sourceFor(reminder.entityType) : null;
    if (!reminder || !source) return null;
    const answer = await source.check(tx, reminder, now);
    return 'skip' in answer ? answer.skip : null;
  });
}

const BATCH = 200;

/**
 * Fires one reminder in a transaction of its own. Null when another run took it meanwhile.
 */
async function fireOne(id: string, now: Date): Promise<'sent' | 'skipped' | null> {
  return withScope(systemScope('reminders: fire'), async (tx) => {
    // Locked, and looked at again: another run may have taken it meanwhile.
    const [reminder] = await tx.$queryRaw<DueReminder[]>`
      SELECT id, unit_id AS "unitId", entity_type AS "entityType", entity_id AS "entityId", purpose,
             anchor_at AS "anchorAt", recipient_user_id AS "recipientUserId"
        FROM reminders
       WHERE id = ${id}::uuid AND state = 'SCHEDULED' AND fire_at <= ${now}
         FOR UPDATE SKIP LOCKED`;
    if (!reminder) return null;
    const source = await sourceFor(reminder.entityType);
    const answer: ReminderAnswer = source ? await source.check(tx, reminder, now) : { skip: 'no module answers for this record' };
    if ('skip' in answer) {
      await tx.reminder.update({ where: { id: reminder.id }, data: { state: 'SKIPPED', cancelReason: answer.skip } });
      return 'skipped';
    }
    await notify(tx, {
      event: answer.event,
      recordType: reminder.entityType as RecordType,
      recordId: reminder.entityId,
      unitId: reminder.unitId,
      recipients: answer.recipients ?? { users: [reminder.recipientUserId] },
      actorUserId: null,
      params: answer.params,
      dedupeKey: `reminder:${reminder.id}`,
      reminderId: reminder.id,
    });
    if (answer.also)
      await notify(tx, {
        event: answer.event,
        recordType: reminder.entityType as RecordType,
        recordId: reminder.entityId,
        unitId: reminder.unitId,
        recipients: answer.also,
        actorUserId: null,
        params: answer.alsoParams ?? answer.params,
        dedupeKey: `reminder:${reminder.id}:also`,
      });
    await tx.reminder.update({ where: { id: reminder.id }, data: { state: 'SENT', sentAt: now } });
    return 'sent';
  });
}

/**
 * Fires the reminders whose time has come (the minute tick). Safe to run twice at once.
 *
 * NT-11 (review 04, F-06): each reminder in a transaction of its own, so one that fails (its record cannot
 * be read, its message cannot be written) does not take the others of its minute with it. It is tried a
 * second time at once (a failure of the moment passes); if that fails too it is marked "skipped" with the
 * reason and kept as an error on System status. It is not first in line again a minute later. When the
 * database itself is away, the mark cannot be written either: the reminder stays and the next minute
 * meets it again.
 */
export async function fireDueReminders(
  options: {
    now?: Date;
    /** Review 05, F-41: only the reminders of these records (a test fires its own, not the whole database's). */
    only?: { entityType: string; entityId: string | readonly string[] };
  } = {},
): Promise<{ sent: number; skipped: number; failed: number }> {
  const now = options.now ?? new Date();
  let sent = 0;
  let skipped = 0;
  let failed = 0;
  const tried = new Set<string>();
  for (;;) {
    const due = await withScope(
      systemScope('reminders: fire'),
      (tx) =>
        tx.$queryRaw<Array<{ id: string }>>`
        SELECT id FROM reminders WHERE state = 'SCHEDULED' AND fire_at <= ${now}
           ${options.only ? Prisma.sql`AND entity_type = ${options.only.entityType} AND entity_id = ANY(${[options.only.entityId].flat()}::uuid[])` : Prisma.empty}
         ORDER BY fire_at, id LIMIT ${BATCH}`,
    );
    const fresh = due.filter((row) => !tried.has(row.id));
    for (const { id } of fresh) {
      tried.add(id);
      let outcome: 'sent' | 'skipped' | null = null;
      let failure: unknown = null;
      for (let attempt = 1; attempt <= 2; attempt += 1) {
        try {
          outcome = await fireOne(id, now);
          failure = null;
          break;
        } catch (error) {
          failure = error;
        }
      }
      if (failure === null) {
        if (outcome === 'sent') sent += 1;
        else if (outcome === 'skipped') skipped += 1;
        continue;
      }
      failed += 1;
      logger.error({ reminderId: id, err: failure }, 'reminder: could not be fired');
      await captureError({ source: 'JOB', route: 'notifications.tick:reminders', error: failure });
      const message = (failure instanceof Error ? failure.message : String(failure)).replace(/\s+/g, ' ').trim().slice(-300);
      await withScope(systemScope('reminders: fire'), (tx) =>
        tx.reminder.updateMany({ where: { id, state: 'SCHEDULED' }, data: { state: 'SKIPPED', cancelReason: `failed: ${message}` } }),
      ).catch((error: unknown) => logger.error({ reminderId: id, err: error }, 'reminder: its failure could not be marked'));
    }
    if (due.length < BATCH || fresh.length === 0) break;
  }
  if (sent + skipped + failed > 0) logger.debug({ sent, skipped, failed }, 'reminders fired');
  return { sent, skipped, failed };
}
