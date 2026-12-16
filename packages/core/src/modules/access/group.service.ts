// Group structure (SA-22; PLAT-14; foundation plan G-16, foundation-1b.md decisions D-9, D-10):
// owners, group managers with their hotels, the hotel director of each hotel, and who holds the
// central areas. It is a view of role assignments, and its dialogs write role assignments through
// the granting rules of granting.service.ts. Unit groups are not used (D-10).
import { withScope, type Tx } from '../../db/scope';
import { lockPerson } from '../../platform/locks';
import { AppError } from '../../platform/errors';
import { newId } from '../../platform/ids';
import { authorize, can, unitsWhere } from '../../platform/rights/engine/authorize';
import { actorOf, scopeOf } from '../../platform/rights/engine/context';
import type { AuthContext } from '../../platform/rights/engine/types';
import { activeAssignment, visibleUsersWhere } from '../../platform/rights/visibility';
import {
  assignRoleTx,
  CROSS_PROPERTY,
  endAssignmentTx,
  loadTarget,
  RIGHTS_MANAGE,
  startOf,
  type AssignmentResult,
  type StepUp,
} from './granting.service';

const VIEW = 'admin.users_view';
/** G-23 (review 01, F-17): every change of the group structure needs this right as well. */
const HIERARCHY = 'admin.group_hierarchy_manage';
const GROUP_MANAGER = 'GROUP_MANAGER';

interface UnitRef {
  id: string;
  name: string;
  shortName: string;
  type: string;
}

interface Person {
  id: string;
  displayName: string;
}

/** Where a person's group role reaches. */
export interface Reach {
  /** "All current and future hotels". */
  allHotels: boolean;
  /** The whole group: every hotel, Central and the group views. */
  groupWide: boolean;
  units: UnitRef[];
}

export interface GroupMember extends Reach {
  user: Person;
}

export interface OwnerMember extends GroupMember {
  /** Rights given on top of the read-only owner profile that count now or later. */
  additionalRights: number;
}

export interface HotelDirector {
  assignmentId: string;
  user: Person;
  acting: boolean;
  validFrom: string;
  endsAt: string | null;
  /** FUTURE = named already, starts on `validFrom`. */
  state: 'ACTIVE' | 'FUTURE';
}

export interface GroupStructure {
  owners: OwnerMember[];
  groupManagers: GroupMember[];
  hotels: { unit: UnitRef; directors: HotelDirector[] }[];
  /** Who holds the central functions (payroll approval, MAX rules, central master data): the group-wide Super Admins. */
  central: Person[];
  /** For the dialogs: the units and the staff accounts the reader may choose. */
  units: UnitRef[];
  people: Person[];
  may: { manage: boolean; crossProperty: boolean };
}

const invalid = (field: string, code: string, message: string) =>
  new AppError('VALIDATION_ERROR', 400, 'Some fields are not valid.', [{ field, code, message }]);

/** Assignments that count now or start later. */
const currentOrFuture = (now: Date) => ({
  AND: [{ OR: [{ validTo: null }, { validTo: { gt: now } }] }, { OR: [{ endedAt: null }, { endedAt: { gt: now } }] }],
});

const endOf = (row: { endedAt: Date | null; validTo: Date | null }): Date | null =>
  [row.endedAt, row.validTo].filter((d): d is Date => d !== null).sort((a, b) => a.getTime() - b.getTime())[0] ?? null;

