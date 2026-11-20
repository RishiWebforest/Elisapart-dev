// Step 3 of the authorisation order as a pure function: from a person's active grant rows to what
// each permission is worth in each unit. No database access here, so every rule can be tested alone.
import { CATALOGUE, permissionByKey } from '../catalogue';
import type { RecordScope } from '../catalogue/types';
import type { EffectiveGrants, GrantInfo, GrantMap } from './types';

export type ScopeType = 'UNIT' | 'UNIT_GROUP' | 'ALL_HOTELS' | 'GROUP_WIDE';

export interface ScopeRef {
  scopeType: ScopeType;
  scopeUnitId: string | null;
  scopeUnitGroupId: string | null;
}

export interface AssignmentRow extends ScopeRef {
  roleId: string;
  source: string;
  sourceId: string | null;
}

export interface OverrideRow extends ScopeRef {
  permissionKey: string | null;
  module: string | null;
  effect: 'GRANT' | 'DENY';
  recordScope: RecordScope | null;
  subjectEmployeeId: string | null;
  source: string;
  sourceId: string | null;
  /** The grant has no end date. A hand-given sensitive right without one does not count (R-17). */
  openEnded?: boolean;
}

/** A further source of grants (representation, from step 3): adds to the map after roles and overrides. */
export type GrantSource = (add: (unitId: string, key: string, scope: RecordScope, actingFor?: string) => void) => void;

export interface GrantInputs {
  /** Rows that are active now: the loader filters by dates, ended and revoked. */
  assignments: readonly AssignmentRow[];
  overrides: readonly OverrideRow[];
  rolePermissions: ReadonlyMap<string, readonly { key: string; scope: RecordScope }[]>;
  roleUnitPermissions: readonly { roleId: string; unitId: string; key: string; effect: 'GRANT' | 'DENY'; scope: RecordScope | null }[];
  /** Active support grants by id, with the sensitive keys each one names. */
  supportGrants: ReadonlyMap<string, { includedSensitiveKeys: readonly string[]; unitId?: string | null }>;
  allUnits: readonly { id: string; type: 'HOTEL' | 'CENTRAL' }[];
  /** Current members of each unit group, sub-groups included. */
  groupMembers: ReadonlyMap<string, readonly string[]>;
  extraSources?: readonly GrantSource[];
  /** The earliest moment one of the rows above ends (ms since 1970): the result is good until then. */
  validUntil?: number;
}

function add(map: GrantMap, key: string, scope: RecordScope, actingFor?: string): void {
  const info = map.get(key);
  if (!info) {
    map.set(key, { scopes: [scope], deniedSubjects: [], missing: [], ...(actingFor ? { actingFor } : {}) });
    return;
  }
  if (!info.scopes.includes(scope)) info.scopes.push(scope);
  // A key the person also holds in their own right is not "acting for" anyone.
  if (!actingFor) delete info.actingFor;
}

