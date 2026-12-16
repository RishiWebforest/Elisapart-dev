// Accounts (SA-04; foundation plan U-1…U-7, foundation-1b.md U-8, U-9). An account can sign in; which
// hotels it belongs to comes from its role assignments only. Accounts are never deleted, only
// deactivated. Nobody, administrators included, ever sees or sets another person's password.
import { isUniqueViolation, raisedByDatabase } from '../../db/conflicts';
import { inOrder, withScope, type Tx } from '../../db/scope';
import type { Prisma } from '../../generated/prisma/client';
import { diffChanges, writeAudit } from '../../platform/audit/audit.service';
import { AppError } from '../../platform/errors';
import { isUuid, likeText, pageRequest, pageWithin, sortOf, sortText } from '../../platform/lists';
import { lockPerson } from '../../platform/locks';
import { enqueue, QUEUES } from '../../platform/jobs';
import { queueSearchIndex } from '../../platform/search/index.service';
import { authorize, can } from '../../platform/rights/engine/authorize';
import { actorOf, scopeOf } from '../../platform/rights/engine/context';
import type { AuthContext } from '../../platform/rights/engine/types';
import { activeAssignment, assertUserVisible, visibleUsersWhere } from '../../platform/rights/visibility';
import { AUTH_SETTINGS } from '../../platform/settings/catalogue';
import { getSetting } from '../../platform/settings/settings.service';
import { writeSecurityEvent, type ClientInfo } from '../auth/events';
import { endSessionsOf, invalidateAccountTokens } from '../auth/tokens.service';
import { assignRoleTx, lastingSuperAdmin, type AssignRoleInput, type StepUp } from './granting.service';

const VIEW = 'admin.users_view';
const MANAGE = 'admin.users_manage';

export const ACCOUNT_KINDS = ['INTERNAL', 'PAYROLL_OFFICE', 'TAX_OFFICE', 'OWNER_INVESTOR', 'SUPPORT'] as const;
export type AccountKind = (typeof ACCOUNT_KINDS)[number];
const EXTERNAL_KINDS: readonly AccountKind[] = ['PAYROLL_OFFICE', 'TAX_OFFICE', 'OWNER_INVESTOR'];
/** Offices that must sign in with a passkey when the setting says so (A-12, OQ-40). */
const OFFICE_KINDS: readonly AccountKind[] = ['PAYROLL_OFFICE', 'TAX_OFFICE'];

const notFound = () => new AppError('NOT_FOUND', 404, 'This record does not exist.');
const invalidState = (message: string) => new AppError('INVALID_STATE', 409, message);
const reasonRequired = () =>
  new AppError('REASON_REQUIRED', 422, 'Please give a reason.', [{ field: 'reason', code: 'required', message: 'Required' }]);
const normaliseEmail = (email: string) => email.trim().toLowerCase();

export type SignInMethod = 'PASSKEY' | 'PASSWORD' | 'INVITATION_OPEN' | 'NONE';
/** TIME_LIMITED = a support account with access running now. */
export type AccountBadge = 'ACTIVE' | 'INVITED' | 'DEACTIVATED' | 'TIME_LIMITED' | 'NO_ACCESS';

export interface AccountRole {
  assignmentId: string;
  roleId: string;
  roleKey: string;
  roleName: Record<string, string>;
  scopeType: string;
  unit: { id: string; shortName: string; type: string } | null;
  validTo: string | null;
}

export interface AccountRow {
  id: string;
  displayName: string;
  firstName: string;
  lastName: string;
  email: string;
  kind: AccountKind;
  organisationName: string | null;
  locale: string;
  status: 'INVITED' | 'ACTIVE' | 'DEACTIVATED';
  badge: AccountBadge;
  signIn: SignInMethod;
  passkeyRequired: boolean;
  roles: AccountRole[];
  lastLoginAt: string | null;
  invitedAt: string | null;
  deactivatedAt: string | null;
  /** Support accounts: when the running access ends. */
  supportUntil: string | null;
  version: number;
}

