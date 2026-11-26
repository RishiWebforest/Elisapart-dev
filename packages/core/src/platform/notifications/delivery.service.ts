// The deliveries of a new message (slice 2b, rules NT-3, NT-5, NT-6): one push per device that allows
// it, unless the person switched the message's group off; the time it goes out follows the quiet
// period and the person's choice (immediately or bundled). Runs in the fan-out's transaction.
import type { Tx } from '../../db/scope';
import { newId } from '../ids';
import { enqueue, QUEUES } from '../jobs';
import { NOTIFICATION_SETTINGS } from '../settings/catalogue';
import { getSetting } from '../settings/settings.service';
import { NOTIFICATION_GROUPS, type EventTypeDef } from './events';
import { planPush, type BundleRule, type PushMode, type QuietPeriod } from './schedule';

export interface DeliveryRules {
  quiet: QuietPeriod;
  bundle: BundleRule;
  defaultMode: PushMode;
}

/** The central values in effect at an instant. */
export async function deliveryRules(tx: Tx, at: Date): Promise<DeliveryRules> {
  const s = NOTIFICATION_SETTINGS;
  return {
    quiet: { start: await getSetting(tx, s.quietStart, { at }), end: await getSetting(tx, s.quietEnd, { at }) },
    bundle: {
      intervalMinutes: await getSetting(tx, s.bundleIntervalMinutes, { at }),
      anchor: await getSetting(tx, s.bundleAnchor, { at }),
    },
    defaultMode: await getSetting(tx, s.defaultPushMode, { at }),
  };
}

export interface PushChoice {
  mode: PushMode;
  offGroups: string[];
}

/** The person's choice, or the central default for someone who never changed it. */
export async function pushChoiceOf(tx: Tx, userId: string, rules: DeliveryRules): Promise<PushChoice> {
  const row = await tx.notificationPreference.findUnique({ where: { userId }, select: { pushMode: true, pushOffGroups: true } });
  return { mode: row?.pushMode ?? rules.defaultMode, offGroups: row?.pushOffGroups ?? [] };
}

export interface PlanDeliveriesInput {
  notificationId: string;
  userId: string;
  event: EventTypeDef;
  now: Date;
}

/** Writes the deliveries of one message and queues the send of those due now. Returns how many. */
export async function planDeliveries(tx: Tx, input: PlanDeliveriesInput): Promise<number> {
  const { event, userId, now } = input;
  const rules = await deliveryRules(tx, now);
  const choice = await pushChoiceOf(tx, userId, rules);
  // NT-3: a group the person switched off gets the Info Board only; a mandatory group cannot be off.
  if (!NOTIFICATION_GROUPS[event.group].mandatory && choice.offGroups.includes(event.group)) return 0;
  const devices = await tx.pushSubscription.findMany({ where: { userId, revokedAt: null }, select: { id: true } });
  if (devices.length === 0) return 0;
  const plan = planPush({ now, mode: choice.mode, breaksQuiet: event.breaksQuietHours, quiet: rules.quiet, bundle: rules.bundle });
  await tx.notificationDelivery.createMany({
    data: devices.map((device) => ({
      id: newId(),
      notificationId: input.notificationId,
      userId,
      channel: 'PUSH' as const,
      state: plan.state,
      dueAt: plan.dueAt,
      pushSubscriptionId: device.id,
    })),
  });
  // Due now: sent by its own job at once; the rest waits for the minute tick.
  if (plan.state === 'PENDING') await enqueue(tx, QUEUES.notificationsPush, { userId });
  return devices.length;
}
