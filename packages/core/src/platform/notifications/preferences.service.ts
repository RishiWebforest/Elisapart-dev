// A person's notification settings and their devices' push (slice 2b, COM-08; rules NT-3, PS-1, PS-2).
// Everything here is the person's own: row-level security on the person, and nothing changes during a
// view as another person (X-15).
import { isUniqueViolation } from '../../db/conflicts';
import { withScope } from '../../db/scope';
import { AppError } from '../errors';
import { scopeOf } from '../rights/engine/context';
import type { AuthContext } from '../rights/engine/types';
import { deliveryRules, pushChoiceOf } from './delivery.service';
import { NOTIFICATION_GROUPS, type NotificationGroup } from './events';
import { holdsAnywhere } from './fanout.service';
import { vapidPublicKey } from './push-transport';
import { nextBundleSlot, type PushMode } from './schedule';

const readOnly = () => new AppError('VIEW_AS_READ_ONLY', 403, 'Nothing can be changed while viewing as another person.');
const notFound = () => new AppError('NOT_FOUND', 404, 'This record does not exist.');

/** The groups this person can get messages of, in the order of the screen. */
function groupsFor(ctx: AuthContext): NotificationGroup[] {
  const groups: NotificationGroup[] = ['tasks', 'account'];
  if (holdsAnywhere(ctx, 'admin.sessions_manage')) groups.push('security');
  if (holdsAnywhere(ctx, 'admin.master_data_local') || holdsAnywhere(ctx, 'admin.master_data_central')) groups.push('masterdata');
  if (holdsAnywhere(ctx, 'platform.files_upload')) groups.push('files');
  if (holdsAnywhere(ctx, 'platform.comments_view_internal')) groups.push('comments');
  groups.push('acknowledgments');
  return groups;
}

export interface NotificationSettingsView {
  pushMode: PushMode;
  groups: Array<{ key: NotificationGroup; push: boolean; mandatory: boolean }>;
  quietPeriod: { start: string; end: string };
  bundle: { intervalMinutes: number; anchor: string; nextAt: string };
  /** The key the browser subscribes with; null where the portal has none (push is then not possible). */
  vapidPublicKey: string | null;
  /** This device's push subscription, if it allows push. */
  device: { subscriptionId: string | null };
}

export async function notificationSettings(ctx: AuthContext, sessionId?: string): Promise<NotificationSettingsView> {
  return withScope(scopeOf(ctx), async (tx) => {
    const rules = await deliveryRules(tx, ctx.now);
    const choice = await pushChoiceOf(tx, ctx.principal.userId, rules);
    const session = sessionId ? await tx.session.findUnique({ where: { id: sessionId }, select: { deviceId: true, userId: true } }) : null;
    const subscription =
      session && session.userId === ctx.principal.userId
        ? await tx.pushSubscription.findFirst({
            where: { userId: ctx.principal.userId, deviceId: session.deviceId, revokedAt: null },
            select: { id: true },
            orderBy: { createdAt: 'desc' },
          })
        : null;
    return {
      pushMode: choice.mode,
      groups: groupsFor(ctx).map((key) => ({
        key,
        mandatory: NOTIFICATION_GROUPS[key].mandatory,
        push: NOTIFICATION_GROUPS[key].mandatory || !choice.offGroups.includes(key),
      })),
      quietPeriod: rules.quiet,
      bundle: { ...rules.bundle, nextAt: nextBundleSlot(ctx.now, rules.bundle).toISOString() },
      vapidPublicKey: vapidPublicKey(),
      device: { subscriptionId: subscription?.id ?? null },
    };
  });
}

export interface NotificationSettingsChange {
  pushMode?: PushMode;
  /** Push on (true) or off (false) per group. */
  groups?: Record<string, boolean>;
}

/** COM-08: delivery and the group switches (NT-3). A mandatory group cannot be switched off. */
export async function changeNotificationSettings(
  ctx: AuthContext,
  change: NotificationSettingsChange,
  sessionId?: string,
): Promise<NotificationSettingsView> {
  if (ctx.viewAs) throw readOnly();
  const allowed = new Set(groupsFor(ctx));
  for (const [key, on] of Object.entries(change.groups ?? {})) {
    if (!allowed.has(key as NotificationGroup)) {
      throw new AppError('VALIDATION_ERROR', 400, 'This group of messages does not exist.', [
        { field: `groups.${key}`, code: 'unknown', message: 'Unknown group' },
      ]);
    }
    if (!on && NOTIFICATION_GROUPS[key as NotificationGroup].mandatory) {
      throw new AppError('INVALID_STATE', 409, 'Mandatory messages cannot be switched off.', [
        { field: `groups.${key}`, code: 'mandatory', message: 'Mandatory' },
      ]);
    }
  }
  await withScope(scopeOf(ctx), async (tx) => {
    const userId = ctx.principal.userId;
    const rules = await deliveryRules(tx, ctx.now);
    const current = await pushChoiceOf(tx, userId, rules);
    const off = new Set(current.offGroups);
    for (const [key, on] of Object.entries(change.groups ?? {})) {
      if (on) off.delete(key);
      else off.add(key);
    }
    const data = { pushMode: change.pushMode ?? current.mode, pushOffGroups: [...off].sort() };
    await tx.notificationPreference.upsert({
      where: { userId },
      create: { userId, ...data },
      update: { ...data, version: { increment: 1 } },
    });
  });
  return notificationSettings(ctx, sessionId);
}

