// Publishing a roster week (build step 5, part 2; docs/plans/roster.md, rules R-8 to R-13; TIME-03, TIME-05 to
// TIME-07, OQ-12, OQ-22, OQ-51). One publication makes, for each week with something to publish, a version with
// the whole week copied (`published_shifts`) and, from the second version on, what changed for each person against
// the previous one (`shift_changes`): a change of day, start or end, an added and a removed shift need the
// person's confirmation by a deadline; a change of place, model, department, home office or note alone is
// information. Everything in one transaction, or nothing (R-8).
import { withScope, type Tx } from '../../db/scope';
import { writeAudit } from '../../platform/audit/audit.service';
import { berlinDate, dateOnly, dayOf, nextDay } from '../../platform/dates';
import { AppError } from '../../platform/errors';
import { isUuid } from '../../platform/lists';
import { newId } from '../../platform/ids';
import { notify } from '../../platform/notifications/notify';
import { cancelReminders, scheduleReminders, type ReminderStep } from '../../platform/notifications/reminders.service';
import { deliveryRules } from '../../platform/notifications/delivery.service';
import { inQuietPeriod } from '../../platform/notifications/schedule';
import { sameIdAgain } from '../../platform/same-id';
import { ROSTER_SETTINGS } from '../../platform/settings/catalogue';
import { getSetting } from '../../platform/settings/settings.service';
import { authorize, can } from '../../platform/rights/engine/authorize';
import { actorOf, scopeOf } from '../../platform/rights/engine/context';
import type { AuthContext } from '../../platform/rights/engine/types';
import { whoWorks } from './presence';
import { momentOf } from './shift-models.service';
import { isoWeekOf, mondayOf } from './week.service';

const PUBLISH = 'roster.publish';
const DAY = 86_400_000;
const HOUR = 3_600_000;

const notFound = () => new AppError('NOT_FOUND', 404, 'This record does not exist.');
const readOnly = () => new AppError('VIEW_AS_READ_ONLY', 403, 'Nothing can be changed while viewing as another person.');
const conflict = () => new AppError('VERSION_CONFLICT', 409, 'Someone else changed this in the meantime. Please reload.');
const invalid = (field: string, code: string, message: string) =>
  new AppError('VALIDATION_ERROR', 400, 'Some fields are not valid.', [{ field, code, message }]);
const nothing = () => new AppError('NOTHING_TO_PUBLISH', 409, 'Nothing changed since the last publication.');
const weekOver = () => new AppError('INVALID_STATE', 409, 'This week is over; its roster stays as it was planned.');

export type DeadlineMode = 'BEFORE_SHIFT_START' | 'HOURS_BEFORE_SHIFT';
export type ChangeKind = 'ADDED' | 'CHANGED' | 'REMOVED';
/** The parts of a shift a change names. The first three need confirmation (R-9, OQ-51). */
export type ChangedField = 'day' | 'start' | 'end' | 'model' | 'department' | 'location' | 'homeOffice' | 'note';
const ACK_FIELDS: readonly ChangedField[] = ['day', 'start', 'end'];

const addDays = (day: string, days: number) => dayOf(new Date(dateOnly(day).getTime() + days * DAY));
const dayLabel = (day: string) => day.split('-').reverse().join('.');
const shortDay = (day: string) => dayLabel(day).slice(0, 6);
const clock = (at: Date) =>
  new Intl.DateTimeFormat('de-DE', { timeZone: 'Europe/Berlin', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })
    .format(at)
    .replace(',', '');

/** One shift as drafted or as published: what a publication compares. */
export interface ShiftSide {
  key: string;
  employeeId: string;
  shiftDate: string;
  startTime: string;
  endTime: string;
  endsNextDay: boolean;
  plannedMinutes: number;
  shiftModelValueId: string | null;
  shiftModelName: string | null;
  colour: string | null;
  unitDepartmentId: string;
  locationId: string | null;
  locationText: string | null;
  isHomeOffice: boolean;
  internalNote: string | null;
}

export interface ChangeLine {
  kind: ChangeKind;
  key: string;
  employeeId: string;
  before: ShiftSide | null;
  after: ShiftSide | null;
  fields: ChangedField[];
  /** R-9: day, start or end, an added or a removed shift. Whether a deadline is left is decided at publication. */
  needsConfirmation: boolean;
  /** Review 08, F-01: the person no longer works in the hotel that day; nothing is asked and nobody is told. */
  left?: boolean;
}

