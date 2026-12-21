// Build step 6, part 3 (docs/plans/time-clock-part3.md), slice 3b: the months of records. T-37 the person's own month
// (EMP-05, in every hotel where they clock), T-38 the hotel's month for who sees all its records (ADM-08), with a row for
// a published shift without a record ("keine Zeit erfasst", the parallel run with GastroMatic), its CSV (rule EX-6), and
// the day sheet of one record: its versions, pauses and corrections. The current version of a record is the view
// `time_record_current` (voided ones left out), read in the reader's scope.
import type { CorrectionRequest } from '../../generated/prisma/client';
import { withScope, type Tx } from '../../db/scope';
import { csvFile } from '../../platform/csv';
import { berlinDate, dateOnly, dayOf } from '../../platform/dates';
import { AppError } from '../../platform/errors';
import { isUuid } from '../../platform/lists';
import { authorize, can, moduleAvailability, unitsWhere } from '../../platform/rights/engine/authorize';
import { writeAudit, recordSensitiveAccess } from '../../platform/audit/audit.service';
import { actorOf, scopeOf } from '../../platform/rights/engine/context';
import type { AuthContext } from '../../platform/rights/engine/types';
import { correctionViewOf, type CorrectionView } from './corrections.service';
import { publishedShifts, type PublishedShiftFacts } from './shifts';

const VIEW = 'time.records_view';
const EDIT = 'time.records_edit';

export type DayStatus = 'OK' | 'IN_SERVICE' | 'NOTE' | 'CORRECTION_OPEN' | 'NO_TIME' | 'PLANNED';
export type DayMark = 'HOME_OFFICE' | 'AUTO_CLOSED' | 'LATE_CLOCK_OUT' | 'FORGOTTEN_PAUSE' | 'NO_SHIFT_PLANNED' | 'LATE' | 'OFFLINE';

export interface DayRow {
  unitId: string;
  employeeId: string;
  name: string;
  workDate: string;
  /** The record's department, else the shift's. */
  department: string | null;
  recordKey: string | null;
  versionNo: number | null;
  shift: { shiftKey: string; startAt: Date; endAt: Date; modelName: string | null; isHomeOffice: boolean } | null;
  plannedMinutes: number | null;
  startAt: Date | null;
  endAt: Date | null;
  pauseMinutes: number;
  workedMinutes: number | null;
  lateMinutes: number;
  lateBeyondTolerance: boolean;
  marks: DayMark[];
  openCorrections: number;
  /** Slice 3d-1: the open corrections of the day (EMP-05 links to them). */
  corrections: DayCorrection[];
  /** Slice 3d-1: the record's pauses by their key (EMP-06 names a pause by it). */
  pauses: DayPause[];
  status: DayStatus;
  /** Part 4 (T-43, D-6): the phone's sending of an offline press of this record, not reviewed yet ("Prüfen"). */
  offlineReview: { batchId: string; syncedAt: Date } | null;
}

export interface DayCorrection {
  id: string;
  number: string;
  target: string;
  automatic: boolean;
  /** An automatic request the person has not completed yet. */
  toComplete: boolean;
}

export interface DayPause {
  pauseKey: string;
  startAt: Date;
  endAt: Date | null;
}

/** "Bis heute" (decision 2): the published shifts and the worked minutes of the days up to today. */
export interface MonthFigures {
  plannedMinutes: number;
  workedMinutes: number;
  differenceMinutes: number;
}

const invalid = (field: string, code: string, message: string) =>
  new AppError('VALIDATION_ERROR', 400, message, [{ field, code, message }]);
const notFound = () => new AppError('NOT_FOUND', 404, 'This record does not exist.');
const wholeHotel = () =>
  new AppError('PERMISSION_DENIED', 403, 'The records of a hotel are for who sees all of them.', [
    { field: 'permission', code: VIEW, message: 'For all records of the hotel.' },
  ]);

