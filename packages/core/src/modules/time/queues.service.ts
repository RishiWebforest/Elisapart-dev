// Build step 6, part 3 (docs/plans/time-clock-part3.md), slice 3b: who reads a correction. T-40 the queues: the
// hotel's (ADM-09, for who decides for the whole hotel) and a head's departments' (DH-04, their own request listed and
// not decidable), read through the rights engine with the record's department (`scopeFilter`), never through
// `departmentScopeOf` (review 10 section 12, condition 5). A correction's own page (EMP-07, ADM-10): the person, or who
// may decide it; anyone else gets "not found" (R-19). Each row carries what the decision drawer shows: the person's
// employee-caused corrections of that month so far, the threshold, and whether facts reach MAX (T-36, D-6).
import type { CorrectionRequest, Prisma, TimeSource } from '../../generated/prisma/client';
import { withScope, type Tx } from '../../db/scope';
import { berlinDate, berlinDayTime, dateOnly, dayOf } from '../../platform/dates';
import { AppError } from '../../platform/errors';
import { isUuid } from '../../platform/lists';
import { authorize, can, moduleAvailability, scopeFilter, type EntityRule } from '../../platform/rights/engine/authorize';
import { scopeOf } from '../../platform/rights/engine/context';
import type { AuthContext } from '../../platform/rights/engine/types';
import { TIME_CLOCK_SETTINGS } from '../../platform/settings/catalogue';
import { getSetting } from '../../platform/settings/settings.service';
import { correctionViewOf, type CorrectionView } from './corrections.service';
import { versionRow } from './records';
import { monthSpan } from './timesheet.service';

const DECIDE = 'time.correction_decide';
const REQUEST_OWN = 'time.correction_request_own';

/** The corrections of a hotel, per department for a head (DEPARTMENT), all for the management (ALL). */
export const CORRECTION_RULE: EntityRule = {
  unitField: 'unitId',
  departmentField: 'unitDepartmentId',
  subjectField: 'employeeId',
};

const notFound = () => new AppError('NOT_FOUND', 404, 'This record does not exist.');
const outOfScope = () => new AppError('UNIT_OUT_OF_SCOPE', 403, 'This hotel is not in your area.');
const invalid = (field: string, code: string, message: string) =>
  new AppError('VALIDATION_ERROR', 400, message, [{ field, code, message }]);

const AUTOMATIC = ['SYSTEM_FORGOTTEN_PAUSE', 'SYSTEM_STALE_SESSION', 'SYSTEM_LATE_CLOCK_OUT', 'SYSTEM_OFFLINE_CONFLICT'] as const;
const isAutomatic = (c: Pick<CorrectionRequest, 'origin'>) => (AUTOMATIC as readonly string[]).includes(c.origin);

export interface CorrectionRow extends CorrectionView {
  name: string;
  department: string | null;
  automatic: boolean;
  /** The person's own request (a head's on DH-04): listed, never decided by them. */
  own: boolean;
  mayDecide: boolean;
  /** D-6: the person's approved employee-caused corrections of the work day's month in this hotel so far. */
  employeeCausedInMonth: number;
  /** T-36: whether an employee-caused approval reaches MAX (the hotel's time module Live on the work day). */
  countsForMax: boolean;
}

interface Context {
  names: Map<string, string>;
  departments: Map<string, string>;
  counts: Map<string, number>;
  live: Map<string, { stage: string; since: string } | null>;
}

const monthKey = (unitId: string, employeeId: string, workDate: Date) => `${unitId}|${employeeId}|${dayOf(workDate).slice(0, 7)}`;

/** What the rows need besides the correction: names, departments, the month's counts, the hotels' stages. */
async function contextOf(tx: Tx, rows: readonly CorrectionRequest[]): Promise<Context> {
  const people = [...new Set(rows.map((r) => r.employeeId))];
  const departments = [...new Set(rows.map((r) => r.unitDepartmentId).filter((d): d is string => d !== null))];
  const units = [...new Set(rows.map((r) => r.unitId))];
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
  const counts = new Map<string, number>();
  if (people.length) {
    const approved = await tx.$queryRaw<{ unit_id: string; employee_id: string; month: string; n: number }[]>`
      SELECT c.unit_id, c.employee_id, to_char(c.work_date, 'YYYY-MM') AS month, count(*)::int AS n
        FROM correction_requests c
       WHERE c.unit_id = ANY(${units}::uuid[]) AND c.employee_id = ANY(${people}::uuid[]) AND c.state = 'APPROVED' AND c.cause = 'EMPLOYEE'
         AND EXISTS (SELECT 1 FROM time_max_signals s WHERE s.signal_type = 'EMPLOYEE_CAUSED_CORRECTION'
                       AND s.source_entity_type = 'CorrectionRequest' AND s.source_entity_id = c.id)
       GROUP BY c.unit_id, c.employee_id, to_char(c.work_date, 'YYYY-MM')`;
    for (const a of approved) counts.set(`${a.unit_id}|${a.employee_id}|${a.month}`, a.n);
  }
  const stages = await tx.unitModule.findMany({
    where: { unitId: { in: units }, module: 'time' },
    select: { unitId: true, stage: true, stageSince: true },
  });
  const live = new Map<string, { stage: string; since: string } | null>(units.map((u) => [u, null]));
  for (const s of stages) live.set(s.unitId, { stage: s.stage, since: berlinDate(s.stageSince) });
  return { names, departments: departmentNames, counts, live };
}

