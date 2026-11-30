// Support access (SA-25; PLAT-60; foundation plan P-1…P-5, foundation-1b.md P-6, decision D-11).
// A support account can sign in only while a grant runs. A grant is for one hotel and a fixed time:
// it gives the support profile there plus the read rights of the areas ticked. HR and payroll data
// are left out unless each sensitive right is named and confirmed a second time.
import { systemScope, withScope, type Tx } from '../../db/scope';
import { SYSTEM_ACTOR } from '../../platform/actor';
import { writeAudit } from '../../platform/audit/audit.service';
import { berlinDate, berlinTime } from '../../platform/dates';
import { notify } from '../../platform/notifications/notify';
import { AppError } from '../../platform/errors';
import { sameIdAgain } from '../../platform/same-id';
import { decodeCursor, encodeCursor } from '../../platform/lists';
import { lockPerson } from '../../platform/locks';
import { newId } from '../../platform/ids';
import { CATALOGUE, levelOf, permissionByKey } from '../../platform/rights/catalogue';
import type { PermissionDef, RecordScope } from '../../platform/rights/catalogue/types';
import { authorize } from '../../platform/rights/engine/authorize';
import { actorOf, scopeOf } from '../../platform/rights/engine/context';
import type { AuthContext } from '../../platform/rights/engine/types';
import { ADMIN_SETTINGS } from '../../platform/settings/catalogue';
import { getSetting } from '../../platform/settings/settings.service';
import { writeSecurityEvent, type ClientInfo } from '../auth/events';
import { requireStepUp } from '../auth/session.service';
import { endSessionsOf } from '../auth/tokens.service';
import { MODULE_ROWS } from '../units/module-rows';
import type { StepUp } from './granting.service';

export const SUPPORT_MANAGE = 'admin.support_access_manage';
/** The area that holds the sensitive rights ("HR and payroll data"). */
export const SENSITIVE_AREA = 'hr-payroll-data';

export interface SupportArea {
  /** A module row key (`roster-time`), or SENSITIVE_AREA. */
  key: string;
  /** Read rights the area gives without a second confirmation. */
  permissionKeys: string[];
  /** Sensitive read rights: each one is ticked and confirmed separately. */
  sensitiveKeys: string[];
}

/** A right support can be given: read level, in one hotel, about all records (not "my own"). */
const grantable = (p: PermissionDef) => levelOf(p.key) === 'READ' && p.scopeKind === 'UNIT' && !p.centralOnly && !p.key.endsWith('_own');

/** The areas the grant dialog offers: one per module row, then HR and payroll data. */
export function supportAreas(): SupportArea[] {
  const areas: SupportArea[] = [];
  for (const row of MODULE_ROWS) {
    const keys = CATALOGUE.filter((p) => row.modules.includes(p.module) && grantable(p) && !p.sensitive).map((p) => p.key);
    if (keys.length > 0) areas.push({ key: row.key, permissionKeys: keys, sensitiveKeys: [] });
  }
  const personal = CATALOGUE.filter((p) => (p.module === 'hr' || p.module === 'payroll') && grantable(p));
  areas.push({
    key: SENSITIVE_AREA,
    permissionKeys: personal.filter((p) => !p.sensitive).map((p) => p.key),
    sensitiveKeys: personal.filter((p) => p.sensitive).map((p) => p.key),
  });
  return areas;
}

export type SupportGrantState = 'PLANNED' | 'ACTIVE' | 'EXPIRED' | 'ENDED';

export interface SupportGrantView {
  id: string;
  supportUser: { id: string; displayName: string };
  unit: { id: string; name: string; shortName: string } | null;
  /** Area keys whose read rights the grant gave. */
  areas: string[];
  sensitiveKeys: string[];
  reason: string;
  grantedBy: string;
  startsAt: string;
  endsAt: string;
  /** Set when it was ended before its time, or closed at its end. */
  endedAt: string | null;
  endedBy: string | null;
  state: SupportGrantState;
}

