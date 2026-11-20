'use client';
// A page failed to load (COM-23). The server has logged the error with its reference; the person
// gets a plain message and can try again. The menu around it stays.
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';

export default function PageError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  const t = useTranslations('errors');
  const tCommon = useTranslations('common');
  return (
    <div role="alert" className="flex max-w-[36rem] flex-col gap-3">
      <h1 className="text-2xl font-semibold">{t('something-went-wrong')}</h1>
      <p className="text-fg-muted">{t('something-went-wrong-text')}</p>
      {error.digest ? <p className="text-xs text-fg-muted">{error.digest}</p> : null}
      <Button variant="outline" className="self-start" onClick={reset}>
        {tCommon('try-again')}
      </Button>
    </div>
  );
}
