// Build step 6, part 4, slice 4b-1 (docs/plans/time-clock-part4.md, T-25, T-42, D-4): a PIN's offline check value for
// one reception phone. Made only where the portal sees the PIN in plain: when it is given (`assignPin`, for the active
// phones with the buffer on in the person's hotels the giver sees) and when it is typed right online on a phone that has
// none for it yet (`identify`). Derived secrets, not records: deleted when the PIN or the phone stops, or the buffer is
// switched off. Row-level security keeps each row in its phone's hotel, so a deletion reaches only the hotels the caller
// sees; the phone's next list removes what is left over (`offlineListFor`). No audit entries.
import type { Tx } from '../../db/scope';
import { offlineVerifier } from './secrets';

/** Makes the phone's check value for the PIN, unless it has one. */
export async function saveVerifier(tx: Tx, device: { id: string; unitId: string }, pinId: string, pin: string): Promise<void> {
  const verifier = await offlineVerifier(device.id, pin);
  await tx.kioskOfflineVerifier.createMany({
    data: { kioskDeviceId: device.id, kioskPinId: pinId, unitId: device.unitId, verifier },
    skipDuplicates: true,
  });
}

/** T-42: a new PIN, for every active phone with the buffer on in the given hotels (the ones the caller sees). */
export async function saveVerifiersForPin(tx: Tx, unitIds: readonly string[], pinId: string, pin: string): Promise<void> {
  if (unitIds.length === 0) return;
  const phones = await tx.kioskDevice.findMany({
    where: { unitId: { in: [...unitIds] }, status: 'ACTIVE', offlineEnabled: true },
    select: { id: true, unitId: true },
    orderBy: { id: 'asc' },
  });
  for (const phone of phones) await saveVerifier(tx, phone, pinId, pin);
}

/** T-42: a PIN that stops (a new one, the leaver's revocation): its check values on every phone the caller sees. */
export async function dropVerifiersOfPerson(tx: Tx, employeeId: string): Promise<void> {
  await tx.kioskOfflineVerifier.deleteMany({ where: { kioskPin: { employeeId } } });
}

/** T-42: a phone replaced or revoked, or its buffer switched off. */
export async function dropVerifiersOfDevice(tx: Tx, deviceId: string): Promise<void> {
  await tx.kioskOfflineVerifier.deleteMany({ where: { kioskDeviceId: deviceId } });
}
