'use client';
// ADM-02 "Draft vs published" (build step 5, part 3): what the draft changes against the latest published version,
// per person; which changes will need confirmation when published.
import type { DraftComparison } from '@elisapart/core';
import { useLocale, useTranslations } from 'next-intl';
import { useEffect, useState } from 'react';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { api } from '@/lib/api';

export function ComparisonDialog({ unitId, weekStart, onClose }: { unitId: string; weekStart: string; onClose: () => void }) {
  const t = useTranslations('rostercompare');
  const tCommon = useTranslations('common');
  const locale = useLocale();
  const day = new Intl.DateTimeFormat(locale, { weekday: 'short', day: '2-digit', month: '2-digit', timeZone: 'UTC' });
  const [data, setData] = useState<DraftComparison | null>(null);
  const [problem, setProblem] = useState(false);
  useEffect(() => {
    let alive = true;
    api<DraftComparison>(`/admin/roster/comparison?unitId=${unitId}&weekStart=${weekStart}`).then(
      (next) => alive && setData(next),
      () => alive && setProblem(true),
    );
    return () => {
      alive = false;
    };
  }, [unitId, weekStart]);
  return (
    <Dialog
      open
      onClose={onClose}
      title={t('title')}
      closeLabel={tCommon('close')}
      className="w-[min(100%-2rem,34rem)]"
      footer={<Button onClick={onClose}>{tCommon('close')}</Button>}
    >
      {problem ? <Alert tone="danger" title={t('failed')} /> : null}
      {data && data.versionNo === null ? <Alert tone="info" title={t('not-published')} /> : null}
      {data && data.versionNo !== null ? (
        <>
          <p className="text-sm text-fg-muted">{t('against', { version: data.versionNo })}</p>
          {data.changes.length === 0 ? <Alert tone="success" title={t('same')} /> : null}
          <ul className="flex max-h-80 flex-col gap-2 overflow-y-auto" data-comparison>
            {data.changes.map((change, index) => (
              <li key={index} className="rounded-sm border border-border px-3 py-2 text-sm">
                <p className="font-medium">
                  {change.name} · {day.format(new Date(`${change.day}T00:00:00Z`))}
                </p>
                <p className="text-xs text-fg-muted">
                  {change.kind === 'ADDED'
                    ? t('added', { after: change.after })
                    : change.kind === 'REMOVED'
                      ? t('removed', { before: change.before })
                      : `${change.before} → ${change.after}`}
                  {' · '}
                  {change.needsConfirmation ? t('needs-confirmation') : t('information-only')}
                </p>
              </li>
            ))}
          </ul>
        </>
      ) : null}
    </Dialog>
  );
}
