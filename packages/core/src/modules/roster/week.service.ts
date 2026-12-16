// The roster week and its draft (build step 5, part 1; docs/plans/roster.md, rules R-1 to R-7; TIME-01, TIME-02,
// TIME-08, TIME-17, OQ-11, OQ-12). One hotel's week runs Monday to Sunday; its draft shifts are read and changed by
// the roster admins only (employees see published versions, part 2). Several shifts a day and overlaps are
// allowed and never warned about (TIME-08). A shift copies its model's times and name when it is made.
import { withScope, type Tx } from '../../db/scope';
import { writeAudit } from '../../platform/audit/audit.service';
import { berlinDate, dateOnly, dayOf, isCalendarDay } from '../../platform/dates';
import { AppError } from '../../platform/errors';
import { isUuid } from '../../platform/lists';
import { assertValueUsable } from '../../platform/masterdata/masterdata.service';
import { sameIdAgain } from '../../platform/same-id';
import { authorize, can } from '../../platform/rights/engine/authorize';
import { actorOf, grantsOfAccount, scopeOf } from '../../platform/rights/engine/context';
import type { AuthContext } from '../../platform/rights/engine/types';
import { lockPeople, recordAllows } from './presence';
import { leaversOf, publishedDepartmentsOf } from './open-changes';
import { departmentScopeOf } from './scope';
import {
  checkTimes,
  existsOn,
  shiftMinutes,
  SHIFT_MODEL_LIST,
  shiftModelsFor,
  type ShiftColour,
  type ShiftModelOption,
} from './shift-models.service';

const VIEW_DRAFT = 'roster.view_draft';
const EDIT = 'roster.edit';
const PUBLISH = 'roster.publish';
/** Decision 6 (TIME-17): who may be planned for a home-office day holds this right in the hotel. */
const HOME_OFFICE = 'time.clock_home_office';
const DAY = 86_400_000;

const notFound = () => new AppError('NOT_FOUND', 404, 'This record does not exist.');
const readOnly = () => new AppError('VIEW_AS_READ_ONLY', 403, 'Nothing can be changed while viewing as another person.');
const invalid = (field: string, code: string, message: string) =>
  new AppError('VALIDATION_ERROR', 400, 'Some fields are not valid.', [{ field, code, message }]);
const conflict = () => new AppError('VERSION_CONFLICT', 409, 'Someone else changed this in the meantime. Please reload.');
const weekOver = () => new AppError('INVALID_STATE', 409, 'This week is over; its roster stays as it was planned.');
const dayOver = () => new AppError('INVALID_STATE', 409, 'This day has passed; its published shifts stay as they were published.');
/** Review 09, F-02 (decision 3): the id of a published shift that was removed. */
const removedKey = () =>
  new AppError('INVALID_STATE', 409, 'This shift was removed; add a new one.', [
    { field: 'id', code: 'removed', message: 'A removed shift is not added again under its id' },
  ]);

const addDays = (day: string, days: number) => dayOf(new Date(dateOnly(day).getTime() + days * DAY));
/** The Monday of the week a day lies in (OQ-12). */
export const mondayOf = (day: string) => {
  const weekday = (dateOnly(day).getUTCDay() + 6) % 7;
  return addDays(day, -weekday);
};
/** The ISO week number and year of a Monday. */
export function isoWeekOf(monday: string): { year: number; week: number } {
  const thursday = dateOnly(addDays(monday, 3));
  const year = thursday.getUTCFullYear();
  const firstThursday = dateOnly(mondayOf(`${year}-01-04`));
  return { year, week: Math.round((thursday.getTime() - firstThursday.getTime()) / (7 * DAY)) + 1 };
}
const dayLabel = (day: string) => day.split('-').reverse().join('.');

export interface RosterShift {
  id: string;
  shiftKey: string;
  employeeId: string;
  shiftDate: string;
  startTime: string;
  endTime: string;
  endsNextDay: boolean;
  plannedMinutes: number;
  shiftModelValueId: string | null;
  shiftModelName: string | null;
  colour: ShiftColour;
  unitDepartmentId: string;
  locationId: string | null;
  locationName: string | null;
  locationText: string | null;
  isHomeOffice: boolean;
  internalNote: string | null;
  version: number;
  /**
   * Part 2: against the latest published version. NEW: not published yet; CHANGED: differs from what was published;
   * PUBLISHED: as published. In a week never published, every shift is NEW.
   */
  state: 'NEW' | 'CHANGED' | 'PUBLISHED';
  /** Publishing it as it is would ask the person to confirm (a new or moved day, a new start or end, R-9). */
  needsConfirmation: boolean;
  /** A change of this shift that the person has not confirmed yet (published earlier). */
  openConfirmation: boolean;
  /** Part 3: a copy put it on a day the person already had a shift ("mark" chosen). */
  copyConflict: boolean;
}