export interface SupportAccessView {
  /** Every running and planned access, and the newest part of the history (ended, expired). */
  grants: SupportGrantView[];
  /** LS-3: set when the history goes on; `supportHistory` reads from it. */
  nextCursor: string | null;
  accounts: { id: string; displayName: string; status: string }[];
  units: { id: string; name: string; shortName: string; type: string }[];
  areas: SupportArea[];
  maxHours: number;
}

const invalid = (field: string, code: string, message: string) =>
  new AppError('VALIDATION_ERROR', 400, 'Some fields are not valid.', [{ field, code, message }]);
const notFound = () => new AppError('NOT_FOUND', 404, 'This record does not exist.');

const grantInclude = {
  supportUser: { select: { id: true, displayName: true } },
  grantedBy: { select: { displayName: true } },
  endedBy: { select: { displayName: true } },
  scopeUnit: { select: { id: true, name: true, shortName: true } },
} as const;

type GrantRow = {
  id: string;
  supportUser: { id: string; displayName: string };
  grantedBy: { displayName: string };
  endedBy: { displayName: string } | null;
  scopeUnit: { id: string; name: string; shortName: string } | null;
  includedSensitiveKeys: string[];
  reason: string;
  startsAt: Date;
  endsAt: Date;
  endedAt: Date | null;
};

function stateOf(grant: { startsAt: Date; endsAt: Date; endedAt: Date | null }, now: Date): SupportGrantState {
  if (grant.endedAt && grant.endedAt < grant.endsAt) return 'ENDED';
  if (grant.endsAt <= now) return 'EXPIRED';
  return grant.startsAt > now ? 'PLANNED' : 'ACTIVE';
}

/** "15.03.2027 09:30" in Berlin time, the same in every language. */
const moment = (at: Date) => `${berlinDate(at).split('-').reverse().join('.')} ${berlinTime(at)}`;

/** Tells the support account about its access (slice 2b; SA-25 "the person is notified"). */
async function tellSupport(
  tx: Tx,
  event: 'account.support.started' | 'account.support.ended',
  grant: { id: string; supportUserId: string; scopeUnitId: string | null; startsAt: Date; endsAt: Date },
  actor: { userId: string; name: string } | null,
): Promise<void> {
  const unit = grant.scopeUnitId ? await tx.unit.findUnique({ where: { id: grant.scopeUnitId }, select: { shortName: true } }) : null;
  await notify(tx, {
    event,
    recordType: 'User',
    recordId: grant.supportUserId,
    unitId: null,
    recipients: { users: [grant.supportUserId] },
    actorUserId: actor?.userId ?? null,
    params: { unit: unit?.shortName ?? '', from: moment(grant.startsAt), until: moment(grant.endsAt), actor: actor?.name ?? null },
    dedupeKey: `${event}:${grant.id}`,
  });
}

async function toViews(tx: Tx, rows: GrantRow[], now: Date): Promise<SupportGrantView[]> {
  const overrides = await tx.permissionOverride.findMany({
    where: { source: 'SUPPORT_GRANT', sourceId: { in: rows.map((r) => r.id) }, permissionKey: { not: null } },
    select: { sourceId: true, permissionKey: true },
  });
  const keysOf = new Map<string, Set<string>>();
  for (const o of overrides) {
    if (!o.sourceId || !o.permissionKey) continue;
    keysOf.set(o.sourceId, (keysOf.get(o.sourceId) ?? new Set()).add(o.permissionKey));
  }
  const areas = supportAreas();
  return rows.map((row) => {
    const keys = keysOf.get(row.id) ?? new Set<string>();
    return {
      id: row.id,
      supportUser: row.supportUser,
      unit: row.scopeUnit,
      // An area counts when the grant gave all its ordinary read rights; the sensitive one when any
      // sensitive right was named.
      areas: areas
        .filter((area) =>
          area.key === SENSITIVE_AREA ? row.includedSensitiveKeys.length > 0 : area.permissionKeys.every((key) => keys.has(key)),
        )
        .map((area) => area.key),
      sensitiveKeys: row.includedSensitiveKeys,
      reason: row.reason,
      grantedBy: row.grantedBy.displayName,
      startsAt: row.startsAt.toISOString(),
      endsAt: row.endsAt.toISOString(),
      endedAt: row.endedAt?.toISOString() ?? null,
      endedBy: row.endedBy?.displayName ?? null,
      state: stateOf(row, now),
    };
  });
}

