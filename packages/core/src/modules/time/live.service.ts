// Build step 6, part 2 (docs/plans/time-clock-part2.md, rules T-15, T-29, T-30): who is working right now. EMP-04
// (`myTime`), EMP-08 (`colleaguesOf`), ADM-07 (`liveBoardOf`). One read of the open sessions with their open pause,
// open status and the phone they started on; the status follows T-29. Reads only; each in the caller's scope, cut by
// the right that the screen needs (X-18).
import { Prisma } from '../../generated/prisma/client';
import { withScope, type Tx } from '../../db/scope';
import { berlinDate } from '../../platform/dates';
import { AppError } from '../../platform/errors';
import { isUuid } from '../../platform/lists';
import { authorize, can, moduleAvailability, unitsWhere } from '../../platform/rights/engine/authorize';
import { scopeOf } from '../../platform/rights/engine/context';
import { canReveal, protectedField } from '../../platform/rights/engine/fields';
import type { AuthContext } from '../../platform/rights/engine/types';
import { TIME_CLOCK_SETTINGS } from '../../platform/settings/catalogue';
import { getSetting } from '../../platform/settings/settings.service';
import { visibleAssignments } from '../hr/employees.service';
import { whoWorks } from '../roster/presence';
import { stillOpen, type StatusRow } from './presence-store';
import { assertTimeClockOn } from './shared';
import { clockedFor, publishedShifts, type PublishedShiftFacts } from './shifts';

const NOTE_FIELD = 'time.status.outOfHouseNote';
/** The purposes of the clock reminders (T-16), on the `Shift` they are about. */
export const MISSING_START = 'missing-start';
export const MISSING_END = 'missing-end';

export type LiveStatus = 'PAUSE' | 'OUT_OF_HOUSE' | 'TEMPORARY' | 'HOME_OFFICE' | 'IN_SERVICE';
/** The four groups of EMP-08 and the tiles of ADM-07; a temporary status shows in the group beneath it. */
export type LiveGroup = 'IN_SERVICE' | 'PAUSE' | 'HOME_OFFICE' | 'OUT_OF_HOUSE';

export interface OpenSession {
  versionId: string;
  recordKey: string;
  unitId: string;
  employeeId: string;
  startAt: Date;
  isHomeOffice: boolean;
  startSource: string;
  /** The reception phone the session started on, by its name on ADM-18. */
  deviceName: string | null;
  unitDepartmentId: string | null;
  shiftKey: string | null;
  plannedStartAt: Date | null;
  plannedEndAt: Date | null;
  noShiftPlanned: boolean;
  lateMinutes: number;
  lateBeyondTolerance: boolean;
  /** Minutes of the pauses already ended. */
  pauseMinutes: number;
  pauseSince: Date | null;
  status: StatusRow | null;
  /** Part 4 (P4-1): an entry of the session the reception phone kept offline. */
  capturedOffline: boolean;
}

