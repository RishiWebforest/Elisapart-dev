// Granting and ending rights (SA-05; foundation plan G-1…G-13, foundation-1b.md G-21, G-22).
// A role assignment gives a profile in a scope; an individual right (permission override) adds or
// removes one permission, optionally for a time. Nothing is deleted: assignments end, rights are
// revoked. Every change writes an audit entry; the database bumps the person's rights version.
import { raisedByDatabase } from '../../db/conflicts';
import { systemScope, withScope, type Tx } from '../../db/scope';
import { writeAudit } from '../../platform/audit/audit.service';
import { berlinDate, berlinDayEnd, berlinDayStart } from '../../platform/dates';
import { AppError } from '../../platform/errors';
import { lockPerson, lockRole } from '../../platform/locks';
import { newId } from '../../platform/ids';
import { CATALOGUE, permissionByKey, PROTECTED_FIELDS } from '../../platform/rights/catalogue';
import type { ModuleKey, PermissionDef, RecordScope } from '../../platform/rights/catalogue/types';
import { authorize, can } from '../../platform/rights/engine/authorize';
import { computeEffectiveGrants } from '../../platform/rights/engine/compute';
import { actorOf, scopeOf } from '../../platform/rights/engine/context';
import { loadGrantInputs } from '../../platform/rights/engine/load';
import type { AuthContext, GrantInfo } from '../../platform/rights/engine/types';
import { assertUserVisible } from '../../platform/rights/visibility';
import { requireStepUp } from '../auth/session.service';
import { currentContext } from '../../platform/context';
import { notify, notifyOnce } from '../../platform/notifications/notify';
import { HR_SETTINGS } from '../../platform/settings/catalogue';
import { getSetting } from '../../platform/settings/settings.service';

export const RIGHTS_MANAGE = 'admin.rights_manage';
export const CROSS_PROPERTY = 'admin.rights_cross_property';

/** Scopes the screens of 1b offer. Unit groups are not used (decision D-10). */
export type GrantScopeType = 'UNIT' | 'ALL_HOTELS' | 'GROUP_WIDE';

export interface ScopeInput {
  scopeType: GrantScopeType;
  /** Required for UNIT. */
  scopeUnitId?: string | null;
}

/** The actor's session, for the passkey or password check before a sensitive grant (A-21). */
export interface StepUp {
  stepUpAt: Date | null;
}

const invalid = (field: string, code: string, message: string) =>
  new AppError('VALIDATION_ERROR', 400, 'Some fields are not valid.', [{ field, code, message }]);
const notFound = () => new AppError('NOT_FOUND', 404, 'This record does not exist.');
const reasonRequired = () =>
  new AppError('REASON_REQUIRED', 422, 'Please give a reason.', [{ field: 'reason', code: 'required', message: 'Required' }]);

const usable = (info: GrantInfo | undefined) => info !== undefined && info.missing.length === 0 && info.scopes.length > 0;

/** Does the actor hold `key` everywhere the scope reaches? */
function holds(ctx: AuthContext, definition: PermissionDef, scope: ScopeInput): boolean {
  if (definition.scopeKind === 'GROUP') return usable(ctx.grants.group.get(definition.key));
  if (scope.scopeType === 'UNIT') return usable(ctx.grants.units.get(scope.scopeUnitId ?? '')?.get(definition.key));
  if (!ctx.grants.groupLevel) return false;
  const units = [...ctx.grants.unitTypes].filter(([, type]) => scope.scopeType === 'GROUP_WIDE' || type === 'HOTEL').map(([id]) => id);
  return units.every((unitId) => usable(ctx.grants.units.get(unitId)?.get(definition.key)));
}

const SENSITIVE_DELEGATION = 'admin.delegation_sensitive_grant';
const crossProperty = (tx: Tx, ctx: AuthContext) => can(tx, ctx, CROSS_PROPERTY, { unitId: null, access: 'write' });
const centralOnly = () =>
  new AppError('CROSS_PROPERTY_CENTRAL_ONLY', 403, 'Only Central grants rights beyond one hotel and central rights.');

/** G-1, G-2: the right to grant in the scope. */
/**
 * Tells the person that their rights changed (slice 2b, G-18 and the dialogs' "the person is notified").
 * Several changes in one request are one message; a new sensitive right is a message of its own, with
 * its end date. Rights a support access gives are told by the access itself.
 */
async function tellRightsChanged(tx: Tx, ctx: AuthContext, userId: string, sensitiveUntil?: Date | null): Promise<void> {
  const request = currentContext()?.requestId ?? ctx.now.toISOString();
  await notify(tx, {
    event: sensitiveUntil !== undefined ? 'account.rights.sensitive-granted' : 'account.rights.changed',
    recordType: 'User',
    recordId: userId,
    unitId: null,
    recipients: { users: [userId] },
    actorUserId: ctx.principal.userId,
    params: {
      actor: ctx.principal.displayName,
      until: sensitiveUntil
        ? berlinDate(new Date(sensitiveUntil.getTime() - 1))
            .split('-')
            .reverse()
            .join('.')
        : null,
    },
    dedupeKey: `${sensitiveUntil !== undefined ? 'sensitive' : 'rights'}:${userId}:${request}`,
  });
}

async function assertScope(tx: Tx, ctx: AuthContext, scope: ScopeInput): Promise<void> {
  if (scope.scopeType === 'UNIT') {
    if (!scope.scopeUnitId) throw invalid('scopeUnitId', 'required', 'Choose a hotel');
    await authorize(tx, ctx, RIGHTS_MANAGE, { unitId: scope.scopeUnitId, access: 'write' });
    return;
  }
  await authorize(tx, ctx, RIGHTS_MANAGE, { unitId: 'ANY', access: 'write' });
  if (!(await crossProperty(tx, ctx))) throw centralOnly();
}