/** Part 2: a published shift that the draft no longer has (it goes with the next publication). */
export interface RemovedShift {
  key: string;
  employeeId: string;
  shiftDate: string;
  startTime: string;
  endTime: string;
  endsNextDay: boolean;
  shiftModelName: string | null;
  colour: ShiftColour;
}

export interface RosterPerson {
  employeeId: string;
  name: string;
  unitDepartmentId: string;
  departmentName: string;
  functionTitle: string | null;
  /** Per day of the week (Monday first): whether the person works in the hotel that day (R-3). */
  inHotel: boolean[];
}

export interface RosterWeekView {
  unitId: string;
  weekStart: string;
  isoYear: number;
  isoWeek: number;
  /** The seven days, Monday first. */
  days: string[];
  /** Null while the week has no draft yet. */
  week: { id: string; version: number; latestVersionNo: number; hasUnpublishedChanges: boolean } | null;
  /** The week has ended: read-only (R-6, TIME-13). */
  past: boolean;
  departments: { id: string; name: string }[];
  people: RosterPerson[];
  shifts: RosterShift[];
  /** The models a shift can be made from. */
  models: ShiftModelOption[];
  /** The hotel's active areas (step 4), for a shift's place. */
  locations: { id: string; name: string }[];
  /** Part 2: the latest published version; null before the first publication. */
  published: { versionNo: number; publishedAt: string } | null;
  /** Part 2: published shifts the draft deleted. */
  removed: RemovedShift[];
  /** Part 2: confirmations still open in this week (any version). */
  openConfirmations: number;
  /** Part 3: the hotel's latest mass change on this week, and whether it can still be undone (R-16). */
  undo: { id: string; kind: string; createdAt: string; available: boolean } | null;
  /** Part 3: the comments on the draft the reader may read (R-17). */
  comments: number;
  may: { edit: boolean; publish: boolean; print: boolean };
}

type ShiftRow = {
  id: string;
  shiftKey: string;
  employeeId: string;
  shiftDate: Date;
  startTime: string;
  endTime: string;
  endsNextDay: boolean;
  plannedMinutes: number;
  shiftModelValueId: string | null;
  shiftModelName: string | null;
  unitDepartmentId: string;
  locationId: string | null;
  locationText: string | null;
  isHomeOffice: boolean;
  internalNote: string | null;
  version: number;
  copyConflictMark: string | null;
  location: { name: string } | null;
  shiftModel: { shiftModel: { colour: string } | null } | null;
};
const shiftSelect = {
  id: true,
  shiftKey: true,
  employeeId: true,
  shiftDate: true,
  startTime: true,
  endTime: true,
  endsNextDay: true,
  plannedMinutes: true,
  shiftModelValueId: true,
  shiftModelName: true,
  unitDepartmentId: true,
  locationId: true,
  locationText: true,
  isHomeOffice: true,
  internalNote: true,
  version: true,
  copyConflictMark: true,
  location: { select: { name: true } },
  shiftModel: { select: { shiftModel: { select: { colour: true } } } },
} as const;

const shiftOf = (row: ShiftRow): RosterShift => ({
  id: row.id,
  shiftKey: row.shiftKey,
  employeeId: row.employeeId,
  shiftDate: dayOf(row.shiftDate),
  startTime: row.startTime,
  endTime: row.endTime,
  endsNextDay: row.endsNextDay,
  plannedMinutes: row.plannedMinutes,
  shiftModelValueId: row.shiftModelValueId,
  shiftModelName: row.shiftModelName,
  colour: (row.shiftModel?.shiftModel?.colour ?? 'grey') as ShiftColour,
  unitDepartmentId: row.unitDepartmentId,
  locationId: row.locationId,
  locationName: row.location?.name ?? null,
  locationText: row.locationText,
  isHomeOffice: row.isHomeOffice,
  internalNote: row.internalNote,
  version: row.version,
  state: 'NEW',
  needsConfirmation: false,
  openConfirmation: false,
  copyConflict: row.copyConflictMark !== null,
});

type PublishedRow = {
  shiftKey: string;
  employeeId: string;
  shiftDate: Date;
  startTime: string;
  endTime: string;
  endsNextDay: boolean;
  shiftModelName: string | null;
  colour: string | null;
  unitDepartmentId: string;
  locationId: string | null;
  locationText: string | null;
  isHomeOffice: boolean;
  internalNote: string | null;
};

