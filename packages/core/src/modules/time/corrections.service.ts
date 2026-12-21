// Build step 6, part 3 (docs/plans/time-clock-part3.md, rules T-18 to T-22, T-24, T-35): corrections of time records.
// A person asks to correct one entry of their own record, or a missing day (`requestCorrection`); completes an
// automatic one (`completeCorrection`); withdraws their own until it is decided (`withdrawCorrection`). Who may decide
// approves (as asked or adjusted) or rejects (`decideCorrection`); an approval writes the record's next version
// through `writeRecordVersion` (X-21) in the decision's transaction. Who may change records changes one directly
// (`editRecord`): a correction of origin ADMIN, decided in the same step.
// Locks: the person (`lockEmployee`), then the record rows, then the correction row (then, from slice 3b, the
// approval row). A decision and a withdrawal read the correction for its person, lock the person, then read it again
// under its lock. The MAX ordinal is counted under the person's lock.
import type { CorrectionCause, CorrectionRequest, CorrectionTarget, TimeSource } from '../../generated/prisma/client';
import { isUniqueViolation, violatedConstraint } from '../../db/conflicts';
import { withScope, type Tx } from '../../db/scope';
import { writeAudit } from '../../platform/audit/audit.service';
import { berlinDate, dateOnly, dayOf } from '../../platform/dates';
import { AppError } from '../../platform/errors';
import { newId } from '../../platform/ids';
import { isUuid } from '../../platform/lists';
import { allocateProcessNumber } from '../../platform/numbering/numbering.service';
import { authorize } from '../../platform/rights/engine/authorize';
import { actorOf, scopeOf } from '../../platform/rights/engine/context';
import type { AuthContext } from '../../platform/rights/engine/types';
import { sameIdAgain } from '../../platform/same-id';
import { TIME_CLOCK_SETTINGS } from '../../platform/settings/catalogue';
import { getSetting } from '../../platform/settings/settings.service';
import { acrossHotels, lockEmployee } from '../hr/shared';
import { cancelApproval, closeApproval } from '../../platform/approvals/approvals.service';
import { correctionFact, timeLiveOn } from './automatic';
import { openCorrectionApproval, tellPerson } from './correction-messages';
import { assignmentDepartment, matchShift, worksOn } from './clock.service';
import { contentOf, latenessFor, versionRow, writeRecordVersion, type PauseDraft, type RecordRow, type VersionContent } from './records';
import { lockFilePlace } from '../../platform/files/files.service';
import { publishedShiftByKey } from './shifts';

const REQUEST_OWN = 'time.correction_request_own';
const DECIDE = 'time.correction_decide';
const EDIT = 'time.records_edit';
const REASON_MAX = 500;

export const CORRECTION_TARGETS = [
  'WORK_START',
  'WORK_END',
  'PAUSE_START',
  'PAUSE_END',
  'ADD_PAUSE',
  'REMOVE_PAUSE',
  'MISSING_RECORD',
  'REMOVE_RECORD',
] as const;
/** The targets a person may ask for (`RECORD`, several entries at once, is the admin's change only). */
export type RequestTarget = (typeof CORRECTION_TARGETS)[number];
export const CORRECTION_CAUSES = ['EMPLOYEE', 'TECHNICAL', 'ADMIN'] as const;
export const DECISION_OUTCOMES = ['APPROVE', 'APPROVE_ADJUSTED', 'REJECT'] as const;
export type DecisionOutcome = (typeof DECISION_OUTCOMES)[number];

// ── Errors ──
const notFound = () => new AppError('NOT_FOUND', 404, 'This record does not exist.');
const invalid = (field: string, code: string, message: string) =>
  new AppError('VALIDATION_ERROR', 400, message, [{ field, code, message }]);
const state = (code: string, message: string) => new AppError('INVALID_STATE', 409, message, [{ field: 'state', code, message }]);
const alreadyDecided = () => new AppError('ALREADY_DECIDED', 409, 'This request has already been decided or withdrawn.');
const versionConflict = () => new AppError('VERSION_CONFLICT', 409, 'Someone else changed this in the meantime. Please reload.');
const reasonRequired = () => new AppError('REASON_REQUIRED', 422, 'Please give a reason.');
const noEmployee = () => new AppError('PERMISSION_DENIED', 403, 'Only a person with an employee record asks for corrections.');

// ── Values (kept as JSON, times as ISO strings) ──

/** One session as a correction sees it: its start, end and pauses. */
interface Session {
  startAt: Date;
  endAt: Date | null;
  pauses: PauseDraft[];
}
type Json = Record<string, unknown>;

const iso = (d: Date | null) => (d ? d.toISOString() : null);
const sessionJson = (s: Session) => ({
  startAt: iso(s.startAt),
  endAt: iso(s.endAt),
  pauses: s.pauses.map((p) => ({ ...(p.pauseKey ? { pauseKey: p.pauseKey } : {}), startAt: iso(p.startAt), endAt: iso(p.endAt) })),
});

/** A JSON value as text with its keys in order (jsonb gives keys back in its own order). */
const canonical = (value: unknown): string =>
  JSON.stringify(value, (_key, v: unknown) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v as Json).sort(([a], [b]) => a.localeCompare(b)))
      : v,
  );

function timeOf(raw: unknown, field: string): Date {
  const at = typeof raw === 'string' ? new Date(raw) : null;
  if (!at || Number.isNaN(at.getTime())) throw invalid(field, 'invalid', 'This is not a time.');
  return at;
}
const objectOf = (raw: unknown, field: string): Json => {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw invalid(field, 'invalid', 'This value has the wrong shape.');
  return raw as Json;
};
function pausesOf(raw: unknown, field: string): { startAt: Date; endAt: Date }[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) throw invalid(field, 'invalid', 'The pauses are a list.');
  return raw.map((p, i) => {
    const o = objectOf(p, `${field}.${i}`);
    return { startAt: timeOf(o.startAt, `${field}.${i}.startAt`), endAt: timeOf(o.endAt, `${field}.${i}.endAt`) };
  });
}

/** What the request asks for, parsed for its target. */
type Ask =
  | { kind: 'time'; at: Date }
  | { kind: 'pause'; startAt: Date; endAt: Date }
  | { kind: 'none' }
  | { kind: 'day'; startAt: Date; endAt: Date; pauses: { startAt: Date; endAt: Date }[] };