export interface TargetUser {
  id: string;
  kind: string;
  displayName: string;
}

/** P-7: a support account holds roles and rights only through a support access (review 01, F-02). */
const supportOnlyByAccess = () =>
  new AppError('ROLE_NOT_ALLOWED_FOR_ACCOUNT', 422, 'A support account gets its rights only through a support access.');

/** P-8: what a support access gave ends with the access, never on its own. */
const endsWithAccess = () => new AppError('INVALID_STATE', 409, 'This belongs to a support access; end the access instead.');

/** G-5 and visibility: nobody changes their own rights, and only accounts in the actor's area. */
export async function loadTarget(tx: Tx, ctx: AuthContext, userId: string, options: { allowSelf?: boolean } = {}): Promise<TargetUser> {
  if (userId === ctx.principal.userId && !options.allowSelf) {
    throw new AppError('SELF_GRANT_NOT_ALLOWED', 403, 'You cannot change your own rights.');
  }
  await assertUserVisible(tx, ctx, RIGHTS_MANAGE, userId, 'write');
  return tx.user.findUniqueOrThrow({ where: { id: userId }, select: { id: true, kind: true, displayName: true } });
}

/** A day (YYYY-MM-DD) as the instant a grant starts: now when it is today, else that day's start in Berlin. */
export function startOf(day: string | undefined, now: Date, field: string): Date {
  if (!day || day === berlinDate(now)) return now;
  if (day < berlinDate(now)) throw invalid(field, 'past', 'Not in the past');
  return berlinDayStart(day);
}

/** "Valid until <day>" includes that day: the exclusive end is the start of the next one. */
function endOf(day: string | null | undefined, from: Date, field: string): Date | null {
  if (!day) return null;
  const end = berlinDayEnd(day);
  if (end <= from) throw invalid(field, 'before_start', 'After the start');
  return end;
}

const scopeLabel = (scope: ScopeInput) => (scope.scopeType === 'UNIT' ? `UNIT ${scope.scopeUnitId ?? ''}` : scope.scopeType);

// ── Role assignments ───────────────────────────────────────────────────────

export interface AssignRoleInput extends ScopeInput {
  roleId: string;
  /** Days (YYYY-MM-DD). Absent = from now, without an end. */
  validFrom?: string;
  validTo?: string | null;
  reason?: string;
  /** Held "acting" (kommissarisch); shown on SA-22 (decision D-9). */
  acting?: boolean;
}

export interface AssignmentResult {
  id: string;
  roleId: string;
  scopeType: string;
  scopeUnitId: string | null;
  validFrom: Date;
  validTo: Date | null;
  endedAt: Date | null;
}

const assignmentResult = (row: AssignmentResult): AssignmentResult => ({
  id: row.id,
  roleId: row.roleId,
  scopeType: row.scopeType,
  scopeUnitId: row.scopeUnitId,
  validFrom: row.validFrom,
  validTo: row.validTo,
  endedAt: row.endedAt,
});

/**
 * Creates one role assignment inside the caller's transaction, with every granting rule. Used by
 * the rights editor and by account creation (U-8), which has just created the target.
 */
