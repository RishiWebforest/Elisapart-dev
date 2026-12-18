// Sending the pushes whose time has come (slice 2b, rules NT-6, NT-7, PS-1, PS-2). The jobs
// `notifications.push` (one person, "immediately") and `notifications.tick` (every minute: the end of
// the quiet period, bundle slots, retries) both run `sendDuePushes`.
//
// Two steps so no network call runs inside a transaction (AGENT.md §4):
// 1. Claim: the due deliveries are locked (`FOR UPDATE SKIP LOCKED`, so two runs at once never take the
//    same row), checked against PS-1 and marked SENT; one push per device is prepared, a single
//    message with its own text, several as one "n new messages" (a bundle, or what waited through the
//    quiet period).
// 2. Send each push, then record the answer: success; "gone" ends the subscription; a failure is
//    retried later and after the last attempt the delivery is FAILED.
// A run that dies between the steps leaves its deliveries SENT without a push: at most once, never twice.
import { Prisma } from '../../generated/prisma/client';
import { systemScope, withScope, type Tx } from '../../db/scope';
import { captureError } from '../error-log/capture';
import { logger } from '../logger';
import { newId } from '../ids';
import { isAppError, NotSetUpError } from '../errors';
import { buildAuthContext } from '../rights/engine/context';
import { EVENT_TYPES, renderNotification } from './events';
import { canSeeRecord } from './fanout.service';
import { fireDueReminders, reminderStillApplies } from './reminders.service';
import { notificationHref } from './infoboard.service';
import { pushTransport, type PushMessage, type PushTarget } from './push-transport';
import { languageRows, offeredAmong } from '../languages/offered';
import { languageIn } from '../languages/text';
import { NOTIFICATION_SETTINGS } from '../settings/catalogue';
import { getSetting } from '../settings/settings.service';
import { notifyOnce } from './notify';
import { isPushAddress } from './preferences.service';

/** Attempts per delivery before it is FAILED, and the wait before each retry (minutes). */
const RETRY_MINUTES = [1, 5];
const MAX_ATTEMPTS = RETRY_MINUTES.length + 1;
/** Deliveries one run takes; the next run takes the rest. */
const BATCH = 500;
/** Pushes on their way at the same moment (PS-3). */
const SEND_AT_ONCE = 8;

const SCOPE = 'notifications: send pushes';

const summaryText = { de: (n: number) => `${n} neue Nachrichten`, en: (n: number) => `${n} new messages` };

interface Prepared {
  subscriptionId: string;
  target: PushTarget;
  message: PushMessage;
}

type Claimed = Awaited<ReturnType<typeof loadClaimed>>[number];

async function loadClaimed(tx: Tx, ids: string[]) {
  return tx.notificationDelivery.findMany({
    where: { id: { in: ids } },
    select: {
      id: true,
      userId: true,
      state: true,
      dueAt: true,
      notification: { select: { id: true, eventTypeKey: true, entityType: true, entityId: true, params: true, readAt: true } },
      pushSubscription: {
        select: {
          id: true,
          endpoint: true,
          p256dh: true,
          authSecret: true,
          revokedAt: true,
          deviceId: true,
          device: { select: { revokedAt: true } },
        },
      },
      user: { select: { status: true, locale: true } },
    },
    orderBy: [{ dueAt: 'asc' }, { id: 'asc' }],
  });
}

const skip = (tx: Tx, ids: string[], reason: string) =>
  tx.notificationDelivery.updateMany({ where: { id: { in: ids } }, data: { state: 'SKIPPED', lastError: reason } });