/** The open sessions (current version, no end, not voided) in these hotels, with their open pause and status. */
export async function openSessionsIn(
  tx: Tx,
  unitIds: readonly string[],
  now: Date,
  employeeIds?: readonly string[],
): Promise<OpenSession[]> {
  if (unitIds.length === 0 || employeeIds?.length === 0) return [];
  const rows = await tx.$queryRaw<
    {
      id: string;
      record_key: string;
      unit_id: string;
      employee_id: string;
      start_at: Date;
      is_home_office: boolean;
      start_source: string;
      unit_department_id: string | null;
      shift_key: string | null;
      planned_start_at: Date | null;
      planned_end_at: Date | null;
      no_shift_planned: boolean;
      late_minutes: number;
      late_beyond_tolerance: boolean;
      pause_minutes: number;
      pause_since: Date | null;
      device_name: string | null;
      captured_offline: boolean;
    }[]
  >`
    SELECT t.id, t.record_key, t.unit_id, t.employee_id, t.start_at, t.is_home_office, t.start_source::text AS start_source,
           t.unit_department_id, t.shift_key, t.planned_start_at, t.planned_end_at, t.no_shift_planned, t.late_minutes,
           t.late_beyond_tolerance, t.pause_minutes, t.captured_offline,
           (SELECT p.start_at FROM time_record_pauses p WHERE p.time_record_id = t.id AND p.end_at IS NULL
             ORDER BY p.start_at DESC LIMIT 1) AS pause_since,
           (SELECT d.name FROM time_records f JOIN clock_events ce ON ce.id = f.caused_by_clock_event_id
              JOIN kiosk_devices d ON d.id = ce.kiosk_device_id
             WHERE f.record_key = t.record_key AND f.version_no = 1) AS device_name
    FROM time_records t
    WHERE t.end_at IS NULL AND t.unit_id = ANY(${[...unitIds]}::uuid[])
      ${employeeIds ? Prisma.sql`AND t.employee_id = ANY(${[...employeeIds]}::uuid[])` : Prisma.empty}
      AND t.version_reason <> 'VOIDED'
      AND NOT EXISTS (SELECT 1 FROM time_records n WHERE n.record_key = t.record_key AND n.version_no > t.version_no)
    ORDER BY t.start_at, t.id`;
  const statuses = rows.length
    ? await tx.presenceStatusEntry.findMany({
        where: {
          unitId: { in: [...new Set(rows.map((r) => r.unit_id))] },
          employeeId: { in: rows.map((r) => r.employee_id) },
          endedAt: null,
        },
      })
    : [];
  const statusOf = new Map(statuses.filter((s) => stillOpen(s, now)).map((s) => [`${s.unitId}:${s.employeeId}`, s]));
  // Review 10 F-12 (decision 7): an open record belongs to its shift's department as last published.
  const keys = [...new Set(rows.flatMap((r) => (r.shift_key ? [r.shift_key] : [])))];
  // Review 11 F-33: and its planned end is the shift's as last published (the minute job's close, the board).
  const shiftOf = new Map(
    keys.length > 0
      ? (await publishedShifts(tx, { unitIds: [...new Set(rows.map((r) => r.unit_id))], shiftKeys: keys })).map((f) => [f.shiftKey, f])
      : [],
  );
  return rows.map((r) => ({
    versionId: r.id,
    recordKey: r.record_key,
    unitId: r.unit_id,
    employeeId: r.employee_id,
    startAt: r.start_at,
    isHomeOffice: r.is_home_office,
    startSource: r.start_source,
    deviceName: r.device_name,
    unitDepartmentId: (r.shift_key ? shiftOf.get(r.shift_key)?.unitDepartmentId : undefined) ?? r.unit_department_id,
    shiftKey: r.shift_key,
    plannedStartAt: r.planned_start_at,
    plannedEndAt: (r.shift_key ? shiftOf.get(r.shift_key)?.endAt : undefined) ?? r.planned_end_at,
    noShiftPlanned: r.no_shift_planned,
    lateMinutes: r.late_minutes,
    lateBeyondTolerance: r.late_beyond_tolerance,
    pauseMinutes: r.pause_minutes,
    pauseSince: r.pause_since,
    capturedOffline: r.captured_offline,
    status: statusOf.get(`${r.unit_id}:${r.employee_id}`) ?? null,
  }));
}

/** T-29: Pause while a pause is open; else the open status; else Home-Office in a home-office session; else Im Dienst. */
export function liveOf(session: OpenSession): { status: LiveStatus; group: LiveGroup; sinceAt: Date } {
  if (session.pauseSince) return { status: 'PAUSE', group: 'PAUSE', sinceAt: session.pauseSince };
  const base: LiveGroup = session.isHomeOffice ? 'HOME_OFFICE' : 'IN_SERVICE';
  if (session.status?.kind === 'OUT_OF_HOUSE') return { status: 'OUT_OF_HOUSE', group: 'OUT_OF_HOUSE', sinceAt: session.status.startsAt };
  if (session.status?.kind === 'TEMPORARY') return { status: 'TEMPORARY', group: base, sinceAt: session.status.startsAt };
  return { status: base, group: base, sinceAt: session.startAt };
}

/** Worked minutes of an open session so far, without its pauses (an open pause counts until now). */
export function workedSoFar(session: OpenSession, now: Date): number {
  const open = session.pauseSince ? Math.max(0, now.getTime() - session.pauseSince.getTime()) : 0;
  return Math.max(0, Math.floor((now.getTime() - session.startAt.getTime() - open) / 60_000) - session.pauseMinutes);
}

