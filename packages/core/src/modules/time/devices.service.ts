// Build step 6, part 1 (docs/plans/time-clock.md, rules T-1 and T-2; decision 4): a hotel's reception phones.
// An admin holding `admin.kiosk_devices_manage` in the hotel registers the phone while signed in on it; the route
// then sets the device key and ends the admin's session there. Several phones per hotel, each named, each replaced
// or revoked on its own. The key is kept only as its hash. Lock order: the old phone (replacing), then the new row.
import { withScope, type Tx } from '../../db/scope';
import { writeAudit } from '../../platform/audit/audit.service';
import { AppError } from '../../platform/errors';
import { isUuid } from '../../platform/lists';
import { authorize, can, unitsWhere } from '../../platform/rights/engine/authorize';
import { actorOf, scopeOf } from '../../platform/rights/engine/context';
import type { AuthContext } from '../../platform/rights/engine/types';
import { sameIdAgain } from '../../platform/same-id';
import { TIME_CLOCK_SETTINGS } from '../../platform/settings/catalogue';
import { getSetting } from '../../platform/settings/settings.service';
import { writeSecurityEvent, type ClientInfo } from '../auth/events';
import type { KioskContext } from './clock.service';
import { dropVerifiersOfDevice } from './offline-verifiers';
import { deviceKeyHash, newDeviceKey } from './secrets';
import { assertTimeClockOn } from './shared';

const MANAGE = 'admin.kiosk_devices_manage';
export const DISPLAY_LOCALES = ['de', 'en'] as const;

export interface KioskDeviceView {
  id: string;
  unitId: string;
  name: string;
  status: 'ACTIVE' | 'REPLACED' | 'REVOKED';
  idleReturnSeconds: number;
  displayLocale: string;
  registeredAt: Date;
  registeredBy: string;
  lastSeenAt: Date | null;
  replacesDeviceId: string | null;
  revokedAt: Date | null;
  /** D-7: whether the phone keeps presses while the network is down (part 4). */
  offlineEnabled: boolean;
  /** ADM-18's "zuletzt synchronisiert": when the phone last sent its buffer. */
  lastSyncedAt: Date | null;
  version: number;
}

export interface DeviceInput {
  unitId: string;
  name: string;
  idleReturnSeconds: number;
  displayLocale: string;
  replacesDeviceId?: string | null;
}

const notFound = () => new AppError('NOT_FOUND', 404, 'This record does not exist.');
const conflict = () => new AppError('VERSION_CONFLICT', 409, 'Someone else changed this in the meantime. Please reload.');
const invalid = (field: string, code: string, message: string) =>
  new AppError('VALIDATION_ERROR', 400, 'Some fields are not valid.', [{ field, code, message }]);

const select = {
  id: true,
  unitId: true,
  name: true,
  status: true,
  idleReturnSeconds: true,
  displayLocale: true,
  registeredAt: true,
  registeredBy: { select: { displayName: true } },
  lastSeenAt: true,
  replacesDeviceId: true,
  revokedAt: true,
  offlineEnabled: true,
  lastSyncedAt: true,
  version: true,
} as const;

const viewOf = ({
  registeredBy,
  ...row
}: { registeredBy: { displayName: string } } & Omit<KioskDeviceView, 'registeredBy'>): KioskDeviceView => ({
  ...row,
  registeredBy: registeredBy.displayName,
});

function checkInput(input: Omit<DeviceInput, 'unitId'>) {
  const name = input.name.trim();
  if (name.length === 0 || name.length > 60) throw invalid('name', 'length', '1 to 60 characters');
  if (!Number.isInteger(input.idleReturnSeconds) || input.idleReturnSeconds < 5 || input.idleReturnSeconds > 120)
    throw invalid('idleReturnSeconds', 'range', '5 to 120 seconds');
  if (!(DISPLAY_LOCALES as readonly string[]).includes(input.displayLocale)) throw invalid('displayLocale', 'unknown', 'German or English');
}

/** ADM-18: the hotel's reception phones, newest first, replaced and revoked ones included. */
export async function listKioskDevices(ctx: AuthContext, unitId: string): Promise<KioskDeviceView[]> {
  if (!isUuid(unitId)) throw notFound();
  return withScope(scopeOf(ctx), async (tx) => {
    await authorize(tx, ctx, MANAGE, { unitId, access: 'read' });
    const rows = await tx.kioskDevice.findMany({ where: { unitId }, select, orderBy: [{ registeredAt: 'desc' }, { id: 'desc' }] });
    return rows.map(viewOf);
  });
}