/** The shift a change is about: the new side, or the old one for a removed shift. */
export function sideOf(line: { before: ShiftSide | null; after: ShiftSide | null }): ShiftSide {
  const side = line.after ?? line.before;
  if (!side) throw new Error('A change has at least one side.');
  return side;
}

/** What changed between two sides of the same shift (R-9). */
export function fieldsChanged(before: ShiftSide, after: ShiftSide): ChangedField[] {
  const fields: ChangedField[] = [];
  if (before.shiftDate !== after.shiftDate) fields.push('day');
  if (before.startTime !== after.startTime) fields.push('start');
  if (before.endTime !== after.endTime || before.endsNextDay !== after.endsNextDay) fields.push('end');
  if (before.shiftModelName !== after.shiftModelName) fields.push('model');
  if (before.unitDepartmentId !== after.unitDepartmentId) fields.push('department');
  if (before.locationId !== after.locationId || before.locationText !== after.locationText) fields.push('location');
  if (before.isHomeOffice !== after.isHomeOffice) fields.push('homeOffice');
  if (before.internalNote !== after.internalNote) fields.push('note');
  return fields;
}

/**
 * The changes of a week against its previous version (R-9). A shift given to another person is removed for the
 * one and added for the other. Days before `today` are not compared: a published week's past days keep their
 * published shifts (R-6), so the new version copies those from the previous one.
 */
export function diffWeek(drafts: readonly ShiftSide[], previous: readonly ShiftSide[], today: string): ChangeLine[] {
  const before = new Map(previous.map((side) => [side.key, side]));
  const after = new Map(drafts.map((side) => [side.key, side]));
  const lines: ChangeLine[] = [];
  const past = (side: ShiftSide) => side.shiftDate < today;
  for (const side of drafts) {
    const old = before.get(side.key);
    if (past(side) && (!old || past(old))) continue;
    if (!old || (old.employeeId !== side.employeeId && past(old))) {
      lines.push({
        kind: 'ADDED',
        key: side.key,
        employeeId: side.employeeId,
        before: null,
        after: side,
        fields: [],
        needsConfirmation: true,
      });
      continue;
    }
    if (old.employeeId !== side.employeeId) {
      lines.push({
        kind: 'REMOVED',
        key: old.key,
        employeeId: old.employeeId,
        before: old,
        after: null,
        fields: [],
        needsConfirmation: true,
      });
      lines.push({
        kind: 'ADDED',
        key: side.key,
        employeeId: side.employeeId,
        before: null,
        after: side,
        fields: [],
        needsConfirmation: true,
      });
      continue;
    }
    const fields = fieldsChanged(old, side);
    if (fields.length === 0) continue;
    lines.push({
      kind: 'CHANGED',
      key: side.key,
      employeeId: side.employeeId,
      before: old,
      after: side,
      fields,
      needsConfirmation: fields.some((field) => ACK_FIELDS.includes(field)),
    });
  }
  for (const old of previous) {
    if (after.has(old.key) || past(old)) continue;
    lines.push({
      kind: 'REMOVED',
      key: old.key,
      employeeId: old.employeeId,
      before: old,
      after: null,
      fields: [],
      needsConfirmation: true,
    });
  }
  return lines.sort(
    (a, b) =>
      sideOf(a).shiftDate.localeCompare(sideOf(b).shiftDate) ||
      sideOf(a).startTime.localeCompare(sideOf(b).startTime) ||
      a.key.localeCompare(b.key),
  );
}

/** The instants a shift runs, Berlin time (for steps 6 and 7, and for deadlines). */
export function plannedTimes(side: Pick<ShiftSide, 'shiftDate' | 'startTime' | 'endTime' | 'endsNextDay'>): { start: Date; end: Date } {
  // Review 08, F-14: a time the clock jumps over counts from the first minute after the jump (`momentOf`).
  return {
    start: momentOf(side.shiftDate, side.startTime),
    end: momentOf(side.endsNextDay ? nextDay(side.shiftDate) : side.shiftDate, side.endTime),
  };
}

export interface DeadlineRule {
  mode: DeadlineMode;
  hours: number | null;
  /** R-11: a window shorter than this gets no reminder. */
  reminderMinWindowHours: number;
}

/**
 * R-10, R-11: the deadline of a change and its reminder. The deadline is the shift's start (the earlier of the old
 * and the new start for a changed shift; the old one for a removed shift) or the chosen hours before it; a deadline
 * already past is the start; a shift that has started needs no confirmation. One reminder halfway through a window
 * of at least the minimum; a reminder that would fall into the quiet period and could only be sent after the
 * deadline goes before the quiet period begins.
 */