export interface LiveRow {
  employeeId: string;
  name: string;
  department: string | null;
  status: LiveStatus;
  group: LiveGroup;
  sinceAt: Date;
  /** Where the session started: at the reception phone (its name), in home office, or another way (a correction). */
  where: 'RECEPTION' | 'HOME_OFFICE' | 'OTHER';
  deviceName: string | null;
  statusId: string | null;
  /** A temporary status: its label and end (shown to all). */
  label: string | null;
  labelValueId: string | null;
  endsAt: Date | null;
  /** Out of house: the note and return, when the reader may see them (T-15); else null and `noteHidden`. */
  note: string | null;
  expectedReturnAt: Date | null;
  noteHidden: boolean;
  /** Out of house: who the person let see the note and return (ADM-07 names it); null for any other status. */
  visibility: 'ALL_EMPLOYEES' | 'LEADERSHIP_ONLY' | null;
  isMe: boolean;
}

interface Names {
  people: Map<string, string>;
  departments: Map<string, string>;
}

async function namesOf(tx: Tx, employeeIds: readonly string[], unitDepartmentIds: readonly (string | null)[]): Promise<Names> {
  const people = employeeIds.length
    ? await tx.employee.findMany({
        where: { id: { in: [...new Set(employeeIds)] } },
        select: { id: true, firstName: true, lastName: true },
      })
    : [];
  const ids = [...new Set(unitDepartmentIds.filter((id): id is string => id !== null))];
  const departments = ids.length
    ? await tx.unitDepartment.findMany({ where: { id: { in: ids } }, select: { id: true, department: { select: { name: true } } } })
    : [];
  return {
    people: new Map(people.map((p) => [p.id, `${p.firstName} ${p.lastName}`])),
    departments: new Map(departments.map((d) => [d.id, d.department.name])),
  };
}

/** T-15, OQ-62: the note and return show when the entry is for all, to the person, and with the details right. */
function revealNote(ctx: AuthContext, session: OpenSession): boolean {
  const status = session.status;
  if (status?.kind !== 'OUT_OF_HOUSE') return false;
  if (status.visibility === 'ALL_EMPLOYEES' && !ctx.viewAs) return true;
  return canReveal(ctx, protectedField(NOTE_FIELD), {
    unitId: session.unitId,
    subjectEmployeeId: session.employeeId,
    record: { departmentIds: session.unitDepartmentId ? [session.unitDepartmentId] : [] },
    entityType: 'PresenceStatusEntry',
    entityId: status.id,
  });
}

function rowOf(ctx: AuthContext, session: OpenSession, names: Names): LiveRow {
  const live = liveOf(session);
  const status = session.status;
  const revealed = revealNote(ctx, session);
  const hasNote = status?.kind === 'OUT_OF_HOUSE' && (status.note !== null || status.expectedReturnAt !== null);
  return {
    employeeId: session.employeeId,
    name: names.people.get(session.employeeId) ?? '',
    department: session.unitDepartmentId ? (names.departments.get(session.unitDepartmentId) ?? null) : null,
    ...live,
    where: session.startSource === 'HOME_OFFICE_PHONE' ? 'HOME_OFFICE' : session.startSource === 'KIOSK' ? 'RECEPTION' : 'OTHER',
    deviceName: session.deviceName,
    statusId: status?.id ?? null,
    label: status?.kind === 'TEMPORARY' ? status.label : null,
    labelValueId: status?.kind === 'TEMPORARY' ? status.labelValueId : null,
    endsAt: status?.kind === 'TEMPORARY' ? status.endsAt : null,
    note: revealed ? (status?.note ?? null) : null,
    expectedReturnAt: revealed ? (status?.expectedReturnAt ?? null) : null,
    noteHidden: hasNote && !revealed,
    visibility: status?.kind === 'OUT_OF_HOUSE' ? status.visibility : null,
    isMe: session.employeeId === ctx.principal.employeeId,
  };
}

const byName = <T extends { name: string }>(a: T, b: T) => a.name.localeCompare(b.name, 'de');

