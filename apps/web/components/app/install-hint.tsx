'use client';
// COM-05 install hint on Home (slice 2b): "Install Elisapart as an app", once per device. Where the
// browser offers the install (Chrome, Edge, Android) the button opens its dialog; on an iPhone, where a
// page cannot, the card says how (Share → "Add to Home Screen").
import { Download, X } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState, useSyncExternalStore } from 'react';
import { Button } from '@/components/ui/button';
import { installPrompt, isAppleMobile, isStandalone } from '@/lib/pwa';

const KEY = 'elisapart.install-hint';

const seen = () => {
  try {
    return window.localStorage.getItem(KEY) === 'done';
  } catch {
    return true;
  }
};
const remember = () => {
  try {
    window.localStorage.setItem(KEY, 'done');
  } catch {
    // Private mode: the card comes again next time.
  }
};
const never = () => () => undefined;

export function InstallHint() {
  const t = useTranslations('app');
  const prompt = useSyncExternalStore(installPrompt.subscribe, installPrompt.get, () => null);
  // Read in the browser only: on the server the card is not there.
  const hidden = useSyncExternalStore(
    never,
    () => seen() || isStandalone(),
    () => true,
  );
  const apple = useSyncExternalStore(never, isAppleMobile, () => false);
  const [closed, setClosed] = useState(false);
  if (hidden || closed || (!prompt && !apple)) return null;
  const close = () => {
    remember();
    setClosed(true);
  };
  const install = async () => {
    if (!prompt) return;
    await prompt.prompt();
    await prompt.userChoice.catch(() => undefined);
    installPrompt.set(null);
    close();
  };
  return (
    <section data-install-hint className="flex items-start gap-3 rounded-lg border border-border bg-surface p-4">
      <Download aria-hidden className="mt-0.5 size-5 shrink-0 text-fg-brand" />
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <h2 className="font-medium">{t('install-title')}</h2>
        <p className="text-sm text-fg-muted">{prompt ? t('install-text') : t('install-apple')}</p>
        <div className="mt-2 flex flex-wrap gap-2">
          {prompt ? (
            <>
              <Button onClick={() => void install()}>{t('install')}</Button>
              <Button variant="outline" onClick={close}>
                {t('not-now')}
              </Button>
            </>
          ) : (
            <Button variant="outline" onClick={close}>
              {t('understood')}
            </Button>
          )}
        </div>
      </div>
      <button type="button" onClick={close} aria-label={t('not-now')} className="rounded-sm p-1 text-fg-muted hover:bg-muted">
        <X aria-hidden className="size-4" />
      </button>
    </section>
  );
}
