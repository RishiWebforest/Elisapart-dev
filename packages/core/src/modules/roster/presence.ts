// Review 08, F-01 (decision 2): "works in this hotel on that day" and the roster's people lock. An assignment in the
// hotel covers the day, the record is not deactivated, and no exit date lies before the day (the exit day itself is
// still a working day). The drawer, a copy, an applied model, the grid, the publication and the confirmations ask
// this (rule X-21). Lock order of the roster: the people (id order, FOR SHARE), then the weeks (id order), then the
// shifts; the deactivation holds the person (FOR NO KEY UPDATE) and then takes the weeks, the same way round.
import type { Tx } from '../../db/scope';
import { dateOnly, dayOf } from '../../platform/dates';

/** The roster's people lock: each person's record, shared, in id order (taken before any week). */
export async function lockPeople(tx: Tx, employeeIds: readonly string[]): Promise<void> {
  const ids = [...new Set(employeeIds)].sort();
  if (ids.length === 0) return;
  await tx.$queryRaw`SELECT 1 AS locked FROM employees WHERE id = ANY(${ids}::uuid[]) ORDER BY id FOR SHARE`;
}

/**
 * Who works in the hotel on which day, for some people and a span of days: `(employeeId, day) => boolean`.
 * Read in the caller's scope (the hotel's own assignments and people).
 */
export async function whoWorks(
  tx: Tx,
  unitId: string,
  employeeIds: readonly string[],
  from: string,
  to: string,
): Promise<(employeeId: string, day: string) => boolean> {
  const ids = [...new Set(employeeIds)];
  if (ids.length === 0) return () => false;
  const assignments = await tx.employeeUnit.findMany({
    where: {
      unitId,
      employeeId: { in: ids },
      effectiveFrom: { lte: dateOnly(to) },
      OR: [{ effectiveTo: null }, { effectiveTo: { gt: dateOnly(from) } }],
    },
    select: { employeeId: true, effectiveFrom: true, effectiveTo: true },
  });
  const people = await tx.employee.findMany({ where: { id: { in: ids } }, select: { id: true, lifecycleStatus: true, exitDate: true } });
  const facts = new Map(people.map((p) => [p.id, p]));
  return (employeeId, day) => {
    const person = facts.get(employeeId);
    if (!person || person.lifecycleStatus === 'DEACTIVATED') return false;
    if (person.exitDate && dayOf(person.exitDate) < day) return false;
    const date = dateOnly(day);
    return assignments.some(
      (row) => row.employeeId === employeeId && row.effectiveFrom <= date && (row.effectiveTo === null || row.effectiveTo > date),
    );
  };
}

/** Whether one person's record still lets them work on a day (deactivation and exit only; the assignment is the caller's). */
export function recordAllows(person: { lifecycleStatus: string; exitDate: Date | null }, day: string): boolean {
  if (person.lifecycleStatus === 'DEACTIVATED') return false;
  return !(person.exitDate && dayOf(person.exitDate) < day);
}