export async function assignRoleTx(
  tx: Tx,
  ctx: AuthContext,
  stepUp: StepUp,
  target: TargetUser,
  id: string,
  input: AssignRoleInput,
  /**
   * `from` and `until` are exact instants (change profile carries them over); else the input's days count.
   * `source`: the assignment comes with a record of another module (review 06, F-01: a department head's
   * profiles), with every granting rule all the same.
   */
  options: { from?: Date; until?: Date | null; source?: { source: 'DEPARTMENT_HEAD'; sourceId: string } } = {},
): Promise<AssignmentResult> {
  // C-4: the person first, also before "was this request sent already?", so the same request sent twice
  // at the same moment finds the first one's row. Then the role (the order of platform/locks.ts), locked
  // shared: a deactivation at the same moment either sees this holder or makes this request find the
  // role inactive.
  await lockPerson(tx, target.id);
  const existing = await tx.roleAssignment.findUnique({ where: { id } });
  if (existing) {
    if (existing.userId !== target.id) throw notFound();
    return assignmentResult(existing);
  }
  if (target.kind === 'SUPPORT') throw supportOnlyByAccess();
  await lockRole(tx, input.roleId, 'shared');
  const role = await tx.role.findUnique({ where: { id: input.roleId }, include: { permissions: { select: { permissionKey: true } } } });
  if (!role) throw invalid('roleId', 'unknown', 'Unknown role');
  if (!role.active) throw new AppError('ROLE_INACTIVE', 409, 'This role is no longer assigned to new people.');
  if (!(role.allowedAccountKinds as string[]).includes(target.kind)) {
    throw new AppError('ROLE_NOT_ALLOWED_FOR_ACCOUNT', 422, 'This role is not meant for this kind of account.');
  }
  const scope: ScopeInput = { scopeType: input.scopeType, scopeUnitId: input.scopeType === 'UNIT' ? input.scopeUnitId : null };
  if (scope.scopeType !== 'UNIT') {
    if (!role.allowsGroupScopes) throw new AppError('GROUP_SCOPE_NOT_ALLOWED', 422, 'Only group roles can cover all hotels.');
    if (!input.reason?.trim()) throw reasonRequired();
  }
  await assertScope(tx, ctx, scope);

  // What the role is worth in this scope: group-level rights count only group-wide.
  const granted = role.permissions
    .map((p) => permissionByKey(p.permissionKey))
    .filter((p): p is PermissionDef => p !== undefined && (p.scopeKind === 'UNIT' || scope.scopeType === 'GROUP_WIDE'));
  if (granted.some((p) => p.centralOnly) && !(await crossProperty(tx, ctx))) throw centralOnly();
  const sensitive = granted.filter((p) => p.sensitive);
  const lacking = sensitive.filter((p) => !holds(ctx, p, scope));
  if (lacking.length > 0) {
    throw new AppError(
      'PERMISSION_DENIED',
      403,
      'You cannot give a role with rights you do not hold yourself.',
      lacking.slice(0, 20).map((p) => ({ field: 'permission', code: p.key, message: 'This right is missing.' })),
    );
  }
  if (sensitive.length > 0) await requireStepUp(tx, stepUp, ctx.now);

  const validFrom = options.from ?? startOf(input.validFrom, ctx.now, 'validFrom');
  const validTo = options.until !== undefined ? options.until : endOf(input.validTo, validFrom, 'validTo');
  // Review 06, F-17 (RE-5): a role with sensitive rights given for a time is a sensitive right for a time:
  // it needs the right to give one, as a single right does (`grantRightTx`).
  const delegation = permissionByKey(SENSITIVE_DELEGATION);
  if (sensitive.length > 0 && validTo && delegation && !holds(ctx, delegation, scope)) {
    throw new AppError('PERMISSION_DENIED', 403, 'You may not give a sensitive right for a time.', [
      { field: 'permission', code: SENSITIVE_DELEGATION, message: 'This right is missing.' },
    ]);
  }
  const duplicate = await tx.roleAssignment.findFirst({
    where: {
      userId: target.id,
      roleId: role.id,
      scopeType: scope.scopeType,
      scopeUnitId: scope.scopeUnitId ?? null,
      AND: [{ OR: [{ validTo: null }, { validTo: { gt: validFrom } }] }, { OR: [{ endedAt: null }, { endedAt: { gt: validFrom } }] }],
    },
    select: { id: true },
  });
  if (duplicate) throw new AppError('INVALID_STATE', 409, 'The person already has this role there.');

  const row = await tx.roleAssignment.create({
    data: {
      id,
      userId: target.id,
      roleId: role.id,
      scopeType: scope.scopeType,
      scopeUnitId: scope.scopeUnitId ?? null,
      validFrom,
      validTo,
      reason: input.reason?.trim() || null,
      assignedById: ctx.principal.userId,
      source: options.source?.source ?? 'MANUAL',
      sourceId: options.source?.sourceId ?? null,
      acting: input.acting ?? false,
    },
  });
  await writeAudit(tx, actorOf(ctx), {
    unitId: scope.scopeUnitId ?? null,
    module: 'admin',
    entityType: 'RoleAssignment',
    entityId: id,
    root: { entityType: 'User', entityId: target.id },
    action: 'CREATE',
    changes: [
      { field: 'role', old: null, new: `${role.key} (${scopeLabel(scope)})` },
      { field: 'validFrom', old: null, new: validFrom.toISOString() },
      ...(validTo ? [{ field: 'validTo', old: null, new: validTo.toISOString() }] : []),
      ...(input.acting ? [{ field: 'acting', old: null, new: true }] : []),
    ],
    reason: input.reason?.trim() || undefined,
  });
  await tellRightsChanged(tx, ctx, target.id);
  return assignmentResult(row);
}

export async function assignRole(
  ctx: AuthContext,
  stepUp: StepUp,
  userId: string,
  assignmentId: string,
  input: AssignRoleInput,
): Promise<AssignmentResult> {
  return withScope(scopeOf(ctx), async (tx) => assignRoleTx(tx, ctx, stepUp, await loadTarget(tx, ctx, userId), assignmentId, input));
}

/** G-9: is this the last active group-wide Super Admin assignment of an account that can sign in? */
/**
 * S-1 (review 01, F-08; decided 20 Nov 2026): the Super Admins who remain. Group-wide, running, with
 * no end date and not ended, on an account that is active (an invited one has never signed in). The
 * database counts the same way (trigger app.keep_last_super_admin and its twin on users).
 */
export function lastingSuperAdmin(now: Date) {
  return {
    scopeType: 'GROUP_WIDE' as const,
    role: { profile: 'SA' as const },
    endedAt: null,
    validTo: null,
    validFrom: { lte: now },
    user: { status: 'ACTIVE' as const },
  };
}

async function isLastSuperAdmin(tx: Tx, assignment: { id: string }, now: Date): Promise<boolean> {
  const lasting = lastingSuperAdmin(now);
  if ((await tx.roleAssignment.count({ where: { id: assignment.id, ...lasting } })) === 0) return false;
  return (await tx.roleAssignment.count({ where: { id: { not: assignment.id }, ...lasting } })) === 0;
}

export const lastSuperAdmin = () => new AppError('LAST_SUPER_ADMIN', 409, 'The last Super Admin cannot be removed.');

/** Two changes at the same moment both pass the check above; the database refuses the second one. */
export function asLastSuperAdmin(error: unknown): never {
  if (raisedByDatabase(error, 'LAST_SUPER_ADMIN')) throw lastSuperAdmin();
  throw error;
}

