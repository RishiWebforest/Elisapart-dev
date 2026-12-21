// Build step 6, part 4, slice 4b-1 (docs/plans/time-clock-part4.md, T-25, T-42, D-4, D-7): the reception phone's offline
// list and the PIN check values behind it. Each test names its rule.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  AppError,
  assignPin,
  buildAuthContext,
  clearGrantCache,
  clock,
  createDepartment,
  createEmployee,
  deactivateNow,
  disconnectDb,
  getEmployee,
  identify,
  listKioskDevices,
  newId,
  offlineListFor,
  registerKioskDevice,
  revokeKioskDevice,
  setUnitDepartment,
  updateKioskDevice,
  type KioskContext,
} from '../src';
import { OFFLINE_ITERATIONS, offlineSalt, offlineVerifier } from '../src/modules/time/secrets';
import { stopSenderBoss } from '../src/platform/jobs';
import { unusedPin } from '../src/testing';
import { assignRole, createUnit, createUser, dayFromToday, functionValues, moduleLive, system } from './helpers';

const code = (error: unknown) => (error instanceof AppError ? error.code : `non-app-error: ${String(error).slice(0, 200)}`);
const answer = (promise: Promise<unknown>) => promise.then(() => 'ok', code);
const tag = Date.now().toString(36).slice(-5);
const as = (userId: string) => buildAuthContext(userId);
function the<T>(value: T | undefined): T {
  if (value === undefined) throw new Error('missing');
  return value;
}
let unitA: string;
let unitB: string;
let superAdmin: string;
let functionId: string;
const departments = new Map<string, string>();
let departmentId: string;
let counter = 0;

const kiosk = (device: { id: string; unitId: string }, now = new Date()): KioskContext => ({
  deviceId: device.id,
  unitId: device.unitId,
  now,
});

async function newPhone(name: string, unitId = unitA) {
  const id = newId();
  await registerKioskDevice(await as(superAdmin), id, { unitId, name, idleReturnSeconds: 20, displayLocale: 'de' });
  return { id, unitId };
}

async function switchOffline(device: { id: string; unitId: string }, on: boolean) {
  const [view] = (await listKioskDevices(await as(superAdmin), device.unitId)).filter((d) => d.id === device.id);
  return updateKioskDevice(await as(superAdmin), device.id, {
    name: the(view).name,
    idleReturnSeconds: the(view).idleReturnSeconds,
    displayLocale: the(view).displayLocale,
    offlineEnabled: on,
    version: the(view).version,
  });
}

/** A person of the hotel from `entry` (days from today), with a PIN. */
async function person(firstName: string, entry = -30, unitId = unitA) {
  counter += 1;
  const employee = await createEmployee(await as(superAdmin), newId(), {
    employeeNumber: `OF-${tag}-${counter}`,
    firstName,
    lastName: `Offline ${tag}`,
    email: `of-${newId()}@example.test`,
    phone: '+49 331 555 7272',
    entryDate: dayFromToday(entry),
    unitId,
    unitDepartmentId: await departmentIn(unitId),
    functionValueId: functionId,
  });
  const { pin } = await assignPin(await as(superAdmin), employee.id);
  return { employeeId: employee.id, pin, name: `${firstName} Offline ${tag}` };
}

async function departmentIn(unitId: string): Promise<string> {
  if (!departments.has(unitId)) {
    const made = await setUnitDepartment(await as(superAdmin), unitId, departmentId, true);
    departments.set(unitId, made.inUnit?.unitDepartmentId as string);
  }
  return departments.get(unitId) as string;
}

const verifiersOf = (deviceId: string) =>
  system((tx) => tx.kioskOfflineVerifier.findMany({ where: { kioskDeviceId: deviceId }, include: { kioskPin: true } }));
const activePinId = async (employeeId: string) =>
  (await system((tx) => tx.kioskPin.findFirstOrThrow({ where: { employeeId, revokedAt: null } }))).id;

beforeAll(async () => {
  functionId = (await functionValues(['Rezeption'])).Rezeption as string;
  unitA = await createUnit('OFA');
  unitB = await createUnit('OFB');
  superAdmin = await createUser();
  await assignRole(superAdmin, 'SA');
  clearGrantCache();
  for (const unit of [unitA, unitB]) await moduleLive(unit, ['roster', 'time'], superAdmin);
  departmentId = (
    await createDepartment(await as(superAdmin), newId(), { code: `OF${tag}`.toUpperCase().slice(0, 10), name: `Offline ${tag}` })
  ).id;
});