export interface UpcomingShift {
  employeeId: string;
  name: string;
  department: string | null;
  startAt: Date;
  endAt: Date;
}

export interface ColleaguesView {
  unitId: string;
  at: Date;
  rows: LiveRow[];
  counts: Record<LiveGroup, number>;
  /** EMP-08 "nobody in": the published roster's next shift today in the hotel. */
  nextShift: UpcomingShift | null;
}

const countGroups = (rows: readonly { group?: LiveGroup }[]): Record<LiveGroup, number> => {
  const counts: Record<LiveGroup, number> = { IN_SERVICE: 0, PAUSE: 0, HOME_OFFICE: 0, OUT_OF_HOUSE: 0 };
  for (const row of rows) if (row.group) counts[row.group] += 1;
  return counts;
};

/** Today's published shifts of people who work in the hotel today (`whoWorks`, review 09 condition 2). */
async function todaysShifts(tx: Tx, unitId: string, today: string): Promise<PublishedShiftFacts[]> {
  const shifts = await publishedShifts(tx, { unitIds: [unitId], days: { from: today, to: today } });
  const works = await whoWorks(
    tx,
    unitId,
    shifts.map((s) => s.employeeId),
    today,
    today,
  );
  return shifts.filter((s) => works(s.employeeId, today));
}

/**
 * T-15 (TIME-28, OQ-7, OQ-62), EMP-08: who holds `time.live_status_view` in a hotel sees the people in service there
 * with status, since when and where. People who are off are not listed.
 */
export async function colleaguesOf(ctx: AuthContext, unitId: string): Promise<ColleaguesView> {
  if (!isUuid(unitId)) throw new AppError('UNIT_OUT_OF_SCOPE', 403, 'This hotel is not in your area.');
  const now = ctx.now;
  return withScope(scopeOf(ctx), async (tx) => {
    await authorize(tx, ctx, 'time.live_status_view', { unitId, access: 'read' });
    // Review 10 F-09: a hotel whose time module is switched off shows no live status, as its pages do.
    await assertTimeClockOn(tx, unitId);
    const sessions = await openSessionsIn(tx, [unitId], now);
    const shifts = (await todaysShifts(tx, unitId, berlinDate(now))).filter((s) => s.startAt > now);
    const names = await namesOf(
      tx,
      [...sessions.map((s) => s.employeeId), ...shifts.map((s) => s.employeeId)],
      [...sessions.map((s) => s.unitDepartmentId), ...shifts.map((s) => s.unitDepartmentId)],
    );
    const rows = sessions.map((s) => rowOf(ctx, s, names)).sort(byName);
    const next = shifts[0];
    return {
      unitId,
      at: now,
      rows,
      counts: countGroups(rows),
      nextShift: next
        ? {
            employeeId: next.employeeId,
            name: names.people.get(next.employeeId) ?? '',
            department: names.departments.get(next.unitDepartmentId) ?? null,
            startAt: next.startAt,
            endAt: next.endAt,
          }
        : null,
    };
  });
}

export type BoardState = LiveStatus | 'PLANNED' | 'MISSING_START';

export interface BoardRow extends Omit<LiveRow, 'status' | 'group' | 'sinceAt' | 'where'> {
  state: BoardState;
  group: LiveGroup | null;
  sinceAt: Date | null;
  where: LiveRow['where'] | null;
  /** The shift of the row: matched to the session, or today's planned one. */
  shift: { shiftKey: string; startAt: Date; endAt: Date; modelName: string | null } | null;
  noShiftPlanned: boolean;
  lateMinutes: number;
  lateBeyondTolerance: boolean;
  /** A session open past its planned end plus `time.reminders.missingEndMinutes`. */
  missingEnd: boolean;
  /** When the person was reminded (a missing start or end), if they were. */
  remindedAt: Date | null;
  /** The number on the person's record, for "Anrufen", when the reader may see that record (E-1); else null. */
  phone: string | null;
  /** Part 3 (slice 3d-2): the open session's record key ("Dienst beenden (Zeitkorrektur)"); null for a planned shift. */
  recordKey: string | null;
  /** Part 4 (slice 4d-2): "seit 06:32 · offline erfasst", an entry of the open session the phone kept offline. */
  capturedOffline: boolean;
}

