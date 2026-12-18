'use client';
// EMP-05 Meine Zeiten (frames 85:5254 desktop, 85:5605 phone, 85:5822 correction pending; T-37). Phone first. The month
// with its navigation, the figures to today (planned, worked, the difference; decision 2), and a card per day: the
// planned shift, the times worked, the pause, the hours, the marks, and an open correction, which opens its page. The
// month-close states of the frames (provisional, closed, adjusted after close) come with the month close (step 8).
import type { DayRow, MyRecordsView } from '@elisapart/core';
import { ChevronLeft, ChevronRight, Pencil } from 'lucide-react';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import type { ReactNode } from 'react';
import { Badge } from '@/components/admin/badge';
import { PageHeader } from '@/components/admin/page-header';
import { MARK_KEY } from '@/components/time/correction-keys';
import { clock } from '@/components/time/correction-values';
import { cn } from '@/lib/cn';
import { formatHours } from '@/lib/format';

const shiftMonth = (month: string, by: number) => {
  const [y, m] = month.split('-').map(Number) as [number, number];
  const d = new Date(Date.UTC(y, m - 1 + by, 1));
  return d.toISOString().slice(0, 7);
};

export function MyRecords({ view, today, tabs }: { view: MyRecordsView; today: string; tabs: ReactNode }) {
  const t = useTranslations('mytime');
  const tNav = useTranslations('nav');
  const locale = useLocale();
  const monthName = new Intl.DateTimeFormat(locale, { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(
    new Date(`${view.month}-01T00:00:00Z`),
  );
  const dayName = (day: string) =>
    new Intl.DateTimeFormat(locale, { weekday: 'short', day: '2-digit', month: '2-digit', timeZone: 'UTC' }).format(
      new Date(`${day}T00:00:00Z`),
    );
  const named = view.hotels.length > 1;
  const hotelOf = new Map(view.hotels.map((h) => [h.unitId, h.name]));
  const { plannedMinutes, workedMinutes, differenceMinutes } = view.figures;
  const sign = differenceMinutes > 0 ? '+' : differenceMinutes < 0 ? '−' : '±';
  const nextAllowed = view.month < today.slice(0, 7);

  return (
    <div className="flex flex-col gap-4">
      <PageHeader title={tNav('time-records')} subtitle={t('records-subtitle', { month: monthName })} />
      {tabs}
      <nav aria-label={t('month')} className="flex items-center gap-2">
        <Link
          href={`/time/records?month=${shiftMonth(view.month, -1)}`}
          aria-label={t('previous-month')}
          className="inline-flex size-11 items-center justify-center rounded-sm hover:bg-muted md:size-9"
        >
          <ChevronLeft className="size-5" aria-hidden />
        </Link>
        <p className="flex-1 text-center text-sm font-medium">{monthName}</p>
        {nextAllowed ? (
          <Link
            href={`/time/records?month=${shiftMonth(view.month, 1)}`}
            aria-label={t('next-month')}
            className="inline-flex size-11 items-center justify-center rounded-sm hover:bg-muted md:size-9"
          >
            <ChevronRight className="size-5" aria-hidden />
          </Link>
        ) : (
          <span className="size-11 md:size-9" />
        )}
      </nav>

      <section
        className="grid grid-cols-2 gap-x-4 gap-y-2 rounded-md border border-border bg-surface p-4 sm:grid-cols-3"
        aria-label={t('figures')}
      >
        <Figure label={t('planned-to-date')} value={`${formatHours(plannedMinutes)} h`} />
        <Figure label={t('worked')} value={`${formatHours(workedMinutes)} h`} />
        <Figure
          label={t('difference')}
          value={`${sign}${formatHours(Math.abs(differenceMinutes))} h`}
          tone={differenceMinutes > 0 ? 'positive' : differenceMinutes < 0 ? 'negative' : undefined}
        />
      </section>

      {view.days.length === 0 ? (
        <p className="rounded-md border border-border bg-surface p-4 text-sm text-fg-muted">{t('no-days')}</p>
      ) : (
        <ul className="flex flex-col gap-2">
          {view.days.map((day) => (
            <DayCard
              key={`${day.recordKey ?? day.shift?.shiftKey ?? day.workDate}`}
              day={day}
              label={day.workDate === today ? t('day-today', { day: dayName(day.workDate) }) : dayName(day.workDate)}
              hotel={named ? (hotelOf.get(day.unitId) ?? null) : null}
              today={day.workDate === today}
            />
          ))}
        </ul>
      )}

      <Link
        href="/time/corrections/new"
        className="inline-flex h-11 items-center justify-center gap-2 rounded-md border border-border-control bg-surface px-4 text-sm font-medium hover:bg-muted md:h-10 md:self-start"
      >
        <Pencil className="size-4" aria-hidden />
        {t('request-correction')}
      </Link>
    </div>
  );
}

function Figure({ label, value, tone }: { label: string; value: string; tone?: 'positive' | 'negative' }) {
  return (
    <div className="flex flex-col">
      <span className="text-xs text-fg-muted">{label}</span>
      <span
        className={cn(
          'text-sm font-medium',
          tone === 'positive' && 'text-status-success-fg',
          tone === 'negative' && 'text-status-danger-fg',
        )}
      >
        {value}
      </span>
    </div>
  );
}

function DayCard({ day, label, hotel, today }: { day: DayRow; label: string; hotel: string | null; today: boolean }) {
  const t = useTranslations('mytime');
  const parts: string[] = [];
  if (day.shift) parts.push(t('planned-span', { from: clock(day.shift.startAt), to: clock(day.shift.endAt) }));
  if (day.startAt) {
    parts.push(t('worked-span', { from: clock(day.startAt), to: day.endAt ? clock(day.endAt) : '…' }));
    if (!day.endAt) parts.push(t('running'));
    if (day.pauseMinutes > 0) parts.push(t('pause-minutes', { minutes: day.pauseMinutes }));
    if (day.workedMinutes !== null) parts.push(`${formatHours(day.workedMinutes)} h`);
  } else if (day.status === 'NO_TIME') parts.push(t('no-time'));
  const marks = day.marks.filter((m) => m !== 'LATE');
  return (
    <li
      data-day={day.workDate}
      data-status={day.status}
      className={cn('flex gap-3 rounded-md border border-border bg-surface px-3 py-2', today && 'border-border-focus bg-muted')}
    >
      <div className="w-24 shrink-0">
        <p className="text-sm font-semibold">{label}</p>
        {hotel ? <p className="text-xs text-fg-muted">{hotel}</p> : null}
      </div>
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <p className="text-sm">{parts.join(' · ')}</p>
        {day.corrections.length > 0 || marks.length > 0 || day.lateMinutes > 0 || day.status === 'NO_TIME' ? (
          <div className="flex flex-wrap items-center gap-1">
            {day.corrections.map((c) => (
              <Link key={c.id} href={`/time/corrections/${c.id}`} className="rounded-full focus-visible:outline-2">
                <Badge tone={c.toComplete ? 'warning' : 'info'}>{c.toComplete ? t('to-complete') : t('correction-pending')}</Badge>
              </Link>
            ))}
            {day.lateMinutes > 0 ? (
              <Badge tone="warning">
                {day.lateBeyondTolerance ? t('late', { minutes: day.lateMinutes }) : t('late-within', { minutes: day.lateMinutes })}
              </Badge>
            ) : null}
            {marks.map((m) => (
              <Badge key={m} tone={m === 'HOME_OFFICE' ? 'neutral' : 'warning'}>
                {t(MARK_KEY[m])}
              </Badge>
            ))}
            {day.status === 'NO_TIME' && day.corrections.length === 0 ? (
              <Link
                href={`/time/corrections/new?date=${day.workDate}`}
                className="text-xs font-medium text-fg-brand underline-offset-2 hover:underline"
              >
                {t('request-missing-day')}
              </Link>
            ) : null}
          </div>
        ) : null}
      </div>
    </li>
  );
}