const HISTORY_PAGE = 20;

/** The history, newest start first: access that was ended or has run out (LS-3). */
async function readHistory(
  tx: Tx,
  now: Date,
  cursor: string | undefined,
  limit: number,
): Promise<{ grants: SupportGrantView[]; nextCursor: string | null }> {
  const after = cursor ? decodeCursor(cursor) : null;
  const rows = await tx.supportAccessGrant.findMany({
    where: {
      AND: [
        { OR: [{ endedAt: { not: null } }, { endsAt: { lte: now } }] },
        ...(after ? [{ OR: [{ startsAt: { lt: after.at } }, { startsAt: after.at, id: { lt: after.id } }] }] : []),
      ],
    },
    include: grantInclude,
    orderBy: [{ startsAt: 'desc' }, { id: 'desc' }],
    take: limit + 1,
  });
  const page = rows.slice(0, limit);
  const last = page.at(-1);
  return { grants: await toViews(tx, page, now), nextCursor: rows.length > limit && last ? encodeCursor(last.startsAt, last.id) : null };
}

/** SA-25, "more": the next part of the history. */
export async function supportHistory(
  ctx: AuthContext,
  query: { cursor?: string; limit?: number } = {},
): Promise<{ grants: SupportGrantView[]; nextCursor: string | null }> {
  return withScope(scopeOf(ctx), async (tx) => {
    await authorize(tx, ctx, SUPPORT_MANAGE, { unitId: null, access: 'read' });
    return readHistory(tx, ctx.now, query.cursor, Math.min(Math.max(query.limit ?? HISTORY_PAGE, 1), 100));
  });
}

/** SA-25: running and planned access, the history, and what the grant dialog offers. */
export async function supportAccess(ctx: AuthContext): Promise<SupportAccessView> {
  return withScope(scopeOf(ctx), async (tx) => {
    await authorize(tx, ctx, SUPPORT_MANAGE, { unitId: null, access: 'read' });
    // Running and planned: neither ended by hand nor past its end. They are few and all shown.
    const current = await tx.supportAccessGrant.findMany({
      where: { endedAt: null, endsAt: { gt: ctx.now } },
      include: grantInclude,
      orderBy: [{ startsAt: 'desc' }, { id: 'desc' }],
    });
    const past = await readHistory(tx, ctx.now, undefined, HISTORY_PAGE);
    return {
      grants: [...(await toViews(tx, current, ctx.now)), ...past.grants],
      nextCursor: past.nextCursor,
      accounts: await tx.user.findMany({
        where: { kind: 'SUPPORT', status: { not: 'DEACTIVATED' } },
        select: { id: true, displayName: true, status: true },
        orderBy: { displayName: 'asc' },
      }),
      units: await tx.unit.findMany({
        where: { status: { not: 'ARCHIVED' } },
        select: { id: true, name: true, shortName: true, type: true },
        orderBy: [{ sortOrder: 'asc' }, { code: 'asc' }],
      }),
      areas: supportAreas(),
      maxHours: await getSetting(tx, ADMIN_SETTINGS.supportMaxDurationHours),
    };
  });
}

export interface GrantSupportInput {
  supportUserId: string;
  unitId: string;
  areas: string[];
  /** Sensitive rights of the HR and payroll area, named one by one (P-2). */
  includedSensitiveKeys?: string[];
  /** The same keys again: the second confirmation. */
  confirmations?: string[];
  /** Absent or in the past = from now. */
  startsAt?: Date;
  endsAt: Date;
  reason: string;
}