afterAll(async () => {
  await stopSenderBoss();
  await disconnectDb();
});

describe('T-42: the check values', () => {
  it('a PIN given gets one per active phone with the buffer on in the person’s hotels, salted per phone', async () => {
    const on = await newPhone('Rezeption');
    const off = await newPhone('Ohne Puffer');
    expect((await switchOffline(off, false)).offlineEnabled).toBe(false);
    const other = await newPhone('Anderes Hotel', unitB);
    const p = await person('Anna');
    const pinId = await activePinId(p.employeeId);
    const [row] = (await verifiersOf(on.id)).filter((v) => v.kioskPinId === pinId);
    expect(Buffer.from(the(row).verifier)).toEqual(Buffer.from(await offlineVerifier(on.id, p.pin)));
    expect(the(row).unitId).toBe(unitA);
    expect(Buffer.from(the(row).verifier)).not.toEqual(Buffer.from(await offlineVerifier(off.id, p.pin)));
    expect((await verifiersOf(off.id)).filter((v) => v.kioskPinId === pinId)).toHaveLength(0);
    expect((await verifiersOf(other.id)).filter((v) => v.kioskPinId === pinId)).toHaveLength(0);
  });

  it('a new PIN replaces the values; the deactivation deletes them', async () => {
    const phone = await newPhone('Rezeption 2');
    const p = await person('Bert');
    const first = await activePinId(p.employeeId);
    const { pin } = await assignPin(await as(superAdmin), p.employeeId);
    const second = await activePinId(p.employeeId);
    const rows = (await verifiersOf(phone.id)).filter((v) => v.kioskPin.employeeId === p.employeeId);
    expect(rows.map((v) => v.kioskPinId)).toEqual([second]);
    expect(second).not.toBe(first);
    expect(Buffer.from(the(rows[0]).verifier)).toEqual(Buffer.from(await offlineVerifier(phone.id, pin)));
    const detail = await getEmployee(await as(superAdmin), p.employeeId);
    await deactivateNow(await as(superAdmin), p.employeeId, { version: detail.version, reason: 'Test T-42' });
    expect(await system((tx) => tx.kioskOfflineVerifier.count({ where: { kioskPin: { employeeId: p.employeeId } } }))).toBe(0);
  });

  it('a phone without a value gets it with the first right PIN typed online, only with the buffer on', async () => {
    const p = await person('Cleo');
    const later = await newPhone('Später');
    const pinId = await activePinId(p.employeeId);
    expect(await verifiersOf(later.id)).toHaveLength(0);
    expect(await answer(identify(kiosk(later), await unusedPin()))).toBe('PIN_NOT_RECOGNISED');
    expect(await verifiersOf(later.id)).toHaveLength(0);
    await identify(kiosk(later), p.pin);
    expect((await verifiersOf(later.id)).map((v) => v.kioskPinId)).toEqual([pinId]);
    // Typed again: still one.
    await identify(kiosk(later), p.pin);
    expect(await verifiersOf(later.id)).toHaveLength(1);
    const quiet = await newPhone('Ohne Puffer 2');
    await switchOffline(quiet, false);
    await identify(kiosk(quiet), p.pin);
    expect(await verifiersOf(quiet.id)).toHaveLength(0);
  });

  it('switching the buffer off, revoking or replacing the phone deletes its values', async () => {
    const p = await person('Dora');
    const a = await newPhone('Puffer aus');
    await identify(kiosk(a), p.pin);
    expect(await verifiersOf(a.id)).toHaveLength(1);
    const view = await switchOffline(a, false);
    expect(view).toMatchObject({ offlineEnabled: false, lastSyncedAt: null });
    expect(await verifiersOf(a.id)).toHaveLength(0);
    const entry = await system((tx) =>
      tx.auditEntry.findFirst({ where: { entityType: 'KioskDevice', entityId: a.id, action: 'UPDATE' }, orderBy: { occurredAt: 'desc' } }),
    );
    expect(entry?.changes).toEqual([{ field: 'offlineEnabled', old: true, new: false }]);
    await switchOffline(a, true);
    await identify(kiosk(a), p.pin);
    expect(await verifiersOf(a.id)).toHaveLength(1);

    const b = await newPhone('Widerrufen');
    await identify(kiosk(b), p.pin);
    const [bView] = (await listKioskDevices(await as(superAdmin), unitA)).filter((d) => d.id === b.id);
    await revokeKioskDevice(await as(superAdmin), b.id, { version: the(bView).version });
    expect(await verifiersOf(b.id)).toHaveLength(0);

    await registerKioskDevice(await as(superAdmin), newId(), {
      unitId: unitA,
      name: 'Ersatz',
      idleReturnSeconds: 20,
      displayLocale: 'de',
      replacesDeviceId: a.id,
    });
    expect(await verifiersOf(a.id)).toHaveLength(0);
  });
});

