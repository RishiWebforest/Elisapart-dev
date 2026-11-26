// Push on this device (slice 2b, COM-08, PS-1): what the browser allows, and switching it on and off.
'use client';
import { api, ApiError } from './api';
import { isAppleMobile, isStandalone } from './pwa';

/**
 * - unsupported: this browser cannot receive push;
 * - apple-browser: an iPhone outside the installed app (push needs the app on the home screen);
 * - no-key: the portal has no push keys (development without `pnpm push:keys`);
 * - default: not asked yet; denied: blocked in the browser; granted: allowed.
 */
export type PushState = 'unsupported' | 'apple-browser' | 'no-key' | NotificationPermission;

export function pushState(vapidKey: string | null): PushState {
  if (typeof window === 'undefined') return 'unsupported';
  const capable = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  if (!capable) return isAppleMobile() && !isStandalone() ? 'apple-browser' : 'unsupported';
  if (!vapidKey) return 'no-key';
  return Notification.permission;
}

function keyBytes(base64url: string): Uint8Array<ArrayBuffer> {
  const base64 = (base64url + '='.repeat((4 - (base64url.length % 4)) % 4)).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(base64);
  const bytes = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i += 1) bytes[i] = raw.charCodeAt(i);
  return bytes;
}

async function save(subscription: PushSubscription): Promise<string> {
  const json = subscription.toJSON();
  const saved = await api<{ id: string }>(`/account/push-subscriptions/${crypto.randomUUID()}`, {
    method: 'PUT',
    body: { endpoint: json.endpoint, keys: { p256dh: json.keys?.p256dh, auth: json.keys?.auth } },
  });
  return saved.id;
}

/**
 * Asks the browser (the permission dialog when not asked yet), subscribes and registers this device.
 * Returns the subscription's id, or null when the person said no.
 */
export async function enablePush(vapidKey: string): Promise<string | null> {
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') return null;
  const registration = await navigator.serviceWorker.ready;
  const options = { userVisibleOnly: true, applicationServerKey: keyBytes(vapidKey) };
  let subscription = await registration.pushManager.getSubscription();
  // Made with another key (new keys on the server): subscribe again.
  if (subscription && subscription.options.applicationServerKey) {
    const current = new Uint8Array(subscription.options.applicationServerKey);
    const wanted = options.applicationServerKey;
    if (current.length !== wanted.length || current.some((byte, i) => byte !== wanted[i])) {
      await subscription.unsubscribe();
      subscription = null;
    }
  }
  subscription ??= await registration.pushManager.subscribe(options);
  try {
    return await save(subscription);
  } catch (error) {
    // This browser's address is registered for another account: a fresh address for this one.
    if (error instanceof ApiError && error.code === 'PUSH_DEVICE_TAKEN') {
      await subscription.unsubscribe();
      return save(await registration.pushManager.subscribe(options));
    }
    throw error;
  }
}

/** This device no longer gets push. */
export async function disablePush(subscriptionId: string): Promise<void> {
  await api(`/account/push-subscriptions/${subscriptionId}/revoke`, { method: 'POST' });
  const registration = await navigator.serviceWorker.getRegistration();
  await (await registration?.pushManager.getSubscription())?.unsubscribe();
}
