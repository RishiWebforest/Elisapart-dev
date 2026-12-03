// Loads a person's active grants and computes what they are worth (permissions §d, steps 1 and 3).
// This is the one sanctioned use of system scope on a user's behalf: the request's scope is not
// known until these rows are read. It reads grant tables and unit ids only, never business data.
import { inOrder, systemScope, withScope, type Tx } from '../../../db/scope';
import type { RecordScope } from '../catalogue/types';
import { computeEffectiveGrants, type GrantInputs, type GrantSource } from './compute';
import type { EffectiveGrants } from './types';
import { berlinDate } from '../../dates';
import { permissionByKey } from '../catalogue';

/** Current members of every group, with the members of its sub-groups. */
export async function loadGroupMembers(tx: Tx, now: Date): Promise<Map<string, string[]>> {
  const [groups, members] = await inOrder([
    () => tx.unitGroup.findMany({ where: { archivedAt: null }, select: { id: true, parentId: true } }),
    () =>
      tx.unitGroupMember.findMany({
        where: { validFrom: { lte: now }, OR: [{ validTo: null }, { validTo: { gt: now } }] },
        select: { unitGroupId: true, memberUnitId: true },
      }),
  ]);
  const direct = new Map<string, string[]>();
  for (const member of members) direct.set(member.unitGroupId, [...(direct.get(member.unitGroupId) ?? []), member.memberUnitId]);
  const children = new Map<string, string[]>();
  for (const g of groups) if (g.parentId) children.set(g.parentId, [...(children.get(g.parentId) ?? []), g.id]);

  const resolved = new Map<string, string[]>();
  const resolve = (groupId: string, seen: Set<string>): string[] => {
    if (seen.has(groupId)) return [];
    seen.add(groupId);
    const own = direct.get(groupId) ?? [];
    return [...new Set([...own, ...(children.get(groupId) ?? []).flatMap((child) => resolve(child, seen))])];
  };
  for (const g of groups) resolved.set(g.id, resolve(g.id, new Set()));
  return resolved;
}

export async function loadGrantInputs(tx: Tx, userId: string, now: Date, extraSources: readonly GrantSource[] = []): Promise<GrantInputs> {
  const activeFrom = { validFrom: { lte: now } };
  const notOver = { OR: [{ validTo: null }, { validTo: { gt: now } }] };

  const [account, assignmentRows, overrideRows, supportGrants, allUnits, groupMembers] = await inOrder([
    () => tx.user.findUnique({ where: { id: userId }, select: { kind: true } }),
    () =>
      tx.roleAssignment.findMany({
        where: { userId, ...activeFrom, AND: [notOver, { OR: [{ endedAt: null }, { endedAt: { gt: now } }] }] },
        select: {
          roleId: true,
          scopeType: true,
          scopeUnitId: true,
          scopeUnitGroupId: true,
          source: true,
          sourceId: true,
          validTo: true,
          endedAt: true,
        },
      }),
    () =>
      tx.permissionOverride.findMany({
        where: { userId, ...activeFrom, AND: [notOver, { OR: [{ revokedAt: null }, { revokedAt: { gt: now } }] }] },
        select: {
          permissionKey: true,
          module: true,
          effect: true,
          recordScope: true,
          scopeType: true,
          scopeUnitId: true,
          scopeUnitGroupId: true,
          subjectEmployeeId: true,
          source: true,
          sourceId: true,
          validTo: true,
          revokedAt: true,
        },
      }),
    () =>
      tx.supportAccessGrant.findMany({
        where: { supportUserId: userId, startsAt: { lte: now }, endsAt: { gt: now }, OR: [{ endedAt: null }, { endedAt: { gt: now } }] },
        select: { id: true, includedSensitiveKeys: true, scopeUnitId: true, endsAt: true, endedAt: true },
      }),
    () => tx.unit.findMany({ select: { id: true, type: true } }),
    () => loadGroupMembers(tx, now),
  ]);

  // P-9: for a support account only what a support access gave counts (review 01, F-02). A role or
  // right that reached such an account any other way gives nothing; a deny still restricts.
  const supportOnly = account?.kind === 'SUPPORT';
  const assignments = supportOnly ? assignmentRows.filter((row) => row.source === 'SUPPORT_GRANT') : assignmentRows;
  const overrides = (
    supportOnly ? overrideRows.filter((row) => row.effect === 'DENY' || row.source === 'SUPPORT_GRANT') : overrideRows
  ).map((row) => ({ ...row, openEnded: row.validTo === null }));
  // R-18: the earliest end among everything counted, so a cached result is never used past it.
  const ends = [
    ...assignmentRows.flatMap((row) => [row.validTo, row.endedAt]),
    ...overrideRows.flatMap((row) => [row.validTo, row.revokedAt]),
    ...supportGrants.flatMap((row) => [row.endsAt, row.endedAt]),
  ]
    .filter((end): end is Date => end !== null)
    .map((end) => end.getTime());
  const validUntil = ends.length ? Math.min(...ends) : undefined;

  const roleIds = [...new Set(assignments.map((a) => a.roleId))];
  const [rolePermissionRows, roleUnitPermissions] = await inOrder([
    () =>
      tx.rolePermission.findMany({ where: { roleId: { in: roleIds } }, select: { roleId: true, permissionKey: true, recordScope: true } }),
    () =>
      tx.roleUnitPermission.findMany({
        where: { roleId: { in: roleIds } },
        select: { roleId: true, unitId: true, permissionKey: true, effect: true, recordScope: true },
      }),
  ]);
  const rolePermissions = new Map<string, { key: string; scope: RecordScope }[]>();
  for (const row of rolePermissionRows) {
    rolePermissions.set(row.roleId, [...(rolePermissions.get(row.roleId) ?? []), { key: row.permissionKey, scope: row.recordScope }]);
  }

  return {
    assignments,
    overrides,
    rolePermissions,
    roleUnitPermissions: roleUnitPermissions.map((r) => ({
      roleId: r.roleId,
      unitId: r.unitId,
      key: r.permissionKey,
      effect: r.effect,
      scope: r.recordScope,
    })),
    supportGrants: new Map(supportGrants.map((g) => [g.id, { includedSensitiveKeys: g.includedSensitiveKeys, unitId: g.scopeUnitId }])),
    allUnits,
    groupMembers,
    extraSources,
    ...(validUntil !== undefined ? { validUntil } : {}),
  };
}