/** A month as `YYYY-MM`: its first and last day. */
export function monthSpan(month: string): { from: string; to: string } {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw invalid('month', 'invalid', 'A month is written as YYYY-MM.');
  const [y, m] = month.split('-').map(Number) as [number, number];
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { from: `${month}-01`, to: `${month}-${String(last).padStart(2, '0')}` };
}

interface CurrentRow {
  id: string;
  record_key: string;
  version_no: number;
  unit_id: string;
  employee_id: string;
  work_date: Date;
  unit_department_id: string | null;
  shift_key: string | null;
  planned_start_at: Date | null;
  planned_end_at: Date | null;
  start_at: Date;
  end_at: Date | null;
  is_home_office: boolean;
  pause_minutes: number;
  worked_minutes: number | null;
  late_minutes: number;
  late_beyond_tolerance: boolean;
  auto_closed: string;
  no_shift_planned: boolean;
  forgotten_pause: boolean;
  captured_offline: boolean;
}

const minutes = (from: Date, to: Date) => Math.max(0, Math.floor((to.getTime() - from.getTime()) / 60_000));

function marksOf(r: CurrentRow): DayMark[] {
  const marks: DayMark[] = [];
  if (r.is_home_office) marks.push('HOME_OFFICE');
  if (r.auto_closed === 'STALE_SESSION') marks.push('AUTO_CLOSED');
  if (r.auto_closed === 'LATE_CLOCK_OUT') marks.push('LATE_CLOCK_OUT');
  if (r.forgotten_pause) marks.push('FORGOTTEN_PAUSE');
  if (r.no_shift_planned) marks.push('NO_SHIFT_PLANNED');
  if (r.late_beyond_tolerance) marks.push('LATE');
  if (r.captured_offline) marks.push('OFFLINE');
  return marks;
}

/**
 * The rows of a month: one per current record, and one per published shift no record of the person belongs to (past:
 * "keine Zeit erfasst"; ahead: planned). Open corrections are counted on their record, a missing day's on that day.
 */
