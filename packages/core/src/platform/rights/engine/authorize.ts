// authorize and scopeFilter (permissions §d, steps 1–4; foundation plan R-1…R-14). Both read the
// same grant map, so a list never shows a row its detail would refuse.
import { noteActing } from './acting';
import { inOrder, type Tx } from '../../../db/scope';
import { AppError } from '../../errors';
import { permissionByKey } from '../catalogue';
import { ALWAYS_ON_MODULES, NEVER_OFF_MODULES, type ModuleKey, type RecordScope } from '../catalogue/types';
import type { AuthContext, Authorization, GrantInfo, RecordFacts, Target } from './types';

const denied = (key: string, missing: readonly string[] = []) =>
  new AppError('PERMISSION_DENIED', 403, 'You do not have the right to do this.', [
    { field: 'permission', code: key, message: 'This right is missing.' },
    ...missing.map((required) => ({ field: 'missing', code: required, message: 'This right is needed as well.' })),
  ]);

// R-19 (review 01, F-21): a change for a hotel outside the person's area, or for a hotel that does
// not exist, answers like one specific record that is not theirs: not found. Only a list asked for
// another hotel says "not in your area".
const outOfScope = (target: Target) =>
  target.access === 'write' || target.detail
    ? new AppError('NOT_FOUND', 404, 'This record does not exist.')
    : new AppError('UNIT_OUT_OF_SCOPE', 403, 'This hotel is not in your area.');

function effective(info: GrantInfo | undefined): info is GrantInfo {
  return info !== undefined && info.missing.length === 0 && info.scopes.length > 0;
}

/**
 * Rule X-18 (review 04, decision 7): the hotels where this person holds a unit right: granted, not denied,
 * with a reach. A list, a count or a record's parts are cut by this, never by the database scope alone:
 * the scope says "holds any role in this hotel", which is wider than "holds this right there".
 * `all` only when the right itself comes from a group-wide grant and counts in every hotel in reach.
 * Reads the grants and nothing else; a module that is off is the business of `authorize` and `scopeFilter`.
 */
export function unitsWhere(ctx: AuthContext, key: string): { all: boolean; unitIds: string[] } {
  const definition = permissionByKey(key);
  if (!definition) throw new Error(`permission ${key} is not in the catalogue`);
  if (definition.scopeKind === 'GROUP') throw new Error(`${key} is a group permission: it has no hotels`);
  const unitIds = [...ctx.grants.units].filter(([, map]) => effective(map.get(key))).map(([unitId]) => unitId);
  const everywhere = ctx.grants.unitIds.length > 0 && ctx.grants.unitIds.every((id) => unitIds.includes(id));
  return { all: ctx.grants.groupLevel && everywhere && (ctx.grants.groupWideKeys?.has(key) ?? false), unitIds };
}

/** Whether this person holds a group right (X-18 for records of the group: no hotel decides). */
export function holdsGroupRight(ctx: AuthContext, key: string): boolean {
  return effective(ctx.grants.group.get(key));
}

/** The grant for a key at a target, or the reason why there is none. */
function grantAt(ctx: AuthContext, key: string, unitId: Target['unitId']): { info?: GrantInfo; inScope: boolean } {
  const definition = permissionByKey(key);
  if (!definition) throw new Error(`permission ${key} is not in the catalogue`);
  if (definition.scopeKind === 'GROUP') return { info: ctx.grants.group.get(key), inScope: true };
  if (unitId === null) throw new Error(`${key} is a unit permission: name the unit, or 'ANY' for records without one`);
  if (unitId === 'ANY') {
    for (const map of ctx.grants.units.values()) {
      const info = map.get(key);
      if (effective(info)) return { info, inScope: true };
    }
    return { inScope: true };
  }
  if (!ctx.grants.unitIds.includes(unitId)) return { inScope: false };
  return { info: ctx.grants.units.get(unitId)?.get(key), inScope: true };
}

async function stagesOf(tx: Tx, ctx: AuthContext): Promise<NonNullable<AuthContext['stages']>> {
  if (ctx.stages) return ctx.stages;
  const [rows, participations] = await inOrder([
    () =>
      tx.unitModule.findMany({
        where: { unitId: { in: ctx.grants.unitIds } },
        select: { id: true, unitId: true, module: true, stage: true, pilotRestricted: true },
      }),
    () =>
      tx.unitModuleParticipant.findMany({
        where: { userId: ctx.principal.userId, validFrom: { lte: ctx.now }, OR: [{ validTo: null }, { validTo: { gt: ctx.now } }] },
        select: { unitModuleId: true },
      }),
  ]);
  const participating = new Set(participations.map((p) => p.unitModuleId));
  const stages: NonNullable<AuthContext['stages']> = new Map();
  for (const row of rows) {
    const unit = stages.get(row.unitId) ?? new Map();
    unit.set(row.module, { stage: row.stage, pilotRestricted: row.pilotRestricted, participant: participating.has(row.id) });
    stages.set(row.unitId, unit);
  }
  ctx.stages = stages;
  return stages;
}

