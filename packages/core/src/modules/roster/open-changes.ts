// Review 09, F-01 and F-08 (review 09 decision 2; review 09 fixes, decision 2): one reading of a shift change that
// waits for confirmation, asked by every reader (Home, EMP-02, EMP-03, confirming, the week view, ADM-06 and its
// alerts, DH-01, the reminders).
// - A change waits (open, or past its deadline) only while the person works in the hotel on its day (`whoWorks`);
//   otherwise it is "left": nobody is asked, nobody counts it, confirming it is refused. Nothing is stored, so a
//   cancelled exit makes it wait again.
// - It belongs to the department of its shift as last published: the shift's row in the latest version of its week
//   that holds it (a removed shift's last published row), so a shift moved to another department takes its open
//   confirmation along, and the head who now plans that shift is the one who sees and is told.
import type { Tx } from '../../db/scope';
import { whoWorks } from './presence';

/** A change, located: its hotel, its person and the day it is about. */
export interface LocatedChange {
  unitId: string;
  employeeId: string;
  day: string;
}

/** Whether each change's person no longer works in the hotel on the change's day: `(row) => true` when they left. */
export async function leaversOf<T extends LocatedChange>(tx: Tx, rows: readonly T[]): Promise<(row: T) => boolean> {
  const byUnit = new Map<string, T[]>();
  for (const row of rows) byUnit.set(row.unitId, [...(byUnit.get(row.unitId) ?? []), row]);
  const works = new Map<string, (employeeId: string, day: string) => boolean>();
  for (const [unitId, list] of byUnit) {
    const days = list.map((row) => row.day).sort();
    works.set(
      unitId,
      await whoWorks(
        tx,
        unitId,
        list.map((row) => row.employeeId),
        days[0] as string,
        days.at(-1) as string,
      ),
    );
  }
  return (row) => !(works.get(row.unitId)?.(row.employeeId, row.day) ?? false);
}

/** A change, keyed: its hotel, its week and its shift. */
export interface KeyedChange {
  unitId: string;
  rosterWeekId: string;
  shiftKey: string;
}

/** The department of each change's shift as last published: `(row) => unitDepartmentId`, null if never published. */
export async function publishedDepartmentsOf<T extends KeyedChange>(tx: Tx, rows: readonly T[]): Promise<(row: T) => string | null> {
  if (rows.length === 0) return () => null;
  const keysByUnit = new Map<string, Set<string>>();
  for (const row of rows) keysByUnit.set(row.unitId, (keysByUnit.get(row.unitId) ?? new Set()).add(row.shiftKey));
  const found = await tx.publishedShift.findMany({
    where: { OR: [...keysByUnit].map(([unitId, keys]) => ({ unitId, shiftKey: { in: [...keys] } })) },
    select: { shiftKey: true, unitDepartmentId: true, rosterVersion: { select: { rosterWeekId: true, versionNo: true } } },
  });
  const latest = new Map<string, { versionNo: number; unitDepartmentId: string }>();
  for (const row of found) {
    const key = `${row.rosterVersion.rosterWeekId}:${row.shiftKey}`;
    const seen = latest.get(key);
    if (!seen || seen.versionNo < row.rosterVersion.versionNo)
      latest.set(key, { versionNo: row.rosterVersion.versionNo, unitDepartmentId: row.unitDepartmentId });
  }
  return (row) => latest.get(`${row.rosterWeekId}:${row.shiftKey}`)?.unitDepartmentId ?? null;
}