export interface LiveBoardView {
  unitId: string;
  at: Date;
  rows: BoardRow[];
  counts: Record<LiveGroup, number> & { planned: number; missingStart: number; missingEnd: number };
  /** Whether the reader may set and end statuses here (T-14, "Status manuell setzen"); never while viewing as another person. */
  mayStatus: boolean;
  /** Part 3 (slice 3d-2): "Dienst beenden (Zeitkorrektur)" (T-24): the edit right in the hotel; never while viewing as
   * another person. The reader's own session is refused by the service. */
  mayEnd: boolean;
  /** The hotel's settings the board names: when the reminders go out, and when the portal closes a session. */
  /** `closeGraceMinutes` (review 10 D-2): the portal closes a session with a planned end once that end plus the
   * missing-end reminder and this grace has passed. */
  settings: { missingStartMinutes: number; missingEndMinutes: number; maxOpenHours: number; closeGraceMinutes: number };
}

/**
 * T-30 (ADM-07, decision 2): the live board of one hotel, for who holds `time.live_status_details_view` there for the
 * whole hotel. Everyone in service; everyone with a published shift today who works there that day and has not
 * clocked in ("Dienst ab", or "Kein Dienstbeginn" from start plus `missingStartMinutes`, with the reminder's time);
 * sessions open past their planned end; no shift planned and lateness beyond tolerance marked. People done for the
 * day drop off.
 */
