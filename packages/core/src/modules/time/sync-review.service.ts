// Build step 6, part 4, slice 4b-3 (docs/plans/time-clock-part4.md, T-43, D-6): the sendings of a hotel's reception
// phones whose applied offline presses wait to be looked at ("2 Offline-Buchungen synchronisiert – bitte prüfen" on
// ADM-07 and ADM-08). The presses count at once; marking a sending reviewed changes no record. A conflict needs no mark:
// it waits as a correction.
import { withScope } from '../../db/scope';
import { writeAudit } from '../../platform/audit/audit.service';
import { AppError } from '../../platform/errors';
import { isUuid } from '../../platform/lists';
import { authorize, can } from '../../platform/rights/engine/authorize';
import { actorOf, scopeOf } from '../../platform/rights/engine/context';
import type { AuthContext } from '../../platform/rights/engine/types';
import type { ClockAction } from './clock.service';

const VIEW = 'time.records_view';
const EDIT = 'time.records_edit';

export interface SyncBatchPress {
  employeeId: string;
  name: string;
  action: ClockAction;
  /** The press moment as booked (the phone's time with its skew taken out). */
  at: Date;
  /** The phone's own clock when the button was pressed. */
  deviceRecordedAt: Date | null;
  recordKey: string | null;
}

export interface SyncBatchView {
  id: string;
  deviceId: string;
  deviceName: string;
  receivedAt: Date;
  sentAt: Date;
  skewSeconds: number;
  appliedCount: number;
  conflictCount: number;
  presses: SyncBatchPress[];
  version: number;
}

export interface SyncBatchesView {
  unitId: string;
  batches: SyncBatchView[];
  /** "Als geprüft markieren": the edit right in the hotel, not in a view as another person. */
  mayReview: boolean;
}

const notFound = () => new AppError('NOT_FOUND', 404, 'This record does not exist.');
const wholeHotel = () =>
  new AppError('PERMISSION_DENIED', 403, 'The records of a hotel are for who sees all of them.', [
    { field: 'permission', code: VIEW, message: 'For all records of the hotel.' },
  ]);

/** T-43: the hotel's sendings with applied presses not reviewed yet, newest first, for who sees all its records. */
export async function syncBatchesToReview(ctx: AuthContext, unitId: string): Promise<SyncBatchesView> {
  if (!isUuid(unitId)) throw new AppError('UNIT_OUT_OF_SCOPE', 403, 'This hotel is not in your area.');
  return withScope(scopeOf(ctx), async (tx) => {
    const { scopes } = await authorize(tx, ctx, VIEW, { unitId, access: 'read' });
    if (!scopes.includes('ALL')) throw wholeHotel();
    const rows = await tx.kioskSyncBatch.findMany({
      where: { unitId, reviewedAt: null, appliedCount: { gt: 0 } },
      orderBy: [{ receivedAt: 'desc' }, { id: 'desc' }],
      include: {
        kioskDevice: { select: { name: true } },
        clockEvents: {
          where: { processing: 'APPLIED' },
          orderBy: { occurredAt: 'asc' },
          select: {
            employeeId: true,
            eventType: true,
            occurredAt: true,
            deviceRecordedAt: true,
            employee: { select: { firstName: true, lastName: true } },
            records: { select: { recordKey: true }, take: 1 },
          },
        },
      },
    });
    const mayReview = !ctx.viewAs && (await can(tx, ctx, EDIT, { unitId, access: 'write' }));
    return {
      unitId,
      mayReview,
      batches: rows.map((b) => ({
        id: b.id,
        deviceId: b.kioskDeviceId,
        deviceName: b.kioskDevice.name,
        receivedAt: b.receivedAt,
        sentAt: b.sentAt,
        skewSeconds: b.skewSeconds,
        appliedCount: b.appliedCount,
        conflictCount: b.conflictCount,
        version: b.version,
        presses: b.clockEvents.map((e) => ({
          employeeId: e.employeeId,
          name: `${e.employee.firstName} ${e.employee.lastName}`,
          action: e.eventType as ClockAction,
          at: e.occurredAt,
          deviceRecordedAt: e.deviceRecordedAt,
          recordKey: e.records[0]?.recordKey ?? null,
        })),
      })),
    };
  });
}

/**
 * T-43: "Als geprüft markieren" by who holds `time.records_edit` in the hotel, once, with the version. Written to the
 * phone's history. Another hotel's sending answers "not found" (R-19).
 */
export async function reviewSyncBatch(
  ctx: AuthContext,
  id: string,
  input: { version: number },
): Promise<{ id: string; reviewedAt: Date; version: number }> {
  if (!isUuid(id)) throw notFound();
  return withScope(scopeOf(ctx), async (tx) => {
    const seen = await tx.kioskSyncBatch.findUnique({ where: { id }, select: { unitId: true } });
    if (!seen) throw notFound();
    await authorize(tx, ctx, EDIT, { unitId: seen.unitId, access: 'write' });
    await tx.$queryRaw`SELECT 1 AS locked FROM kiosk_sync_batches WHERE id = ${id}::uuid FOR UPDATE`;
    const row = await tx.kioskSyncBatch.findUniqueOrThrow({ where: { id } });
    if (row.reviewedAt) throw new AppError('ALREADY_DECIDED', 409, 'This sending was already marked as reviewed.');
    if (row.version !== input.version)
      throw new AppError('VERSION_CONFLICT', 409, 'Someone else changed this in the meantime. Please reload.');
    const done = await tx.kioskSyncBatch.update({
      where: { id },
      data: { reviewedAt: ctx.now, reviewedById: ctx.principal.userId, version: { increment: 1 } },
    });
    await writeAudit(tx, actorOf(ctx, row.unitId), {
      unitId: row.unitId,
      module: 'time',
      entityType: 'KioskDevice',
      entityId: row.kioskDeviceId,
      action: 'UPDATE',
      changes: [
        { field: 'syncReviewed', old: null, new: { batchId: id, applied: row.appliedCount, receivedAt: row.receivedAt.toISOString() } },
      ],
    });
    return { id, reviewedAt: ctx.now, version: done.version };
  });
}
