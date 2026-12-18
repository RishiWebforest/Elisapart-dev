// Build step 6, part 2 (docs/plans/time-clock-part2.md, T-16; TIME-25): the clock reminders. The minute job plans one
// reminder per published shift and planned moment ("missing start" 10 minutes after the start without a clock-in,
// "missing end" 30 minutes after the end of a session still open) through the reminder service, which moves one
// inside the quiet period to its end; when it fires, this source asks again whether it still applies.
import { isUniqueViolation } from '../../db/conflicts';
import { systemScope, withScope, type Tx } from '../../db/scope';
import { berlinTime } from '../../platform/dates';
import { captureError } from '../../platform/error-log/capture';
import { logger } from '../../platform/logger';
import { planReminderOnce, type ReminderSource } from '../../platform/notifications/reminders.service';
import { TIME_CLOCK_SETTINGS } from '../../platform/settings/catalogue';
import { getSetting } from '../../platform/settings/settings.service';
import { whoWorks } from '../roster/presence';
import { openSession } from './clock.service';
import { MISSING_END, MISSING_START, openSessionsIn } from './live.service';
import { clockedFor, publishedShiftByKey, publishedShifts } from './shifts';

/** How far back a missing start is still reminded (the job was down, or the quiet period moved it). */
const LOOKBACK_MS = 2 * 60 * 60_000;

/**
 * Row 9 of the plan: reminders go to people for whom the time module is usable in the hotel: Live, or a Pilot they
 * take part in (or open to all). In Test only module managers use it; they are not reminded.
 */
async function usableFor(tx: Tx, unitId: string, userId: string, now: Date): Promise<boolean> {
  const row = await tx.unitModule.findFirst({
    where: { unitId, module: 'time' },
    select: { id: true, stage: true, pilotRestricted: true },
  });
  if (!row) return false;
  if (row.stage === 'PRODUCTION') return true;
  if (row.stage !== 'PILOT') return false;
  if (!row.pilotRestricted) return true;
  return (
    (await tx.unitModuleParticipant.count({
      where: { unitModuleId: row.id, userId, validFrom: { lte: now }, OR: [{ validTo: null }, { validTo: { gt: now } }] },
    })) > 0
  );
}

/** The person's active account, the reminder's recipient. */
async function activeAccountOf(tx: Tx, employeeId: string): Promise<string | null> {
  return (await tx.user.findFirst({ where: { employeeId, status: 'ACTIVE' }, select: { id: true } }))?.id ?? null;
}

/** T-16: when it fires, a clock reminder is skipped unless it still applies. */
export const TIME_CLOCK_REMINDERS: ReminderSource = {
  async check(tx, reminder, now) {
    const shift = await publishedShiftByKey(tx, reminder.unitId, reminder.entityId);
    if (!shift) return { skip: 'the shift is no longer published' };
    const account = await tx.user.findUnique({ where: { id: reminder.recipientUserId }, select: { employeeId: true, status: true } });
    if (account?.employeeId !== shift.employeeId || account.status !== 'ACTIVE') return { skip: 'the person has no active account' };
    if (!(await whoWorks(tx, reminder.unitId, [shift.employeeId], shift.day, shift.day))(shift.employeeId, shift.day))
      return { skip: 'the person does not work in the hotel that day' };
    if (!(await usableFor(tx, reminder.unitId, reminder.recipientUserId, now)))
      return { skip: 'the time module is not in use for the person' };
    if (reminder.purpose === MISSING_START) {
      if (shift.startAt.getTime() !== reminder.anchorAt.getTime()) return { skip: 'the shift was moved' };
      const window = await getSetting(tx, TIME_CLOCK_SETTINGS.matchWindowMinutes, { unitId: reminder.unitId, at: now });
      if (await clockedFor(tx, shift, window, now)) return { skip: 'clocked in' };
      return {
        event: 'time.clock.missing-start',
        params: { time: berlinTime(shift.startAt), where: shift.isHomeOffice ? 'home' : 'reception', href: '/time' },
      };
    }
    if (reminder.purpose === MISSING_END) {
      if (shift.endAt.getTime() !== reminder.anchorAt.getTime()) return { skip: 'the shift was moved' };
      const open = await openSession(tx, reminder.unitId, shift.employeeId);
      if (open?.shiftKey !== shift.shiftKey) return { skip: 'clocked out' };
      return {
        event: 'time.clock.missing-end',
        params: { time: berlinTime(shift.endAt), where: open.isHomeOffice ? 'home' : 'reception', href: '/time' },
      };
    }
    return { skip: 'no such clock reminder' };
  },
};

