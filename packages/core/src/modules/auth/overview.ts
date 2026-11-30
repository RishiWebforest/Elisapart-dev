// What the app shell needs to know after sign-in: who, which hotels, which rights, which modules
// (GET /auth/session). A locked session shows only the name for the lock screen.
import { withScope } from '../../db/scope';
import { AppError } from '../../platform/errors';
import { openActionCount } from '../../platform/acknowledgments/acknowledgments.service';
import { CREATE_TYPES, navigationFor, pageAccess, pageForPath, PAGES, type PageAccess } from '../../platform/navigation/pages';
import { moduleAvailability, type ModuleAvailability } from '../../platform/rights/engine/authorize';
import { scopeOf } from '../../platform/rights/engine/context';
import type { AuthContext } from '../../platform/rights/engine/types';
import { AUTH_SETTINGS } from '../../platform/settings/catalogue';
import { getSetting } from '../../platform/settings/settings.service';
import { countDueTasks } from '../tasks/tasks.service';
import { countApprovals } from '../../platform/approvals/approvals.service';
import { unitLogos } from '../../platform/files/logo';
import { countUnread } from '../../platform/notifications/infoboard.service';
import { authTx, type SessionState } from './session.service';
import { activeView, contextForSession } from './view-as.service';

export interface SessionOverview {
  user: {
    id?: string;
    displayName: string;
    firstName?: string;
    kind?: string;
    locale?: string;
    theme?: 'SYSTEM' | 'LIGHT' | 'DARK';
    /** PLAT-54 (slice 2g): the larger type scale. */
    largeText?: boolean;
    /**
     * N-3: what the menu and Home show, never what the person may do. `ADMIN` hides nothing. In a view
     * (SA-14) it is always `ADMIN`: the view shows everything the other person can open.
     */
    displayFilter?: 'PERSONAL' | 'ADMIN';
  };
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
  /** N-1: the pages the menu shows (keys of `PAGES`) and what "New" offers (keys of `CREATE_TYPES`). */
  menu?: string[];
  create?: string[];
  /** Per type of "New": the hotels where the person may start one (the module usable for them there). */
  createIn?: Record<string, string[]>;
  /** N-2: the person's open tasks due today or overdue, in the hotel they look at. */
  taskCount?: number;
  /** SE-10 (slice 2f): the search box in the top bar. */
  search?: boolean;
  /** AP-2 (slice 2e): what waits for the person's decision, for the menu and the header. */
  approvalCount?: number;
  /** Unread messages on the person's Info Board (COM-07, slice 2b). */
  unreadCount?: number;
  /** The person's open actions: requests to confirm (slice 2d). */
  openActions?: number;
  /** LG-2 (slice 2c): the logos of the hotel the person looks at, by picture version; null = the group's. */
  logo?: { unitId: string; light: number | null; dark: number | null } | null;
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
  // A hotel the person no longer has (a role ended, a start hotel taken away) counts as "All hotels".
  const chosen = view ? view.activeUnitId : session.activeUnitId;
  const activeUnitId = chosen && context.grants.unitIds.includes(chosen) ? chosen : null;
  const { units, stages, navigation, taskCount, approvalCount, unreadCount, openActions, logo, search } = await withScope(
    scopeOf(context),
    async (tx) => {
      const units = await tx.unit.findMany({
        select: { id: true, code: true, shortName: true, type: true },
        orderBy: [{ sortOrder: 'asc' }, { code: 'asc' }],
      });
      const stages = await tx.unitModule.findMany({ select: { unitId: true, module: true, stage: true } });
      const navigation = await navigationFor(tx, context);
      // One hotel only: that one, whatever the switcher says (as the task and employee pages do).
      const lookingAt = units.length === 1 ? (units[0]?.id ?? null) : (activeUnitId ?? null);
      const taskCount = navigation.menu.includes('tasks') ? await countDueTasks(tx, context, lookingAt) : 0;
      const approvalCount = navigation.menu.includes('approvals') ? await countApprovals(tx, context) : 0;
      const unreadCount = await countUnread(tx, context);
      const searchPage = PAGES.find((page) => page.key === 'search');
      const search = searchPage ? (await pageAccess(tx, context, searchPage, null)) === 'ok' : false;
      const openActions = await openActionCount(tx, context.principal.userId);
      const logo = lookingAt ? { unitId: lookingAt, ...(await unitLogos(tx, lookingAt)) } : null;
      return { units, stages, navigation, taskCount, approvalCount, unreadCount, openActions, logo, search };
    },
  );
  // The person's own appearance (light, dark or the system's); user-level, so read without a hotel scope.
  const preference = await authTx((tx) =>
    tx.userPreference.findUnique({ where: { userId: session.userId }, select: { theme: true, displayFilter: true, largeText: true } }),
  );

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
      largeText: preference?.largeText ?? false,
      displayFilter: !view && preference?.displayFilter === 'PERSONAL' ? 'PERSONAL' : 'ADMIN',
    },
    session: {
      locked: false,
      authMethod: session.authMethod,
      activeUnitId,
      lockAfterMinutes: session.lockAfterMinutes,
      restricted: session.restricted,
      viewAs: view !== null,
    },
    units,
    permissions,
    modules,
    menu: navigation.menu,
    create: navigation.create,
    createIn: navigation.createIn,
    taskCount,
    approvalCount,
    search,
    unreadCount,
    openActions,
    logo,
    ...(view ? { viewAs: { id: view.id, targetName: view.target.displayName, startedAt: view.startedAt, endsAt: view.endsAt } } : {}),
  };
}

/**
 * N-1, the guard side: may this person open the page an address belongs to, looking at one hotel or
 * all of theirs? `page: null` when the address belongs to no page of the list (the guard then leaves
 * the decision to the page itself).
 */
export interface PathAccess {
  /** Key of the page in `PAGES` or `CREATE_TYPES`; null: the address belongs to none of them. */
  page: string | null;
  /** Key of the menu entry the page belongs to ("New task" belongs to Tasks), for its name. */
  entry: string | null;
  module: string | null;
  access: PageAccess;
  /** With `access: 'module'`: what the module is for this person in the hotel they look at. */
  state?: ModuleAvailability;
}

export async function accessToPath(ctx: AuthContext, path: string, unitId: string | null): Promise<PathAccess> {
  const page = pageForPath(path);
  if (!page) return { page: null, entry: null, module: null, access: 'ok' };
  const lookingAt = ctx.grants.unitIds.length === 1 ? (ctx.grants.unitIds[0] ?? null) : unitId;
  const entry = CREATE_TYPES.includes(page)
    ? (PAGES.find((p) => p.module === page.module && p.section === page.section)?.key ?? page.key)
    : (page.entry ?? page.key);
  return withScope(scopeOf(ctx), async (tx) => {
    const access = await pageAccess(tx, ctx, page, lookingAt);
    const base = { page: page.key, entry, module: page.module, access };
    if (access !== 'module') return base;
    const unit = lookingAt ?? ctx.grants.unitIds[0];
    return unit ? { ...base, state: await moduleAvailability(tx, ctx, page.module, unit) } : base;
  });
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
