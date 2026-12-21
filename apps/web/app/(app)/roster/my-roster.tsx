'use client';
// EMP-02 My roster (build step 5, part 2; R-2, R-19, R-20; TIME-02, TIME-55): phone first. The latest published
// version of a week: the person's own days on top, a banner for each change waiting for confirmation, the weekly
// development budget beside the week (never as a shift), and below the colleagues' shifts by day (without notes).
// A week not published yet says so and offers the latest published one.
import type { HolidayInCalendar, MyRosterView, PublishedShiftView } from '@elisapart/core';
import { AlertTriangle, CalendarDays, ChevronLeft, ChevronRight, House, MapPin } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import type { ReactNode } from 'react';
import { PageHeader } from '@/components/admin/page-header';
import { HOLIDAY_TINT, HolidayNote, HolidayTag, holidaysByDay, isStatutoryDay } from '@/components/roster/holidays';
import { SHIFT_COLOUR_HEX } from '@/components/roster/shift-colour';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { formatDateTime, formatHours } from '@/lib/format';

const DAY_MS = 86_400_000;
const addDays = (day: string, days: number) => new Date(Date.parse(`${day}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
const colourOf = (colour: string | null) => SHIFT_COLOUR_HEX[(colour ?? 'grey') as keyof typeof SHIFT_COLOUR_HEX] ?? SHIFT_COLOUR_HEX.grey;

export function MyRoster({
  view,
  thisWeek,
  today,
  tabs,
  holidays = [],
}: {
  view: MyRosterView;
  thisWeek: string;
  today: string;
  /** The tab row of "Dienstplan & Zeit" (step 6, part 2), drawn by the page. */
  tabs?: ReactNode;
  /** The holidays of the hotel shown, for the week (slice 4c-3, T-45). */
  holidays?: HolidayInCalendar[];
}) {
  const t = useTranslations('myroster');
  const holidayDays = holidaysByDay(holidays);
  const tNav = useTranslations('nav');
  const locale = useLocale();
  const router = useRouter();
  const asDate = (day: string) => new Date(`${day}T00:00:00Z`);
  const weekday = new Intl.DateTimeFormat(locale, { weekday: 'short', timeZone: 'UTC' });
  const dayMonth = new Intl.DateTimeFormat(locale, { day: '2-digit', month: '2-digit', timeZone: 'UTC' });
  const long = new Intl.DateTimeFormat(locale, { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });
  const href = (week: string) => {
    const params = new URLSearchParams();
    if (week !== thisWeek) params.set('week', week);
    if (view.hotels.length > 1) params.set('hotel', view.unitId);
    const query = params.toString();
    return `/roster${query ? `?${query}` : ''}`;
  };
  const mine = view.shifts.filter((shift) => shift.mine);
  const others = view.shifts.filter((shift) => !shift.mine);
  const from = dayMonth.format(asDate(view.days[0] ?? view.weekStart));
  const full = new Intl.DateTimeFormat(locale, { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'UTC' });
  const to = full.format(asDate(view.days[6] ?? view.weekStart));

  const chip = (shift: PublishedShiftView, own: boolean) => (
    <div
      className={`flex flex-col rounded-sm px-3 py-2 ${shift.openChangeId ? 'border-2 border-status-warning-fg' : 'border border-border'}`}
      style={{
        borderInlineStart: `4px solid ${colourOf(shift.colour)}`,
        backgroundColor: `color-mix(in srgb, ${colourOf(shift.colour)} 12%, transparent)`,
      }}
      data-my-shift={own ? `${shift.shiftDate} ${shift.startTime}-${shift.endTime}` : undefined}
    >
      <span className="flex items-center justify-between gap-2 text-sm">
        <span className="font-medium">{shift.shiftModelName ?? t('shift')}</span>
        {shift.openChangeId ? <AlertTriangle className="size-4 text-status-warning-fg" aria-label={t('needs-confirmation')} /> : null}
      </span>
      <span className="tabular-nums">
        {shift.startTime}–{shift.endTime}
        {shift.endsNextDay ? <sup className="ms-0.5">+1</sup> : null}
      </span>
      {shift.isHomeOffice || shift.locationName || shift.locationText ? (
        <span className="flex items-center gap-1 text-xs text-fg-muted">
          {shift.isHomeOffice ? <House className="size-3.5" aria-hidden /> : <MapPin className="size-3.5" aria-hidden />}
          {shift.isHomeOffice ? t('home-office') : (shift.locationName ?? shift.locationText)}
        </span>
      ) : null}
    </div>
  );

  return (
    <div className="flex flex-col gap-5">
      <PageHeader title={tNav('roster-time')} subtitle={t('subtitle', { week: view.isoWeek, from, to })} />
      {tabs}
      <div className="flex flex-wrap items-center gap-2">
        <nav aria-label={t('week-navigation')} className="flex items-center gap-1">
          <Link
            href={href(addDays(view.weekStart, -7))}
            aria-label={t('previous-week')}
            className="inline-flex size-11 items-center justify-center rounded-sm border border-border hover:bg-muted md:size-9"
          >
            <ChevronLeft className="size-5" aria-hidden />
          </Link>
          <Link
            href={href(thisWeek)}
            aria-current={view.weekStart === thisWeek ? 'date' : undefined}
            className="inline-flex h-11 items-center gap-2 rounded-sm border border-border px-3 text-sm hover:bg-muted md:h-9"
          >
            <CalendarDays className="size-4" aria-hidden />
            {t('this-week')}
          </Link>
          <Link
            href={href(addDays(view.weekStart, 7))}
            aria-label={t('next-week')}
            className="inline-flex size-11 items-center justify-center rounded-sm border border-border hover:bg-muted md:size-9"
          >
            <ChevronRight className="size-5" aria-hidden />
          </Link>
        </nav>
        {view.hotels.length > 1 ? (
          <select
            aria-label={t('hotel')}
            className="ms-auto h-11 rounded-sm border border-border-control bg-surface px-3 text-sm md:h-9"
            value={view.unitId}
            onChange={(e) => router.push(`/roster?hotel=${e.target.value}${view.weekStart !== thisWeek ? `&week=${view.weekStart}` : ''}`)}
          >
            {view.hotels.map((hotel) => (
              <option key={hotel.id} value={hotel.id}>
                {hotel.shortName}
              </option>
            ))}
          </select>
        ) : null}
      </div>

      {view.open.map((change) => (
        <div
          key={change.id}
          className="flex flex-wrap items-center gap-3 rounded-lg border border-status-warning-fg bg-status-warning-bg px-4 py-3"
          data-open-change={change.day}
        >
          <AlertTriangle className="size-5 shrink-0 text-status-warning-fg" aria-hidden />
          <div className="min-w-0 flex-1">
            <p className="font-medium">
              {t('confirm-change-on', { day: `${weekday.format(asDate(change.day))} ${dayMonth.format(asDate(change.day))}` })}
            </p>
            {change.deadlineAt ? (
              <p className="text-xs">
                {change.state === 'EXPIRED'
                  ? t('deadline-passed', { date: formatDateTime(new Date(change.deadlineAt)) })
                  : t('deadline', { date: formatDateTime(new Date(change.deadlineAt)) })}
              </p>
            ) : null}
          </div>
          <Button size="small" onClick={() => router.push(`/roster/shift/${change.key}`)}>
            {t('confirm')}
          </Button>
        </div>
      ))}

      {view.published ? (
        <>
          <p className="text-xs text-fg-muted">
            {t('version-published', { version: view.published.versionNo, date: formatDateTime(new Date(view.published.publishedAt)) })}
          </p>
          <section aria-labelledby="my-week" className="flex flex-col gap-2">
            <h2 id="my-week" className="text-base font-semibold">
              {t('my-shifts')}
            </h2>
            <ul className="flex flex-col gap-2">
              {view.days.map((day) => {
                const shifts = mine.filter((shift) => shift.shiftDate === day);
                const isToday = day === today;
                return (
                  <li
                    key={day}
                    className={`flex items-stretch gap-3 rounded-lg border p-3 ${isStatutoryDay(holidayDays, day) ? HOLIDAY_TINT : 'bg-surface'} ${isToday ? 'border-fg-brand' : 'border-border'}`}
                    aria-current={isToday ? 'date' : undefined}
                  >
                    <div className="w-12 shrink-0">
                      <p className={`font-semibold ${isToday ? 'text-fg-brand' : ''}`}>{weekday.format(asDate(day))}</p>
                      <p className="text-xs text-fg-muted">{dayMonth.format(asDate(day))}</p>
                      <HolidayTag days={holidayDays} day={day} />
                    </div>
                    <div className="flex min-w-0 flex-1 flex-col gap-2">
                      {shifts.length === 0 ? <p className="self-center text-sm text-fg-subtle">{t('free')}</p> : null}
                      {shifts.map((shift) => (
                        <Link
                          key={shift.key}
                          href={`/roster/shift/${shift.key}`}
                          aria-label={t('shift-on', { day: long.format(asDate(day)), from: shift.startTime, to: shift.endTime })}
                          className="rounded-sm focus-visible:outline-2 focus-visible:outline-secondary"
                        >
                          {chip(shift, true)}
                        </Link>
                      ))}
                    </div>
                    {isToday ? <span className="self-center rounded-full bg-muted px-2 py-0.5 text-xs">{t('today')}</span> : null}
                  </li>
                );
              })}
            </ul>
          </section>
          <HolidayNote list={holidays} />
          {view.developmentBudgetMinutes ? (
            <p className="rounded-lg border border-border bg-surface px-4 py-3 text-sm" data-development-budget>
              <span className="font-medium">{t('development-budget')}</span>{' '}
              {t('development-budget-hours', { hours: formatHours(view.developmentBudgetMinutes) })}
              <span className="block text-xs text-fg-muted">{t('development-budget-hint')}</span>
            </p>
          ) : null}
          <section aria-labelledby="colleagues" className="flex flex-col gap-2">
            <h2 id="colleagues" className="text-base font-semibold">
              {t('colleagues')}
            </h2>
            {others.length === 0 ? <p className="text-sm text-fg-muted">{t('no-colleagues')}</p> : null}
            <ul className="flex flex-col gap-3">
              {view.days.map((day) => {
                const shifts = others.filter((shift) => shift.shiftDate === day);
                if (shifts.length === 0) return null;
                return (
                  <li key={day} className="flex flex-col gap-1">
                    <p className="text-sm font-medium">{long.format(asDate(day))}</p>
                    <ul className="grid gap-1 sm:grid-cols-2">
                      {shifts.map((shift) => (
                        <li key={shift.key} className="flex items-center gap-2 text-sm">
                          <span
                            className="size-2.5 shrink-0 rounded-full"
                            style={{ backgroundColor: colourOf(shift.colour) }}
                            aria-hidden
                          />
                          <span className="min-w-0 flex-1 truncate">
                            {shift.name} ·{' '}
                            <span className="tabular-nums">
                              {shift.startTime}–{shift.endTime}
                            </span>
                            {shift.shiftModelName ? <span className="text-fg-muted"> · {shift.shiftModelName}</span> : null}
                          </span>
                          <span className="text-xs text-fg-muted">{shift.departmentName}</span>
                        </li>
                      ))}
                    </ul>
                  </li>
                );
              })}
            </ul>
          </section>
        </>
      ) : (
        <Alert tone="info" title={t('week-not-published-yet')}>
          {view.lastPublishedWeek ? (
            <Link href={href(view.lastPublishedWeek)} className="text-fg-brand underline">
              {t('go-to-published-week')}
            </Link>
          ) : (
            t('nothing-published-yet')
          )}
        </Alert>
      )}
    </div>
  );
}
