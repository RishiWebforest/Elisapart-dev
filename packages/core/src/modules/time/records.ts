// Build step 6, part 3 (docs/plans/time-clock-part3.md, rule X-21): every version of a time record is written by one
// function, `writeRecordVersion`, whoever writes it: a press (`applyPress`), an approved correction, an admin's change.
// It works out the pauses' and worked minutes and the lateness again, copies the pauses forward with their keys, takes
// the shift's department as last published for a version that closes a session (review 10, R-7), and ends the open
// pause and status when it ends a session (review 10, section 12, condition 7). The caller holds the person's lock
// (`lockEmployee`) and has read the version it builds on.
import type { TimeAutoClosed, TimeSource, TimeVersionReason } from '../../generated/prisma/client';
import type { Tx } from '../../db/scope';
import { moveApproval } from '../../platform/approvals/approvals.service';
import { newId } from '../../platform/ids';
import { latenessFacts, openAutomaticCorrections } from './automatic';
import { endOpenStatus } from './presence-store';
import { publishedShiftByKey, type PublishedShiftFacts } from './shifts';

/** One version row of a record, with its pauses in order. */
export async function versionRow(tx: Tx, id: string) {
  return tx.timeRecord.findUniqueOrThrow({ where: { id }, include: { pauses: { orderBy: { startAt: 'asc' } } } });
}

export type RecordRow = Awaited<ReturnType<typeof versionRow>>;

/** A pause of the version to write; without a key it is a new pause. */
export interface PauseDraft {
  pauseKey?: string;
  startAt: Date;
  endAt: Date | null;
  startSource: TimeSource;
  endSource: TimeSource | null;
  autoClosed: TimeAutoClosed;
}

/** What a version says. What is worked out (minutes, lateness, the closing department) is not given. */
export interface VersionContent {
  recordKey: string;
  unitId: string;
  employeeId: string;
  workDate: Date;
  unitDepartmentId: string | null;
  shiftKey: string | null;
  plannedStartAt: Date | null;
  plannedEndAt: Date | null;
  startAt: Date;
  endAt: Date | null;
  isHomeOffice: boolean;
  startSource: TimeSource;
  endSource: TimeSource | null;
  noShiftPlanned: boolean;
  toleranceMinutes: number;
  autoClosed: TimeAutoClosed;
  pauses: PauseDraft[];
}

export interface VersionMeta {
  reason: TimeVersionReason;
  causedByClockEventId?: string | null;
  causedByCorrectionId?: string | null;
  createdById: string | null;
  now: Date;
  /** Who ended the open status when this version ends the session (default: `createdById`). */
  statusEndedById?: string | null;
  /** The shift as last published, when the caller has read it already (undefined: read here when needed). */
  lastPublished?: PublishedShiftFacts | null;
  /** The new version's id, when the caller named it already (an admin's change written decided, T-24). */
  versionId?: string;
  /** Review 11 F-02 (D-2): the lateness is worked out again although the start did not change (another session of the shift did). */
  recomputeLateness?: boolean;
}

/** The content of a version as it stands, to change a part of it. */
export const contentOf = (row: RecordRow): VersionContent => ({
  recordKey: row.recordKey,
  unitId: row.unitId,
  employeeId: row.employeeId,
  workDate: row.workDate,
  unitDepartmentId: row.unitDepartmentId,
  shiftKey: row.shiftKey,
  plannedStartAt: row.plannedStartAt,
  plannedEndAt: row.plannedEndAt,
  startAt: row.startAt,
  endAt: row.endAt,
  isHomeOffice: row.isHomeOffice,
  startSource: row.startSource,
  endSource: row.endSource,
  noShiftPlanned: row.noShiftPlanned,
  toleranceMinutes: row.toleranceMinutes,
  autoClosed: row.autoClosed,
  pauses: row.pauses.map((p) => ({
    pauseKey: p.pauseKey,
    startAt: p.startAt,
    endAt: p.endAt,
    startSource: p.startSource,
    endSource: p.endSource,
    autoClosed: p.autoClosed,
  })),
});