/** PS-1: is the subscription still to be used, and if not, why. */
async function stopReason(tx: Tx, first: Claimed, now: Date): Promise<{ reason: string; revoke: boolean } | null> {
  const subscription = first.pushSubscription;
  if (!subscription) return { reason: 'no device', revoke: false };
  if (subscription.revokedAt) return { reason: 'device no longer allows push', revoke: false };
  if (first.user.status !== 'ACTIVE') return { reason: 'account not active', revoke: true };
  if (subscription.device.revokedAt) return { reason: 'device removed', revoke: true };
  // Review 05, F-38: the host is checked again when sending: a host taken off the list is not reached.
  if (!isPushAddress(subscription.endpoint, await getSetting(tx, NOTIFICATION_SETTINGS.pushAllowedHosts, { at: now })))
    return { reason: 'push service no longer allowed', revoke: true };
  const open = await tx.session.count({
    where: { userId: first.userId, deviceId: subscription.deviceId, endedAt: null, absoluteExpiresAt: { gt: now } },
  });
  // Signed out there: no push, but the device keeps its permission for the next sign-in.
  if (open === 0) return { reason: 'no open session on the device', revoke: false };
  // Review 06, F-21 (PS-3): signing out and in again on more browsers than allowed leaves each address in
  // place; only the newest ones up to the limit, on devices with an open session, are reached.
  const limit = await getSetting(tx, NOTIFICATION_SETTINGS.pushMaxDevicesPerAccount, { at: now });
  const reached = await tx.pushSubscription.findMany({
    where: {
      userId: first.userId,
      revokedAt: null,
      device: { revokedAt: null, sessions: { some: { userId: first.userId, endedAt: null, absoluteExpiresAt: { gt: now } } } },
    },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: limit,
    select: { id: true },
  });
  if (!reached.some((row) => row.id === subscription.id)) return { reason: 'more devices with push than allowed', revoke: false };
  return null;
}

function messageOf(rows: Claimed[], locale: string): Omit<PushMessage, 'deliveryIds'> {
  const notifications = [...new Map(rows.map((row) => [row.notification.id, row.notification])).values()];
  const lang = languageIn(summaryText, locale);
  const [only] = notifications;
  if (notifications.length === 1 && only) {
    const text = renderNotification(only.eventTypeKey, (only.params ?? {}) as Record<string, unknown>, lang);
    // NT-7: the push says only what its event type allows on a locked phone.
    return { title: 'Elisapart', body: text.push, url: notificationHref(only) ?? '/inbox', tag: only.id };
  }
  return { title: 'Elisapart', body: summaryText[lang](notifications.length), url: '/inbox', tag: 'elisapart-bundle' };
}

/**
 * NT-12 (review 04, F-22): a message that waited (the quiet hours, a bundle) is sent only if the person can
 * still open its record. Asked as the fan-out asked it, with the person's rights of now; outside a
 * transaction, as every look at a person's rights (AGENT.md §4). A message that goes out at once was
 * checked a moment ago by the fan-out.
 */
