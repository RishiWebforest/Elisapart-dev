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
import { logger } from '../logger';
import { newId } from '../ids';
import { renderNotification } from './events';
import { notificationHref } from './infoboard.service';
import { pushTransport, type PushMessage, type PushTarget } from './push-transport';
import { languageIn } from '../languages/text';

/** Attempts per delivery before it is FAILED, and the wait before each retry (minutes). */
const RETRY_MINUTES = [1, 5];
const MAX_ATTEMPTS = RETRY_MINUTES.length + 1;
/** Deliveries one run takes; the next run takes the rest. */
const BATCH = 500;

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
  const open = await tx.session.count({
    where: { userId: first.userId, deviceId: subscription.deviceId, endedAt: null, absoluteExpiresAt: { gt: now } },
  });
  // Signed out there: no push, but the device keeps its permission for the next sign-in.
  if (open === 0) return { reason: 'no open session on the device', revoke: false };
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

/** Step 1. Returns the pushes to send. */
async function claim(now: Date, userId: string | undefined): Promise<{ claimed: number; pushes: Prepared[] }> {
  return withScope(systemScope(SCOPE), async (tx) => {
    const locked = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM notification_deliveries
       WHERE channel = 'PUSH' AND state IN ('PENDING', 'HELD_QUIET_HOURS', 'QUEUED_BUNDLE') AND due_at <= ${now}
         ${userId ? Prisma.sql`AND user_id = ${userId}::uuid` : Prisma.empty}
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
        message: { ...messageOf(unread, first.user.locale), deliveryIds: unreadIds },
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
      await tx.pushSubscription.update({ where: { id: push.subscriptionId }, data: { lastSuccessAt: now, failureCount: 0 } });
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
    await tx.pushSubscription.update({ where: { id: push.subscriptionId }, data: { failureCount: { increment: 1 } } });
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

/** Sends the due pushes, of one person or of everyone. Safe to run twice at once. */
export async function sendDuePushes(options: { userId?: string; now?: Date } = {}): Promise<SendResult> {
  const now = options.now ?? new Date();
  const transport = pushTransport();
  const result: SendResult = { pushes: 0, sent: 0, gone: 0, retry: 0, failed: 0 };
  for (;;) {
    const { claimed, pushes } = await claim(now, options.userId);
    if (claimed === 0) break;
    for (const push of pushes) {
      const answer = await transport.send(push.target, push.message);
      result[await record(push, answer, now)] += 1;
    }
    result.pushes += pushes.length;
  }
  if (result.pushes > 0) logger.debug({ ...result, transport: transport.name }, 'pushes sent');
  return result;
}

// ── E-mail for the office accounts (NT-4) ──────────────────────────────────

const mailText = {
  de: (p: { name: string; title: string; line: string; link: string }) => ({
    subject: `ELISAPART: ${p.title}`,
    text: `Hallo ${p.name},\n\n${p.title}\n${p.line}\n\nIm Portal ansehen:\n${p.link}\n\nDiese Nachricht steht auch im Info Board des Portals.\n\nELISAPART Portal`,
  }),
  en: (p: { name: string; title: string; line: string; link: string }) => ({
    subject: `ELISAPART: ${p.title}`,
    text: `Hello ${p.name},\n\n${p.title}\n${p.line}\n\nOpen it in the portal:\n${p.link}\n\nThis message is also on the portal's Info Board.\n\nELISAPART portal`,
  }),
};

const origin = () => (process.env.APP_ORIGIN ?? 'http://localhost:3000').replace(/\/$/, '');

/** Sends the due e-mails, of one person or of everyone: claimed and marked sent first, then sent; a failure retries, then FAILED. */
export async function sendDueEmails(
  options: { userId?: string; now?: Date } = {},
): Promise<{ sent: number; failed: number; retry: number; skipped: number }> {
  const now = options.now ?? new Date();
  const result = { sent: 0, failed: 0, retry: 0, skipped: 0 };
  for (;;) {
    const claimed = await withScope(systemScope('notifications: send e-mails'), async (tx) => {
      const locked = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT id FROM notification_deliveries
         WHERE channel = 'EMAIL' AND state IN ('PENDING', 'HELD_QUIET_HOURS') AND due_at <= ${now}
           ${options.userId ? Prisma.sql`AND user_id = ${options.userId}::uuid` : Prisma.empty}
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
        const lang = languageIn(mailText, row.user.locale);
        const text = renderNotification(row.notification.eventTypeKey, (row.notification.params ?? {}) as Record<string, unknown>, lang);
        const mail = mailText[lang]({
          name: row.user.displayName,
          title: text.title,
          line: text.line,
          link: `${origin()}${notificationHref(row.notification) ?? '/inbox'}`,
        });
        await tx.notificationDelivery.update({ where: { id: row.id }, data: { state: 'SENT', sentAt: now, attempts: { increment: 1 } } });
        mails.push({ id: row.id, to: row.toAddress, ...mail });
      }
      return { count: locked.length, mails };
    });
    if (claimed.count === 0) break;
    const { mailTransport } = await import('../mail/transport');
    const transport = mailTransport();
    for (const mail of claimed.mails) {
      try {
        await transport.send({ to: mail.to, subject: mail.subject, text: mail.text });
        result.sent += 1;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        await withScope(systemScope('notifications: send e-mails'), async (tx) => {
          const row = await tx.notificationDelivery.findUniqueOrThrow({ where: { id: mail.id }, select: { attempts: true } });
          if (row.attempts >= MAX_ATTEMPTS) {
            await tx.notificationDelivery.update({ where: { id: mail.id }, data: { state: 'FAILED', lastError: message } });
            result.failed += 1;
          } else {
            const wait = RETRY_MINUTES[row.attempts - 1] ?? RETRY_MINUTES[RETRY_MINUTES.length - 1] ?? 5;
            await tx.notificationDelivery.update({
              where: { id: mail.id },
              data: { state: 'PENDING', sentAt: null, dueAt: new Date(now.getTime() + wait * 60_000), lastError: message },
            });
            result.retry += 1;
          }
        });
      }
    }
  }
  return result;
}