const minutesBetween = (from: Date, to: Date) => Math.max(0, Math.floor((to.getTime() - from.getTime()) / 60_000));

/** Pause and work minutes (T-9): whole minutes of the session without its pauses; an open session counts its ended pauses. */
export function totals(startAt: Date, endAt: Date | null, pauses: Pick<PauseDraft, 'startAt' | 'endAt'>[]) {
  const ended = endAt === null ? pauses.filter((p) => p.endAt !== null) : pauses;
  const until = endAt ?? new Date(0);
  const pauseMs = ended.reduce((sum, p) => sum + ((p.endAt ?? until).getTime() - p.startAt.getTime()), 0);
  return {
    pauseMinutes: Math.floor(pauseMs / 60_000),
    workedMinutes: endAt === null ? null : Math.max(0, Math.floor((endAt.getTime() - startAt.getTime() - pauseMs) / 60_000)),
  };
}

/**
 * T-9, review 10 R-3: the lateness of a session: minutes after the planned start, none without a shift, and none for a
 * later session of a shift another session of the person already worked (it started earlier and is not removed).
 */
async function latenessOf(tx: Tx, c: VersionContent): Promise<{ lateMinutes: number; lateBeyondTolerance: boolean }> {
  if (!c.shiftKey || !c.plannedStartAt) return { lateMinutes: 0, lateBeyondTolerance: false };
  const earlier = await tx.$queryRaw<{ one: number }[]>`
    SELECT 1 AS one FROM time_records t
    WHERE t.unit_id = ${c.unitId}::uuid AND t.employee_id = ${c.employeeId}::uuid AND t.shift_key = ${c.shiftKey}::uuid
      AND t.record_key <> ${c.recordKey}::uuid AND t.start_at < ${c.startAt}
      AND t.version_reason <> 'VOIDED'
      AND NOT EXISTS (SELECT 1 FROM time_records n WHERE n.record_key = t.record_key AND n.version_no > t.version_no)
    LIMIT 1`;
  if (earlier.length > 0) return { lateMinutes: 0, lateBeyondTolerance: false };
  const late = minutesBetween(c.plannedStartAt, c.startAt);
  return { lateMinutes: late, lateBeyondTolerance: late > c.toleranceMinutes };
}

/**
 * The lateness a version gets: worked out again only when the start, the shift, the planned start or the tolerance
 * changed; a removal (`VOIDED`) keeps the one before. Also asked before an admin's change is written (T-23).
 */
export async function latenessFor(
  tx: Tx,
  previous: RecordRow | null,
  content: VersionContent,
  reason: TimeVersionReason,
): Promise<{ lateMinutes: number; lateBeyondTolerance: boolean }> {
  const same =
    previous !== null &&
    previous.startAt.getTime() === content.startAt.getTime() &&
    previous.shiftKey === content.shiftKey &&
    previous.plannedStartAt?.getTime() === content.plannedStartAt?.getTime() &&
    previous.toleranceMinutes === content.toleranceMinutes;
  return same || reason === 'VOIDED'
    ? { lateMinutes: previous?.lateMinutes ?? 0, lateBeyondTolerance: previous?.lateBeyondTolerance ?? false }
    : latenessOf(tx, content);
}

/** Review 11 F-16: the record's pending corrections move with it to another department (DH-04, My Approvals, deciding). */
async function moveCorrections(tx: Tx, recordKey: string, unitDepartmentId: string | null): Promise<void> {
  const pending = await tx.correctionRequest.findMany({ where: { recordKey, state: 'PENDING' }, select: { id: true } });
  if (pending.length === 0) return;
  const ids = pending.map((c) => c.id);
  await tx.correctionRequest.updateMany({ where: { id: { in: ids } }, data: { unitDepartmentId } });
  await moveApproval(tx, { entityType: 'CorrectionRequest', entityIds: ids, unitDepartmentId });
}

