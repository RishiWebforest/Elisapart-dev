'use client';
// One correction as a row of ADM-09 and DH-04 (T-40): who and which day, the original, what was asked ("— (noch nicht
// ergänzt)" for an automatic one not completed), the reason, the state ("Eigener Antrag: Hotelleitung" for the reader's
// own, "Wartet auf Ergänzung" for an automatic one not completed), the
// cause with the MAX point where it counts (T-22, T-36).
import type { CorrectionRow } from '@elisapart/core';
import { useLocale, useTranslations } from 'next-intl';
import { Badge, type BadgeTone } from '@/components/admin/badge';
import { CAUSE_KEY, STATE_KEY, TARGET_KEY } from '@/components/time/correction-keys';
import { valueText } from '@/components/time/correction-values';

export interface CorrectionLine {
  who: string;
  original: string;
  requested: string;
  /** What was approved (the requested value unless adjusted). */
  approved: string;
  reason: string;
  state: string;
  cause: string;
}

export const correctionTone = (row: CorrectionRow): BadgeTone =>
  row.state === 'PENDING'
    ? row.own
      ? 'neutral'
      : 'info'
    : row.state === 'APPROVED'
      ? 'success'
      : row.state === 'REJECTED'
        ? 'danger'
        : 'neutral';

export function useCorrectionText() {
  const t = useTranslations('decide');
  const tMine = useTranslations('mytime');
  const locale = useLocale();
  return (row: CorrectionRow, threshold: number): CorrectionLine => {
    const day = new Intl.DateTimeFormat(locale, { weekday: 'short', day: '2-digit', month: '2-digit', timeZone: 'UTC' }).format(
      new Date(`${row.workDate}T00:00:00Z`),
    );
    const target = tMine(TARGET_KEY[row.target as keyof typeof TARGET_KEY] ?? 'target-record');
    const original = valueText(row.originalValue, tMine('pause'), row.workDate);
    const asked = row.requestedValue !== null && row.requestedValue !== undefined;
    const maxPoint =
      row.state === 'APPROVED' && row.cause === 'EMPLOYEE' && row.countsForMax && (row.employeeCausedOrdinal ?? 0) >= threshold;
    return {
      who: `${row.name} · ${day}`,
      original: original === '—' ? target : `${target} ${original}`,
      requested: asked ? valueText(row.requestedValue, tMine('pause'), row.workDate) : t('not-completed'),
      approved: valueText(row.approvedValue ?? row.requestedValue, tMine('pause'), row.workDate),
      reason: row.reason
        ? `„${row.reason}“`
        : row.origin === 'SYSTEM_OFFLINE_CONFLICT'
          ? t('offline-reason')
          : row.automatic
            ? t('auto-reason', { entry: target })
            : '—',
      state:
        row.own && row.state === 'PENDING'
          ? t('own-request')
          : row.state === 'PENDING' && row.automatic && !asked
            ? t('waiting-completion')
            : tMine(STATE_KEY[row.state as keyof typeof STATE_KEY]),
      cause: row.cause ? `${tMine(CAUSE_KEY[row.cause])}${maxPoint ? ` · ${tMine('max-badge')}` : ''}` : '—',
    };
  };
}

/** The six cells of a table row; the first holds the button that opens it (U-4). */
export function CorrectionCells({ row, threshold, onOpen }: { row: CorrectionRow; threshold: number; onOpen: () => void }) {
  const line = useCorrectionText()(row, threshold);
  return (
    <>
      <td className="px-3 py-3" data-correction-row={row.number}>
        <button type="button" onClick={onOpen} className="text-start font-medium hover:underline">
          {line.who}
        </button>
        {row.department ? <span className="block text-xs text-fg-muted">{row.department}</span> : null}
      </td>
      <td className="px-3 py-3 text-fg-muted">{line.original}</td>
      <td className="px-3 py-3">{line.requested}</td>
      <td className="max-w-64 px-3 py-3 text-fg-muted">{line.reason}</td>
      <td className="px-3 py-3">
        <Badge tone={correctionTone(row)}>{line.state}</Badge>
      </td>
      <td className="px-3 py-3 text-fg-muted">{line.cause}</td>
    </>
  );
}
