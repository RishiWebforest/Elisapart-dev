'use client';
// The app around every signed-in page (slice 2b, COM-05): registers the service worker, shows the
// offline band while the device has no connection, and "New version available" when a release waits.
import { RefreshCw, WifiOff } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useEffect, useSyncExternalStore } from 'react';
import { Button } from '@/components/ui/button';
import { applyNewVersion, online, startApp, waitingWorker } from '@/lib/pwa';

export function OfflineBand() {
  const t = useTranslations('app');
  const isOnline = useSyncExternalStore(online.subscribe, online.get, online.server);
  if (isOnline) return null;
  return (
    <div
      role="status"
      data-offline
      className="flex items-center gap-2 bg-status-warning-bg px-4 py-2 text-sm text-status-warning-fg md:px-8"
    >
      <WifiOff aria-hidden className="size-4 shrink-0" />
      <span>
        <span className="font-medium">{t('offline')}</span> – {t('offline-band')}
      </span>
    </div>
  );
}

export function AppRuntime() {
  const t = useTranslations('app');
  useEffect(() => startApp(), []);
  const worker = useSyncExternalStore(waitingWorker.subscribe, waitingWorker.get, () => null);
  if (!worker) return null;
  return (
    <div
      role="status"
      data-new-version
      className="fixed inset-x-4 bottom-20 z-20 flex items-center gap-3 rounded-md border border-border bg-raised p-3 text-sm shadow-lg md:start-auto md:end-8 md:bottom-8 md:w-96"
    >
      <RefreshCw aria-hidden className="size-4 shrink-0 text-fg-brand" />
      <span className="flex-1">{t('new-version')}</span>
      <Button onClick={() => applyNewVersion(worker)}>{t('reload')}</Button>
    </div>
  );
}
