// Build step 6, part 4, slice 4b-2 (docs/plans/time-clock-part4.md, T-26 with review 11 P4-1 to P4-6, D-5): the reception
// phone sends the presses it kept offline. Each press goes through the one writer as the reception phone at the moment
// of the press; one that is refused is kept as a conflict event and opens (or joins) a correction of its person and
// work day. One person per transaction, the person's events in the order pressed. Runs in the phone's hotel only.
// Locks: the person, then the phone's row (share), then the records, then the person's corrections, then the batch row.
import type { CorrectionRequest, CorrectionTarget } from '../../generated/prisma/client';
import { isUniqueViolation } from '../../db/conflicts';
import { withScope, type Tx } from '../../db/scope';
import { SYSTEM_ACTOR } from '../../platform/actor';
import { writeAudit } from '../../platform/audit/audit.service';
import { berlinDate, dateOnly } from '../../platform/dates';
import { AppError } from '../../platform/errors';
import { newId } from '../../platform/ids';
import { isUuid } from '../../platform/lists';
import { allocateProcessNumber } from '../../platform/numbering/numbering.service';
import { TIME_CLOCK_SETTINGS } from '../../platform/settings/catalogue';
import { getSetting } from '../../platform/settings/settings.service';
import { lockEmployee } from '../hr/shared';
import {
  applyOfflinePress,
  assignmentDepartment,
  CLOCK_ACTIONS,
  deviceNotRegistered,
  kioskScope,
  type ClockAction,
  type KioskContext,
  type OfflinePress,
} from './clock.service';
import { openCorrectionApproval } from './correction-messages';
import { versionRow, type RecordRow } from './records';
import { publishedShiftByKey } from './shifts';

export const SYNC_MAX_EVENTS = 500;

export interface SyncEventInput {
  clientEventId: string;
  employeeId: string;
  /** The PIN's id from the offline list, whose check value the typed PIN matched (review 11, P4-3). */
  pinId: string;
  action: ClockAction;
  /** The phone's clock when the button was pressed. */
  deviceRecordedAt: Date;
}

export interface SyncInput {
  /** The phone's clock when it sent the batch: the skew is the server's time minus this. */
  sentAt: Date;
  events: SyncEventInput[];
}

export interface SyncEventOutcome {
  clientEventId: string;
  outcome: 'APPLIED' | 'CONFLICT';
  /** Why a conflict (the refusal's code, `too_old`, `clock_skew`, `after_conflict`, `sent_before`); null when applied. */
  code: string | null;
}

export interface SyncResult {
  batchId: string;
  skewSeconds: number;
  events: SyncEventOutcome[];
}

const notFound = () => new AppError('NOT_FOUND', 404, 'This record does not exist.');
const invalid = (field: string, code: string, message: string) =>
  new AppError('VALIDATION_ERROR', 400, 'Some fields are not valid.', [{ field, code, message }]);
const validDate = (d: unknown): d is Date => d instanceof Date && !Number.isNaN(d.getTime());

function checkInput(input: SyncInput): void {
  if (!validDate(input.sentAt)) throw invalid('sentAt', 'invalid', 'This is not a time.');
  if (!Array.isArray(input.events) || input.events.length < 1 || input.events.length > SYNC_MAX_EVENTS)
    throw invalid('events', 'count', `1 to ${SYNC_MAX_EVENTS} presses`);
  const ids = new Set<string>();
  input.events.forEach((e, i) => {
    if (!isUuid(e.clientEventId) || !isUuid(e.employeeId) || !isUuid(e.pinId))
      throw invalid(`events.${i}`, 'invalid', 'An id is not valid.');
    if (!(CLOCK_ACTIONS as readonly string[]).includes(e.action)) throw invalid(`events.${i}.action`, 'unknown', 'Unknown button.');
    if (!validDate(e.deviceRecordedAt)) throw invalid(`events.${i}.deviceRecordedAt`, 'invalid', 'This is not a time.');
    const before = input.events[i - 1];
    if ((before && e.deviceRecordedAt < before.deviceRecordedAt) || e.deviceRecordedAt > input.sentAt)
      throw invalid('events', 'order', 'The presses come in the order pressed, before the sending.');
    if (ids.has(e.clientEventId)) throw invalid('events', 'duplicate', 'A press is sent once per batch.');
    ids.add(e.clientEventId);
  });
}

interface Refused {
  action: ClockAction;
  at: Date;
}

/**
 * T-26: the phone's buffer, applied in order. An event refused, older than `time.offline.maxAgeHours` when it arrives,
 * or from a phone whose clock is off by more than `time.offline.maxSkewMinutes` is a conflict, and so is each later
 * event of that person in the batch. The same batch sent again answers each event as it was (X-19, P4-6).
 */