const accountInclude = (now: Date) =>
  ({
    passwordCredential: { select: { userId: true } },
    passkeys: { where: { revokedAt: null }, select: { id: true }, take: 1 },
    roleAssignments: {
      where: activeAssignment(now),
      include: {
        role: { select: { id: true, key: true, name: true } },
        scopeUnit: { select: { id: true, shortName: true, type: true, sortOrder: true } },
      },
      orderBy: { createdAt: 'asc' },
    },
    supportGrants: {
      where: { startsAt: { lte: now }, endsAt: { gt: now }, OR: [{ endedAt: null }, { endedAt: { gt: now } }] },
      select: { endsAt: true },
      orderBy: { endsAt: 'desc' },
      take: 1,
    },
  }) satisfies Prisma.UserInclude;

type AccountRecord = Awaited<ReturnType<typeof loadAccount>>;

async function loadAccount(tx: Tx, id: string, now: Date) {
  const user = await tx.user.findFirst({ where: { id, kind: { not: 'SYSTEM' } }, include: accountInclude(now) });
  if (!user) throw notFound();
  return user;
}

const iso = (value: Date | null) => value?.toISOString() ?? null;

function toRow(user: AccountRecord): AccountRow {
  const support = user.supportGrants[0];
  const signIn: SignInMethod =
    user.passkeys.length > 0 ? 'PASSKEY' : user.passwordCredential ? 'PASSWORD' : user.status === 'INVITED' ? 'INVITATION_OPEN' : 'NONE';
  const badge: AccountBadge =
    user.status === 'DEACTIVATED'
      ? 'DEACTIVATED'
      : user.kind === 'SUPPORT'
        ? support
          ? 'TIME_LIMITED'
          : user.status === 'INVITED'
            ? 'INVITED'
            : 'NO_ACCESS'
        : user.status;
  return {
    id: user.id,
    displayName: user.displayName,
    firstName: user.firstName,
    lastName: user.lastName,
    email: user.email,
    kind: user.kind as AccountKind,
    organisationName: user.organisationName,
    locale: user.locale,
    status: user.status,
    badge,
    signIn,
    passkeyRequired: user.passkeyRequired,
    roles: user.roleAssignments.map((a) => ({
      assignmentId: a.id,
      roleId: a.role.id,
      roleKey: a.role.key,
      roleName: a.role.name as Record<string, string>,
      scopeType: a.scopeType,
      unit: a.scopeUnit ? { id: a.scopeUnit.id, shortName: a.scopeUnit.shortName, type: a.scopeUnit.type } : null,
      validTo: iso([a.endedAt, a.validTo].filter((d): d is Date => d !== null).sort((x, y) => x.getTime() - y.getTime())[0] ?? null),
    })),
    lastLoginAt: iso(user.lastLoginAt),
    invitedAt: iso(user.invitedAt),
    deactivatedAt: iso(user.deactivatedAt),
    supportUntil: iso(support?.endsAt ?? null),
    version: user.version,
  };
}

export type AccountFilter = 'ALL' | 'EXTERNAL' | 'DEACTIVATED' | 'SUPPORT';

export interface AccountQuery {
  filter?: AccountFilter;
  roleId?: string;
  unitId?: string;
  q?: string;
  /** LS-1: one of `ACCOUNT_SORTS`, `-` in front for descending. */
  sort?: string | null;
  page?: number;
  limit?: number;
}

/** LS-1: what the list can be sorted by. */
export const ACCOUNT_SORTS = ['name', 'status', 'lastSignIn'] as const;
export type AccountSort = (typeof ACCOUNT_SORTS)[number];

export interface AccountList {
  accounts: AccountRow[];
  pagination: { page: number; limit: number; total: number };
  /** The order the rows are in, as it stands in an address (LS-1). */
  sort: string;
  /** For the subtitle: every account the person may see, and the units in their area. */
  totals: { accounts: number; hotels: number; central: boolean };
  roles: {
    id: string;
    key: string;
    name: Record<string, string>;
    kind: string;
    active: boolean;
    allowedAccountKinds: string[];
    allowsGroupScopes: boolean;
  }[];
  units: { id: string; code: string; name: string; shortName: string; type: string }[];
  may: { create: boolean; allHotels: boolean };
}

