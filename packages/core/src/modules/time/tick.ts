// Build step 6, part 2 (docs/plans/time-clock-part2.md, T-16, T-17, T-32): the job `time.tick`, every minute. Its
// three parts run each by itself, as `hr.tick`'s do: a part that fails is logged and kept as an error; the others
// still run. Each person or reminder is handled in a transaction of its own, in the system scope.
import { Prisma } from '../../generated/prisma/client';
import { systemScope, withScope } from '../../db/scope';
import { berlinTime, dayOf } from '../../platform/dates';
import { captureError } from '../../platform/error-log/capture';
import { logger } from '../../platform/logger';
import { notify } from '../../platform/notifications/notify';
import { TIME_CLOCK_SETTINGS } from '../../platform/settings/catalogue';
import { getSetting } from '../../platform/settings/settings.service';
import { lockEmployee } from '../hr/shared';
import { closeStaleSession, openSession } from './clock.service';
import { openSessionsIn } from './live.service';
import { planClockReminders, timeHotels } from './reminders';
import { publishedShiftByKey } from './shifts';

/** `only`: the hotels a test works with, so it never acts on another test file's people. */
type Part = (now: Date, only?: readonly string[]) => Promise<object>;

/**
 * T-32: temporary statuses whose end time has passed are written as run out at their end time, so their history is
 * complete (a reader already treats them as ended).
 */
export async function endRanOutStatuses(now: Date, only?: readonly string[]): Promise<{ statusesRanOut: number }> {
  return withScope(systemScope('time: statuses run out'), async (tx) => {
    // Each row ends at its own end time; the trigger lets only the end be written, once.
    const count = await tx.$executeRaw`
      UPDATE presence_status_entries
         SET ended_at = ends_at, end_reason = 'RAN_OUT', version = version + 1, updated_at = ${now}
       WHERE ended_at IS NULL AND ends_at IS NOT NULL AND ends_at <= ${now}
         ${only ? Prisma.sql`AND unit_id = ANY(${[...only]}::uuid[])` : Prisma.empty}`;
    return { statusesRanOut: count };
  });
}

/**
 * T-17 (decision 6): a session open longer than `time.session.maxOpenHours` is closed by the portal (X-21: through
 * `clock`'s write path) at its planned end as last published, or at its start plus the limit without a shift, never
 * before its last press; an open pause closes with it; an open status ends. The person is told. Wherever the
 * reception phone works (any stage but OFF): it unblocks the next clock-in.
 */
export async function closeStaleSessions(now: Date, only?: readonly string[]): Promise<{ sessionsClosed: number }> {
  const stale = await withScope(systemScope('time: stale sessions'), async (tx) => {
    const found: { unitId: string; employeeId: string; recordKey: string; limitHours: number }[] = [];
    for (const unitId of await timeHotels(tx, ['PRODUCTION', 'PILOT', 'TEST'], only)) {
      const limitHours = await getSetting(tx, TIME_CLOCK_SETTINGS.maxOpenHours, { unitId, at: now });
      for (const session of await openSessionsIn(tx, [unitId], now))
        if (now.getTime() - session.startAt.getTime() > limitHours * 3_600_000)
          found.push({ unitId, employeeId: session.employeeId, recordKey: session.recordKey, limitHours });
    }
    return found;
  });
  let closed = 0;
  for (const candidate of stale) {
    const done = await withScope(systemScope('time: stale sessions'), async (tx) => {
      await lockEmployee(tx, candidate.employeeId);
      // Looked at again under the person's lock: a press at the same moment may have ended it.
      const open = await openSession(tx, candidate.unitId, candidate.employeeId);
      if (open?.recordKey !== candidate.recordKey) return false;
      const limitAt = open.startAt.getTime() + candidate.limitHours * 3_600_000;
      if (now.getTime() <= limitAt) return false;
      const shift = open.shiftKey ? await publishedShiftByKey(tx, open.unitId, open.shiftKey) : null;
      const plannedEnd = shift?.endAt ?? open.plannedEndAt;
      const lastPress = Math.max(
        open.startAt.getTime(),
        ...open.pauses.flatMap((p) => [p.startAt.getTime(), ...(p.endAt ? [p.endAt.getTime()] : [])]),
      );
      const at = new Date(Math.max(lastPress, plannedEnd ? Math.min(plannedEnd.getTime(), limitAt) : limitAt));
      await closeStaleSession(tx, open.unitId, open.employeeId, at, now);
      const account = await tx.user.findFirst({ where: { employeeId: open.employeeId, status: 'ACTIVE' }, select: { id: true } });
      if (account)
        await notify(tx, {
          event: 'time.session.auto-closed',
          recordType: 'TimeRecord',
          recordId: open.recordKey,
          unitId: open.unitId,
          recipients: { users: [account.id] },
          actorUserId: null,
          params: { date: dayOf(open.workDate).split('-').reverse().join('.').slice(0, 6), time: berlinTime(at), href: '/time' },
          dedupeKey: `time.auto-closed:${open.recordKey}`,
        });
      return true;
    });
    if (done) closed += 1;
  }
  return { sessionsClosed: closed };
}

const PARTS: Record<string, Part> = {
  statuses: endRanOutStatuses,
  staleSessions: closeStaleSessions,
  reminders: planClockReminders,
};

/** `parts` is for tests (a part that fails on purpose); `only` names the hotels a test works with. */
export async function runTimeTick(
  now: Date = new Date(),
  options: { parts?: Record<string, Part>; only?: readonly string[] } = {},
): Promise<Record<string, unknown>> {
  const summary: Record<string, unknown> = {};
  for (const [name, run] of Object.entries(options.parts ?? PARTS)) {
    try {
      Object.assign(summary, await run(now, options.only));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      logger.error({ job: 'time.tick', step: name, err: error }, 'time: a part of the minute job failed');
      await captureError({ source: 'JOB', route: `time.tick:${name}`, error });
      summary[`${name}Failed`] = message;
    }
  }
  return summary;
}
