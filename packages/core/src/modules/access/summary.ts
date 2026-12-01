// Read / Edit / Approve per module row: the summary of the rights editor (SA-05) and of the profile
// view (SA-06), from a set of held permissions (decision D-7). Pure; no database access.
import { CATALOGUE, levelOf, type PermissionLevel } from '../../platform/rights/catalogue';
import type { ModuleKey, PermissionDef, RecordScope } from '../../platform/rights/catalogue/types';
import type { AuthContext } from '../../platform/rights/engine/types';
import { MODULE_ROWS } from '../units/module-rows';

/** The rows of the summary: the two shared areas without a stage, then the module rows of SA-03. */
export const RIGHTS_ROWS: readonly { key: string; modules: readonly ModuleKey[] }[] = [
  { key: 'platform', modules: ['platform'] },
  { key: 'admin', modules: ['admin'] },
  ...MODULE_ROWS.map((row) => ({ key: row.key, modules: row.modules })),
];

/**
 * What one column of a row says:
 * - NONE: no right of this level.
 * - ALL: every right of this level that is not sensitive (sensitive ones are granted individually).
 * - PARTIAL: some of them.
 * - DEPARTMENT / OWN / SUMMARY: rights of this level, but none for all records.
 * Rights on one's own data (keys ending in `_own`) count as OWN and are not expected for ALL.
 */
export type LevelCell = 'NONE' | 'ALL' | 'PARTIAL' | 'DEPARTMENT' | 'OWN' | 'SUMMARY';

export interface RightLine {
  key: string;
  level: PermissionLevel;
  sensitive: boolean;
  centralOnly: boolean;
  recordScopes: RecordScope[];
  /** Keys of the roles the right comes from. */
  roles: string[];
  /**
   * Review 05 fixes, part 5 (the open point of 25 Nov): the profile gives it, but a right "taken away" for the
   * person reaches this scope, so it does not count; the columns are worked out without it.
   */
  takenAway: boolean;
}

export interface RightsSummaryRow {
  rowKey: string;
  read: LevelCell;
  edit: LevelCell;
  approve: LevelCell;
  rights: RightLine[];
}

export type HeldRights = ReadonlyMap<string, { scopes: ReadonlySet<RecordScope>; roles: ReadonlySet<string> }>;

/** Rights on one's own data ("request my own vacation"): they never make a column say "all". */
const personal = (permission: PermissionDef) => permission.key.endsWith('_own');

function cell(level: readonly PermissionDef[], held: HeldRights): LevelCell {
  const mine = level.filter((permission) => held.has(permission.key));
  if (mine.length === 0) return 'NONE';
  const has = (scope: RecordScope) => mine.some((permission) => held.get(permission.key)?.scopes.has(scope));
  if (!mine.some((permission) => !personal(permission) && held.get(permission.key)?.scopes.has('ALL'))) {
    if (has('DEPARTMENT')) return 'DEPARTMENT';
    return has('OWN') || mine.some(personal) ? 'OWN' : 'SUMMARY';
  }
  const general = level.filter((permission) => !personal(permission));
  const ordinary = general.filter((permission) => !permission.sensitive);
  const expected = ordinary.length > 0 ? ordinary : general;
  return expected.every((permission) => held.has(permission.key)) ? 'ALL' : 'PARTIAL';
}

/**
 * One row per module row in which at least one right is held. `groupScope` = the rights apply
 * group-wide: only then do group-level permissions (flag G) count.
 */
export function summariseRights(held: HeldRights, groupScope: boolean, takenAway: ReadonlySet<string> = new Set()): RightsSummaryRow[] {
  const rows: RightsSummaryRow[] = [];
  const counting: HeldRights = new Map([...held].filter(([key]) => !takenAway.has(key)));
  for (const row of RIGHTS_ROWS) {
    const permissions = CATALOGUE.filter((p) => row.modules.includes(p.module) && (groupScope || p.scopeKind === 'UNIT'));
    const rights: RightLine[] = permissions
      .filter((p) => held.has(p.key))
      .map((p) => ({
        key: p.key,
        level: levelOf(p.key),
        sensitive: p.sensitive,
        centralOnly: p.centralOnly,
        recordScopes: [...(held.get(p.key)?.scopes ?? [])],
        roles: [...(held.get(p.key)?.roles ?? [])],
        takenAway: takenAway.has(p.key),
      }));
    if (rights.length === 0) continue;
    const ofLevel = (level: PermissionLevel) => permissions.filter((p) => levelOf(p.key) === level);
    rows.push({
      rowKey: row.key,
      read: cell(ofLevel('READ'), counting),
      edit: cell(ofLevel('EDIT'), counting),
      approve: cell(ofLevel('APPROVE'), counting),
      rights,
    });
  }
  return rows;
}

/** The row a permission belongs to. */
export function rightsRowOf(module: ModuleKey): string {
  return RIGHTS_ROWS.find((row) => row.modules.includes(module))?.key ?? module;
}

/**
 * What a request context may do, per unit: the "What <name> sees" list of a view as user (SA-14).
 * Only rights that count (prerequisites met); group-level rights are not part of a unit's rows.
 */
export function seenRights(ctx: AuthContext): { unitId: string; rows: RightsSummaryRow[] }[] {
  return ctx.grants.unitIds.map((unitId) => {
    const held = new Map<string, { scopes: ReadonlySet<RecordScope>; roles: ReadonlySet<string> }>();
    for (const [key, info] of ctx.grants.units.get(unitId) ?? []) {
      if (info.missing.length === 0 && info.scopes.length > 0) held.set(key, { scopes: new Set(info.scopes), roles: new Set() });
    }
    return { unitId, rows: summariseRights(held, false) };
  });
}
