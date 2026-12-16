// Roles and profiles (SA-06; foundation plan G-10, foundation-1b.md G-19, G-20). The nine standard
// profiles come from the catalogue and are read-only. A custom role is a named set of ordinary
// (non-sensitive) permissions that starts from a profile. Roles are never deleted, only deactivated.
import { isUniqueViolation } from '../../db/conflicts';
import { withScope, type Tx } from '../../db/scope';
import { lockPerson, lockRole } from '../../platform/locks';
import { writeAudit } from '../../platform/audit/audit.service';
import { AppError } from '../../platform/errors';
import { permissionByKey, PROTECTED_FIELDS } from '../../platform/rights/catalogue';
import { PROFILES, type RecordScope } from '../../platform/rights/catalogue/types';
import { authorize, can } from '../../platform/rights/engine/authorize';
import { actorOf, scopeOf } from '../../platform/rights/engine/context';
import type { AuthContext } from '../../platform/rights/engine/types';
import { activeAssignment, visibleUsersWhere } from '../../platform/rights/visibility';
import { summariseRights, type HeldRights, type RightsSummaryRow } from './summary';

const VIEW = 'admin.users_view';
const MANAGE = 'admin.roles_manage';

const notFound = () => new AppError('NOT_FOUND', 404, 'This record does not exist.');
const locked = () => new AppError('STANDARD_ROLE_LOCKED', 409, 'Standard profiles cannot be changed.');
const nameTaken = () =>
  new AppError('ROLE_NAME_TAKEN', 409, 'A role with this name already exists.', [
    { field: 'name', code: 'taken', message: 'Already in use' },
  ]);
const versionConflict = () => new AppError('VERSION_CONFLICT', 409, 'Someone else changed this role in the meantime. Please reload.');

export interface RoleSummary {
  id: string;
  key: string;
  name: Record<string, string>;
  kind: 'STANDARD' | 'CUSTOM';
  profile: string | null;
  basedOnKey: string | null;
  active: boolean;
  description: string | null;
  allowedAccountKinds: string[];
  allowsGroupScopes: boolean;
  /** People holding the role now, by account status. */
  holders: { active: number; deactivated: number };
  version: number;
}

export interface RoleHolder {
  userId: string;
  displayName: string;
  /** The day the assignment ends (inclusive instant), or null when it has no end. */
  endsAt: string | null;
}

export interface RoleDetail extends RoleSummary {
  /** Read / Edit / Approve per module row, as if held group-wide. */
  rows: RightsSummaryRow[];
  permissions: { key: string; recordScope: RecordScope }[];
  /** Fields with a replacement text: does the role alone reveal them? */
  fields: { key: string; visible: boolean }[];
  holderList: RoleHolder[];
}

export interface RoleList {
  standard: RoleSummary[];
  custom: RoleSummary[];
  may: { manage: boolean };
}

type RoleRow = Awaited<ReturnType<typeof loadRoles>>[number];

/**
 * Roles with their holders. A reader gets only the holders they may see as accounts (review 01,
 * F-10); `everyHolder` is for rules that must count all of them (ROLE_IN_USE).
 */
async function loadRoles(tx: Tx, ctx: AuthContext, id?: string, everyHolder = false) {
  const now = ctx.now;
  return tx.role.findMany({
    where: id ? { id } : {},
    include: {
      basedOn: { select: { key: true } },
      permissions: { select: { permissionKey: true, recordScope: true } },
      assignments: {
        where: { ...activeAssignment(now), ...(everyHolder ? {} : { user: visibleUsersWhere(ctx, VIEW, now) }) },
        select: { validTo: true, endedAt: true, user: { select: { id: true, displayName: true, status: true } } },
      },
    },
    orderBy: [{ kind: 'asc' }, { createdAt: 'asc' }, { key: 'asc' }],
  });
}

function summary(role: RoleRow): RoleSummary {
  const people = new Map(role.assignments.map((a) => [a.user.id, a.user.status]));
  const statuses = [...people.values()];
  return {
    id: role.id,
    key: role.key,
    name: role.name as Record<string, string>,
    kind: role.kind,
    profile: role.profile,
    basedOnKey: role.basedOn?.key ?? null,
    active: role.active,
    description: role.description,
    allowedAccountKinds: role.allowedAccountKinds as string[],
    allowsGroupScopes: role.allowsGroupScopes,
    holders: {
      active: statuses.filter((s) => s !== 'DEACTIVATED').length,
      deactivated: statuses.filter((s) => s === 'DEACTIVATED').length,
    },
    version: role.version,
  };
}