export function deadlineOf(
  line: Pick<ChangeLine, 'before' | 'after' | 'needsConfirmation'>,
  rule: DeadlineRule,
  now: Date,
  quiet: { start: string; end: string },
): { requiresAcknowledgment: boolean; deadlineAt: Date | null; reminderAt: Date | null } {
  const starts = [line.before, line.after]
    .filter((side): side is ShiftSide => side !== null)
    .map((side) => plannedTimes(side).start.getTime());
  const start = Math.min(...starts);
  if (!line.needsConfirmation || start <= now.getTime()) return { requiresAcknowledgment: false, deadlineAt: null, reminderAt: null };
  let deadline = rule.mode === 'HOURS_BEFORE_SHIFT' && rule.hours ? start - rule.hours * HOUR : start;
  if (deadline <= now.getTime()) deadline = start;
  const window = deadline - now.getTime();
  let reminder: number | null = window >= rule.reminderMinWindowHours * HOUR ? now.getTime() + Math.floor(window / 2) : null;
  if (reminder !== null && inQuietPeriod(new Date(reminder), quiet)) {
    // The quiet period ends after the deadline: the reminder goes before it begins (flow 01, step 8).
    let end = reminder;
    while (inQuietPeriod(new Date(end), quiet) && end < deadline) end += 15 * 60_000;
    if (end >= deadline) {
      let before = reminder;
      while (inQuietPeriod(new Date(before), quiet) && before > now.getTime()) before -= 15 * 60_000;
      reminder = before > now.getTime() ? before : null;
    }
  }
  return { requiresAcknowledgment: true, deadlineAt: new Date(deadline), reminderAt: reminder === null ? null : new Date(reminder) };
}

const draftSelect = {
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
  shiftModel: { select: { shiftModel: { select: { colour: true } } } },
} as const;

const publishedSelect = {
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
  colour: true,
  unitDepartmentId: true,
  locationId: true,
  locationText: true,
  isHomeOffice: true,
  internalNote: true,
} as const;

type PublishedRow = {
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
  colour: string | null;
  unitDepartmentId: string;
  locationId: string | null;
  locationText: string | null;
  isHomeOffice: boolean;
  internalNote: string | null;
};

export const publishedSide = (row: PublishedRow): ShiftSide & { id: string } => ({
  id: row.id,
  key: row.shiftKey,
  employeeId: row.employeeId,
  shiftDate: dayOf(row.shiftDate),
  startTime: row.startTime,
  endTime: row.endTime,
  endsNextDay: row.endsNextDay,
  plannedMinutes: row.plannedMinutes,
  shiftModelValueId: row.shiftModelValueId,
  shiftModelName: row.shiftModelName,
  colour: row.colour,
  unitDepartmentId: row.unitDepartmentId,
  locationId: row.locationId,
  locationText: row.locationText,
  isHomeOffice: row.isHomeOffice,
  internalNote: row.internalNote,
});

/** The drafts of a week as sides. */
export async function draftSides(tx: Tx, weekId: string): Promise<ShiftSide[]> {
  const rows = await tx.shift.findMany({
    where: { rosterWeekId: weekId },
    select: draftSelect,
    orderBy: [{ shiftDate: 'asc' }, { id: 'asc' }],
  });
  return rows.map((row) => ({
    key: row.shiftKey,
    employeeId: row.employeeId,
    shiftDate: dayOf(row.shiftDate),
    startTime: row.startTime,
    endTime: row.endTime,
    endsNextDay: row.endsNextDay,
    plannedMinutes: row.plannedMinutes,
    shiftModelValueId: row.shiftModelValueId,
    shiftModelName: row.shiftModelName,
    colour: row.shiftModel?.shiftModel?.colour ?? null,
    unitDepartmentId: row.unitDepartmentId,
    locationId: row.locationId,
    locationText: row.locationText,
    isHomeOffice: row.isHomeOffice,
    internalNote: row.internalNote,
  }));
}

/** The shifts of a week's latest version, or none before the first publication. */
export async function latestPublished(
  tx: Tx,
  week: { id: string; latestVersionNo: number },
): Promise<{
  version: { id: string; versionNo: number; publishedAt: Date; publishedById: string } | null;
  shifts: (ShiftSide & { id: string })[];
}> {
  if (week.latestVersionNo === 0) return { version: null, shifts: [] };
  const version = await tx.rosterVersion.findUnique({
    where: { rosterWeekId_versionNo: { rosterWeekId: week.id, versionNo: week.latestVersionNo } },
    select: { id: true, versionNo: true, publishedAt: true, publishedById: true },
  });
  if (!version) return { version: null, shifts: [] };
  const rows = await tx.publishedShift.findMany({
    where: { rosterVersionId: version.id },
    select: publishedSelect,
    orderBy: [{ shiftDate: 'asc' }, { startTime: 'asc' }, { id: 'asc' }],
  });
  return { version, shifts: rows.map(publishedSide) };
}