/** "Grant support access" (P-1…P-3, P-6). The same id again returns the grant unchanged. */
export async function grantSupportAccess(
  ctx: AuthContext,
  stepUp: StepUp,
  id: string,
  input: GrantSupportInput,
  client?: ClientInfo,
): Promise<SupportGrantView> {
  const now = ctx.now;
  return withScope(scopeOf(ctx), async (tx) => {
    await authorize(tx, ctx, SUPPORT_MANAGE, { unitId: null, access: 'write' });
    // Lock, then read: one access at a time is given to, or ended for, a support account.
    await lockPerson(tx, input.supportUserId);
    const existing = await tx.supportAccessGrant.findUnique({ where: { id }, include: grantInclude });
    if (existing) {
      if (existing.supportUserId !== input.supportUserId) throw notFound();
      return (await toViews(tx, [existing], now))[0] as SupportGrantView;
    }

    const reason = input.reason.trim();
    if (!reason) {
      throw new AppError('REASON_REQUIRED', 422, 'Please give a reason.', [{ field: 'reason', code: 'required', message: 'Required' }]);
    }
    const account = await tx.user.findFirst({
      where: { id: input.supportUserId, kind: { not: 'SYSTEM' } },
      select: { kind: true, status: true },
    });
    if (!account) throw invalid('supportUserId', 'unknown', 'Unknown account');
    if (account.kind !== 'SUPPORT') {
      throw new AppError('ROLE_NOT_ALLOWED_FOR_ACCOUNT', 422, 'Support access is only for support accounts.');
    }
    if (account.status === 'DEACTIVATED') throw new AppError('INVALID_STATE', 409, 'This account is deactivated.');
    // Units are read under row-level security: a unit outside the actor's area is not found.
    const unit = await tx.unit.findFirst({ where: { id: input.unitId, status: { not: 'ARCHIVED' } }, select: { id: true } });
    if (!unit) throw invalid('unitId', 'unknown', 'Unknown hotel');

    const offered = new Map(supportAreas().map((area) => [area.key, area]));
    const chosen = [...new Set(input.areas)].map((key) => offered.get(key));
    if (chosen.length === 0 || chosen.some((area) => !area)) throw invalid('areas', 'required', 'Choose at least one area');
    const areas = chosen as SupportArea[];
    const allowedSensitive = new Set(areas.flatMap((area) => area.sensitiveKeys));
    const sensitive = [...new Set(input.includedSensitiveKeys ?? [])];
    if (sensitive.some((key) => !allowedSensitive.has(key))) {
      throw invalid('includedSensitiveKeys', 'not_allowed', 'Only sensitive rights of a chosen area');
    }
    // P-2: every sensitive right is confirmed a second time.
    const unconfirmed = sensitive.filter((key) => !(input.confirmations ?? []).includes(key));
    if (unconfirmed.length > 0) {
      throw new AppError(
        'SECOND_CONFIRMATION_REQUIRED',
        422,
        'Each sensitive right needs a second confirmation.',
        unconfirmed.map((key) => ({ field: 'confirmations', code: key, message: 'Not confirmed' })),
      );
    }
    // As with every sensitive grant (G-3): nobody hands out a right they do not hold there.
    const lacking = sensitive.filter((key) => (ctx.grants.units.get(unit.id)?.get(key)?.missing.length ?? 1) !== 0);
    if (lacking.length > 0) {
      throw new AppError(
        'PERMISSION_DENIED',
        403,
        'You cannot grant a right you do not hold yourself.',
        lacking.map((key) => ({ field: 'permission', code: key, message: 'This right is missing.' })),
      );
    }

    const startsAt = input.startsAt && input.startsAt > now ? input.startsAt : now;
    if (input.endsAt <= startsAt) throw invalid('endsAt', 'before_start', 'After the start');
    const maxHours = await getSetting(tx, ADMIN_SETTINGS.supportMaxDurationHours);
    if (input.endsAt.getTime() - startsAt.getTime() > maxHours * 3_600_000) {
      throw new AppError('SUPPORT_DURATION_TOO_LONG', 422, `Support access lasts ${maxHours} hours at most.`, [
        { field: 'endsAt', code: String(maxHours), message: `At most ${maxHours} hours` },
      ]);
    }
    await requireStepUp(tx, stepUp, now);

    const role = await tx.role.findUniqueOrThrow({ where: { key: 'SUP' }, select: { id: true } });
    const period = { validFrom: startsAt, validTo: input.endsAt };
    const scope = { scopeType: 'UNIT' as const, scopeUnitId: unit.id };
    await tx.supportAccessGrant.create({
      data: {
        id,
        supportUserId: input.supportUserId,
        grantedById: ctx.principal.userId,
        reason,
        ...scope,
        roleId: role.id,
        includedSensitiveKeys: sensitive,
        startsAt,
        endsAt: input.endsAt,
      },
    });
    // P-3: the support profile and the areas' rights, with the grant's dates, tied to the grant.
    await tx.roleAssignment.create({
      data: {
        id: newId(),
        userId: input.supportUserId,
        roleId: role.id,
        ...scope,
        ...period,
        reason,
        assignedById: ctx.principal.userId,
        source: 'SUPPORT_GRANT',
        sourceId: id,
      },
    });
    const keys = [...new Set([...areas.flatMap((area) => area.permissionKeys), ...sensitive])];
    await tx.permissionOverride.createMany({
      data: keys.map((key) => {
        const allowed = permissionByKey(key)?.allowedRecordScopes ?? [];
        return {
          id: newId(),
          userId: input.supportUserId,
          permissionKey: key,
          effect: 'GRANT' as const,
          recordScope: (allowed.includes('ALL') ? 'ALL' : allowed[0]) as RecordScope,
          ...scope,
          ...period,
          reason,
          grantedById: ctx.principal.userId,
          source: 'SUPPORT_GRANT' as const,
          sourceId: id,
        };
      }),
    });
    await writeSecurityEvent(tx, {
      type: 'SUPPORT_ACCESS_STARTED',
      userId: input.supportUserId,
      detail: { supportAccessGrantId: id, unitId: unit.id, grantedById: ctx.principal.userId },
      client,
      at: now,
    });
    await writeAudit(tx, actorOf(ctx), {
      unitId: unit.id,
      module: 'admin',
      entityType: 'SupportAccessGrant',
      entityId: id,
      root: { entityType: 'User', entityId: input.supportUserId },
      action: 'CREATE',
      changes: [
        { field: 'areas', old: null, new: areas.map((area) => area.key).join(', ') },
        ...(sensitive.length > 0 ? [{ field: 'sensitiveRights', old: null, new: sensitive.join(', ') }] : []),
        { field: 'startsAt', old: null, new: startsAt.toISOString() },
        { field: 'endsAt', old: null, new: input.endsAt.toISOString() },
      ],
      reason,
    });
    const created = await tx.supportAccessGrant.findUniqueOrThrow({ where: { id }, include: grantInclude });
    await tellSupport(tx, 'account.support.started', created, { userId: ctx.principal.userId, name: ctx.principal.displayName });
    return (await toViews(tx, [created], now))[0] as SupportGrantView;
  }).catch((error: unknown) =>
    // X-19: the same grant sent twice at once for two accounts, or an id that is another account's grant.
    sameIdAgain(error, () =>
      withScope(scopeOf(ctx), async (tx) => {
        const row = await tx.supportAccessGrant.findUnique({ where: { id }, include: grantInclude });
        return row && row.supportUserId === input.supportUserId ? ((await toViews(tx, [row], now))[0] as SupportGrantView) : null;
      }),
    ),
  );
}