async function daysOf(
  tx: Tx,
  where: { unitIds: string[]; employeeIds?: string[]; span: { from: string; to: string } },
  now: Date,
): Promise<DayRow[]> {
  if (where.unitIds.length === 0) return [];
  const from = dateOnly(where.span.from);
  const to = dateOnly(where.span.to);
  const employees = where.employeeIds;
  const records = await tx.$queryRaw<CurrentRow[]>`
    SELECT r.id, r.record_key, r.version_no, r.unit_id, r.employee_id, r.work_date, r.unit_department_id, r.shift_key,
           r.planned_start_at, r.planned_end_at, r.start_at, r.end_at, r.is_home_office, r.pause_minutes, r.worked_minutes,
           r.late_minutes, r.late_beyond_tolerance, r.auto_closed::text AS auto_closed, r.no_shift_planned, r.captured_offline,
           EXISTS (SELECT 1 FROM time_record_pauses p WHERE p.time_record_id = r.id AND p.auto_closed = 'FORGOTTEN_PAUSE')
             AS forgotten_pause
      FROM time_record_current r
     WHERE r.unit_id = ANY(${where.unitIds}::uuid[]) AND r.work_date BETWEEN ${from} AND ${to}
       AND (${employees ?? null}::uuid[] IS NULL OR r.employee_id = ANY(${employees ?? null}::uuid[]))
     ORDER BY r.work_date, r.start_at`;
  const shifts = await publishedShifts(tx, { unitIds: where.unitIds, ...(employees ? { employeeIds: employees } : {}), days: where.span });
  const open = await tx.correctionRequest.findMany({
    where: {
      unitId: { in: where.unitIds },
      state: 'PENDING',
      workDate: { gte: from, lte: to },
      ...(employees ? { employeeId: { in: employees } } : {}),
    },
    select: {
      id: true,
      number: true,
      target: true,
      origin: true,
      completedAt: true,
      requestedValue: true,
      recordKey: true,
      employeeId: true,
      unitId: true,
      workDate: true,
    },
    orderBy: { createdAt: 'asc' },
  });
  const openOn = new Map<string, DayCorrection[]>();
  for (const c of open) {
    const key = c.recordKey ?? `${c.unitId}|${c.employeeId}|${dayOf(c.workDate)}`;
    const automatic = c.origin.startsWith('SYSTEM_');
    openOn.set(key, [
      ...(openOn.get(key) ?? []),
      {
        id: c.id,
        number: c.number,
        target: c.target,
        automatic,
        toComplete: automatic && c.completedAt === null && c.requestedValue === null,
      },
    ]);
  }
  // T-43: the sendings not reviewed yet that applied a press to one of these records (its version names the event).
  const unreviewed = records.length
    ? await tx.$queryRaw<{ record_key: string; batch_id: string; received_at: Date }[]>`
        SELECT DISTINCT ON (t.record_key) t.record_key, b.id AS batch_id, b.received_at
          FROM time_records t
          JOIN clock_events e ON e.id = t.caused_by_clock_event_id
          JOIN kiosk_sync_batches b ON b.id = e.sync_batch_id
         WHERE t.record_key = ANY(${records.map((r) => r.record_key)}::uuid[]) AND b.reviewed_at IS NULL
         ORDER BY t.record_key, b.received_at DESC`
    : [];
  const reviewOf = new Map(unreviewed.map((u) => [u.record_key, { batchId: u.batch_id, syncedAt: u.received_at }]));
  const pauseRows = records.length
    ? await tx.timeRecordPause.findMany({
        where: { timeRecordId: { in: records.map((r) => r.id) } },
        orderBy: { startAt: 'asc' },
        select: { timeRecordId: true, pauseKey: true, startAt: true, endAt: true },
      })
    : [];
  const pausesOf = new Map<string, DayPause[]>();
  for (const p of pauseRows)
    pausesOf.set(p.timeRecordId, [...(pausesOf.get(p.timeRecordId) ?? []), { pauseKey: p.pauseKey, startAt: p.startAt, endAt: p.endAt }]);
  const people = [...new Set([...records.map((r) => r.employee_id), ...shifts.map((s) => s.employeeId)])];
  const departments = [
    ...new Set([...records.map((r) => r.unit_department_id), ...shifts.map((s) => s.unitDepartmentId)].filter((d): d is string => !!d)),
  ];
  const names = new Map(
    (await tx.employee.findMany({ where: { id: { in: people } }, select: { id: true, firstName: true, lastName: true } })).map((p) => [
      p.id,
      `${p.firstName} ${p.lastName}`,
    ]),
  );
  const departmentNames = new Map(
    (
      await tx.unitDepartment.findMany({ where: { id: { in: departments } }, select: { id: true, department: { select: { name: true } } } })
    ).map((d) => [d.id, d.department.name]),
  );
  const shiftOf = new Map(shifts.map((s) => [s.shiftKey, s]));
  const used = new Set(records.map((r) => r.shift_key).filter((k): k is string => k !== null));
  const shiftView = (s: PublishedShiftFacts) => ({
    shiftKey: s.shiftKey,
    startAt: s.startAt,
    endAt: s.endAt,
    modelName: s.modelName,
    isHomeOffice: s.isHomeOffice,
  });
  const rows: DayRow[] = [];
  for (const r of records) {
    const shift = r.shift_key ? shiftOf.get(r.shift_key) : undefined;
    const marks = marksOf(r);
    const corrections = openOn.get(r.record_key) ?? [];
    const openCorrections = corrections.length;
    rows.push({
      unitId: r.unit_id,
      employeeId: r.employee_id,
      name: names.get(r.employee_id) ?? '',
      workDate: dayOf(r.work_date),
      department: r.unit_department_id ? (departmentNames.get(r.unit_department_id) ?? null) : null,
      recordKey: r.record_key,
      versionNo: r.version_no,
      // A shift since moved shows as last published; one no longer published, as it was at the clock-in.
      shift: shift
        ? shiftView(shift)
        : r.shift_key && r.planned_start_at && r.planned_end_at
          ? { shiftKey: r.shift_key, startAt: r.planned_start_at, endAt: r.planned_end_at, modelName: null, isHomeOffice: r.is_home_office }
          : null,
      plannedMinutes: shift
        ? shift.plannedMinutes
        : r.planned_start_at && r.planned_end_at
          ? minutes(r.planned_start_at, r.planned_end_at)
          : null,
      startAt: r.start_at,
      endAt: r.end_at,
      pauseMinutes: r.pause_minutes,
      workedMinutes: r.worked_minutes,
      lateMinutes: r.late_minutes,
      lateBeyondTolerance: r.late_beyond_tolerance,
      marks,
      openCorrections,
      corrections,
      pauses: pausesOf.get(r.id) ?? [],
      status:
        openCorrections > 0 ? 'CORRECTION_OPEN' : r.end_at === null ? 'IN_SERVICE' : marks.some((m) => m !== 'HOME_OFFICE') ? 'NOTE' : 'OK',
      offlineReview: reviewOf.get(r.record_key) ?? null,
    });
  }
  for (const s of shifts) {
    if (used.has(s.shiftKey)) continue;
    const corrections = openOn.get(`${s.unitId}|${s.employeeId}|${s.day}`) ?? [];
    const openCorrections = corrections.length;
    rows.push({
      unitId: s.unitId,
      employeeId: s.employeeId,
      name: names.get(s.employeeId) ?? '',
      workDate: s.day,
      department: departmentNames.get(s.unitDepartmentId) ?? null,
      recordKey: null,
      versionNo: null,
      shift: shiftView(s),
      plannedMinutes: s.plannedMinutes,
      startAt: null,
      endAt: null,
      pauseMinutes: 0,
      workedMinutes: null,
      lateMinutes: 0,
      lateBeyondTolerance: false,
      marks: [],
      openCorrections,
      corrections,
      pauses: [],
      status: openCorrections > 0 ? 'CORRECTION_OPEN' : s.startAt > now ? 'PLANNED' : 'NO_TIME',
      offlineReview: null,
    });
  }
  return rows.sort(
    (a, b) =>
      a.workDate.localeCompare(b.workDate) ||
      a.name.localeCompare(b.name) ||
      (a.startAt ?? a.shift?.startAt ?? now).getTime() - (b.startAt ?? b.shift?.startAt ?? now).getTime(),
  );
}