function askOf(target: RequestTarget, raw: unknown, field = 'requestedValue'): Ask {
  const o = objectOf(raw, field);
  switch (target) {
    case 'WORK_START':
    case 'WORK_END':
    case 'PAUSE_START':
    case 'PAUSE_END':
      return { kind: 'time', at: timeOf(o.at, `${field}.at`) };
    case 'ADD_PAUSE':
      return { kind: 'pause', startAt: timeOf(o.startAt, `${field}.startAt`), endAt: timeOf(o.endAt, `${field}.endAt`) };
    case 'REMOVE_PAUSE':
    case 'REMOVE_RECORD':
      return { kind: 'none' };
    case 'MISSING_RECORD':
      return {
        kind: 'day',
        startAt: timeOf(o.startAt, `${field}.startAt`),
        endAt: timeOf(o.endAt, `${field}.endAt`),
        pauses: pausesOf(o.pauses, `${field}.pauses`),
      };
  }
}

const askJson = (ask: Ask): Json => {
  switch (ask.kind) {
    case 'time':
      return { at: iso(ask.at) };
    case 'pause':
      return { startAt: iso(ask.startAt), endAt: iso(ask.endAt) };
    case 'none':
      return {};
    case 'day':
      return {
        startAt: iso(ask.startAt),
        endAt: iso(ask.endAt),
        pauses: ask.pauses.map((p) => ({ startAt: iso(p.startAt), endAt: iso(p.endAt) })),
      };
  }
};

/**
 * Review 11 F-16: a record's department as it stands: an open record's follows its shift as last published (as the
 * live reads and the version that closes it); a closed record keeps its own.
 */
async function departmentNow(tx: Tx, current: RecordRow): Promise<string | null> {
  if (current.endAt !== null || !current.shiftKey) return current.unitDepartmentId;
  return (await publishedShiftByKey(tx, current.unitId, current.shiftKey))?.unitDepartmentId ?? current.unitDepartmentId;
}

/** The entry a request is about, as the record has it now (null: nothing there yet, an added pause or a missing day). */
function originalOf(current: Session | null, target: CorrectionTarget, pauseKey: string | null): Json | null {
  if (!current) return null;
  const pause = pauseKey ? current.pauses.find((p) => p.pauseKey === pauseKey) : undefined;
  switch (target) {
    case 'WORK_START':
      return { at: iso(current.startAt) };
    case 'WORK_END':
      return { at: iso(current.endAt) };
    case 'PAUSE_START':
      return pause ? { at: iso(pause.startAt) } : null;
    case 'PAUSE_END':
      return pause ? { at: iso(pause.endAt) } : null;
    case 'REMOVE_PAUSE':
      return pause ? { startAt: iso(pause.startAt), endAt: iso(pause.endAt) } : null;
    case 'ADD_PAUSE':
    case 'MISSING_RECORD':
      return null;
    case 'REMOVE_RECORD':
    case 'RECORD':
      return sessionJson(current);
  }
}

/**
 * Review 11 F-03 (D-3): a pause the portal closed at the session's end (its end set by the portal at that moment: the
 * stale close, a work end with the pause open, a deactivation, a switch-off) follows a corrected end: cut to it, or
 * removed where the new end is at or before its start.
 */
function followEnd(pauses: PauseDraft[], oldEnd: Date | null, newEnd: Date): PauseDraft[] {
  if (!oldEnd) return pauses;
  return pauses.flatMap((p) => {
    const closedByPortal = p.endSource === 'SYSTEM' && p.endAt !== null && p.endAt.getTime() === oldEnd.getTime();
    if (!closedByPortal) return [p];
    return newEnd > p.startAt ? [{ ...p, endAt: newEnd }] : [];
  });
}

/** The session after the change a request asks for (T-18): one entry changed, or the missing day. */
function proposedOf(current: Session | null, target: RequestTarget, pauseKey: string | null, ask: Ask, source: TimeSource): Session {
  if (ask.kind === 'day')
    return {
      startAt: ask.startAt,
      endAt: ask.endAt,
      pauses: ask.pauses.map((p) => ({ startAt: p.startAt, endAt: p.endAt, startSource: source, endSource: source, autoClosed: 'NONE' })),
    };
  if (!current) throw notFound();
  const next: Session = { ...current, pauses: current.pauses.map((p) => ({ ...p })) };
  const pause = pauseKey ? next.pauses.find((p) => p.pauseKey === pauseKey) : undefined;
  if ((target === 'PAUSE_START' || target === 'PAUSE_END' || target === 'REMOVE_PAUSE') && !pause) throw notFound();
  if (target === 'WORK_START' && ask.kind === 'time') next.startAt = ask.at;
  if (target === 'WORK_END' && ask.kind === 'time') {
    next.pauses = followEnd(next.pauses, current.endAt, ask.at);
    next.endAt = ask.at;
  }
  if (target === 'PAUSE_START' && ask.kind === 'time' && pause) Object.assign(pause, { startAt: ask.at, startSource: source });
  if (target === 'PAUSE_END' && ask.kind === 'time' && pause) Object.assign(pause, { endAt: ask.at, endSource: source });
  if (target === 'ADD_PAUSE' && ask.kind === 'pause')
    next.pauses.push({ startAt: ask.startAt, endAt: ask.endAt, startSource: source, endSource: source, autoClosed: 'NONE' });
  if (target === 'REMOVE_PAUSE') next.pauses = next.pauses.filter((p) => p.pauseKey !== pauseKey);
  next.pauses.sort((a, b) => a.startAt.getTime() - b.startAt.getTime());
  return next;
}

/**
 * T-18: a proposed session is in the past, ends after it starts, keeps every pause inside it and apart, and overlaps
 * no other record of the person. Review 11: an open pause starts before the end (F-12); a session is not longer than
 * `time.session.maxOpenHours` (F-04, R-3); a changed start stays on the record's work day by T-9 (F-05, D-4); the
 * overlap is looked for in every hotel of the person (R-5: ids and times only, `acrossHotels`).
 */
