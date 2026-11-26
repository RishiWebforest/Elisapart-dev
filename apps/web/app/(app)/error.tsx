'use client';
// A page failed to load (COM-23). The server has logged the error under the reference shown; the
// person reads when it happened and that nothing was saved, and can try again. The menu around it
// stays. The short reference (E-7K2M9) and "Report problem" come with slices 2h and 2g.
import { Inbox } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { ErrorState } from '@/components/errors/error-state';
import { Button } from '@/components/ui/button';
import { formatDateTime } from '@/lib/format';

export default function PageError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  const t = useTranslations('errors');
  const tCommon = useTranslations('common');
  // The moment the error page appeared, in hotel time.
  const [time] = useState(() => formatDateTime(new Date()));
  return (
    <div role="alert">
      <ErrorState
        heading={t('something-went-wrong')}
        kind={error.digest ? t('error-500-reference', { reference: error.digest }) : t('error-500')}
        icon={Inbox}
        title={t('something-went-wrong-500')}
        text={error.digest ? t('reference-and-time', { reference: error.digest, time }) : t('not-saved', { time })}
        action={
          <Button variant="outline" size="small" onClick={reset}>
            {tCommon('try-again')}
          </Button>
        }
      />
    </div>
  );
}