/** SA-22: the structure the reader may see. Accounts outside their area are left out. */
export async function groupStructure(ctx: AuthContext): Promise<GroupStructure> {
  const now = ctx.now;
  return withScope(scopeOf(ctx), async (tx) => {
    await authorize(tx, ctx, VIEW, { unitId: 'ANY', access: 'read' });
    const visible = visibleUsersWhere(ctx, VIEW, now);
    // X-18: the hotels named are those where the reader may view accounts, not every hotel they hold a role in.
    const viewing = unitsWhere(ctx, VIEW);
    const units = await tx.unit.findMany({
      where: { status: { not: 'ARCHIVED' }, ...(viewing.all ? {} : { id: { in: viewing.unitIds } }) },
      select: { id: true, name: true, shortName: true, type: true },
      orderBy: [{ sortOrder: 'asc' }, { code: 'asc' }],
    });
    const unitById = new Map(units.map((u) => [u.id, u]));
    const assignments = await tx.roleAssignment.findMany({
      where: {
        ...currentOrFuture(now),
        source: { not: 'SUPPORT_GRANT' },
        role: { OR: [{ profile: { in: ['OWN', 'LA', 'SA'] } }, { key: GROUP_MANAGER }] },
        user: { kind: { not: 'SYSTEM' }, status: { not: 'DEACTIVATED' }, ...visible },
      },
      select: {
        id: true,
        scopeType: true,
        scopeUnitId: true,
        validFrom: true,
        validTo: true,
        endedAt: true,
        acting: true,
        role: { select: { key: true, profile: true } },
        user: { select: { id: true, displayName: true } },
      },
      orderBy: [{ validFrom: 'asc' }, { id: 'asc' }],
    });

    const members = (match: (role: { key: string; profile: string | null }) => boolean): GroupMember[] => {
      const byUser = new Map<string, GroupMember>();
      for (const a of assignments) {
        if (!match(a.role)) continue;
        const member = byUser.get(a.user.id) ?? { user: a.user, allHotels: false, groupWide: false, units: [] };
        if (a.scopeType === 'GROUP_WIDE') member.groupWide = true;
        else if (a.scopeType === 'ALL_HOTELS') member.allHotels = true;
        else {
          const unit = a.scopeUnitId ? unitById.get(a.scopeUnitId) : undefined;
          if (unit && !member.units.some((u) => u.id === unit.id)) member.units.push(unit);
        }
        byUser.set(a.user.id, member);
      }
      return [...byUser.values()].sort((a, b) => a.user.displayName.localeCompare(b.user.displayName, 'de'));
    };

    const owners = members((role) => role.profile === 'OWN');
    const extra = await tx.permissionOverride.groupBy({
      by: ['userId'],
      where: {
        userId: { in: owners.map((o) => o.user.id) },
        effect: 'GRANT',
        source: 'MANUAL',
        AND: [{ OR: [{ validTo: null }, { validTo: { gt: now } }] }, { OR: [{ revokedAt: null }, { revokedAt: { gt: now } }] }],
      },
      _count: { _all: true },
    });
    const extraOf = new Map(extra.map((row) => [row.userId, row._count._all]));

    const people = await tx.user.findMany({
      where: { kind: 'INTERNAL', status: { not: 'DEACTIVATED' }, ...visible },
      select: { id: true, displayName: true },
      orderBy: { displayName: 'asc' },
      take: 500,
    });

    return {
      owners: owners.map((owner) => ({ ...owner, additionalRights: extraOf.get(owner.user.id) ?? 0 })),
      groupManagers: members((role) => role.key === GROUP_MANAGER),
      hotels: units
        .filter((unit) => unit.type === 'HOTEL')
        .map((unit) => ({
          unit,
          directors: assignments
            .filter((a) => a.role.profile === 'LA' && a.scopeType === 'UNIT' && a.scopeUnitId === unit.id)
            .map((a) => ({
              assignmentId: a.id,
              user: a.user,
              acting: a.acting,
              validFrom: a.validFrom.toISOString(),
              endsAt: endOf(a)?.toISOString() ?? null,
              state: a.validFrom > now ? ('FUTURE' as const) : ('ACTIVE' as const),
            })),
        })),
      central: assignments
        .filter((a) => a.role.profile === 'SA' && a.scopeType === 'GROUP_WIDE' && a.validFrom <= now)
        .map((a) => a.user)
        .filter((user, index, all) => all.findIndex((u) => u.id === user.id) === index),
      units,
      people,
      may: {
        manage:
          (await can(tx, ctx, HIERARCHY, { unitId: null, access: 'write' })) &&
          (await can(tx, ctx, RIGHTS_MANAGE, { unitId: 'ANY', access: 'write' })),
        crossProperty: await can(tx, ctx, CROSS_PROPERTY, { unitId: null, access: 'write' }),
      },
    };
  });
}