export function computeEffectiveGrants(inputs: GrantInputs): EffectiveGrants {
  const units = new Map<string, GrantMap>();
  const group: GrantMap = new Map();
  const covered = new Set<string>();
  const groupWideKeys = new Set<string>();
  let groupLevel = false;

  const unitMap = (unitId: string): GrantMap => {
    let map = units.get(unitId);
    if (!map) units.set(unitId, (map = new Map()));
    return map;
  };

  const cover = (ref: ScopeRef): { unitIds: string[]; group: boolean } => {
    switch (ref.scopeType) {
      case 'UNIT':
        return { unitIds: ref.scopeUnitId ? [ref.scopeUnitId] : [], group: false };
      case 'UNIT_GROUP':
        return { unitIds: [...(inputs.groupMembers.get(ref.scopeUnitGroupId ?? '') ?? [])], group: false };
      case 'ALL_HOTELS':
        // "All current and future hotels": resolved now, so a hotel created later is included.
        return { unitIds: inputs.allUnits.filter((u) => u.type === 'HOTEL').map((u) => u.id), group: false };
      case 'GROUP_WIDE':
        return { unitIds: inputs.allUnits.map((u) => u.id), group: true };
    }
  };

  /** Support access never carries a sensitive key unless the grant names it (step 5). */
  const supportBlocks = (source: string, sourceId: string | null, key: string): boolean => {
    if (source !== 'SUPPORT_GRANT') return false;
    const grant = inputs.supportGrants.get(sourceId ?? '');
    if (!grant) return true;
    return permissionByKey(key)?.sensitive === true && !grant.includedSensitiveKeys.includes(key);
  };

  // 3.1 Roles, with each hotel's exceptions on the role.
  for (const assignment of inputs.assignments) {
    if (assignment.source === 'SUPPORT_GRANT' && !inputs.supportGrants.has(assignment.sourceId ?? '')) continue;
    const area = cover(assignment);
    area.unitIds.forEach((id) => covered.add(id));
    groupLevel ||= area.group;
    const permissions = inputs.rolePermissions.get(assignment.roleId) ?? [];

    for (const unitId of area.unitIds) {
      const contribution = new Map<string, Set<RecordScope>>();
      for (const { key, scope } of permissions) {
        if (permissionByKey(key)?.scopeKind === 'GROUP') continue;
        contribution.set(key, (contribution.get(key) ?? new Set()).add(scope));
      }
      for (const exception of inputs.roleUnitPermissions) {
        if (exception.roleId !== assignment.roleId || exception.unitId !== unitId) continue;
        if (exception.effect === 'DENY') contribution.delete(exception.key);
        else if (exception.scope) contribution.set(exception.key, (contribution.get(exception.key) ?? new Set()).add(exception.scope));
      }
      for (const [key, scopes] of contribution) {
        if (supportBlocks(assignment.source, assignment.sourceId, key)) continue;
        for (const scope of scopes) add(unitMap(unitId), key, scope);
        if (area.group) groupWideKeys.add(key);
      }
    }
    if (area.group) {
      for (const { key, scope } of permissions) {
        if (permissionByKey(key)?.scopeKind !== 'GROUP' || supportBlocks(assignment.source, assignment.sourceId, key)) continue;
        add(group, key, scope);
      }
    }
  }

  // 3.2 Individual grants. A module-wide grant covers the module's non-sensitive keys only.
  for (const override of inputs.overrides) {
    if (override.effect !== 'GRANT' || !override.recordScope) continue;
    if (override.source === 'SUPPORT_GRANT' && !inputs.supportGrants.has(override.sourceId ?? '')) continue;
    const area = cover(override);
    area.unitIds.forEach((id) => covered.add(id));
    groupLevel ||= area.group;
    const keys = override.permissionKey
      ? [override.permissionKey]
      : CATALOGUE.filter((p) => p.module === override.module && !p.sensitive).map((p) => p.key);
    for (const key of keys) {
      const definition = permissionByKey(key);
      if (!definition || !definition.allowedRecordScopes.includes(override.recordScope)) continue;
      if (supportBlocks(override.source, override.sourceId, key)) continue;
      // R-17 (review 01, F-20): a sensitive right given by hand always has an end date. A grant
      // from before its right became sensitive stops counting until it is given again with one.
      if (definition.sensitive && override.source === 'MANUAL' && override.openEnded) continue;
      if (definition.scopeKind === 'GROUP') {
        if (area.group) add(group, key, override.recordScope);
      } else {
        for (const unitId of area.unitIds) add(unitMap(unitId), key, override.recordScope);
        if (area.group) groupWideKeys.add(key);
      }
    }
  }

  // 3.3 Further sources (representation, from step 3).
  for (const source of inputs.extraSources ?? []) {
    source((unitId, key, scope, actingFor) => {
      covered.add(unitId);
      add(unitMap(unitId), key, scope, actingFor);
    });
  }

  // 3.4 Denies beat every grant, whatever its source. A deny for one subject excludes only their records.
  for (const override of inputs.overrides) {
    if (override.effect !== 'DENY') continue;
    const area = cover(override);
    const keys = override.permissionKey
      ? [override.permissionKey]
      : CATALOGUE.filter((p) => p.module === override.module).map((p) => p.key);
    const maps = [...area.unitIds.map((id) => units.get(id)), area.group ? group : undefined].filter((m): m is GrantMap => m !== undefined);
    for (const map of maps) {
      for (const key of keys) {
        if (!override.subjectEmployeeId) map.delete(key);
        else {
          const info = map.get(key);
          if (info && !info.deniedSubjects.includes(override.subjectEmployeeId)) info.deniedSubjects.push(override.subjectEmployeeId);
        }
      }
    }
  }

  // 3.6 Prerequisites: a key counts only if the keys it requires count too (in the same unit).
  const markMissing = (map: GrantMap): void => {
    let changed = true;
    while (changed) {
      changed = false;
      for (const [key, info] of map) {
        const missing = (permissionByKey(key)?.requires ?? []).filter((required) => {
          const prerequisite: GrantInfo | undefined = map.get(required);
          return !prerequisite || prerequisite.missing.length > 0;
        });
        if (missing.length !== info.missing.length) {
          info.missing = missing;
          changed = true;
        }
      }
    }
  };
  units.forEach(markMissing);
  markMissing(group);

  return {
    units,
    group,
    unitIds: [...covered],
    groupLevel,
    groupWideKeys,
    ...(inputs.validUntil !== undefined ? { validUntil: inputs.validUntil } : {}),
    unitTypes: new Map(inputs.allUnits.map((u) => [u.id, u.type])),
    ...(inputs.supportGrants.size > 0
      ? {
          supportGrantIds: [...inputs.supportGrants.keys()],
          supportGrantByUnit: new Map(
            [...inputs.supportGrants].flatMap(([id, grant]): [string, string][] => (grant.unitId ? [[grant.unitId, id]] : [])),
          ),
        }
      : {}),
  };
}

