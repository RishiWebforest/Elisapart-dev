// Review 05 (F-06, F-24; decision 5a): one answer to "does this person work in this hotel?", for a
// substitute, a fixed substitute and the responsible person of an apartment or area. An internal, active
// account whose roles cover the hotel for the whole period: a role in the hotel, in a group of hotels the
// hotel belongs to, for all hotels or for the group. Support accounts, external offices and owners never.
import type { Tx } from '../../db/scope';
import { loadGroupMembers } from './engine/load';

/**
 * Review 06, F-11: a role counts until its end (`valid_to`, or `ended_at` when it was ended for a later day),
 * not only while it has none; roles that follow each other without a gap count as one stretch. The period is
 * [from, until); without `until`, the moment `from`.
 */
export async function worksInUnit(tx: Tx, userId: string, unitId: string, from: Date, until: Date | null = null): Promise<boolean> {
  const user = await tx.user.findUnique({ where: { id: userId }, select: { kind: true, status: true } });
  if (!user || user.kind !== 'INTERNAL' || user.status !== 'ACTIVE') return false;
  const to = until ?? new Date(from.getTime() + 1);
  const roles = await tx.roleAssignment.findMany({
    where: {
      userId,
      validFrom: { lt: to },
      AND: [{ OR: [{ validTo: null }, { validTo: { gt: from } }] }, { OR: [{ endedAt: null }, { endedAt: { gt: from } }] }],
    },
    select: { scopeType: true, scopeUnitId: true, scopeUnitGroupId: true, validFrom: true, validTo: true, endedAt: true },
  });
  const groups = roles.some((role) => role.scopeType === 'UNIT_GROUP') ? await loadGroupMembers(tx, from) : new Map<string, string[]>();
  const covering = roles
    .filter(
      (role) =>
        role.scopeType === 'ALL_HOTELS' ||
        role.scopeType === 'GROUP_WIDE' ||
        role.scopeUnitId === unitId ||
        (role.scopeType === 'UNIT_GROUP' && role.scopeUnitGroupId !== null && (groups.get(role.scopeUnitGroupId) ?? []).includes(unitId)),
    )
    .map((role) => {
      const ends = [role.validTo, role.endedAt].filter((d): d is Date => d !== null).map((d) => d.getTime());
      return { start: role.validFrom.getTime(), end: ends.length > 0 ? Math.min(...ends) : Number.POSITIVE_INFINITY };
    })
    .sort((a, b) => a.start - b.start);
  // Walk the stretches from the start of the period; a gap before its end means "not for the whole period".
  let reached = from.getTime();
  for (const stretch of covering) {
    if (stretch.start > reached) break;
    if (stretch.end > reached) reached = stretch.end;
    if (reached >= to.getTime()) return true;
  }
  return reached >= to.getTime();
}
