// Build step 6, part 3 (docs/plans/time-clock-part3.md, T-23, T-34, T-36): what a record version sets off by itself.
// T-34: a forgotten pause (T-11), the portal's close (T-17) and a late clock-out by hand (review 10 D-2) open a
// correction for the person to complete, in the version's transaction; the minute job opens any that is missing (records
// marked before part 3, or while the hotel's time module was off). T-23: lateness beyond tolerance writes a MAX fact, a
// change that ends it a withdrawal naming it. T-36: MAX facts only where the hotel's time module is Live on the work day.
// All run under the person's lock, after the version is written (the order: the person, the record, the correction).
import { Prisma, type CorrectionOrigin, type CorrectionTarget } from '../../generated/prisma/client';
import type { Tx } from '../../db/scope';
import { SYSTEM_ACTOR } from '../../platform/actor';
import { writeAudit } from '../../platform/audit/audit.service';
import { berlinDate, dateOnly, dayOf } from '../../platform/dates';
import { newId } from '../../platform/ids';
import { allocateProcessNumber } from '../../platform/numbering/numbering.service';
import { openCorrectionApproval, tellPerson } from './correction-messages';
import type { RecordRow } from './records';
import { timeClockOn } from './shared';

/** T-36 (D-5): the hotel's time module is Live (`PRODUCTION`) and was so on the work day. */
export async function timeLiveOn(tx: Tx, unitId: string, workDate: Date): Promise<boolean> {
  const row = await tx.unitModule.findFirst({ where: { unitId, module: 'time' }, select: { stage: true, stageSince: true } });
  return row?.stage === 'PRODUCTION' && berlinDate(row.stageSince) <= dayOf(workDate);
}

/** The month a fact counts in: the first day of the work day's calendar month. */
export const monthOf = (workDate: Date) => dateOnly(`${dayOf(workDate).slice(0, 7)}-01`);

interface Mark {
  origin: CorrectionOrigin;
  target: CorrectionTarget;
  pauseKey: string | null;
  original: { at: string };
}

/** The automatic requests a version's marks call for (T-34). */
function marksOf(v: RecordRow): Mark[] {
  const marks: Mark[] = [];
  if (v.endAt && (v.autoClosed === 'STALE_SESSION' || v.autoClosed === 'LATE_CLOCK_OUT'))
    marks.push({
      origin: v.autoClosed === 'STALE_SESSION' ? 'SYSTEM_STALE_SESSION' : 'SYSTEM_LATE_CLOCK_OUT',
      target: 'WORK_END',
      pauseKey: null,
      original: { at: v.endAt.toISOString() },
    });
  for (const p of v.pauses)
    if (p.autoClosed === 'FORGOTTEN_PAUSE' && p.endAt)
      marks.push({ origin: 'SYSTEM_FORGOTTEN_PAUSE', target: 'PAUSE_END', pauseKey: p.pauseKey, original: { at: p.endAt.toISOString() } });
  return marks;
}

/**
 * Review 11 F-10, F-18 (D-6): the one rule for "someone already dealt with this mark", as SQL, so the writer and the
 * minute job's catch-up ask the same: a request of the same origin about the entry (in any state: once per entry); a
 * pending request about the entry (the portal's joins it, D-5); or an approved request or director's change about the
 * entry or the whole record decided since the mark first appeared on the record. A withdrawn or rejected request of the
 * person, or a change made before the mark, does not count. The aliases are its own (`cd`, `vd`, `pd`).
 */
export function dealtWithSql(recordKey: Prisma.Sql, origin: CorrectionOrigin, target: CorrectionTarget, pauseKey: Prisma.Sql): Prisma.Sql {
  const since =
    origin === 'SYSTEM_FORGOTTEN_PAUSE'
      ? Prisma.sql`(SELECT min(vd.created_at) FROM time_records vd JOIN time_record_pauses pd ON pd.time_record_id = vd.id
                     WHERE vd.record_key = ${recordKey} AND pd.pause_key = ${pauseKey} AND pd.auto_closed = 'FORGOTTEN_PAUSE')`
      : Prisma.sql`(SELECT min(vd.created_at) FROM time_records vd WHERE vd.record_key = ${recordKey}
                     AND vd.auto_closed = ${origin === 'SYSTEM_STALE_SESSION' ? 'STALE_SESSION' : 'LATE_CLOCK_OUT'}::time_auto_closed)`;
  return Prisma.sql`EXISTS (SELECT 1 FROM correction_requests cd WHERE cd.record_key = ${recordKey} AND (
      (cd.origin = ${origin}::correction_origin AND cd.pause_key IS NOT DISTINCT FROM ${pauseKey})
   OR (cd.state = 'PENDING' AND cd.target = ${target}::correction_target AND cd.pause_key IS NOT DISTINCT FROM ${pauseKey})
   OR (cd.state = 'APPROVED' AND cd.decided_at >= ${since}
       AND ((cd.target = ${target}::correction_target AND cd.pause_key IS NOT DISTINCT FROM ${pauseKey})
            OR cd.target IN ('RECORD', 'REMOVE_RECORD')))))`;
}