/** Decision 2: planned and worked up to today, and the difference; a day ahead does not count yet. */
function figuresOf(rows: readonly DayRow[], today: string): MonthFigures {
  let planned = 0;
  let worked = 0;
  for (const r of rows) {
    if (r.workDate > today) continue;
    if (r.shift && r.plannedMinutes !== null) planned += r.plannedMinutes;
    worked += r.workedMinutes ?? 0;
  }
  return { plannedMinutes: planned, workedMinutes: worked, differenceMinutes: worked - planned };
}

export interface MyRecordsView {
  month: string;
  at: Date;
  /** The hotels the person's records are read in; a row names its hotel when there are several. */
  hotels: { unitId: string; name: string }[];
  days: DayRow[];
  figures: MonthFigures;
}

/** T-37 (TIME-13, EMP-05): the person's own month, in every hotel where they may see their records. */
export async function myRecords(ctx: AuthContext, month: string): Promise<MyRecordsView> {
  const span = monthSpan(month);
  const employeeId = ctx.principal.employeeId;
  const empty: MyRecordsView = {
    month,
    at: ctx.now,
    hotels: [],
    days: [],
    figures: { plannedMinutes: 0, workedMinutes: 0, differenceMinutes: 0 },
  };
  if (!employeeId) return empty;
  return withScope(scopeOf(ctx), async (tx) => {
    const units: string[] = [];
    for (const unitId of unitsWhere(ctx, VIEW).unitIds)
      if ((await moduleAvailability(tx, ctx, 'time', unitId)) === 'usable') units.push(unitId);
    if (units.length === 0) return empty;
    const hotels = await tx.unit.findMany({ where: { id: { in: units } }, select: { id: true, name: true }, orderBy: { name: 'asc' } });
    const days = await daysOf(tx, { unitIds: units, employeeIds: [employeeId], span }, ctx.now);
    // Only the hotels the person has a day in, so a row names its hotel only where it matters.
    const seen = new Set(days.map((d) => d.unitId));
    return {
      month,
      at: ctx.now,
      hotels: hotels.filter((h) => seen.has(h.id)).map((h) => ({ unitId: h.id, name: h.name })),
      days,
      figures: figuresOf(days, berlinDate(ctx.now)),
    };
  });
}