/** Whether the reader manages the reception phones of the phone's hotel (a message about the phone, review 10 D-1). */
export async function kioskDeviceAccess(ctx: AuthContext, id: string): Promise<boolean> {
  if (!isUuid(id)) return false;
  return withScope(scopeOf(ctx), async (tx) => {
    const row = await tx.kioskDevice.findUnique({ where: { id }, select: { unitId: true } });
    return row !== null && (await can(tx, ctx, MANAGE, { unitId: row.unitId, access: 'read' }));
  });
}

async function deviceOf(tx: Tx, id: string, unitId: string): Promise<KioskDeviceView | null> {
  const row = await tx.kioskDevice.findUnique({ where: { id }, select });
  return row && row.unitId === unitId ? viewOf(row) : null;
}

/**
 * T-1, T-2: registers the phone the admin is signed in on. Answers the device and, the first time only, its key
 * (the same id again answers the device without a key: X-19, and the route then sets no cookie). Replacing names the
 * old phone, which stops at once.
 */
export async function registerKioskDevice(
  ctx: AuthContext,
  id: string,
  input: DeviceInput,
  client?: ClientInfo,
): Promise<{ device: KioskDeviceView; key: string | null }> {
  if (!isUuid(id) || !isUuid(input.unitId)) throw notFound();
  checkInput(input);
  if (input.replacesDeviceId != null && !isUuid(input.replacesDeviceId)) throw notFound();
  const name = input.name.trim();
  const { key, hash } = newDeviceKey();
  return withScope(scopeOf(ctx), async (tx) => {
    await authorize(tx, ctx, MANAGE, { unitId: input.unitId, access: 'write' });
    const done = await deviceOf(tx, id, input.unitId);
    if (done) return { device: done, key: null };
    await assertTimeClockOn(tx, input.unitId);
    if (input.replacesDeviceId) {
      const [old] = await tx.$queryRaw<{ unit_id: string; status: string }[]>`
        SELECT unit_id, status FROM kiosk_devices WHERE id = ${input.replacesDeviceId}::uuid FOR UPDATE`;
      if (!old || old.unit_id !== input.unitId) throw notFound();
      if (old.status !== 'ACTIVE') throw new AppError('INVALID_STATE', 409, 'This phone was already replaced or revoked.');
      await dropVerifiersOfDevice(tx, input.replacesDeviceId);
      await tx.kioskDevice.update({
        where: { id: input.replacesDeviceId },
        data: {
          status: 'REPLACED',
          revokedAt: ctx.now,
          revokedById: ctx.principal.userId,
          updatedById: ctx.principal.userId,
          version: { increment: 1 },
        },
      });
    }
    await tx.kioskDevice.create({
      data: {
        id,
        unitId: input.unitId,
        name,
        tokenHash: hash,
        registeredById: ctx.principal.userId,
        registeredAt: ctx.now,
        replacesDeviceId: input.replacesDeviceId ?? null,
        idleReturnSeconds: input.idleReturnSeconds,
        displayLocale: input.displayLocale,
        lastSeenAt: ctx.now,
        updatedById: ctx.principal.userId,
      },
    });
    await writeSecurityEvent(tx, {
      type: input.replacesDeviceId ? 'KIOSK_REPLACED' : 'KIOSK_REGISTERED',
      userId: ctx.principal.userId,
      kioskDeviceId: id,
      detail: { unitId: input.unitId, name, ...(input.replacesDeviceId ? { replaces: input.replacesDeviceId } : {}) },
      client,
      at: ctx.now,
    });
    const actor = actorOf(ctx, input.unitId);
    await writeAudit(tx, actor, {
      unitId: input.unitId,
      module: 'time',
      entityType: 'KioskDevice',
      entityId: id,
      action: 'CREATE',
      changes: [
        { field: 'name', old: null, new: name },
        { field: 'idleReturnSeconds', old: null, new: input.idleReturnSeconds },
        { field: 'displayLocale', old: null, new: input.displayLocale },
      ],
    });
    if (input.replacesDeviceId)
      await writeAudit(tx, actor, {
        unitId: input.unitId,
        module: 'time',
        entityType: 'KioskDevice',
        entityId: input.replacesDeviceId,
        action: 'STATUS_CHANGE',
        changes: [{ field: 'status', old: 'ACTIVE', new: 'REPLACED' }],
      });
    const device = await deviceOf(tx, id, input.unitId);
    if (!device) throw notFound();
    return { device, key };
  }).catch((error: unknown) =>
    sameIdAgain(error, async () => {
      const device = await withScope(scopeOf(ctx), (tx) => deviceOf(tx, id, input.unitId));
      return device ? { device, key: null } : null;
    }),
  );
}

