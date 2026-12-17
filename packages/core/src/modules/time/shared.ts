// Build step 6, part 1 (docs/plans/time-clock.md): what the time module's services share, and what other modules
// call. Kept free of the services so `hr` can call it without importing them.
import type { Tx } from '../../db/scope';
import { AppError } from '../../platform/errors';

/**
 * The reception phone works only where the hotel has the time module switched on (any stage but OFF: in Test and
 * Pilot the hotel tries it with its own people). Read in the caller's scope, which holds the hotel.
 */
export async function assertTimeClockOn(tx: Tx, unitId: string): Promise<void> {
  const row = await tx.unitModule.findFirst({ where: { unitId, module: 'time' }, select: { stage: true } });
  if (!row || row.stage === 'OFF') throw new AppError('MODULE_DISABLED', 409, 'The time clock is switched off for this hotel.');
}

/**
 * T-4: the person's active PIN ends (offboarding). Called inside the deactivation, after its `lockEmployee`
 * (the lock order of `assignPin`: the person, then the PIN rows). `byUserId` null: the job did it.
 */
export async function revokePinOf(tx: Tx, employeeId: string, byUserId: string | null, now: Date): Promise<boolean> {
  const done = await tx.kioskPin.updateMany({
    where: { employeeId, revokedAt: null },
    data: { revokedAt: now, revokedById: byUserId, revokeReason: 'OFFBOARDED' },
  });
  return done.count > 0;
}
