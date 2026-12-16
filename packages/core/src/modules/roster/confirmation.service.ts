// The published roster for the staff and the confirmation of shift changes (build step 5, part 2;
// docs/plans/roster.md, rules R-2, R-11, R-12, R-19, R-20; TIME-02, TIME-06, TIME-07, TIME-55). An employee reads
// the latest published version of a week of a hotel where they hold `roster.view_published`: their own shifts
// with the internal note, colleagues' without it. They confirm their own changes (`roster.acknowledge_own`); the
// roster admins follow the confirmations on ADM-06 (`roster.acknowledgments_view`).
import { withScope, type Tx } from '../../db/scope';
import { writeAudit } from '../../platform/audit/audit.service';
import { dateOnly, dayOf } from '../../platform/dates';
import { AppError } from '../../platform/errors';
import { isUuid } from '../../platform/lists';
import { notify } from '../../platform/notifications/notify';
import { cancelReminders, type ReminderAnswer, type ReminderSource } from '../../platform/notifications/reminders.service';
import { authorize, can } from '../../platform/rights/engine/authorize';
import { actorOf, scopeOf } from '../../platform/rights/engine/context';
import type { AuthContext } from '../../platform/rights/engine/types';
import { latestPublished, type ChangeKind, type ChangedField, type ShiftSide } from './publication.service';
import { leaversOf, publishedDepartmentsOf } from './open-changes';
import { departmentScopeOf, withinScope } from './scope';
import { isoWeekOf, mondayOf } from './week.service';

const VIEW_PUBLISHED = 'roster.view_published';
const ACK_OWN = 'roster.acknowledge_own';
const ACKS_VIEW = 'roster.acknowledgments_view';
const VIEW_DRAFT = 'roster.view_draft';
const DAY = 86_400_000;

const notFound = () => new AppError('NOT_FOUND', 404, 'This record does not exist.');
const readOnly = () => new AppError('VIEW_AS_READ_ONLY', 403, 'Nothing can be changed while viewing as another person.');
const invalid = (field: string, code: string, message: string) =>
  new AppError('VALIDATION_ERROR', 400, 'Some fields are not valid.', [{ field, code, message }]);
const replaced = () => new AppError('INVALID_STATE', 409, 'This change was replaced by a later publication.');
const noConfirmation = () => new AppError('INVALID_STATE', 409, 'This change needs no confirmation.');
/** Review 09, F-01 (decision 2): the person no longer works in the hotel on the change's day. */
const leftHotel = () =>
  new AppError('INVALID_STATE', 409, 'You no longer work in this hotel on the day of this change.', [
    { field: 'id', code: 'left', message: 'No longer in this hotel that day' },
  ]);

const addDays = (day: string, days: number) => dayOf(new Date(dateOnly(day).getTime() + days * DAY));
const dayLabel = (day: string) => day.split('-').reverse().join('.');
const shortDay = (day: string) => dayLabel(day).slice(0, 6);
const clock = (at: Date) =>
  new Intl.DateTimeFormat('de-DE', { timeZone: 'Europe/Berlin', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })
    .format(at)
    .replace(',', '');
const timesOf = (side: Pick<ShiftSide, 'startTime' | 'endTime' | 'endsNextDay'> | null) =>
  side ? `${side.startTime}–${side.endTime}${side.endsNextDay ? ' (+1)' : ''}` : '–';

/** `LEFT` (review 08, F-01): open or past its deadline, but the person no longer works in the hotel that day. */
export type ConfirmationState = 'INFO' | 'OPEN' | 'EXPIRED' | 'CONFIRMED' | 'CONFIRMED_LATE' | 'SUPERSEDED' | 'LEFT';

const stateOf = (
  row: {
    requiresAcknowledgment: boolean;
    acknowledgedAt: Date | null;
    acknowledgedAfterDeadline: boolean;
    supersededById: string | null;
    deadlineAt: Date | null;
  },
  now: Date,
): ConfirmationState => {
  if (!row.requiresAcknowledgment) return 'INFO';
  if (row.acknowledgedAt) return row.acknowledgedAfterDeadline ? 'CONFIRMED_LATE' : 'CONFIRMED';
  if (row.supersededById) return 'SUPERSEDED';
  return row.deadlineAt && row.deadlineAt.getTime() <= now.getTime() ? 'EXPIRED' : 'OPEN';
};