export async function liveBoardOf(ctx: AuthContext, unitId: string): Promise<LiveBoardView> {
  if (!isUuid(unitId)) throw new AppError('UNIT_OUT_OF_SCOPE', 403, 'This hotel is not in your area.');
  const now = ctx.now;
  return withScope(scopeOf(ctx), async (tx) => {
    const { scopes } = await authorize(tx, ctx, 'time.live_status_details_view', { unitId, access: 'read' });
    if (!scopes.includes('ALL'))
      throw new AppError('PERMISSION_DENIED', 403, 'The live board is for who sees the whole hotel.', [
        { field: 'permission', code: 'time.live_status_details_view', message: 'For all records of the hotel.' },
      ]);
    await assertTimeClockOn(tx, unitId);
    const at = { unitId, at: now };
    const missingStart = await getSetting(tx, TIME_CLOCK_SETTINGS.missingStartMinutes, at);
    const missingEndMinutes = await getSetting(tx, TIME_CLOCK_SETTINGS.missingEndMinutes, at);
    const window = await getSetting(tx, TIME_CLOCK_SETTINGS.matchWindowMinutes, at);
    const sessions = await openSessionsIn(tx, [unitId], now);
    const inService = new Set(sessions.map((s) => s.employeeId));
    const today = berlinDate(now);
    const shifts = await todaysShifts(tx, unitId, today);
    // The shifts of the sessions as last published (a shift moved after the clock-in shows its new end).
    const matched = await publishedShifts(tx, {
      unitIds: [unitId],
      shiftKeys: sessions.map((s) => s.shiftKey).filter((k): k is string => k !== null),
    });
    const shiftOf = new Map([...shifts, ...matched].map((s) => [s.shiftKey, s]));
    const waiting: PublishedShiftFacts[] = [];
    const seen = new Set<string>();
    for (const shift of shifts) {
      if (inService.has(shift.employeeId) || seen.has(shift.employeeId)) continue;
      if (await clockedFor(tx, shift, window, now)) continue;
      seen.add(shift.employeeId);
      waiting.push(shift);
    }
    const reminders = await tx.reminder.findMany({
      where: { entityType: 'Shift', entityId: { in: [...shiftOf.keys()] }, state: 'SENT' },
      select: { entityId: true, purpose: true, anchorAt: true, sentAt: true },
    });
    const remindedAt = (shiftKey: string | null, purpose: string, anchor: Date | null): Date | null => {
      if (!shiftKey || !anchor) return null;
      return (
        reminders.find((r) => r.entityId === shiftKey && r.purpose === purpose && r.anchorAt.getTime() === anchor.getTime())?.sentAt ?? null
      );
    };
    const names = await namesOf(
      tx,
      [...sessions.map((s) => s.employeeId), ...waiting.map((s) => s.employeeId)],
      [...sessions.map((s) => s.unitDepartmentId), ...waiting.map((s) => s.unitDepartmentId)],
    );
    // "Anrufen" (plan row 18): the number on the record, only for people whose record the reader may see (E-1).
    const { visible } = await visibleAssignments(tx, ctx, [unitId]);
    const phones = new Map(
      (
        await tx.employee.findMany({
          where: { id: { in: [...names.people.keys()] }, assignments: { some: visible } },
          select: { id: true, phone: true },
        })
      ).map((p) => [p.id, p.phone.trim() || null]),
    );
    const phoneOf = (employeeId: string) => phones.get(employeeId) ?? null;
    const rows: BoardRow[] = sessions.map((session) => {
      const row = rowOf(ctx, session, names);
      const shift = session.shiftKey ? shiftOf.get(session.shiftKey) : undefined;
      const plannedEnd = shift?.endAt ?? session.plannedEndAt;
      const missingEnd = plannedEnd !== null && now.getTime() >= plannedEnd.getTime() + missingEndMinutes * 60_000;
      return {
        ...row,
        state: row.status,
        shift:
          session.shiftKey && session.plannedStartAt && plannedEnd
            ? {
                shiftKey: session.shiftKey,
                startAt: shift?.startAt ?? session.plannedStartAt,
                endAt: plannedEnd,
                modelName: shift?.modelName ?? null,
              }
            : null,
        noShiftPlanned: session.noShiftPlanned,
        lateMinutes: session.lateMinutes,
        lateBeyondTolerance: session.lateBeyondTolerance,
        missingEnd,
        remindedAt: missingEnd ? remindedAt(session.shiftKey, MISSING_END, plannedEnd) : null,
        phone: phoneOf(session.employeeId),
        recordKey: session.recordKey,
        capturedOffline: session.capturedOffline,
      };
    });
    for (const shift of waiting) {
      const missing = now.getTime() >= shift.startAt.getTime() + missingStart * 60_000;
      rows.push({
        employeeId: shift.employeeId,
        name: names.people.get(shift.employeeId) ?? '',
        department: names.departments.get(shift.unitDepartmentId) ?? null,
        state: missing ? 'MISSING_START' : 'PLANNED',
        group: null,
        sinceAt: null,
        where: null,
        deviceName: null,
        statusId: null,
        label: null,
        labelValueId: null,
        endsAt: null,
        note: null,
        expectedReturnAt: null,
        noteHidden: false,
        visibility: null,
        isMe: shift.employeeId === ctx.principal.employeeId,
        shift: { shiftKey: shift.shiftKey, startAt: shift.startAt, endAt: shift.endAt, modelName: shift.modelName },
        noShiftPlanned: false,
        lateMinutes: 0,
        lateBeyondTolerance: false,
        missingEnd: false,
        remindedAt: missing ? remindedAt(shift.shiftKey, MISSING_START, shift.startAt) : null,
        phone: phoneOf(shift.employeeId),
        recordKey: null,
        capturedOffline: false,
      });
    }
    rows.sort(byName);
    const mayStatus = !ctx.viewAs && (await can(tx, ctx, 'time.status_set_manual', { unitId, access: 'write' }));
    const mayEnd = !ctx.viewAs && (await can(tx, ctx, 'time.records_edit', { unitId, access: 'write' }));
    const maxOpenHours = await getSetting(tx, TIME_CLOCK_SETTINGS.maxOpenHours, at);
    const closeGraceMinutes = await getSetting(tx, TIME_CLOCK_SETTINGS.closeGraceMinutes, at);
    return {
      unitId,
      at: now,
      rows,
      counts: {
        ...countGroups(rows.filter((r) => r.group !== null) as { group: LiveGroup }[]),
        planned: rows.filter((r) => r.state === 'PLANNED').length,
        missingStart: rows.filter((r) => r.state === 'MISSING_START').length,
        missingEnd: rows.filter((r) => r.missingEnd).length,
      },
      mayStatus,
      mayEnd,
      settings: { missingStartMinutes: missingStart, missingEndMinutes, maxOpenHours, closeGraceMinutes },
    };
  });
}

