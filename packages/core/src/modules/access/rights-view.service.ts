// What the rights editor shows for one person (SA-05; GET /admin/users/:id/rights): the profiles they
// hold, Read / Edit / Approve per module and hotel from those profiles, every individual right with
// its dates and reason, and which protected fields they see.
import { inOrder, withScope } from '../../db/scope';
import { CATALOGUE, levelOf, permissionByKey, type PermissionLevel } from '../../platform/rights/catalogue';
import type { RecordScope } from '../../platform/rights/catalogue/types';
import { authorize, can } from '../../platform/rights/engine/authorize';
import { scopeOf } from '../../platform/rights/engine/context';
import type { AuthContext } from '../../platform/rights/engine/types';
import { assertUserVisible, managedUnits, withinUnits } from '../../platform/rights/visibility';
import { RIGHTS_SETTINGS } from '../../platform/settings/catalogue';
import { getSetting } from '../../platform/settings/settings.service';
import { getAccount, type AccountRow } from './accounts.service';
import { loadHeadedDepartments } from '../../platform/rights/engine/load';
import { CROSS_PROPERTY, RIGHTS_MANAGE, targetGrants } from './granting.service';
import { fieldsOnEditor } from './roles.service';
import { rightsRowOf, summariseRights, type RightsSummaryRow } from './summary';

const VIEW = 'admin.users_view';

export interface ScopeView {
  scopeType: string;
  unit: { id: string; name: string; shortName: string; type: string } | null;
}

export interface AssignmentView extends ScopeView {
  id: string;
  role: { id: string; key: string; name: Record<string, string>; kind: string; allowsGroupScopes: boolean };
  validFrom: string;
  /** When the assignment stops counting (its end date, or when it was ended), or null. */
  endsAt: string | null;
  state: 'ACTIVE' | 'FUTURE';
  reason: string | null;
}

/** The rights of the profiles held in one scope. */
export interface ScopeRights extends ScopeView {
  /** Set when every profile in this scope has an end: the latest one. */
  endsAt: string | null;
  rows: RightsSummaryRow[];
}

export interface IndividualRight extends ScopeView {
  id: string;
  permissionKey: string | null;
  module: string | null;
  /** The summary row the right belongs to. */
  rowKey: string;
  level: PermissionLevel | null;
  sensitive: boolean;
  effect: 'GRANT' | 'DENY';
  recordScope: RecordScope | null;
  validFrom: string;
  validTo: string | null;
  reason: string | null;
  grantedBy: string;
  source: string;
  state: 'ACTIVE' | 'FUTURE' | 'EXPIRED' | 'REVOKED';
  /** When it ended, for expired and revoked rights. */
  endedAt: string | null;
}

export interface FieldRight {
  key: string;
  /** The rights that reveal the field; granting visibility gives these. */
  revealKeys: string[];
  /** A reveal right is sensitive: visibility needs an end date and a reason (decision D-8). */
  sensitive: boolean;
  replacementText: string | null;
  /** Bank details: who does not see them still sees the last four characters (E-15). */
  lastFourShown: boolean;
  /** The texts shown instead: Central (`unitId` null) and each hotel with its own, as the reader may read them. */
  texts: { unitId: string | null; de: string; en: string | null; version: number }[];
  /** Per hotel of the person: do they see the field there, and through what. */
  units: { unitId: string; visible: boolean; via: 'PROFILE' | 'INDIVIDUAL' | null; validTo: string | null }[];
}

export interface CataloguePermission {
  key: string;
  module: string;
  rowKey: string;
  level: PermissionLevel;
  sensitive: boolean;
  centralOnly: boolean;
  groupOnly: boolean;
  recordScopes: RecordScope[];
  requires: string[];
}

export interface UserRightsView {
  account: AccountRow;
  assignments: AssignmentView[];
  scopes: ScopeRights[];
  individual: IndividualRight[];
  fields: FieldRight[];
  /** Hotels and Central where the reader may grant. */
  grantUnits: { id: string; code: string; name: string; shortName: string; type: string }[];
  /** Roles this kind of account may hold. */
  roles: { id: string; key: string; name: Record<string, string>; kind: string; allowsGroupScopes: boolean }[];
  expiredVisibleDays: number;
  /** Per hotel: the departments the person heads there today, which a right for "the department" reaches. */
  headedDepartments: { unitId: string; names: string[] }[];
  may: { grant: boolean; crossProperty: boolean; manageAccount: boolean; sessions: boolean; fieldRules: boolean };
}

