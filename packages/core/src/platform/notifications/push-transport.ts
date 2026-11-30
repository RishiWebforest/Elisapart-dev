// Sending a push behind one interface (slice 2b, plan "push faked at its edge"), as mail does:
// - `memory` keeps pushes for tests;
// - `log` writes one log line and sends nothing (development without keys);
// - `webpush` encrypts and sends through the browser's push service with the VAPID keys of the
//   environment (`pnpm push:keys` makes them).
// Without PUSH_TRANSPORT: `webpush` when the keys are set, else `log`; staging and production need the keys.
// Push texts are never logged (they can name a task).
// The package's types, written here (web-push 4 ships none); referenced so every app that compiles core sees them.
// eslint-disable-next-line @typescript-eslint/triple-slash-reference -- an ambient module cannot be imported
/// <reference path="../../types/web-push.d.ts" />
import { NotSetUpError } from '../errors';
import { logger } from '../logger';

export interface PushTarget {
  endpoint: string;
  p256dh: string;
  auth: string;
}

export interface PushMessage {
  title: string;
  body: string;
  /** Where a tap opens, inside the portal. */
  url: string;
  /** Replaces an earlier push with the same tag on the device. */
  tag: string;
  /** For the receipt (PS-2). */
  deliveryIds: string[];
}

export type PushResult = { ok: true } | { ok: false; gone: boolean; error: string };

export interface PushTransport {
  readonly name: string;
  send(target: PushTarget, message: PushMessage): Promise<PushResult>;
}

/** Pushes sent through the memory transport, newest last. Tests read and clear it. */
export const sentPushes: Array<{ target: PushTarget; message: PushMessage }> = [];

/** Tests: endpoints that answer like a push service would; `slow` answers after a moment (to see pushes go out side by side). */
export const pushAnswers = new Map<string, 'gone' | 'fail' | 'slow'>();
/** Tests: how many sends of the memory transport ran at the same moment, at most. */
export const pushLoad = { now: 0, peak: 0 };

const memoryTransport: PushTransport = {
  name: 'memory',
  async send(target, message) {
    const answer = pushAnswers.get(target.endpoint);
    if (answer === 'gone') return { ok: false, gone: true, error: 'push service: 410 Gone' };
    if (answer === 'fail') return { ok: false, gone: false, error: 'push service: 500' };
    if (answer === 'slow') {
      pushLoad.now += 1;
      pushLoad.peak = Math.max(pushLoad.peak, pushLoad.now);
      await new Promise((resolve) => setTimeout(resolve, 40));
      pushLoad.now -= 1;
    }
    sentPushes.push({ target, message });
    return { ok: true };
  },
};

const logTransport: PushTransport = {
  name: 'log',
  async send(target, message) {
    logger.info(
      { host: new URL(target.endpoint).host, deliveries: message.deliveryIds.length },
      'push not sent: no VAPID keys (development)',
    );
    return { ok: true };
  },
};

/** How long a push service keeps a push for a phone that is off (seconds). */
const TIME_TO_LIVE = 24 * 60 * 60;

function webPushTransport(keys: { publicKey: string; privateKey: string; subject: string }): PushTransport {
  return {
    name: 'webpush',
    async send(target, message) {
      // Loaded here: only the worker sends, and the web server never loads the package.
      const { sendNotification, WebPushError } = await import('web-push');
      try {
        await sendNotification({ endpoint: target.endpoint, keys: { p256dh: target.p256dh, auth: target.auth } }, JSON.stringify(message), {
          vapidDetails: { subject: keys.subject, publicKey: keys.publicKey, privateKey: keys.privateKey },
          TTL: TIME_TO_LIVE,
          urgency: 'normal',
          // PS-3: a push service that does not answer within 5 seconds counts as failed for this try.
          timeout: 5_000,
        });
        return { ok: true };
      } catch (error) {
        if (error instanceof WebPushError) {
          // 404 and 410: the subscription is gone for good (PS-1).
          const gone = error.statusCode === 404 || error.statusCode === 410;
          return { ok: false, gone, error: `push service: ${error.statusCode}` };
        }
        return { ok: false, gone: false, error: error instanceof Error ? error.message : String(error) };
      }
    },
  };
}

/** The public key the browser subscribes with; null without keys. */
export function vapidPublicKey(): string | null {
  return process.env.VAPID_PUBLIC_KEY?.trim() || null;
}

export function pushTransport(): PushTransport {
  const configured = process.env.PUSH_TRANSPORT;
  if (configured === 'memory') return memoryTransport;
  if (configured === 'log') return logTransport;
  const publicKey = vapidPublicKey();
  const privateKey = process.env.VAPID_PRIVATE_KEY?.trim();
  const subject = process.env.VAPID_SUBJECT?.trim();
  const keys = publicKey && privateKey && subject ? { publicKey, privateKey, subject } : null;
  if (configured === 'webpush' || (!configured && keys)) {
    if (!keys) throw new NotSetUpError('PUSH_TRANSPORT=webpush needs VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY and VAPID_SUBJECT');
    return webPushTransport(keys);
  }
  if (configured) throw new NotSetUpError(`unknown PUSH_TRANSPORT "${configured}"`);
  if (process.env.APP_ENV === 'production' || process.env.APP_ENV === 'staging') {
    throw new NotSetUpError('VAPID keys are not set: push needs them in staging and production');
  }
  return logTransport;
}