async function checkSession(
  tx: Tx,
  s: Session,
  where: { unitId: string; employeeId: string; recordKey: string | null; record?: RecordRow | null },
  now: Date,
) {
  const times = [s.startAt, s.endAt, ...s.pauses.flatMap((p) => [p.startAt, p.endAt])].filter((t): t is Date => t !== null);
  if (times.some((t) => t > now)) throw invalid('time', 'future', 'A time in the future cannot be recorded.');
  if (s.endAt && s.endAt <= s.startAt) throw invalid('time', 'order', 'The end comes after the start.');
  const end = s.endAt ?? now;
  for (const [i, p] of s.pauses.entries()) {
    if (p.endAt && p.endAt <= p.startAt) throw invalid('time', 'order', "A pause's end comes after its start.");
    if (p.startAt < s.startAt || (p.endAt ?? end) > end || (p.endAt === null && s.endAt !== null && p.startAt >= s.endAt))
      throw invalid('pause', 'outside', 'A pause lies inside the working time.');
    const before = s.pauses[i - 1];
    if (before && (before.endAt ?? end) > p.startAt) throw invalid('pause', 'outside', 'Two pauses cannot overlap.');
  }
  if (s.endAt) {
    const maxHours = await getSetting(tx, TIME_CLOCK_SETTINGS.maxOpenHours, { unitId: where.unitId, at: now });
    if (s.endAt.getTime() - s.startAt.getTime() > maxHours * 3_600_000)
      throw invalid('time', 'too_long', `A session lasts at most ${maxHours} hours.`);
  }
  const record = where.record;
  if (record && record.startAt.getTime() !== s.startAt.getTime() && !(await onWorkDay(tx, record, s.startAt, now)))
    throw invalid('workDate', 'not_matching', 'This time belongs to another day.');
  const overlaps = await acrossHotels(tx, async () => {
    const rows = await tx.$queryRaw<{ one: number }[]>`
      SELECT 1 AS one FROM time_records t
      WHERE t.employee_id = ${where.employeeId}::uuid
        AND (${where.recordKey}::uuid IS NULL OR t.record_key <> ${where.recordKey}::uuid)
        AND t.version_reason <> 'VOIDED'
        AND NOT EXISTS (SELECT 1 FROM time_records n WHERE n.record_key = t.record_key AND n.version_no > t.version_no)
        AND t.start_at < ${end} AND coalesce(t.end_at, ${now}) > ${s.startAt}
      LIMIT 1`;
    return rows.length > 0;
  });
  if (overlaps) throw invalid('time', 'overlap', 'This time overlaps another record of the same person.');
}

/**
 * Review 11 F-05 (D-4): a start belongs to the record's work day by T-9: with a shift, from
 * `time.clock.matchWindowMinutes` before its planned start until its planned end; without one, on the work day.
 */
async function onWorkDay(tx: Tx, record: RecordRow, startAt: Date, now: Date): Promise<boolean> {
  if (record.plannedStartAt && record.plannedEndAt) {
    const window = await getSetting(tx, TIME_CLOCK_SETTINGS.matchWindowMinutes, { unitId: record.unitId, at: now });
    return startAt.getTime() >= record.plannedStartAt.getTime() - window * 60_000 && startAt <= record.plannedEndAt;
  }
  return berlinDate(startAt) === dayOf(record.workDate);
}

function checkReason(raw: unknown, field = 'reason'): string {
  const reason = typeof raw === 'string' ? raw.trim() : '';
  if (reason.length < 1 || reason.length > REASON_MAX) throw invalid(field, 'length', `Between 1 and ${REASON_MAX} characters.`);
  return reason;
}

/** The current version of a record, under the person's lock (null: none, or removed). */
async function currentVersion(tx: Tx, recordKey: string): Promise<RecordRow | null> {
  const rows = await tx.$queryRaw<{ id: string; version_reason: string }[]>`
    SELECT id, version_reason FROM time_records WHERE record_key = ${recordKey}::uuid ORDER BY version_no DESC LIMIT 1`;
  const row = rows[0];
  return row && row.version_reason !== 'VOIDED' ? versionRow(tx, row.id) : null;
}

const sessionOf = (row: RecordRow): Session => {
  const c = contentOf(row);
  return { startAt: c.startAt, endAt: c.endAt, pauses: c.pauses };
};

// ── The view ──

export interface CorrectionView {
  id: string;
  number: string;
  unitId: string;
  employeeId: string;
  workDate: string;
  recordKey: string | null;
  pauseKey: string | null;
  origin: CorrectionRequest['origin'];
  target: CorrectionTarget;
  originalValue: unknown;
  requestedValue: unknown;
  reason: string | null;
  completedAt: Date | null;
  state: CorrectionRequest['state'];
  approvedValue: unknown;
  cause: CorrectionCause | null;
  decidedById: string | null;
  decidedAt: Date | null;
  deciderCapacity: CorrectionRequest['deciderCapacity'];
  decisionReason: string | null;
  employeeCausedOrdinal: number | null;
  provesOnTime: boolean;
  version: number;
  createdAt: Date;
}

/** A correction as its readers get it. */
export const correctionViewOf = (r: CorrectionRequest): CorrectionView => ({
  id: r.id,
  number: r.number,
  unitId: r.unitId,
  employeeId: r.employeeId,
  workDate: dayOf(r.workDate),
  recordKey: r.recordKey,
  pauseKey: r.pauseKey,
  origin: r.origin,
  target: r.target,
  originalValue: r.originalValue,
  requestedValue: r.requestedValue,
  reason: r.reason,
  completedAt: r.completedAt,
  state: r.state,
  approvedValue: r.approvedValue,
  cause: r.cause,
  decidedById: r.decidedById,
  decidedAt: r.decidedAt,
  deciderCapacity: r.deciderCapacity,
  decisionReason: r.decisionReason,
  employeeCausedOrdinal: r.employeeCausedOrdinal,
  provesOnTime: r.provesOnTime,
  version: r.version,
  createdAt: r.createdAt,
});

/** The correction row under its lock (`FOR UPDATE`), after the person's lock. */
async function lockedCorrection(tx: Tx, id: string): Promise<CorrectionRequest> {
  await tx.$queryRaw`SELECT id FROM correction_requests WHERE id = ${id}::uuid FOR UPDATE`;
  const row = await tx.correctionRequest.findUnique({ where: { id } });
  if (!row) throw notFound();
  return row;
}

/** A missing day's facts (T-9, T-41): the shift it matches, its work day and department; the person works there. */
async function dayFacts(tx: Tx, unitId: string, employeeId: string, startAt: Date, now: Date) {
  const window = await getSetting(tx, TIME_CLOCK_SETTINGS.matchWindowMinutes, { unitId, at: now });
  const { match } = await matchShift(tx, unitId, employeeId, startAt, window);
  const workDate = match?.day ?? berlinDate(startAt);
  if (!(await worksOn(tx, unitId, employeeId, workDate)))
    throw new AppError('NOT_ASSIGNED_TO_HOTEL', 403, 'This person does not work in this hotel on that day.');
  return {
    workDate,
    shiftKey: match?.shiftKey ?? null,
    plannedStartAt: match?.startAt ?? null,
    plannedEndAt: match?.endAt ?? null,
    unitDepartmentId: match?.unitDepartmentId ?? (await assignmentDepartment(tx, unitId, employeeId, workDate)),
    noShiftPlanned: !match,
  };
}

/** One open request per entry: the database's index decides two at the same moment. */
const openAlready = (error: unknown) => isUniqueViolation(error) && /correction_requests_one_open/.test(violatedConstraint(error));
const alreadyRequested = () => state('already.requested', 'There is already an open request for this entry.');

// ── T-18: the person asks ──

