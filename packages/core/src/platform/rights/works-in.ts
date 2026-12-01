// Review 05 (F-06, F-24; decision 5a): one answer to "does this person work in this hotel?", for a
// substitute, a fixed substitute and the responsible person of an apartment or area. An internal, active
// account whose role covers the hotel for the whole period: a role in the hotel, in a group of hotels the
// hotel belongs to, for all hotels or for the group. Support accounts, external offices and owners never.
import type { Tx } from '../../db/scope';
import { loadGroupMembers } from './engine/load';

export async function worksInUnit(tx: Tx, userId: string, unitId: string, from: Date, until: Date | null = null): Promise<boolean> {
  const user = await tx.user.findUnique({ where: { id: userId }, select: { kind: true, status: true } });
  if (!user || user.kind !== 'INTERNAL' || user.status !== 'ACTIVE') return false;
  const roles = await tx.roleAssignment.findMany({
    where: {
      userId,
      endedAt: null,
      validFrom: { lte: from },
      // Open, or still running at the end of the period (or at its start when it has none).
      OR: [{ validTo: null }, { validTo: { gte: until ?? new Date(from.getTime() + 1) } }],
    },
    select: { scopeType: true, scopeUnitId: true, scopeUnitGroupId: true },
  });
  if (roles.some((role) => role.scopeType === 'ALL_HOTELS' || role.scopeType === 'GROUP_WIDE' || role.scopeUnitId === unitId)) return true;
  const groups = roles
    .filter((role) => role.scopeType === 'UNIT_GROUP' && role.scopeUnitGroupId)
    .map((role) => role.scopeUnitGroupId as string);
  if (groups.length === 0) return false;
  const members = await loadGroupMembers(tx, from);
  return groups.some((groupId) => (members.get(groupId) ?? []).includes(unitId));
}