export interface MySession {
  unitId: string;
  unitName: string;
  recordKey: string;
  status: LiveStatus;
  sinceAt: Date;
  startAt: Date;
  isHomeOffice: boolean;
  where: LiveRow['where'];
  deviceName: string | null;
  department: string | null;
  shift: { startAt: Date; endAt: Date; modelName: string | null } | null;
  workedMinutes: number;
  pauseSince: Date | null;
  /** The open status, all of it (it is the person's own). */
  statusEntry: {
    id: string;
    kind: 'OUT_OF_HOUSE' | 'TEMPORARY';
    label: string | null;
    labelValueId: string | null;
    note: string | null;
    expectedReturnAt: Date | null;
    visibility: 'ALL_EMPLOYEES' | 'LEADERSHIP_ONLY' | null;
    startsAt: Date;
    endsAt: Date | null;
  } | null;
  maySetStatus: boolean;
}

export interface MyShift {
  unitId: string;
  unitName: string;
  shiftKey: string;
  startAt: Date;
  endAt: Date;
  modelName: string | null;
  department: string | null;
  isHomeOffice: boolean;
}

export interface MyHomeOffice {
  unitId: string;
  unitName: string;
  /** Whether "Im Home-Office beginnen" works now; else why not. */
  canStart: boolean;
  reason: 'IN_SERVICE' | 'NO_SHIFT' | 'TOO_EARLY' | null;
  /** TOO_EARLY: from when it works. */
  from: Date | null;
  shift: MyShift | null;
}

export interface MyTimeView {
  at: Date;
  sessions: MySession[];
  shiftsToday: MyShift[];
  homeOffice: MyHomeOffice[];
  /** Whether the person may set their own status in one of these hotels (EMP-04 shows "Status setzen" then). */
  mayStatus: boolean;
}

/**
 * EMP-04: the person's open sessions (normally one), today's shifts, and whether home office can start now (T-12),
 * in the hotels where they clock their own time and the time module is usable for them.
 */