export interface CorrectionInput {
  unitId: string;
  /** The day the request is about (the record's work day; a missing day's is worked out and must match). */
  workDate: string;
  recordKey?: string | null;
  target: RequestTarget;
  pauseKey?: string | null;
  requestedValue: unknown;
  reason: string;
}

/** T-18 (TIME-20): the person asks to correct one entry of their own record, or a missing day. The same id twice is one request. */
export async function requestCorrection(ctx: AuthContext, id: string, input: CorrectionInput): Promise<CorrectionView> {
  if (!isUuid(id) || !isUuid(input.unitId)) throw notFound();
  if (!(CORRECTION_TARGETS as readonly string[]).includes(input.target))
    throw invalid('target', 'unknown', 'This kind of correction does not exist.');
  const target = input.target;
  const needsRecord = target !== 'MISSING_RECORD';
  if (needsRecord && !isUuid(input.recordKey)) throw notFound();
  const needsPause = target === 'PAUSE_START' || target === 'PAUSE_END' || target === 'REMOVE_PAUSE';
  if (needsPause && !isUuid(input.pauseKey)) throw notFound();
  const reason = checkReason(input.reason);
  const ask = askOf(target, input.requestedValue);
  const employeeId = ctx.principal.employeeId;
  return withScope(scopeOf(ctx), async (tx) => {
    await authorize(tx, ctx, REQUEST_OWN, {
      unitId: input.unitId,
      access: 'write',
      record: employeeId ? { ownerEmployeeIds: [employeeId], subjectEmployeeId: employeeId } : { ownerEmployeeIds: [] },
    });
    if (!employeeId) throw noEmployee();
    const again = await tx.correctionRequest.findUnique({ where: { id } });
    if (again) {
      if (again.employeeId !== employeeId) throw notFound();
      return correctionViewOf(again);
    }
    await lockEmployee(tx, employeeId);
    // X-19: the same request at the same moment waited for the person's lock; it finds the first one now.
    const made = await tx.correctionRequest.findUnique({ where: { id } });
    if (made) {
      if (made.employeeId !== employeeId) throw notFound();
      return correctionViewOf(made);
    }
    const current = needsRecord ? await currentVersion(tx, input.recordKey as string) : null;
    if (needsRecord && (!current || current.unitId !== input.unitId || current.employeeId !== employeeId)) throw notFound();
    const pauseKey = needsPause ? (input.pauseKey as string) : null;
    const proposed = proposedOf(current ? sessionOf(current) : null, target, pauseKey, ask, 'CORRECTION');
    if (target !== 'REMOVE_RECORD')
      await checkSession(
        tx,
        proposed,
        { unitId: input.unitId, employeeId, recordKey: current?.recordKey ?? null, record: current },
        ctx.now,
      );
    const facts = current
      ? { workDate: dayOf(current.workDate), unitDepartmentId: await departmentNow(tx, current) }
      : await dayFacts(tx, input.unitId, employeeId, proposed.startAt, ctx.now);
    if (facts.workDate !== input.workDate) throw invalid('workDate', 'not_matching', 'This time belongs to another day.');
    const number = await allocateProcessNumber(tx, {
      unitId: input.unitId,
      type: 'COR',
      entityType: 'CorrectionRequest',
      entityId: id,
      at: ctx.now,
    });
    const row = await tx.correctionRequest.create({
      data: {
        id,
        unitId: input.unitId,
        number,
        employeeId,
        workDate: dateOnly(facts.workDate),
        unitDepartmentId: facts.unitDepartmentId,
        recordKey: current?.recordKey ?? null,
        pauseKey,
        origin: 'EMPLOYEE',
        target,
        originalValue: (originalOf(current ? sessionOf(current) : null, target, pauseKey) ?? undefined) as object | undefined,
        requestedValue: askJson(ask) as object,
        reason,
        requestedById: ctx.principal.userId,
        createdAt: ctx.now,
        updatedAt: ctx.now,
      },
    });
    await writeAudit(tx, actorOf(ctx, input.unitId), {
      unitId: input.unitId,
      module: 'time',
      entityType: 'CorrectionRequest',
      entityId: id,
      processNumber: number,
      action: 'CREATE',
      changes: [
        { field: 'target', old: null, new: target },
        { field: 'requestedValue', old: row.originalValue ?? null, new: row.requestedValue },
      ],
      reason,
    });
    await openCorrectionApproval(tx, ctx, row);
    return correctionViewOf(row);
  }).catch((error: unknown) => {
    if (openAlready(error)) throw alreadyRequested();
    return sameIdAgain(error, async () => {
      const row = await withScope(scopeOf(ctx), (tx) => tx.correctionRequest.findUnique({ where: { id } }));
      return row && row.employeeId === employeeId ? correctionViewOf(row) : null;
    });
  });
}

/** The person's own request, under the person's lock, then the request's lock. */
async function ownLocked(tx: Tx, ctx: AuthContext, id: string): Promise<CorrectionRequest> {
  if (!isUuid(id)) throw notFound();
  const first = await tx.correctionRequest.findUnique({ where: { id } });
  if (!first || first.employeeId !== ctx.principal.employeeId) throw notFound();
  await authorize(tx, ctx, REQUEST_OWN, {
    unitId: first.unitId,
    access: 'write',
    record: { ownerEmployeeIds: [first.employeeId], subjectEmployeeId: first.employeeId },
  });
  await lockEmployee(tx, first.employeeId);
  return lockedCorrection(tx, id);
}

// Part 4 (review 11, P4-4): an offline conflict is the portal's too; it carries the phone's time, so it needs no completion.
const isAutomatic = (r: Pick<CorrectionRequest, 'origin'>) =>
  r.origin === 'SYSTEM_FORGOTTEN_PAUSE' ||
  r.origin === 'SYSTEM_STALE_SESSION' ||
  r.origin === 'SYSTEM_LATE_CLOCK_OUT' ||
  r.origin === 'SYSTEM_OFFLINE_CONFLICT';

// ── T-35: the person completes an automatic request ──

export interface CompleteInput {
  requestedValue: unknown;
  reason: string;
  version: number;
}

