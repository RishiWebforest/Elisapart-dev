// What the app shell needs to know after sign-in: who, which hotels, which rights, which modules
// (GET /auth/session). A locked session shows only the name for the lock screen.
import { withScope } from '../../db/scope';
import { AppError } from '../../platform/errors';
import { scopeOf } from '../../platform/rights/engine/context';
import type { AuthContext } from '../../platform/rights/engine/types';
import { AUTH_SETTINGS } from '../../platform/settings/catalogue';
import { getSetting } from '../../platform/settings/settings.service';
import { authTx, type SessionState } from './session.service';
import { activeView, contextForSession } from './view-as.service';

export interface SessionOverview {
  user: { id?: string; displayName: string; firstName?: string; kind?: string; locale?: string; theme?: 'SYSTEM' | 'LIGHT' | 'DARK' };
  session: {
    locked: boolean;
    /** Lock screen only: when it locked, after how long, and whether a passkey can unlock it. */
    lockedAt?: string | null;
    hasPasskey?: boolean;
    authMethod?: string;
    activeUnitId?: string | null;
    lockAfterMinutes?: number;
    restricted?: boolean;
    viewAs?: boolean;
  };
  units?: { id: string; code: string; shortName: string; type: string }[];
  /** Effective permission keys per unit; `group` holds the group-level functions. */
  permissions?: Record<string, string[]>;
  /** Stage of each switchable module per unit; a module without an entry is off. */
  modules?: Record<string, Record<string, string>>;
  /**
   * Set while the person views as someone else (SA-14): units, permissions and modules above are then
   * what that person sees, and nothing can be changed.
   */
  viewAs?: { id: string; targetName: string; startedAt: string; endsAt: string };
}

const effectiveKeys = (map: ReadonlyMap<string, { missing: string[] }> | undefined) =>
  [...(map ?? [])].filter(([, info]) => info.missing.length === 0).map(([key]) => key);

export async function sessionOverview(session: SessionState, ctx?: AuthContext): Promise<SessionOverview> {
  if (session.locked) {
    // The lock screen shows who is signed in and how to unlock, nothing more.
    const { firstName, passkeys } = await authTx(async (tx) => ({
      firstName: (await tx.user.findUniqueOrThrow({ where: { id: session.userId }, select: { firstName: true } })).firstName,
      passkeys: await tx.passkeyCredential.count({ where: { userId: session.userId, revokedAt: null } }),
    }));
    return {
      user: { displayName: session.user.displayName, firstName },
      session: {
        locked: true,
        lockedAt: session.lockedAt?.toISOString() ?? null,
        lockAfterMinutes: session.lockAfterMinutes,
        hasPasskey: passkeys > 0,
      },
    };
  }
  const context = ctx ?? (await contextForSession(session));
  const view = context.viewAs ? await activeView(session) : null;
  const { units, stages } = await withScope(scopeOf(context), async (tx) => ({
    units: await tx.unit.findMany({
      select: { id: true, code: true, shortName: true, type: true },
      orderBy: [{ sortOrder: 'asc' }, { code: 'asc' }],
    }),
    stages: await tx.unitModule.findMany({ select: { unitId: true, module: true, stage: true } }),
  }));
  // The person's own appearance (light, dark or the system's); user-level, so read without a hotel scope.
  const preference = await authTx((tx) => tx.userPreference.findUnique({ where: { userId: session.userId }, select: { theme: true } }));

  const permissions: Record<string, string[]> = { group: effectiveKeys(context.grants.group) };
  for (const unit of units) permissions[unit.id] = effectiveKeys(context.grants.units.get(unit.id));
  const modules: Record<string, Record<string, string>> = {};
  for (const row of stages) (modules[row.unitId] ??= {})[row.module] = row.stage;

  return {
    user: {
      id: session.userId,
      displayName: session.user.displayName,
      kind: session.user.kind,
      locale: session.user.locale,
      theme: preference?.theme ?? 'SYSTEM',
    },
    session: {
      locked: false,
      authMethod: session.authMethod,
      activeUnitId: view ? view.activeUnitId : session.activeUnitId,
      lockAfterMinutes: session.lockAfterMinutes,
      restricted: session.restricted,
      viewAs: view !== null,
    },
    units,
    permissions,
    modules,
    ...(view ? { viewAs: { id: view.id, targetName: view.target.displayName, startedAt: view.startedAt, endsAt: view.endsAt } } : {}),
  };
}

/** The hotel switcher. null = "All Hotels", for people with at least two units. */
export async function setActiveUnit(session: SessionState, ctx: AuthContext, unitId: string | null): Promise<void> {
  if (unitId === null ? ctx.grants.unitIds.length < 2 : !ctx.grants.unitIds.includes(unitId)) {
    throw new AppError('UNIT_OUT_OF_SCOPE', 403, 'This hotel is not in your area.');
  }
  await authTx((tx) => tx.session.update({ where: { id: session.sessionId }, data: { activeUnitId: unitId } }));
}

export interface SignInSettings {
  resetLinkMinutes: number;
  resendCooldownSeconds: number;
  passwordMinLength: number;
  invitationDays: number;
  maxFailedAttempts: number;
  lockMinutes: number;
}

/** The setting values the sign-in screens show in their texts. Not secret: no session needed. */
export async function signInSettings(): Promise<SignInSettings> {
  return authTx(async (tx) => ({
    resetLinkMinutes: await getSetting(tx, AUTH_SETTINGS.passwordResetValidityMinutes),
    resendCooldownSeconds: await getSetting(tx, AUTH_SETTINGS.tokenResendCooldownSeconds),
    passwordMinLength: await getSetting(tx, AUTH_SETTINGS.passwordMinLength),
    invitationDays: await getSetting(tx, AUTH_SETTINGS.invitationValidityDays),
    maxFailedAttempts: await getSetting(tx, AUTH_SETTINGS.loginMaxFailedAttempts),
    lockMinutes: await getSetting(tx, AUTH_SETTINGS.loginTempLockMinutes),
  }));
}