/**
 * E-17 (build step 3): the departments the person heads today, per hotel (unit department ids). A right
 * with the scope "department" reaches the records of these departments. Read with the grants, so a change
 * of head bumps the person's rights version.
 */
export async function loadHeadedDepartments(tx: Tx, userId: string, now: Date): Promise<Map<string, string[]>> {
  const account = await tx.user.findUnique({ where: { id: userId }, select: { employeeId: true } });
  const headed = new Map<string, string[]>();
  if (!account?.employeeId) return headed;
  const today = new Date(`${berlinDate(now)}T00:00:00Z`);
  const rows = await tx.departmentHead.findMany({
    where: { employeeId: account.employeeId, effectiveFrom: { lte: today }, OR: [{ effectiveTo: null }, { effectiveTo: { gt: today } }] },
    select: { unitId: true, unitDepartmentId: true },
  });
  // Review 05, F-12: a head counts only while the head works in that hotel today.
  const working = new Set(
    (
      await tx.employeeUnit.findMany({
        where: {
          employeeId: account.employeeId,
          effectiveFrom: { lte: today },
          OR: [{ effectiveTo: null }, { effectiveTo: { gt: today } }],
        },
        select: { unitId: true },
      })
    ).map((row) => row.unitId),
  );
  for (const row of rows) if (working.has(row.unitId)) headed.set(row.unitId, [...(headed.get(row.unitId) ?? []), row.unitDepartmentId]);
  return headed;
}

/**
 * RE-3 (step 3, part 3; AUTH-10, AUTH-17), as decided in the review 05 fixes (decision 5b, F-08): while a
 * representation runs, the substitute holds the person's rights in that hotel **from this list**, marked as
 * acting for them. Nothing else passes: not the audit search, no export, no employee, payroll or
 * administration right, nothing sensitive. A right a later module adds passes only when it is added here.
 */
export const DELEGABLE_RIGHTS: readonly string[] = [
  // Tasks: view, work, create and assign (`tasks.manage` reassigns); not one task over several hotels.
  'tasks.view',
  'tasks.work',
  'tasks.create_assign',
  'tasks.manage',
  // Approvals of their sources that are not administration.
  'purchasing.approve',
  'notices.mandatory_approve',
  // Comments and files on the records above; notices to read.
  'platform.comments_view_internal',
  'platform.comments_write_internal',
  'platform.files_upload',
  'platform.files_download',
  'notices.read',
];
/** Decision 5d: "covers tasks and approvals: no" passes none of these. */
const TASKS_AND_APPROVALS = new Set([
  'tasks.view',
  'tasks.work',
  'tasks.create_assign',
  'tasks.manage',
  'purchasing.approve',
  'notices.mandatory_approve',
]);

