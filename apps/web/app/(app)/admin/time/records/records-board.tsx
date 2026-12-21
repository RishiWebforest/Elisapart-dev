'use client';
// ADM-08 Zeiterfassung (frame 203:14761; T-38). One hotel's month: filters by person, month and "Nur mit Hinweisen",
// three tiles (planned, worked and the difference to today; "Offline erfasst" comes with part 4), a row per person and
// day (a planned shift without a record included: "keine Zeit erfasst", so the parallel run with GastroMatic shows who
// clocked only there), and "Export (CSV)" of the same rows. A row opens the day sheet (`day-sheet.tsx`): every version,
// the corrections, "Zeit ändern" (T-24); a shift without a record offers "Zeit erfassen". The month close and its
// states come with step 8, "Krank" with step 7.
import type { DayRow, HotelRecordsView, SyncBatchesView } from '@elisapart/core';
import { ChevronRight, CircleCheck, Download, UsersRound } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { useState, type ReactNode } from 'react';
import { Badge, type BadgeTone } from '@/components/admin/badge';
import { ClickableRow, RowArrow } from '@/components/admin/clickable-row';
import { selectClass } from '@/components/admin/form';
import { KpiTile } from '@/components/admin/kpi-tile';
import { ListEmpty } from '@/components/admin/list-empty';
import { stickyHeadClass } from '@/components/admin/list-toolbar';
import { PageHeader } from '@/components/admin/page-header';
import { Panel } from '@/components/admin/panel';
import { MARK_KEY } from '@/components/time/correction-keys';
import { clock } from '@/components/time/correction-values';
import { SyncNotice } from '@/components/time/sync-notice';
import { Alert } from '@/components/ui/alert';
import { Button, buttonVariants } from '@/components/ui/button';
import { cn } from '@/lib/cn';
import { formatHours, formatTime } from '@/lib/format';
import { DaySheet } from './day-sheet';

const STATUS: Record<
  DayRow['status'],
  {
    key: 'status-ok' | 'status-in-service' | 'status-note' | 'status-correction-open' | 'status-no-time' | 'status-planned';
    tone: BadgeTone;
  }
> = {
  OK: { key: 'status-ok', tone: 'success' },
  IN_SERVICE: { key: 'status-in-service', tone: 'info' },
  NOTE: { key: 'status-note', tone: 'warning' },
  CORRECTION_OPEN: { key: 'status-correction-open', tone: 'info' },
  NO_TIME: { key: 'status-no-time', tone: 'warning' },
  PLANNED: { key: 'status-planned', tone: 'neutral' },
};

const shiftMonth = (month: string, by: number) => {
  const [y, m] = month.split('-').map(Number) as [number, number];
  return new Date(Date.UTC(y, m - 1 + by, 1)).toISOString().slice(0, 7);
};

