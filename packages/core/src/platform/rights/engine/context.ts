// The request context: who is acting and what their grants are worth. Built once per request.
// Grants are cached per process for a short time under (user, rights version, Berlin date): every
// change to a person's grants bumps users.rights_version in the database, so the next request after
// a change computes them again.
import { db } from '../../../db/client';
import type { Scope } from '../../../db/scope';
import type { Actor } from '../../actor';
import { AppError } from '../../errors';
import { intersectGrants } from './compute';
import { loadEffectiveGrants } from './load';
import type { AuthContext, EffectiveGrants, Principal } from './types';
import { berlinDate } from '../../dates';

const CACHE_TTL_MS = 60_000;
const CACHE_MAX_ENTRIES = 2_000;
const cache = new Map<string, { grants: EffectiveGrants; expiresAt: number }>();

export function clearGrantCache(): void {
  cache.clear();
}

async function cachedGrants(userId: string, rightsVersion: number, now: Date): Promise<EffectiveGrants> {
  const key = `${userId}:${rightsVersion}:${berlinDate(now)}`;
  const hit = cache.get(key);
  // R-18: not past the earliest end among the cached grants, so a right never outlives its end time.
  if (hit && hit.expiresAt > now.getTime() && (hit.grants.validUntil === undefined || hit.grants.validUntil > now.getTime()))
    return hit.grants;
  const grants = await loadEffectiveGrants(userId, now);
  if (cache.size >= CACHE_MAX_ENTRIES) cache.clear();
  cache.set(key, { grants, expiresAt: now.getTime() + CACHE_TTL_MS });
  return grants;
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
    locale: user.locale,
  };
  // P-5: everything a support account does carries the access it happens under.
  const supportAccessGrantId = user.kind === 'SUPPORT' ? grants.supportGrantIds?.[0] : undefined;
  return {
    principal,
    grants,
    now,
    sessionId: options.sessionId,
    ...(supportAccessGrantId ? { supportAccessGrantId } : {}),
    headedDepartments: new Map(),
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

/** The database scope of the request: the units the person's grants cover. */
export function scopeOf(ctx: AuthContext): Scope {
  return { kind: 'units', unitIds: ctx.grants.unitIds, groupLevel: ctx.grants.groupLevel };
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
  };
}