export async function endAssignmentTx(tx: Tx, ctx: AuthContext, userId: string, assignmentId: string, endAt: Date, reason?: string) {
  const assignment = await tx.roleAssignment.findUnique({ where: { id: assignmentId }, include: { role: { select: { key: true } } } });
  if (!assignment || assignment.userId !== userId) throw notFound();
  // P-8: only what a support access gave is tied to it. Roles from the first-admin command, onboarding
  // or an import are ended like any role (review 02, F-01).
  if (assignment.source === 'SUPPORT_GRANT') throw endsWithAccess();
  await assertScope(tx, ctx, { scopeType: assignment.scopeType as GrantScopeType, scopeUnitId: assignment.scopeUnitId });
  const currentEnd = [assignment.endedAt, assignment.validTo]
    .filter((d): d is Date => d !== null)
    .sort((a, b) => a.getTime() - b.getTime())[0];
  if (currentEnd && currentEnd <= endAt) return assignment;
  // Review 07, F-11 (decision 8): an end on a later day makes a role with sensitive rights a sensitive role for
  // a time, which needs the right to give one (as giving it with an end does, and `grantRightTx`).
  if (endAt > ctx.now) {
    const role = await tx.role.findUniqueOrThrow({
      where: { id: assignment.roleId },
      include: { permissions: { select: { permissionKey: true } } },
    });
    const scope = { scopeType: assignment.scopeType as GrantScopeType, scopeUnitId: assignment.scopeUnitId };
    const sensitive = role.permissions
      .map((p) => permissionByKey(p.permissionKey))
      .some((p) => p !== undefined && p.sensitive && (p.scopeKind === 'UNIT' || scope.scopeType === 'GROUP_WIDE'));
    const delegation = permissionByKey(SENSITIVE_DELEGATION);
    if (sensitive && delegation && !holds(ctx, delegation, scope as ScopeInput)) {
      throw new AppError('PERMISSION_DENIED', 403, 'You may not give a sensitive right for a time.', [
        { field: 'permission', code: SENSITIVE_DELEGATION, message: 'This right is missing.' },
      ]);
    }
  }
  if (await isLastSuperAdmin(tx, assignment, ctx.now)) throw lastSuperAdmin();
  const updated = await tx.roleAssignment.update({
    where: { id: assignmentId },
    data: { endedAt: endAt, endedById: ctx.principal.userId },
    include: { role: { select: { key: true } } },
  });
  await writeAudit(tx, actorOf(ctx), {
    unitId: assignment.scopeUnitId,
    module: 'admin',
    entityType: 'RoleAssignment',
    entityId: assignmentId,
    root: { entityType: 'User', entityId: userId },
    action: 'UPDATE',
    changes: [{ field: 'endedAt', old: assignment.endedAt?.toISOString() ?? null, new: endAt.toISOString() }],
    reason,
  });
  await tellRightsChanged(tx, ctx, userId);
  return updated;
}

/** Ends a role assignment now, or at the end of `endOn` (a day). Ending an ended one changes nothing. */
export async function endRoleAssignment(
  ctx: AuthContext,
  userId: string,
  assignmentId: string,
  input: { endOn?: string; reason?: string } = {},
): Promise<AssignmentResult> {
  return withScope(scopeOf(ctx), async (tx) => {
    await loadTarget(tx, ctx, userId);
    // Lock, then read (review 02, F-06): the same order as deactivating the account and changing the
    // profile, so two of them at once wait for each other instead of ending in a deadlock.
    await lockPerson(tx, userId);
    const endAt = input.endOn ? (endOf(input.endOn, ctx.now, 'endOn') ?? ctx.now) : ctx.now;
    const result = assignmentResult(await endAssignmentTx(tx, ctx, userId, assignmentId, endAt, input.reason?.trim() || undefined));
    // Review 05, decision 5e (F-10): the person's last role in a hotel ended now ends their representations
    // there. A later end is caught by the hourly job.
    if (endAt <= ctx.now) {
      const { endRepresentationsWhereGone } = await import('../hr/representation.service');
      await endRepresentationsWhereGone(tx, userId, ctx.now, actorOf(ctx));
    }
    return result;
  }).catch(asLastSuperAdmin);
}

/**
 * "Change profile" (G-22): the old assignment ends at the chosen date and the new one starts then,
 * in the same scope. Individual rights stay until their own end.
 */
export async function changeProfile(
  ctx: AuthContext,
  stepUp: StepUp,
  userId: string,
  input: { fromAssignmentId: string; roleId: string; effectiveFrom?: string },
): Promise<{ ended: AssignmentResult; started: AssignmentResult }> {
  return withScope(scopeOf(ctx), async (tx) => {
    const target = await loadTarget(tx, ctx, userId);
    // Lock, then read (review 02, F-05): the second of two profile changes at once sees the first.
    await lockPerson(tx, userId);
    const from = await tx.roleAssignment.findUnique({ where: { id: input.fromAssignmentId } });
    if (!from || from.userId !== userId) throw notFound();
    if (from.source === 'SUPPORT_GRANT') throw endsWithAccess();
    if (from.roleId === input.roleId) throw new AppError('INVALID_STATE', 409, 'The person already has this profile.');
    const chosen = startOf(input.effectiveFrom, ctx.now, 'effectiveFrom');
    // G-26 (review 03, F-05): a role that already has an end, set by an earlier profile change or with
    // "ends on", is not changed again. The new role would start beside the one already planned (two
    // profiles from that day on), or run on past the end that was set. The planned role is changed instead.
    if (from.endedAt) {
      throw new AppError('INVALID_STATE', 409, 'This role already has an end. Change the role that follows it, or give a new one.');
    }
    // G-25 (review 01, F-19): a planned role is replaced from its planned day, not from today; the
    // new one keeps the old one's end date and its "acting" label.
    const at = from.validFrom > chosen ? from.validFrom : chosen;
    // "Ended" is also measured against the clock: another change may have ended it a moment ago,
    // later than this request's own time (review 02, F-05).
    const latest = new Date(Math.max(at.getTime(), Date.now()));
    const over = [from.endedAt, from.validTo].some((d) => d !== null && d <= latest);
    if (over) throw new AppError('INVALID_STATE', 409, 'This assignment has already ended.');
    const started = await assignRoleTx(
      tx,
      ctx,
      stepUp,
      target,
      newId(),
      {
        roleId: input.roleId,
        scopeType: from.scopeType as GrantScopeType,
        scopeUnitId: from.scopeUnitId,
        reason: from.reason ?? 'Profile change',
        acting: from.acting,
      },
      { from: at, until: from.validTo },
    );
    const ended = await endAssignmentTx(tx, ctx, userId, from.id, at, 'Profile change');
    return { ended: assignmentResult(ended), started };
  }).catch(asLastSuperAdmin);
}

