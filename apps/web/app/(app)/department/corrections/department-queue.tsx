'use client';
// DH-04 Korrekturen der Abteilung (frames 287:3264, decide 287:4278, right not granted 287:4955 (no tab), reject with
// reason 298:95142; T-40). "Offen": every open correction of the departments the head decides for; an automatic one not
// completed "Wartet auf Ergänzung"; the head's own request listed as "Eigener Antrag: Hotelleitung" and never decided
// here. A row the head may decide opens ADM-10's drawer (plan row 13), any other the correction's page. "Entschieden im
// <Monat>": the month's decisions.
import type { CorrectionDetail, CorrectionRow, DepartmentQueueView } from '@elisapart/core';
import { ChevronLeft, ChevronRight, CircleCheck } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { useState, type ReactNode } from 'react';
import { Badge } from '@/components/admin/badge';
import { ClickableRow, RowArrow } from '@/components/admin/clickable-row';
import { ListEmpty } from '@/components/admin/list-empty';
import { stickyHeadClass } from '@/components/admin/list-toolbar';
import { PageHeader } from '@/components/admin/page-header';
import { Panel } from '@/components/admin/panel';
import { CorrectionCells, correctionTone, useCorrectionText } from '@/components/time/correction-row';
import { DecisionSheet } from '@/components/time/decision-sheet';
import { Alert } from '@/components/ui/alert';
import { api } from '@/lib/api';
import { cn } from '@/lib/cn';
import { formatDate } from '@/lib/format';

const shiftMonth = (month: string, by: number) => {
  const [y, m] = month.split('-').map(Number) as [number, number];
  return new Date(Date.UTC(y, m - 1 + by, 1)).toISOString().slice(0, 7);
};

export function DepartmentQueue({
  view,
  hotel,
  thisMonth,
  tabs,
}: {
  view: DepartmentQueueView;
  hotel: string;
  thisMonth: string;
  tabs: ReactNode;
}) {
  const t = useTranslations('decide');
  const router = useRouter();
  const locale = useLocale();
  const text = useCorrectionText();
  const [deciding, setDeciding] = useState<CorrectionDetail | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const monthName = new Intl.DateTimeFormat(locale, { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(
    new Date(`${view.month}-01T00:00:00Z`),
  );

  const open = async (row: CorrectionRow) => {
    if (!row.mayDecide) return router.push(`/time/corrections/${row.id}`);
    setProblem(null);
    try {
      setDeciding(await api<CorrectionDetail>(`/time/corrections/${row.id}`));
    } catch {
      setProblem(t('load-failed'));
    }
  };

  return (
    <div className="flex flex-col gap-6">
      <PageHeader title={t('department-title')} subtitle={`${hotel} · ${monthName}`} />
      {tabs}
      <p className="text-sm text-fg-muted">{t('department-intro')}</p>
      {notice ? <Alert tone="success" title={notice} /> : null}
      {problem ? <Alert tone="danger" title={problem} /> : null}

      <Panel title={t('tab-open')}>
        {view.open.length === 0 ? <ListEmpty icon={CircleCheck} title={t('empty-open')} /> : null}
        <table className={cn('hidden w-full text-sm', view.open.length > 0 && 'md:table')}>
          <thead className={stickyHeadClass}>
            <tr>
              <th className="px-3 py-2 text-start font-medium">{t('person-day')}</th>
              <th className="px-3 py-2 text-start font-medium">{t('original')}</th>
              <th className="px-3 py-2 text-start font-medium">{t('requested')}</th>
              <th className="px-3 py-2 text-start font-medium">{t('reason')}</th>
              <th className="px-3 py-2 text-start font-medium">{t('status')}</th>
              <th className="px-3 py-2 text-start font-medium">{t('cause')}</th>
              <th className="w-8" />
            </tr>
          </thead>
          <tbody>
            {view.open.map((row) => (
              <ClickableRow key={row.id} onOpen={() => void open(row)}>
                <CorrectionCells row={row} threshold={view.threshold} onOpen={() => void open(row)} />
                <RowArrow />
              </ClickableRow>
            ))}
          </tbody>
        </table>
        <ul className="flex flex-col gap-2 empty:hidden md:hidden">
          {view.open.map((row) => {
            const line = text(row, view.threshold);
            return (
              <li key={row.id} data-correction-card={row.number}>
                <button
                  type="button"
                  onClick={() => void open(row)}
                  className="flex w-full items-start gap-3 rounded-md border border-border px-4 py-3 text-start text-sm hover:bg-muted"
                >
                  <span className="flex min-w-0 flex-1 flex-col gap-1">
                    <span className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-medium">{line.who}</span>
                      <Badge tone={correctionTone(row)}>{line.state}</Badge>
                    </span>
                    <span className="text-xs text-fg-muted">
                      {line.original} → {line.requested}
                    </span>
                    <span className="text-xs text-fg-muted">{line.reason}</span>
                  </span>
                  <ChevronRight aria-hidden className="mt-0.5 size-4 shrink-0 text-fg-muted rtl:rotate-180" />
                </button>
              </li>
            );
          })}
        </ul>
      </Panel>

      <Panel
        title={t('decided-in', { month: monthName })}
        actions={
          <nav aria-label={t('month')} className="flex items-center gap-1">
            <Link
              href={`/department/corrections?month=${shiftMonth(view.month, -1)}`}
              aria-label={t('previous-month')}
              className="inline-flex size-11 items-center justify-center rounded-sm hover:bg-muted md:size-9"
            >
              <ChevronLeft className="size-5" aria-hidden />
            </Link>
            {view.month < thisMonth ? (
              <Link
                href={`/department/corrections?month=${shiftMonth(view.month, 1)}`}
                aria-label={t('next-month')}
                className="inline-flex size-11 items-center justify-center rounded-sm hover:bg-muted md:size-9"
              >
                <ChevronRight className="size-5" aria-hidden />
              </Link>
            ) : null}
          </nav>
        }
      >
        {view.decided.length === 0 ? <p className="text-sm text-fg-muted">{t('empty')}</p> : null}
        <ul className="flex flex-col gap-2 empty:hidden">
          {view.decided.map((row) => {
            const line = text(row, view.threshold);
            return (
              <li key={row.id}>
                <Link
                  href={`/time/corrections/${row.id}`}
                  className="flex flex-col gap-1 rounded-md border border-border px-4 py-3 text-sm hover:bg-muted"
                  data-decided={row.number}
                >
                  <span className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-medium">{line.who}</span>
                    <Badge tone={correctionTone(row)}>{line.state}</Badge>
                  </span>
                  <span className="text-xs text-fg-muted">
                    {[
                      `${line.original} → ${row.approvedValue ? line.approved : line.requested}`,
                      row.decidedAt ? t('decided-on', { date: formatDate(new Date(row.decidedAt)) }) : null,
                      line.cause !== '—' ? line.cause : null,
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </span>
                </Link>
              </li>
            );
          })}
        </ul>
      </Panel>
      <p className="text-xs text-fg-muted">{t('department-footnote', { threshold: view.threshold })}</p>

      {deciding ? (
        <DecisionSheet
          detail={deciding}
          onClose={() => setDeciding(null)}
          onDone={(message) => {
            setDeciding(null);
            setNotice(message);
            router.refresh();
          }}
        />
      ) : null}
    </div>
  );
}