/** R-6: a week whose Sunday lies before today is over. */
const isPast = (weekStart: string, now: Date) => addDays(weekStart, 7) <= berlinDate(now);

async function deadlineRule(tx: Tx, unitId: string, choice: { deadlineMode?: DeadlineMode; deadlineHours?: number | null }, now: Date) {
  const mode = choice.deadlineMode ?? (await getSetting(tx, ROSTER_SETTINGS.deadlineMode, { unitId, at: now }));
  const hours =
    mode === 'HOURS_BEFORE_SHIFT'
      ? (choice.deadlineHours ?? (await getSetting(tx, ROSTER_SETTINGS.deadlineHours, { unitId, at: now })))
      : null;
  const reminderMinWindowHours = await getSetting(tx, ROSTER_SETTINGS.reminderMinWindowHours, { at: now });
  return { mode, hours, reminderMinWindowHours } satisfies DeadlineRule;
}

/** The accounts of employees (internal, active), for messages and reminders. */
async function accountsOf(tx: Tx, employeeIds: readonly string[]): Promise<Map<string, string>> {
  if (employeeIds.length === 0) return new Map();
  const rows = await tx.user.findMany({
    where: { employeeId: { in: [...new Set(employeeIds)] }, kind: 'INTERNAL', status: 'ACTIVE' },
    select: { id: true, employeeId: true },
  });
  return new Map(rows.filter((row) => row.employeeId).map((row) => [row.employeeId as string, row.id]));
}

async function namesOf(tx: Tx, employeeIds: readonly string[]): Promise<Map<string, string>> {
  const rows = await tx.employee.findMany({
    where: { id: { in: [...new Set(employeeIds)] } },
    select: { id: true, firstName: true, lastName: true },
  });
  return new Map(rows.map((row) => [row.id, `${row.firstName} ${row.lastName}`]));
}

const timesOf = (side: ShiftSide | null) => (side ? `${side.startTime}–${side.endTime}${side.endsNextDay ? ' (+1)' : ''}` : '–');

// ── ADM-04: the preview ────────────────────────────────────────────────────────

export interface PublicationWeekPreview {
  weekId: string | null;
  weekStart: string;
  isoWeek: number;
  /** The week's version as read: publishing names it (R-7). */
  version: number;
  /** The version a publication would make; null when there is nothing to publish. */
  nextVersionNo: number | null;
  latestVersionNo: number;
  first: boolean;
  shiftCount: number;
  changes: Array<{
    kind: ChangeKind;
    key: string;
    employeeId: string;
    name: string;
    day: string;
    before: string;
    after: string;
    beforeModel: string | null;
    afterModel: string | null;
    fields: ChangedField[];
    needsConfirmation: boolean;
  }>;
  /** Open confirmations of earlier versions that this publication replaces (the same shift changes again). */
  replaces: number;
}

export interface PublicationPreview {
  unitId: string;
  weeks: PublicationWeekPreview[];
  /** The hotel's deadline rule (decision 3): the publish dialog may choose hours instead. */
  deadline: { mode: DeadlineMode; hours: number };
  /** Further weeks from this one on with something to publish, to add to the same publication (OQ-12). */
  alsoWeeks: { weekStart: string; isoWeek: number }[];
}

/**
 * Review 08, F-01 (decision 2): a draft shift of a person who no longer works in the hotel that day (after the exit
 * day, deactivated, the assignment ended) is left out of a publication, so a published one goes out as removed; and
 * a change of such a person asks no confirmation and tells nobody (`left`).
 */
async function withoutLeavers(tx: Tx, unitId: string, weekStart: string, drafts: ShiftSide[], previous: readonly ShiftSide[]) {
  const works = await whoWorks(
    tx,
    unitId,
    [...drafts, ...previous].map((side) => side.employeeId),
    weekStart,
    addDays(weekStart, 6),
  );
  return {
    drafts: drafts.filter((side) => works(side.employeeId, side.shiftDate)),
    mark: (lines: ChangeLine[]): ChangeLine[] =>
      lines.map((line) => (works(line.employeeId, sideOf(line).shiftDate) ? line : { ...line, needsConfirmation: false, left: true })),
  };
}