/** Closes a grant's rights and, when no other access runs, the support account's sessions. */
async function closeGrant(
  tx: Tx,
  grant: { id: string; supportUserId: string; scopeUnitId: string | null },
  at: Date,
  options: { endedById: string | null; expired: boolean; client?: ClientInfo; now: Date },
): Promise<void> {
  const { now } = options;
  await tx.supportAccessGrant.update({ where: { id: grant.id }, data: { endedAt: at, endedById: options.endedById } });
  if (!options.expired) {
    // The rights carry the grant's end date already; an early end closes them now.
    const tied = { source: 'SUPPORT_GRANT' as const, sourceId: grant.id };
    await tx.roleAssignment.updateMany({ where: { ...tied, endedAt: null }, data: { endedAt: at, endedById: options.endedById } });
    await tx.permissionOverride.updateMany({
      where: { ...tied, revokedAt: null },
      data: { revokedAt: at, revokedById: options.endedById, revokeReason: 'Support access ended' },
    });
  }
  const stillRunning = await tx.supportAccessGrant.count({
    where: { supportUserId: grant.supportUserId, id: { not: grant.id }, startsAt: { lte: now }, endsAt: { gt: now }, endedAt: null },
  });
  if (stillRunning === 0) {
    await endSessionsOf(tx, grant.supportUserId, 'SUPPORT_ENDED', { endedById: options.endedById, client: options.client, now });
  }
  await writeSecurityEvent(tx, {
    type: 'SUPPORT_ACCESS_ENDED',
    userId: grant.supportUserId,
    detail: { supportAccessGrantId: grant.id, expired: options.expired },
    client: options.client,
    at: now,
  });
}