/**
 * The reach a right has in a view. "All records" includes own, department and summary: an admin who
 * holds the right for all records sees it with whatever reach the viewed person has. An admin who
 * holds it only for their own records or their department sees nothing of it in the view (V-8;
 * review 01, F-11): "own" would there mean the viewed person's records, which the admin may not
 * read. A summary shows the same figures to both, so it is kept when both hold it.
 */
function sharedScopes(admin: readonly RecordScope[], viewed: readonly RecordScope[]): RecordScope[] {
  if (admin.includes('ALL')) return [...viewed];
  return admin.includes('SUMMARY') && (viewed.includes('SUMMARY') || viewed.includes('ALL')) ? ['SUMMARY'] : [];
}

/**
 * View as user: only what both the admin and the viewed person may see (permissions §d step 0).
 * `a` is the admin, `b` the viewed person, whose context the result is used in: "own" then means
 * the viewed person's own records.
 */
export function intersectGrants(a: EffectiveGrants, b: EffectiveGrants): EffectiveGrants {
  const both = (x: GrantMap | undefined, y: GrantMap | undefined): GrantMap => {
    const result: GrantMap = new Map();
    if (!x || !y) return result;
    for (const [key, left] of x) {
      const right = y.get(key);
      if (!right) continue;
      const scopes = sharedScopes(left.scopes, right.scopes);
      if (!scopes.length) continue;
      result.set(key, {
        scopes,
        deniedSubjects: [...new Set([...left.deniedSubjects, ...right.deniedSubjects])],
        missing: [...new Set([...left.missing, ...right.missing])],
      });
    }
    return result;
  };
  const unitIds = a.unitIds.filter((id) => b.unitIds.includes(id));
  return {
    units: new Map(unitIds.map((id) => [id, both(a.units.get(id), b.units.get(id))])),
    group: both(a.group, b.group),
    unitIds,
    groupLevel: a.groupLevel && b.groupLevel,
    groupWideKeys: new Set([...(a.groupWideKeys ?? [])].filter((key) => b.groupWideKeys?.has(key))),
    unitTypes: a.unitTypes,
  };
}