/** The phone under its row lock, after the right in its hotel (a phone of a hotel the reader cannot see: not found). */
async function lockedDevice(tx: Tx, ctx: AuthContext, id: string) {
  if (!isUuid(id)) throw notFound();
  const seen = await tx.kioskDevice.findUnique({ where: { id }, select: { unitId: true } });
  if (!seen) throw notFound();
  await authorize(tx, ctx, MANAGE, { unitId: seen.unitId, access: 'write' });
  await tx.$queryRaw`SELECT 1 AS locked FROM kiosk_devices WHERE id = ${id}::uuid FOR UPDATE`;
  return tx.kioskDevice.findUniqueOrThrow({ where: { id } });
}

/**
 * ADM-18: a phone's name, idle return, language and (part 4, D-7) its offline buffer. Switching the buffer off deletes
 * the phone's PIN check values (T-42); switched on again, they come back with each right PIN typed online. A replaced
 * or revoked phone is kept as it was.
 */
export async function updateKioskDevice(
  ctx: AuthContext,
  id: string,
  input: Omit<DeviceInput, 'unitId' | 'replacesDeviceId'> & { offlineEnabled?: boolean; version: number },
): Promise<KioskDeviceView> {
  checkInput(input);
  if (input.offlineEnabled !== undefined && typeof input.offlineEnabled !== 'boolean')
    throw invalid('offlineEnabled', 'unknown', 'On or off');
  const name = input.name.trim();
  return withScope(scopeOf(ctx), async (tx) => {
    const row = await lockedDevice(tx, ctx, id);
    if (row.version !== input.version) throw conflict();
    if (row.status !== 'ACTIVE') throw new AppError('INVALID_STATE', 409, 'This phone was replaced or revoked.');
    const changes = (
      [
        ['name', row.name, name],
        ['idleReturnSeconds', row.idleReturnSeconds, input.idleReturnSeconds],
        ['displayLocale', row.displayLocale, input.displayLocale],
        ['offlineEnabled', row.offlineEnabled, input.offlineEnabled ?? row.offlineEnabled],
      ] as const
    )
      .filter(([, before, after]) => before !== after)
      .map(([field, old, value]) => ({ field, old, new: value }));
    if (changes.length > 0) {
      await tx.kioskDevice.update({
        where: { id },
        data: {
          name,
          idleReturnSeconds: input.idleReturnSeconds,
          displayLocale: input.displayLocale,
          offlineEnabled: input.offlineEnabled ?? row.offlineEnabled,
          updatedById: ctx.principal.userId,
          version: { increment: 1 },
        },
      });
      if (row.offlineEnabled && input.offlineEnabled === false) await dropVerifiersOfDevice(tx, id);
      await writeAudit(tx, actorOf(ctx, row.unitId), {
        unitId: row.unitId,
        module: 'time',
        entityType: 'KioskDevice',
        entityId: id,
        action: 'UPDATE',
        changes,
      });
    }
    const device = await deviceOf(tx, id, row.unitId);
    if (!device) throw notFound();
    return device;
  });
}

/** T-2: a revoked phone stops at its next request. Revoking twice answers the phone as it is. */
export async function revokeKioskDevice(ctx: AuthContext, id: string, input: { version: number }): Promise<KioskDeviceView> {
  return withScope(scopeOf(ctx), async (tx) => {
    const row = await lockedDevice(tx, ctx, id);
    if (row.status === 'ACTIVE') {
      if (row.version !== input.version) throw conflict();
      await dropVerifiersOfDevice(tx, id);
      await tx.kioskDevice.update({
        where: { id },
        data: {
          status: 'REVOKED',
          revokedAt: ctx.now,
          revokedById: ctx.principal.userId,
          updatedById: ctx.principal.userId,
          version: { increment: 1 },
        },
      });
      await writeAudit(tx, actorOf(ctx, row.unitId), {
        unitId: row.unitId,
        module: 'time',
        entityType: 'KioskDevice',
        entityId: id,
        action: 'STATUS_CHANGE',
        changes: [{ field: 'status', old: 'ACTIVE', new: 'REVOKED' }],
      });
    }
    const device = await deviceOf(tx, id, row.unitId);
    if (!device) throw notFound();
    return device;
  });
}