/** SA-04: the accounts the person may see, filtered and paged. */
export async function listAccounts(ctx: AuthContext, query: AccountQuery = {}): Promise<AccountList> {
  return withScope(scopeOf(ctx), async (tx) => {
    await authorize(tx, ctx, VIEW, { unitId: 'ANY', access: 'read' });
    const asked = pageRequest(query);
    const { limit } = asked;
    const sort = sortOf(query.sort, ACCOUNT_SORTS, { key: 'name', desc: false });
    const way = sort.desc ? ('desc' as const) : ('asc' as const);
    const byName = [{ lastName: way }, { firstName: way }];
    // An id that is not one names no role and no hotel: the filter then finds nobody (LS-2).
    const nobody = { id: { in: [] as string[] } };
    const visible = { kind: { not: 'SYSTEM' as const }, ...visibleUsersWhere(ctx, VIEW, ctx.now) };
    const active = activeAssignment(ctx.now);

    const conditions: Record<string, unknown>[] = [visible];
    const filter = query.filter ?? 'ALL';
    if (filter === 'EXTERNAL') conditions.push({ kind: { in: [...EXTERNAL_KINDS] } });
    if (filter === 'SUPPORT') conditions.push({ kind: 'SUPPORT' });
    if (filter === 'DEACTIVATED') conditions.push({ OR: [{ status: 'DEACTIVATED' }, { scheduledDeactivationOn: { not: null } }] });
    if (query.roleId) conditions.push(isUuid(query.roleId) ? { roleAssignments: { some: { ...active, roleId: query.roleId } } } : nobody);
    if (query.unitId && !isUuid(query.unitId)) conditions.push(nobody);
    else if (query.unitId) {
      const type = ctx.grants.unitTypes.get(query.unitId);
      conditions.push({
        roleAssignments: {
          some: {
            ...active,
            OR: [
              { scopeType: 'UNIT', scopeUnitId: query.unitId },
              { scopeType: 'GROUP_WIDE' },
              ...(type === 'HOTEL' ? [{ scopeType: 'ALL_HOTELS' }] : []),
            ],
          },
        },
      });
    }
    // The signs % and _ are searched for as they stand (review 03, F-12).
    const q = likeText(query.q?.trim() ?? '');
    if (q)
      conditions.push({ OR: [{ displayName: { contains: q, mode: 'insensitive' } }, { email: { contains: q, mode: 'insensitive' } }] });

    const where = { AND: conditions };
    const total = await tx.user.count({ where });
    const page = pageWithin(asked.page, limit, total);
    const [all, users, roles, units, create, allHotels] = await inOrder([
      () => tx.user.count({ where: visible }),
      () =>
        tx.user.findMany({
          where,
          include: accountInclude(ctx.now),
          orderBy: [
            ...(sort.key === 'status'
              ? [{ status: way }, ...byName]
              : sort.key === 'lastSignIn'
                ? [{ lastLoginAt: { sort: way, nulls: 'last' as const } }, ...byName]
                : byName),
            { id: way },
          ],
          skip: (page - 1) * limit,
          take: limit,
        }),
      () =>
        tx.role.findMany({
          select: { id: true, key: true, name: true, kind: true, active: true, allowedAccountKinds: true, allowsGroupScopes: true },
          orderBy: [{ kind: 'asc' }, { createdAt: 'asc' }, { key: 'asc' }],
        }),
      () =>
        tx.unit.findMany({
          select: { id: true, code: true, name: true, shortName: true, type: true },
          orderBy: [{ sortOrder: 'asc' }, { code: 'asc' }],
        }),
      () => can(tx, ctx, MANAGE, { unitId: 'ANY', access: 'write' }),
      () => can(tx, ctx, 'admin.rights_cross_property', { unitId: null, access: 'write' }),
    ]);
    return {
      accounts: users.map(toRow),
      pagination: { page, limit, total },
      sort: sortText(sort),
      totals: { accounts: all, hotels: units.filter((u) => u.type === 'HOTEL').length, central: units.some((u) => u.type === 'CENTRAL') },
      roles: roles.map((r) => ({ ...r, name: r.name as Record<string, string>, allowedAccountKinds: r.allowedAccountKinds as string[] })),
      units,
      may: { create, allHotels },
    };
  });
}

