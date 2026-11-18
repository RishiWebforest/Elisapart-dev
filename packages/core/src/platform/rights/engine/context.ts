// The request context: who is acting and what their grants are worth. Built once per request.
// Grants are cached per process for a short time under (user, rights version, Berlin date): every
// change to a person's grants bumps users.rights_version in the database, so the next request after
// a change computes them again.
import { db } from '../../../db/client';
import type { Scope } from '../../../db/scope';
import type { Actor } from '../../actor';
import { AppError } from '../../errors';
import { loadEffectiveGrants } from './load';
import type { AuthContext, EffectiveGrants, Principal } from './types';

const CACHE_TTL_MS = 60_000;
const CACHE_MAX_ENTRIES = 2_000;
const cache = new Map<string, { grants: EffectiveGrants; expiresAt: number }>();

const berlinDate = (at: Date) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Berlin' }).format(at);

export function clearGrantCache(): void {
  cache.clear();
}

async function cachedGrants(userId: string, rightsVersion: number, now: Date): Promise<EffectiveGrants> {
  const key = `${userId}:${rightsVersion}:${berlinDate(now)}`;
  const hit = cache.get(key);
  if (hit && hit.expiresAt > now.getTime()) return hit.grants;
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
  return { principal, grants, now, sessionId: options.sessionId, headedDepartments: new Map() };
}

/** The database scope of the request: the units the person's grants cover. */
export function scopeOf(ctx: AuthContext): Scope {
  return { kind: 'units', unitIds: ctx.grants.unitIds, groupLevel: ctx.grants.groupLevel };
}

/** The audit actor of the request. */
export function actorOf(ctx: AuthContext): Actor {
  const type = ctx.principal.kind === 'SUPPORT' ? 'SUPPORT' : ctx.principal.kind === 'INTERNAL' ? 'USER' : 'EXTERNAL_USER';
  return {
    type,
    userId: ctx.principal.userId,
    label: ctx.principal.displayName,
    ...(ctx.supportAccessGrantId ? { supportAccessGrantId: ctx.supportAccessGrantId } : {}),
  };
}
