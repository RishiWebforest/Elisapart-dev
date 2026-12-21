// Build step 6, part 4, slice 4b-1 (docs/plans/time-clock-part4.md, T-25, D-4, D-5, D-7): what a reception phone with
// its offline buffer on keeps for the time the network is down. The phone fetches its list after each PIN typed online
// and every 15 minutes; offline it checks a typed PIN against the check values and keeps the press for `syncOffline`.
// Runs in the phone's hotel only, as the phone's other requests.
import { withScope } from '../../db/scope';
import { berlinDate, nextDay } from '../../platform/dates';
import { AppError } from '../../platform/errors';
import { TIME_CLOCK_SETTINGS } from '../../platform/settings/catalogue';
import { getSetting } from '../../platform/settings/settings.service';
import { whoWorks } from '../roster/presence';
import {
  assignmentDepartment,
  departmentName,
  deviceNotRegistered,
  kioskScope,
  openSession,
  stateOf,
  type ClockState,
  type KioskContext,
} from './clock.service';
import { OFFLINE_ITERATIONS, offlineSalt } from './secrets';
import { assertTimeClockOn } from './shared';

export interface OfflinePerson {
  /** The person: the phone sends it with each press it kept (`syncOffline`). */
  employeeId: string;
  /** The PIN the check value belongs to: the phone sends it with each press it kept (review 11, P4-3). */
  pinId: string;
  name: string;
  department: string | null;
  /** PBKDF2-SHA-256 of the PIN with the phone's salt, base64url. */
  verifier: string;
  state: ClockState;
  sinceAt: Date | null;
}

export interface OfflineList {
  generatedAt: Date;
  /** The phone's salt (base64url) and the iterations: the phone works out a typed PIN's value the same way. */
  salt: string;
  iterations: number;
  /** `time.offline.maxAgeHours`: a list older than this takes no more PINs. */
  maxAgeHours: number;
  pinLength: number;
  /** T-5 offline: the phone counts wrong PINs as online (`auth.kiosk.*`, the hotel's values). */
  maxPinFailures: number;
  pinPauseSeconds: number;
  pinFailWindowMinutes: number;
  people: OfflinePerson[];
}

/**
 * T-25: the people with an active PIN and a check value on this phone who work in the hotel today or tomorrow, or are
 * in service there now, each with their state at this moment. Check values of PINs that stopped are deleted here (a
 * deactivation in another hotel's scope cannot reach them). The buffer switched off answers `INVALID_STATE`.
 */
export async function offlineListFor(k: KioskContext): Promise<OfflineList> {
  return withScope(kioskScope(k), async (tx) => {
    const device = await tx.kioskDevice.findUnique({ where: { id: k.deviceId }, select: { status: true, offlineEnabled: true } });
    if (!device || device.status !== 'ACTIVE') throw deviceNotRegistered();
    await assertTimeClockOn(tx, k.unitId);
    if (!device.offlineEnabled) throw new AppError('INVALID_STATE', 409, 'The offline buffer is switched off for this phone.');
    await tx.kioskOfflineVerifier.deleteMany({ where: { kioskDeviceId: k.deviceId, kioskPin: { revokedAt: { not: null } } } });
    const at = { unitId: k.unitId, at: k.now };
    const maxAgeHours = await getSetting(tx, TIME_CLOCK_SETTINGS.offlineMaxAgeHours, at);
    const pinLength = await getSetting(tx, TIME_CLOCK_SETTINGS.pinLength, at);
    const maxPinFailures = await getSetting(tx, TIME_CLOCK_SETTINGS.maxPinFailures, at);
    const pinPauseSeconds = await getSetting(tx, TIME_CLOCK_SETTINGS.pinPauseSeconds, at);
    const pinFailWindowMinutes = await getSetting(tx, TIME_CLOCK_SETTINGS.pinFailWindowMinutes, at);
    const rows = await tx.kioskOfflineVerifier.findMany({
      where: { kioskDeviceId: k.deviceId, kioskPin: { revokedAt: null } },
      select: {
        verifier: true,
        kioskPin: { select: { id: true, employee: { select: { id: true, firstName: true, lastName: true } } } },
      },
    });
    const today = berlinDate(k.now);
    const tomorrow = nextDay(today);
    const works = await whoWorks(
      tx,
      k.unitId,
      rows.map((row) => row.kioskPin.employee.id),
      today,
      tomorrow,
    );
    const people: OfflinePerson[] = [];
    for (const row of rows) {
      const person = row.kioskPin.employee;
      const open = await openSession(tx, k.unitId, person.id);
      if (!open && !works(person.id, today) && !works(person.id, tomorrow)) continue;
      const departmentId = open?.unitDepartmentId ?? (await assignmentDepartment(tx, k.unitId, person.id, today));
      people.push({
        employeeId: person.id,
        pinId: row.kioskPin.id,
        name: `${person.firstName} ${person.lastName}`,
        department: await departmentName(tx, departmentId),
        verifier: Buffer.from(row.verifier).toString('base64url'),
        ...stateOf(open),
      });
    }
    people.sort((a, b) => a.name.localeCompare(b.name, 'de') || a.pinId.localeCompare(b.pinId));
    return {
      generatedAt: k.now,
      salt: offlineSalt(k.deviceId).toString('base64url'),
      iterations: OFFLINE_ITERATIONS,
      maxAgeHours,
      pinLength,
      maxPinFailures,
      pinPauseSeconds,
      pinFailWindowMinutes,
      people,
    };
  });
}