/**
 * Review 11 P4-1: a version is "captured offline" while one of its entries (start, end, a pause's start or end) came
 * from a press the reception phone kept offline: an entry of the phone (`KIOSK`) at the moment of an applied offline
 * event of the person in the hotel. A correction that replaces that entry clears it (its source is no longer the phone).
 */
async function offlineEntry(tx: Tx, content: VersionContent, pauses: PauseDraft[]): Promise<boolean> {
  const moments = [
    content.startSource === 'KIOSK' ? content.startAt : null,
    content.endSource === 'KIOSK' ? content.endAt : null,
    ...pauses.flatMap((p) => [p.startSource === 'KIOSK' ? p.startAt : null, p.endSource === 'KIOSK' ? p.endAt : null]),
  ].filter((t): t is Date => t !== null);
  if (moments.length === 0) return false;
  const [row] = await tx.$queryRaw<{ found: boolean }[]>`
    SELECT EXISTS (
      SELECT 1 FROM clock_events
      WHERE employee_id = ${content.employeeId}::uuid AND unit_id = ${content.unitId}::uuid AND source = 'KIOSK'
        AND captured_offline AND processing = 'APPLIED' AND occurred_at = ANY(${moments}::timestamptz[])
    ) AS found`;
  return row?.found ?? false;
}

/**
 * X-21: writes the next version of a record (`previous` null: its first). Returns the version written. A version that
 * ends a session ends its open pauses at the session's end and the person's open status in the hotel (T-13). Then it
 * opens the automatic corrections the version's marks call for (T-34) and writes its lateness facts (T-23, T-36).
 */
export async function writeRecordVersion(
  tx: Tx,
  previous: RecordRow | null,
  content: VersionContent,
  meta: VersionMeta,
): Promise<RecordRow> {
  if (
    previous &&
    (previous.recordKey !== content.recordKey ||
      previous.unitId !== content.unitId ||
      previous.employeeId !== content.employeeId ||
      previous.workDate.getTime() !== content.workDate.getTime())
  )
    throw new Error('writeRecordVersion: a version keeps its record, hotel, person and work day (T-41)');
  const endsSession = previous !== null && previous.endAt === null && content.endAt !== null;
  const pauses = content.pauses.map((p) => ({
    ...p,
    pauseKey: p.pauseKey ?? newId(),
    ...(content.endAt !== null && p.endAt === null ? { endAt: content.endAt, endSource: content.endSource } : {}),
  }));
  // Review 10 F-12 (decision 7): the version that closes a record takes its shift's department as last published.
  let unitDepartmentId = content.unitDepartmentId;
  if (endsSession && content.shiftKey) {
    const shift = meta.lastPublished !== undefined ? meta.lastPublished : await publishedShiftByKey(tx, content.unitId, content.shiftKey);
    unitDepartmentId = shift?.unitDepartmentId ?? unitDepartmentId;
  }
  const lateness = meta.recomputeLateness ? await latenessOf(tx, content) : await latenessFor(tx, previous, content, meta.reason);
  const capturedOffline = await offlineEntry(tx, content, pauses);
  const id = meta.versionId ?? newId();
  await tx.timeRecord.create({
    data: {
      id,
      recordKey: content.recordKey,
      versionNo: previous ? previous.versionNo + 1 : 1,
      unitId: content.unitId,
      employeeId: content.employeeId,
      workDate: content.workDate,
      unitDepartmentId,
      shiftKey: content.shiftKey,
      plannedStartAt: content.plannedStartAt,
      plannedEndAt: content.plannedEndAt,
      startAt: content.startAt,
      endAt: content.endAt,
      isHomeOffice: content.isHomeOffice,
      startSource: content.startSource,
      endSource: content.endSource,
      capturedOffline,
      noShiftPlanned: content.noShiftPlanned,
      ...totals(content.startAt, content.endAt, pauses),
      ...lateness,
      toleranceMinutes: content.toleranceMinutes,
      autoClosed: content.autoClosed,
      versionReason: meta.reason,
      causedByClockEventId: meta.causedByClockEventId ?? null,
      causedByCorrectionId: meta.causedByCorrectionId ?? null,
      createdById: meta.createdById,
      createdAt: meta.now,
    },
  });
  if (pauses.length > 0)
    await tx.timeRecordPause.createMany({
      data: pauses.map((p) => ({
        id: newId(),
        unitId: content.unitId,
        timeRecordId: id,
        pauseKey: p.pauseKey,
        startAt: p.startAt,
        endAt: p.endAt,
        startSource: p.startSource,
        endSource: p.endSource,
        autoClosed: p.autoClosed,
      })),
    });
  // T-13: work end ends the person's status in this hotel at the same moment; review 11 F-13: so does removing an open
  // session, at the moment of the removal.
  const removesOpen = previous !== null && previous.endAt === null && meta.reason === 'VOIDED';
  if ((endsSession && content.endAt) || removesOpen)
    await endOpenStatus(
      tx,
      content.unitId,
      content.employeeId,
      removesOpen ? meta.now : (content.endAt as Date),
      'WORK_END',
      meta.statusEndedById !== undefined ? meta.statusEndedById : meta.createdById,
    );
  // Review 11 F-16: the record's pending corrections, and their requests in My Approvals, follow its department.
  if (previous !== null && previous.unitDepartmentId !== unitDepartmentId) await moveCorrections(tx, content.recordKey, unitDepartmentId);
  const version = await versionRow(tx, id);
  // T-34, T-23: the corrections its marks call for, and its lateness facts.
  await openAutomaticCorrections(tx, version, meta.now);
  await latenessFacts(tx, previous, version, meta.now);
  if (!meta.recomputeLateness) await relateOtherSessions(tx, previous, version, meta);
  return version;
}

