// Build step 6, part 1 (docs/plans/time-clock.md, rules T-3 and T-4; decision 3): clock-in PINs. The portal draws a
// free random PIN (`auth.kiosk.pinLength` digits, not active for anyone else in the group) and shows it once to the
// admin who holds `hr.kiosk_pin_assign` in a hotel of the person; a new PIN replaces the old one; nobody can read a
// PIN back (only its digest is kept). Offboarding revokes it (`revokePinOf` in `shared.ts`, called by the deactivation).
// Lock order: the person (`lockEmployee`), then their PIN rows: the order of the deactivation.
import { withScope, type Tx } from '../../db/scope';
import { writeAudit } from '../../platform/audit/audit.service';
import { berlinDate, dateOnly } from '../../platform/dates';
import { AppError } from '../../platform/errors';
import { newId } from '../../platform/ids';
import { isUuid } from '../../platform/lists';
import { authorize, can } from '../../platform/rights/engine/authorize';
import { actorOf, scopeOf } from '../../platform/rights/engine/context';
import type { AuthContext } from '../../platform/rights/engine/types';
import { TIME_CLOCK_SETTINGS } from '../../platform/settings/catalogue';
import { getSetting } from '../../platform/settings/settings.service';
import { writeSecurityEvent, type ClientInfo } from '../auth/events';
import { loadVisible, visibleAssignments } from '../hr/employees.service';
import { lockEmployee } from '../hr/shared';
import { dropVerifiersOfPerson, saveVerifiersForPin } from './offline-verifiers';
import { PEPPER_KEY_ID, pinDigest, randomPin } from './secrets';
import { timeClockOn } from './shared';

const ASSIGN = 'hr.kiosk_pin_assign';
/** How often a drawn PIN that is active for someone else is drawn again before giving up. */
const DRAWS = 50;

export interface PinState {
  active: boolean;
  assignedAt: Date | null;
  assignedBy: string | null;
}

async function findAsync<T>(items: readonly T[], test: (item: T) => Promise<boolean>): Promise<T | undefined> {
  for (const item of items) if (await test(item)) return item;
  return undefined;
}

/** The person's hotels with an assignment that runs or is planned (a PIN can be given before the first day), sorted. */
async function hotelsOfPerson(tx: Tx, ctx: AuthContext, employeeId: string): Promise<string[]> {
  const employee = await loadVisible(tx, ctx, employeeId);
  const today = dateOnly(berlinDate(ctx.now));
  return [...new Set(employee.assignments.filter((a) => a.effectiveTo === null || a.effectiveTo > today).map((a) => a.unitId))].sort();
}

/**
 * The hotel of the person in which the reader may assign a PIN, lowest id first; otherwise the refusal of the first.
 */
async function hotelForPin(tx: Tx, ctx: AuthContext, employeeId: string, access: 'read' | 'write'): Promise<string> {
  const units = await hotelsOfPerson(tx, ctx, employeeId);
  // `can` only picks the hotel; `authorize` decides (it also refuses every change during a view as another person).
  const record = { subjectEmployeeId: employeeId };
  const unitId = (await findAsync(units, (id) => can(tx, ctx, ASSIGN, { unitId: id, access, record }))) ?? units[0];
  if (!unitId) throw new AppError('PERMISSION_DENIED', 403, 'You may not do this.');
  await authorize(tx, ctx, ASSIGN, { unitId, access, record });
  return unitId;
}

async function stateOf(tx: Tx, employeeId: string): Promise<PinState> {
  const pin = await tx.kioskPin.findFirst({
    where: { employeeId, revokedAt: null },
    select: { assignedAt: true, assignedBy: { select: { displayName: true } } },
  });
  return { active: Boolean(pin), assignedAt: pin?.assignedAt ?? null, assignedBy: pin?.assignedBy.displayName ?? null };
}

/** ADM-20's PIN card: whether the person has an active PIN, since when and from whom (never the PIN). */
export async function pinStateOf(ctx: AuthContext, employeeId: string): Promise<PinState> {
  return withScope(scopeOf(ctx), async (tx) => {
    await hotelForPin(tx, ctx, employeeId, 'read');
    return stateOf(tx, employeeId);
  });
}

export interface PinCard extends PinState {
  /** The button "PIN vergeben" / "PIN neu vergeben" (not during a view as another person, not for a deactivated person). */
  mayAssign: boolean;
}

/**
 * ADM-20's PIN card for a person the reader already sees (E-1): null, and no card, when the reader holds
 * `hr.kiosk_pin_assign` in none of the person's hotels that use the time clock (time module not OFF).
 */
export async function pinCardOf(ctx: AuthContext, employeeId: string): Promise<PinCard | null> {
  if (!isUuid(employeeId)) return null;
  return withScope(scopeOf(ctx), async (tx) => {
    const record = { subjectEmployeeId: employeeId };
    // A person the reader does not see (E-1) gets no card; the record page has answered "not found" before.
    const units = await hotelsOfPerson(tx, ctx, employeeId).catch((error: unknown) => {
      if (error instanceof AppError && error.code === 'NOT_FOUND') return [];
      throw error;
    });
    const unitId = await findAsync(
      units,
      async (id) => (await timeClockOn(tx, id)) && (await can(tx, ctx, ASSIGN, { unitId: id, access: 'read', record })),
    );
    if (!unitId) return null;
    const person = await tx.employee.findUniqueOrThrow({ where: { id: employeeId }, select: { lifecycleStatus: true } });
    const mayAssign =
      !ctx.viewAs && person.lifecycleStatus !== 'DEACTIVATED' && (await can(tx, ctx, ASSIGN, { unitId, access: 'write', record }));
    return { ...(await stateOf(tx, employeeId)), mayAssign };
  });
}