// ── Individual rights ──────────────────────────────────────────────────────

export interface GrantRightInput extends ScopeInput {
  /** One permission, or every non-sensitive permission of a module. */
  permissionKey?: string;
  module?: ModuleKey;
  effect: 'GRANT' | 'DENY';
  recordScope?: RecordScope;
  validFrom?: string;
  validTo?: string | null;
  reason?: string;
}

export interface OverrideResult {
  id: string;
  permissionKey: string | null;
  module: string | null;
  effect: string;
  scopeType: string;
  scopeUnitId: string | null;
  validFrom: Date;
  validTo: Date | null;
  revokedAt: Date | null;
}

const overrideResult = (row: OverrideResult): OverrideResult => ({
  id: row.id,
  permissionKey: row.permissionKey,
  module: row.module,
  effect: row.effect,
  scopeType: row.scopeType,
  scopeUnitId: row.scopeUnitId,
  validFrom: row.validFrom,
  validTo: row.validTo,
  revokedAt: row.revokedAt,
});

async function grantRightTx(
  tx: Tx,
  ctx: AuthContext,
  stepUp: StepUp,
  target: TargetUser,
  id: string,
  input: GrantRightInput,
  options: { scopeChecked?: boolean } = {},
): Promise<OverrideResult> {
  await lockPerson(tx, target.id);
  const existing = await tx.permissionOverride.findUnique({ where: { id } });
  if (existing) {
    if (existing.userId !== target.id) throw notFound();
    return overrideResult(existing);
  }
  if (target.kind === 'SUPPORT') throw supportOnlyByAccess();
  if ((input.permissionKey === undefined) === (input.module === undefined)) {
    throw invalid('permissionKey', 'one_of', 'Name one right or one module');
  }
  const definitions = input.permissionKey
    ? [permissionByKey(input.permissionKey)].filter((p): p is PermissionDef => p !== undefined)
    : CATALOGUE.filter((p) => p.module === input.module && (input.effect === 'DENY' || !p.sensitive));
  if (definitions.length === 0) throw invalid(input.permissionKey ? 'permissionKey' : 'module', 'unknown', 'Unknown right');

  const scope: ScopeInput = { scopeType: input.scopeType, scopeUnitId: input.scopeType === 'UNIT' ? input.scopeUnitId : null };
  // A group-level right counts only from a group-wide grant; anything else would never take effect.
  if (input.permissionKey && definitions[0]?.scopeKind === 'GROUP' && scope.scopeType !== 'GROUP_WIDE') {
    throw invalid('scopeType', 'group_only', 'This right exists for the whole group only');
  }
  // A module that gives a right on its own screen has checked its own right for the hotel (`grantUnitRightTx`).
  if (!options.scopeChecked) await assertScope(tx, ctx, scope);
  const reason = input.reason?.trim() || null;
  // G-27 (review 01, F-19): an owner or investor gets an additional right only with a reason.
  if (target.kind === 'OWNER_INVESTOR' && input.effect === 'GRANT' && !reason) throw reasonRequired();

  let recordScope: RecordScope | null = null;
  if (input.effect === 'GRANT') {
    recordScope = input.recordScope ?? 'ALL';
    if (input.permissionKey && !definitions[0]?.allowedRecordScopes.includes(recordScope)) {
      throw invalid('recordScope', 'not_allowed', 'This right does not exist with that reach');
    }
    if (definitions.some((p) => p.centralOnly) && !(await crossProperty(tx, ctx))) throw centralOnly();
    const sensitive = definitions.filter((p) => p.sensitive);
    if (sensitive.length > 0) {
      // G-3: time-limited, with a reason, by someone who holds the right, after a fresh identity check.
      if (!reason) throw reasonRequired();
      if (!input.validTo) {
        throw new AppError('END_DATE_REQUIRED', 422, 'A sensitive right needs an end date.', [
          { field: 'validTo', code: 'required', message: 'Required' },
        ]);
      }
      const lacking = sensitive.filter((p) => !holds(ctx, p, scope));
      if (lacking.length > 0) {
        throw new AppError(
          'PERMISSION_DENIED',
          403,
          'You cannot grant a right you do not hold yourself.',
          lacking.map((p) => ({ field: 'permission', code: p.key, message: 'This right is missing.' })),
        );
      }
      // RE-5 (review 05, F-09): a sensitive right for a time is given by who holds the right to give one.
      const delegation = permissionByKey(SENSITIVE_DELEGATION);
      if (delegation && !holds(ctx, delegation, scope)) {
        throw new AppError('PERMISSION_DENIED', 403, 'You may not give a sensitive right for a time.', [
          { field: 'permission', code: SENSITIVE_DELEGATION, message: 'This right is missing.' },
        ]);
      }
      await requireStepUp(tx, stepUp, ctx.now);
    }
  } else if (!reason) {
    throw reasonRequired();
  }

  const validFrom = startOf(input.validFrom, ctx.now, 'validFrom');
  const validTo = endOf(input.validTo, validFrom, 'validTo');
  // The same right, with the same reach, in the same place, twice at the same time (review 01, F-19).
  const duplicate = await tx.permissionOverride.findFirst({
    where: {
      userId: target.id,
      source: 'MANUAL',
      effect: input.effect,
      permissionKey: input.permissionKey ?? null,
      module: input.module ?? null,
      recordScope,
      scopeType: scope.scopeType,
      scopeUnitId: scope.scopeUnitId ?? null,
      AND: [{ OR: [{ validTo: null }, { validTo: { gt: validFrom } }] }, { OR: [{ revokedAt: null }, { revokedAt: { gt: validFrom } }] }],
    },
    select: { id: true },
  });
  if (duplicate) throw new AppError('INVALID_STATE', 409, 'The person already has this right there.');
  const row = await tx.permissionOverride.create({
    data: {
      id,
      userId: target.id,
      permissionKey: input.permissionKey ?? null,
      module: input.permissionKey ? null : (input.module ?? null),
      effect: input.effect,
      recordScope,
      scopeType: scope.scopeType,
      scopeUnitId: scope.scopeUnitId ?? null,
      validFrom,
      validTo,
      reason,
      grantedById: ctx.principal.userId,
      source: 'MANUAL',
    },
  });
  await writeAudit(tx, actorOf(ctx), {
    unitId: scope.scopeUnitId ?? null,
    module: 'admin',
    entityType: 'PermissionOverride',
    entityId: id,
    root: { entityType: 'User', entityId: target.id },
    action: 'CREATE',
    changes: [
      {
        field: input.effect === 'GRANT' ? 'granted' : 'denied',
        old: null,
        new: `${input.permissionKey ?? `${input.module}.*`} (${scopeLabel(scope)})`,
      },
      { field: 'validFrom', old: null, new: validFrom.toISOString() },
      ...(validTo ? [{ field: 'validTo', old: null, new: validTo.toISOString() }] : []),
    ],
    reason: reason ?? undefined,
  });
  // G-18: a new sensitive right is told with its end date; any other change as "your rights changed".
  const sensitiveGrant = input.effect === 'GRANT' && definitions.some((p) => p.sensitive);
  await tellRightsChanged(tx, ctx, target.id, sensitiveGrant ? validTo : undefined);
  return overrideResult(row);
}

