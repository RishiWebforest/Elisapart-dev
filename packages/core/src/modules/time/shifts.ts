// Build step 6: what the time clock reads of the published roster. Each week counts with its latest publication; a
// shift is known by its `shift_key`, which stays the same across publications. Read in the caller's scope.
import { Prisma } from '../../generated/prisma/client';
import type { Tx } from '../../db/scope';
import { dateOnly, dayOf } from '../../platform/dates';

export interface PublishedShiftFacts {
  shiftKey: string;
  unitId: string;
  employeeId: string;
  day: string;
  startAt: Date;
  endAt: Date;
  unitDepartmentId: string;
  isHomeOffice: boolean;
  modelName: string | null;
  /** The shift's planned working minutes (without its planned break), as the roster counts them. */
  plannedMinutes: number;
}

interface Row {
  shift_key: string;
  unit_id: string;
  employee_id: string;
  shift_date: Date;
  planned_start_at: Date;
  planned_end_at: Date;
  unit_department_id: string;
  is_home_office: boolean;
  shift_model_name: string | null;
  planned_minutes: number;
}

const facts = (r: Row): PublishedShiftFacts => ({
  shiftKey: r.shift_key,
  unitId: r.unit_id,
  employeeId: r.employee_id,
  day: dayOf(r.shift_date),
  startAt: r.planned_start_at,
  endAt: r.planned_end_at,
  unitDepartmentId: r.unit_department_id,
  isHomeOffice: r.is_home_office,
  modelName: r.shift_model_name,
  plannedMinutes: r.planned_minutes,
});

/**
 * The published shifts (latest publication of each week) that meet the conditions: one hotel or several, some people
 * or all, a span of days, or a span of planned starts. Ordered by start, then key.
 */
export async function publishedShifts(
  tx: Tx,
  where: {
    unitIds: readonly string[];
    employeeIds?: readonly string[];
    days?: { from: string; to: string };
    startsBetween?: { from: Date; to: Date };
    shiftKeys?: readonly string[];
  },
): Promise<PublishedShiftFacts[]> {
  if (where.unitIds.length === 0) return [];
  const rows = await tx.$queryRaw<Row[]>`
    SELECT ps.shift_key, ps.unit_id, ps.employee_id, ps.shift_date, ps.planned_start_at, ps.planned_end_at,
           ps.unit_department_id, ps.is_home_office, ps.shift_model_name, ps.planned_minutes
    FROM published_shifts ps
    JOIN roster_versions rv ON rv.id = ps.roster_version_id
    JOIN roster_weeks rw ON rw.id = rv.roster_week_id AND rw.latest_version_no = rv.version_no
    WHERE ps.unit_id = ANY(${[...where.unitIds]}::uuid[])
      ${where.employeeIds ? Prisma.sql`AND ps.employee_id = ANY(${[...where.employeeIds]}::uuid[])` : Prisma.empty}
      ${where.days ? Prisma.sql`AND ps.shift_date BETWEEN ${dateOnly(where.days.from)} AND ${dateOnly(where.days.to)}` : Prisma.empty}
      ${
        where.startsBetween
          ? Prisma.sql`AND ps.planned_start_at >= ${where.startsBetween.from} AND ps.planned_start_at <= ${where.startsBetween.to}`
          : Prisma.empty
      }
      ${where.shiftKeys ? Prisma.sql`AND ps.shift_key = ANY(${[...where.shiftKeys]}::uuid[])` : Prisma.empty}
    ORDER BY ps.planned_start_at, ps.shift_key`;
  return rows.map(facts);
}

/** One published shift by its key, as last published; null when its week no longer publishes it. */
export async function publishedShiftByKey(tx: Tx, unitId: string, shiftKey: string): Promise<PublishedShiftFacts | null> {
  return (await publishedShifts(tx, { unitIds: [unitId], shiftKeys: [shiftKey] }))[0] ?? null;
}

/**
 * Whether the person has clocked for a shift in its hotel (T-16, T-30): a record matched to it, or a session that
 * overlaps it from the match window before its start until its end (a clock-in outside the window is "no shift
 * planned" but still means the person is there). Voided records do not count.
 */
export async function clockedFor(tx: Tx, shift: PublishedShiftFacts, windowMinutes: number, now: Date): Promise<boolean> {
  const from = new Date(shift.startAt.getTime() - windowMinutes * 60_000);
  // The current version of each record (as `time_record_current`), found through the person's index of work dates: a
  // session overlapping the shift has its work date within a day of the shift's.
  const rows = await tx.$queryRaw<{ found: boolean }[]>`
    SELECT EXISTS (
      SELECT 1 FROM time_records t
      WHERE t.employee_id = ${shift.employeeId}::uuid AND t.unit_id = ${shift.unitId}::uuid
        AND t.work_date BETWEEN ${dateOnly(shift.day)}::date - 1 AND ${dateOnly(shift.day)}::date + 1
        AND t.version_reason <> 'VOIDED'
        AND NOT EXISTS (SELECT 1 FROM time_records n WHERE n.record_key = t.record_key AND n.version_no > t.version_no)
        AND (t.shift_key = ${shift.shiftKey}::uuid OR (t.start_at < ${shift.endAt} AND coalesce(t.end_at, ${now}) > ${from}))
    ) AS found`;
  return rows[0]?.found ?? false;
}
