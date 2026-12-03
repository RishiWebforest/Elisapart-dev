// Review 08, F-01 (decision 2 of the review, decision 3 of the fix plan): a leaver's future draft shifts are removed
// when the exit is set, at "deactivate now", at the job's deactivation and when an assignment ends. Across hotels the
// removal runs through the scope switch that `hr/shared.ts` `assignmentSpan` uses for its one read across hotels, for
// that one person's shifts only. "Works in this hotel on that day" and the people lock: `presence.ts`.
import type { Tx } from '../../db/scope';
import { writeAudit } from '../../platform/audit/audit.service';
import { berlinDate, dateOnly, dayOf } from '../../platform/dates';
import { summaryOf, touchWeek } from './week.service';

const DAY = 86_400_000;
const addDays = (day: string, days: number) => new Date(Date.parse(`${day}T00:00:00Z`) + days * DAY).toISOString().slice(0, 10);

/** Runs `fn` with the transaction switched to system scope, and switches it back (as `assignmentSpan`). */
async function acrossHotels<T>(tx: Tx, fn: () => Promise<T>): Promise<T> {
  const [before] = await tx.$queryRaw<{ scope: string; unit_ids: string; group_level: string }[]>`
    SELECT current_setting('app.scope') AS scope, current_setting('app.unit_ids') AS unit_ids, current_setting('app.group_level') AS group_level`;
  if (!before) throw new Error('the transaction has no scope');
  await tx.$executeRaw`SELECT set_config('app.scope', 'system', true)`;
  const result = await fn();
  await tx.$executeRaw`SELECT set_config('app.scope', ${before.scope}, true), set_config('app.unit_ids', ${before.unit_ids}, true), set_config('app.group_level', ${before.group_level}, true)`;
  return result;
}

export type LeaveReason = 'exit' | 'deactivated' | 'assignment ended';

/**
 * F-01 (decision 2): removes one person's draft shifts from a day on (never before today: past days keep what was
 * published, R-6). With `unitId`, in that hotel and the caller's scope (an assignment ended there); without it, in
 * every hotel through the scope switch (plan decision 3). Each week touched shows as changed and gets one history
 * line per shift ("removed: …"). A published shift removed this way goes out as removed with the next
 * publication. The caller holds the person's lock. Answers how many were removed.
 */
export async function releaseShiftsOf(
  tx: Tx,
  employeeId: string,
  input: { from: string; unitId?: string; reason: LeaveReason; actor: Parameters<typeof writeAudit>[1]; now: Date },
): Promise<number> {
  const today = berlinDate(input.now);
  const from = input.from > today ? input.from : today;
  const run = async () => {
    const shifts = await tx.shift.findMany({
      where: { employeeId, shiftDate: { gte: dateOnly(from) }, ...(input.unitId ? { unitId: input.unitId } : {}) },
      orderBy: [{ shiftDate: 'asc' }, { id: 'asc' }],
      select: {
        id: true,
        unitId: true,
        rosterWeekId: true,
        employeeId: true,
        shiftDate: true,
        startTime: true,
        endTime: true,
        endsNextDay: true,
        shiftModelName: true,
        isHomeOffice: true,
      },
    });
    if (shifts.length === 0) return 0;
    const weekIds = [...new Set(shifts.map((s) => s.rosterWeekId))].sort();
    for (const weekId of weekIds) await tx.$queryRaw`SELECT 1 AS locked FROM roster_weeks WHERE id = ${weekId}::uuid FOR UPDATE`;
    let removed = 0;
    for (const weekId of weekIds) {
      const week = await tx.rosterWeek.findUniqueOrThrow({
        where: { id: weekId },
        select: { id: true, unitId: true, latestVersionNo: true },
      });
      // Looked at again under the week's lock: a shift removed meanwhile is not counted twice.
      const rows = await tx.shift.findMany({
        where: { rosterWeekId: weekId, id: { in: shifts.filter((s) => s.rosterWeekId === weekId).map((s) => s.id) } },
        orderBy: [{ shiftDate: 'asc' }, { id: 'asc' }],
        select: {
          id: true,
          employeeId: true,
          shiftDate: true,
          startTime: true,
          endTime: true,
          endsNextDay: true,
          shiftModelName: true,
          isHomeOffice: true,
        },
      });
      if (rows.length === 0) continue;
      const changes: { field: string; old: unknown; new: unknown }[] = [];
      for (const row of rows) {
        changes.push({ field: 'shift', old: await summaryOf(tx, { ...row, shiftDate: dayOf(row.shiftDate) }), new: null });
        await tx.shift.delete({ where: { id: row.id } });
      }
      await touchWeek(tx, week);
      await writeAudit(tx, input.actor, {
        unitId: week.unitId,
        module: 'roster',
        entityType: 'RosterWeek',
        entityId: week.id,
        action: 'DELETE',
        changes,
        reason: input.reason === 'exit' ? 'Austritt' : input.reason === 'deactivated' ? 'Deaktiviert' : 'Zuordnung beendet',
      });
      removed += rows.length;
    }
    return removed;
  };
  return input.unitId ? run() : acrossHotels(tx, run);
}

/**
 * The offboarding check "future shifts" (F-01): the person's shifts after the exit day (from today without an exit),
 * in every hotel: draft shifts, and published shifts of a week's latest version that no draft carries any more
 * (gone from the draft, still shown to colleagues until the next publication). A number only, through the scope
 * switch, as `assignmentSpan` hands out a count.
 */
export async function futureShiftCount(tx: Tx, employeeId: string, exitDate: string | null, now: Date): Promise<number> {
  const today = berlinDate(now);
  const after = exitDate ? addDays(exitDate, 1) : today;
  const from = after > today ? after : today;
  return acrossHotels(tx, async () => {
    const [row] = await tx.$queryRaw<{ n: number }[]>`
      SELECT ((SELECT count(*) FROM shifts WHERE employee_id = ${employeeId}::uuid AND shift_date >= ${from}::date)
            + (SELECT count(*) FROM published_shifts ps
                 JOIN roster_versions v ON v.id = ps.roster_version_id
                 JOIN roster_weeks w ON w.id = v.roster_week_id AND w.latest_version_no = v.version_no
                WHERE ps.employee_id = ${employeeId}::uuid AND ps.shift_date >= ${from}::date
                  AND NOT EXISTS (SELECT 1 FROM shifts s WHERE s.roster_week_id = w.id AND s.shift_key = ps.shift_key)))::int AS n`;
    return row?.n ?? 0;
  });
}
