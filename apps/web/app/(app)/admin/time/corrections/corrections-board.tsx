'use client';
// ADM-09 Zeitkorrekturen (frames 203:18091, auto-created 203:19096, 3rd+ 203:19796, lateness withdrawn 203:20496,
// cause technical 203:21896, empty 246:46277, decided 246:46709; T-40). One hotel: Offen · Entschieden · Zurückgezogen,
// by person, "Nur automatische"; four tiles (open, of which automatic, approved in the month, employee-caused in the
// month in the hotel). A row the reader may decide opens ADM-10's drawer (`DecisionSheet`); any other row opens the
// correction's page. "Nächste entscheiden" opens the first open one the reader may decide.
import type { CorrectionDetail, CorrectionRow, QueueView } from '@elisapart/core';
import { ChevronRight, CircleCheck } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { useState, type ReactNode } from 'react';
import { Badge } from '@/components/admin/badge';
import { ClickableRow, RowArrow } from '@/components/admin/clickable-row';
import { selectClass } from '@/components/admin/form';
import { KpiTile } from '@/components/admin/kpi-tile';
import { ListEmpty } from '@/components/admin/list-empty';
import { stickyHeadClass } from '@/components/admin/list-toolbar';
import { PageHeader } from '@/components/admin/page-header';
import { Panel } from '@/components/admin/panel';
import { CorrectionCells, correctionTone, useCorrectionText } from '@/components/time/correction-row';
import { DecisionSheet } from '@/components/time/decision-sheet';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { api } from '@/lib/api';
import { cn } from '@/lib/cn';

type State = 'OPEN' | 'DECIDED' | 'WITHDRAWN';
const STATE_TAB = { OPEN: 'tab-open', DECIDED: 'tab-decided', WITHDRAWN: 'tab-withdrawn' } as const;

const shiftMonth = (month: string, by: number) => {
  const [y, m] = month.split('-').map(Number) as [number, number];
  return new Date(Date.UTC(y, m - 1 + by, 1)).toISOString().slice(0, 7);
};