/** One side of a change as shown to people. */
export interface ShownShift {
  shiftDate: string;
  startTime: string;
  endTime: string;
  endsNextDay: boolean;
  shiftModelName: string | null;
  colour: string | null;
  locationName: string | null;
  locationText: string | null;
  isHomeOffice: boolean;
}

const changeSelect = {
  id: true,
  unitId: true,
  rosterWeekId: true,
  shiftKey: true,
  employeeId: true,
  kind: true,
  changedFields: true,
  requiresAcknowledgment: true,
  deadlineAt: true,
  reminderAt: true,
  acknowledgedAt: true,
  acknowledgedAfterDeadline: true,
  deadlineExpiredAt: true,
  supersededById: true,
  createdAt: true,
  rosterWeek: { select: { weekStart: true } },
  rosterVersion: { select: { versionNo: true, publishedAt: true } },
  previousPublishedShift: {
    select: {
      shiftDate: true,
      startTime: true,
      endTime: true,
      endsNextDay: true,
      shiftModelName: true,
      colour: true,
      locationText: true,
      isHomeOffice: true,
      unitDepartmentId: true,
      location: { select: { name: true } },
    },
  },
  newPublishedShift: {
    select: {
      shiftDate: true,
      startTime: true,
      endTime: true,
      endsNextDay: true,
      shiftModelName: true,
      colour: true,
      locationText: true,
      isHomeOffice: true,
      unitDepartmentId: true,
      location: { select: { name: true } },
    },
  },
} as const;

type ChangeRow = {
  id: string;
  unitId: string;
  rosterWeekId: string;
  shiftKey: string;
  employeeId: string;
  kind: string;
  changedFields: string[];
  requiresAcknowledgment: boolean;
  deadlineAt: Date | null;
  reminderAt: Date | null;
  acknowledgedAt: Date | null;
  acknowledgedAfterDeadline: boolean;
  deadlineExpiredAt: Date | null;
  supersededById: string | null;
  createdAt: Date;
  rosterWeek: { weekStart: Date };
  rosterVersion: { versionNo: number; publishedAt: Date };
  previousPublishedShift: ShownRow | null;
  newPublishedShift: ShownRow | null;
};
type ShownRow = {
  shiftDate: Date;
  startTime: string;
  endTime: string;
  endsNextDay: boolean;
  shiftModelName: string | null;
  colour: string | null;
  locationText: string | null;
  isHomeOffice: boolean;
  unitDepartmentId: string;
  location: { name: string } | null;
};

const shown = (row: ShownRow | null): ShownShift | null =>
  row
    ? {
        shiftDate: dayOf(row.shiftDate),
        startTime: row.startTime,
        endTime: row.endTime,
        endsNextDay: row.endsNextDay,
        shiftModelName: row.shiftModelName,
        colour: row.colour,
        locationName: row.location?.name ?? null,
        locationText: row.locationText,
        isHomeOffice: row.isHomeOffice,
      }
    : null;

export interface ShiftChangeView {
  id: string;
  unitId: string;
  key: string;
  kind: ChangeKind;
  fields: ChangedField[];
  weekStart: string;
  isoWeek: number;
  versionNo: number;
  publishedAt: string;
  day: string;
  before: ShownShift | null;
  after: ShownShift | null;
  requiresAcknowledgment: boolean;
  deadlineAt: string | null;
  reminderAt: string | null;
  acknowledgedAt: string | null;
  state: ConfirmationState;
}

/** The day a change is about: the new shift's, or the old one's for a removed shift. */
const dayOfChange = (row: Pick<ChangeRow, 'newPublishedShift' | 'previousPublishedShift' | 'rosterWeek'>) =>
  dayOf((row.newPublishedShift ?? row.previousPublishedShift)?.shiftDate ?? row.rosterWeek.weekStart);

/** A change with its hotel, person and day, for `leaversOf`. */
const located = (row: ChangeRow) => ({ unitId: row.unitId, employeeId: row.employeeId, day: dayOfChange(row) });

/** Review 09, F-01 (decision 2): a waiting change (open or past its deadline) of a person who has left that day is `LEFT`. */
const leftWhen = (view: ShiftChangeView, left: boolean): ShiftChangeView =>
  left && (view.state === 'OPEN' || view.state === 'EXPIRED') ? { ...view, state: 'LEFT' } : view;