/** "Add right": grants or denies one permission (or a module's ordinary permissions) to a person. */
export async function grantRight(
  ctx: AuthContext,
  stepUp: StepUp,
  userId: string,
  overrideId: string,
  input: GrantRightInput,
): Promise<OverrideResult> {
  return withScope(scopeOf(ctx), async (tx) => grantRightTx(tx, ctx, stepUp, await loadTarget(tx, ctx, userId), overrideId, input));
}

async function revokeTx(tx: Tx, ctx: AuthContext, userId: string, override: OverrideResult, reason?: string): Promise<OverrideResult> {
  if ((override.revokedAt && override.revokedAt <= ctx.now) || (override.validTo && override.validTo <= ctx.now)) return override;
  const updated = await tx.permissionOverride.update({
    where: { id: override.id },
    data: { revokedAt: ctx.now, revokedById: ctx.principal.userId, revokeReason: reason ?? null },
  });
  await writeAudit(tx, actorOf(ctx), {
    unitId: override.scopeUnitId,
    module: 'admin',
    entityType: 'PermissionOverride',
    entityId: override.id,
    root: { entityType: 'User', entityId: userId },
    action: 'UPDATE',
    changes: [{ field: 'revoked', old: null, new: override.permissionKey ?? `${override.module}.*` }],
    reason,
  });
  await tellRightsChanged(tx, ctx, userId);
  return overrideResult(updated);
}

/** A right a module may give on its own screen: one hotel, never sensitive or central-only. */
function unitRight(permissionKey: string): PermissionDef {
  const definition = permissionByKey(permissionKey);
  if (!definition || definition.sensitive || definition.centralOnly || definition.scopeKind !== 'UNIT')
    throw new Error(`${permissionKey} cannot be given on a module's own screen`);
  return definition;
}

/**
 * A right a module gives on its own screen, with its own right checked by the caller for the hotel (step 6 part 4,
 * T-46: home office on ADM-18 with `time.settings_unit`): one hotel, from now, through this grant with its rules (never
 * oneself, never a support account, not twice), its history entry and its message. The caller holds no lock of the
 * person's account yet.
 */
export async function grantUnitRightTx(
  tx: Tx,
  ctx: AuthContext,
  userId: string,
  overrideId: string,
  input: { permissionKey: string; unitId: string; reason?: string },
): Promise<OverrideResult> {
  unitRight(input.permissionKey);
  if (userId === ctx.principal.userId) throw new AppError('SELF_GRANT_NOT_ALLOWED', 403, 'You cannot change your own rights.');
  const target = await tx.user.findUniqueOrThrow({ where: { id: userId }, select: { id: true, kind: true, displayName: true } });
  return grantRightTx(
    tx,
    ctx,
    { stepUpAt: null },
    target,
    overrideId,
    { effect: 'GRANT', permissionKey: input.permissionKey, scopeType: 'UNIT', scopeUnitId: input.unitId, reason: input.reason },
    { scopeChecked: true },
  );
}

/** The running and planned hand-given grants of one right in one hotel (`grantUnitRightTx`'s). */
export async function unitRightGrants(tx: Tx, userIds: readonly string[], permissionKey: string, unitId: string, now: Date) {
  return tx.permissionOverride.findMany({
    where: {
      userId: { in: [...userIds] },
      source: 'MANUAL',
      effect: 'GRANT',
      permissionKey,
      scopeType: 'UNIT',
      scopeUnitId: unitId,
      AND: [{ OR: [{ revokedAt: null }, { revokedAt: { gt: now } }] }, { OR: [{ validTo: null }, { validTo: { gt: now } }] }],
    },
    orderBy: { validFrom: 'asc' },
  });
}