/** Part 2: a draft shift against its published side (R-9): its state and whether publishing asks for confirmation. */
function againstPublished(shift: RosterShift, published: PublishedRow | undefined, weekPublished: boolean): RosterShift {
  if (!weekPublished) return { ...shift, state: 'NEW' };
  if (!published || published.employeeId !== shift.employeeId) return { ...shift, state: 'NEW', needsConfirmation: true };
  const timing =
    dayOf(published.shiftDate) !== shift.shiftDate ||
    published.startTime !== shift.startTime ||
    published.endTime !== shift.endTime ||
    published.endsNextDay !== shift.endsNextDay;
  const other =
    published.shiftModelName !== shift.shiftModelName ||
    published.unitDepartmentId !== shift.unitDepartmentId ||
    published.locationId !== shift.locationId ||
    published.locationText !== shift.locationText ||
    published.isHomeOffice !== shift.isHomeOffice ||
    published.internalNote !== shift.internalNote;
  return { ...shift, state: timing || other ? 'CHANGED' : 'PUBLISHED', needsConfirmation: timing };
}

function checkWeekStart(weekStart: string): string {
  if (!isCalendarDay(weekStart)) throw invalid('weekStart', 'invalid', 'A day');
  if (mondayOf(weekStart) !== weekStart) throw invalid('weekStart', 'not_monday', 'A Monday');
  return weekStart;
}

/** R-6: a week whose Sunday lies before today is over. */
const isPast = (weekStart: string, now: Date) => addDays(weekStart, 7) <= berlinDate(now);

/**
 * The people who work in the hotel during the week, with their department and function on the week's first such day.
 * A day after the person's exit, or every day of a deactivated record, is not theirs (review 08, F-01).
 */
async function peopleOf(tx: Tx, unitId: string, weekStart: string): Promise<RosterPerson[]> {
  const days = Array.from({ length: 7 }, (_, i) => addDays(weekStart, i));
  const rows = await tx.employeeUnit.findMany({
    where: {
      unitId,
      effectiveFrom: { lte: dateOnly(days[6] as string) },
      OR: [{ effectiveTo: null }, { effectiveTo: { gt: dateOnly(weekStart) } }],
    },
    orderBy: [{ effectiveFrom: 'asc' }, { id: 'asc' }],
    select: {
      employeeId: true,
      effectiveFrom: true,
      effectiveTo: true,
      unitDepartmentId: true,
      unitDepartment: { select: { department: { select: { name: true } } } },
      functionValue: { select: { label: true } },
      employee: { select: { firstName: true, lastName: true, lifecycleStatus: true, exitDate: true } },
    },
  });
  const people = new Map<string, RosterPerson>();
  for (const row of rows) {
    const person = people.get(row.employeeId) ?? {
      employeeId: row.employeeId,
      name: `${row.employee.firstName} ${row.employee.lastName}`,
      unitDepartmentId: row.unitDepartmentId,
      departmentName: row.unitDepartment.department.name,
      functionTitle: row.functionValue?.label ?? null,
      inHotel: days.map(() => false),
    };
    days.forEach((day, i) => {
      // Review 08, F-01: not after the exit day, nor for a deactivated record.
      if (
        row.effectiveFrom <= dateOnly(day) &&
        (row.effectiveTo === null || row.effectiveTo > dateOnly(day)) &&
        recordAllows(row.employee, day)
      )
        person.inHotel[i] = true;
    });
    people.set(row.employeeId, person);
  }
  return [...people.values()].sort((a, b) => a.departmentName.localeCompare(b.departmentName, 'de') || a.name.localeCompare(b.name, 'de'));
}

/**
 * ADM-02: one hotel's week with its draft (R-2): for who may read drafts there (`roster.view_draft`; with the
 * department scope only the departments the reader heads). Another hotel's week answers "not found".
 */