function rowOf(ctx: AuthContext, c: CorrectionRequest, k: Context, mayDecide: boolean): CorrectionRow {
  const own = ctx.principal.employeeId === c.employeeId;
  const stage = k.live.get(c.unitId);
  return {
    ...correctionViewOf(c),
    name: k.names.get(c.employeeId) ?? '',
    department: c.unitDepartmentId ? (k.departments.get(c.unitDepartmentId) ?? null) : null,
    automatic: isAutomatic(c),
    own,
    mayDecide: mayDecide && !own && !ctx.viewAs && c.state === 'PENDING',
    employeeCausedInMonth: k.counts.get(monthKey(c.unitId, c.employeeId, c.workDate)) ?? 0,
    countsForMax: stage?.stage === 'PRODUCTION' && stage.since <= dayOf(c.workDate),
  };
}

/** A month's moments in Berlin: from its first midnight to the next month's. */
function monthMoments(month: string): { from: Date; to: Date } {
  const span = monthSpan(month);
  const next = new Date(Date.parse(`${span.to}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
  return { from: berlinDayTime(span.from, '00:00'), to: berlinDayTime(next, '00:00') };
}

export type QueueState = 'OPEN' | 'DECIDED' | 'WITHDRAWN';
const QUEUE_STATES: readonly QueueState[] = ['OPEN', 'DECIDED', 'WITHDRAWN'];

export interface QueueFilter {
  state?: QueueState;
  employeeId?: string;
  /** "Nur automatische". */
  automaticOnly?: boolean;
}

export interface QueueTiles {
  open: number;
  openAutomatic: number;
  /** Decided as approved within the month. */
  approvedInMonth: number;
  /** Approved and employee-caused, for work days of the month, in the hotel (T-22's count). */
  employeeCausedInMonth: number;
}

export interface QueueView {
  unitId: string;
  month: string;
  rows: CorrectionRow[];
  tiles: QueueTiles;
  threshold: number;
  people: { employeeId: string; name: string }[];
}

/**
 * Open requests whatever their day; decided ones by the moment of the decision, withdrawn ones by the moment of the
 * withdrawal, within the month.
 */
function stateWhere(state: QueueState, moments: { from: Date; to: Date }): Prisma.CorrectionRequestWhereInput {
  if (state === 'OPEN') return { state: 'PENDING' };
  if (state === 'DECIDED') return { state: { in: ['APPROVED', 'REJECTED'] }, decidedAt: { gte: moments.from, lt: moments.to } };
  return { state: 'WITHDRAWN', updatedAt: { gte: moments.from, lt: moments.to } };
}

async function tilesOf(tx: Tx, visible: Prisma.CorrectionRequestWhereInput, month: string): Promise<QueueTiles> {
  const moments = monthMoments(month);
  const span = monthSpan(month);
  const count = (where: Prisma.CorrectionRequestWhereInput) => tx.correctionRequest.count({ where: { AND: [visible, where] } });
  return {
    open: await count({ state: 'PENDING' }),
    openAutomatic: await count({ state: 'PENDING', origin: { in: [...AUTOMATIC] } }),
    approvedInMonth: await count({ state: 'APPROVED', decidedAt: { gte: moments.from, lt: moments.to } }),
    employeeCausedInMonth: await count({
      state: 'APPROVED',
      cause: 'EMPLOYEE',
      workDate: { gte: dateOnly(span.from), lte: dateOnly(span.to) },
    }),
  };
}

/** T-40 (ADM-09): the hotel's corrections for who decides for the whole hotel. */
export async function correctionsOf(ctx: AuthContext, unitId: string, month: string, filter: QueueFilter = {}): Promise<QueueView> {
  if (!isUuid(unitId)) throw outOfScope();
  const state = filter.state ?? 'OPEN';
  if (!QUEUE_STATES.includes(state)) throw invalid('state', 'unknown', 'Unknown state.');
  if (filter.employeeId !== undefined && !isUuid(filter.employeeId)) throw invalid('employeeId', 'invalid', 'Unknown person.');
  const moments = monthMoments(month);
  return withScope(scopeOf(ctx), async (tx) => {
    const { scopes } = await authorize(tx, ctx, DECIDE, { unitId, access: 'read' });
    if (!scopes.includes('ALL'))
      throw new AppError('PERMISSION_DENIED', 403, "The hotel's corrections are for who decides for the whole hotel.", [
        { field: 'permission', code: DECIDE, message: 'For all records of the hotel.' },
      ]);
    const visible: Prisma.CorrectionRequestWhereInput = { unitId };
    // Review 11 F-24: the person filter lists the people of all the state's rows of the month, so the rows are read
    // once and filtered here.
    const inState = await tx.correctionRequest.findMany({
      where: { AND: [visible, stateWhere(state, moments)] },
      orderBy: [{ workDate: 'asc' }, { createdAt: 'asc' }],
    });
    const listed = inState.filter(
      (c) =>
        (!filter.employeeId || c.employeeId === filter.employeeId) &&
        (!filter.automaticOnly || (AUTOMATIC as readonly string[]).includes(c.origin)),
    );
    const k = await contextOf(tx, inState);
    const decides = await decidesIn(tx, ctx, unitId);
    const rows = listed.map((c) => rowOf(ctx, c, k, decides));
    const people = [...new Map(inState.map((c) => [c.employeeId, rowOf(ctx, c, k, false).name])).entries()]
      .map(([employeeId, name]) => ({ employeeId, name }))
      .sort((a, b) => a.name.localeCompare(b.name));
    return {
      unitId,
      month,
      rows,
      tiles: await tilesOf(tx, visible, month),
      threshold: await getSetting(tx, TIME_CLOCK_SETTINGS.maxThreshold, { unitId, at: ctx.now }),
      people,
    };
  });
}

/**
 * Review 11 F-07 (R-4): a correction is decided only where the time module is usable for the reader (in a hotel whose
 * module is off, the queues and the page still read, and nobody decides).
 */
async function decidesIn(tx: Tx, ctx: AuthContext, unitId: string): Promise<boolean> {
  return (await moduleAvailability(tx, ctx, 'time', unitId)) === 'usable';
}

export interface DepartmentQueueView {
  unitId: string;
  month: string;
  open: CorrectionRow[];
  decided: CorrectionRow[];
  threshold: number;
}

/**
 * T-40 (DH-04): the corrections of the departments a head decides for (the right with DEPARTMENT, given by hand), open
 * and decided within the month; their own request is listed as such and not decidable.
 */
export async function departmentCorrections(ctx: AuthContext, unitId: string, month: string): Promise<DepartmentQueueView> {
  if (!isUuid(unitId)) throw outOfScope();
  const moments = monthMoments(month);
  return withScope(scopeOf(ctx), async (tx) => {
    await authorize(tx, ctx, DECIDE, { unitId, access: 'read' });
    const decides = await decidesIn(tx, ctx, unitId);
    const visible = await scopeFilter(tx, ctx, DECIDE, CORRECTION_RULE, [unitId]);
    // A head's own request in their department is listed like the others; `rowOf` marks it and never lets it be decided.
    const open = await tx.correctionRequest.findMany({
      where: { AND: [visible, { state: 'PENDING' }] },
      orderBy: [{ workDate: 'asc' }, { createdAt: 'asc' }],
    });
    const decided = await tx.correctionRequest.findMany({
      where: { AND: [visible, stateWhere('DECIDED', moments)] },
      orderBy: [{ decidedAt: 'desc' }],
    });
    const k = await contextOf(tx, [...open, ...decided]);
    return {
      unitId,
      month,
      open: open.map((c) => rowOf(ctx, c, k, decides)),
      decided: decided.map((c) => rowOf(ctx, c, k, false)),
      threshold: await getSetting(tx, TIME_CLOCK_SETTINGS.maxThreshold, { unitId, at: ctx.now }),
    };
  });
}

export interface CorrectionDetail {
  correction: CorrectionRow;
  /** The record's entry as it stands now (null for a missing day, or a removed record). */
  record: {
    recordKey: string;
    versionNo: number;
    startAt: Date;
    endAt: Date | null;
    /** Review 11 F-11: who filled the end (ADM-10's "inzwischen"). */
    endSource: TimeSource | null;
    pauses: { pauseKey: string; startAt: Date; endAt: Date | null; endSource: TimeSource | null }[];
  } | null;
  threshold: number;
  mine: boolean;
  /** T-19: the person's own request, while open. */
  mayWithdraw: boolean;
  /** T-35: the person's automatic request, while open and not completed (an offline conflict has its time already). */
  mayComplete: boolean;
  /**
   * Part 4 (P4-5, slice 4d-2): the phone's times of offline conflicts joined to this request, oldest first (the history
   * entries `offlineCapture` the sync wrote); the value has the shape of `requestedValue`.
   */
  offlineCaptures: { value: unknown; receivedAt: Date }[];
}

/** EMP-07 and ADM-10: one correction, to the person it is about, or to who may decide it; else "not found" (R-19). */
export async function correctionDetail(ctx: AuthContext, id: string): Promise<CorrectionDetail> {
  if (!isUuid(id)) throw notFound();
  return withScope(scopeOf(ctx), (tx) => detailIn(tx, ctx, id));
}

/** The file place's view (`CorrectionRequest/attachment`): open while the request waits; the deciders manage it. */
export async function correctionForFiles(
  tx: Tx,
  ctx: AuthContext,
  id: string,
): Promise<{ unitId: string; label: string; href: string; open: boolean; manage: boolean }> {
  if (!isUuid(id)) throw notFound();
  const { correction } = await detailIn(tx, ctx, id);
  return {
    unitId: correction.unitId,
    label: `${correction.number} · ${correction.name}`,
    href: `/time/corrections/${id}`,
    open: correction.state === 'PENDING',
    manage: correction.mayDecide,
  };
}

async function detailIn(tx: Tx, ctx: AuthContext, id: string): Promise<CorrectionDetail> {
  const c = await tx.correctionRequest.findUnique({ where: { id } });
  if (!c) throw notFound();
  const mine = ctx.principal.employeeId === c.employeeId;
  const facts = {
    ownerEmployeeIds: [c.employeeId],
    subjectEmployeeId: c.employeeId,
    departmentIds: c.unitDepartmentId ? [c.unitDepartmentId] : [],
  };
  const asked = mine && (await can(tx, ctx, REQUEST_OWN, { unitId: c.unitId, access: 'read', record: facts }));
  const decides = !mine && (await can(tx, ctx, DECIDE, { unitId: c.unitId, access: 'read', record: facts }));
  if (!asked && !decides) throw notFound();
  const k = await contextOf(tx, [c]);
  const current = c.recordKey
    ? await tx.$queryRaw<{ id: string }[]>`SELECT id FROM time_record_current WHERE record_key = ${c.recordKey}::uuid`
    : [];
  const version = current[0] ? await versionRow(tx, current[0].id) : null;
  const open = c.state === 'PENDING' && !ctx.viewAs;
  return {
    correction: rowOf(ctx, c, k, decides && (await decidesIn(tx, ctx, c.unitId))),
    record: version
      ? {
          recordKey: version.recordKey,
          versionNo: version.versionNo,
          startAt: version.startAt,
          endAt: version.endAt,
          endSource: version.endSource,
          pauses: version.pauses.map((p) => ({
            pauseKey: p.pauseKey,
            startAt: p.startAt,
            endAt: p.endAt,
            endSource: p.endSource,
          })),
        }
      : null,
    threshold: await getSetting(tx, TIME_CLOCK_SETTINGS.maxThreshold, { unitId: c.unitId, at: ctx.now }),
    mine,
    mayWithdraw: mine && open && c.origin === 'EMPLOYEE',
    mayComplete: mine && open && isAutomatic(c) && c.completedAt === null && c.requestedValue === null,
    offlineCaptures: await offlineCapturesOf(tx, c.id),
  };
}

/** P4-5: the phone's times the sync joined to a request (its history, in the request's hotel). */
async function offlineCapturesOf(tx: Tx, id: string): Promise<CorrectionDetail['offlineCaptures']> {
  const entries = await tx.auditEntry.findMany({
    where: { entityType: 'CorrectionRequest', entityId: id, changes: { array_contains: [{ field: 'offlineCapture' }] } },
    orderBy: [{ occurredAt: 'asc' }, { id: 'asc' }],
    select: { occurredAt: true, changes: true },
  });
  return entries.flatMap((e) =>
    (e.changes as { field?: string; new?: unknown }[])
      .filter((change) => change.field === 'offlineCapture')
      .map((change) => ({ value: change.new ?? null, receivedAt: e.occurredAt })),
  );
}

/** The fan-out's question for a correction's messages: may this person open its page? */
export async function correctionMessageAccess(ctx: AuthContext, id: string): Promise<boolean> {
  try {
    await correctionDetail(ctx, id);
    return true;
  } catch (error) {
    if (error instanceof AppError) return false;
    throw error;
  }
}
