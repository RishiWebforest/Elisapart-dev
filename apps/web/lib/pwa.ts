// The portal as an app (slice 2b, COM-05, COM-23): the service worker, the install offer, the online
// state. One small store per concern that components read with useSyncExternalStore.
'use client';

type Listener = () => void;

function store<T>(initial: T) {
  let value = initial;
  const listeners = new Set<Listener>();
  return {
    get: () => value,
    set(next: T) {
      value = next;
      for (const listener of listeners) listener();
    },
    subscribe(listener: Listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

/** The browser's install offer (Chrome, Edge, Android), kept until the person uses or dismisses it. */
export interface InstallPrompt extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}
export const installPrompt = store<InstallPrompt | null>(null);

/** A new release is installed and waits: "New version available". */
export const waitingWorker = store<ServiceWorker | null>(null);

let started = false;

/** Registers the service worker and listens for the install offer. Once per page load. */
export function startApp(): void {
  if (started || typeof window === 'undefined') return;
  started = true;
  window.addEventListener('beforeinstallprompt', (event) => {
    // Kept for the install card on Home instead of the browser's own bar.
    event.preventDefault();
    installPrompt.set(event as InstallPrompt);
  });
  window.addEventListener('appinstalled', () => installPrompt.set(null));
  if (!('serviceWorker' in navigator)) return;
  void navigator.serviceWorker
    .register('/sw.js', { scope: '/', updateViaCache: 'none' })
    .then((registration) => {
      const watch = (worker: ServiceWorker | null) => {
        if (!worker) return;
        const check = () => {
          // Installed while another worker controls the page: a new release.
          if (worker.state === 'installed' && navigator.serviceWorker.controller) waitingWorker.set(worker);
        };
        check();
        worker.addEventListener('statechange', check);
      };
      watch(registration.waiting);
      registration.addEventListener('updatefound', () => watch(registration.installing));
    })
    .catch(() => undefined);
}

/**
 * The reception phone (part 4, slice 4d): the same worker, which keeps `/kiosk` for a reload without network. Nobody
 * is there to press "Reload", so a new release takes over at once (the page keeps working; its next load is the new
 * release). The worker is asked to keep the page now: the first load came before the worker.
 */
export function startKiosk(): void {
  if (started || typeof window === 'undefined' || !('serviceWorker' in navigator)) return;
  started = true;
  const keep = () => navigator.serviceWorker.controller?.postMessage('keep-kiosk');
  navigator.serviceWorker.addEventListener('controllerchange', keep);
  void navigator.serviceWorker
    .register('/sw.js', { scope: '/', updateViaCache: 'none' })
    .then((registration) => {
      const takeOver = (worker: ServiceWorker | null) => {
        if (!worker) return;
        const check = () => {
          if (worker.state === 'installed') worker.postMessage('skip-waiting');
        };
        check();
        worker.addEventListener('statechange', check);
      };
      takeOver(registration.waiting);
      registration.addEventListener('updatefound', () => takeOver(registration.installing));
      keep();
    })
    .catch(() => undefined);
}

/** "Reload": the waiting worker takes over, then the page loads the new release. */
export function applyNewVersion(worker: ServiceWorker): void {
  let reloaded = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (reloaded) return;
    reloaded = true;
    window.location.reload();
  });
  worker.postMessage('skip-waiting');
}

const onlineListeners = (listener: Listener) => {
  window.addEventListener('online', listener);
  window.addEventListener('offline', listener);
  return () => {
    window.removeEventListener('online', listener);
    window.removeEventListener('offline', listener);
  };
};
export const online = {
  subscribe: onlineListeners,
  get: () => navigator.onLine,
  /** On the server the page is online. */
  server: () => true,
};

/** Installed and opened as an app (no browser bar). */
export const isStandalone = () =>
  typeof window !== 'undefined' &&
  (window.matchMedia('(display-mode: standalone)').matches || (navigator as Navigator & { standalone?: boolean }).standalone === true);

/** An iPhone or iPad: the browser cannot offer the install; the person adds the page by hand. */
export const isAppleMobile = () =>
  typeof navigator !== 'undefined' &&
  (/iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1));