const changeView = (row: ChangeRow, now: Date): ShiftChangeView => {
  const weekStart = dayOf(row.rosterWeek.weekStart);
  const before = shown(row.previousPublishedShift);
  const after = shown(row.newPublishedShift);
  return {
    id: row.id,
    unitId: row.unitId,
    key: row.shiftKey,
    kind: row.kind as ChangeKind,
    fields: row.changedFields as ChangedField[],
    weekStart,
    isoWeek: isoWeekOf(weekStart).week,
    versionNo: row.rosterVersion.versionNo,
    publishedAt: row.rosterVersion.publishedAt.toISOString(),
    day: (after ?? before ?? { shiftDate: weekStart }).shiftDate,
    before,
    after,
    requiresAcknowledgment: row.requiresAcknowledgment,
    deadlineAt: row.deadlineAt?.toISOString() ?? null,
    reminderAt: row.reminderAt?.toISOString() ?? null,
    acknowledgedAt: row.acknowledgedAt?.toISOString() ?? null,
    state: stateOf(row, now),
  };
};

/** The person's own changes still waiting for confirmation, earliest deadline first (EMP-02 banner, Home). */
async function openChangesOf(tx: Tx, employeeId: string, now: Date, unitId?: string): Promise<ShiftChangeView[]> {
  const rows = (await tx.shiftChange.findMany({
    where: {
      employeeId,
      ...(unitId ? { unitId } : {}),
      requiresAcknowledgment: true,
      acknowledgedAt: null,
      supersededById: null,
    },
    orderBy: [{ deadlineAt: 'asc' }, { id: 'asc' }],
    take: 50,
    select: changeSelect,
  })) as ChangeRow[];
  // Review 09, F-01 (decision 2): a change of a day on which the person no longer works in the hotel waits for nobody.
  const left = await leaversOf(tx, rows.map(located));
  return rows.filter((row) => !left(located(row))).map((row) => changeView(row, now));
}

// ── EMP-02: my roster ──────────────────────────────────────────────────────────

export interface PublishedShiftView {
  key: string;
  employeeId: string;
  name: string;
  departmentName: string;
  shiftDate: string;
  startTime: string;
  endTime: string;
  endsNextDay: boolean;
  shiftModelName: string | null;
  colour: string | null;
  locationName: string | null;
  locationText: string | null;
  isHomeOffice: boolean;
  /** R-20: the person's own shift only. */
  internalNote: string | null;
  mine: boolean;
  /** The person's own change of this shift that waits for confirmation. */
  openChangeId: string | null;
}

export interface MyRosterView {
  unitId: string;
  weekStart: string;
  isoYear: number;
  isoWeek: number;
  days: string[];
  /** The latest published version (TIME-02); null while the week is not published. */
  published: { versionNo: number; publishedAt: string } | null;
  /** While not published: the latest published week of the hotel before or after this one, to go to. */
  lastPublishedWeek: string | null;
  shifts: PublishedShiftView[];
  /** The reader's own changes waiting for confirmation in this hotel, any week (the banner). */
  open: ShiftChangeView[];
  /** TIME-55 (decision 4): the reader's weekly development budget in minutes, from their working-time model. */
  developmentBudgetMinutes: number | null;
  /** The hotels whose roster the reader may read, for the switch. */
  hotels: { id: string; shortName: string }[];
}

/** The hotels where the reader may read the published roster. */
async function rosterHotels(tx: Tx, ctx: AuthContext): Promise<{ id: string; shortName: string }[]> {
  const ids = [...ctx.grants.units.keys()].filter((unitId) => ctx.grants.units.get(unitId)?.get(VIEW_PUBLISHED));
  const hotels = [];
  for (const id of ids) if (await can(tx, ctx, VIEW_PUBLISHED, { unitId: id, access: 'read' })) hotels.push(id);
  if (hotels.length === 0) return [];
  return tx.unit.findMany({
    where: { id: { in: hotels }, type: 'HOTEL' },
    orderBy: { shortName: 'asc' },
    select: { id: true, shortName: true },
  });
}

/**
 * EMP-02 (R-2, R-19, R-20): the latest published version of a week of a hotel where the reader holds
 * `roster.view_published`; another hotel answers "not found". Without a hotel named: the reader's only one, or
 * the one their own shifts are in.
 */