/** T-35: the person completes an automatic correction with a time and a reason (once; they cannot withdraw it). */
export async function completeCorrection(ctx: AuthContext, id: string, input: CompleteInput): Promise<CorrectionView> {
  const reason = checkReason(input.reason);
  return withScope(scopeOf(ctx), async (tx) => {
    const row = await ownLocked(tx, ctx, id);
    if (row.state !== 'PENDING') throw alreadyDecided();
    if (!isAutomatic(row)) throw state('not.automatic', 'Only a request the portal opened is completed.');
    if (row.completedAt || row.requestedValue !== null) throw state('completed.already', 'This request is already completed.');
    if (row.version !== input.version) throw versionConflict();
    const target = row.target as RequestTarget;
    const ask = askOf(target, input.requestedValue);
    const current = row.recordKey ? await currentVersion(tx, row.recordKey) : null;
    const proposed = proposedOf(current ? sessionOf(current) : null, target, row.pauseKey, ask, 'CORRECTION');
    await checkSession(
      tx,
      proposed,
      { unitId: row.unitId, employeeId: row.employeeId, recordKey: row.recordKey, record: current },
      ctx.now,
    );
    const updated = await tx.correctionRequest.update({
      where: { id },
      data: { requestedValue: askJson(ask) as object, reason, completedAt: ctx.now, version: { increment: 1 }, updatedAt: ctx.now },
    });
    await writeAudit(tx, actorOf(ctx, row.unitId), {
      unitId: row.unitId,
      module: 'time',
      entityType: 'CorrectionRequest',
      entityId: id,
      processNumber: row.number,
      action: 'UPDATE',
      changes: [{ field: 'requestedValue', old: null, new: updated.requestedValue }],
      reason,
    });
    return correctionViewOf(updated);
  });
}

// ── T-19: the person withdraws ──

/** T-19 (TIME-20): the person withdraws their own request until a decision; it stays as Withdrawn. */
export async function withdrawCorrection(ctx: AuthContext, id: string, input: { version: number }): Promise<CorrectionView> {
  return withScope(scopeOf(ctx), async (tx) => {
    const row = await ownLocked(tx, ctx, id);
    if (row.state !== 'PENDING') throw alreadyDecided();
    if (isAutomatic(row)) throw state('automatic', 'A request the portal opened cannot be withdrawn.');
    if (row.version !== input.version) throw versionConflict();
    const updated = await tx.correctionRequest.update({
      where: { id },
      data: { state: 'WITHDRAWN', version: { increment: 1 }, updatedAt: ctx.now },
    });
    await writeAudit(tx, actorOf(ctx, row.unitId), {
      unitId: row.unitId,
      module: 'time',
      entityType: 'CorrectionRequest',
      entityId: id,
      processNumber: row.number,
      action: 'STATUS_CHANGE',
      changes: [{ field: 'state', old: 'PENDING', new: 'WITHDRAWN' }],
    });
    await cancelApproval(tx, ctx, { entityType: 'CorrectionRequest', entityId: id, reason: 'withdrawn' });
    return correctionViewOf(updated);
  });
}

// ── T-20 to T-22: the decision ──

export interface DecisionInput {
  outcome: DecisionOutcome;
  approvedValue?: unknown;
  cause?: CorrectionCause | null;
  reason?: string | null;
  version: number;
}

export interface DecisionResult {
  correction: CorrectionView;
  /** The record's version the approval wrote (null for a rejection). */
  recordVersionId: string | null;
}

/**
 * T-22, review 11 F-09 (R-2): the number of an approved employee-caused correction among the person's in the hotel and
 * calendar month that count for MAX (those that wrote a fact), this one included; null where this one does not count
 * (the hotel not Live since the work day, T-36): it gets no number.
 */
async function ordinalIn(tx: Tx, unitId: string, employeeId: string, workDate: Date): Promise<number | null> {
  if (!(await timeLiveOn(tx, unitId, workDate))) return null;
  const month = `${dayOf(workDate).slice(0, 7)}-01`;
  const rows = await tx.$queryRaw<{ n: number }[]>`
    SELECT count(*)::int AS n FROM correction_requests c
    WHERE c.unit_id = ${unitId}::uuid AND c.employee_id = ${employeeId}::uuid AND c.state = 'APPROVED' AND c.cause = 'EMPLOYEE'
      AND c.work_date >= ${month}::date AND c.work_date < (${month}::date + interval '1 month')
      AND EXISTS (SELECT 1 FROM time_max_signals s WHERE s.signal_type = 'EMPLOYEE_CAUSED_CORRECTION'
                    AND s.source_entity_type = 'CorrectionRequest' AND s.source_entity_id = c.id)`;
  return (rows[0]?.n ?? 0) + 1;
}

/**
 * The record's next version for an approved session (T-21): a new record for a missing day, a removed one voided, the
 * entry changed otherwise; the sources of what changed are the correction's (or the admin's).
 */
async function writeApproved(
  tx: Tx,
  ctx: AuthContext,
  c: { unitId: string; employeeId: string; target: CorrectionTarget; correctionId: string; workDate: Date; newRecordKey?: string },
  current: RecordRow | null,
  proposed: Session,
  source: TimeSource,
  versionId?: string,
): Promise<RecordRow> {
  const meta = {
    // Review 11 F-19 (R-10): the director's change is written as `ADMIN_EDIT` ("Von der Hotelleitung geändert").
    reason:
      c.target === 'REMOVE_RECORD' ? ('VOIDED' as const) : source === 'ADMIN' ? ('ADMIN_EDIT' as const) : ('CORRECTION_APPROVED' as const),
    causedByCorrectionId: c.correctionId,
    createdById: ctx.principal.userId,
    now: ctx.now,
    ...(versionId ? { versionId } : {}),
  };
  if (!current) {
    const facts = await dayFacts(tx, c.unitId, c.employeeId, proposed.startAt, ctx.now);
    if (facts.workDate !== dayOf(c.workDate)) throw invalid('workDate', 'not_matching', 'This time belongs to another day.');
    const content: VersionContent = {
      recordKey: c.newRecordKey ?? newId(),
      unitId: c.unitId,
      employeeId: c.employeeId,
      workDate: dateOnly(facts.workDate),
      unitDepartmentId: facts.unitDepartmentId,
      shiftKey: facts.shiftKey,
      plannedStartAt: facts.plannedStartAt,
      plannedEndAt: facts.plannedEndAt,
      startAt: proposed.startAt,
      endAt: proposed.endAt,
      isHomeOffice: false,
      startSource: source,
      endSource: proposed.endAt ? source : null,
      noShiftPlanned: facts.noShiftPlanned,
      toleranceMinutes: await getSetting(tx, TIME_CLOCK_SETTINGS.toleranceMinutes, { unitId: c.unitId, at: ctx.now }),
      autoClosed: 'NONE',
      pauses: proposed.pauses,
    };
    return writeRecordVersion(tx, null, content, meta);
  }
  const was = contentOf(current);
  const content: VersionContent = {
    ...was,
    startAt: proposed.startAt,
    endAt: proposed.endAt,
    startSource: proposed.startAt.getTime() === was.startAt.getTime() ? was.startSource : source,
    endSource: proposed.endAt === null ? null : proposed.endAt.getTime() === was.endAt?.getTime() ? (was.endSource ?? source) : source,
    pauses: proposed.pauses,
  };
  return writeRecordVersion(tx, current, content, meta);
}

