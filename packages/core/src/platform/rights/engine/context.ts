// The request context: who is acting and what their grants are worth. Built once per request.
// Grants are cached per process for a short time under (user, rights version, Berlin date): every
// change to a person's grants bumps users.rights_version in the database, so the next request after
// a change computes them again.
import { actingOf } from './acting';
import { db } from '../../../db/client';
import type { Scope } from '../../../db/scope';
import type { Actor } from '../../actor';
import { AppError } from '../../errors';
import { intersectGrants } from './compute';
import { loadEffectiveGrants } from './load';
import type { AuthContext, EffectiveGrants, Principal } from './types';
import { berlinDate } from '../../dates';
import { offeredLocale } from '../../languages/offered';

const CACHE_TTL_MS = 60_000;
const CACHE_MAX_ENTRIES = 2_000;
const cache = new Map<string, { grants: EffectiveGrants; expiresAt: number }>();

export function clearGrantCache(): void {
  cache.clear();
}

/** Review 08, F-23: whether the people a cached copy stands in for still have the rights version it was computed with. */
async function sameActingVersions(grants: EffectiveGrants): Promise<boolean> {
  const versions = grants.actingForVersions;
  if (!versions || versions.size === 0) return true;
  const rows = await db().user.findMany({ where: { id: { in: [...versions.keys()] } }, select: { id: true, rightsVersion: true } });
  return rows.length === versions.size && rows.every((row) => versions.get(row.id) === row.rightsVersion);
}

async function cachedGrants(userId: string, rightsVersion: number, now: Date): Promise<EffectiveGrants> {
  const key = `${userId}:${rightsVersion}:${berlinDate(now)}`;
  const hit = cache.get(key);
  // R-18: not past the earliest end among the cached grants, so a right never outlives its end time.
  if (
    hit &&
    hit.expiresAt > now.getTime() &&
    (hit.grants.validUntil === undefined || hit.grants.validUntil > now.getTime()) &&
    (await sameActingVersions(hit.grants))
  )
    return hit.grants;
  const grants = await loadEffectiveGrants(userId, now);
  if (cache.size >= CACHE_MAX_ENTRIES) cache.clear();
  cache.set(key, { grants, expiresAt: now.getTime() + CACHE_TTL_MS });
  return grants;
}

/**
 * Another account's grants, for "who can be given this?" (tasks, K-2): the computation and the cache
 * of that person's own context, so a list and the person's screens cannot disagree. Null for an
 * unknown account. **Call it before a transaction is opened, never inside one:** on a cache miss it
 * reads on a connection of its own, and a request that holds one connection while it waits for a
 * second blocks the pool under load.
 */
export async function grantsOfAccount(userId: string, now: Date): Promise<EffectiveGrants | null> {
  const user = await db().user.findUnique({ where: { id: userId }, select: { id: true, rightsVersion: true } });
  return user ? cachedGrants(user.id, user.rightsVersion, now) : null;
}

/** Whether these grants hold each of the rights in a unit with a reach that covers the person's own records (all, or own). */
export function coversOwnRecords(grants: EffectiveGrants | null, unitId: string, keys: readonly string[]): boolean {
  const rights = grants?.units.get(unitId);
  return keys.every((key) => {
    const info = rights?.get(key);
    return info !== undefined && info.missing.length === 0 && (info.scopes.includes('ALL') || info.scopes.includes('OWN'));
  });
}

export interface ContextOptions {
  sessionId?: string;
  now?: Date;
}

/** Builds the context for an account. Refuses accounts that may not act (permissions §d step 0). */
export async function buildAuthContext(userId: string, options: ContextOptions = {}): Promise<AuthContext> {
  const now = options.now ?? new Date();
  // users is a user-level table without row-level security; no scope is needed to read one account.
  const user = await db().user.findUnique({
    where: { id: userId },
    select: { id: true, kind: true, employeeId: true, displayName: true, locale: true, status: true, rightsVersion: true },
  });
  if (!user || user.kind === 'SYSTEM') throw new AppError('UNAUTHENTICATED', 401, 'Please sign in.');
  if (user.status !== 'ACTIVE') throw new AppError('ACCOUNT_DEACTIVATED', 403, 'This account is not active.');

  const grants = await cachedGrants(user.id, user.rightsVersion, now);
  if (user.kind === 'SUPPORT' && grants.unitIds.length === 0 && !grants.groupLevel) {
    throw new AppError('SUPPORT_ACCESS_INACTIVE', 403, 'Support access is not active.');
  }
  const principal: Principal = {
    userId: user.id,
    kind: user.kind,
    employeeId: user.employeeId,
    displayName: user.displayName,
    // LG-7: the language of what core writes for this person: their own while it is offered, else German.
    locale: await offeredLocale(user.locale),
  };
  // P-5: everything a support account does carries the access it happens under.
  const supportAccessGrantId = user.kind === 'SUPPORT' ? grants.supportGrantIds?.[0] : undefined;
  return {
    principal,
    grants,
    now,
    sessionId: options.sessionId,
    ...(supportAccessGrantId ? { supportAccessGrantId } : {}),
    // E-17: the departments the person heads, read with the grants (cached with them, renewed each day).
    headedDepartments: new Map(grants.headedDepartments ?? []),
  };
}

/**
 * View as user (permissions §d step 0; rules V-3, V-4): the viewed person's context, with only the
 * rights the admin holds too, and marked so that `authorize` refuses every write.
 */
export async function buildViewAsContext(admin: AuthContext, view: { id: string; targetUserId: string }): Promise<AuthContext> {
  const target = await buildAuthContext(view.targetUserId, { now: admin.now });
  return {
    principal: target.principal,
    grants: intersectGrants(admin.grants, target.grants),
    now: admin.now,
    sessionId: admin.sessionId,
    viewAs: { adminUserId: admin.principal.userId, viewAsSessionId: view.id, admin: { principal: admin.principal, grants: admin.grants } },
    headedDepartments: target.headedDepartments,
  };
}

/**
 * The database scope of the request: the units the person's grants cover, and the person (their own
 * rows: messages, push devices; slice 2b). In a view as another person that is the viewed person.
 */
export function scopeOf(ctx: AuthContext): Scope {
  return { kind: 'units', unitIds: ctx.grants.unitIds, groupLevel: ctx.grants.groupLevel, userId: ctx.principal.userId };
}

/**
 * The audit actor of the request. For a support account it carries the support access of each
 * hotel, so an entry names the access of the hotel it belongs to (R-16); `unitId` picks that one
 * directly.
 */
export function actorOf(ctx: AuthContext, unitId?: string | null): Actor {
  const type = ctx.principal.kind === 'SUPPORT' ? 'SUPPORT' : ctx.principal.kind === 'INTERNAL' ? 'USER' : 'EXTERNAL_USER';
  const byUnit = ctx.grants.supportGrantByUnit;
  const supportAccessGrantId = (unitId ? byUnit?.get(unitId) : undefined) ?? ctx.supportAccessGrantId;
  return {
    type,
    userId: ctx.principal.userId,
    label: ctx.principal.displayName,
    ...(supportAccessGrantId ? { supportAccessGrantId } : {}),
    ...(byUnit?.size ? { supportAccessGrants: byUnit } : {}),
    ...(actingOf(ctx) ? { actingForUserId: actingOf(ctx) } : {}),
  };
}