export interface GroupManagerInput {
  /** "All current and future hotels". */
  allHotels: boolean;
  /** "Selected hotels"; with `allHotels` only Central counts (hotels are covered already). */
  unitIds: string[];
  /** Required for "all current and future hotels". */
  reason?: string;
}

/**
 * "Add group manager" and "Edit hotel set": afterwards the person holds the group manager role in
 * exactly the chosen hotels. Assignments no longer wanted end now; the others stay untouched.
 */
export async function setGroupManager(
  ctx: AuthContext,
  stepUp: StepUp,
  userId: string,
  input: GroupManagerInput,
): Promise<{ started: AssignmentResult[]; ended: number }> {
  const now = ctx.now;
  return withScope(scopeOf(ctx), async (tx) => {
    await authorize(tx, ctx, HIERARCHY, { unitId: null, access: 'write' });
    const target = await loadTarget(tx, ctx, userId);
    // Lock, then read (review 03, F-18): the second of two "edit hotel set" for one person sees the first.
    await lockPerson(tx, userId);
    const role = await tx.role.findUnique({ where: { key: GROUP_MANAGER }, select: { id: true } });
    if (!role) throw new AppError('NOT_FOUND', 404, 'The group manager role does not exist.');
    const units = await tx.unit.findMany({
      where: { id: { in: input.unitIds }, status: { not: 'ARCHIVED' } },
      select: { id: true, type: true },
    });
    if (units.length !== new Set(input.unitIds).size) throw invalid('unitIds', 'unknown', 'Unknown hotel');
    const wantedUnits = units.filter((unit) => !input.allHotels || unit.type === 'CENTRAL').map((unit) => unit.id);
    if (!input.allHotels && wantedUnits.length === 0) throw invalid('unitIds', 'required', 'Choose at least one hotel');

    const current = await tx.roleAssignment.findMany({
      where: { userId, roleId: role.id, source: 'MANUAL', ...currentOrFuture(now) },
      select: { id: true, scopeType: true, scopeUnitId: true },
    });
    const wanted = (a: { scopeType: string; scopeUnitId: string | null }) =>
      a.scopeType === 'ALL_HOTELS' ? input.allHotels : a.scopeType === 'UNIT' && wantedUnits.includes(a.scopeUnitId ?? '');

    // New ones first: a refusal (missing right, identity check) then leaves everything as it was.
    const started: AssignmentResult[] = [];
    if (input.allHotels && !current.some((a) => a.scopeType === 'ALL_HOTELS')) {
      started.push(
        await assignRoleTx(tx, ctx, stepUp, target, newId(), { roleId: role.id, scopeType: 'ALL_HOTELS', reason: input.reason }),
      );
    }
    for (const unitId of wantedUnits) {
      if (current.some((a) => a.scopeType === 'UNIT' && a.scopeUnitId === unitId)) continue;
      started.push(await assignRoleTx(tx, ctx, stepUp, target, newId(), { roleId: role.id, scopeType: 'UNIT', scopeUnitId: unitId }));
    }
    let ended = 0;
    for (const assignment of current) {
      if (wanted(assignment)) continue;
      await endAssignmentTx(tx, ctx, userId, assignment.id, now, 'Hotel set changed');
      ended += 1;
    }
    // Review 08, F-22 (X-21): a last role ended here ends the person's representations and fixed-substitute entries
    // there, the one way they end, as on the rights page (`endRoleAssignment`).
    if (ended > 0) await endWhereGone(tx, ctx, [userId]);
    return { started, ended };
  });
}

export interface HotelDirectorInput {
  userId: string;
  /** "Acting" (kommissarisch). */
  acting: boolean;
  /** A day (YYYY-MM-DD); absent = today. */
  effectiveFrom?: string;
}

/**
 * "Change hotel director" (G-16): from the chosen day the person holds the hotel director profile
 * (LA) in this hotel; the assignments of the directors before end on that day and stay in the
 * history. Giving up one's own directorship this way is allowed; naming oneself is not (G-5), except
 * that a group-wide Super Admin may name themselves acting director.
 */