/** One account, for the rights editor's header and the account actions. */
export async function getAccount(ctx: AuthContext, userId: string): Promise<AccountRow> {
  return withScope(scopeOf(ctx), async (tx) => {
    await assertUserVisible(tx, ctx, VIEW, userId, 'read');
    return toRow(await loadAccount(tx, userId, ctx.now));
  });
}

export interface CreateAccountInput {
  kind: AccountKind;
  email: string;
  firstName: string;
  lastName: string;
  organisationName?: string | null;
  locale?: string;
  /** First role assignments, made in the same transaction (U-8): all or nothing. */
  assignments?: (AssignRoleInput & { id: string })[];
}

/**
 * Creates an invited account with its first roles and queues the invitation (U-1…U-3, U-8, U-9).
 * The id comes from the client: sending the same request again returns the same account.
 */
export async function createAccount(ctx: AuthContext, stepUp: StepUp, id: string, input: CreateAccountInput): Promise<AccountRow> {
  return withScope(scopeOf(ctx), async (tx) => {
    await authorize(tx, ctx, MANAGE, { unitId: 'ANY', access: 'write' });
    // Review 05, F-39: a lock on the address before "is this id there?", so the second of two identical
    // requests finds the account of the first instead of its address.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`accounts:create:${input.email.trim().toLowerCase()}`}))`;
    const existing = await tx.user.findUnique({ where: { id }, select: { id: true, invitedById: true } });
    if (existing) {
      // G-28 (review 01, F-19): the person who made an account that holds nothing yet gets it back on
      // a repeated request, although such an account is otherwise visible at group level only.
      const stillEmpty =
        existing.invitedById === ctx.principal.userId &&
        // Never held anything at all: an account that once had a role elsewhere is not handed to
        // whoever sent its invitation last (review 02, F-09).
        (await tx.roleAssignment.count({ where: { userId: id } })) === 0 &&
        (await tx.permissionOverride.count({ where: { userId: id } })) === 0;
      if (!stillEmpty) await assertUserVisible(tx, ctx, VIEW, id, 'read');
      return toRow(await loadAccount(tx, id, ctx.now));
    }
    const email = normaliseEmail(input.email);
    if (await tx.user.findUnique({ where: { email }, select: { id: true } })) {
      throw new AppError('EMAIL_TAKEN', 409, 'An account with this e-mail address already exists.', [
        { field: 'email', code: 'taken', message: 'Already in use' },
      ]);
    }
    const assignments = input.assignments ?? [];
    if (OFFICE_KINDS.includes(input.kind) && assignments.length === 0) {
      throw new AppError('VALIDATION_ERROR', 400, 'Some fields are not valid.', [
        { field: 'assignments', code: 'required', message: 'Choose at least one unit' },
      ]);
    }
    const firstName = input.firstName.trim();
    const lastName = input.lastName.trim();
    const displayName = `${firstName} ${lastName}`.trim();
    const passkeyRequired = OFFICE_KINDS.includes(input.kind) && (await getSetting(tx, AUTH_SETTINGS.externalPasskeyRequired));
    await tx.user.create({
      data: {
        id,
        kind: input.kind,
        email,
        firstName,
        lastName,
        displayName,
        organisationName: input.organisationName?.trim() || null,
        locale: input.locale ?? 'de',
        status: 'INVITED',
        passkeyRequired,
        invitedAt: ctx.now,
        invitedById: ctx.principal.userId,
      },
    });
    await writeAudit(tx, actorOf(ctx), {
      unitId: null,
      module: 'admin',
      entityType: 'User',
      entityId: id,
      action: 'CREATE',
      changes: [
        { field: 'kind', old: null, new: input.kind },
        { field: 'email', old: null, new: email },
        { field: 'name', old: null, new: displayName },
      ],
    });
    for (const assignment of assignments) {
      await assignRoleTx(tx, ctx, stepUp, { id, kind: input.kind, displayName }, assignment.id, assignment);
    }
    await enqueue(tx, QUEUES.mailSend, { kind: 'INVITATION', userId: id });
    return toRow(await loadAccount(tx, id, ctx.now));
  }).catch(async (error: unknown) => {
    // C-3 (review 01, F-13): the same request, or the same address, at the same moment. The unique
    // index let one through; this one answers what its own check would have said a moment later.
    if (!isUniqueViolation(error)) throw error;
    return withScope(scopeOf(ctx), async (tx) => {
      if (await tx.user.findUnique({ where: { id }, select: { id: true } })) {
        await assertUserVisible(tx, ctx, VIEW, id, 'read');
        return toRow(await loadAccount(tx, id, ctx.now));
      }
      throw new AppError('EMAIL_TAKEN', 409, 'An account with this e-mail address already exists.', [
        { field: 'email', code: 'taken', message: 'Already in use' },
      ]);
    });
  });
}