export const delegable = (key: string) => {
  const definition = permissionByKey(key);
  return Boolean(definition && !definition.sensitive && DELEGABLE_RIGHTS.includes(key));
};

async function representationSources(
  tx: Tx,
  userId: string,
  now: Date,
  own: EffectiveGrants,
): Promise<{ sources: GrantSource[]; until?: number; versions?: Map<string, number> }> {
  const running = await tx.representation.findMany({
    where: { substituteUserId: userId, status: 'ACTIVE', startsAt: { lte: now }, OR: [{ endsAt: null }, { endsAt: { gt: now } }] },
    select: { unitId: true, principalUserId: true, endsAt: true, fixedSubstitute: { select: { coversTasksAndApprovals: true } } },
  });
  if (running.length === 0) return { sources: [] };
  // Review 05, F-06, F-10: only an internal, active colleague who still works in that hotel acts for
  // someone; an ended support access, an external office or a person who left gets nothing.
  const substitute = await tx.user.findUnique({ where: { id: userId }, select: { kind: true, status: true } });
  if (!substitute || substitute.kind !== 'INTERNAL' || substitute.status !== 'ACTIVE') return { sources: [] };
  const sources: GrantSource[] = [];
  // Review 07, F-20 (R-18): the rights passed on end with the representation, or earlier with the person's own.
  const ends: number[] = [];
  // Review 08, F-23: the version of each person stood in for, so the cache notices a change of their rights.
  const versions = new Map<string, number>();
  for (const row of running) {
    if (!own.units.has(row.unitId)) continue;
    const principalAccount = await tx.user.findUnique({
      where: { id: row.principalUserId },
      select: { status: true, rightsVersion: true },
    });
    if (principalAccount?.status !== 'ACTIVE') continue;
    versions.set(row.principalUserId, principalAccount.rightsVersion);
    const principal = computeEffectiveGrants(await loadGrantInputs(tx, row.principalUserId, now));
    const inUnit = principal.units.get(row.unitId);
    if (!inUnit) continue;
    const covers = row.fixedSubstitute?.coversTasksAndApprovals ?? true;
    if (row.endsAt) ends.push(row.endsAt.getTime());
    if (principal.validUntil !== undefined) ends.push(principal.validUntil);
    sources.push((add) => {
      for (const [key, info] of inUnit) {
        if (!delegable(key) || info.missing.length > 0) continue;
        if (!covers && TASKS_AND_APPROVALS.has(key)) continue;
        // F-36: a right the person is denied for some people does not pass at all; the substitute
        // cannot carry the person's exclusions, so it stays with the person.
        if (info.deniedSubjects.length > 0) continue;
        for (const scope of info.scopes) add(row.unitId, key, scope, row.principalUserId);
      }
    });
  }
  return { sources, ...(ends.length > 0 ? { until: Math.min(...ends) } : {}), ...(versions.size > 0 ? { versions } : {}) };
}

export async function loadEffectiveGrants(
  userId: string,
  now: Date = new Date(),
  extraSources: readonly GrantSource[] = [],
): Promise<EffectiveGrants> {
  return withScope(systemScope('resolve grants'), async (tx) => {
    const inputs = await loadGrantInputs(tx, userId, now, extraSources);
    const own = computeEffectiveGrants(inputs);
    const represented = await representationSources(tx, userId, now, own);
    const validUntil = Math.min(inputs.validUntil ?? Infinity, represented.until ?? Infinity);
    const grants =
      represented.sources.length > 0
        ? computeEffectiveGrants({
            ...inputs,
            extraSources: [...extraSources, ...represented.sources],
            ...(validUntil !== Infinity ? { validUntil } : {}),
          })
        : own;
    const headed = await loadHeadedDepartments(tx, userId, now);
    const withVersions = represented.versions ? { ...grants, actingForVersions: represented.versions } : grants;
    return headed.size > 0 ? { ...withVersions, headedDepartments: headed } : withVersions;
  });
}