/**
 * Takes such a right away now (`grantUnitRightTx`), with a reason: every running or planned hand-given grant of it in
 * the hotel. Returns how many ended.
 */
export async function revokeUnitRightTx(
  tx: Tx,
  ctx: AuthContext,
  userId: string,
  input: { permissionKey: string; unitId: string; reason: string },
): Promise<number> {
  unitRight(input.permissionKey);
  if (userId === ctx.principal.userId) throw new AppError('SELF_GRANT_NOT_ALLOWED', 403, 'You cannot change your own rights.');
  await lockPerson(tx, userId);
  const open = await unitRightGrants(tx, [userId], input.permissionKey, input.unitId, ctx.now);
  for (const override of open) await revokeTx(tx, ctx, userId, overrideResult(override), input.reason);
  return open.length;
}

/** Revokes an individual right now. Rights from other sources (support access) end with their source. */
export async function revokeRight(
  ctx: AuthContext,
  userId: string,
  overrideId: string,
  input: { reason?: string } = {},
): Promise<OverrideResult> {
  return withScope(scopeOf(ctx), async (tx) => {
    await loadTarget(tx, ctx, userId);
    await lockPerson(tx, userId);
    const override = await tx.permissionOverride.findUnique({ where: { id: overrideId } });
    if (!override || override.userId !== userId) throw notFound();
    if (override.source !== 'MANUAL') throw new AppError('INVALID_STATE', 409, 'This right ends with the access it belongs to.');
    await assertScope(tx, ctx, { scopeType: override.scopeType as GrantScopeType, scopeUnitId: override.scopeUnitId });
    return revokeTx(tx, ctx, userId, override, input.reason?.trim() || undefined);
  });
}

/**
 * "Restore default profile" (G-12): every individual right given by hand ends now, time-limited
 * ones included, optionally for one hotel only. Rights from other sources stay.
 */
export async function restoreDefaultProfile(
  ctx: AuthContext,
  userId: string,
  input: { reason: string; scopeUnitId?: string },
): Promise<{ revoked: number }> {
  return withScope(scopeOf(ctx), async (tx) => {
    await loadTarget(tx, ctx, userId);
    const reason = input.reason.trim();
    if (!reason) throw reasonRequired();
    // Lock, then read: a right given at the same moment is either seen here or given after the restore.
    await lockPerson(tx, userId);
    const open = await tx.permissionOverride.findMany({
      where: {
        userId,
        source: 'MANUAL',
        AND: [{ OR: [{ revokedAt: null }, { revokedAt: { gt: ctx.now } }] }, { OR: [{ validTo: null }, { validTo: { gt: ctx.now } }] }],
        ...(input.scopeUnitId ? { scopeType: 'UNIT', scopeUnitId: input.scopeUnitId } : {}),
      },
    });
    const scopes = new Map(open.map((o) => [`${o.scopeType}:${o.scopeUnitId ?? ''}`, o]));
    for (const o of scopes.values()) await assertScope(tx, ctx, { scopeType: o.scopeType as GrantScopeType, scopeUnitId: o.scopeUnitId });
    for (const override of open) await revokeTx(tx, ctx, userId, override, reason);
    return { revoked: open.length };
  });
}

// ── Field visibility ───────────────────────────────────────────────────────

/** What a person's grants are worth, read inside the actor's transaction (their units only). */
export async function targetGrants(tx: Tx, userId: string, now: Date) {
  return computeEffectiveGrants(await loadGrantInputs(tx, userId, now));
}

/** The permissions that reveal a protected field, or NOT_FOUND when nobody can be given it. */
export function revealRule(fieldKey: string): { keys: readonly string[]; recordScope: RecordScope } {
  const field = PROTECTED_FIELDS.find((f) => f.key === fieldKey);
  if (!field || field.reveal.kind !== 'PERMISSIONS') throw notFound();
  return { keys: field.reveal.allOf, recordScope: field.reveal.recordScope ?? 'ALL' };
}

/**
 * "Edit field right" (G-21): Visible gives the person the field's reveal rights in one hotel;
 * Hidden revokes the ones given by hand. A reveal right that is sensitive follows G-3: an end date,
 * a reason and a fresh identity check (decision D-8).
 */
export async function setFieldVisibility(
  ctx: AuthContext,
  stepUp: StepUp,
  userId: string,
  fieldKey: string,
  input: { visible: boolean; unitId: string; validTo?: string | null; reason?: string },
): Promise<{ fieldKey: string; unitId: string; visible: boolean }> {
  const rule = revealRule(fieldKey);
  return withScope(scopeOf(ctx), async (tx) => {
    const target = await loadTarget(tx, ctx, userId);
    if (target.kind === 'SUPPORT') throw supportOnlyByAccess();
    await lockPerson(tx, userId);
    const scope: ScopeInput = { scopeType: 'UNIT', scopeUnitId: input.unitId };
    await assertScope(tx, ctx, scope);
    const held = (await targetGrants(tx, userId, ctx.now)).units.get(input.unitId);
    const reveals = (key: string) => {
      const info = held?.get(key);
      return usable(info) && (key !== rule.keys[0] || info?.scopes.includes(rule.recordScope) === true);
    };

    if (input.visible) {
      for (const key of rule.keys.filter((k) => !reveals(k))) {
        await grantRightTx(tx, ctx, stepUp, target, newId(), {
          permissionKey: key,
          effect: 'GRANT',
          recordScope: key === rule.keys[0] ? rule.recordScope : 'ALL',
          ...scope,
          validTo: input.validTo,
          reason: input.reason,
        });
      }
      return { fieldKey, unitId: input.unitId, visible: true };
    }

    const given = await tx.permissionOverride.findMany({
      where: {
        userId,
        source: 'MANUAL',
        effect: 'GRANT',
        permissionKey: { in: [...rule.keys] },
        scopeType: 'UNIT',
        scopeUnitId: input.unitId,
        AND: [{ OR: [{ revokedAt: null }, { revokedAt: { gt: ctx.now } }] }, { OR: [{ validTo: null }, { validTo: { gt: ctx.now } }] }],
      },
    });
    for (const override of given) await revokeTx(tx, ctx, userId, override, input.reason?.trim() || undefined);
    const after = (await targetGrants(tx, userId, ctx.now)).units.get(input.unitId);
    if (rule.keys.every((key) => usable(after?.get(key)))) {
      throw new AppError('INVALID_STATE', 409, 'The person sees this field through their profile; change the profile to hide it.');
    }
    return { fieldKey, unitId: input.unitId, visible: false };
  });
}