export interface UpdateAccountInput {
  version: number;
  firstName?: string;
  lastName?: string;
  email?: string;
  organisationName?: string | null;
  locale?: string;
}

/** Corrects a name, address or language. The kind of an account never changes. */
export async function updateAccount(ctx: AuthContext, userId: string, input: UpdateAccountInput): Promise<AccountRow> {
  return withScope(scopeOf(ctx), async (tx) => {
    await assertUserVisible(tx, ctx, MANAGE, userId, 'write');
    // Lock, then read (platform/locks.ts): two changes to one account see each other.
    await lockPerson(tx, userId);
    const user = await loadAccount(tx, userId, ctx.now);
    if (user.version !== input.version) {
      throw new AppError('VERSION_CONFLICT', 409, 'Someone else changed this account in the meantime. Please reload.');
    }
    const email = input.email === undefined ? user.email : normaliseEmail(input.email);
    if (email !== user.email && (await tx.user.findFirst({ where: { email, id: { not: userId } }, select: { id: true } }))) {
      throw new AppError('EMAIL_TAKEN', 409, 'An account with this e-mail address already exists.', [
        { field: 'email', code: 'taken', message: 'Already in use' },
      ]);
    }
    const before = {
      firstName: user.firstName,
      lastName: user.lastName,
      email: user.email,
      organisationName: user.organisationName,
      locale: user.locale,
    };
    const after = {
      firstName: input.firstName?.trim() ?? user.firstName,
      lastName: input.lastName?.trim() ?? user.lastName,
      email,
      organisationName: input.organisationName === undefined ? user.organisationName : input.organisationName?.trim() || null,
      locale: input.locale ?? user.locale,
    };
    const changes = diffChanges(before, after);
    if (changes.length === 0) return toRow(user);
    // C-1 (review 01, F-13): written only if the version is still the one the edit started from.
    const saved = await tx.user.updateMany({
      where: { id: userId, version: input.version },
      data: { ...after, displayName: `${after.firstName} ${after.lastName}`.trim(), version: { increment: 1 } },
    });
    if (saved.count !== 1) throw new AppError('VERSION_CONFLICT', 409, 'Someone else changed this account in the meantime. Please reload.');
    await writeAudit(tx, actorOf(ctx), { unitId: null, module: 'admin', entityType: 'User', entityId: userId, action: 'UPDATE', changes });
    // SE-11 (review 04, F-24): a task is found by the name of who it is given to. With a new name, the
    // person's tasks are written to the search again; otherwise they stayed findable by the old name only.
    if (after.firstName !== before.firstName || after.lastName !== before.lastName) {
      const tasks = await tx.task.findMany({ where: { assigneeUserId: userId }, select: { id: true } });
      for (const task of tasks) await queueSearchIndex(tx, 'Task', task.id);
    }
    if (after.email !== before.email) {
      // T-1 (review 01, F-05): links sent to the old address stop working. An invited person gets a
      // new invitation at the corrected address, which is why the address was corrected.
      await invalidateAccountTokens(tx, userId, ctx.now);
      if (user.status === 'INVITED') await enqueue(tx, QUEUES.mailSend, { kind: 'INVITATION', userId });
    }
    return toRow(await loadAccount(tx, userId, ctx.now));
  }).catch((error: unknown) => {
    // Two accounts corrected to the same address at the same moment (review 02, F-06).
    if (!isUniqueViolation(error)) throw error;
    throw new AppError('EMAIL_TAKEN', 409, 'An account with this e-mail address already exists.', [
      { field: 'email', code: 'taken', message: 'Already in use' },
    ]);
  });
}

/**
 * Deactivates an account at once (U-4): every session ends in the same transaction and open links
 * stop working. The last Super Admin who can sign in can't be deactivated (G-9), nor one's own account.
 */