export function RecordsBoard({
  view,
  thisMonth,
  person,
  notesOnly,
  hotelName,
  hotels,
  tabs,
  review = null,
}: {
  /** Slice 4c-4: the synchronised offline presses not looked at yet. */
  review?: SyncBatchesView | null;
  view: HotelRecordsView;
  thisMonth: string;
  person: string | null;
  notesOnly: boolean;
  hotelName: string;
  hotels: { id: string; name: string }[];
  tabs: ReactNode;
}) {
  const t = useTranslations('timesheets');
  const tMine = useTranslations('mytime');
  const tNav = useTranslations('nav');
  const router = useRouter();
  const locale = useLocale();
  const [open, setOpen] = useState<DayRow | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const monthName = (month: string) =>
    new Intl.DateTimeFormat(locale, { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${month}-01T00:00:00Z`));
  const dayName = (day: string) =>
    new Intl.DateTimeFormat(locale, { weekday: 'short', day: '2-digit', month: '2-digit', timeZone: 'UTC' }).format(
      new Date(`${day}T00:00:00Z`),
    );
  const months = Array.from({ length: 13 }, (_, i) => shiftMonth(thisMonth, -i));
  if (!months.includes(view.month)) months.push(view.month);

  const go = (change: { month?: string; person?: string | null; notes?: boolean; hotel?: string }) => {
    const params = new URLSearchParams();
    if (hotels.length > 1) params.set('hotel', change.hotel ?? view.unitId);
    params.set('month', change.month ?? view.month);
    const who = change.person === undefined ? person : change.person;
    if (who) params.set('person', who);
    if (change.notes ?? notesOnly) params.set('notes', '1');
    router.push(`/admin/time/records?${params.toString()}`);
  };

  const csv = new URLSearchParams({ unitId: view.unitId, month: view.month });
  if (person) csv.set('employeeId', person);
  if (notesOnly) csv.set('notesOnly', 'true');

  const span = (from: Date | string | null | undefined, to: Date | string | null | undefined, open = false) =>
    from ? `${clock(from)}–${to ? clock(to) : open ? t('open') : '…'}` : '—';
  const hint = (day: DayRow) => {
    const parts: string[] = [];
    if (day.offlineReview) parts.push(t('synced-at', { time: formatTime(new Date(day.offlineReview.syncedAt)) }));
    if (day.status === 'NO_TIME') parts.push(t('no-time'));
    if (day.lateBeyondTolerance) parts.push(tMine('late', { minutes: day.lateMinutes }));
    for (const mark of day.marks) if (mark !== 'LATE') parts.push(tMine(MARK_KEY[mark]));
    if (day.openCorrections > 0) parts.push(t('corrections-open', { count: day.openCorrections }));
    return parts.join(' · ') || '—';
  };
  // Slice 4c-4 (D-6): a row with offline presses nobody looked at yet says "Prüfen".
  const badge = (day: DayRow) =>
    day.offlineReview ? (
      <Badge tone="warning">{t('status-check')}</Badge>
    ) : (
      <Badge tone={STATUS[day.status].tone}>{t(STATUS[day.status].key)}</Badge>
    );
  const peopleCount = view.people.length;
  const { plannedMinutes, workedMinutes, differenceMinutes } = view.figures;
  const sign = differenceMinutes > 0 ? '+' : differenceMinutes < 0 ? '−' : '±';

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title={tNav('time-records-admin')}
        subtitle={t('subtitle', { month: monthName(view.month), hotel: hotelName, count: peopleCount })}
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
      {review ? <SyncNotice review={review} /> : null}
      {notice ? <Alert tone="success" title={notice} /> : null}

      <div className="flex flex-wrap items-center gap-3">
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
        <Button variant="ghost" aria-pressed={notesOnly} onClick={() => go({ notes: !notesOnly })}>
          {notesOnly ? t('show-all') : t('notes-only')}
        </Button>
      </div>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4" data-record-figures>
        <KpiTile label={t('planned-to-date')} value={formatHours(plannedMinutes)} />
        <KpiTile label={t('worked-to-date')} value={formatHours(workedMinutes)} />
        <KpiTile label={t('difference')} value={`${sign}${formatHours(Math.abs(differenceMinutes))}`} />
        <KpiTile label={t('offline-captured')} value={view.offlineCaptured} />
      </div>

      <Panel>
        {view.days.length === 0 ? (
          notesOnly ? (
            <ListEmpty
              icon={CircleCheck}
              title={t('no-notes')}
              action={
                <Button variant="outline" onClick={() => go({ notes: false })}>
                  {t('show-all')}
                </Button>
              }
            />
          ) : (
            <ListEmpty icon={UsersRound} title={t('empty')} text={t('empty-text')} />
          )
        ) : null}
        <table className={cn('hidden w-full text-sm', view.days.length > 0 && 'md:table')}>
          <thead className={stickyHeadClass}>
            <tr>
              <th className="px-3 py-2 text-start font-medium">{t('person-day')}</th>
              <th className="px-3 py-2 text-start font-medium">{t('planned')}</th>
              <th className="px-3 py-2 text-start font-medium">{t('actual')}</th>
              <th className="px-3 py-2 text-start font-medium">{t('pauses')}</th>
              <th className="px-3 py-2 text-start font-medium">{t('status')}</th>
              <th className="px-3 py-2 text-start font-medium">{t('hint')}</th>
              <th className="w-8" />
            </tr>
          </thead>
          <tbody>
            {view.days.map((day) => (
              <ClickableRow key={`${day.employeeId}-${day.workDate}-${day.recordKey ?? day.shift?.shiftKey}`} onOpen={() => setOpen(day)}>
                <td className="px-3 py-3" data-record-row={`${day.name} ${day.workDate}`}>
                  <button type="button" onClick={() => setOpen(day)} className="text-start font-medium hover:underline">
                    {day.name} · {dayName(day.workDate)}
                  </button>
                  {day.department ? <span className="block text-xs text-fg-muted">{day.department}</span> : null}
                </td>
                <td className="px-3 py-3 whitespace-nowrap text-fg-muted">{span(day.shift?.startAt, day.shift?.endAt)}</td>
                <td className="px-3 py-3 whitespace-nowrap">{span(day.startAt, day.endAt, day.status === 'IN_SERVICE')}</td>
                <td className="px-3 py-3 whitespace-nowrap text-fg-muted">
                  {day.recordKey ? t('minutes', { minutes: day.pauseMinutes }) : '—'}
                </td>
                <td className="px-3 py-3">{badge(day)}</td>
                <td className="px-3 py-3 text-fg-muted">{hint(day)}</td>
                <RowArrow />
              </ClickableRow>
            ))}
          </tbody>
        </table>
        <ul className="flex flex-col gap-2 empty:hidden md:hidden">
          {view.days.map((day) => (
            <li
              key={`${day.employeeId}-${day.workDate}-${day.recordKey ?? day.shift?.shiftKey}`}
              data-record-card={`${day.name} ${day.workDate}`}
            >
              <button
                type="button"
                onClick={() => setOpen(day)}
                className="flex w-full items-start gap-3 rounded-md border border-border px-4 py-3 text-start text-sm hover:bg-muted"
              >
                <span className="flex min-w-0 flex-1 flex-col gap-1">
                  <span className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-medium">
                      {day.name} · {dayName(day.workDate)}
                    </span>
                    {badge(day)}
                  </span>
                  <span className="text-xs text-fg-muted">
                    {t('planned')} {span(day.shift?.startAt, day.shift?.endAt)} · {t('actual')}{' '}
                    {span(day.startAt, day.endAt, day.status === 'IN_SERVICE')}
                  </span>
                  <span className="text-xs text-fg-muted">{hint(day)}</span>
                </span>
                <ChevronRight aria-hidden className="mt-0.5 size-4 shrink-0 text-fg-muted rtl:rotate-180" />
              </button>
            </li>
          ))}
        </ul>
      </Panel>

      <div className="flex flex-wrap gap-2">
        <a href={`/api/v1/admin/time/records.csv?${csv.toString()}`} className={buttonVariants({ variant: 'outline' })} download>
          <Download aria-hidden />
          {t('export-csv')}
        </a>
      </div>
      <p className="text-xs text-fg-muted">{t('footnote')}</p>

      {open ? (
        <DaySheet
          day={open}
          mayEdit={view.mayEdit && open.employeeId !== view.selfEmployeeId}
          onClose={() => setOpen(null)}
          onSaved={(message) => {
            setOpen(null);
            setNotice(message);
            router.refresh();
          }}
        />
      ) : null}
    </div>
  );
}
