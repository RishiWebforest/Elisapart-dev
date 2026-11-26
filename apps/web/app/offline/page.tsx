// COM-23 Offline (/offline, slice 2b): the page the service worker shows when a page cannot load. Kept
// on the device when the app is installed, so it works without a connection; it reads no session and no
// data. There is no queue in step 2 (decision 5 of the step plan): nothing typed offline is sent later.
import { WifiOff } from 'lucide-react';
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { ErrorState } from '@/components/errors/error-state';
import { buttonVariants } from '@/components/ui/button';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('app');
  return { title: `${t('offline')} · ELISAPART` };
}

export default async function Offline() {
  const t = await getTranslations('app');
  return (
    <>
      <div className="flex items-center gap-2 bg-status-warning-bg px-4 py-2 text-sm text-status-warning-fg">
        <WifiOff aria-hidden className="size-4 shrink-0" />
        <span className="font-medium">{t('offline')}</span>
      </div>
      <main className="mx-auto flex min-h-[calc(100dvh-2.5rem)] max-w-[40rem] flex-col justify-center p-6">
        <ErrorState
          heading={t('offline')}
          kind={t('offline-kind')}
          icon={WifiOff}
          title={t('offline-title')}
          text={t('offline-text')}
          action={
            // A plain link: it works without scripts, and loads the page again once the connection is back.
            // eslint-disable-next-line @next/next/no-html-link-for-pages -- a full load on purpose
            <a href="/" className={buttonVariants({ variant: 'outline', size: 'small' })}>
              {t('reconnect')}
            </a>
          }
        />
      </main>
    </>
  );
}