export async function syncOffline(k: KioskContext, batchId: string, input: SyncInput): Promise<SyncResult> {
  if (!isUuid(batchId)) throw notFound();
  checkInput(input);
  const skewMs = k.now.getTime() - input.sentAt.getTime();
  const skewSeconds = Math.round(skewMs / 1000);
  const settings = await withScope(kioskScope(k), async (tx) => {
    const [device] = await tx.$queryRaw<{ status: string }[]>`SELECT status FROM kiosk_devices WHERE id = ${k.deviceId}::uuid FOR SHARE`;
    if (device?.status !== 'ACTIVE') throw deviceNotRegistered();
    await tx.kioskSyncBatch.createMany({
      data: { id: batchId, unitId: k.unitId, kioskDeviceId: k.deviceId, receivedAt: k.now, sentAt: input.sentAt, skewSeconds },
      skipDuplicates: true,
    });
    const batch = await tx.kioskSyncBatch.findUnique({ where: { id: batchId }, select: { kioskDeviceId: true } });
    // Another phone's batch id (or another hotel's, which this scope cannot see) answers like a record that is not there.
    if (!batch || batch.kioskDeviceId !== k.deviceId) throw notFound();
    const at = { at: k.now };
    return {
      maxAgeMs: (await getSetting(tx, TIME_CLOCK_SETTINGS.offlineMaxAgeHours, at)) * 3_600_000,
      maxSkewMs: (await getSetting(tx, TIME_CLOCK_SETTINGS.offlineMaxSkewMinutes, at)) * 60_000,
    };
  });
  const people = [...new Set(input.events.map((e) => e.employeeId))];
  const outcomes = new Map<string, SyncEventOutcome>();
  for (const employeeId of people) {
    const events = input.events.filter((e) => e.employeeId === employeeId);
    const done = await withScope(kioskScope(k), (tx) =>
      syncPerson(tx, k, batchId, employeeId, events, { ...settings, skewMs, skewSeconds }),
    );
    for (const o of done) outcomes.set(o.clientEventId, o);
  }
  await withScope(kioskScope(k), (tx) =>
    tx.kioskDevice.update({ where: { id: k.deviceId }, data: { lastSyncedAt: k.now, lastSeenAt: k.now } }),
  );
  return {
    batchId,
    skewSeconds,
    events: input.events.map(
      (e) => outcomes.get(e.clientEventId) ?? { clientEventId: e.clientEventId, outcome: 'CONFLICT', code: 'unknown' },
    ),
  };
}

async function syncPerson(
  tx: Tx,
  k: KioskContext,
  batchId: string,
  employeeId: string,
  events: SyncEventInput[],
  s: { maxAgeMs: number; maxSkewMs: number; skewMs: number; skewSeconds: number },
): Promise<SyncEventOutcome[]> {
  await lockEmployee(tx, employeeId);
  const outcomes: SyncEventOutcome[] = [];
  const refused: Refused[] = [];
  let blocked = false;
  let applied = 0;
  for (const e of events) {
    const offline: OfflinePress = {
      at: new Date(e.deviceRecordedAt.getTime() + s.skewMs),
      deviceRecordedAt: e.deviceRecordedAt,
      batchId,
      skewSeconds: s.skewSeconds,
    };
    // The conflict is kept as a clock event of its own (no record version), so the same batch again answers it (P4-6).
    const conflict = async (code: string) => {
      await tx.$executeRaw`SAVEPOINT offline_conflict`;
      try {
        await tx.clockEvent.create({
          data: {
            id: newId(),
            unitId: k.unitId,
            clientEventId: e.clientEventId,
            employeeId,
            eventType: e.action,
            source: 'KIOSK',
            kioskDeviceId: k.deviceId,
            occurredAt: offline.at,
            deviceRecordedAt: e.deviceRecordedAt,
            receivedAt: k.now,
            capturedOffline: true,
            syncBatchId: batchId,
            clockSkewSeconds: s.skewSeconds,
            pinVerifiedOffline: true,
            processing: 'CONFLICT',
          },
        });
        await tx.$executeRaw`RELEASE SAVEPOINT offline_conflict`;
      } catch (error) {
        await tx.$executeRaw`ROLLBACK TO SAVEPOINT offline_conflict`;
        if (!isUniqueViolation(error)) throw error;
        // The press id is held by another hotel's event: nothing is written for it.
        blocked = true;
        outcomes.push({ clientEventId: e.clientEventId, outcome: 'CONFLICT', code: 'sent_before' });
        return;
      }
      refused.push({ action: e.action, at: offline.at });
      blocked = true;
      outcomes.push({ clientEventId: e.clientEventId, outcome: 'CONFLICT', code });
    };
    // X-19, P4-6: an event sent before answers as it was; another person's id is a conflict that writes nothing.
    const before = await tx.clockEvent.findUnique({
      where: { clientEventId: e.clientEventId },
      select: { employeeId: true, processing: true },
    });
    if (before) {
      const same = before.employeeId === employeeId && before.processing === 'APPLIED';
      if (!same) blocked = true;
      outcomes.push({ clientEventId: e.clientEventId, outcome: same ? 'APPLIED' : 'CONFLICT', code: same ? null : 'sent_before' });
      continue;
    }
    if (blocked) await conflict('after_conflict');
    else if (Math.abs(s.skewMs) > s.maxSkewMs) await conflict('clock_skew');
    else if (k.now.getTime() - offline.at.getTime() > s.maxAgeMs) await conflict('too_old');
    else {
      await tx.$executeRaw`SAVEPOINT offline_press`;
      try {
        await applyOfflinePress(tx, k, { clientEventId: e.clientEventId, employeeId, pinId: e.pinId, action: e.action, offline });
        await tx.$executeRaw`RELEASE SAVEPOINT offline_press`;
        applied += 1;
        outcomes.push({ clientEventId: e.clientEventId, outcome: 'APPLIED', code: null });
      } catch (error) {
        await tx.$executeRaw`ROLLBACK TO SAVEPOINT offline_press`;
        // A phone revoked meanwhile stops the whole sending (the phone drops its buffer, T-25).
        if (error instanceof AppError && error.code === 'DEVICE_NOT_REGISTERED') throw error;
        if (error instanceof AppError)
          await conflict(
            error.code === 'VALIDATION_ERROR' || error.code === 'INVALID_STATE' ? (error.details?.[0]?.code ?? error.code) : error.code,
          );
        // The press id is held by another hotel's event: `conflict` finds it again and writes nothing.
        else if (isUniqueViolation(error)) await conflict('sent_before');
        else throw error;
      }
    }
  }
  if (refused.length > 0) await openConflictCorrections(tx, k, employeeId, refused);
  if (applied > 0 || refused.length > 0)
    await tx.$executeRaw`
      UPDATE kiosk_sync_batches SET applied_count = applied_count + ${applied}, conflict_count = conflict_count + ${refused.length}
      WHERE id = ${batchId}::uuid`;
  return outcomes;
}