export interface RecordsFilter {
  employeeId?: string;
  /** "Nur mit Hinweisen": a row that is not in order (an open correction, a mark, no time, in service). */
  notesOnly?: boolean;
}

export interface HotelRecordsView {
  unitId: string;
  month: string;
  at: Date;
  days: DayRow[];
  figures: MonthFigures;
  /** The people of the month, for the filter. */
  people: { employeeId: string; name: string }[];
  /** Slice 3d-2: "Zeit ändern" and "Zeit erfassen" (T-24): the edit right in the hotel, not in a view as another person. */
  mayEdit: boolean;
  /** The reader's own employee record: their own rows are never changed by them. */
  selfEmployeeId: string | null;
  /** Part 4 (T-43): ADM-08's tile "Offline erfasst": the rows with an entry the phone kept offline. */
  offlineCaptured: number;
}

async function hotelDays(tx: Tx, ctx: AuthContext, unitId: string, month: string, filter: RecordsFilter): Promise<HotelRecordsView> {
  const span = monthSpan(month);
  if (!isUuid(unitId)) throw new AppError('UNIT_OUT_OF_SCOPE', 403, 'This hotel is not in your area.');
  if (filter.employeeId !== undefined && !isUuid(filter.employeeId)) throw invalid('employeeId', 'invalid', 'Unknown person.');
  const { scopes } = await authorize(tx, ctx, VIEW, { unitId, access: 'read' });
  if (!scopes.includes('ALL')) throw wholeHotel();
  const all = await daysOf(tx, { unitIds: [unitId], span }, ctx.now);
  const people = [...new Map(all.map((d) => [d.employeeId, d.name])).entries()]
    .map(([employeeId, name]) => ({ employeeId, name }))
    .sort((a, b) => a.name.localeCompare(b.name));
  const days = all.filter(
    (d) =>
      (!filter.employeeId || d.employeeId === filter.employeeId) && (!filter.notesOnly || (d.status !== 'OK' && d.status !== 'PLANNED')),
  );
  const mayEdit = !ctx.viewAs && (await can(tx, ctx, EDIT, { unitId, access: 'write' }));
  return {
    unitId,
    month,
    at: ctx.now,
    days,
    figures: figuresOf(days, berlinDate(ctx.now)),
    people,
    mayEdit,
    selfEmployeeId: ctx.principal.employeeId ?? null,
    offlineCaptured: days.filter((d) => d.marks.includes('OFFLINE')).length,
  };
}

/** T-38 (ADM-08): the hotel's month for who sees all its records; filters by person and "Nur mit Hinweisen". */
export async function recordsOf(ctx: AuthContext, unitId: string, month: string, filter: RecordsFilter = {}): Promise<HotelRecordsView> {
  return withScope(scopeOf(ctx), (tx) => hotelDays(tx, ctx, unitId, month, filter));
}

const CSV_HEADERS = {
  de: [
    'Datum',
    'Name',
    'Abteilung',
    'Geplant von',
    'Geplant bis',
    'Geplant (Min.)',
    'Beginn',
    'Ende',
    'Pause (Min.)',
    'Gearbeitet (Min.)',
    'Verspätung (Min.)',
    'Status',
    'Hinweise',
    'Offline erfasst',
  ],
  en: [
    'Date',
    'Name',
    'Department',
    'Planned from',
    'Planned to',
    'Planned (min)',
    'Start',
    'End',
    'Pause (min)',
    'Worked (min)',
    'Late (min)',
    'Status',
    'Notes',
    'Captured offline',
  ],
} as const;