export interface KioskDeviceSession {
  deviceId: string;
  unitId: string;
  name: string;
  unitName: string;
  idleReturnSeconds: number;
  displayLocale: string;
  /** `auth.kiosk.pinLength` for the phone's hotel: how many digits the pad takes. */
  pinLength: number;
}

/**
 * T-1: the phone a device key belongs to, found before its hotel is known through `app.kiosk_device_for_token`
 * (decision 13: one database function instead of the system scope in code); null for an unknown, replaced or revoked
 * key. Notes when the phone was last seen, at most once a minute (not a change of the phone: no version, no
 * `updated_at`).
 */
export async function kioskDeviceForKey(key: string | null | undefined, now: Date): Promise<KioskDeviceSession | null> {
  if (!key || key.length > 200) return null;
  const hash = deviceKeyHash(key);
  const [found] = await withScope(
    { kind: 'units', unitIds: [] },
    (tx) =>
      tx.$queryRaw<
        { id: string; unit_id: string; status: string }[]
      >`SELECT id, unit_id, status::text AS status FROM app.kiosk_device_for_token(${hash})`,
  );
  if (!found || found.status !== 'ACTIVE') return null;
  return withScope({ kind: 'units', unitIds: [found.unit_id] }, async (tx) => {
    const row = await tx.kioskDevice.findUnique({
      where: { id: found.id },
      select: {
        status: true,
        name: true,
        idleReturnSeconds: true,
        displayLocale: true,
        lastSeenAt: true,
        unit: { select: { name: true } },
      },
    });
    if (row?.status !== 'ACTIVE') return null;
    if (!row.lastSeenAt || now.getTime() - row.lastSeenAt.getTime() > 60_000)
      await tx.$executeRaw`UPDATE kiosk_devices SET last_seen_at = ${now} WHERE id = ${found.id}::uuid`;
    return {
      deviceId: found.id,
      unitId: found.unit_id,
      name: row.name,
      unitName: row.unit.name,
      idleReturnSeconds: row.idleReturnSeconds,
      displayLocale: row.displayLocale,
      pinLength: await getSetting(tx, TIME_CLOCK_SETTINGS.pinLength, { unitId: found.unit_id, at: now }),
    };
  });
}

export const kioskContextOf = (session: KioskDeviceSession, now: Date, client?: ClientInfo): KioskContext => ({
  deviceId: session.deviceId,
  unitId: session.unitId,
  now,
  ...(client ? { client } : {}),
});

export interface KioskSetupHotel {
  unitId: string;
  name: string;
  /** The hotel's active phones, which a new phone may replace. */
  phones: { id: string; name: string }[];
}

/**
 * KIO-03: the hotels in which the signed-in admin may register this phone (the right in the hotel, the time module not
 * switched off), each with its active phones. Empty: the admin may not set up a phone here.
 */
export async function kioskSetupOf(ctx: AuthContext): Promise<KioskSetupHotel[]> {
  const { unitIds } = unitsWhere(ctx, MANAGE);
  if (unitIds.length === 0) return [];
  return withScope(scopeOf(ctx), async (tx) => {
    const hotels = await tx.unit.findMany({
      where: { id: { in: unitIds }, modules: { some: { module: 'time', stage: { not: 'OFF' } } } },
      select: {
        id: true,
        name: true,
        kioskDevices: { where: { status: 'ACTIVE' }, select: { id: true, name: true }, orderBy: { name: 'asc' } },
      },
      orderBy: { name: 'asc' },
    });
    const allowed: KioskSetupHotel[] = [];
    for (const hotel of hotels)
      if (await can(tx, ctx, MANAGE, { unitId: hotel.id, access: 'write' }))
        allowed.push({ unitId: hotel.id, name: hotel.name, phones: hotel.kioskDevices });
    return allowed;
  });
}