// ── The conflict's correction (review 11, P4-4, P4-5) ──

const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);

/** The person's current record in the hotel whose session holds the moment, if any. */
async function recordAt(tx: Tx, unitId: string, employeeId: string, at: Date, now: Date): Promise<RecordRow | null> {
  const [row] = await tx.$queryRaw<{ id: string }[]>`
    SELECT t.id FROM time_records t
    WHERE t.employee_id = ${employeeId}::uuid AND t.unit_id = ${unitId}::uuid AND t.version_reason <> 'VOIDED'
      AND NOT EXISTS (SELECT 1 FROM time_records n WHERE n.record_key = t.record_key AND n.version_no > t.version_no)
      AND t.start_at <= ${at} AND coalesce(t.end_at, ${now}) >= ${at}
    ORDER BY t.start_at DESC LIMIT 1`;
  return row ? versionRow(tx, row.id) : null;
}

interface Asked {
  target: CorrectionTarget;
  pauseKey: string | null;
  original: Record<string, unknown> | null;
  requested: Record<string, unknown>;
}

/**
 * What the correction asks for: the entry the first refused press of the day aimed at, with the record's entry as it
 * stands as the original and the phone's time as the requested value (approvable as asked, P4-4). Without a record the
 * missing day, from the day's refused presses. A value the presses do not give stays empty; the decider then approves
 * it adjusted.
 */
function askedOf(record: RecordRow | null, day: Refused[]): Asked {
  const [first, ...rest] = day as [Refused, ...Refused[]];
  if (!record) {
    const pauses: { startAt: string | null; endAt: string | null }[] = [];
    for (const r of day) {
      if (r.action === 'PAUSE_START') pauses.push({ startAt: iso(r.at), endAt: null });
      const open = pauses[pauses.length - 1];
      if (r.action === 'PAUSE_END') {
        if (open && open.endAt === null) open.endAt = iso(r.at);
        else pauses.push({ startAt: null, endAt: iso(r.at) });
      }
    }
    return {
      target: 'MISSING_RECORD',
      pauseKey: null,
      original: null,
      requested: {
        startAt: iso(day.find((r) => r.action === 'WORK_START')?.at),
        endAt: iso(day.filter((r) => r.action === 'WORK_END').at(-1)?.at),
        pauses,
      },
    };
  }
  const at = { at: iso(first.at) };
  if (first.action === 'WORK_START') return { target: 'WORK_START', pauseKey: null, original: { at: iso(record.startAt) }, requested: at };
  if (first.action === 'WORK_END') return { target: 'WORK_END', pauseKey: null, original: { at: iso(record.endAt) }, requested: at };
  const pauses = record.pauses.filter((p) => p.startAt <= first.at);
  const pause = pauses[pauses.length - 1];
  if (first.action === 'PAUSE_START') {
    if (pause && (pause.endAt === null || pause.endAt >= first.at))
      return { target: 'PAUSE_START', pauseKey: pause.pauseKey, original: { at: iso(pause.startAt) }, requested: at };
    const end = rest.find((r) => r.action === 'PAUSE_END')?.at;
    return { target: 'ADD_PAUSE', pauseKey: null, original: null, requested: { startAt: iso(first.at), endAt: iso(end) } };
  }
  if (pause) return { target: 'PAUSE_END', pauseKey: pause.pauseKey, original: { at: iso(pause.endAt) }, requested: at };
  return { target: 'ADD_PAUSE', pauseKey: null, original: null, requested: { startAt: null, endAt: iso(first.at) } };
}