async function weekPreview(tx: Tx, unitId: string, weekStart: string, today: string): Promise<PublicationWeekPreview> {
  const iso = isoWeekOf(weekStart);
  const week = await tx.rosterWeek.findUnique({ where: { unitId_weekStart: { unitId, weekStart: dateOnly(weekStart) } } });
  if (!week)
    return {
      weekId: null,
      weekStart,
      isoWeek: iso.week,
      version: 0,
      nextVersionNo: null,
      latestVersionNo: 0,
      first: true,
      shiftCount: 0,
      changes: [],
      replaces: 0,
    };
  const previous = await latestPublished(tx, week);
  const staffed = await withoutLeavers(tx, unitId, weekStart, await draftSides(tx, week.id), previous.shifts);
  const drafts = staffed.drafts;
  const first = previous.version === null;
  const lines = first ? [] : staffed.mark(diffWeek(drafts, previous.shifts, today));
  const names = await namesOf(tx, [...drafts.map((s) => s.employeeId), ...lines.map((l) => l.employeeId)]);
  const something = first ? drafts.length > 0 : lines.length > 0;
  const replaces = first
    ? 0
    : await tx.shiftChange.count({
        where: {
          rosterWeekId: week.id,
          // Review 08, F-04: only a change that needs confirmation replaces an open one.
          shiftKey: { in: lines.filter((line) => line.needsConfirmation).map((line) => line.key) },
          requiresAcknowledgment: true,
          acknowledgedAt: null,
          supersededById: null,
        },
      });
  return {
    weekId: week.id,
    weekStart,
    isoWeek: iso.week,
    version: week.version,
    nextVersionNo: something ? week.latestVersionNo + 1 : null,
    latestVersionNo: week.latestVersionNo,
    first,
    shiftCount: drafts.length,
    changes: lines.map((line) => ({
      kind: line.kind,
      key: line.key,
      employeeId: line.employeeId,
      name: names.get(line.employeeId) ?? '',
      day: sideOf(line).shiftDate,
      before: timesOf(line.before),
      after: timesOf(line.after),
      beforeModel: line.before?.shiftModelName ?? null,
      afterModel: line.after?.shiftModelName ?? null,
      fields: line.fields,
      needsConfirmation: line.needsConfirmation,
    })),
    replaces,
  };
}

/** ADM-04: what publishing these weeks would do (R-8, R-9), and the deadline rule (R-10). */
export async function publicationPreview(ctx: AuthContext, unitId: string, weekStarts: readonly string[]): Promise<PublicationPreview> {
  if (!isUuid(unitId)) throw notFound();
  const starts = [...new Set(weekStarts)];
  if (starts.length === 0 || starts.length > 6) throw invalid('weeks', 'invalid', 'One to six weeks');
  for (const start of starts) if (mondayOf(start) !== start) throw invalid('weeks', 'not_monday', 'Mondays');
  return withScope(scopeOf(ctx), async (tx) => {
    await authorize(tx, ctx, PUBLISH, { unitId, access: 'write' });
    const today = berlinDate(ctx.now);
    const weeks = [];
    for (const start of starts.sort()) weeks.push(await weekPreview(tx, unitId, start, today));
    const rule = await deadlineRule(tx, unitId, {}, ctx.now);
    const hours = await getSetting(tx, ROSTER_SETTINGS.deadlineHours, { unitId, at: ctx.now });
    // The next five weeks from the first one asked: those with drafts not yet published.
    const from = starts[0] as string;
    const candidates = await tx.rosterWeek.findMany({
      where: {
        unitId,
        weekStart: { gte: dateOnly(mondayOf(today)), lte: dateOnly(addDays(from, 35)) },
        NOT: { weekStart: { in: starts.map(dateOnly) } },
        OR: [{ hasUnpublishedChanges: true }, { latestVersionNo: 0, shifts: { some: {} } }],
      },
      orderBy: { weekStart: 'asc' },
      select: { weekStart: true },
    });
    return {
      unitId,
      weeks,
      deadline: { mode: rule.mode, hours },
      alsoWeeks: candidates.map((row) => ({ weekStart: dayOf(row.weekStart), isoWeek: isoWeekOf(dayOf(row.weekStart)).week })),
    };
  });
}

// ── ADM-04: publishing ─────────────────────────────────────────────────────────

export interface PublishInput {
  unitId: string;
  weeks: { weekId: string; version: number }[];
  deadlineMode?: DeadlineMode;
  deadlineHours?: number | null;
}

