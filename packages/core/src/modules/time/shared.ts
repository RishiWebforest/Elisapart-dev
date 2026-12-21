// Build step 6, part 1 (docs/plans/time-clock.md): what the time module's services share, and what other modules
// call. Kept free of the services so `hr` can call it without importing them.
import type { Tx } from '../../db/scope';
import { AppError } from '../../platform/errors';
import { dropVerifiersOfPerson } from './offline-verifiers';

/**
 * The reception phone works only where the hotel has the time module switched on (any stage but OFF: in Test and
 * Pilot the hotel tries it with its own people). Read in the caller's scope, which holds the hotel.
 */
export async function assertTimeClockOn(tx: Tx, unitId: string): Promise<void> {
  if (!(await timeClockOn(tx, unitId))) throw new AppError('MODULE_DISABLED', 409, 'The time clock is switched off for this hotel.');
}

/** Whether the hotel's time module is in any stage but OFF (the hotels that use the reception phone and PINs). */
export async function timeClockOn(tx: Tx, unitId: string): Promise<boolean> {
  const row = await tx.unitModule.findFirst({ where: { unitId, module: 'time' }, select: { stage: true } });
  return Boolean(row && row.stage !== 'OFF');
}

/** Whether the person has an active clock-in PIN (the onboarding item, the PIN card). Never the PIN. */
export async function hasActivePin(tx: Tx, employeeId: string): Promise<boolean> {
  return (await tx.kioskPin.count({ where: { employeeId, revokedAt: null } })) > 0;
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
  // T-42: its offline check values go too (in the hotels the caller sees; each phone's next list drops the rest).
  if (done.count > 0) await dropVerifiersOfPerson(tx, employeeId);
  return done.count > 0;
}

/**
 * Review 10 F-04: a press or a status for a person who was deactivated is refused. Read after the person's lock, so a
 * deactivation at the same moment either came first (refused here) or waits for this change.
 */
export async function assertStillEmployed(tx: Tx, employeeId: string): Promise<void> {
  const person = await tx.employee.findUnique({ where: { id: employeeId }, select: { lifecycleStatus: true } });
  if (!person) throw new AppError('NOT_FOUND', 404, 'Not found.');
  if (person.lifecycleStatus === 'DEACTIVATED') throw new AppError('INVALID_STATE', 409, 'This person is no longer employed.');
}