/**
 * T-26, P4-4, P4-5: one correction per person and work day with a conflict (origin `SYSTEM_OFFLINE_CONFLICT`), in the
 * transaction that kept the conflict events, so a conflict never waits without its correction. An open request on the
 * same entry, or the same missing day, is joined: the phone's times go into its history, and no second request opens.
 */
async function openConflictCorrections(tx: Tx, k: KioskContext, employeeId: string, refused: Refused[]): Promise<void> {
  const days = new Map<string, Refused[]>();
  // A refused work start opens a missing day on its own Berlin date (T-9); the refused presses after it without a
  // record belong to that day until its work end, also past midnight (4c-4: a night session was split in two).
  let session: string | null = null;
  for (const r of refused) {
    const record = await recordAt(tx, k.unitId, employeeId, r.at, k.now);
    let day: string;
    if (record) day = record.recordKey;
    else if (r.action === 'WORK_START' || session === null) {
      day = berlinDate(r.at);
      session = r.action === 'WORK_START' ? day : null;
    } else day = session;
    if (!record && r.action === 'WORK_END') session = null;
    days.set(day, [...(days.get(day) ?? []), r]);
  }
  for (const day of days.values()) {
    const first = day[0] as Refused;
    const record = await recordAt(tx, k.unitId, employeeId, first.at, k.now);
    const asked = askedOf(record, day);
    const workDate = record ? record.workDate : dateOnly(berlinDate(first.at));
    const pending: CorrectionRequest | null = await tx.correctionRequest.findFirst({
      where: record
        ? { recordKey: record.recordKey, target: asked.target, pauseKey: asked.pauseKey, state: 'PENDING' }
        : { unitId: k.unitId, employeeId, workDate, target: 'MISSING_RECORD', recordKey: null, state: 'PENDING' },
    });
    if (pending) {
      await writeAudit(tx, SYSTEM_ACTOR, {
        unitId: k.unitId,
        module: 'time',
        entityType: 'CorrectionRequest',
        entityId: pending.id,
        processNumber: pending.number,
        action: 'UPDATE',
        changes: [{ field: 'offlineCapture', old: null, new: asked.requested }],
      });
      continue;
    }
    const departmentId = record
      ? record.endAt === null && record.shiftKey
        ? ((await publishedShiftByKey(tx, record.unitId, record.shiftKey))?.unitDepartmentId ?? record.unitDepartmentId)
        : record.unitDepartmentId
      : await assignmentDepartment(tx, k.unitId, employeeId, berlinDate(first.at));
    const id = newId();
    const number = await allocateProcessNumber(tx, {
      unitId: k.unitId,
      type: 'COR',
      entityType: 'CorrectionRequest',
      entityId: id,
      at: k.now,
    });
    const row = await tx.correctionRequest.create({
      data: {
        id,
        unitId: k.unitId,
        number,
        employeeId,
        workDate,
        unitDepartmentId: departmentId,
        recordKey: record?.recordKey ?? null,
        pauseKey: asked.pauseKey,
        origin: 'SYSTEM_OFFLINE_CONFLICT',
        target: asked.target,
        originalValue: (asked.original ?? undefined) as object | undefined,
        requestedValue: asked.requested as object,
        createdAt: k.now,
        updatedAt: k.now,
      },
    });
    await writeAudit(tx, SYSTEM_ACTOR, {
      unitId: k.unitId,
      module: 'time',
      entityType: 'CorrectionRequest',
      entityId: id,
      processNumber: number,
      action: 'CREATE',
      changes: [
        { field: 'origin', old: null, new: 'SYSTEM_OFFLINE_CONFLICT' },
        { field: 'target', old: null, new: asked.target },
        { field: 'requestedValue', old: null, new: asked.requested },
      ],
    });
    // T-39: it waits in My Approvals, asked by nobody; it needs no completion (P4-4).
    await openCorrectionApproval(tx, null, row);
  }
}