export async function deactivateAccount(
  ctx: AuthContext,
  userId: string,
  input: { reason: string },
  client?: ClientInfo,
): Promise<AccountRow> {
  return withScope(scopeOf(ctx), async (tx) => {
    await assertUserVisible(tx, ctx, MANAGE, userId, 'write');
    // Lock, then read (platform/locks.ts): two changes to one account see each other. Review 08, F-21: with the people
    // of the person's representations, lowest id first since review 09 (`lockPersonAndSubstitutes`).
    const { lockPersonAndSubstitutes } = await import('../hr/representation.service');
    await lockPersonAndSubstitutes(tx, userId);
    const reason = input.reason.trim();
    if (!reason) throw reasonRequired();
    // Review 05 fixes (the open point of 25 Nov): the refusal names its reason, so the screen says it plainly.
    if (userId === ctx.principal.userId)
      throw new AppError('INVALID_STATE', 409, 'You cannot deactivate your own account.', [
        { field: 'userId', code: 'own_account', message: 'Your own account' },
      ]);
    const user = await loadAccount(tx, userId, ctx.now);
    if (user.status === 'DEACTIVATED') throw invalidState('This account is already deactivated.');

    // S-1: the last Super Admin who remains keeps the account (the database holds the same rule).
    const lasting = lastingSuperAdmin(ctx.now);
    if ((await tx.roleAssignment.count({ where: { ...lasting, userId } })) > 0) {
      const others = await tx.roleAssignment.count({ where: { ...lasting, userId: { not: userId } } });
      if (others === 0) throw new AppError('LAST_SUPER_ADMIN', 409, 'The last Super Admin cannot be deactivated.');
    }
    await tx.user.update({
      where: { id: userId },
      data: {
        status: 'DEACTIVATED',
        deactivatedAt: ctx.now,
        deactivatedById: ctx.principal.userId,
        deactivationReason:
          user.kind === 'SUPPORT'
            ? 'SUPPORT_ENDED'
            : EXTERNAL_KINDS.includes(user.kind as AccountKind)
              ? 'EXTERNAL_ENDED'
              : 'IMMEDIATE_BY_ADMIN',
        rightsVersion: { increment: 1 },
        version: { increment: 1 },
      },
    });
    await tx.accountToken.updateMany({ where: { userId, usedAt: null }, data: { usedAt: ctx.now } });
    const ended = await endSessionsOf(tx, userId, 'ACCOUNT_DEACTIVATED', { endedById: ctx.principal.userId, client, now: ctx.now });
    // Review 05, decision 5e (F-10, rule X-21): a representation for or by this person ends as it does on
    // the Offboarding tab, with its summary and the substitute's rights renewed.
    const { endRepresentationsWhereGone } = await import('../hr/representation.service');
    await endRepresentationsWhereGone(tx, userId, ctx.now, actorOf(ctx));
    await writeSecurityEvent(tx, { type: 'ACCOUNT_DEACTIVATED', userId, client, at: ctx.now, detail: { by: ctx.principal.userId } });
    await writeAudit(tx, actorOf(ctx), {
      unitId: null,
      module: 'admin',
      entityType: 'User',
      entityId: userId,
      action: 'STATUS_CHANGE',
      changes: [
        { field: 'status', old: user.status, new: 'DEACTIVATED' },
        { field: 'sessionsEnded', old: null, new: ended },
      ],
      reason,
    });
    return toRow(await loadAccount(tx, userId, ctx.now));
  }).catch((error: unknown) => {
    if (raisedByDatabase(error, 'LAST_SUPER_ADMIN'))
      throw new AppError('LAST_SUPER_ADMIN', 409, 'The last Super Admin cannot be deactivated.');
    throw error;
  });
}