/**
 * RE-5 (review 05 fixes, F-09): `rights.sensitiveGrant.remindHoursBefore` hours before a sensitive right
 * given for a time ends, the holder and who gave it are told, once (`expiry_reminder_sent_at`). Run by the
 * hourly job `hr.tick`.
 */
export async function runSensitiveGrantReminders(now: Date = new Date()): Promise<{ sensitiveReminded: number }> {
  return withScope(systemScope('rights: sensitive grants ending'), async (tx) => {
    const hours = await getSetting(tx, HR_SETTINGS.sensitiveGrantRemindHoursBefore);
    const sensitiveKeys = CATALOGUE.filter((p) => p.sensitive).map((p) => p.key);
    const ending = await tx.permissionOverride.findMany({
      where: {
        effect: 'GRANT',
        permissionKey: { in: sensitiveKeys },
        revokedAt: null,
        expiryReminderSentAt: null,
        validFrom: { lte: now },
        validTo: { gt: now, lte: new Date(now.getTime() + hours * 3_600_000) },
      },
      select: { id: true, userId: true, grantedById: true, permissionKey: true, validTo: true },
    });
    // Review 07, F-11 (decision 8): a role with sensitive rights given for a time, or given an end later, is
    // reminded the same way; the message names the role.
    const sensitiveRoles = await tx.role.findMany({
      where: { permissions: { some: { permissionKey: { in: sensitiveKeys } } } },
      select: { id: true, name: true },
    });
    const soon = new Date(now.getTime() + hours * 3_600_000);
    const roles = await tx.roleAssignment.findMany({
      where: {
        roleId: { in: sensitiveRoles.map((role) => role.id) },
        expiryReminderSentAt: null,
        validFrom: { lte: now },
        OR: [
          { endedAt: null, validTo: { gt: now, lte: soon } },
          { endedAt: { gt: now, lte: soon }, OR: [{ validTo: null }, { validTo: { gt: now } }] },
        ],
      },
      select: { id: true, userId: true, roleId: true, assignedById: true, endedById: true, validTo: true, endedAt: true },
    });
    // Review 08, F-21, and review 09, F-09 (decision 7): the people before the rows they hold (marking a right or a
    // role writes the account row through its trigger), as the rights page does, and all of them lowest id first,
    // since this one transaction marks the rows of several people.
    for (const userId of [...new Set([...ending, ...roles].map((row) => row.userId))].sort()) await lockPerson(tx, userId);
    let sensitiveReminded = 0;
    for (const row of ending) {
      const claimed = await tx.permissionOverride.updateMany({
        where: { id: row.id, expiryReminderSentAt: null },
        data: { expiryReminderSentAt: now },
      });
      if (claimed.count === 0 || !row.validTo) continue;
      const until = berlinDate(new Date(row.validTo.getTime() - 1))
        .split('-')
        .reverse()
        .join('.');
      if (
        await notifyOnce(tx, {
          event: 'account.rights.sensitive-ending',
          recordType: 'User',
          recordId: row.userId,
          unitId: null,
          recipients: { users: [...new Set([row.userId, row.grantedById])] },
          actorUserId: null,
          params: { right: row.permissionKey ?? '', until },
          dedupeKey: `account.rights.sensitive-ending:${row.id}`,
        })
      )
        sensitiveReminded += 1;
    }
    const names = new Map(sensitiveRoles.map((role) => [role.id, role.name as Record<string, string>]));
    for (const row of roles) {
      const claimed = await tx.roleAssignment.updateMany({
        where: { id: row.id, expiryReminderSentAt: null },
        data: { expiryReminderSentAt: now },
      });
      const end = [row.validTo, row.endedAt].filter((d): d is Date => d !== null).sort((a, b) => a.getTime() - b.getTime())[0];
      if (claimed.count === 0 || !end) continue;
      const until = berlinDate(new Date(end.getTime() - 1))
        .split('-')
        .reverse()
        .join('.');
      const name = names.get(row.roleId);
      if (
        await notifyOnce(tx, {
          event: 'account.rights.sensitive-ending',
          recordType: 'User',
          recordId: row.userId,
          unitId: null,
          recipients: { users: [...new Set([row.userId, row.assignedById, ...(row.endedById ? [row.endedById] : [])])] },
          actorUserId: null,
          params: { right: name?.de ?? name?.en ?? '', until },
          dedupeKey: `account.rights.sensitive-ending:role:${row.id}`,
        })
      )
        sensitiveReminded += 1;
    }
    return { sensitiveReminded };
  });
}