export interface PublishedWeek {
  weekId: string;
  weekStart: string;
  versionNo: number;
  changeCount: number;
  ackRequiredCount: number;
}

/**
 * What a publication id made (X-19). Review 08, F-11: only for the same hotel and the same weeks; the id of another
 * hotel's publication, or of one for other weeks, answers "not found".
 */
async function versionsOf(tx: Tx, publicationId: string, asked: { unitId: string; weekIds: readonly string[] }): Promise<PublishedWeek[]> {
  const rows = await tx.rosterVersion.findMany({
    where: { publicationId },
    orderBy: { publishedAt: 'asc' },
    select: {
      unitId: true,
      rosterWeekId: true,
      versionNo: true,
      changeCount: true,
      ackRequiredCount: true,
      rosterWeek: { select: { weekStart: true } },
    },
  });
  if (rows.some((row) => row.unitId !== asked.unitId || !asked.weekIds.includes(row.rosterWeekId))) throw notFound();
  return rows.map((row) => ({
    weekId: row.rosterWeekId,
    weekStart: dayOf(row.rosterWeek.weekStart),
    versionNo: row.versionNo,
    changeCount: row.changeCount,
    ackRequiredCount: row.ackRequiredCount,
  }));
}

/**
 * ADM-04 (R-8 to R-13): publishes one or several weeks of a hotel in one go. Each week names the version it was
 * read with (R-7); a week without anything new is left out; nothing at all answers `NOTHING_TO_PUBLISH`. The same
 * publication id again answers the versions it made (X-19).
 */
export async function publishWeeks(ctx: AuthContext, publicationId: string, input: PublishInput): Promise<PublishedWeek[]> {
  if (ctx.viewAs) throw readOnly();
  if (!isUuid(publicationId) || !isUuid(input.unitId)) throw notFound();
  if (input.weeks.length === 0 || input.weeks.length > 6) throw invalid('weeks', 'invalid', 'One to six weeks');
  if (new Set(input.weeks.map((w) => w.weekId)).size !== input.weeks.length) throw invalid('weeks', 'invalid', 'Each week once');
  if (input.weeks.some((w) => !isUuid(w.weekId))) throw notFound();
  if (input.deadlineMode === 'HOURS_BEFORE_SHIFT' && input.deadlineHours != null && (input.deadlineHours < 1 || input.deadlineHours > 336))
    throw invalid('deadlineHours', 'invalid', '1 to 336 hours');
  return withScope(scopeOf(ctx), async (tx) => {
    await authorize(tx, ctx, PUBLISH, { unitId: input.unitId, access: 'write' });
    const done = await versionsOf(tx, publicationId, { unitId: input.unitId, weekIds: input.weeks.map((w) => w.weekId) });
    if (done.length > 0) return done;
    // The weeks are locked in the order of their ids; then the publication is looked for again.
    const ids = input.weeks.map((w) => w.weekId).sort();
    for (const id of ids) await tx.$queryRaw`SELECT 1 AS locked FROM roster_weeks WHERE id = ${id}::uuid FOR UPDATE`;
    const again = await versionsOf(tx, publicationId, { unitId: input.unitId, weekIds: input.weeks.map((w) => w.weekId) });
    if (again.length > 0) return again;
    const rule = await deadlineRule(tx, input.unitId, input, ctx.now);
    const { quiet } = await deliveryRules(tx, ctx.now);
    const today = berlinDate(ctx.now);
    const made: PublishedWeek[] = [];
    for (const id of ids) {
      const week = await tx.rosterWeek.findUnique({ where: { id } });
      if (!week || week.unitId !== input.unitId) throw notFound();
      const asked = input.weeks.find((w) => w.weekId === id);
      if (!asked || week.version !== asked.version) throw conflict();
      const weekStart = dayOf(week.weekStart);
      if (isPast(weekStart, ctx.now)) throw weekOver();
      const previous = await latestPublished(tx, week);
      const staffed = await withoutLeavers(tx, input.unitId, weekStart, await draftSides(tx, week.id), previous.shifts);
      const drafts = staffed.drafts;
      const first = previous.version === null;
      const lines = first ? [] : staffed.mark(diffWeek(drafts, previous.shifts, today));
      if (first ? drafts.length === 0 : lines.length === 0) continue;
      made.push(await publishOne(tx, ctx, publicationId, week, weekStart, drafts, previous, lines, rule, quiet, today));
    }
    if (made.length === 0) throw nothing();
    return made;
  }).catch((error: unknown) =>
    sameIdAgain(error, () =>
      withScope(scopeOf(ctx), async (tx) => {
        const rows = await versionsOf(tx, publicationId, { unitId: input.unitId, weekIds: input.weeks.map((w) => w.weekId) });
        return rows.length > 0 ? rows : null;
      }),
    ),
  );
}