async function skipWithoutAccess(
  channel: 'PUSH' | 'EMAIL',
  now: Date,
  userId: string | undefined,
  /** Review 06, F-14: deliveries whose check failed in an unexpected way; this run sends none of them. */
  unchecked: Set<string> = new Set(),
): Promise<number> {
  const waited = await withScope(systemScope(SCOPE), (tx) =>
    tx.notificationDelivery.findMany({
      where: {
        channel,
        state: { in: ['HELD_QUIET_HOURS', 'QUEUED_BUNDLE'] },
        dueAt: { lte: now },
        ...(userId ? { userId } : {}),
        ...(unchecked.size > 0 ? { id: { notIn: [...unchecked] } } : {}),
      },
      select: { id: true, userId: true, notification: { select: { entityType: true, entityId: true, eventTypeKey: true, params: true } } },
      orderBy: [{ dueAt: 'asc' }, { id: 'asc' }],
      take: BATCH,
    }),
  );
  // Review 07, F-15: the check is the fan-out's for this event (a department head's waiting access is asked
  // under the rights right, and only while the head stands), so the event and its values go with the record.
  const groups = new Map<
    string,
    { userId: string; recordType: string; recordId: string; event: string; params: Record<string, string | number | null>; ids: string[] }
  >();
  for (const row of waited) {
    const key = `${row.userId}:${row.notification.entityType}:${row.notification.entityId}:${row.notification.eventTypeKey}`;
    const group = groups.get(key) ?? {
      userId: row.userId,
      recordType: row.notification.entityType,
      recordId: row.notification.entityId,
      event: row.notification.eventTypeKey,
      params: (row.notification.params ?? {}) as Record<string, string | number | null>,
      ids: [],
    };
    group.ids.push(row.id);
    groups.set(key, group);
  }
  let skipped = 0;
  const contexts = new Map<string, Awaited<ReturnType<typeof buildAuthContext>> | null>();
  for (const group of groups.values()) {
    if (!contexts.has(group.userId)) {
      contexts.set(
        group.userId,
        await buildAuthContext(group.userId, { now }).catch((error: unknown) => {
          // An account that cannot sign in any more, or whose rights cannot be built, sees nothing.
          if (isAppError(error)) return null;
          throw error;
        }),
      );
    }
    const ctx = contexts.get(group.userId);
    // Review 05, F-38: one message whose check fails in an unexpected way is kept as an error and held back;
    // the others go on.
    let sees: boolean;
    try {
      sees = Boolean(ctx && (await canSeeRecord(ctx, group)));
    } catch (error) {
      logger.error({ err: error, deliveries: group.ids }, 'notifications: a waiting message could not be checked');
      await captureError({ source: 'JOB', route: 'notifications.tick', error, userId: group.userId, unitId: null });
      // Review 06, F-14 (NT-12): held back for this run, not sent unchecked; the next run asks again.
      // Review 07, F-19: each failed check counts as a try; after the usual number of tries the message is
      // given up (`FAILED`) instead of waiting for ever.
      for (const id of group.ids) unchecked.add(id);
      await withScope(systemScope(SCOPE), async (tx) => {
        await tx.notificationDelivery.updateMany({ where: { id: { in: group.ids } }, data: { attempts: { increment: 1 } } });
        await tx.notificationDelivery.updateMany({
          where: { id: { in: group.ids }, attempts: { gte: MAX_ATTEMPTS }, state: { in: ['HELD_QUIET_HOURS', 'QUEUED_BUNDLE'] } },
          data: { state: 'FAILED', lastError: 'the access check failed every time' },
        });
      });
      continue;
    }
    if (sees) continue;
    const done = await withScope(systemScope(SCOPE), (tx) =>
      tx.notificationDelivery.updateMany({
        where: { id: { in: group.ids }, state: { in: ['HELD_QUIET_HOURS', 'QUEUED_BUNDLE'] } },
        data: { state: 'SKIPPED', lastError: 'no access to the record any more' },
      }),
    );
    skipped += done.count;
  }
  return skipped;
}