const iso = (value: Date | null | undefined) => value?.toISOString() ?? null;
const earliest = (...dates: (Date | null)[]) =>
  dates.filter((d): d is Date => d !== null).sort((a, b) => a.getTime() - b.getTime())[0] ?? null;

/** The catalogue as the "Add right" sheet and the custom-role sheet need it. */
export function permissionCatalogue(): CataloguePermission[] {
  return CATALOGUE.map((p) => ({
    key: p.key,
    module: p.module,
    rowKey: rightsRowOf(p.module),
    level: levelOf(p.key),
    sensitive: p.sensitive,
    centralOnly: p.centralOnly,
    groupOnly: p.scopeKind === 'GROUP',
    recordScopes: [...p.allowedRecordScopes],
    requires: [...p.requires],
  }));
}

/** GET /admin/permissions. */
export async function listPermissions(ctx: AuthContext): Promise<CataloguePermission[]> {
  return withScope(scopeOf(ctx), async (tx) => {
    await authorize(tx, ctx, VIEW, { unitId: 'ANY', access: 'read' });
    return permissionCatalogue();
  });
}

export async function userRights(ctx: AuthContext, userId: string): Promise<UserRightsView> {
  const account = await getAccount(ctx, userId);
  return withScope(scopeOf(ctx), async (tx) => {
    await assertUserVisible(tx, ctx, VIEW, userId, 'read');
    const now = ctx.now;
    const expiredVisibleDays = await getSetting(tx, RIGHTS_SETTINGS.expiredVisibleDays);
    const since = new Date(now.getTime() - expiredVisibleDays * 86_400_000);
    const unitSelect = { id: true, name: true, shortName: true, type: true } as const;
    // A reader with the right in some hotels sees only the rows that lie in those hotels (F-10).
    const readerUnits = managedUnits(ctx, VIEW);
    const inReach = readerUnits.all ? {} : withinUnits(readerUnits.unitIds);

    const [assignmentRows, overrideRows, units, roles, maskRules] = await inOrder([
      () =>
        tx.roleAssignment.findMany({
          where: {
            userId,
            ...inReach,
            AND: [{ OR: [{ validTo: null }, { validTo: { gt: now } }] }, { OR: [{ endedAt: null }, { endedAt: { gt: now } }] }],
          },
          include: {
            role: { include: { permissions: { select: { permissionKey: true, recordScope: true } } } },
            scopeUnit: { select: unitSelect },
          },
          orderBy: { createdAt: 'asc' },
        }),
      () =>
        tx.permissionOverride.findMany({
          where: {
            userId,
            ...inReach,
            AND: [{ OR: [{ validTo: null }, { validTo: { gt: since } }] }, { OR: [{ revokedAt: null }, { revokedAt: { gt: since } }] }],
          },
          include: { scopeUnit: { select: unitSelect }, grantedBy: { select: { displayName: true } } },
          orderBy: { createdAt: 'desc' },
        }),
      () => tx.unit.findMany({ select: { ...unitSelect, code: true }, orderBy: [{ sortOrder: 'asc' }, { code: 'asc' }] }),
      () =>
        tx.role.findMany({
          where: { active: true, allowedAccountKinds: { has: account.kind } },
          select: { id: true, key: true, name: true, kind: true, allowsGroupScopes: true },
          orderBy: [{ kind: 'asc' }, { createdAt: 'asc' }],
        }),
      () =>
        tx.fieldMaskRule.findMany({
          where: { active: true },
          select: { fieldKey: true, unitId: true, replacementText: true, version: true },
          orderBy: { createdAt: 'asc' },
        }),
    ]);

    const scopeView = (row: { scopeType: string; scopeUnit: ScopeView['unit'] }): ScopeView => ({
      scopeType: row.scopeType,
      unit: row.scopeUnit,
    });

    const assignments: AssignmentView[] = assignmentRows.map((a) => ({
      ...scopeView(a),
      id: a.id,
      role: {
        id: a.role.id,
        key: a.role.key,
        name: a.role.name as Record<string, string>,
        kind: a.role.kind,
        allowsGroupScopes: a.role.allowsGroupScopes,
      },
      validFrom: a.validFrom.toISOString(),
      endsAt: iso(earliest(a.endedAt, a.validTo)),
      state: a.validFrom <= now ? 'ACTIVE' : 'FUTURE',
      reason: a.reason,
    }));

    // Read / Edit / Approve from the profiles, one block per scope in which a profile is held now.
    const byScope = new Map<string, typeof assignmentRows>();
    for (const a of assignmentRows.filter((row) => row.validFrom <= now)) {
      const key = `${a.scopeType}:${a.scopeUnitId ?? ''}`;
      byScope.set(key, [...(byScope.get(key) ?? []), a]);
    }
    // Review 05 fixes, part 5 (the open point of 25 Nov): a right taken away for the person (a running "deny"
    // for all their records) does not count in the scopes it reaches, as in the engine (compute.ts, 3.4).
    const denies = overrideRows.filter(
      (o) =>
        o.effect === 'DENY' &&
        !o.subjectEmployeeId &&
        o.validFrom <= now &&
        (o.revokedAt === null || o.revokedAt > now) &&
        (o.validTo === null || o.validTo > now),
    );
    const groupIds = [...new Set(denies.map((o) => o.scopeUnitGroupId).filter((id): id is string => id !== null))];
    const members =
      groupIds.length === 0
        ? []
        : await tx.unitGroupMember.findMany({
            where: { unitGroupId: { in: groupIds }, validFrom: { lte: now }, OR: [{ validTo: null }, { validTo: { gt: now } }] },
            select: { unitGroupId: true, memberUnitId: true },
          });
    const reaches = (deny: (typeof denies)[number], block: { scopeType: string; scopeUnit: ScopeView['unit'] }): boolean => {
      switch (deny.scopeType) {
        case 'GROUP_WIDE':
          return true;
        case 'ALL_HOTELS':
          return block.scopeType === 'ALL_HOTELS' || (block.scopeType === 'UNIT' && block.scopeUnit?.type === 'HOTEL');
        case 'UNIT':
          return block.scopeType === 'UNIT' && block.scopeUnit?.id === deny.scopeUnitId;
        case 'UNIT_GROUP':
          return (
            block.scopeType === 'UNIT' &&
            members.some((m) => m.unitGroupId === deny.scopeUnitGroupId && m.memberUnitId === block.scopeUnit?.id)
          );
      }
    };
    const takenAwayIn = (block: { scopeType: string; scopeUnit: ScopeView['unit'] }): Set<string> =>
      new Set(
        denies
          .filter((deny) => reaches(deny, block))
          .flatMap((deny) =>
            deny.permissionKey ? [deny.permissionKey] : CATALOGUE.filter((p) => p.module === deny.module).map((p) => p.key),
          ),
      );

    const scopes: ScopeRights[] = [...byScope.values()].map((rows) => {
      const held = new Map<string, { scopes: Set<RecordScope>; roles: Set<string> }>();
      for (const a of rows) {
        for (const p of a.role.permissions) {
          const entry = held.get(p.permissionKey) ?? { scopes: new Set<RecordScope>(), roles: new Set<string>() };
          entry.scopes.add(p.recordScope);
          entry.roles.add(a.role.key);
          held.set(p.permissionKey, entry);
        }
      }
      const ends = rows.map((a) => earliest(a.endedAt, a.validTo));
      const first = rows[0];
      return {
        scopeType: first?.scopeType ?? 'UNIT',
        unit: first?.scopeUnit ?? null,
        endsAt: ends.every((d) => d !== null) ? iso(ends.sort((a, b) => (b?.getTime() ?? 0) - (a?.getTime() ?? 0))[0]) : null,
        rows: summariseRights(held, first?.scopeType === 'GROUP_WIDE', first ? takenAwayIn(first) : new Set()),
      };
    });

    const individual: IndividualRight[] = overrideRows.map((o) => {
      const definition = o.permissionKey ? permissionByKey(o.permissionKey) : undefined;
      const revoked = o.revokedAt !== null && o.revokedAt <= now;
      const expired = o.validTo !== null && o.validTo <= now;
      return {
        ...scopeView(o),
        id: o.id,
        permissionKey: o.permissionKey,
        module: o.module,
        rowKey: rightsRowOf(definition?.module ?? o.module ?? 'platform'),
        level: o.permissionKey ? levelOf(o.permissionKey) : null,
        sensitive: definition?.sensitive ?? false,
        effect: o.effect,
        recordScope: o.recordScope,
        validFrom: o.validFrom.toISOString(),
        validTo: iso(o.validTo),
        reason: o.reason,
        grantedBy: o.grantedBy.displayName,
        source: o.source,
        state: revoked ? 'REVOKED' : expired ? 'EXPIRED' : o.validFrom > now ? 'FUTURE' : 'ACTIVE',
        endedAt: revoked ? iso(o.revokedAt) : expired ? iso(o.validTo) : null,
      };
    });

    // Field rights: what the person's grants reveal in each of their hotels (within the reader's area).
    const grants = await targetGrants(tx, userId, now);
    const activeGiven = overrideRows.filter(
      (o) =>
        o.effect === 'GRANT' &&
        o.validFrom <= now &&
        (o.revokedAt === null || o.revokedAt > now) &&
        (o.validTo === null || o.validTo > now),
    );
    const fields: FieldRight[] = fieldsOnEditor().map((field) => {
      const revealKeys = field.reveal.kind === 'PERMISSIONS' ? [...field.reveal.allOf] : [];
      const texts = (maskRules.find((rule) => rule.fieldKey === field.key && rule.unitId === null)?.replacementText ?? {}) as Record<
        string,
        string
      >;
      return {
        key: field.key,
        revealKeys,
        sensitive: revealKeys.some((key) => permissionByKey(key)?.sensitive),
        replacementText: texts[ctx.principal.locale] ?? texts.de ?? null,
        lastFourShown: field.shownWhenHidden === 'LAST_FOUR',
        texts: maskRules
          .filter((rule) => rule.fieldKey === field.key)
          .map((rule) => {
            const text = rule.replacementText as Record<string, string>;
            return { unitId: rule.unitId, de: text.de ?? '', en: text.en ?? null, version: rule.version };
          }),
        units: grants.unitIds
          .filter((unitId) => units.some((u) => u.id === unitId))
          .map((unitId) => {
            const map = grants.units.get(unitId);
            const visible = revealKeys.length > 0 && revealKeys.every((key) => (map?.get(key)?.missing.length ?? 1) === 0);
            const given = activeGiven.filter(
              (o) =>
                o.permissionKey !== null && revealKeys.includes(o.permissionKey) && (o.scopeType !== 'UNIT' || o.scopeUnitId === unitId),
            );
            return {
              unitId,
              visible,
              via: visible ? (given.length > 0 ? ('INDIVIDUAL' as const) : ('PROFILE' as const)) : null,
              validTo: visible && given.length > 0 ? iso(earliest(...given.map((o) => o.validTo))) : null,
            };
          }),
      };
    });

    // Department scopes name their departments (review 05 fixes, part 5): the ones the engine counts.
    const headed = await loadHeadedDepartments(tx, userId, now);
    const departmentRows =
      headed.size === 0
        ? []
        : await tx.unitDepartment.findMany({
            where: { id: { in: [...headed.values()].flat() } },
            select: { id: true, department: { select: { name: true } } },
          });
    const headedDepartments = [...headed].map(([unitId, ids]) => ({
      unitId,
      names: ids.map((id) => departmentRows.find((row) => row.id === id)?.department.name).filter((name): name is string => !!name),
    }));

    const managed = managedUnits(ctx, RIGHTS_MANAGE);
    const self = userId === ctx.principal.userId;
    return {
      account,
      assignments,
      scopes,
      individual,
      fields,
      grantUnits: units.filter((u) => managed.unitIds.includes(u.id)),
      roles: roles.map((r) => ({ ...r, name: r.name as Record<string, string> })),
      expiredVisibleDays,
      headedDepartments,
      may: {
        grant: !self && managed.unitIds.length > 0,
        crossProperty: !self && (await can(tx, ctx, CROSS_PROPERTY, { unitId: null, access: 'write' })),
        manageAccount: await can(tx, ctx, 'admin.users_manage', { unitId: 'ANY', access: 'write' }),
        sessions: await can(tx, ctx, 'admin.sessions_manage', { unitId: 'ANY', access: 'read' }),
        fieldRules: await can(tx, ctx, 'admin.field_rules_manage', { unitId: null, access: 'write' }),
      },
    };
  });
}