/** T-23: the correction brought a start late beyond the tolerance within it (a removal proves nothing). */
const provesOnTime = (before: RecordRow | null, after: RecordRow) =>
  before !== null && before.lateBeyondTolerance && !after.lateBeyondTolerance && after.versionReason !== 'VOIDED';

/**
 * T-22, T-36: an approved employee-caused correction's MAX fact, with the threshold of the day. Answers whether it
 * costs a point (the fact written, and its number at the threshold or beyond): the message says so.
 */
async function employeeCausedFact(tx: Tx, c: CorrectionRequest, ordinal: number, now: Date): Promise<boolean> {
  const threshold = await getSetting(tx, TIME_CLOCK_SETTINGS.maxThreshold, { unitId: c.unitId, at: now });
  return (await correctionFact(tx, c, ordinal, threshold, now)) && ordinal >= threshold;
}

const aboutOf = (c: Pick<CorrectionRequest, 'id' | 'employeeId' | 'unitId' | 'recordKey' | 'workDate'>) => ({
  employeeId: c.employeeId,
  unitId: c.unitId,
  correctionId: c.id,
  recordKey: c.recordKey,
  workDate: c.workDate,
});

/** Who decides, with what capacity (T-20): the whole hotel (ALL) is the management, a department scope its head. */
const capacityOf = (scopes: readonly string[]) => (scopes.includes('ALL') ? ('ADMIN' as const) : ('DEPARTMENT_HEAD' as const));

/**
 * T-20, T-21 (TIME-21, TIME-22): approve as asked, approve adjusted, or reject. Needs `time.correction_decide` in the
 * hotel with the record's department, never about oneself. An approval needs a cause and writes the record's next
 * version in this transaction; an entry changed meanwhile refuses it. T-22: an employee-caused approval gets its
 * number in the person's month in that hotel.
 */
export async function decideCorrection(ctx: AuthContext, id: string, input: DecisionInput): Promise<DecisionResult> {
  if (!isUuid(id)) throw notFound();
  if (!(DECISION_OUTCOMES as readonly string[]).includes(input.outcome))
    throw invalid('outcome', 'unknown', 'This decision does not exist.');
  const reason = input.reason?.trim() ? checkReason(input.reason) : null;
  if (input.outcome !== 'APPROVE' && !reason) throw reasonRequired();
  if (input.outcome !== 'REJECT' && !(CORRECTION_CAUSES as readonly string[]).includes(input.cause ?? ''))
    throw invalid('cause', 'required', 'Choose who caused the correction.');
  return withScope(scopeOf(ctx), async (tx) => {
    const first = await tx.correctionRequest.findUnique({ where: { id } });
    if (!first) throw notFound();
    const granted = await authorize(tx, ctx, DECIDE, {
      unitId: first.unitId,
      access: 'write',
      record: {
        requestedByEmployeeId: first.employeeId,
        subjectEmployeeId: first.employeeId,
        departmentIds: first.unitDepartmentId ? [first.unitDepartmentId] : [],
      },
    });
    await lockEmployee(tx, first.employeeId);
    // Review 11 F-31: the place of the request's files first, so an upload at this moment waits and finds it decided.
    await lockFilePlace(tx, 'CorrectionRequest', id);
    const current = first.recordKey ? await currentVersion(tx, first.recordKey) : null;
    const row = await lockedCorrection(tx, id);
    if (row.state !== 'PENDING') throw alreadyDecided();
    if (row.version !== input.version) throw versionConflict();
    const decided = {
      decidedById: ctx.principal.userId,
      decidedAt: ctx.now,
      deciderCapacity: capacityOf(granted.scopes),
      decisionReason: reason,
      version: { increment: 1 },
      updatedAt: ctx.now,
    };
    const audit = (changes: { field: string; old: unknown; new: unknown }[]) =>
      writeAudit(tx, actorOf(ctx, row.unitId), {
        unitId: row.unitId,
        module: 'time',
        entityType: 'CorrectionRequest',
        entityId: id,
        processNumber: row.number,
        action: 'STATUS_CHANGE',
        changes,
        ...(reason ? { reason } : {}),
      });
    if (input.outcome === 'REJECT') {
      const updated = await tx.correctionRequest.update({ where: { id }, data: { state: 'REJECTED', ...decided } });
      await audit([{ field: 'state', old: 'PENDING', new: 'REJECTED' }]);
      await closeApproval(tx, ctx, { entityType: 'CorrectionRequest', entityId: id, status: 'REJECTED', outcome: 'REJECT', reason });
      await tellPerson(
        tx,
        'time.correction.decided',
        aboutOf(row),
        { outcome: 'REJECT', reason: reason ?? '', max: 'no' },
        ctx.principal.userId,
      );
      return { correction: correctionViewOf(updated), recordVersionId: null };
    }
    const target = row.target as RequestTarget;
    if (input.outcome === 'APPROVE' && row.requestedValue === null)
      throw state('not.completed', 'Nothing was asked yet: approve it with a time of your own.');
    const ask = askOf(
      target,
      input.outcome === 'APPROVE' ? row.requestedValue : input.approvedValue,
      input.outcome === 'APPROVE' ? 'requestedValue' : 'approvedValue',
    );
    // T-21: the entry is still what the request saw (a record removed, or an entry changed by a press or another
    // correction, refuses the decision).
    if (row.recordKey && !current) throw state('entry.changed', 'The record changed meanwhile. Please look again.');
    // Review 11 F-11 (D-5): a request about an entry that was still open (no value yet: `{ at: null }`) stays approvable
    // after a press, the portal or ADM-07 filled it; the asked time then wins. Only an entry that had a value is compared.
    const wasOpen = (row.originalValue as { at?: unknown } | null)?.at === null;
    const now = current ? originalOf(sessionOf(current), row.target, row.pauseKey) : null;
    if (!wasOpen && canonical(now) !== canonical(row.originalValue ?? null))
      throw state('entry.changed', 'The record changed meanwhile. Please look again.');
    const proposed = proposedOf(current ? sessionOf(current) : null, target, row.pauseKey, ask, 'CORRECTION');
    if (target !== 'REMOVE_RECORD')
      await checkSession(
        tx,
        proposed,
        { unitId: row.unitId, employeeId: row.employeeId, recordKey: row.recordKey, record: current },
        ctx.now,
      );
    const version = await writeApproved(tx, ctx, { ...row, correctionId: id }, current, proposed, 'CORRECTION');
    const cause = input.cause as CorrectionCause;
    const ordinal = cause === 'EMPLOYEE' ? await ordinalIn(tx, row.unitId, row.employeeId, row.workDate) : null;
    const updated = await tx.correctionRequest.update({
      where: { id },
      data: {
        state: 'APPROVED',
        approvedValue: askJson(ask) as object,
        cause,
        resultingVersionId: version.id,
        employeeCausedOrdinal: ordinal,
        provesOnTime: provesOnTime(current, version),
        recordKey: version.recordKey,
        ...decided,
      },
    });
    await audit([
      { field: 'state', old: 'PENDING', new: 'APPROVED' },
      { field: 'cause', old: null, new: cause },
      { field: 'approvedValue', old: row.originalValue ?? null, new: updated.approvedValue },
    ]);
    await recordAudit(tx, ctx, version, row.number, current ? sessionJson(sessionOf(current)) : null, reason);
    const counted = ordinal !== null && (await employeeCausedFact(tx, updated, ordinal, ctx.now));
    await closeApproval(tx, ctx, { entityType: 'CorrectionRequest', entityId: id, status: 'APPROVED', outcome: input.outcome, reason });
    await tellPerson(
      tx,
      'time.correction.decided',
      aboutOf(updated),
      { outcome: input.outcome, reason: reason ?? '', max: counted ? 'yes' : 'no' },
      ctx.principal.userId,
    );
    return { correction: correctionViewOf(updated), recordVersionId: version.id };
  });
}