/** Step 1. Returns the pushes to send. */
async function claim(
  now: Date,
  userId: string | undefined,
  unchecked: Set<string> = new Set(),
): Promise<{ claimed: number; pushes: Prepared[] }> {
  // LG-7: a push is in the person's language while it is offered, else German. Read before the transaction.
  const languages = await languageRows();
  return withScope(systemScope(SCOPE), async (tx) => {
    const locked = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM notification_deliveries
       WHERE channel = 'PUSH' AND state IN ('PENDING', 'HELD_QUIET_HOURS', 'QUEUED_BUNDLE') AND due_at <= ${now}
         ${userId ? Prisma.sql`AND user_id = ${userId}::uuid` : Prisma.empty}
         ${unchecked.size > 0 ? Prisma.sql`AND NOT (id = ANY(${[...unchecked]}::uuid[]))` : Prisma.empty}
       ORDER BY due_at, id
       LIMIT ${BATCH}
       FOR UPDATE SKIP LOCKED`;
    if (locked.length === 0) return { claimed: 0, pushes: [] };
    const rows = await loadClaimed(
      tx,
      locked.map((row) => row.id),
    );

    // One push per device: group by subscription.
    const bySubscription = new Map<string, Claimed[]>();
    for (const row of rows) {
      const key = row.pushSubscription?.id ?? `none:${row.id}`;
      bySubscription.set(key, [...(bySubscription.get(key) ?? []), row]);
    }

    const prepared: Prepared[] = [];
    const bundles = new Map<string, string>();
    for (const group of bySubscription.values()) {
      const [first] = group;
      if (!first) continue;
      const ids = group.map((row) => row.id);
      const stop = await stopReason(tx, first, now);
      if (stop) {
        await skip(tx, ids, stop.reason);
        if (stop.revoke && first.pushSubscription) {
          await tx.pushSubscription.updateMany({
            where: { id: first.pushSubscription.id, revokedAt: null },
            data: { revokedAt: now, revokeReason: stop.reason },
          });
        }
        continue;
      }
      // Already read on another device or on the Info Board: nothing to push for those (no stale push).
      const unread = group.filter((row) => row.notification.readAt === null);
      const read = group.filter((row) => row.notification.readAt !== null);
      if (read.length > 0)
        await skip(
          tx,
          read.map((row) => row.id),
          'already read',
        );
      if (unread.length === 0) continue;

      // A bundle is one row per person and slot, shared by their devices (NT-6).
      let bundleId: string | null = null;
      if (unread.some((row) => row.state === 'QUEUED_BUNDLE')) {
        const slotAt = unread.reduce((min, row) => (row.dueAt < min ? row.dueAt : min), unread[0]?.dueAt ?? first.dueAt);
        const key = `${first.userId}:${slotAt.toISOString()}`;
        bundleId = bundles.get(key) ?? null;
        if (!bundleId) {
          await tx.pushBundle.createMany({
            data: { id: newId(), userId: first.userId, slotAt, itemCount: new Set(unread.map((row) => row.notification.id)).size },
            skipDuplicates: true,
          });
          const bundle = await tx.pushBundle.findUniqueOrThrow({
            where: { userId_slotAt: { userId: first.userId, slotAt } },
            select: { id: true },
          });
          bundleId = bundle.id;
          bundles.set(key, bundleId);
        }
      }
      const unreadIds = unread.map((row) => row.id);
      await tx.notificationDelivery.updateMany({
        where: { id: { in: unreadIds } },
        data: { state: 'SENT', sentAt: now, attempts: { increment: 1 }, pushBundleId: bundleId },
      });
      const subscription = first.pushSubscription;
      if (!subscription) continue;
      prepared.push({
        subscriptionId: subscription.id,
        target: { endpoint: subscription.endpoint, p256dh: subscription.p256dh, auth: subscription.authSecret },
        message: { ...messageOf(unread, offeredAmong(languages, first.user.locale)), deliveryIds: unreadIds },
      });
    }
    return { claimed: locked.length, pushes: prepared };
  });
}

/** Step 2's bookkeeping for one push. */
async function record(
  push: Prepared,
  result: Awaited<ReturnType<ReturnType<typeof pushTransport>['send']>>,
  now: Date,
): Promise<'sent' | 'gone' | 'retry' | 'failed'> {
  return withScope(systemScope(SCOPE), async (tx) => {
    if (result.ok) {
      await tx.pushSubscription.update({
        where: { id: push.subscriptionId },
        data: { lastSuccessAt: now, failureCount: 0, firstFailureAt: null },
      });
      return 'sent';
    }
    if (result.gone) {
      await tx.pushSubscription.updateMany({
        where: { id: push.subscriptionId, revokedAt: null },
        data: { revokedAt: now, revokeReason: 'gone' },
      });
      await tx.notificationDelivery.updateMany({
        where: { id: { in: push.message.deliveryIds } },
        data: { state: 'FAILED', lastError: result.error },
      });
      return 'gone';
    }
    const failing = await tx.pushSubscription.update({
      where: { id: push.subscriptionId },
      data: { failureCount: { increment: 1 } },
      select: { failureCount: true },
    });
    // PS-3: an address that failed this often in a row is taken out, so it no longer costs every run a wait.
    // The device registers again when the person next opens the portal there. Review 05, F-38: only once
    // it has not worked for a day (a short outage of a push service takes nothing out), and the person is told.
    // Review 06, F-22: "a day" counts from the first failure after the last success, not from that success:
    // an address quiet for weeks and then down for a moment is not taken out.
    await tx.pushSubscription.updateMany({ where: { id: push.subscriptionId, firstFailureAt: null }, data: { firstFailureAt: now } });
    const since = await tx.pushSubscription.findUniqueOrThrow({
      where: { id: push.subscriptionId },
      select: { firstFailureAt: true, createdAt: true, userId: true },
    });
    const quietSince = since.firstFailureAt ?? now;
    if (
      failing.failureCount >= (await getSetting(tx, NOTIFICATION_SETTINGS.pushRevokeAfterFailures, { at: now })) &&
      now.getTime() - quietSince.getTime() >= 86_400_000
    ) {
      await tx.pushSubscription.updateMany({
        where: { id: push.subscriptionId, revokedAt: null },
        data: { revokedAt: now, revokeReason: `failed ${failing.failureCount} times in a row` },
      });
      await notifyOnce(tx, {
        event: 'account.push.device-removed',
        recordType: 'User',
        recordId: since.userId,
        unitId: null,
        recipients: { users: [since.userId] },
        actorUserId: null,
        params: {},
        dedupeKey: `account.push.device-removed:${push.subscriptionId}`,
      });
      await tx.notificationDelivery.updateMany({
        where: { id: { in: push.message.deliveryIds } },
        data: { state: 'FAILED', lastError: result.error },
      });
      return 'failed';
    }
    const rows = await tx.notificationDelivery.findMany({
      where: { id: { in: push.message.deliveryIds } },
      select: { id: true, attempts: true },
    });
    let outcome: 'retry' | 'failed' = 'retry';
    for (const row of rows) {
      if (row.attempts >= MAX_ATTEMPTS) {
        outcome = 'failed';
        await tx.notificationDelivery.update({ where: { id: row.id }, data: { state: 'FAILED', lastError: result.error } });
      } else {
        const wait = RETRY_MINUTES[row.attempts - 1] ?? RETRY_MINUTES[RETRY_MINUTES.length - 1] ?? 5;
        await tx.notificationDelivery.update({
          where: { id: row.id },
          data: { state: 'PENDING', sentAt: null, dueAt: new Date(now.getTime() + wait * 60_000), lastError: result.error },
        });
      }
    }
    return outcome;
  });
}

export interface SendResult {
  pushes: number;
  sent: number;
  gone: number;
  retry: number;
  failed: number;
}

const ASK_AGAIN = EVENT_TYPES.filter((event) => event.askAgainBeforeSending).map((event) => event.key);

/**
 * Review 10 F-03: a push of a reminder that must still apply (`askAgainBeforeSending`) is skipped when its module says
 * it no longer does (the person clocked meanwhile). Asked right before the claim, for every due one, waited or not.
 */
async function skipNoLongerApplying(now: Date, userId: string | undefined, unchecked: Set<string>): Promise<number> {
  if (ASK_AGAIN.length === 0) return 0;
  const due = await withScope(systemScope(SCOPE), (tx) =>
    tx.notificationDelivery.findMany({
      where: {
        channel: 'PUSH',
        state: { in: ['PENDING', 'HELD_QUIET_HOURS', 'QUEUED_BUNDLE'] },
        dueAt: { lte: now },
        notification: { eventTypeKey: { in: ASK_AGAIN } },
        ...(userId ? { userId } : {}),
        ...(unchecked.size > 0 ? { id: { notIn: [...unchecked] } } : {}),
      },
      select: { id: true, notification: { select: { dedupeKey: true } } },
      take: BATCH,
    }),
  );
  let skipped = 0;
  for (const row of due) {
    let reason: string | null;
    try {
      reason = await reminderStillApplies(row.notification.dedupeKey, now);
    } catch (error) {
      logger.error({ err: error, delivery: row.id }, 'notifications: a reminder could not be asked again');
      await captureError({ source: 'JOB', route: 'notifications.tick', error, unitId: null });
      unchecked.add(row.id);
      continue;
    }
    if (reason === null) continue;
    const done = await withScope(systemScope(SCOPE), (tx) =>
      tx.notificationDelivery.updateMany({
        where: { id: row.id, state: { in: ['PENDING', 'HELD_QUIET_HOURS', 'QUEUED_BUNDLE'] } },
        data: { state: 'SKIPPED', lastError: `no longer applies: ${reason}` },
      }),
    );
    skipped += done.count;
  }
  return skipped;
}

/** Sends the due pushes, of one person or of everyone. Safe to run twice at once. */
export async function sendDuePushes(options: { userId?: string; now?: Date } = {}): Promise<SendResult> {
  const now = options.now ?? new Date();
  const transport = pushTransport();
  const result: SendResult = { pushes: 0, sent: 0, gone: 0, retry: 0, failed: 0 };
  const unchecked = new Set<string>();
  for (;;) {
    await skipWithoutAccess('PUSH', now, options.userId, unchecked);
    await skipNoLongerApplying(now, options.userId, unchecked);
    const { claimed, pushes } = await claim(now, options.userId, unchecked);
    if (claimed === 0) break;
    // PS-3: several at a time, so one address that does not answer delays only its own place in the line.
    let next = 0;
    const lane = async () => {
      for (let push = pushes[next++]; push; push = pushes[next++]) {
        const answer = await transport.send(push.target, push.message).catch((error: unknown) => ({
          ok: false as const,
          gone: false,
          error: error instanceof Error ? error.message : String(error),
        }));
        result[await record(push, answer, now)] += 1;
      }
    };
    // eslint-disable-next-line no-restricted-syntax -- not inside a transaction: pushes go out side by side, each records its own answer
    await Promise.all(Array.from({ length: Math.min(SEND_AT_ONCE, pushes.length) }, lane));
    result.pushes += pushes.length;
  }
  if (result.pushes > 0) logger.debug({ ...result, transport: transport.name }, 'pushes sent');
  return result;
}

// ── E-mail for the office accounts (NT-4) ──────────────────────────────────

/** NT-12: a subject is one line: a line break in a record's text would start a new header line of the e-mail. */
const subjectOf = (title: string) => `ELISAPART: ${title}`.replace(/[\r\n\u2028\u2029]+/g, ' ').trim();

const mailText = {
  de: (p: { name: string; title: string; line: string; link: string }) => ({
    subject: subjectOf(p.title),
    text: `Hallo ${p.name},\n\n${p.title}\n${p.line}\n\nIm Portal ansehen:\n${p.link}\n\nDiese Nachricht steht auch im Info Board des Portals.\n\nELISAPART Portal`,
  }),
  en: (p: { name: string; title: string; line: string; link: string }) => ({
    subject: subjectOf(p.title),
    text: `Hello ${p.name},\n\n${p.title}\n${p.line}\n\nOpen it in the portal:\n${p.link}\n\nThis message is also on the portal's Info Board.\n\nELISAPART portal`,
  }),
};