export type ModuleAvailability = 'usable' | 'off' | 'not-live' | 'pilot-closed';

/**
 * What a module is for this person in this unit: usable (live, or in Test or Pilot and they are part
 * of it), switched off, not live yet, or in a pilot they are not part of. The one place that knows;
 * the rights check below and the menu (platform/navigation) both ask here.
 */
export async function moduleAvailability(tx: Tx, ctx: AuthContext, module: ModuleKey, unitId: string): Promise<ModuleAvailability> {
  if (ALWAYS_ON_MODULES.includes(module)) return 'usable';
  const row = (await stagesOf(tx, ctx)).get(unitId)?.get(module);
  const stage = row?.stage ?? (NEVER_OFF_MODULES.includes(module) ? 'PRODUCTION' : 'OFF');
  const managesModules = effective(ctx.grants.units.get(unitId)?.get('admin.modules_manage'));
  if (stage === 'PRODUCTION') return 'usable';
  if (stage === 'OFF') return 'off';
  if (stage === 'TEST' && !managesModules) return 'not-live';
  if (stage === 'PILOT' && row?.pilotRestricted && !row.participant && !managesModules) return 'pilot-closed';
  return 'usable';
}

/** Step 2: is the module available in this unit for this person? Returns true when it is history only. */
async function checkModule(tx: Tx, ctx: AuthContext, module: ModuleKey, unitId: string, access: Target['access']): Promise<boolean> {
  const availability = await moduleAvailability(tx, ctx, module, unitId);
  if (availability === 'usable') return false;
  if (availability === 'off') {
    if (access === 'read') return true;
    throw new AppError('MODULE_DISABLED', 409, 'This module is switched off for this hotel.');
  }
  if (availability === 'not-live') throw new AppError('MODULE_NOT_LIVE', 403, 'This module is not live for this hotel yet.');
  throw new AppError('MODULE_NOT_LIVE', 403, 'This module is in a pilot you are not part of.');
}

/** Step 4: does any granted scope accept this record? Without record facts only the unit-level check runs. */
export function recordPasses(ctx: AuthContext, info: GrantInfo, target: Pick<Target, 'record' | 'projection' | 'unitId'>): boolean {
  const record: RecordFacts | undefined = target.record;
  if (record?.subjectEmployeeId && info.deniedSubjects.includes(record.subjectEmployeeId)) return false;
  if (target.projection === 'summary') return info.scopes.length > 0;
  const scopes = info.scopes.filter((scope) => scope !== 'SUMMARY');
  if (scopes.includes('ALL')) return true;
  if (!record) return scopes.length > 0;
  if (scopes.includes('OWN')) {
    if (ctx.principal.employeeId && record.ownerEmployeeIds?.includes(ctx.principal.employeeId)) return true;
    if (record.ownerUserIds?.includes(ctx.principal.userId)) return true;
  }
  if (scopes.includes('DEPARTMENT') && typeof target.unitId === 'string') {
    const headed = ctx.headedDepartments.get(target.unitId) ?? [];
    if (record.departmentIds?.some((id) => headed.includes(id))) return true;
  }
  return false;
}

/**
 * The one check every route handler and job acting for a user makes. Throws the first refusal in
 * the order unit, module, permission, record; returns what was granted.
 */
export async function authorize(tx: Tx, ctx: AuthContext, key: string, target: Target): Promise<Authorization> {
  // View as user (V-3): whatever the viewed person may do, the viewing admin changes nothing.
  if (ctx.viewAs && target.access === 'write')
    throw new AppError('VIEW_AS_READ_ONLY', 403, 'Nothing can be changed while viewing as another person.');
  const result = await check(tx, ctx, key, target);
  if (target.access === 'write') noteActing(ctx, result.actingFor);
  return result;
}