export async function myRoster(ctx: AuthContext, input: { weekStart: string; unitId?: string | null }): Promise<MyRosterView> {
  if (mondayOf(input.weekStart) !== input.weekStart) throw invalid('weekStart', 'not_monday', 'A Monday');
  if (input.unitId && !isUuid(input.unitId)) throw notFound();
  return withScope(scopeOf(ctx), async (tx) => {
    const hotels = await rosterHotels(tx, ctx);
    const unitId = input.unitId ?? hotels[0]?.id;
    if (!unitId || !hotels.some((hotel) => hotel.id === unitId)) throw notFound();
    await authorize(tx, ctx, VIEW_PUBLISHED, { unitId, access: 'read' });
    const me = ctx.principal.employeeId ?? null;
    const weekStart = input.weekStart;
    const iso = isoWeekOf(weekStart);
    const week = await tx.rosterWeek.findUnique({ where: { unitId_weekStart: { unitId, weekStart: dateOnly(weekStart) } } });
    const latest = week ? await latestPublished(tx, week) : { version: null, shifts: [] };
    let lastPublishedWeek: string | null = null;
    if (!latest.version) {
      const other = await tx.rosterWeek.findFirst({
        where: { unitId, latestVersionNo: { gt: 0 }, weekStart: { lte: dateOnly(weekStart) } },
        orderBy: { weekStart: 'desc' },
        select: { weekStart: true },
      });
      const later = other
        ? null
        : await tx.rosterWeek.findFirst({
            where: { unitId, latestVersionNo: { gt: 0 } },
            orderBy: { weekStart: 'asc' },
            select: { weekStart: true },
          });
      lastPublishedWeek = other ? dayOf(other.weekStart) : later ? dayOf(later.weekStart) : null;
    }
    const people = latest.shifts.length
      ? await tx.employee.findMany({
          where: { id: { in: [...new Set(latest.shifts.map((s) => s.employeeId))] } },
          select: { id: true, firstName: true, lastName: true },
        })
      : [];
    const names = new Map(people.map((p) => [p.id, `${p.firstName} ${p.lastName}`]));
    const departmentIds = [...new Set(latest.shifts.map((s) => s.unitDepartmentId))];
    const departments = departmentIds.length
      ? await tx.unitDepartment.findMany({
          where: { id: { in: departmentIds } },
          select: { id: true, department: { select: { name: true } } },
        })
      : [];
    const departmentName = new Map(departments.map((d) => [d.id, d.department.name]));
    const locationIds = [...new Set(latest.shifts.map((s) => s.locationId).filter((id): id is string => Boolean(id)))];
    const locations = locationIds.length
      ? await tx.location.findMany({ where: { id: { in: locationIds } }, select: { id: true, name: true } })
      : [];
    const locationName = new Map(locations.map((l) => [l.id, l.name]));
    const open = me ? await openChangesOf(tx, me, ctx.now, unitId) : [];
    const openByKey = new Map(open.map((change) => [change.key, change.id]));
    return {
      unitId,
      weekStart,
      isoYear: iso.year,
      isoWeek: iso.week,
      days: Array.from({ length: 7 }, (_, i) => addDays(weekStart, i)),
      published: latest.version ? { versionNo: latest.version.versionNo, publishedAt: latest.version.publishedAt.toISOString() } : null,
      lastPublishedWeek,
      shifts: latest.shifts.map((side) => {
        const mine = me !== null && side.employeeId === me;
        return {
          key: side.key,
          employeeId: side.employeeId,
          name: names.get(side.employeeId) ?? '',
          departmentName: departmentName.get(side.unitDepartmentId) ?? '',
          shiftDate: side.shiftDate,
          startTime: side.startTime,
          endTime: side.endTime,
          endsNextDay: side.endsNextDay,
          shiftModelName: side.shiftModelName,
          colour: side.colour,
          locationName: side.locationId ? (locationName.get(side.locationId) ?? null) : null,
          locationText: side.locationText,
          isHomeOffice: side.isHomeOffice,
          internalNote: mine ? side.internalNote : null,
          mine,
          openChangeId: mine ? (openByKey.get(side.key) ?? null) : null,
        };
      }),
      open,
      developmentBudgetMinutes: me ? await budgetOf(tx, me, weekStart) : null,
      hotels,
    };
  });
}

