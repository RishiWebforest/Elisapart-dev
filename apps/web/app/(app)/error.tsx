'use client';
// A page failed to load (COM-23). The server has logged the error under the reference shown; the
// person reads when it happened and that nothing was saved, and can try again. The menu around it
// stays. The server kept the failure (slice 2h): the page asks for its short reference (`E-7K2M9`) by the
// framework's code and shows that; "Report a problem" (slice 2g, COM-22) opens with it.
import { Inbox } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useEffect, useState } from 'react';
import { ErrorState } from '@/components/errors/error-state';
import { openProblemReport } from '@/components/problem-report';
import { Button } from '@/components/ui/button';
import { api } from '@/lib/api';
import { formatDateTime } from '@/lib/format';

export default function PageError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  const t = useTranslations('errors');
  const tCommon = useTranslations('common');
  const tProblems = useTranslations('problems');
  // The moment the error page appeared, in hotel time.
  const [time] = useState(() => formatDateTime(new Date()));
  // ER-2: the reference the server gave this failure; until it answers (or if it cannot), the framework's code.
  const [kept, setKept] = useState<string | null>(null);
  useEffect(() => {
    if (!error.digest) return;
    let live = true;
    api<{ reference: string }>(`/errors/reference?digest=${encodeURIComponent(error.digest)}`, { background: true }).then(
      (found) => {
        if (live) setKept(found.reference);
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [error.digest]);
  const reference = kept ?? error.digest;
  return (
    <div role="alert">
      <ErrorState
        heading={t('something-went-wrong')}
        kind={reference ? t('error-500-reference', { reference }) : t('error-500')}
        icon={Inbox}
        title={t('something-went-wrong-500')}
        text={reference ? t('reference-and-time', { reference, time }) : t('not-saved', { time })}
        action={
          <span className="flex flex-wrap gap-2">
            <Button variant="outline" size="small" onClick={reset}>
              {tCommon('try-again')}
            </Button>
            <Button variant="ghost" size="small" onClick={() => openProblemReport(reference ?? null)}>
              {tProblems('report-problem')}
            </Button>
          </span>
        }
      />
    </div>
  );
}
