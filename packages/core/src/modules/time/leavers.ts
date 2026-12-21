// Review 10 F-04 (fix plan, part 3): what the time module does when a person is deactivated. Called by `hr`
// `deactivate`, inside its `acrossHotels` (the system scope, for this one person in every hotel), after the person's
// lock. Kept free of the live reads so `hr` does not import them.
import type { Tx } from '../../db/scope';
import { berlinDate } from '../../platform/dates';
import { closeStaleSession, openSession } from './clock.service';
import { publishedShifts } from './shifts';

async function hotelsOf(tx: Tx, employeeId: string): Promise<string[]> {
  // Review 11 F-30: in a fixed order (by id), so two leavers in the same hotels take the hotels' counters in one order.
  const rows = await tx.employeeUnit.findMany({
    where: { employeeId },
    select: { unitId: true },
    distinct: ['unitId'],
    orderBy: { unitId: 'asc' },
  });
  return rows.map((r) => r.unitId);
}

/**
 * Whether the person still has a shift to work, in any hotel: a published shift runs now (its start passed, its
 * planned end not yet), or review 11 F-34 (R-8): one planned on the exit day has not ended yet, so at a deactivation
 * delay of 0 the job waits for the end of the exit day's last shift.
 */
export async function shiftRunningFor(tx: Tx, employeeId: string, now: Date, exitDay?: string): Promise<boolean> {
  const today = berlinDate(now);
  const from = berlinDate(new Date(now.getTime() - 86_400_000));
  const shifts = await publishedShifts(tx, {
    unitIds: await hotelsOf(tx, employeeId),
    employeeIds: [employeeId],
    days: { from: exitDay && exitDay < from ? exitDay : from, to: exitDay && exitDay > today ? exitDay : today },
  });
  return shifts.some((s) => now < s.endAt && (s.startAt <= now || s.day === exitDay));
}

/**
 * The person's open sessions, in every hotel, end at the moment of the deactivation (never before their last press)
 * through the one writer as the portal (X-21; `SYSTEM`, marked `STALE_SESSION`, so part 3 offers a correction); an open
 * pause closes with each and an open status ends (`WORK_END`). Answers how many were closed.
 */
export async function closeSessionsOfLeaver(tx: Tx, employeeId: string, now: Date): Promise<number> {
  let closed = 0;
  for (const unitId of await hotelsOf(tx, employeeId)) {
    const open = await openSession(tx, unitId, employeeId);
    if (!open) continue;
    const lastPress = Math.max(open.startAt.getTime(), ...open.pauses.map((p) => (p.endAt ?? p.startAt).getTime()));
    await closeStaleSession(tx, unitId, employeeId, new Date(Math.max(now.getTime(), lastPress)), now);
    closed += 1;
  }
  return closed;
}