export function CorrectionsBoard({
  view,
  state,
  thisMonth,
  person,
  automaticOnly,
  hotelName,
  hotels,
  tabs,
}: {
  view: QueueView;
  state: State;
  thisMonth: string;
  person: string | null;
  automaticOnly: boolean;
  hotelName: string;
  hotels: { id: string; name: string }[];
  tabs: ReactNode;
}) {
  const t = useTranslations('decide');
  const tNav = useTranslations('nav');
  const router = useRouter();
  const locale = useLocale();
  const text = useCorrectionText();
  const [deciding, setDeciding] = useState<CorrectionDetail | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  const monthName = (month: string) =>
    new Intl.DateTimeFormat(locale, { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${month}-01T00:00:00Z`));
  const months = Array.from({ length: 13 }, (_, i) => shiftMonth(thisMonth, -i));
  if (!months.includes(view.month)) months.push(view.month);

  const go = (change: { state?: State; month?: string; person?: string | null; automatic?: boolean; hotel?: string }) => {
    const params = new URLSearchParams();
    if (hotels.length > 1) params.set('hotel', change.hotel ?? view.unitId);
    params.set('state', change.state ?? state);
    params.set('month', change.month ?? view.month);
    const who = change.person === undefined ? person : change.person;
    if (who) params.set('person', who);
    if (change.automatic ?? automaticOnly) params.set('automatic', '1');
    router.push(`/admin/time/corrections?${params.toString()}`);
  };

  const open = async (row: CorrectionRow) => {
    if (!row.mayDecide) return router.push(`/time/corrections/${row.id}`);
    setProblem(null);
    try {
      setDeciding(await api<CorrectionDetail>(`/time/corrections/${row.id}`));
    } catch {
      setProblem(t('load-failed'));
    }
  };
  const next = view.rows.find((row) => row.mayDecide);

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title={tNav('time-corrections-admin')}
        subtitle={t('subtitle', { open: view.tiles.open, month: monthName(view.month), hotel: hotelName })}
        actions={
          hotels.length > 1 ? (
            <select
              aria-label={t('hotel')}
              className={`${selectClass} md:w-56`}
              value={view.unitId}
              onChange={(event) => go({ hotel: event.target.value, person: null })}
            >
              {hotels.map((hotel) => (
                <option key={hotel.id} value={hotel.id}>
                  {hotel.name}
                </option>
              ))}
            </select>
          ) : null
        }
      />
      {tabs}
      {notice ? <Alert tone="success" title={notice} /> : null}
      {problem ? <Alert tone="danger" title={problem} /> : null}

      <div className="flex flex-wrap items-center gap-3">
        <div role="group" aria-label={t('state')} className="flex flex-wrap gap-1">
          {(['OPEN', 'DECIDED', 'WITHDRAWN'] as const).map((s) => (
            <Button key={s} variant={s === state ? 'outline' : 'ghost'} aria-pressed={s === state} onClick={() => go({ state: s })}>
              {t(STATE_TAB[s])}
            </Button>
          ))}
        </div>
        <select
          aria-label={t('person')}
          className={`${selectClass} md:w-60`}
          value={person ?? ''}
          onChange={(event) => go({ person: event.target.value || null })}
        >
          <option value="">{t('all-people')}</option>
          {view.people.map((p) => (
            <option key={p.employeeId} value={p.employeeId}>
              {p.name}
            </option>
          ))}
        </select>
        <select
          aria-label={t('month')}
          className={`${selectClass} md:w-48`}
          value={view.month}
          onChange={(event) => go({ month: event.target.value })}
        >
          {months.map((month) => (
            <option key={month} value={month}>
              {monthName(month)}
            </option>
          ))}
        </select>
      </div>

      <div className="grid grid-cols-2 gap-4 md:grid-cols-4" data-correction-tiles>
        <KpiTile label={t('tile-open')} value={view.tiles.open} />
        <KpiTile label={t('tile-automatic')} value={view.tiles.openAutomatic} />
        <KpiTile label={t('tile-approved', { month: monthName(view.month) })} value={view.tiles.approvedInMonth} />
        <KpiTile label={t('tile-employee-caused', { month: monthName(view.month) })} value={view.tiles.employeeCausedInMonth} />
      </div>

      <Panel>
        {view.rows.length === 0 ? <ListEmpty icon={CircleCheck} title={t(state === 'OPEN' ? 'empty-open' : 'empty')} /> : null}
        <table className={cn('hidden w-full text-sm', view.rows.length > 0 && 'md:table')}>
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
            {view.rows.map((row) => (
              <ClickableRow key={row.id} onOpen={() => void open(row)}>
                <CorrectionCells row={row} threshold={view.threshold} onOpen={() => void open(row)} />
                <RowArrow />
              </ClickableRow>
            ))}
          </tbody>
        </table>
        <ul className="flex flex-col gap-2 empty:hidden md:hidden">
          {view.rows.map((row) => {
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
                    {line.cause !== '—' ? <span className="text-xs text-fg-muted">{line.cause}</span> : null}
                  </span>
                  <ChevronRight aria-hidden className="mt-0.5 size-4 shrink-0 text-fg-muted rtl:rotate-180" />
                </button>
              </li>
            );
          })}
        </ul>
      </Panel>

      <div className="flex flex-wrap gap-2">
        {state === 'OPEN' && next ? <Button onClick={() => void open(next)}>{t('decide-next')}</Button> : null}
        <Button variant="ghost" aria-pressed={automaticOnly} onClick={() => go({ automatic: !automaticOnly })}>
          {automaticOnly ? t('show-all') : t('automatic-only')}
        </Button>
      </div>
      <p className="text-xs text-fg-muted">{t('footnote', { threshold: view.threshold })}</p>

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