export interface PinPerson {
  employeeId: string;
  firstName: string;
  lastName: string;
  active: boolean;
  assignedAt: Date | null;
}

export interface PinList {
  people: PinPerson[];
  may: { assign: boolean };
}

/**
 * ADM-18's PIN card: the people of the hotel with an assignment there that runs or is planned, not deactivated, each
 * with whether a PIN is active and since when (never the PIN). Needs `hr.kiosk_pin_assign` in the hotel; the people are
 * those the reader sees there (E-1). A hotel's staff is a short list: it is not paged.
 */
export async function listPinStates(ctx: AuthContext, unitId: string): Promise<PinList> {
  if (!isUuid(unitId)) throw new AppError('NOT_FOUND', 404, 'This record does not exist.');
  return withScope(scopeOf(ctx), async (tx) => {
    await authorize(tx, ctx, ASSIGN, { unitId, access: 'read' });
    const { visible } = await visibleAssignments(tx, ctx, [unitId]);
    const today = dateOnly(berlinDate(ctx.now));
    const here = { unitId, OR: [{ effectiveTo: null }, { effectiveTo: { gt: today } }] };
    const rows = await tx.employee.findMany({
      where: { lifecycleStatus: { not: 'DEACTIVATED' }, assignments: { some: { AND: [visible, here] } } },
      select: {
        id: true,
        firstName: true,
        lastName: true,
        kioskPins: { where: { revokedAt: null }, select: { assignedAt: true }, take: 1 },
      },
      orderBy: [{ lastName: 'asc' }, { firstName: 'asc' }, { id: 'asc' }],
    });
    const assign = !ctx.viewAs && (await can(tx, ctx, ASSIGN, { unitId, access: 'write' }));
    return {
      people: rows.map((row) => ({
        employeeId: row.id,
        firstName: row.firstName,
        lastName: row.lastName,
        active: row.kioskPins.length > 0,
        assignedAt: row.kioskPins[0]?.assignedAt ?? null,
      })),
      may: { assign },
    };
  });
}

/**
 * T-3: a new PIN for the person, answered once. The previous PIN is revoked (`REASSIGNED`). A drawn PIN that is
 * active for someone else is drawn again (the partial unique index decides, across the group).
 */
export async function assignPin(ctx: AuthContext, employeeId: string, client?: ClientInfo): Promise<{ pin: string; assignedAt: Date }> {
  if (!isUuid(employeeId)) throw new AppError('NOT_FOUND', 404, 'This record does not exist.');
  return withScope(scopeOf(ctx), async (tx) => {
    await lockEmployee(tx, employeeId);
    const units = await hotelsOfPerson(tx, ctx, employeeId);
    const unitId = await hotelForPin(tx, ctx, employeeId, 'write');
    const person = await tx.employee.findUniqueOrThrow({ where: { id: employeeId }, select: { lifecycleStatus: true } });
    if (person.lifecycleStatus === 'DEACTIVATED') throw new AppError('INVALID_STATE', 409, 'A deactivated person gets no PIN.');
    const before = await stateOf(tx, employeeId);
    // A PIN is replaced because it was forgotten or someone else learned it: the new one is never the old one.
    const old = await tx.kioskPin.findFirst({ where: { employeeId, revokedAt: null }, select: { pinDigest: true } });
    if (before.active)
      await tx.kioskPin.updateMany({
        where: { employeeId, revokedAt: null },
        data: { revokedAt: ctx.now, revokedById: ctx.principal.userId, revokeReason: 'REASSIGNED' },
      });
    // T-42: the old PIN's offline check values go; the new one gets them on the phones of the person's hotels.
    await dropVerifiersOfPerson(tx, employeeId);
    const length = await getSetting(tx, TIME_CLOCK_SETTINGS.pinLength, { at: ctx.now });
    for (let draw = 0; draw < DRAWS; draw += 1) {
      const pin = randomPin(length);
      const digest = pinDigest(pin);
      if (old && Buffer.from(old.pinDigest).equals(Buffer.from(digest))) continue;
      const pinId = newId();
      const made = await tx.kioskPin.createMany({
        data: {
          id: pinId,
          employeeId,
          pinDigest: digest,
          pepperKeyId: PEPPER_KEY_ID,
          assignedById: ctx.principal.userId,
          assignedAt: ctx.now,
        },
        skipDuplicates: true,
      });
      if (made.count !== 1) continue;
      await saveVerifiersForPin(tx, units, pinId, pin);
      await writeSecurityEvent(tx, {
        type: 'KIOSK_PIN_ASSIGNED',
        userId: ctx.principal.userId,
        detail: { employeeId, unitId, replaced: before.active },
        client,
        at: ctx.now,
      });
      await writeAudit(tx, actorOf(ctx, unitId), {
        unitId,
        module: 'time',
        entityType: 'Employee',
        entityId: employeeId,
        action: 'UPDATE',
        changes: [{ field: 'kioskPin', old: before.active ? 'assigned' : null, new: 'assigned' }],
      });
      return { pin, assignedAt: ctx.now };
    }
    throw new AppError('INVALID_STATE', 409, 'No free PIN could be drawn. Please try again.');
  });
}