/** The order unit, module, permission, record, without the read-only rule of a view. */
async function check(tx: Tx, ctx: AuthContext, key: string, target: Target): Promise<Authorization> {
  const definition = permissionByKey(key);
  if (!definition) throw new Error(`permission ${key} is not in the catalogue`);

  const { info, inScope } = grantAt(ctx, key, target.unitId);
  if (!inScope) throw outOfScope(target);

  let historical = false;
  if (typeof target.unitId === 'string' && target.unitId !== 'ANY') {
    if (target.hotelOnly && ctx.grants.unitTypes.get(target.unitId) === 'CENTRAL') {
      throw new AppError('NOT_AVAILABLE_FOR_UNIT_TYPE', 422, 'This is only available for hotels.');
    }
    historical = await checkModule(tx, ctx, definition.module, target.unitId, target.access);
  }

  if (!info || info.scopes.length === 0) throw denied(key);
  if (info.missing.length > 0) throw denied(key, info.missing);

  if (definition.selfApprovalForbidden && target.record) {
    const { requestedByEmployeeId, requestedByUserId } = target.record;
    if ((requestedByEmployeeId && requestedByEmployeeId === ctx.principal.employeeId) || requestedByUserId === ctx.principal.userId) {
      throw new AppError('OWN_REQUEST_NOT_ALLOWED', 403, 'You cannot decide your own request; it goes to the next approver.');
    }
  }
  if (!recordPasses(ctx, info, target)) {
    throw target.access === 'read' && target.detail
      ? new AppError('NOT_FOUND', 404, 'This record does not exist.')
      : new AppError('RECORD_OUT_OF_SCOPE', 403, 'This record is outside your area.');
  }
  return { scopes: info.scopes, historical, ...(info.actingFor ? { actingFor: info.actingFor } : {}) };
}

/**
 * True when the person may do it; for navigation and optional parts of a screen, never to decide
 * whether a change happens (that is `authorize`). During a view as another person it answers for
 * the viewed person, so the admin sees the buttons that person sees; pressing one is still refused.
 */
export async function can(tx: Tx, ctx: AuthContext, key: string, target: Target): Promise<boolean> {
  try {
    await check(tx, ctx, key, target);
    return true;
  } catch (error) {
    if (error instanceof AppError) return false;
    throw error;
  }
}

/** How a module's records are filtered in lists; each module registers its entities. */
export interface EntityRule {
  /** Prisma field holding the record's unit. */
  unitField: string;
  /** Prisma `where` for "my own records" (the module's owner predicate); null if the person can own none. */
  ownWhere?: (ctx: AuthContext) => Record<string, unknown> | null;
  /** Prisma field holding the record's department, for DEPARTMENT grants. */
  departmentField?: string;
  /** The condition for "in a headed department", when a field alone is not enough (dates). */
  departmentWhere?: (unitDepartmentIds: readonly string[], ctx: AuthContext) => Record<string, unknown>;
  /** Prisma field holding the subject employee, for per-subject denies. */
  subjectField?: string;
}

/**
 * "May list nothing" (R-15; review 01, F-04): a condition no row meets, and that stays so inside any
 * AND or OR. Never `{ OR: [] }`: Prisma drops an empty OR when it is combined with another condition,
 * and the list would show every row.
 */
export const nothing = (rule: Pick<EntityRule, 'unitField'>): Record<string, unknown> => ({ [rule.unitField]: { in: [] } });

/**
 * The Prisma `where` for a list: the units where the key counts and the module is readable, and per
 * unit what the granted record scopes allow. SUMMARY grants never list records.
 */
export async function scopeFilter(
  tx: Tx,
  ctx: AuthContext,
  key: string,
  rule: EntityRule,
  unitIds?: readonly string[],
): Promise<Record<string, unknown>> {
  const definition = permissionByKey(key);
  if (!definition) throw new Error(`permission ${key} is not in the catalogue`);
  if (definition.scopeKind === 'GROUP') throw new Error(`${key} is a group-level permission; it has no per-unit list`);

  const branches: Record<string, unknown>[] = [];
  for (const unitId of unitIds ?? ctx.grants.unitIds) {
    if (!ctx.grants.unitIds.includes(unitId)) continue;
    const info = ctx.grants.units.get(unitId)?.get(key);
    if (!effective(info)) continue;
    try {
      await checkModule(tx, ctx, definition.module, unitId, 'read');
    } catch (error) {
      if (error instanceof AppError) continue;
      throw error;
    }
    const scopes: RecordScope[] = info.scopes.filter((scope) => scope !== 'SUMMARY');
    const alternatives: Record<string, unknown>[] = [];
    if (scopes.includes('ALL')) alternatives.push({});
    else {
      const own = scopes.includes('OWN') ? rule.ownWhere?.(ctx) : null;
      if (own) alternatives.push(own);
      const headed = ctx.headedDepartments.get(unitId) ?? [];
      if (scopes.includes('DEPARTMENT') && rule.departmentField && headed.length)
        alternatives.push(rule.departmentWhere ? rule.departmentWhere(headed, ctx) : { [rule.departmentField]: { in: headed } });
    }
    if (!alternatives.length) continue;
    const conditions: Record<string, unknown>[] = [{ [rule.unitField]: unitId }, { OR: alternatives }];
    if (info.deniedSubjects.length && rule.subjectField) {
      // A record without a subject is not excluded by a per-subject deny (SQL: NULL NOT IN (…) is not true).
      conditions.push({ OR: [{ [rule.subjectField]: null }, { [rule.subjectField]: { notIn: info.deniedSubjects } }] });
    }
    branches.push({ AND: conditions });
  }
  return branches.length ? { OR: branches } : nothing(rule);
}