/** "End support access" (P-4): the access and the support account's sessions end at once. */
export async function endSupportAccess(ctx: AuthContext, grantId: string, client?: ClientInfo): Promise<SupportGrantView> {
  const now = ctx.now;
  return withScope(scopeOf(ctx), async (tx) => {
    await authorize(tx, ctx, SUPPORT_MANAGE, { unitId: null, access: 'write' });
    const found = await tx.supportAccessGrant.findUnique({ where: { id: grantId }, select: { supportUserId: true } });
    if (!found) throw notFound();
    // Lock, then read: the second of two "end access" finds it ended; the expiry job waits the same way.
    await lockPerson(tx, found.supportUserId);
    const grant = await tx.supportAccessGrant.findUnique({ where: { id: grantId } });
    if (!grant) throw notFound();
    if (grant.endedAt || grant.endsAt <= now) throw new AppError('INVALID_STATE', 409, 'This access has already ended.');
    await closeGrant(tx, grant, now, { endedById: ctx.principal.userId, expired: false, client, now });
    await writeAudit(tx, actorOf(ctx), {
      unitId: grant.scopeUnitId,
      module: 'admin',
      entityType: 'SupportAccessGrant',
      entityId: grant.id,
      root: { entityType: 'User', entityId: grant.supportUserId },
      action: 'UPDATE',
      changes: [{ field: 'endedAt', old: null, new: now.toISOString() }],
    });
    await tellSupport(tx, 'account.support.ended', grant, { userId: ctx.principal.userId, name: ctx.principal.displayName });
    const ended = await tx.supportAccessGrant.findUniqueOrThrow({ where: { id: grantId }, include: grantInclude });
    return (await toViews(tx, [ended], now))[0] as SupportGrantView;
  });
}

/**
 * Job `support.expire` (P-4), every minute: an access whose time is over is closed and the support
 * account signed out. The rights end at the grant's end time by themselves; this ends the sessions.
 */
export async function expireSupportAccess(now: Date = new Date()): Promise<{ expired: number }> {
  return withScope(systemScope('support.expire'), async (tx) => {
    const due = await tx.supportAccessGrant.findMany({ where: { endedAt: null, endsAt: { lte: now } }, orderBy: { supportUserId: 'asc' } });
    for (const candidate of due) {
      // Lock, then read: an admin may have ended this access a moment ago.
      await lockPerson(tx, candidate.supportUserId);
      const grant = await tx.supportAccessGrant.findFirst({ where: { id: candidate.id, endedAt: null } });
      if (!grant) continue;
      await closeGrant(tx, grant, grant.endsAt, { endedById: null, expired: true, now });
      await writeAudit(tx, SYSTEM_ACTOR, {
        unitId: grant.scopeUnitId,
        module: 'admin',
        entityType: 'SupportAccessGrant',
        entityId: grant.id,
        root: { entityType: 'User', entityId: grant.supportUserId },
        action: 'UPDATE',
        changes: [{ field: 'endedAt', old: null, new: grant.endsAt.toISOString() }],
      });
      await tellSupport(tx, 'account.support.ended', grant, null);
    }
    return { expired: due.length };
  });
}
