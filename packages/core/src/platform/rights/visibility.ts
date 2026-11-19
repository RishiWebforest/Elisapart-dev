// Which accounts an administrator may see or change. Accounts belong to no hotel, so the rule comes
// from their grants: a holder of an administration right in some hotels sees the accounts whose only
// role assignments are in those hotels. Accounts with wider grants (all hotels, group-wide) or with
// no assignment at all are visible at group level only (foundation plan S-1, U-6).
import type { Tx } from '../../db/scope';
import { AppError } from '../errors';
import { authorize } from './engine/authorize';
import type { AuthContext } from './engine/types';

/** Units where the actor holds `key`; `all` when they also act at group level. */
export function managedUnits(ctx: AuthContext, key: string): { all: boolean; unitIds: string[] } {
  const unitIds = [...ctx.grants.units].filter(([, map]) => (map.get(key)?.missing.length ?? 1) === 0).map(([unitId]) => unitId);
  return { all: ctx.grants.groupLevel && unitIds.length > 0, unitIds };
}

/** Prisma filter on RoleAssignment for "active at `now`". */
export function activeAssignment(now: Date): Record<string, unknown> {
  return {
    validFrom: { lte: now },
    AND: [{ OR: [{ validTo: null }, { validTo: { gt: now } }] }, { OR: [{ endedAt: null }, { endedAt: { gt: now } }] }],
  };
}

/** The accounts the actor may see through `key`, as a Prisma filter on User. */
export function visibleUsersWhere(ctx: AuthContext, key: string, now: Date): Record<string, unknown> {
  const managed = managedUnits(ctx, key);
  if (managed.all) return {};
  const active = activeAssignment(now);
  return {
    roleAssignments: { some: { ...active, scopeType: 'UNIT', scopeUnitId: { in: managed.unitIds } } },
    NOT: { roleAssignments: { some: { ...active, OR: [{ scopeType: { not: 'UNIT' } }, { scopeUnitId: { notIn: managed.unitIds } }] } } },
  };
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
