'use client';
// "N Offline-Buchungen synchronisiert – bitte prüfen" (build step 6, part 4, slice 4c-4; T-43, D-6; frames ADM-07
// 187:19362, ADM-08 203:17377): one notice per sending of a reception phone whose applied offline presses nobody has
// looked at yet, on the live board and the records page. It names each person's presses with the booked time ("vom
// Rezeptionsgerät, Gerätezeit"), when the sending came and how far the phone's clock was off. "Als geprüft markieren"
// (with time.records_edit) marks it once; the presses already count. ADM-07 also offers "Zeiterfassung öffnen".
import type { SyncBatchView, SyncBatchesView } from '@elisapart/core';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { Alert } from '@/components/ui/alert';
import { Button, buttonVariants } from '@/components/ui/button';
import { api, ApiError } from '@/lib/api';
import { formatDate, formatTime } from '@/lib/format';
import { TARGET_KEY } from './correction-keys';

export function SyncNotice({ review, recordsHref }: { review: SyncBatchesView; recordsHref?: string }) {
  const t = useTranslations('timesheets');
  const tMine = useTranslations('mytime');
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<{ id: string; text: string } | null>(null);

  if (review.batches.length === 0) return null;

  const pressesOf = (batch: SyncBatchView) => {
    // Each person once, with the day of their first press and each press's booked time.
    const people = new Map<string, { name: string; date: string; parts: string[] }>();
    for (const press of batch.presses) {
      const entry = people.get(press.employeeId) ?? { name: press.name, date: formatDate(new Date(press.at)), parts: [] };
      entry.parts.push(`${tMine(TARGET_KEY[press.action])} ${formatTime(new Date(press.at))}`);
      people.set(press.employeeId, entry);
    }
    return [...people.values()].map((person) =>
      t('sync-person', { name: person.name, date: person.date, presses: person.parts.join(', ') }),
    );
  };

  async function mark(batch: SyncBatchView) {
    if (busy) return;
    setBusy(batch.id);
    setProblem(null);
    try {
      await api(`/admin/time/sync-batches/${batch.id}/review`, { body: { version: batch.version } });
      router.refresh();
    } catch (error) {
      const code = error instanceof ApiError ? error.code : '';
      setProblem({
        id: batch.id,
        text: code === 'ALREADY_DECIDED' || code === 'VERSION_CONFLICT' ? t('sync-reviewed-meanwhile') : t('sync-review-failed'),
      });
      if (code === 'ALREADY_DECIDED') router.refresh();
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="flex flex-col gap-3" data-sync-review>
      {review.batches.map((batch) => (
        <div key={batch.id} className="flex flex-col gap-3" data-sync-batch={batch.id}>
          <Alert tone="info" title={t('sync-title', { count: batch.appliedCount })}>
            <p>
              {pressesOf(batch).join(' ')}{' '}
              {t('sync-detail', {
                device: batch.deviceName,
                at: formatTime(new Date(batch.receivedAt)),
                skew: Math.abs(batch.skewSeconds),
              })}
            </p>
            {batch.conflictCount > 0 ? <p>{t('sync-conflicts', { count: batch.conflictCount })}</p> : null}
          </Alert>
          {problem?.id === batch.id ? <Alert tone="danger" title={problem.text} /> : null}
          {review.mayReview || recordsHref ? (
            <div className="flex flex-wrap gap-2">
              {review.mayReview ? (
                <Button disabled={busy !== null} onClick={() => void mark(batch)}>
                  {t('sync-mark-reviewed')}
                </Button>
              ) : null}
              {recordsHref ? (
                <Link href={recordsHref} className={buttonVariants({ variant: 'outline' })}>
                  {t('sync-open-records')}
                </Link>
              ) : null}
            </div>
          ) : null}
        </div>
      ))}
    </div>
  );
}