export async function rosterWeek(
  ctx: AuthContext,
  unitId: string,
  weekStart: string,
  options: { departmentId?: string | null } = {},
): Promise<RosterWeekView> {
  if (!isUuid(unitId) || (options.departmentId && !isUuid(options.departmentId))) throw notFound();
  checkWeekStart(weekStart);
  return withScope(scopeOf(ctx), async (tx) => {
    await authorize(tx, ctx, VIEW_DRAFT, { unitId, access: 'read' });
    const unit = await tx.unit.findUnique({ where: { id: unitId }, select: { id: true } });
    if (!unit) throw notFound();
    // The department scope (DH): only the departments the reader heads in this hotel (part 3 builds DH-02 on it).
    const departmentScope = departmentScopeOf(ctx, unitId, VIEW_DRAFT);
    const weekRow = await tx.rosterWeek.findUnique({ where: { unitId_weekStart: { unitId, weekStart: dateOnly(weekStart) } } });
    const departments = (
      await tx.unitDepartment.findMany({
        where: { unitId, active: true },
        orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
        select: { id: true, department: { select: { name: true } } },
      })
    )
      .map((row) => ({ id: row.id, name: row.department.name }))
      .filter((row) => departmentScope === null || departmentScope.includes(row.id));
    const shown = (unitDepartmentId: string) =>
      (departmentScope === null || departmentScope.includes(unitDepartmentId)) &&
      (!options.departmentId || options.departmentId === unitDepartmentId);
    const people = (await peopleOf(tx, unitId, weekStart)).filter((person) => shown(person.unitDepartmentId));
    const shownDepartment = shown;
    const shifts = weekRow
      ? (
          await tx.shift.findMany({
            where: { rosterWeekId: weekRow.id },
            orderBy: [{ shiftDate: 'asc' }, { startTime: 'asc' }, { id: 'asc' }],
            select: shiftSelect,
          })
        )
          .filter((row) => shown(row.unitDepartmentId))
          .map(shiftOf)
      : [];
    const locations = await tx.location.findMany({
      where: { unitId, active: true, kind: 'AREA' },
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
      select: { id: true, name: true },
    });
    const iso = isoWeekOf(weekStart);
    const past = isPast(weekStart, ctx.now);
    // Part 2: the latest published version beside the draft.
    const version =
      weekRow && weekRow.latestVersionNo > 0
        ? await tx.rosterVersion.findUnique({
            where: { rosterWeekId_versionNo: { rosterWeekId: weekRow.id, versionNo: weekRow.latestVersionNo } },
            select: { id: true, versionNo: true, publishedAt: true },
          })
        : null;
    const publishedRows: PublishedRow[] = version
      ? await tx.publishedShift.findMany({
          where: { rosterVersionId: version.id },
          select: {
            shiftKey: true,
            employeeId: true,
            shiftDate: true,
            startTime: true,
            endTime: true,
            endsNextDay: true,
            shiftModelName: true,
            colour: true,
            unitDepartmentId: true,
            locationId: true,
            locationText: true,
            isHomeOffice: true,
            internalNote: true,
          },
        })
      : [];
    const byKey = new Map(publishedRows.map((row) => [row.shiftKey, row]));
    const asked = weekRow
      ? await tx.shiftChange.findMany({
          where: { rosterWeekId: weekRow.id, requiresAcknowledgment: true, acknowledgedAt: null, supersededById: null },
          select: {
            unitId: true,
            rosterWeekId: true,
            shiftKey: true,
            employeeId: true,
            newPublishedShift: { select: { shiftDate: true } },
            previousPublishedShift: { select: { shiftDate: true } },
          },
        })
      : [];
    // Review 09, F-01 and F-08 (decision 2, fixes decision 2): the open confirmations as ADM-06 counts them: not a
    // leaver's, and by the department of the shift as last published.
    const locatedOpen = asked.map((row) => ({
      ...row,
      day: dayOf((row.newPublishedShift ?? row.previousPublishedShift)?.shiftDate ?? dateOnly(weekStart)),
    }));
    const leftOpen = await leaversOf(tx, locatedOpen);
    const departmentOfOpen = await publishedDepartmentsOf(tx, locatedOpen);
    const open = locatedOpen.filter((row) => {
      const department = departmentOfOpen(row);
      return !leftOpen(row) && department !== null && shown(department);
    });
    const openKeys = new Set(open.map((row) => row.shiftKey));
    const draftKeys = new Set(shifts.map((shift) => shift.shiftKey));
    return {
      unitId,
      weekStart,
      isoYear: iso.year,
      isoWeek: iso.week,
      days: Array.from({ length: 7 }, (_, i) => addDays(weekStart, i)),
      week: weekRow
        ? {
            id: weekRow.id,
            version: weekRow.version,
            latestVersionNo: weekRow.latestVersionNo,
            hasUnpublishedChanges: weekRow.hasUnpublishedChanges,
          }
        : null,
      past,
      departments,
      people,
      shifts: shifts.map((shift) => ({
        ...againstPublished(shift, byKey.get(shift.shiftKey), Boolean(version)),
        // Review 08, F-02 (decision 3): internal notes are for the planners and the person, never a head.
        ...(departmentScope === null ? {} : { internalNote: null }),
        openConfirmation: openKeys.has(shift.shiftKey),
      })),
      models: await shiftModelsFor(tx, unitId, { usable: true }),
      locations,
      published: version ? { versionNo: version.versionNo, publishedAt: version.publishedAt.toISOString() } : null,
      removed: publishedRows
        .filter((row) => !draftKeys.has(row.shiftKey) && shownDepartment(row.unitDepartmentId))
        .map((row) => ({
          key: row.shiftKey,
          employeeId: row.employeeId,
          shiftDate: dayOf(row.shiftDate),
          startTime: row.startTime,
          endTime: row.endTime,
          endsNextDay: row.endsNextDay,
          shiftModelName: row.shiftModelName,
          colour: (row.colour ?? 'grey') as ShiftColour,
        })),
      openConfirmations: open.length,
      undo: weekRow && !departmentScope ? await (await import('./tools.service')).undoFor(tx, unitId, weekRow.id, ctx.now) : null,
      comments: weekRow
        ? await tx.rosterDraftComment.count({
            where: {
              rosterWeekId: weekRow.id,
              ...(departmentScope === null
                ? {}
                : { unitDepartmentId: { in: departmentScope }, draftForVersionNo: { gt: weekRow.latestVersionNo } }),
            },
          })
        : 0,
      may: {
        edit: !past && !ctx.viewAs && (await can(tx, ctx, EDIT, { unitId, access: 'write' })),
        publish: !past && !ctx.viewAs && (await can(tx, ctx, PUBLISH, { unitId, access: 'write' })),
        print: await can(tx, ctx, 'roster.export_pdf', { unitId, access: 'read' }),
      },
    };
  });
}