async function publishOne(
  tx: Tx,
  ctx: AuthContext,
  publicationId: string,
  week: { id: string; unitId: string; latestVersionNo: number },
  weekStart: string,
  drafts: ShiftSide[],
  previous: Awaited<ReturnType<typeof latestPublished>>,
  lines: ChangeLine[],
  rule: DeadlineRule,
  quiet: { start: string; end: string },
  today: string,
): Promise<PublishedWeek> {
  const unitId = week.unitId;
  const versionNo = week.latestVersionNo + 1;
  const versionId = newId();
  // R-6: the past days of a published week keep what was published for them.
  const kept = previous.shifts.filter((side) => side.shiftDate < today);
  const keptKeys = new Set(kept.map((side) => side.key));
  const sides = [...kept, ...drafts.filter((side) => !(previous.version && side.shiftDate < today) && !keptKeys.has(side.key))];
  const timed = lines.map((line) => ({ line, ...deadlineOf(line, rule, ctx.now, quiet) }));
  const ackCount = timed.filter((entry) => entry.requiresAcknowledgment).length;
  await tx.rosterVersion.create({
    data: {
      id: versionId,
      unitId,
      rosterWeekId: week.id,
      versionNo,
      publicationId,
      publishedAt: ctx.now,
      publishedById: ctx.principal.userId,
      deadlineMode: rule.mode,
      deadlineHours: rule.mode === 'HOURS_BEFORE_SHIFT' ? rule.hours : null,
      shiftCount: sides.length,
      changeCount: first(previous) ? sides.length : lines.length,
      ackRequiredCount: ackCount,
    },
  });
  const publishedIds = new Map<string, string>();
  if (sides.length > 0) {
    const rows = sides.map((side) => {
      const id = newId();
      publishedIds.set(side.key, id);
      const times = plannedTimes(side);
      return {
        id,
        unitId,
        rosterVersionId: versionId,
        shiftKey: side.key,
        employeeId: side.employeeId,
        shiftDate: dateOnly(side.shiftDate),
        startTime: side.startTime,
        endTime: side.endTime,
        endsNextDay: side.endsNextDay,
        plannedMinutes: side.plannedMinutes,
        plannedStartAt: times.start,
        plannedEndAt: times.end,
        shiftModelValueId: side.shiftModelValueId,
        shiftModelName: side.shiftModelName,
        colour: side.colour,
        unitDepartmentId: side.unitDepartmentId,
        locationId: side.locationId,
        locationText: side.locationText,
        isHomeOffice: side.isHomeOffice,
        internalNote: side.internalNote,
      };
    });
    await tx.publishedShift.createMany({ data: rows });
  }
  const previousIds = new Map(previous.shifts.map((side) => [side.key, side.id]));
  const accounts = await accountsOf(tx, [...sides.map((s) => s.employeeId), ...lines.map((l) => l.employeeId)]);
  const iso = isoWeekOf(weekStart);
  const changeIds: { id: string; key: string; employeeId: string }[] = [];
  for (const entry of timed) {
    const { line } = entry;
    const id = newId();
    changeIds.push({ id, key: line.key, employeeId: line.employeeId });
    await tx.shiftChange.create({
      data: {
        id,
        unitId,
        rosterWeekId: week.id,
        rosterVersionId: versionId,
        shiftKey: line.key,
        employeeId: line.employeeId,
        kind: line.kind,
        previousPublishedShiftId: line.before ? (previousIds.get(line.before.key) ?? null) : null,
        newPublishedShiftId: line.after ? (publishedIds.get(line.after.key) ?? null) : null,
        changedFields: line.fields,
        requiresAcknowledgment: entry.requiresAcknowledgment,
        deadlineAt: entry.deadlineAt,
        reminderAt: entry.reminderAt,
      },
    });
    // An open confirmation of the same shift for the same person is replaced by this one (R-12), but only by a change
    // of a kind that needs confirmation (review 08, F-04, decision 4): a note or a place changed afterwards leaves it
    // open, with its deadline and reminder, and the person is told it still waits. Review 09, F-03 (decision 4): such a
    // kind replaces it even when the shift has started and the line itself asks nothing any more (R-10), as the
    // preview counts; the person is told the shift changed after it began.
    const open = await tx.shiftChange.findMany({
      where: {
        rosterWeekId: week.id,
        shiftKey: line.key,
        employeeId: line.employeeId,
        id: { not: id },
        supersededById: null,
        acknowledgedAt: null,
        requiresAcknowledgment: true,
      },
      select: { id: true },
    });
    const replacing = line.needsConfirmation ? open : [];
    for (const row of replacing) {
      // Review 08, F-13: the reminders before the change, the order of the reminder job.
      await cancelReminders(tx, 'ShiftChange', row.id, 'superseded');
      await tx.shiftChange.update({ where: { id: row.id }, data: { supersededById: id, version: { increment: 1 } } });
    }
    const stillOpen = !line.needsConfirmation && open.length > 0;
    const afterStart = line.needsConfirmation && !entry.requiresAcknowledgment;
    const day = sideOf(line).shiftDate;
    const account = accounts.get(line.employeeId);
    if (entry.requiresAcknowledgment && entry.deadlineAt) {
      const steps: ReminderStep[] = [];
      if (account && entry.reminderAt) steps.push({ purpose: 'reminder', position: 1, fireAt: entry.reminderAt });
      steps.push({ purpose: 'expired', position: 2, fireAt: entry.deadlineAt });
      await scheduleReminders(
        tx,
        {
          unitId,
          entityType: 'ShiftChange',
          entityId: id,
          template: 'roster-ack',
          anchorAt: entry.deadlineAt,
          recipientUserId: account ?? ctx.principal.userId,
          steps,
        },
        ctx.now,
      );
    }
    // Review 08, F-01: a person who has left is told nothing.
    if (account && !line.left)
      await notify(tx, {
        event: entry.requiresAcknowledgment
          ? 'roster.shift.changed'
          : afterStart
            ? 'roster.shift.changed-started'
            : stillOpen
              ? 'roster.shift.changed-info-open'
              : 'roster.shift.changed-info',
        recordType: 'ShiftChange',
        recordId: id,
        unitId,
        recipients: { users: [account] },
        actorUserId: ctx.principal.userId,
        params: entry.requiresAcknowledgment
          ? {
              day: shortDay(day),
              kind: line.kind.toLowerCase(),
              times: timesOf(line.after),
              deadline: entry.deadlineAt ? clock(entry.deadlineAt) : '',
              href: `/roster/shift/${line.key}`,
            }
          : afterStart
            ? { day: shortDay(day), kind: line.kind.toLowerCase(), times: timesOf(line.after), href: `/roster/shift/${line.key}` }
            : { day: shortDay(day), href: `/roster/shift/${line.key}` },
        dedupeKey: `roster.shift:${id}`,
      });
  }
  if (first(previous)) {
    // R-13: the first publication tells everyone with a shift in the week.
    const users = [...new Set(sides.map((side) => accounts.get(side.employeeId)).filter((id): id is string => Boolean(id)))];
    if (users.length > 0)
      await notify(tx, {
        event: 'roster.week.published',
        recordType: 'RosterWeek',
        recordId: week.id,
        unitId,
        recipients: { users },
        actorUserId: ctx.principal.userId,
        params: {
          week: iso.week,
          from: dayLabel(weekStart).slice(0, 6),
          to: dayLabel(addDays(weekStart, 6)),
          href: `/roster?week=${weekStart}`,
        },
        dedupeKey: `roster.week:${versionId}`,
      });
  }
  await tx.rosterWeek.update({
    where: { id: week.id },
    data: { latestVersionNo: versionNo, hasUnpublishedChanges: false, version: { increment: 1 } },
  });
  await writeAudit(tx, actorOf(ctx, unitId), {
    unitId,
    module: 'roster',
    entityType: 'RosterWeek',
    entityId: week.id,
    action: 'SEND',
    changes: [
      { field: 'published', old: week.latestVersionNo || null, new: versionNo },
      { field: 'confirmationsAsked', old: null, new: ackCount },
      { field: 'deadlineRule', old: null, new: rule.mode === 'HOURS_BEFORE_SHIFT' ? `${rule.hours} h` : 'start' },
    ],
  });
  return { weekId: week.id, weekStart, versionNo, changeCount: first(previous) ? sides.length : lines.length, ackRequiredCount: ackCount };
}

const first = (previous: { version: unknown }) => previous.version === null;

/** Whether the reader may publish in a hotel (ADM-02's button). */
export async function mayPublish(tx: Tx, ctx: AuthContext, unitId: string): Promise<boolean> {
  return !ctx.viewAs && (await can(tx, ctx, PUBLISH, { unitId, access: 'write' }));
}