/** TIME-55: the budget of the working-time model the person has on the week's Monday (decision 4). */
async function budgetOf(tx: Tx, employeeId: string, weekStart: string): Promise<number | null> {
  const day = dateOnly(weekStart);
  const terms = await tx.employeeTerms.findFirst({
    where: { employeeId, effectiveFrom: { lte: day }, OR: [{ effectiveTo: null }, { effectiveTo: { gt: day } }] },
    select: { workingTimeModelId: true },
  });
  if (!terms) return null;
  const model = await tx.workingTimeModel.findUnique({
    where: { valueId: terms.workingTimeModelId },
    select: { developmentBudgetMinutes: true },
  });
  return model?.developmentBudgetMinutes ?? null;
}

// ── EMP-03: one of my shifts and its change ────────────────────────────────────

export interface MyShiftView {
  key: string;
  unitId: string;
  weekStart: string;
  isoWeek: number;
  /** The shift in the latest version; null when that version removed it. */
  current: (ShownShift & { departmentName: string; internalNote: string | null }) | null;
  versionNo: number;
  publishedAt: string;
  /** The change of this shift waiting for confirmation, else the latest one that named it. */
  change: ShiftChangeView | null;
}

/** EMP-03: one of the reader's own shifts by its key, with its change (R-12). Another person's shift: "not found". */
export async function myShift(ctx: AuthContext, key: string): Promise<MyShiftView> {
  if (!isUuid(key)) throw notFound();
  const me = ctx.principal.employeeId;
  if (!me) throw notFound();
  return withScope(scopeOf(ctx), async (tx) => {
    const seen = await tx.publishedShift.findFirst({
      where: { shiftKey: key, employeeId: me },
      orderBy: { rosterVersion: { versionNo: 'desc' } },
      select: { unitId: true, rosterVersion: { select: { rosterWeekId: true } } },
    });
    const anyChange = seen
      ? null
      : await tx.shiftChange.findFirst({ where: { shiftKey: key, employeeId: me }, select: { unitId: true, rosterWeekId: true } });
    const unitId = seen?.unitId ?? anyChange?.unitId;
    const weekId = seen?.rosterVersion.rosterWeekId ?? anyChange?.rosterWeekId;
    if (!unitId || !weekId) throw notFound();
    if (!(await can(tx, ctx, VIEW_PUBLISHED, { unitId, access: 'read' }))) throw notFound();
    const week = await tx.rosterWeek.findUniqueOrThrow({ where: { id: weekId } });
    const latest = await latestPublished(tx, week);
    if (!latest.version) throw notFound();
    const side = latest.shifts.find((s) => s.key === key && s.employeeId === me) ?? null;
    const changes = (await tx.shiftChange.findMany({
      where: { shiftKey: key, employeeId: me, rosterWeekId: weekId },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: changeSelect,
    })) as ChangeRow[];
    const open = changes.find((row) => row.requiresAcknowledgment && !row.acknowledgedAt && !row.supersededById);
    const change = open ?? changes[0] ?? null;
    // Review 09, F-01 (decision 2): a waiting change of a day the person no longer works there shows as `LEFT`, without "Confirm".
    const left = open ? (await leaversOf(tx, [located(open)]))(located(open)) : false;
    let current: MyShiftView['current'] = null;
    if (side) {
      const department = await tx.unitDepartment.findUnique({
        where: { id: side.unitDepartmentId },
        select: { department: { select: { name: true } } },
      });
      const location = side.locationId ? await tx.location.findUnique({ where: { id: side.locationId }, select: { name: true } }) : null;
      current = {
        shiftDate: side.shiftDate,
        startTime: side.startTime,
        endTime: side.endTime,
        endsNextDay: side.endsNextDay,
        shiftModelName: side.shiftModelName,
        colour: side.colour,
        locationName: location?.name ?? null,
        locationText: side.locationText,
        isHomeOffice: side.isHomeOffice,
        departmentName: department?.department.name ?? '',
        internalNote: side.internalNote,
      };
    } else if (!change) throw notFound();
    const weekStart = dayOf(week.weekStart);
    return {
      key,
      unitId,
      weekStart,
      isoWeek: isoWeekOf(weekStart).week,
      current,
      versionNo: latest.version.versionNo,
      publishedAt: latest.version.publishedAt.toISOString(),
      change: change ? leftWhen(changeView(change, ctx.now), change === open && left) : null,
    };
  });
}

/**
 * EMP-03, Home (R-12): the person confirms their own change. After the deadline it is "confirmed after the
 * deadline" and the roster admins are told; a change replaced by a later publication can no longer be confirmed.
 * Confirming twice answers the confirmation made.
 */
