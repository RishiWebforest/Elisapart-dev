'use client';
// Part 4, slice 4d-2 (T-26, P4-4, P4-5): what a correction says about the reception phone's offline presses, on EMP-07
// and ADM-10. A request the sync opened says where its time comes from; a request an offline conflict was joined to
// lists the phone's times (`CorrectionDetail.offlineCaptures`), so the decider sees them beside what was asked.
import type { CorrectionDetail } from '@elisapart/core';
import { useTranslations } from 'next-intl';
import { clock, valueText } from '@/components/time/correction-values';
import { Alert } from '@/components/ui/alert';

export function OfflineCaptureNote({ detail }: { detail: CorrectionDetail }) {
  const t = useTranslations('mytime');
  const c = detail.correction;
  const conflict = c.origin === 'SYSTEM_OFFLINE_CONFLICT';
  if (!conflict && detail.offlineCaptures.length === 0) return null;
  return (
    <Alert tone="neutral" title={t(conflict ? 'offline-conflict-title' : 'offline-joined-title')}>
      {conflict ? <p>{t('offline-conflict-text')}</p> : null}
      {detail.offlineCaptures.length > 0 ? (
        <ul className="mt-1 list-none">
          {detail.offlineCaptures.map((capture, index) => (
            <li key={index}>
              {t('offline-capture-line', {
                value: valueText(capture.value, t('pause'), c.workDate),
                received: clock(capture.receivedAt),
              })}
            </li>
          ))}
        </ul>
      ) : null}
    </Alert>
  );
}