export interface ShiftInput {
  unitId: string;
  employeeId: string;
  shiftDate: string;
  startTime: string;
  endTime: string;
  endsNextDay: boolean;
  shiftModelValueId?: string | null;
  unitDepartmentId?: string | null;
  locationId?: string | null;
  locationText?: string | null;
  isHomeOffice?: boolean;
  internalNote?: string | null;
  /** Absent: a new shift (the same id again answers it). Present: a change of the shift read with this version. */
  version?: number;
}

/** The week of a hotel, made on its first shift; locked for the change (R-7). */
export async function lockedWeek(tx: Tx, unitId: string, weekStart: string, by: string) {
  await tx.$executeRaw`
    INSERT INTO roster_weeks (id, unit_id, week_start, created_by_id)
    VALUES (gen_random_uuid(), ${unitId}::uuid, ${weekStart}::date, ${by}::uuid)
    ON CONFLICT (unit_id, week_start) DO NOTHING`;
  const [row] = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM roster_weeks WHERE unit_id = ${unitId}::uuid AND week_start = ${weekStart}::date FOR UPDATE`;
  if (!row) throw notFound();
  return tx.rosterWeek.findUniqueOrThrow({ where: { id: row.id } });
}

/** A draft change raises the week's version; once a version was published, the week has changes open. */
export async function touchWeek(tx: Tx, week: { id: string; latestVersionNo: number }) {
  await tx.rosterWeek.update({
    where: { id: week.id },
    data: { version: { increment: 1 }, hasUnpublishedChanges: week.latestVersionNo > 0 },
  });
}

/** One line for the week's history: who, which day, which times and model; never the internal note. */
export async function summaryOf(
  tx: Tx,
  shift: {
    employeeId: string;
    shiftDate: string;
    startTime: string;
    endTime: string;
    endsNextDay: boolean;
    shiftModelName: string | null;
    isHomeOffice: boolean;
  },
) {
  const employee = await tx.employee.findUnique({ where: { id: shift.employeeId }, select: { firstName: true, lastName: true } });
  return [
    employee ? `${employee.firstName} ${employee.lastName}` : shift.employeeId,
    dayLabel(shift.shiftDate),
    `${shift.startTime}–${shift.endTime}${shift.endsNextDay ? ' (+1)' : ''}`,
    ...(shift.shiftModelName ? [shift.shiftModelName] : []),
    ...(shift.isHomeOffice ? ['Home-Office'] : []),
  ].join(' · ');
}

/** R-5 (decision 6): read before the transaction; another person's rights are never built inside one. */
export async function mayWorkFromHome(ctx: AuthContext, unitId: string, employeeId: string): Promise<boolean> {
  const account = await withScope(scopeOf(ctx), (tx) =>
    tx.user.findFirst({ where: { employeeId, kind: 'INTERNAL', status: 'ACTIVE' }, select: { id: true } }),
  );
  if (!account) return false;
  const grants = await grantsOfAccount(account.id, ctx.now);
  const info = grants?.units.get(unitId)?.get(HOME_OFFICE);
  return Boolean(info && info.missing.length === 0 && info.scopes.length > 0);
}

/**
 * The checks every way of writing a shift runs (rule X-21: the drawer, a copy, an applied model): the person works in
 * the hotel that day (R-3; review 08, F-01: not after the exit, not deactivated); the department and the area are the hotel's; the model is usable there and has times; a
 * home-office day needs the person's right (R-5, read before the transaction). Answers the department, the model's
 * name and the ids to store, or throws the refusal.
 */
export async function checkShiftFacts(
  tx: Tx,
  unitId: string,
  input: Pick<
    ShiftInput,
    | 'employeeId'
    | 'shiftDate'
    | 'startTime'
    | 'endTime'
    | 'endsNextDay'
    | 'unitDepartmentId'
    | 'shiftModelValueId'
    | 'locationId'
    | 'isHomeOffice'
  >,
  homeAllowed: boolean,
): Promise<{ unitDepartmentId: string; shiftModelName: string | null; shiftModelValueId: string | null; locationId: string | null }> {
  // Review 08, F-14 (DT-1): the times exist on that day, and the shift lasts at most 24 real hours.
  if (!existsOn(input.shiftDate, input.startTime))
    throw invalid('startTime', 'not_on_day', 'This time does not exist on that day (the clocks go forward).');
  if (!existsOn(input.endsNextDay ? addDays(input.shiftDate, 1) : input.shiftDate, input.endTime))
    throw invalid('endTime', 'not_on_day', 'This time does not exist on that day (the clocks go forward).');
  const minutes = shiftMinutes(input.shiftDate, input.startTime, input.endTime, input.endsNextDay);
  if (minutes <= 0 || minutes > 1440) throw invalid('endTime', 'too_long', 'At most 24 hours');
  const day = dateOnly(input.shiftDate);
  const assignment = await tx.employeeUnit.findFirst({
    where: {
      employeeId: input.employeeId,
      unitId,
      effectiveFrom: { lte: day },
      OR: [{ effectiveTo: null }, { effectiveTo: { gt: day } }],
    },
    select: { unitDepartmentId: true },
  });
  if (!assignment) throw invalid('employeeId', 'not_in_hotel', 'The person does not work in this hotel on that day.');
  // Review 08, F-01 (decision 2): nor after their exit day, nor once deactivated. Read under the people lock (shared),
  // so a deactivation running now is waited for; every writer took it before the week (`presence.ts`).
  const [person] = await tx.$queryRaw<{ lifecycle_status: string; exit_date: Date | null }[]>`
    SELECT lifecycle_status, exit_date FROM employees WHERE id = ${input.employeeId}::uuid FOR SHARE`;
  if (!person || !recordAllows({ lifecycleStatus: person.lifecycle_status, exitDate: person.exit_date }, input.shiftDate))
    throw invalid('employeeId', 'not_in_hotel', 'The person does not work in this hotel on that day.');
  let unitDepartmentId = assignment.unitDepartmentId;
  if (input.unitDepartmentId) {
    const department = isUuid(input.unitDepartmentId)
      ? await tx.unitDepartment.findFirst({ where: { id: input.unitDepartmentId, unitId, active: true }, select: { id: true } })
      : null;
    if (!department) throw invalid('unitDepartmentId', 'not_in_hotel', 'A department of this hotel');
    unitDepartmentId = department.id;
  }
  let shiftModelName: string | null = null;
  const shiftModelValueId = input.shiftModelValueId ?? null;
  if (shiftModelValueId) {
    shiftModelName = await assertValueUsable(tx, SHIFT_MODEL_LIST, unitId, shiftModelValueId, 'shiftModelValueId');
    const values = await tx.shiftModel.findUnique({ where: { valueId: shiftModelValueId }, select: { valueId: true } });
    if (!values) throw invalid('shiftModelValueId', 'no_values', 'This shift model has no times yet');
  }
  const locationId = input.locationId ?? null;
  if (locationId) {
    const location = isUuid(locationId)
      ? await tx.location.findFirst({ where: { id: locationId, unitId, active: true }, select: { id: true } })
      : null;
    if (!location) throw invalid('locationId', 'not_in_hotel', 'A place of this hotel');
  }
  if (input.isHomeOffice === true && !homeAllowed) throw invalid('isHomeOffice', 'not_authorised', 'This person may not work from home.');
  return { unitDepartmentId, shiftModelName, shiftModelValueId, locationId };
}

/**
 * ADM-03: makes a draft shift, or changes one (R-1, R-3 to R-7). The person works in the hotel that day; the model,
 * if named, is usable there and gives its name; the department is the person's unless another of the hotel is
 * named; a home-office day needs the person's home-office right. The same id again without a version answers the
 * shift as it is (X-19). The id of a published shift that was removed is not used again (review 09, F-02).
 */
export async function saveShift(ctx: AuthContext, id: string, input: ShiftInput): Promise<{ shift: RosterShift; weekVersion: number }> {
  if (ctx.viewAs) throw readOnly();
  if (!isUuid(id) || !isUuid(input.unitId) || !isUuid(input.employeeId)) throw notFound();
  if (!isCalendarDay(input.shiftDate)) throw invalid('shiftDate', 'invalid', 'A day');
  checkTimes(input.startTime, input.endTime, input.endsNextDay);
  const locationText = input.locationText?.trim() || null;
  const internalNote = input.internalNote?.trim() || null;
  if (locationText && locationText.length > 80) throw invalid('locationText', 'too_long', 'At most 80 characters');
  if (internalNote && internalNote.length > 500) throw invalid('internalNote', 'too_long', 'At most 500 characters');
  const homeOffice = input.isHomeOffice === true;
  const homeAllowed = homeOffice ? await mayWorkFromHome(ctx, input.unitId, input.employeeId) : false;
  const weekStart = mondayOf(input.shiftDate);
  return withScope(scopeOf(ctx), async (tx) => {
    await authorize(tx, ctx, EDIT, { unitId: input.unitId, access: 'write' });
    const existing = await tx.shift.findUnique({ where: { id }, select: { ...shiftSelect, unitId: true, rosterWeekId: true } });
    if (existing && existing.unitId !== input.unitId) throw notFound();
    if (existing && input.version === undefined) {
      const week = await tx.rosterWeek.findUniqueOrThrow({ where: { id: existing.rosterWeekId }, select: { version: true } });
      return { shift: shiftOf(existing), weekVersion: week.version };
    }
    if (!existing && input.version !== undefined) throw notFound();
    // Review 09, F-02 (decision 3): a published shift keeps its key for good, so a new shift under the key of one that
    // was removed would be a move under the same id (and could put one key in two weeks). Published rows are never
    // changed or deleted, so this read needs no lock. The screens always make a new id.
    if (!existing && (await tx.publishedShift.findFirst({ where: { unitId: input.unitId, shiftKey: id }, select: { id: true } })))
      throw removedKey();
    // Review 08, F-06 (decision 5): a shift keeps its day and its person, as on the screens; a move is a removal
    // and an addition. So a change never leaves its week, and never lands on a day that has passed by the next
    // publication.
    if (existing && dayOf(existing.shiftDate) !== input.shiftDate)
      throw invalid('shiftDate', 'fixed', 'A shift keeps its day; remove it and add a new one.');
    if (existing && existing.employeeId !== input.employeeId)
      throw invalid('employeeId', 'fixed', 'A shift keeps its person; remove it and add a new one.');
    if (isPast(weekStart, ctx.now)) throw weekOver();
    // Review 08, F-01: the person first, then the week (`presence.ts`).
    await lockPeople(tx, [input.employeeId]);
    const week = await lockedWeek(tx, input.unitId, weekStart, ctx.principal.userId);
    // R-6 (part 2): in a published week, a day before today keeps its published shifts.
    const today = berlinDate(ctx.now);
    if (week.latestVersionNo > 0 && input.shiftDate < today) throw dayOver();
    if (existing) {
      await tx.$queryRaw`SELECT 1 AS locked FROM shifts WHERE id = ${id}::uuid FOR UPDATE`;
      // Review 08, F-13: removed meanwhile answers "not found", not a database error.
      const current = await tx.shift.findUnique({ where: { id }, select: { version: true } });
      if (!current) throw notFound();
      if (current.version !== input.version) throw conflict();
    }
    const day = dateOnly(input.shiftDate);
    const { unitDepartmentId, shiftModelName, shiftModelValueId, locationId } = await checkShiftFacts(tx, input.unitId, input, homeAllowed);
    const data = {
      rosterWeekId: week.id,
      employeeId: input.employeeId,
      shiftDate: day,
      startTime: input.startTime,
      endTime: input.endTime,
      endsNextDay: input.endsNextDay,
      plannedMinutes: shiftMinutes(input.shiftDate, input.startTime, input.endTime, input.endsNextDay),
      shiftModelValueId,
      shiftModelName,
      unitDepartmentId,
      locationId,
      locationText,
      isHomeOffice: homeOffice,
      internalNote,
      // Part 3: a shift changed by hand loses the copy's conflict mark and leaves its mass change.
      copyConflictMark: null,
      lastMassUpdateId: null,
      updatedById: ctx.principal.userId,
    };
    const before = existing ? await summaryOf(tx, { ...shiftOf(existing) }) : null;
    if (existing) {
      await tx.shift.update({ where: { id }, data: { ...data, version: { increment: 1 } } });
    } else {
      await tx.shift.create({ data: { id, unitId: input.unitId, shiftKey: id, ...data, createdById: ctx.principal.userId } });
    }
    await touchWeek(tx, week);
    const after = await summaryOf(tx, { ...data, shiftDate: input.shiftDate });
    if (before !== after || !existing)
      await writeAudit(tx, actorOf(ctx, input.unitId), {
        unitId: input.unitId,
        module: 'roster',
        entityType: 'RosterWeek',
        entityId: week.id,
        action: existing ? 'UPDATE' : 'CREATE',
        changes: [{ field: 'shift', old: before, new: after }],
      });
    const row = await tx.shift.findUniqueOrThrow({ where: { id }, select: shiftSelect });
    return { shift: shiftOf(row), weekVersion: week.version + 1 };
  }).catch((error: unknown) =>
    sameIdAgain(error, () =>
      withScope(scopeOf(ctx), async (tx) => {
        const row = await tx.shift.findUnique({ where: { id }, select: { ...shiftSelect, unitId: true, rosterWeekId: true } });
        if (!row || row.unitId !== input.unitId) return null;
        const week = await tx.rosterWeek.findUniqueOrThrow({ where: { id: row.rosterWeekId }, select: { version: true } });
        return { shift: shiftOf(row), weekVersion: week.version };
      }),
    ),
  );
}

/** ADM-03 "Delete": a draft shift goes (its history line names it); a shift already gone answers "not found". */
export async function removeShift(ctx: AuthContext, id: string, input: { version: number }): Promise<{ weekVersion: number }> {
  if (ctx.viewAs) throw readOnly();
  if (!isUuid(id)) throw notFound();
  return withScope(scopeOf(ctx), async (tx) => {
    const seen = await tx.shift.findUnique({ where: { id }, select: { unitId: true, rosterWeekId: true, shiftDate: true } });
    if (!seen) throw notFound();
    await authorize(tx, ctx, EDIT, { unitId: seen.unitId, access: 'write' });
    if (isPast(mondayOf(dayOf(seen.shiftDate)), ctx.now)) throw weekOver();
    await tx.$queryRaw`SELECT 1 AS locked FROM roster_weeks WHERE id = ${seen.rosterWeekId}::uuid FOR UPDATE`;
    await tx.$queryRaw`SELECT 1 AS locked FROM shifts WHERE id = ${id}::uuid FOR UPDATE`;
    const row = await tx.shift.findUnique({ where: { id }, select: shiftSelect });
    if (!row) throw notFound();
    if (row.version !== input.version) throw conflict();
    const week = await tx.rosterWeek.findUniqueOrThrow({ where: { id: seen.rosterWeekId } });
    if (week.latestVersionNo > 0 && dayOf(row.shiftDate) < berlinDate(ctx.now)) throw dayOver();
    const before = await summaryOf(tx, shiftOf(row));
    await tx.shift.delete({ where: { id } });
    await touchWeek(tx, week);
    await writeAudit(tx, actorOf(ctx, seen.unitId), {
      unitId: seen.unitId,
      module: 'roster',
      entityType: 'RosterWeek',
      entityId: week.id,
      action: 'DELETE',
      changes: [{ field: 'shift', old: before, new: null }],
    });
    return { weekVersion: week.version + 1 };
  });
}

/** The registry's access answer for a week (its history): who reads every department's draft in its hotel. */
export async function rosterWeekAccess(ctx: AuthContext, id: string) {
  if (!isUuid(id)) throw notFound();
  return withScope(scopeOf(ctx), async (tx) => {
    const week = await tx.rosterWeek.findUnique({ where: { id }, select: { unitId: true, weekStart: true } });
    if (!week) throw notFound();
    await authorize(tx, ctx, VIEW_DRAFT, { unitId: week.unitId, access: 'read' });
    // Review 08, F-03 (plan decision 2): the history's lines name no department, so a reader who sees only the
    // departments they head reads no week history; they read the draft itself, cut to their departments.
    if (departmentScopeOf(ctx, week.unitId, VIEW_DRAFT) !== null) throw notFound();
    const weekStart = dayOf(week.weekStart);
    const iso = isoWeekOf(weekStart);
    return {
      unitId: week.unitId,
      label: `KW ${iso.week} · ${dayLabel(weekStart)}–${dayLabel(addDays(weekStart, 6))}`,
      href: `/admin/roster?week=${weekStart}`,
      manage: await can(tx, ctx, EDIT, { unitId: week.unitId, access: 'write' }),
    };
  });
}