export interface PushSubscriptionInput {
  endpoint: string;
  p256dh: string;
  auth: string;
}

const isPushAddress = (endpoint: string) => {
  try {
    return new URL(endpoint).protocol === 'https:';
  } catch {
    return false;
  }
};

/**
 * This device allows push (PS-1): the subscription belongs to the device of the current session and to
 * the person. The same again returns it; a new one on the same device replaces the old one. A browser
 * whose push address is registered for another account answers `PUSH_DEVICE_TAKEN`: the page then asks
 * the browser for a new address.
 */
export async function savePushSubscription(
  ctx: AuthContext,
  sessionId: string,
  id: string,
  input: PushSubscriptionInput,
): Promise<{ id: string; created: boolean }> {
  if (ctx.viewAs) throw readOnly();
  if (!isPushAddress(input.endpoint)) {
    throw new AppError('VALIDATION_ERROR', 400, 'This is not a push service address.', [
      { field: 'endpoint', code: 'invalid_url', message: 'https:// address of a push service' },
    ]);
  }
  const userId = ctx.principal.userId;
  const register = () =>
    withScope(scopeOf(ctx), async (tx) => {
      const session = await tx.session.findUnique({ where: { id: sessionId }, select: { deviceId: true, userId: true } });
      if (!session || session.userId !== userId) throw notFound();
      const deviceId = session.deviceId;
      const fields = { deviceId, p256dh: input.p256dh, authSecret: input.auth, revokedAt: null, revokeReason: null, failureCount: 0 };
      const existing = await tx.pushSubscription.findFirst({ where: { userId, endpoint: input.endpoint }, select: { id: true } });
      let result: { id: string; created: boolean };
      if (existing) {
        await tx.pushSubscription.update({ where: { id: existing.id }, data: fields });
        result = { id: existing.id, created: false };
      } else {
        await tx.pushSubscription.create({ data: { id, userId, endpoint: input.endpoint, ...fields } });
        result = { id, created: true };
      }
      // One subscription per device and account: an older one on this device is replaced.
      await tx.pushSubscription.updateMany({
        where: { userId, deviceId, revokedAt: null, id: { not: result.id } },
        data: { revokedAt: ctx.now, revokeReason: 'replaced' },
      });
      return result;
    });
  try {
    return await register();
  } catch (error) {
    if (!isUniqueViolation(error)) throw error;
  }
  // X-19: the same device registered twice at the same moment: the second look finds this person's own row.
  // Only an address that still cannot be written belongs to another account.
  try {
    return await register();
  } catch (error) {
    if (isUniqueViolation(error)) throw new AppError('PUSH_DEVICE_TAKEN', 409, 'This browser is registered for push with another account.');
    throw error;
  }
}

/** This device no longer allows push (switched off on COM-08, or the browser withdrew it). */
export async function revokePushSubscription(ctx: AuthContext, id: string): Promise<void> {
  if (ctx.viewAs) throw readOnly();
  await withScope(scopeOf(ctx), async (tx) => {
    const row = await tx.pushSubscription.findFirst({ where: { id, userId: ctx.principal.userId }, select: { revokedAt: true } });
    if (!row) throw notFound();
    if (!row.revokedAt) await tx.pushSubscription.update({ where: { id }, data: { revokedAt: ctx.now, revokeReason: 'switched off' } });
  });
}

/** PS-2: the device reports pushes as received. Only the person's own sent deliveries change. */
export async function markPushReceived(userId: string, deliveryIds: string[], now: Date = new Date()): Promise<{ delivered: number }> {
  if (deliveryIds.length === 0) return { delivered: 0 };
  const done = await withScope({ kind: 'units', unitIds: [], userId }, (tx) =>
    tx.notificationDelivery.updateMany({
      where: { id: { in: deliveryIds }, userId, state: 'SENT' },
      data: { state: 'DELIVERED', deliveredAt: now },
    }),
  );
  return { delivered: done.count };
}

/** For the Info Board (COM-07 "bundle pending"): how many messages wait for a push, and until when. */
export async function waitingPushes(ctx: AuthContext): Promise<{ mode: PushMode; waiting: number; at: string | null }> {
  return withScope(scopeOf(ctx), async (tx) => {
    const rules = await deliveryRules(tx, ctx.now);
    const choice = await pushChoiceOf(tx, ctx.principal.userId, rules);
    const rows = await tx.notificationDelivery.findMany({
      where: { userId: ctx.principal.userId, channel: 'PUSH', state: { in: ['QUEUED_BUNDLE', 'HELD_QUIET_HOURS'] } },
      select: { notificationId: true, dueAt: true },
      orderBy: { dueAt: 'asc' },
    });
    return { mode: choice.mode, waiting: new Set(rows.map((row) => row.notificationId)).size, at: rows[0]?.dueAt.toISOString() ?? null };
  });
}
