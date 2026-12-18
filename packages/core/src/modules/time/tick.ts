// Build step 6, part 2 (docs/plans/time-clock-part2.md, T-16, T-17, T-32; part 3: T-34): the job `time.tick`, every
// minute. Its four parts run each by itself, as `hr.tick`'s do: a part that fails is logged and kept as an error; the others
// still run. Each person or reminder is handled in a transaction of its own, in the system scope.
import { Prisma } from '../../generated/prisma/client';
import { systemScope, withScope, type Tx } from '../../db/scope';
import { berlinTime, dayOf } from '../../platform/dates';
import { captureError } from '../../platform/error-log/capture';
import { logger } from '../../platform/logger';
import { notify } from '../../platform/notifications/notify';
import { TIME_CLOCK_SETTINGS } from '../../platform/settings/catalogue';
import { getSetting } from '../../platform/settings/settings.service';
import { lockEmployee } from '../hr/shared';
import { closeStaleSession, openSession } from './clock.service';
import { openAutomaticCorrections } from './automatic';
import { openSessionsIn } from './live.service';
import { planClockReminders, timeHotels } from './reminders';
import { versionRow } from './records';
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

interface CloseLimits {
  now: number;
  maxOpenMs: number;
  afterEndMs: number;
}

async function closeLimits(tx: Tx, unitId: string, now: Date): Promise<CloseLimits> {
  const at = { unitId, at: now };
  return {
    now: now.getTime(),
    maxOpenMs: (await getSetting(tx, TIME_CLOCK_SETTINGS.maxOpenHours, at)) * 3_600_000,
    afterEndMs:
      ((await getSetting(tx, TIME_CLOCK_SETTINGS.missingEndMinutes, at)) +
        (await getSetting(tx, TIME_CLOCK_SETTINGS.closeGraceMinutes, at))) *
      60_000,
  };
}

/**
 * When a forgotten session is closed, or null while it is not due (review 10 F-10, decision 6, D-2): a session with a
 * planned end once that end plus the missing-end reminder and the grace has passed, at the planned end; one without
 * at its start plus `maxOpenHours`, at that moment. Never before its last press.
 */
function closeAt(session: { startAt: Date; plannedEndAt: Date | null }, limits: CloseLimits, lastPress: number | null): Date | null {
  const end = session.plannedEndAt?.getTime() ?? null;
  const dueFrom = end !== null ? end + limits.afterEndMs : session.startAt.getTime() + limits.maxOpenMs;
  if (limits.now <= dueFrom) return null;
  const at = end ?? session.startAt.getTime() + limits.maxOpenMs;
  return new Date(Math.max(lastPress ?? at, at));
}

/**
 * T-17 (decision 6): a forgotten session is closed by the portal (X-21: through `clock`'s write path) at its planned end
 * as last published, or at its start plus the limit without a shift, never before its last press; an open pause closes
 * with it; an open status ends. The person is told. Wherever the reception phone works (any stage but OFF): it
 * unblocks the next clock-in. Review 10 F-09 (D-3): in a hotel whose time module is switched off every open session is
 * closed, at the moment it was switched off (never before its last press). Review 10 F-11: a person whose closing fails
 * is logged with the person and hotel, and the others are still closed.
 */
export async function closeStaleSessions(now: Date, only?: readonly string[]): Promise<{ sessionsClosed: number }> {
  const stale = await withScope(systemScope('time: stale sessions'), async (tx) => {
    const found: { unitId: string; employeeId: string; recordKey: string }[] = [];
    for (const unitId of await timeHotels(tx, ['PRODUCTION', 'PILOT', 'TEST', 'OFF'], only)) {
      const off = await switchedOffSince(tx, unitId);
      const limits = await closeLimits(tx, unitId, now);
      for (const session of await openSessionsIn(tx, [unitId], now))
        if (off || closeAt(session, limits, null) !== null)
          found.push({ unitId, employeeId: session.employeeId, recordKey: session.recordKey });
    }
    return found;
  });
  let closed = 0;
  for (const candidate of stale) {
    try {
      if (await closeOne(candidate, now)) closed += 1;
    } catch (error) {
      logger.error(
        { job: 'time.tick', step: 'staleSessions', unitId: candidate.unitId, employeeId: candidate.employeeId, err: error },
        'time: a session could not be closed',
      );
      await captureError({ source: 'JOB', route: 'time.tick:staleSessions', error });
    }
  }
  return { sessionsClosed: closed };
}

/** When the hotel's time module was switched off, or null while it is on. */
async function switchedOffSince(tx: Tx, unitId: string): Promise<Date | null> {
  const row = await tx.unitModule.findFirst({ where: { unitId, module: 'time' }, select: { stage: true, stageSince: true } });
  return row?.stage === 'OFF' ? row.stageSince : null;
}