/** The record's own history (`TimeRecord`, by its key): what a correction or an admin's change made of it. */
async function recordAudit(tx: Tx, ctx: AuthContext, version: RecordRow, number: string, before: Json | null, reason: string | null) {
  await writeAudit(tx, actorOf(ctx, version.unitId), {
    unitId: version.unitId,
    module: 'time',
    entityType: 'TimeRecord',
    entityId: version.recordKey,
    processNumber: number,
    action: version.versionReason === 'VOIDED' ? 'DELETE' : before ? 'UPDATE' : 'CREATE',
    changes: [{ field: 'session', old: before, new: version.versionReason === 'VOIDED' ? null : sessionJson(sessionOf(version)) }],
    ...(reason ? { reason } : {}),
  });
}

// ── T-24: the admin's change ──

export interface RecordChanges {
  startAt?: string;
  endAt?: string | null;
  /** The record's pauses as they shall be (a pause with its key changes, without one is added; one left out is removed). */
  pauses?: { pauseKey?: string; startAt: string; endAt: string | null }[];
  /** The whole record removed. */
  remove?: boolean;
}

export interface EditRecordInput {
  unitId: string;
  /** For a missing day (a new key): whose and which day. */
  employeeId?: string;
  workDate?: string;
  changes: RecordChanges;
  cause: CorrectionCause;
  reason: string;
  /** The record's current version number (required for a record that exists). */
  version?: number;
}

export interface EditResult {
  correction: CorrectionView;
  recordVersionId: string;
}

/**
 * Review 11 F-06: a time typed to the minute that is the stored one's minute is the stored one (presses keep their
 * seconds; the day sheet shows and sends whole minutes): it keeps its seconds and its source.
 */
function asStored(typed: Date, stored: Date | null | undefined): Date {
  return stored && Math.floor(stored.getTime() / 60_000) === Math.floor(typed.getTime() / 60_000) && typed.getTime() % 60_000 === 0
    ? stored
    : typed;
}

/** The target an admin's change is filed under: one entry, or `RECORD` for several at once; null: nothing changed (F-08). */
function adminTarget(before: Session | null, after: Session, remove: boolean): CorrectionTarget | null {
  if (!before) return 'MISSING_RECORD';
  if (remove) return 'REMOVE_RECORD';
  const changed: CorrectionTarget[] = [];
  if (before.startAt.getTime() !== after.startAt.getTime()) changed.push('WORK_START');
  if (iso(before.endAt) !== iso(after.endAt)) changed.push('WORK_END');
  const keys = new Set([...before.pauses, ...after.pauses].map((p) => p.pauseKey ?? 'new'));
  for (const key of keys) {
    const was = before.pauses.find((p) => p.pauseKey === key);
    const now = after.pauses.filter((p) => (p.pauseKey ?? 'new') === key);
    if (!was) changed.push(...now.map(() => 'ADD_PAUSE' as const));
    else if (now.length === 0) changed.push('REMOVE_PAUSE');
    else {
      if (iso(was.startAt) !== iso(now[0]?.startAt ?? null)) changed.push('PAUSE_START');
      if (iso(was.endAt) !== iso(now[0]?.endAt ?? null)) changed.push('PAUSE_END');
    }
  }
  if (changed.length === 0) return null;
  return changed.length === 1 ? (changed[0] as CorrectionTarget) : 'RECORD';
}

/**
 * T-24 (step plan decision 12): who holds `time.records_edit` in the hotel changes a record directly (any of its
 * entries at once, a missing day, the end of an open session), with a cause and a reason: a correction of origin ADMIN,
 * decided in the same step. Never their own record (`selfApprovalForbidden`).
 */