/** Reactivates an account (U-4): Active again if it can sign in, otherwise invited again with a new link. */
export async function reactivateAccount(
  ctx: AuthContext,
  userId: string,
  input: { reason: string },
  client?: ClientInfo,
): Promise<AccountRow> {
  return withScope(scopeOf(ctx), async (tx) => {
    await assertUserVisible(tx, ctx, MANAGE, userId, 'write');
    // Lock, then read (platform/locks.ts): two changes to one account see each other.
    await lockPerson(tx, userId);
    const reason = input.reason.trim();
    if (!reason) throw reasonRequired();
    const user = await loadAccount(tx, userId, ctx.now);
    if (user.status !== 'DEACTIVATED') throw invalidState('This account is not deactivated.');
    const canSignIn = user.passkeys.length > 0 || user.passwordCredential !== null;
    const status = canSignIn ? 'ACTIVE' : 'INVITED';
    await tx.user.update({
      where: { id: userId },
      data: {
        status,
        deactivatedAt: null,
        deactivatedById: null,
        deactivationReason: null,
        ...(canSignIn ? {} : { invitedAt: ctx.now, invitedById: ctx.principal.userId }),
        rightsVersion: { increment: 1 },
        version: { increment: 1 },
      },
    });
    if (!canSignIn) await enqueue(tx, QUEUES.mailSend, { kind: 'INVITATION', userId });
    await writeSecurityEvent(tx, { type: 'ACCOUNT_REACTIVATED', userId, client, at: ctx.now, detail: { by: ctx.principal.userId } });
    await writeAudit(tx, actorOf(ctx), {
      unitId: null,
      module: 'admin',
      entityType: 'User',
      entityId: userId,
      action: 'STATUS_CHANGE',
      changes: [{ field: 'status', old: 'DEACTIVATED', new: status }],
      reason,
    });
    return toRow(await loadAccount(tx, userId, ctx.now));
  });
}

/** Sends the invitation again; the earlier link stops working when the new one is made (U-5, A-13). */
export async function resendInvitation(ctx: AuthContext, userId: string): Promise<void> {
  await withScope(scopeOf(ctx), async (tx) => {
    await assertUserVisible(tx, ctx, MANAGE, userId, 'write');
    // Lock, then read (platform/locks.ts): two changes to one account see each other.
    await lockPerson(tx, userId);
    const user = await loadAccount(tx, userId, ctx.now);
    if (user.status !== 'INVITED') throw invalidState('Only an invited account can be invited again.');
    const cooldownSeconds = await getSetting(tx, AUTH_SETTINGS.tokenResendCooldownSeconds);
    const wait = user.invitedAt ? Math.ceil((user.invitedAt.getTime() + cooldownSeconds * 1000 - ctx.now.getTime()) / 1000) : 0;
    if (wait > 0) {
      throw new AppError('RESEND_TOO_SOON', 429, 'An invitation was just sent. Please wait a moment.', [
        { field: 'retryAfter', code: String(wait), message: 'Seconds until the next request' },
      ]);
    }
    await tx.user.update({ where: { id: userId }, data: { invitedAt: ctx.now, invitedById: ctx.principal.userId } });
    await enqueue(tx, QUEUES.mailSend, { kind: 'INVITATION', userId });
    await writeAudit(tx, actorOf(ctx), {
      unitId: null,
      module: 'admin',
      entityType: 'User',
      entityId: userId,
      action: 'SEND',
      changes: [{ field: 'invitation', old: null, new: 'sent again' }],
    });
  });
}

/** Sends the person a link to set a new password. The admin never sees or sets the password (A-18). */
export async function sendPasswordResetLink(ctx: AuthContext, userId: string, client?: ClientInfo): Promise<void> {
  await withScope(scopeOf(ctx), async (tx) => {
    await assertUserVisible(tx, ctx, MANAGE, userId, 'write');
    // Lock, then read (platform/locks.ts): two changes to one account see each other.
    await lockPerson(tx, userId);
    const user = await loadAccount(tx, userId, ctx.now);
    if (user.status !== 'ACTIVE') throw invalidState('Only an active account can get a reset link.');
    await enqueue(tx, QUEUES.mailSend, { kind: 'PASSWORD_RESET', userId, requestedIp: client?.ip ?? null });
    await writeSecurityEvent(tx, {
      type: 'PASSWORD_RESET_REQUESTED',
      userId,
      client,
      at: ctx.now,
      detail: { byAdmin: ctx.principal.userId },
    });
    await writeAudit(tx, actorOf(ctx), {
      unitId: null,
      module: 'admin',
      entityType: 'User',
      entityId: userId,
      action: 'SEND',
      changes: [{ field: 'passwordReset', old: null, new: 'link sent' }],
    });
  });
}