const origin = () => (process.env.APP_ORIGIN ?? 'http://localhost:3000').replace(/\/$/, '');

/** While an e-mail is on its way to the mail service, no other run takes it (minutes). */
const EMAIL_IN_FLIGHT_MINUTES = 10;

/**
 * Sends the due e-mails, of one person or of everyone (NT-4, NT-11).
 *
 * An e-mail is marked sent after the mail service took it (review 04, F-06), never before: a run that
 * dies in between, or a mail service that is not there, leaves the e-mail due. Claiming only moves its
 * time a few minutes on, so two runs at once do not both send it; a failure sets the next try, and after
 * the last one the delivery is FAILED. So an e-mail can in a rare case go out twice (the run died right
 * after sending), and is never lost silently.
 */
export async function sendDueEmails(
  options: { userId?: string; now?: Date } = {},
): Promise<{ sent: number; failed: number; retry: number; skipped: number }> {
  const now = options.now ?? new Date();
  const result = { sent: 0, failed: 0, retry: 0, skipped: 0 };
  // Asked first: without a mail service nothing is claimed.
  const { mailTransport } = await import('../mail/transport');
  const transport = mailTransport();
  // LG-7: an e-mail is in the person's language while it is offered, else German.
  const languages = await languageRows();
  const unchecked = new Set<string>();
  for (;;) {
    result.skipped += await skipWithoutAccess('EMAIL', now, options.userId, unchecked);
    const claimed = await withScope(systemScope('notifications: send e-mails'), async (tx) => {
      const locked = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT id FROM notification_deliveries
         WHERE channel = 'EMAIL' AND state IN ('PENDING', 'HELD_QUIET_HOURS') AND due_at <= ${now}
           ${options.userId ? Prisma.sql`AND user_id = ${options.userId}::uuid` : Prisma.empty}
           ${unchecked.size > 0 ? Prisma.sql`AND NOT (id = ANY(${[...unchecked]}::uuid[]))` : Prisma.empty}
         ORDER BY due_at, id
         LIMIT ${BATCH}
           FOR UPDATE SKIP LOCKED`;
      const rows = await tx.notificationDelivery.findMany({
        where: { id: { in: locked.map((row) => row.id) } },
        select: {
          id: true,
          toAddress: true,
          notification: { select: { eventTypeKey: true, entityType: true, entityId: true, params: true } },
          user: { select: { status: true, locale: true, displayName: true } },
        },
      });
      const mails: Array<{ id: string; to: string; subject: string; text: string }> = [];
      for (const row of rows) {
        if (row.user.status !== 'ACTIVE' || !row.toAddress) {
          await skip(tx, [row.id], 'account not active');
          result.skipped += 1;
          continue;
        }
        const lang = languageIn(mailText, offeredAmong(languages, row.user.locale));
        const text = renderNotification(row.notification.eventTypeKey, (row.notification.params ?? {}) as Record<string, unknown>, lang);
        const mail = mailText[lang]({
          name: row.user.displayName,
          title: text.title,
          line: text.line,
          link: `${origin()}${notificationHref(row.notification) ?? '/inbox'}`,
        });
        await tx.notificationDelivery.update({
          where: { id: row.id },
          data: { dueAt: new Date(now.getTime() + EMAIL_IN_FLIGHT_MINUTES * 60_000), attempts: { increment: 1 } },
        });
        mails.push({ id: row.id, to: row.toAddress, ...mail });
      }
      return { count: locked.length, mails };
    });
    if (claimed.count === 0) break;
    for (const mail of claimed.mails) {
      let problem: string | null = null;
      try {
        await transport.send({ to: mail.to, subject: mail.subject, text: mail.text });
      } catch (error) {
        problem = error instanceof Error ? error.message : String(error);
      }
      await withScope(systemScope('notifications: send e-mails'), async (tx) => {
        if (problem === null) {
          await tx.notificationDelivery.update({ where: { id: mail.id }, data: { state: 'SENT', sentAt: now, lastError: null } });
          result.sent += 1;
          return;
        }
        const row = await tx.notificationDelivery.findUniqueOrThrow({ where: { id: mail.id }, select: { attempts: true } });
        if (row.attempts >= MAX_ATTEMPTS) {
          await tx.notificationDelivery.update({ where: { id: mail.id }, data: { state: 'FAILED', lastError: problem } });
          result.failed += 1;
        } else {
          const wait = RETRY_MINUTES[row.attempts - 1] ?? RETRY_MINUTES[RETRY_MINUTES.length - 1] ?? 5;
          await tx.notificationDelivery.update({
            where: { id: mail.id },
            data: { dueAt: new Date(now.getTime() + wait * 60_000), lastError: problem },
          });
          result.retry += 1;
        }
      });
    }
  }
  return result;
}

export interface TickResult {
  reminders: Awaited<ReturnType<typeof fireDueReminders>> | StepOutcome;
  push: SendResult | StepOutcome;
  email: Awaited<ReturnType<typeof sendDueEmails>> | StepOutcome;
}
/** A step that did not run to its end: its service is not set up (skipped), or it failed. */
export type StepOutcome = { skipped: string } | { failed: string };

/**
 * NT-11 (review 04, F-06), the job `notifications.tick`, every minute: reminders, pushes, e-mails. Each
 * step runs whatever the others do. A step whose service is not set up is skipped and named in the run's
 * result; a step that fails is kept as an error on System status and named too. The job itself does not
 * fail for one step, so the next minute runs all three again.
 */
export async function runNotificationTick(now: Date = new Date()): Promise<TickResult> {
  return {
    reminders: await step('notifications.tick', 'reminders', () => fireDueReminders({ now })),
    push: await step('notifications.tick', 'push', () => sendDuePushes({ now })),
    email: await step('notifications.tick', 'email', () => sendDueEmails({ now })),
  };
}

/** The job `notifications.push`: one person's messages that go out at once. The same rule: each step by itself. */
export async function sendDueFor(userId: string, now: Date = new Date()): Promise<Pick<TickResult, 'push' | 'email'>> {
  return {
    push: await step('notifications.push', 'push', () => sendDuePushes({ userId, now })),
    email: await step('notifications.push', 'email', () => sendDueEmails({ userId, now })),
  };
}

async function step<T>(job: string, name: string, run: () => Promise<T>): Promise<T | StepOutcome> {
  try {
    return await run();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (error instanceof NotSetUpError) return { skipped: message };
    logger.error({ job, step: name, err: error }, 'notifications: a step of the job failed');
    await captureError({ source: 'JOB', route: `${job}:${name}`, error });
    return { failed: message };
  }
}