export async function myTime(ctx: AuthContext): Promise<MyTimeView> {
  const now = ctx.now;
  const employeeId = ctx.principal.employeeId;
  const empty: MyTimeView = { at: now, sessions: [], shiftsToday: [], homeOffice: [], mayStatus: false };
  if (!employeeId) return empty;
  return withScope(scopeOf(ctx), async (tx) => {
    const units: string[] = [];
    for (const unitId of unitsWhere(ctx, 'time.clock_own').unitIds)
      if ((await moduleAvailability(tx, ctx, 'time', unitId)) === 'usable') units.push(unitId);
    if (units.length === 0) return empty;
    const mayStatus = unitsWhere(ctx, 'time.status_set_own').unitIds.some((unitId) => units.includes(unitId));
    const hotelNames = new Map(
      (await tx.unit.findMany({ where: { id: { in: units } }, select: { id: true, name: true } })).map((u) => [u.id, u.name]),
    );
    const today = berlinDate(now);
    const sessions = await openSessionsIn(tx, units, now, [employeeId]);
    const shifts = await publishedShifts(tx, { unitIds: units, employeeIds: [employeeId], days: { from: today, to: today } });
    const names = await namesOf(tx, [], [...sessions.map((s) => s.unitDepartmentId), ...shifts.map((s) => s.unitDepartmentId)]);
    const mine = (s: PublishedShiftFacts): MyShift => ({
      unitId: s.unitId,
      unitName: hotelNames.get(s.unitId) ?? '',
      shiftKey: s.shiftKey,
      startAt: s.startAt,
      endAt: s.endAt,
      modelName: s.modelName,
      department: names.departments.get(s.unitDepartmentId) ?? null,
      isHomeOffice: s.isHomeOffice,
    });
    const own = { ownerEmployeeIds: [employeeId], subjectEmployeeId: employeeId };
    const mySessions: MySession[] = [];
    for (const session of sessions) {
      const live = liveOf(session);
      const shift = session.shiftKey ? shifts.find((s) => s.shiftKey === session.shiftKey) : undefined;
      const status = session.status;
      mySessions.push({
        unitId: session.unitId,
        unitName: hotelNames.get(session.unitId) ?? '',
        recordKey: session.recordKey,
        status: live.status,
        sinceAt: live.sinceAt,
        startAt: session.startAt,
        isHomeOffice: session.isHomeOffice,
        where: session.startSource === 'HOME_OFFICE_PHONE' ? 'HOME_OFFICE' : session.startSource === 'KIOSK' ? 'RECEPTION' : 'OTHER',
        deviceName: session.deviceName,
        department: session.unitDepartmentId ? (names.departments.get(session.unitDepartmentId) ?? null) : null,
        shift:
          session.plannedStartAt && session.plannedEndAt
            ? { startAt: session.plannedStartAt, endAt: shift?.endAt ?? session.plannedEndAt, modelName: shift?.modelName ?? null }
            : null,
        workedMinutes: workedSoFar(session, now),
        pauseSince: session.pauseSince,
        statusEntry: status
          ? {
              id: status.id,
              kind: status.kind,
              label: status.label,
              labelValueId: status.labelValueId,
              note: status.note,
              expectedReturnAt: status.expectedReturnAt,
              visibility: status.visibility,
              startsAt: status.startsAt,
              endsAt: status.endsAt,
            }
          : null,
        maySetStatus: await can(tx, ctx, 'time.status_set_own', { unitId: session.unitId, access: 'write', record: own }),
      });
    }
    const homeOffice: MyHomeOffice[] = [];
    for (const unitId of unitsWhere(ctx, 'time.clock_home_office').unitIds) {
      if (!units.includes(unitId)) continue;
      const unitName = hotelNames.get(unitId) ?? '';
      if (sessions.some((s) => s.unitId === unitId)) {
        homeOffice.push({ unitId, unitName, canStart: false, reason: 'IN_SERVICE', from: null, shift: null });
        continue;
      }
      const matchWindow = await getSetting(tx, TIME_CLOCK_SETTINGS.matchWindowMinutes, { unitId, at: now });
      const homeShifts = shifts.filter((s) => s.unitId === unitId && s.isHomeOffice && s.endAt >= now);
      const open = homeShifts.find((s) => s.startAt.getTime() - matchWindow * 60_000 <= now.getTime());
      if (open) homeOffice.push({ unitId, unitName, canStart: true, reason: null, from: null, shift: mine(open) });
      else if (homeShifts[0])
        homeOffice.push({
          unitId,
          unitName,
          canStart: false,
          reason: 'TOO_EARLY',
          from: new Date(homeShifts[0].startAt.getTime() - matchWindow * 60_000),
          shift: mine(homeShifts[0]),
        });
      else homeOffice.push({ unitId, unitName, canStart: false, reason: 'NO_SHIFT', from: null, shift: null });
    }
    return { at: now, sessions: mySessions, shiftsToday: shifts.map(mine), homeOffice, mayStatus };
  });
}

/**
 * The fan-out's check for a clock message (X-11): a reminder about a published shift (`Shift`, by its key) or a
 * session the portal closed (`TimeRecord`, by its record key) goes to its person only, where they clock their own
 * time and the time module is usable for them.
 */
export async function clockMessageAccess(
  ctx: AuthContext,
  type: 'Shift' | 'TimeRecord',
  id: string,
  /** The right the message's link needs (default: clocking one's own time, the link `/time`). */
  right = 'time.clock_own',
): Promise<boolean> {
  if (!isUuid(id) || !ctx.principal.employeeId) return false;
  const employeeId = ctx.principal.employeeId;
  return withScope(scopeOf(ctx), async (tx) => {
    const found =
      type === 'Shift'
        ? await tx.publishedShift.findFirst({ where: { shiftKey: id }, select: { unitId: true, employeeId: true } })
        : await tx.timeRecord.findFirst({ where: { recordKey: id }, select: { unitId: true, employeeId: true } });
    if (!found || found.employeeId !== employeeId) return false;
    if ((await moduleAvailability(tx, ctx, 'time', found.unitId)) !== 'usable') return false;
    return can(tx, ctx, right, {
      unitId: found.unitId,
      access: 'read',
      record: { ownerEmployeeIds: [employeeId], subjectEmployeeId: employeeId },
    });
  });
}