interface Plan {
  unitId: string;
  shiftKey: string;
  purpose: string;
  anchorAt: Date;
  fireAt: Date;
  recipientUserId: string;
}

/** The hotels whose time module is Live or in Pilot (reminders), or any stage but OFF (the portal's closing). */
export async function timeHotels(
  tx: Tx,
  stages: readonly ('PRODUCTION' | 'PILOT' | 'TEST' | 'OFF')[],
  only?: readonly string[],
): Promise<string[]> {
  const rows = await tx.unitModule.findMany({
    where: { module: 'time', stage: { in: [...stages] }, ...(only ? { unitId: { in: [...only] } } : {}) },
    select: { unitId: true },
    orderBy: { unitId: 'asc' },
  });
  return rows.map((r) => r.unitId);
}

/**
 * T-16: plans the reminders due now. A missing start: a published shift whose start plus `missingStartMinutes` passed
 * within the last two hours, of a person who works there that day, has an active account and has not clocked for it.
 * A missing end: a session still open, matched to a shift still published, whose end plus `missingEndMinutes` passed.
 * Once per shift and planned moment (a moved shift is a new moment). `only`: these hotels (tests).
 */
export async function planClockReminders(now: Date, only?: readonly string[]): Promise<{ remindersPlanned: number }> {
  const plans = await withScope(systemScope('time: clock reminders'), async (tx) => {
    const found: Plan[] = [];
    for (const unitId of await timeHotels(tx, ['PRODUCTION', 'PILOT'], only)) {
      const at = { unitId, at: now };
      const startMinutes = await getSetting(tx, TIME_CLOCK_SETTINGS.missingStartMinutes, at);
      const endMinutes = await getSetting(tx, TIME_CLOCK_SETTINGS.missingEndMinutes, at);
      const window = await getSetting(tx, TIME_CLOCK_SETTINGS.matchWindowMinutes, at);
      const late = now.getTime() - startMinutes * 60_000;
      const starts = await publishedShifts(tx, {
        unitIds: [unitId],
        startsBetween: { from: new Date(late - LOOKBACK_MS), to: new Date(late) },
      });
      for (const shift of starts) {
        if (!(await whoWorks(tx, unitId, [shift.employeeId], shift.day, shift.day))(shift.employeeId, shift.day)) continue;
        if (await clockedFor(tx, shift, window, now)) continue;
        const account = await activeAccountOf(tx, shift.employeeId);
        if (!account) continue;
        found.push({
          unitId,
          shiftKey: shift.shiftKey,
          purpose: MISSING_START,
          anchorAt: shift.startAt,
          fireAt: new Date(shift.startAt.getTime() + startMinutes * 60_000),
          recipientUserId: account,
        });
      }
      const open = (await openSessionsIn(tx, [unitId], now)).filter((s) => s.shiftKey !== null);
      const shifts = await publishedShifts(tx, { unitIds: [unitId], shiftKeys: open.map((s) => s.shiftKey as string) });
      for (const session of open) {
        const shift = shifts.find((s) => s.shiftKey === session.shiftKey);
        if (!shift || now.getTime() < shift.endAt.getTime() + endMinutes * 60_000) continue;
        const account = await activeAccountOf(tx, session.employeeId);
        if (!account) continue;
        found.push({
          unitId,
          shiftKey: shift.shiftKey,
          purpose: MISSING_END,
          anchorAt: shift.endAt,
          fireAt: new Date(shift.endAt.getTime() + endMinutes * 60_000),
          recipientUserId: account,
        });
      }
    }
    return found;
  });
  let planned = 0;
  // One reminder per transaction; two runs at the same moment meet at the reminders' unique rule, and the second
  // makes nothing.
  for (const plan of plans) {
    try {
      const made = await withScope(systemScope('time: clock reminders'), (tx) =>
        planReminderOnce(
          tx,
          {
            unitId: plan.unitId,
            entityType: 'Shift',
            entityId: plan.shiftKey,
            template: 'time-clock',
            anchorAt: plan.anchorAt,
            recipientUserId: plan.recipientUserId,
            purpose: plan.purpose,
            fireAt: plan.fireAt,
          },
          now,
        ),
      );
      if (made) planned += 1;
    } catch (error) {
      if (isUniqueViolation(error)) continue;
      // Review 10 F-11: one reminder that cannot be planned is logged with its person and hotel; the others go on.
      logger.error(
        { job: 'time.tick', step: 'reminders', unitId: plan.unitId, shiftKey: plan.shiftKey, err: error },
        'time: a reminder could not be planned',
      );
      await captureError({ source: 'JOB', route: 'time.tick:reminders', error });
    }
  }
  return { remindersPlanned: planned };
}