export async function acknowledgeShiftChange(ctx: AuthContext, id: string): Promise<ShiftChangeView> {
  if (ctx.viewAs) throw readOnly();
  if (!isUuid(id)) throw notFound();
  const me = ctx.principal.employeeId;
  if (!me) throw notFound();
  return withScope(scopeOf(ctx), async (tx) => {
    const seen = await tx.shiftChange.findUnique({ where: { id }, select: { unitId: true, employeeId: true } });
    if (!seen || seen.employeeId !== me) throw notFound();
    await authorize(tx, ctx, ACK_OWN, { unitId: seen.unitId, access: 'write' });
    // Review 08, F-13: the change's reminders before the change, the order of the reminder job (it takes its row, then
    // writes the change); so a confirmation at the deadline minute and the expiry wait for each other, never deadlock.
    await tx.$queryRaw`SELECT 1 AS locked FROM reminders WHERE entity_type = 'ShiftChange' AND entity_id = ${id}::uuid FOR UPDATE`;
    await tx.$queryRaw`SELECT 1 AS locked FROM shift_changes WHERE id = ${id}::uuid FOR UPDATE`;
    const row = (await tx.shiftChange.findUniqueOrThrow({ where: { id }, select: changeSelect })) as ChangeRow;
    if (row.acknowledgedAt) return changeView(row, ctx.now);
    if (!row.requiresAcknowledgment) throw noConfirmation();
    if (row.supersededById) throw replaced();
    // Review 09, F-01 (decision 2): a person who no longer works in the hotel on the change's day confirms nothing;
    // refused before anything is written, so no "confirmed late" goes to anyone.
    if ((await leaversOf(tx, [located(row)]))(located(row))) throw leftHotel();
    const late = row.deadlineAt !== null && row.deadlineAt.getTime() <= ctx.now.getTime();
    await tx.shiftChange.update({
      where: { id },
      data: { acknowledgedAt: ctx.now, acknowledgedAfterDeadline: late, version: { increment: 1 } },
    });
    await cancelReminders(tx, 'ShiftChange', id, 'confirmed');
    const day = dayOfChange(row);
    const weekStart = dayOf(row.rosterWeek.weekStart);
    const week = await tx.rosterWeek.findUniqueOrThrow({
      where: { unitId_weekStart: { unitId: row.unitId, weekStart: row.rosterWeek.weekStart } },
      select: { id: true },
    });
    await writeAudit(tx, actorOf(ctx, row.unitId), {
      unitId: row.unitId,
      module: 'roster',
      entityType: 'RosterWeek',
      entityId: week.id,
      action: 'APPROVE',
      changes: [{ field: 'confirmed', old: null, new: `${dayLabel(day)} · ${timesOf(row.newPublishedShift)}${late ? ' · late' : ''}` }],
    });
    if (late) {
      const person = await tx.employee.findUnique({ where: { id: me }, select: { firstName: true, lastName: true } });
      await notify(tx, {
        event: 'roster.ack.late',
        recordType: 'ShiftChange',
        recordId: id,
        unitId: row.unitId,
        recipients: { holders: { right: ACKS_VIEW, unitId: row.unitId } },
        actorUserId: ctx.principal.userId,
        params: {
          person: person ? `${person.firstName} ${person.lastName}` : '',
          day: shortDay(day),
          href: `/admin/roster/acknowledgments?week=${weekStart}`,
        },
        dedupeKey: `roster.ack.late:${id}`,
      });
    }
    return changeView((await tx.shiftChange.findUniqueOrThrow({ where: { id }, select: changeSelect })) as ChangeRow, ctx.now);
  });
}

/** Home's "Open actions": the person's shift changes waiting for confirmation, in every hotel. */
export async function myOpenShiftChanges(ctx: AuthContext): Promise<ShiftChangeView[]> {
  const me = ctx.principal.employeeId;
  if (!me) return [];
  return withScope(scopeOf(ctx), async (tx) => {
    const open = await openChangesOf(tx, me, ctx.now);
    const usable: ShiftChangeView[] = [];
    const allowed = new Map<string, boolean>();
    for (const change of open) {
      if (!allowed.has(change.unitId)) allowed.set(change.unitId, await can(tx, ctx, ACK_OWN, { unitId: change.unitId, access: 'write' }));
      if (allowed.get(change.unitId)) usable.push(change);
    }
    return usable;
  });
}

// ── ADM-06: the confirmations of a week ────────────────────────────────────────

