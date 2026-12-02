// Which accounts an administrator may see or change. Accounts belong to no hotel, so the rule comes
// from what they hold (foundation plan S-1, U-6; review 01 F-01 and F-09, decided 20 Nov 2026):
// a holder of an administration right in some hotels sees the accounts for which everything they
// hold lies in those hotels: roles and individual rights, running or planned. Accounts that hold
// anything wider (another hotel, all hotels, group-wide) or nothing at all are visible only to
// someone who holds the right itself group-wide.
import type { Tx } from '../../db/scope';
import { AppError } from '../errors';
import { authorize } from './engine/authorize';
import type { AuthContext } from './engine/types';

/**
 * Units where the actor holds `key`. `all` only when the key itself comes from a group-wide grant
 * and counts in every unit: some other group-wide grant (an owner profile, one group-level right)
 * does not widen a right held in single hotels.
 */
export function managedUnits(ctx: AuthContext, key: string): { all: boolean; unitIds: string[] } {
  const unitIds = [...ctx.grants.units].filter(([, map]) => (map.get(key)?.missing.length ?? 1) === 0).map(([unitId]) => unitId);
  const everywhere = ctx.grants.unitIds.length > 0 && ctx.grants.unitIds.every((id) => unitIds.includes(id));
  return { all: ctx.grants.groupLevel && everywhere && (ctx.grants.groupWideKeys?.has(key) ?? false), unitIds };
}

/** Prisma filter on RoleAssignment for "active at `now`". */
export function activeAssignment(now: Date): Record<string, unknown> {
  return {
    validFrom: { lte: now },
    AND: [{ OR: [{ validTo: null }, { validTo: { gt: now } }] }, { OR: [{ endedAt: null }, { endedAt: { gt: now } }] }],
  };
}

/** Prisma filter on RoleAssignment for "running or planned at `now`": not ended and not run out. */
export function openAssignment(now: Date): Record<string, unknown> {
  return { AND: [{ OR: [{ validTo: null }, { validTo: { gt: now } }] }, { OR: [{ endedAt: null }, { endedAt: { gt: now } }] }] };
}

/** Prisma filter on PermissionOverride for a granted right that is running or planned at `now`. */
export function openGrant(now: Date): Record<string, unknown> {
  return {
    effect: 'GRANT',
    AND: [{ OR: [{ validTo: null }, { validTo: { gt: now } }] }, { OR: [{ revokedAt: null }, { revokedAt: { gt: now } }] }],
  };
}

/** A filter on a grant row (role assignment or individual right) for "inside these units". */
export function withinUnits(unitIds: readonly string[]): Record<string, unknown> {
  return { scopeType: 'UNIT', scopeUnitId: { in: [...unitIds] } };
}

const outsideUnits = (unitIds: readonly string[]) => ({ OR: [{ scopeType: { not: 'UNIT' } }, { scopeUnitId: { notIn: [...unitIds] } }] });

/** Prisma filters on User, one per kind: holds a role or a granted right, running or planned, outside `unitIds`. */
const holdsOutside = (unitIds: readonly string[], now: Date) => {
  const outside = outsideUnits(unitIds);
  return [
    { roleAssignments: { some: { AND: [openAssignment(now), outside] } } },
    { permissionOverrides: { some: { AND: [openGrant(now), outside] } } },
  ];
};

/** The accounts the actor may see through `key`, as a Prisma filter on User. */
export function visibleUsersWhere(ctx: AuthContext, key: string, now: Date): Record<string, unknown> {
  const managed = managedUnits(ctx, key);
  if (managed.all) return {};
  return {
    roleAssignments: { some: { ...openAssignment(now), ...withinUnits(managed.unitIds) } },
    NOT: holdsOutside(managed.unitIds, now),
  };
}

/**
 * Review 07, F-01 (decision 3): whether the account holds anything (a role or a granted right, running or
 * planned) beyond the hotels where the actor holds `key`: the same rule the Users page applies, not a copy.
 */
export async function holdsBeyond(tx: Tx, ctx: AuthContext, key: string, userId: string): Promise<boolean> {
  // Held everywhere, the hotels are all inside; a group-wide or group-of-hotels grant still lies beyond.
  const managed = managedUnits(ctx, key);
  return (
    (await tx.user.count({ where: { id: userId, ...({ OR: holdsOutside(managed.unitIds, ctx.now) } as Record<string, unknown>) } })) > 0
  );
}

/** Refuses with 403 when the actor lacks `key` anywhere, and with 404 when the account is outside their area. */
export async function assertUserVisible(tx: Tx, ctx: AuthContext, key: string, userId: string, access: 'read' | 'write'): Promise<void> {
  await authorize(tx, ctx, key, { unitId: 'ANY', access });
  const user = await tx.user.findFirst({
    where: { id: userId, kind: { not: 'SYSTEM' }, ...visibleUsersWhere(ctx, key, ctx.now) },
    select: { id: true },
  });
  if (!user) throw new AppError('NOT_FOUND', 404, 'This record does not exist.');
}