const clockTime = (d: Date | null | undefined) =>
  d ? d.toLocaleTimeString('de-DE', { timeZone: 'Europe/Berlin', hour: '2-digit', minute: '2-digit' }) : '';

/**
 * T-38, rule EX-6: the same rows as a CSV (UTF-8 with its mark, every cell made harmless as a formula), times in Berlin,
 * minutes as whole numbers, so each day's hours can be compared with GastroMatic's.
 */
export async function recordsCsv(
  ctx: AuthContext,
  unitId: string,
  month: string,
  filter: RecordsFilter = {},
  lang: 'de' | 'en' = 'de',
): Promise<{ filename: string; body: Buffer }> {
  const view = await recordsOf(ctx, unitId, month, filter);
  const lines = view.days.map((d) => [
    d.workDate,
    d.name,
    d.department ?? '',
    clockTime(d.shift?.startAt),
    clockTime(d.shift?.endAt),
    d.plannedMinutes === null ? '' : String(d.plannedMinutes),
    clockTime(d.startAt),
    clockTime(d.endAt),
    String(d.pauseMinutes),
    d.workedMinutes === null ? '' : String(d.workedMinutes),
    String(d.lateMinutes),
    d.status,
    d.marks.join(' '),
    d.marks.includes('OFFLINE') ? (lang === 'de' ? 'ja' : 'yes') : '',
  ]);
  // Review 11 F-26 (EX-3, decision 7): the download is in the audit log and the access log, as every data export.
  await withScope(scopeOf(ctx), async (tx) => {
    await writeAudit(tx, actorOf(ctx, unitId), {
      unitId,
      module: 'time',
      entityType: 'Unit',
      entityId: unitId,
      action: 'EXPORT',
      changes: [
        { field: 'kind', old: null, new: 'time-records' },
        { field: 'format', old: null, new: 'CSV' },
        { field: 'month', old: null, new: month },
        { field: 'filters', old: null, new: { ...filter } },
        { field: 'rows', old: null, new: lines.length },
      ],
    });
    await recordSensitiveAccess(tx, {
      unitId,
      userId: ctx.viewAs?.admin?.principal.userId ?? ctx.principal.userId,
      accessType: 'EXPORT',
      entityType: 'Unit',
      entityId: unitId,
      permissionKey: VIEW,
    });
  });
  return { filename: `zeiterfassung-${month}.csv`, body: csvFile([[...CSV_HEADERS[lang]], ...lines]) };
}

export interface DayVersion {
  id: string;
  versionNo: number;
  reason: string;
  createdAt: Date;
  createdBy: string | null;
  correctionNumber: string | null;
  startAt: Date;
  endAt: Date | null;
  startSource: string;
  endSource: string | null;
  pauseMinutes: number;
  workedMinutes: number | null;
  lateMinutes: number;
  lateBeyondTolerance: boolean;
  autoClosed: string;
  pauses: { pauseKey: string; startAt: Date; endAt: Date | null; startSource: string; endSource: string | null; autoClosed: string }[];
}

export interface RecordDayView {
  recordKey: string;
  unitId: string;
  employeeId: string;
  name: string;
  workDate: string;
  department: string | null;
  removed: boolean;
  shift: { startAt: Date; endAt: Date } | null;
  /** Newest first. */
  versions: DayVersion[];
  corrections: CorrectionView[];
  /** "Zeit ändern" (T-24): the edit right in the hotel, not one's own record, not in a view as another person. */
  mayEdit: boolean;
}

/**
 * Review 11 F-22 (R-6): a correction's reasons (the person's and the decision's) show on the day sheet only to the person
 * and to who may decide it, as on its own page (`correctionDetail`); others see its number, state and entry.
 */