export interface AcknowledgmentRow extends ShiftChangeView {
  name: string;
  reminderSentAt: string | null;
}

export interface AcknowledgmentsView {
  unitId: string;
  weekStart: string;
  isoWeek: number;
  versions: { versionNo: number; publishedAt: string }[];
  rows: AcknowledgmentRow[];
  counts: { open: number; expired: number; confirmed: number };
  /** The rule the deadlines followed, from the latest version. */
  deadline: { mode: string; hours: number | null } | null;
}

export type AcknowledgmentFilter = 'all' | 'open' | 'expired' | 'confirmed';

/** ADM-06: the changes of a week that needed confirmation, with their state (R-11, R-12). */
export async function rosterAcknowledgments(
  ctx: AuthContext,
  unitId: string,
  weekStart: string,
  filter: AcknowledgmentFilter = 'all',
): Promise<AcknowledgmentsView> {
  if (!isUuid(unitId)) throw notFound();
  if (mondayOf(weekStart) !== weekStart) throw invalid('weekStart', 'not_monday', 'A Monday');
  return withScope(scopeOf(ctx), async (tx) => {
    await authorize(tx, ctx, ACKS_VIEW, { unitId, access: 'read' });
    const iso = isoWeekOf(weekStart);
    const week = await tx.rosterWeek.findUnique({ where: { unitId_weekStart: { unitId, weekStart: dateOnly(weekStart) } } });
    if (!week)
      return {
        unitId,
        weekStart,
        isoWeek: iso.week,
        versions: [],
        rows: [],
        counts: { open: 0, expired: 0, confirmed: 0 },
        deadline: null,
      };
    const versions = await tx.rosterVersion.findMany({
      where: { rosterWeekId: week.id },
      orderBy: { versionNo: 'desc' },
      select: { versionNo: true, publishedAt: true, deadlineMode: true, deadlineHours: true },
    });
    // Review 08, F-03 (decision 3): a head lists only the changes of shifts in the departments they head today.
    // Review 09, F-08 (fixes decision 2): by the department of the shift as last published.
    const scope = departmentScopeOf(ctx, unitId, ACKS_VIEW);
    const asked = (await tx.shiftChange.findMany({
      where: { rosterWeekId: week.id, requiresAcknowledgment: true },
      orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
      select: changeSelect,
    })) as ChangeRow[];
    const departmentOf = await publishedDepartmentsOf(tx, asked);
    const changes = asked.filter((row) => withinScope(scope, departmentOf(row)));
    const names = new Map(
      (
        await tx.employee.findMany({
          where: { id: { in: [...new Set(changes.map((c) => c.employeeId))] } },
          select: { id: true, firstName: true, lastName: true },
        })
      ).map((p) => [p.id, `${p.firstName} ${p.lastName}`]),
    );
    const sent = changes.length
      ? await tx.reminder.findMany({
          where: { entityType: 'ShiftChange', entityId: { in: changes.map((c) => c.id) }, purpose: 'reminder', state: 'SENT' },
          select: { entityId: true, sentAt: true },
        })
      : [];
    const sentAt = new Map(sent.map((row) => [row.entityId, row.sentAt]));
    // Review 08, F-01: a change of a person who has left that day waits for nobody; it shows as "left".
    const left = await leaversOf(tx, changes.map(located));
    const all = changes.map((row) => {
      const view = leftWhen(changeView(row, ctx.now), left(located(row)));
      return {
        ...view,
        name: names.get(row.employeeId) ?? '',
        reminderSentAt: sentAt.get(row.id)?.toISOString() ?? null,
      };
    });
    const counts = {
      open: all.filter((r) => r.state === 'OPEN').length,
      expired: all.filter((r) => r.state === 'EXPIRED').length,
      confirmed: all.filter((r) => r.state === 'CONFIRMED' || r.state === 'CONFIRMED_LATE').length,
    };
    const rows = all.filter((r) =>
      filter === 'all'
        ? true
        : filter === 'open'
          ? r.state === 'OPEN'
          : filter === 'expired'
            ? r.state === 'EXPIRED'
            : r.state === 'CONFIRMED' || r.state === 'CONFIRMED_LATE',
    );
    const latest = versions[0];
    return {
      unitId,
      weekStart,
      isoWeek: iso.week,
      versions: versions.map((v) => ({ versionNo: v.versionNo, publishedAt: v.publishedAt.toISOString() })),
      rows,
      counts,
      deadline: latest ? { mode: latest.deadlineMode, hours: latest.deadlineHours } : null,
    };
  });
}