describe('T-25: the offline list', () => {
  it('lists who works today or tomorrow with a value on this phone, with the state now', async () => {
    const phone = await newPhone('Liste');
    const today = await person('Emil');
    const tomorrow = await person('Frieda', 1);
    const later = await person('Gustav', 3);
    const elsewhere = await person('Hanna', -30, unitB);
    const now = new Date();
    const list = await offlineListFor(kiosk(phone, now));
    expect(list).toMatchObject({
      generatedAt: now,
      iterations: OFFLINE_ITERATIONS,
      maxAgeHours: 12,
      pinLength: today.pin.length,
      maxPinFailures: 5,
      pinPauseSeconds: 60,
      pinFailWindowMinutes: 10,
    });
    expect(list.salt).toBe(offlineSalt(phone.id).toString('base64url'));
    const names = list.people.map((p) => p.name);
    expect(names).toEqual(expect.arrayContaining([today.name, tomorrow.name]));
    expect(names).not.toContain(later.name);
    expect(names).not.toContain(elsewhere.name);
    const emil = the(list.people.find((p) => p.name === today.name));
    expect(emil).toMatchObject({ employeeId: today.employeeId, pinId: await activePinId(today.employeeId), state: 'OFF', sinceAt: null });
    expect(Buffer.from(emil.verifier, 'base64url')).toEqual(Buffer.from(await offlineVerifier(phone.id, today.pin)));

    // In service: the state and since when.
    const start = new Date(now.getTime() - 60_000);
    const seen = await identify(kiosk(phone, start), today.pin);
    await clock(kiosk(phone, start), newId(), { ticket: seen.ticket, action: 'WORK_START' });
    const after = (await offlineListFor(kiosk(phone))).people.find((p) => p.name === today.name);
    expect(after).toMatchObject({ state: 'IN_SERVICE', sinceAt: start });
    const end = await identify(kiosk(phone), today.pin);
    await clock(kiosk(phone), newId(), { ticket: end.ticket, action: 'WORK_END' });
  });

  it('drops the values of PINs that stopped; answers a phone switched off, revoked, or in a hotel switched off', async () => {
    const phone = await newPhone('Aufräumen');
    const p = await person('Ida');
    const oldPin = await activePinId(p.employeeId);
    await assignPin(await as(superAdmin), p.employeeId);
    // A value left over (a revocation in a scope that could not see it).
    await system((tx) =>
      tx.kioskOfflineVerifier.create({ data: { kioskDeviceId: phone.id, kioskPinId: oldPin, unitId: unitA, verifier: Buffer.alloc(32) } }),
    );
    const list = await offlineListFor(kiosk(phone));
    expect(list.people.map((x) => x.pinId)).not.toContain(oldPin);
    expect((await verifiersOf(phone.id)).map((v) => v.kioskPinId)).not.toContain(oldPin);

    await switchOffline(phone, false);
    expect(await answer(offlineListFor(kiosk(phone)))).toBe('INVALID_STATE');
    const [view] = (await listKioskDevices(await as(superAdmin), unitA)).filter((d) => d.id === phone.id);
    await revokeKioskDevice(await as(superAdmin), phone.id, { version: the(view).version });
    expect(await answer(offlineListFor(kiosk(phone)))).toBe('DEVICE_NOT_REGISTERED');

    const unitOff = await createUnit('OFC');
    await moduleLive(unitOff, ['roster', 'time'], superAdmin);
    clearGrantCache();
    const offPhone = await newPhone('Modul aus', unitOff);
    await system((tx) => tx.unitModule.updateMany({ where: { unitId: unitOff, module: 'time' }, data: { stage: 'OFF' } }));
    expect(await answer(offlineListFor(kiosk(offPhone)))).toBe('MODULE_DISABLED');
  });
});
