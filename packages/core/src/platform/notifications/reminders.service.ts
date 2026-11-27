// Reminders (slice 2b, rules RM-1 to RM-3; PLAT-20, PLAT-21, OPS-06). A reminder is a row in a series
// made when its record is made or its date changes: the old future rows are superseded and a new
// generation is written; a moment already past is never made; a moment inside the quiet period moves
// to its end. The minute tick fires the rows that are due: it asks the record's module whether the
// reminder is still relevant, then notifies (the fan-out checks who may see the record) or skips.
//
// A module plans its own series (tasks: `modules/tasks/task-reminders.ts`) and answers for its record
// type in `sourceFor` below.
import type { Prisma } from '../../generated/prisma/client';
import { systemScope, withScope, type Tx } from '../../db/scope';
import { newId } from '../ids';
import { logger } from '../logger';
import type { RecordType } from '../registry/record-types';
import { deliveryRules } from './delivery.service';
import { notify } from './notify';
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
export type ReminderAnswer = { event: string; params: Record<string, string | number | null> } | { skip: string };

export interface ReminderSource {
  check(tx: Tx, reminder: DueReminder, now: Date): Promise<ReminderAnswer>;
}

/** The module that answers for a record type. Imported when needed: the modules plan reminders, this file reads them. */
async function sourceFor(entityType: string): Promise<ReminderSource | null> {
  if (entityType === 'Task') return (await import('../../modules/tasks/task-reminders')).TASK_REMINDERS;
  if (entityType === 'File') return (await import('../files/file-reminders')).FILE_REMINDERS;
  if (entityType === 'Acknowledgment') return (await import('../acknowledgments/acknowledgments.service')).ACKNOWLEDGMENT_REMINDERS;
  return null;
}

const BATCH = 200;

/** Fires the reminders whose time has come (the minute tick). Safe to run twice at once. */
export async function fireDueReminders(options: { now?: Date } = {}): Promise<{ sent: number; skipped: number }> {
  const now = options.now ?? new Date();
  let sent = 0;
  let skipped = 0;
  for (;;) {
    const claimed = await withScope(systemScope('reminders: fire'), async (tx) => {
      const rows = await tx.$queryRaw<DueReminder[]>`
        SELECT id, unit_id AS "unitId", entity_type AS "entityType", entity_id AS "entityId", purpose,
               anchor_at AS "anchorAt", recipient_user_id AS "recipientUserId"
          FROM reminders
         WHERE state = 'SCHEDULED' AND fire_at <= ${now}
         ORDER BY fire_at, id
         LIMIT ${BATCH}
           FOR UPDATE SKIP LOCKED`;
      for (const reminder of rows) {
        const source = await sourceFor(reminder.entityType);
        const answer: ReminderAnswer = source ? await source.check(tx, reminder, now) : { skip: 'no module answers for this record' };
        if ('skip' in answer) {
          await tx.reminder.update({ where: { id: reminder.id }, data: { state: 'SKIPPED', cancelReason: answer.skip } });
          skipped += 1;
          continue;
        }
        await notify(tx, {
          event: answer.event,
          recordType: reminder.entityType as RecordType,
          recordId: reminder.entityId,
          unitId: reminder.unitId,
          recipients: { users: [reminder.recipientUserId] },
          actorUserId: null,
          params: answer.params,
          dedupeKey: `reminder:${reminder.id}`,
          reminderId: reminder.id,
        });
        await tx.reminder.update({ where: { id: reminder.id }, data: { state: 'SENT', sentAt: now } });
        sent += 1;
      }
      return rows.length;
    });
    if (claimed < BATCH) break;
  }
  if (sent + skipped > 0) logger.debug({ sent, skipped }, 'reminders fired');
  return { sent, skipped };
}