/**
 * Review 11 F-02 (D-2): lateness belongs to a shift's earliest session (review 10 R-3). A version that adds, removes or
 * moves a session of a shift (a new record, a removal, a changed start or shift) works the person's other sessions of
 * that shift out again; one whose lateness changes gets a new version naming what caused it, and its MAX facts follow.
 */
async function relateOtherSessions(tx: Tx, previous: RecordRow | null, version: RecordRow, meta: VersionMeta) {
  const moved =
    previous === null ||
    version.versionReason === 'VOIDED' ||
    previous.startAt.getTime() !== version.startAt.getTime() ||
    previous.shiftKey !== version.shiftKey;
  const shiftKeys = [...new Set([previous?.shiftKey, version.shiftKey].filter((key): key is string => !!key))];
  if (!moved || shiftKeys.length === 0) return;
  const others = await tx.$queryRaw<{ id: string }[]>`
    SELECT t.id FROM time_records t
    WHERE t.unit_id = ${version.unitId}::uuid AND t.employee_id = ${version.employeeId}::uuid
      AND t.shift_key = ANY(${shiftKeys}::uuid[]) AND t.record_key <> ${version.recordKey}::uuid
      AND t.version_reason <> 'VOIDED'
      AND NOT EXISTS (SELECT 1 FROM time_records n WHERE n.record_key = t.record_key AND n.version_no > t.version_no)
    ORDER BY t.start_at`;
  for (const { id } of others) {
    const other = await versionRow(tx, id);
    const content = contentOf(other);
    const lateness = await latenessOf(tx, content);
    if (lateness.lateMinutes === other.lateMinutes && lateness.lateBeyondTolerance === other.lateBeyondTolerance) continue;
    await writeRecordVersion(tx, other, content, {
      reason: meta.reason === 'VOIDED' ? 'CORRECTION_APPROVED' : meta.reason,
      // Not the press's event: a press answers by the one version it made (`resultOf`).
      causedByCorrectionId: meta.causedByCorrectionId ?? null,
      createdById: meta.createdById,
      now: meta.now,
      recomputeLateness: true,
    });
  }
}