async function withReasonsFor(tx: Tx, ctx: AuthContext, c: CorrectionRequest): Promise<CorrectionView> {
  const view = correctionViewOf(c);
  if (ctx.principal.employeeId === c.employeeId) return view;
  const decides = await can(tx, ctx, 'time.correction_decide', {
    unitId: c.unitId,
    access: 'read',
    record: {
      ownerEmployeeIds: [c.employeeId],
      subjectEmployeeId: c.employeeId,
      departmentIds: c.unitDepartmentId ? [c.unitDepartmentId] : [],
    },
  });
  return decides ? view : { ...view, reason: null, decisionReason: null };
}

/** ADM-08's day sheet: every version of the record (who changed what, and why), its pauses and its corrections. */
export async function recordDay(ctx: AuthContext, recordKey: string): Promise<RecordDayView> {
  if (!isUuid(recordKey)) throw notFound();
  return withScope(scopeOf(ctx), async (tx) => {
    const versions = await tx.timeRecord.findMany({
      where: { recordKey },
      orderBy: { versionNo: 'desc' },
      include: { pauses: { orderBy: { startAt: 'asc' } } },
    });
    const latest = versions[0];
    if (!latest) throw notFound();
    const { scopes } = await authorize(tx, ctx, VIEW, {
      unitId: latest.unitId,
      access: 'read',
      detail: true,
      record: { ownerEmployeeIds: [latest.employeeId], subjectEmployeeId: latest.employeeId },
    });
    if (!scopes.includes('ALL')) throw notFound();
    const person = await tx.employee.findUnique({ where: { id: latest.employeeId }, select: { firstName: true, lastName: true } });
    const department = latest.unitDepartmentId
      ? await tx.unitDepartment.findUnique({ where: { id: latest.unitDepartmentId }, select: { department: { select: { name: true } } } })
      : null;
    const authors = await tx.user.findMany({
      where: { id: { in: [...new Set(versions.map((v) => v.createdById).filter((id): id is string => id !== null))] } },
      select: { id: true, displayName: true },
    });
    const authorOf = new Map(authors.map((u) => [u.id, u.displayName]));
    const corrections = await tx.correctionRequest.findMany({ where: { recordKey }, orderBy: { createdAt: 'asc' } });
    const numberOf = new Map(corrections.map((c) => [c.id, c.number]));
    const shown: CorrectionView[] = [];
    for (const c of corrections) shown.push(await withReasonsFor(tx, ctx, c));
    const mayEdit =
      !ctx.viewAs &&
      ctx.principal.employeeId !== latest.employeeId &&
      (await can(tx, ctx, EDIT, {
        unitId: latest.unitId,
        access: 'write',
        record: { requestedByEmployeeId: latest.employeeId, subjectEmployeeId: latest.employeeId },
      }));
    return {
      recordKey,
      unitId: latest.unitId,
      employeeId: latest.employeeId,
      name: person ? `${person.firstName} ${person.lastName}` : '',
      workDate: dayOf(latest.workDate),
      department: department?.department.name ?? null,
      removed: latest.versionReason === 'VOIDED',
      shift: latest.plannedStartAt && latest.plannedEndAt ? { startAt: latest.plannedStartAt, endAt: latest.plannedEndAt } : null,
      versions: versions.map((v) => ({
        id: v.id,
        versionNo: v.versionNo,
        reason: v.versionReason,
        createdAt: v.createdAt,
        createdBy: v.createdById ? (authorOf.get(v.createdById) ?? null) : null,
        correctionNumber: v.causedByCorrectionId ? (numberOf.get(v.causedByCorrectionId) ?? null) : null,
        startAt: v.startAt,
        endAt: v.endAt,
        startSource: v.startSource,
        endSource: v.endSource,
        pauseMinutes: v.pauseMinutes,
        workedMinutes: v.workedMinutes,
        lateMinutes: v.lateMinutes,
        lateBeyondTolerance: v.lateBeyondTolerance,
        autoClosed: v.autoClosed,
        pauses: v.pauses.map((p) => ({
          pauseKey: p.pauseKey,
          startAt: p.startAt,
          endAt: p.endAt,
          startSource: p.startSource,
          endSource: p.endSource,
          autoClosed: p.autoClosed,
        })),
      })),
      corrections: shown,
      mayEdit,
    };
  });
}