/** Fields shown with a replacement text; fields revealed by the same right follow the first one. */
export function fieldsOnEditor() {
  const seen = new Set<string>();
  return PROTECTED_FIELDS.filter((field) => {
    if (field.maskStyle !== 'REPLACEMENT_TEXT' || field.reveal.kind !== 'PERMISSIONS') return false;
    const signature = field.reveal.allOf.join('+');
    if (seen.has(signature)) return false;
    seen.add(signature);
    return true;
  });
}

function detail(role: RoleRow): RoleDetail {
  const held: HeldRights = new Map(
    role.permissions.map((p) => [p.permissionKey, { scopes: new Set<RecordScope>([p.recordScope]), roles: new Set([role.key]) }]),
  );
  return {
    ...summary(role),
    rows: summariseRights(held, true),
    permissions: role.permissions.map((p) => ({ key: p.permissionKey, recordScope: p.recordScope })),
    fields: fieldsOnEditor().map((field) => ({
      key: field.key,
      visible: field.reveal.kind === 'PERMISSIONS' && field.reveal.allOf.every((key) => held.has(key)),
    })),
    holderList: role.assignments
      .filter((a) => a.user.status !== 'DEACTIVATED')
      .map((a) => ({
        userId: a.user.id,
        displayName: a.user.displayName,
        endsAt:
          (
            [a.endedAt, a.validTo].filter((d): d is Date => d !== null).sort((x, y) => x.getTime() - y.getTime())[0] ?? null
          )?.toISOString() ?? null,
      })),
  };
}

/** SA-06: the standard profiles and the custom roles, with how many people hold each. */
export async function listRoles(ctx: AuthContext): Promise<RoleList> {
  return withScope(scopeOf(ctx), async (tx) => {
    await authorize(tx, ctx, VIEW, { unitId: 'ANY', access: 'read' });
    const roles = (await loadRoles(tx, ctx)).map(summary);
    const order = (r: RoleSummary) => PROFILES.indexOf(r.profile as (typeof PROFILES)[number]);
    return {
      standard: roles.filter((r) => r.kind === 'STANDARD').sort((a, b) => order(a) - order(b)),
      custom: roles.filter((r) => r.kind === 'CUSTOM'),
      may: { manage: await can(tx, ctx, MANAGE, { unitId: null, access: 'write' }) },
    };
  });
}

/** One role with its rights per module ("profile rights", read-only for standard profiles). */
export async function getRole(ctx: AuthContext, roleId: string): Promise<RoleDetail> {
  return withScope(scopeOf(ctx), async (tx) => {
    await authorize(tx, ctx, VIEW, { unitId: 'ANY', access: 'read' });
    const [role] = await loadRoles(tx, ctx, roleId);
    if (!role) throw notFound();
    return detail(role);
  });
}

/** G-19: which of these permissions may a custom role hold, and with which reach. */
function customPermissions(keys: readonly string[], base: ReadonlyMap<string, RecordScope>, alreadyHeld: ReadonlySet<string> = new Set()) {
  const unknown = keys.filter((key) => !permissionByKey(key));
  if (unknown.length > 0) {
    throw new AppError(
      'VALIDATION_ERROR',
      400,
      'Some fields are not valid.',
      unknown.map((key) => ({ field: 'permissions', code: 'unknown', message: key })),
    );
  }
  const sensitive = keys.filter((key) => permissionByKey(key)?.sensitive && !alreadyHeld.has(key));
  if (sensitive.length > 0) {
    throw new AppError(
      'SENSITIVE_NOT_IN_ROLE',
      422,
      'Sensitive rights can only be granted to one person, for a time and with a reason.',
      sensitive.map((key) => ({ field: 'permissions', code: key, message: 'Sensitive' })),
    );
  }
  // The reach of the base profile where it holds the right, otherwise all records.
  return [...new Set(keys)].map((key) => ({ permissionKey: key, recordScope: base.get(key) ?? ('ALL' as RecordScope) }));
}