/**
 * T-34: opens the automatic requests a version calls for, each once per record and mark. None where someone already
 * dealt with that entry (`dealtWithSql`, D-6), and none while the hotel's time module is off (the minute job opens
 * them once it is on again). Returns how many were opened.
 */
export async function openAutomaticCorrections(tx: Tx, version: RecordRow, now: Date): Promise<number> {
  if (version.versionReason === 'VOIDED') return 0;
  const marks = marksOf(version);
  if (marks.length === 0 || !(await timeClockOn(tx, version.unitId))) return 0;
  let opened = 0;
  for (const mark of marks) {
    const [dealt] = await tx.$queryRaw<{ dealt: boolean }[]>`
      SELECT ${dealtWithSql(Prisma.sql`${version.recordKey}::uuid`, mark.origin, mark.target, Prisma.sql`${mark.pauseKey}::uuid`)} AS dealt`;
    if (dealt?.dealt) continue;
    const id = newId();
    const number = await allocateProcessNumber(tx, {
      unitId: version.unitId,
      type: 'COR',
      entityType: 'CorrectionRequest',
      entityId: id,
      at: now,
    });
    const row = await tx.correctionRequest.create({
      data: {
        id,
        unitId: version.unitId,
        number,
        employeeId: version.employeeId,
        workDate: version.workDate,
        unitDepartmentId: version.unitDepartmentId,
        recordKey: version.recordKey,
        pauseKey: mark.pauseKey,
        origin: mark.origin,
        target: mark.target,
        originalValue: mark.original,
        createdAt: now,
        updatedAt: now,
      },
    });
    await writeAudit(tx, SYSTEM_ACTOR, {
      unitId: version.unitId,
      module: 'time',
      entityType: 'CorrectionRequest',
      entityId: id,
      processNumber: number,
      action: 'CREATE',
      changes: [
        { field: 'origin', old: null, new: mark.origin },
        { field: 'target', old: null, new: mark.target },
      ],
    });
    // T-39, T-35: it waits in My Approvals (asked by nobody), and the person is asked to complete it.
    await openCorrectionApproval(tx, null, row);
    await tellPerson(
      tx,
      'time.correction.complete',
      { employeeId: row.employeeId, unitId: row.unitId, correctionId: id, recordKey: row.recordKey, workDate: row.workDate },
      { target: mark.target },
      null,
    );
    opened += 1;
  }
  return opened;
}

/** The record's lateness fact not withdrawn yet (the newest), if any. */
async function openLateness(tx: Tx, recordKey: string) {
  return tx.timeMaxSignal.findFirst({
    where: { sourceEntityType: 'TimeRecord', sourceEntityId: recordKey, signalType: 'LATENESS', withdrawnBy: { none: {} } },
    orderBy: { emittedAt: 'desc' },
  });
}

/**
 * T-23, T-36: the lateness facts of a new version. Lateness beyond tolerance that is new (or of other minutes) writes a
 * fact where the hotel is Live since the work day; lateness that ends, changes or goes with a removed record withdraws
 * the open fact before, naming it (never deleted), whatever the hotel's stage now (review 11 F-01).
 */
export async function latenessFacts(tx: Tx, previous: RecordRow | null, version: RecordRow, now: Date): Promise<void> {
  const was = previous?.lateBeyondTolerance ? previous.lateMinutes : null;
  const is = version.versionReason !== 'VOIDED' && version.lateBeyondTolerance ? version.lateMinutes : null;
  if (was === is) return;
  const fact = {
    unitId: version.unitId,
    employeeId: version.employeeId,
    occurredOn: version.workDate,
    referenceMonth: monthOf(version.workDate),
    sourceEntityType: 'TimeRecord',
    sourceEntityId: version.recordKey,
    emittedAt: now,
  };
  if (was !== null) {
    const before = await openLateness(tx, version.recordKey);
    if (before)
      await tx.timeMaxSignal.create({
        data: { ...fact, id: newId(), signalType: 'LATENESS_WITHDRAWN', withdrawsSignalId: before.id, value: { lateMinutes: is ?? 0 } },
      });
  }
  if (is !== null && (await timeLiveOn(tx, version.unitId, version.workDate)))
    await tx.timeMaxSignal.create({
      data: { ...fact, id: newId(), signalType: 'LATENESS', value: { lateMinutes: is, toleranceMinutes: version.toleranceMinutes } },
    });
}

/** T-22, T-36: an approved employee-caused correction goes to the MAX outbox with its number and the day's threshold. */
export async function correctionFact(
  tx: Tx,
  c: { id: string; unitId: string; employeeId: string; workDate: Date },
  ordinal: number,
  threshold: number,
  now: Date,
): Promise<boolean> {
  if (!(await timeLiveOn(tx, c.unitId, c.workDate))) return false;
  await tx.timeMaxSignal.create({
    data: {
      id: newId(),
      unitId: c.unitId,
      employeeId: c.employeeId,
      signalType: 'EMPLOYEE_CAUSED_CORRECTION',
      occurredOn: c.workDate,
      referenceMonth: monthOf(c.workDate),
      value: { ordinalInMonth: ordinal, threshold },
      sourceEntityType: 'CorrectionRequest',
      sourceEntityId: c.id,
      emittedAt: now,
    },
  });
  return true;
}