export async function changeHotelDirector(
  ctx: AuthContext,
  stepUp: StepUp,
  unitId: string,
  input: HotelDirectorInput,
): Promise<{ started: AssignmentResult; ended: number }> {
  return withScope(scopeOf(ctx), async (tx) => {
    // Read under row-level security: a hotel outside the actor's area is not found.
    const unit = await tx.unit.findFirst({ where: { id: unitId, status: { not: 'ARCHIVED' } }, select: { id: true, type: true } });
    if (!unit) throw new AppError('NOT_FOUND', 404, 'This record does not exist.');
    // One change of a hotel's director at a time: the second sees the first one's director and ends it
    // (review 02, F-09). The same lock as every change to the hotel itself.
    await tx.$queryRaw`SELECT 1 AS locked FROM units WHERE id = ${unitId}::uuid FOR NO KEY UPDATE`;
    await authorize(tx, ctx, HIERARCHY, { unitId: null, access: 'write' });
    await authorize(tx, ctx, RIGHTS_MANAGE, { unitId, access: 'write' });
    if (unit.type !== 'HOTEL') throw new AppError('NOT_AVAILABLE_FOR_UNIT_TYPE', 422, 'This is only available for hotels.');
    // G-5 with one exception (decided 19 Nov 2026): a group-wide Super Admin may name themselves
    // acting hotel director. The role gives them nothing they do not hold already, and with a single
    // Super Admin nobody else could list them for a new hotel.
    const self = input.userId === ctx.principal.userId;
    const groupWideAdmin =
      self &&
      input.acting &&
      (await tx.roleAssignment.count({
        where: { userId: ctx.principal.userId, scopeType: 'GROUP_WIDE', role: { profile: 'SA' }, ...activeAssignment(ctx.now) },
      })) > 0;
    const target = await loadTarget(tx, ctx, input.userId, { allowSelf: groupWideAdmin });
    const role = await tx.role.findUniqueOrThrow({ where: { key: 'LA' }, select: { id: true } });
    const at = startOf(input.effectiveFrom, ctx.now, 'effectiveFrom');

    const before = await tx.roleAssignment.findMany({
      where: { roleId: role.id, scopeType: 'UNIT', scopeUnitId: unit.id, source: { not: 'SUPPORT_GRANT' }, ...currentOrFuture(at) },
      select: { id: true, userId: true, acting: true, validFrom: true, validTo: true, endedAt: true },
    });
    const same = before.find((a) => a.userId === target.id && a.acting === input.acting && a.validFrom <= at && !a.validTo && !a.endedAt);
    if (same) throw new AppError('INVALID_STATE', 409, 'This person already is the hotel director there.');

    // Review 09, F-09 (decision 7): the directors before and the new one, lowest id first, before any role is ended or
    // given (ending one writes that person's account row through the rights-version trigger; giving one locks the
    // new director): the order every other writer of two people's rows takes.
    for (const userId of [...new Set([...before.map((assignment) => assignment.userId), target.id])].sort()) await lockPerson(tx, userId);
    for (const assignment of before) await endAssignmentTx(tx, ctx, assignment.userId, assignment.id, at, 'Hotel director changed');
    const started = await assignRoleTx(
      tx,
      ctx,
      stepUp,
      target,
      newId(),
      { roleId: role.id, scopeType: 'UNIT', scopeUnitId: unit.id, acting: input.acting },
      { from: at },
    );
    // Review 08, F-22 (X-21): as on the rights page, a last role ended now ends the person's representations there.
    // Review 09, F-04 (decision 5): asked after the new role is given, so a director whose own role only changes
    // between acting and permanent holds a role throughout and keeps their representations and fixed substitutes.
    if (at <= ctx.now)
      await endWhereGone(
        tx,
        ctx,
        before.map((assignment) => assignment.userId),
      );
    return { started, ended: before.length };
  });
}

/** Review 08, F-22: the people whose role ended now leave their representations and fixed substitutes where gone. */
async function endWhereGone(tx: Tx, ctx: AuthContext, userIds: readonly string[]): Promise<void> {
  const { endRepresentationsWhereGone } = await import('../hr/representation.service');
  for (const userId of [...new Set(userIds)]) await endRepresentationsWhereGone(tx, userId, ctx.now, actorOf(ctx));
}