async function roleKeyFor(tx: Tx, name: string): Promise<string> {
  const slug =
    name
      .normalize('NFKD')
      .replace(/[^\x20-\x7e]/g, '')
      .toUpperCase()
      .replace(/[^A-Z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 40) || 'ROLE';
  const base = `CUSTOM_${slug}`;
  const taken = new Set((await tx.role.findMany({ where: { key: { startsWith: base } }, select: { key: true } })).map((r) => r.key));
  if (!taken.has(base)) return base;
  for (let n = 2; ; n += 1) if (!taken.has(`${base}_${n}`)) return `${base}_${n}`;
}

export interface CreateRoleInput {
  name: string;
  basedOnRoleId: string;
  permissionKeys: string[];
  description?: string | null;
}

/** "Create custom role": a name, a base profile (who may hold it, and each right's reach) and the rights. */
export async function createRole(ctx: AuthContext, id: string, input: CreateRoleInput): Promise<RoleDetail> {
  return withScope(scopeOf(ctx), async (tx) => {
    await authorize(tx, ctx, MANAGE, { unitId: null, access: 'write' });
    // Review 05, F-39: one lock for making roles (they are made rarely), taken before "is this id there?",
    // so the second of two identical requests finds the role of the first instead of its name.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('roles:create'))`;
    const [existing] = await loadRoles(tx, ctx, id);
    if (existing) return detail(existing);
    const name = input.name.trim();
    const base = await tx.role.findUnique({ where: { id: input.basedOnRoleId }, include: { permissions: true } });
    if (!base) {
      throw new AppError('VALIDATION_ERROR', 400, 'Some fields are not valid.', [
        { field: 'basedOnRoleId', code: 'unknown', message: 'Unknown profile' },
      ]);
    }
    // G-26 (review 01, F-19): compared without upper and lower case, against the German and English
    // names of every role, so two roles can't be told apart only by spelling or language.
    const wanted = name.toLocaleLowerCase('de');
    const names = (await tx.role.findMany({ select: { name: true } })).flatMap((row) => Object.values(row.name as Record<string, string>));
    if (names.some((existing) => existing.trim().toLocaleLowerCase('de') === wanted)) throw nameTaken();
    const permissions = customPermissions(input.permissionKeys, new Map(base.permissions.map((p) => [p.permissionKey, p.recordScope])));
    const key = await roleKeyFor(tx, name);
    await tx.role.create({
      data: {
        id,
        key,
        name: { de: name, en: name },
        kind: 'CUSTOM',
        basedOnRoleId: base.id,
        allowedAccountKinds: base.allowedAccountKinds,
        allowsGroupScopes: base.allowsGroupScopes,
        description: input.description?.trim() || null,
        createdById: ctx.principal.userId,
        updatedById: ctx.principal.userId,
      },
    });
    await tx.rolePermission.createMany({ data: permissions.map((p) => ({ roleId: id, ...p })) });
    await writeAudit(tx, actorOf(ctx), {
      unitId: null,
      module: 'admin',
      entityType: 'Role',
      entityId: id,
      action: 'CREATE',
      changes: [
        { field: 'name', old: null, new: name },
        { field: 'basedOn', old: null, new: base.key },
        { field: 'permissions', old: null, new: permissions.map((p) => p.permissionKey) },
      ],
    });
    const [created] = await loadRoles(tx, ctx, id);
    if (!created) throw notFound();
    return detail(created);
  }).catch(async (error: unknown) => {
    // The unique key of the second of two requests at the same moment is refused (C-3). If it was the
    // same request sent twice, the role exists under this id and is returned; else the name is taken.
    if (!isUniqueViolation(error)) throw error;
    const existing = await withScope(scopeOf(ctx), async (tx) => (await loadRoles(tx, ctx, id))[0]);
    if (existing) return detail(existing);
    throw nameTaken();
  });
}

async function customRole(tx: Tx, ctx: AuthContext, roleId: string, version?: number) {
  await authorize(tx, ctx, MANAGE, { unitId: null, access: 'write' });
  const role = await tx.role.findUnique({
    where: { id: roleId },
    include: { permissions: true, basedOn: { include: { permissions: true } } },
  });
  if (!role) throw notFound();
  if (role.kind === 'STANDARD') throw locked();
  if (version !== undefined) {
    if (role.version !== version) throw versionConflict();
    // C-1 (review 01, F-13): the edit takes its version in one step. Of two edits from the same
    // version the second finds it gone, also when both arrive at the same moment.
    const claimed = await tx.role.updateMany({
      where: { id: roleId, version },
      data: { version: { increment: 1 }, updatedById: ctx.principal.userId },
    });
    if (claimed.count !== 1) throw versionConflict();
  }
  return role;
}

/** Replaces a custom role's rights. Everyone who holds the role gets the change at their next request. */
export async function setRolePermissions(
  ctx: AuthContext,
  roleId: string,
  input: { version: number; permissionKeys: string[] },
): Promise<RoleDetail> {
  return withScope(scopeOf(ctx), async (tx) => {
    // Review 09, F-09 (decision 7): the people before the role. A change of the role's rights writes the account row of
    // everyone who ever held it (the rights-version trigger on `role_permissions`), and giving the role takes the
    // person, then the role (shared): so the holders first, lowest id first, then the role. Someone given the role
    // between this read and the role's lock is written without their lock, after their giving has committed.
    const holders = await tx.roleAssignment.findMany({ where: { roleId }, select: { userId: true }, distinct: ['userId'] });
    for (const userId of holders.map((row) => row.userId).sort()) await lockPerson(tx, userId);
    // Lock, then read: of two changes with the same version one counts, the other is told of the conflict.
    await lockRole(tx, roleId, 'exclusive');
    const role = await customRole(tx, ctx, roleId, input.version);
    const have = new Map(role.permissions.map((p) => [p.permissionKey, p.recordScope]));
    const base = new Map([...(role.basedOn?.permissions ?? []).map((p) => [p.permissionKey, p.recordScope] as const), ...have]);
    const wanted = customPermissions(input.permissionKeys, base, new Set(have.keys()));
    const wantedKeys = new Set(wanted.map((p) => p.permissionKey));
    const added = wanted.filter((p) => !have.has(p.permissionKey));
    const removed = [...have.keys()].filter((key) => !wantedKeys.has(key));
    if (added.length > 0) await tx.rolePermission.createMany({ data: added.map((p) => ({ roleId, ...p })) });
    if (removed.length > 0) await tx.rolePermission.deleteMany({ where: { roleId, permissionKey: { in: removed } } });
    if (added.length > 0 || removed.length > 0) {
      await writeAudit(tx, actorOf(ctx), {
        unitId: null,
        module: 'admin',
        entityType: 'Role',
        entityId: roleId,
        action: 'UPDATE',
        changes: [{ field: 'permissions', old: removed, new: added.map((p) => p.permissionKey) }],
      });
    }
    const [updated] = await loadRoles(tx, ctx, roleId);
    if (!updated) throw notFound();
    return detail(updated);
  });
}

/**
 * Deactivates a custom role (G-20). While someone holds it without an end date this is refused; when
 * every holder's assignment has an end date, the role takes no new people and those run out.
 */
export async function deactivateRole(ctx: AuthContext, roleId: string): Promise<RoleDetail> {
  return withScope(scopeOf(ctx), async (tx) => {
    // Lock, then read (review 03, F-18): nobody is given the role between the count of its holders and
    // the switch. Giving a role takes the same lock shared (`assignRoleTx`).
    await lockRole(tx, roleId, 'exclusive');
    const role = await customRole(tx, ctx, roleId);
    // G-24 (review 01, F-19): everyone who holds it without an end counts, also from a future day and
    // on a deactivated account (reactivating the account would bring the role back). A holder whose
    // role has an end, given at the start or set later with "ends on", does not (review 02, F-04).
    const openEnded = await tx.roleAssignment.findMany({
      where: { roleId, validTo: null, endedAt: null },
      select: { user: { select: { id: true, displayName: true } } },
      orderBy: { createdAt: 'asc' },
      take: 20,
    });
    if (openEnded.length > 0) {
      throw new AppError(
        'ROLE_IN_USE',
        409,
        'People still hold this role without an end date. Give them another role first.',
        openEnded.map((holder) => ({ field: 'holder', code: holder.user.id, message: holder.user.displayName })),
      );
    }
    if (role.active) {
      await tx.role.update({
        where: { id: roleId },
        data: { active: false, version: { increment: 1 }, updatedById: ctx.principal.userId },
      });
      await writeAudit(tx, actorOf(ctx), {
        unitId: null,
        module: 'admin',
        entityType: 'Role',
        entityId: roleId,
        action: 'STATUS_CHANGE',
        changes: [{ field: 'active', old: true, new: false }],
      });
    }
    const [updated] = await loadRoles(tx, ctx, roleId);
    if (!updated) throw notFound();
    return detail(updated);
  });
}

/** Makes a deactivated custom role assignable again. */
export async function reactivateRole(ctx: AuthContext, roleId: string): Promise<RoleDetail> {
  return withScope(scopeOf(ctx), async (tx) => {
    await lockRole(tx, roleId, 'exclusive');
    const role = await customRole(tx, ctx, roleId);
    if (!role.active) {
      await tx.role.update({ where: { id: roleId }, data: { active: true, version: { increment: 1 }, updatedById: ctx.principal.userId } });
      await writeAudit(tx, actorOf(ctx), {
        unitId: null,
        module: 'admin',
        entityType: 'Role',
        entityId: roleId,
        action: 'STATUS_CHANGE',
        changes: [{ field: 'active', old: false, new: true }],
      });
    }
    const [updated] = await loadRoles(tx, ctx, roleId);
    if (!updated) throw notFound();
    return detail(updated);
  });
}