/** One person's session, in a transaction of its own: the person's lock, then the session read again and still due. */
async function closeOne(candidate: { unitId: string; employeeId: string; recordKey: string }, now: Date): Promise<boolean> {
  return withScope(systemScope('time: stale sessions'), async (tx) => {
    await lockEmployee(tx, candidate.employeeId);
    // Looked at again under the person's lock: a press at the same moment may have ended it.
    const open = await openSession(tx, candidate.unitId, candidate.employeeId);
    if (open?.recordKey !== candidate.recordKey) return false;
    const lastPress = Math.max(
      open.startAt.getTime(),
      ...open.pauses.flatMap((p) => [p.startAt.getTime(), ...(p.endAt ? [p.endAt.getTime()] : [])]),
    );
    const off = await switchedOffSince(tx, open.unitId);
    let at: Date | null;
    if (off) at = new Date(Math.max(off.getTime(), lastPress));
    else {
      const shift = open.shiftKey ? await publishedShiftByKey(tx, open.unitId, open.shiftKey) : null;
      at = closeAt(
        { startAt: open.startAt, plannedEndAt: shift?.endAt ?? open.plannedEndAt },
        await closeLimits(tx, open.unitId, now),
        lastPress,
      );
    }
    if (at === null) return false;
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
}

/**
 * Review 10 F-09 (D-3): right after the time module of a hotel is switched off, its open sessions are closed. Called by
 * the stage change after its transaction; should it fail, the minute job closes them on its next run.
 */
export async function closeSessionsOfSwitchedOff(unitId: string, now: Date): Promise<void> {
  try {
    await closeStaleSessions(now, [unitId]);
  } catch (error) {
    logger.error({ job: 'time.tick', step: 'switchedOff', unitId, err: error }, 'time: closing after the switch-off failed');
    await captureError({ source: 'JOB', route: 'time.tick:switchedOff', error });
  }
}

/**
 * T-34: opens the automatic corrections still missing: records marked (a forgotten pause, the portal's close, a late
 * clock-out) before part 3, or while the hotel's time module was off. Only where the module is on. Each record in a
 * transaction of its own (the person's lock, the current version read again); one that fails is logged and the others
 * go on.
 */
export async function openMissedCorrections(now: Date, only?: readonly string[]): Promise<{ correctionsOpened: number }> {
  const candidates = await withScope(systemScope('time: missed corrections'), async (tx) => {
    const hotels = await timeHotels(tx, ['PRODUCTION', 'PILOT', 'TEST'], only);
    if (hotels.length === 0) return [];
    // The rule of `openAutomaticCorrections`, as a query: a mark without a request about its entry.
    // Only marked rows are looked at; each must be its record's current version and not removed.
    return tx.$queryRaw<{ unitId: string; employeeId: string; recordKey: string }[]>`
      SELECT r.unit_id AS "unitId", r.employee_id AS "employeeId", r.record_key AS "recordKey"
        FROM time_records r
       WHERE r.unit_id = ANY(${hotels}::uuid[])
         AND r.version_reason <> 'VOIDED'
         AND NOT EXISTS (SELECT 1 FROM time_records n WHERE n.record_key = r.record_key AND n.version_no > r.version_no)
         AND (
           (r.end_at IS NOT NULL AND r.auto_closed IN ('STALE_SESSION', 'LATE_CLOCK_OUT')
             AND NOT EXISTS (SELECT 1 FROM correction_requests c WHERE c.record_key = r.record_key AND c.pause_key IS NULL
               AND (c.target IN ('WORK_END', 'RECORD', 'REMOVE_RECORD')
                 OR c.origin IN ('SYSTEM_STALE_SESSION', 'SYSTEM_LATE_CLOCK_OUT'))))
           OR EXISTS (SELECT 1 FROM time_record_pauses p WHERE p.time_record_id = r.id AND p.auto_closed = 'FORGOTTEN_PAUSE'
             AND p.end_at IS NOT NULL
             AND NOT EXISTS (SELECT 1 FROM correction_requests c WHERE c.record_key = r.record_key
               AND (c.target IN ('RECORD', 'REMOVE_RECORD') OR c.pause_key = p.pause_key)))
         )
       ORDER BY r.unit_id, r.start_at`;
  });
  let opened = 0;
  for (const candidate of candidates) {
    try {
      opened += await withScope(systemScope('time: missed corrections'), async (tx) => {
        await lockEmployee(tx, candidate.employeeId);
        const current = await tx.$queryRaw<{ id: string }[]>`
          SELECT id FROM time_record_current WHERE record_key = ${candidate.recordKey}::uuid`;
        if (!current[0]) return 0;
        return openAutomaticCorrections(tx, await versionRow(tx, current[0].id), now);
      });
    } catch (error) {
      logger.error(
        { job: 'time.tick', step: 'corrections', unitId: candidate.unitId, employeeId: candidate.employeeId, err: error },
        'time: an automatic correction could not be opened',
      );
      await captureError({ source: 'JOB', route: 'time.tick:corrections', error });
    }
  }
  return { correctionsOpened: opened };
}

const PARTS: Record<string, Part> = {
  statuses: endRanOutStatuses,
  staleSessions: closeStaleSessions,
  corrections: openMissedCorrections,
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