export async function editRecord(ctx: AuthContext, recordKey: string, input: EditRecordInput): Promise<EditResult> {
  if (!isUuid(recordKey) || !isUuid(input.unitId)) throw notFound();
  const reason = input.reason?.trim() ? checkReason(input.reason) : null;
  if (!reason) throw reasonRequired();
  if (!(CORRECTION_CAUSES as readonly string[]).includes(input.cause))
    throw invalid('cause', 'required', 'Choose who caused the correction.');
  return withScope(scopeOf(ctx), async (tx) => {
    const existing = await tx.timeRecord.findFirst({ where: { recordKey }, select: { employeeId: true, unitId: true } });
    const employeeId = existing?.employeeId ?? input.employeeId;
    if (!employeeId || !isUuid(employeeId) || (existing && existing.unitId !== input.unitId)) throw notFound();
    const granted = await authorize(tx, ctx, EDIT, {
      unitId: input.unitId,
      access: 'write',
      record: { requestedByEmployeeId: employeeId, subjectEmployeeId: employeeId },
    });
    if (!existing && !(await tx.employee.findUnique({ where: { id: employeeId }, select: { id: true } }))) throw notFound();
    await lockEmployee(tx, employeeId);
    // X-19: a missing day entered twice at the same moment under one key: the second finds the first one's entry.
    if (!existing) {
      const made = await tx.correctionRequest.findFirst({
        where: { origin: 'ADMIN', resultingVersion: { recordKey, versionNo: 1 } },
      });
      if (made) {
        if (made.employeeId !== employeeId || made.unitId !== input.unitId) throw notFound();
        return { correction: correctionViewOf(made), recordVersionId: made.resultingVersionId as string };
      }
    }
    // Review 11 F-14: "Zeit erfassen" sent again under the same key after a lost answer (no version: it was a missing
    // day) answers the change it made, if the same person made it with the same times.
    if (existing && input.version === undefined) {
      const made = await tx.correctionRequest.findFirst({
        where: { origin: 'ADMIN', target: 'MISSING_RECORD', resultingVersion: { recordKey, versionNo: 1 } },
      });
      const asked = made?.requestedValue as { startAt?: string; endAt?: string } | null | undefined;
      if (
        made &&
        made.decidedById === ctx.principal.userId &&
        made.employeeId === employeeId &&
        asked?.startAt === input.changes.startAt &&
        asked?.endAt === input.changes.endAt
      )
        return { correction: correctionViewOf(made), recordVersionId: made.resultingVersionId as string };
    }
    const current = existing ? await currentVersion(tx, recordKey) : null;
    if (existing && !current) throw state('removed', 'This record was removed.');
    if (current && input.version !== current.versionNo) throw versionConflict();
    const before = current ? sessionOf(current) : null;
    const ch = input.changes;
    const remove = ch.remove === true;
    if (!current && (remove || !ch.startAt || !ch.endAt)) throw invalid('changes', 'missing_day', 'A missing day needs its start and end.');
    const pauses: PauseDraft[] | undefined = ch.pauses?.map((p, i) => {
      const was = p.pauseKey ? before?.pauses.find((b) => b.pauseKey === p.pauseKey) : undefined;
      if (p.pauseKey && !was) throw notFound();
      const startAt = asStored(timeOf(p.startAt, `changes.pauses.${i}.startAt`), was?.startAt);
      const endAt = p.endAt === null ? null : asStored(timeOf(p.endAt, `changes.pauses.${i}.endAt`), was?.endAt);
      return {
        ...(p.pauseKey ? { pauseKey: p.pauseKey } : {}),
        startAt,
        endAt,
        startSource: was && was.startAt.getTime() === startAt.getTime() ? was.startSource : 'ADMIN',
        endSource: endAt === null ? null : was && was.endAt?.getTime() === endAt.getTime() ? was.endSource : 'ADMIN',
        autoClosed: was?.autoClosed ?? 'NONE',
      };
    });
    const endAt =
      ch.endAt === undefined
        ? (before?.endAt ?? null)
        : ch.endAt === null
          ? null
          : asStored(timeOf(ch.endAt, 'changes.endAt'), before?.endAt);
    const after: Session = {
      startAt: ch.startAt ? asStored(timeOf(ch.startAt, 'changes.startAt'), before?.startAt) : (before as Session).startAt,
      endAt,
      // F-03 (D-3): without pauses given, a pause the portal closed at the old end follows a new end.
      pauses: (pauses ?? (before && endAt ? followEnd(before.pauses, before.endAt, endAt) : (before?.pauses ?? []))).sort(
        (a, b) => a.startAt.getTime() - b.startAt.getTime(),
      ),
    };
    if (current && current.endAt && after.endAt === null) throw invalid('changes.endAt', 'required', 'A closed record keeps an end.');
    if (!remove)
      await checkSession(tx, after, { unitId: input.unitId, employeeId, recordKey: current?.recordKey ?? null, record: current }, ctx.now);
    const target = adminTarget(before, after, remove);
    if (target === null) throw invalid('changes', 'none', 'Nothing was changed.');
    const facts = current
      ? { workDate: dayOf(current.workDate), unitDepartmentId: await departmentNow(tx, current) }
      : await dayFacts(tx, input.unitId, employeeId, after.startAt, ctx.now);
    if (!current && input.workDate && input.workDate !== facts.workDate)
      throw invalid('workDate', 'not_matching', 'This time belongs to another day.');
    const id = newId();
    const versionId = newId();
    const number = await allocateProcessNumber(tx, {
      unitId: input.unitId,
      type: 'COR',
      entityType: 'CorrectionRequest',
      entityId: id,
      at: ctx.now,
    });
    const cause = input.cause;
    const ordinal = cause === 'EMPLOYEE' ? await ordinalIn(tx, input.unitId, employeeId, dateOnly(facts.workDate)) : null;
    const value = remove ? {} : sessionJson(after);
    // T-23: worked out before the version, as the writer will (the correction is written decided, so once).
    const onTime =
      current !== null &&
      !remove &&
      current.lateBeyondTolerance &&
      !(await latenessFor(tx, current, { ...contentOf(current), startAt: after.startAt }, 'CORRECTION_APPROVED')).lateBeyondTolerance;
    // The correction is written decided, naming the version it makes (that key is checked at the commit).
    await tx.$executeRaw`SET CONSTRAINTS correction_requests_resulting_version_id_fkey DEFERRED`;
    const row = await tx.correctionRequest.create({
      data: {
        id,
        unitId: input.unitId,
        number,
        employeeId,
        workDate: dateOnly(facts.workDate),
        unitDepartmentId: facts.unitDepartmentId,
        recordKey: current?.recordKey ?? recordKey,
        origin: 'ADMIN',
        target,
        originalValue: (before ? sessionJson(before) : undefined) as object | undefined,
        requestedValue: value,
        reason,
        requestedById: ctx.principal.userId,
        state: 'APPROVED',
        approvedValue: value,
        cause,
        decidedById: ctx.principal.userId,
        decidedAt: ctx.now,
        deciderCapacity: capacityOf(granted.scopes),
        resultingVersionId: versionId,
        employeeCausedOrdinal: ordinal,
        provesOnTime: onTime,
        createdAt: ctx.now,
        updatedAt: ctx.now,
      },
    });
    const written = await writeApproved(
      tx,
      ctx,
      {
        unitId: input.unitId,
        employeeId,
        target: remove ? 'REMOVE_RECORD' : target,
        correctionId: id,
        workDate: dateOnly(facts.workDate),
        newRecordKey: recordKey,
      },
      current,
      after,
      'ADMIN',
      versionId,
    );
    await writeAudit(tx, actorOf(ctx, input.unitId), {
      unitId: input.unitId,
      module: 'time',
      entityType: 'CorrectionRequest',
      entityId: id,
      processNumber: number,
      action: 'CREATE',
      changes: [
        { field: 'target', old: null, new: target },
        { field: 'cause', old: null, new: cause },
      ],
      reason,
    });
    await recordAudit(tx, ctx, written, number, before ? sessionJson(before) : null, reason);
    if (ordinal !== null) await employeeCausedFact(tx, row, ordinal, ctx.now);
    await tellPerson(tx, 'time.record.changed', aboutOf({ ...row, recordKey: written.recordKey }), { reason }, ctx.principal.userId);
    return { correction: correctionViewOf(row), recordVersionId: written.id };
  }).catch((error: unknown) => {
    // X-19: a new key that is a record of a hotel the reader cannot see (the same request at the same moment
    // found its first one under the person's lock): "not found", never a database error.
    if (isUniqueViolation(error) && /time_records_key_version_key/.test(violatedConstraint(error))) throw notFound();
    throw error;
  });
}