// ── Reminders and access for messages ──────────────────────────────────────────

/** R-11: halfway, a reminder to the person; at the deadline, the mark and the roster admins' alert. */
export const SHIFT_CHANGE_REMINDERS: ReminderSource = {
  async check(tx, reminder, now): Promise<ReminderAnswer> {
    const row = (await tx.shiftChange.findUnique({ where: { id: reminder.entityId }, select: changeSelect })) as ChangeRow | null;
    if (!row) return { skip: 'change not found' };
    if (row.acknowledgedAt) return { skip: 'confirmed' };
    if (row.supersededById) return { skip: 'replaced' };
    const day = dayOfChange(row);
    // Review 08, F-01: a person who has left is not reminded, and nobody is alerted about them.
    if ((await leaversOf(tx, [located(row)]))(located(row))) return { skip: 'left' };
    const deadline = row.deadlineAt ? clock(row.deadlineAt) : '';
    if (reminder.purpose === 'expired') {
      if (!row.deadlineExpiredAt)
        await tx.shiftChange.update({ where: { id: row.id }, data: { deadlineExpiredAt: now, version: { increment: 1 } } });
      const person = await tx.employee.findUnique({ where: { id: row.employeeId }, select: { firstName: true, lastName: true } });
      return {
        event: 'roster.ack.expired',
        params: {
          person: person ? `${person.firstName} ${person.lastName}` : '',
          day: shortDay(day),
          deadline,
          href: `/admin/roster/acknowledgments?week=${dayOf(row.rosterWeek.weekStart)}`,
        },
        recipients: { holders: { right: ACKS_VIEW, unitId: row.unitId } },
      };
    }
    return { event: 'roster.ack.reminder', params: { day: shortDay(day), deadline, href: `/roster/shift/${row.shiftKey}` } };
  },
};

/** Who may see a shift change (messages, the registry): the person it is about, or who follows confirmations. */
export async function shiftChangeAccess(ctx: AuthContext, id: string): Promise<{ unitId: string; href: string; label: string }> {
  if (!isUuid(id)) throw notFound();
  return withScope(scopeOf(ctx), async (tx) => {
    const row = await tx.shiftChange.findUnique({
      where: { id },
      select: { unitId: true, rosterWeekId: true, employeeId: true, shiftKey: true, rosterWeek: { select: { weekStart: true } } },
    });
    if (!row) throw notFound();
    const weekStart = dayOf(row.rosterWeek.weekStart);
    const label = `KW ${isoWeekOf(weekStart).week}`;
    if (row.employeeId === ctx.principal.employeeId && (await can(tx, ctx, VIEW_PUBLISHED, { unitId: row.unitId, access: 'read' })))
      return { unitId: row.unitId, href: `/roster/shift/${row.shiftKey}`, label };
    // Review 08, F-03 (decision 3): who follows confirmations sees a change of their departments only; the fan-out asks
    // this for every recipient, so the alerts (and a message that waited) follow it. Review 09, F-08 (fixes decision
    // 2): the department of the shift as last published, so a shift moved to another department takes its alerts along.
    if (
      (await can(tx, ctx, ACKS_VIEW, { unitId: row.unitId, access: 'read' })) &&
      withinScope(departmentScopeOf(ctx, row.unitId, ACKS_VIEW), (await publishedDepartmentsOf(tx, [row]))(row))
    )
      return { unitId: row.unitId, href: `/admin/roster/acknowledgments?week=${weekStart}`, label };
    throw notFound();
  });
}

/** Who may see a week's publication message: whoever reads its published roster or its draft. */
export async function publishedWeekAccess(ctx: AuthContext, id: string): Promise<{ unitId: string }> {
  if (!isUuid(id)) throw notFound();
  return withScope(scopeOf(ctx), async (tx) => {
    const week = await tx.rosterWeek.findUnique({ where: { id }, select: { unitId: true } });
    if (!week) throw notFound();
    if (
      (await can(tx, ctx, VIEW_PUBLISHED, { unitId: week.unitId, access: 'read' })) ||
      (await can(tx, ctx, VIEW_DRAFT, { unitId: week.unitId, access: 'read' }))
    )
      return { unitId: week.unitId };
    throw notFound();
  });
}
